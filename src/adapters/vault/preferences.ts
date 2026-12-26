/**
 * Author personalisation on top of fw-style-1. Deterministic; no model; no training.
 *
 * style.ts keeps the records, versions and rollback. This module decides which approved guidance applies
 * at one point in one book, in what order, what was left out and why, and where two pieces of guidance
 * disagree. It never settles a disagreement between equally specific rules: that is the author's decision.
 *
 * Order of authority, fixed and shown to whoever reads a pack: canon, character knowledge and recorded
 * boundaries; the author's instruction for the scene; scene rules; character; book; narrator; context;
 * genre-specific author rules; general author rules; genre conventions. Style is never first.
 *
 * Nothing here can approve anything without the author's decision, and a proposed rule or reference is
 * never returned as guidance.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { decodeStrict } from "./text.js";
import { readMarker, type VFact } from "./load.js";
import { parseYaml, toPlain, type Plain } from "./yaml.js";
import {
  addEvidence, decideRule, listVersions, loadStyle, mustBeClean, ORIGIN_PROVENANCE, proposeRule, QUALITY, readList, scopeApplies, snapshot, styleDir, writeFile,
  type ApplyContext, type Evidence, type Field, type Origin, type Rule, type RuleLayer, type RuleType, type StyleState,
} from "./style.js";

import { decidedByText, type DecisionSource } from "./decision.js";
export type { DecisionSource } from "./decision.js";
type Rec = Record<string, Plain>;

export const PRECEDENCE = "Canon, what each character knows, recorded boundaries and your instruction for this scene always come before style guidance.";

export function typeOf(r: Rule): RuleType { return r.type ?? (r.kind === "exception" ? "CONTEXTUAL_EXCEPTION" : "PREFER"); }

export function layerOf(r: Rule): RuleLayer {
  if (r.layer) return r.layer;
  const k = r.scope.split(":")[0]!;
  if (k === "character") return "character";
  if (k === "book" || k === "scene") return "book";
  if (k === "narrator") return "narrator";
  return r.kind === "acquired-principle" ? "craft-principle" : "editorial-preference";
}

/** Narrower guidance leads. Genre conventions rank last: genre informs a story, it does not dictate sentences. */
export function rankOf(r: Rule): number {
  if (layerOf(r) === "genre") return 0;
  const k = r.scope.split(":")[0]!;
  return ({ general: 1, genre: 2, context: 3, narrator: 4, book: 5, character: 6, scene: 7 } as Record<string, number>)[k] ?? 1;
}

export interface Applied { readonly rule: Rule; readonly type: RuleType; readonly layer: RuleLayer; readonly why: string; readonly exceptions: readonly Rule[] }
export interface LeftOut { readonly id: string; readonly text: string; readonly reason: string }
export interface GuidanceConflict { readonly a: string; readonly b: string; readonly about: string; readonly resolution: "narrower-leads" | "author-decides"; readonly leads: string | null; readonly explanation: string }
export interface Guidance { readonly applied: readonly Applied[]; readonly leftOut: readonly LeftOut[]; readonly conflicts: readonly GuidanceConflict[] }

const TOWARDS: readonly RuleType[] = ["REQUIRE", "PREFER", "CONSIDER"];
const AGAINST: readonly RuleType[] = ["AVOID_BY_DEFAULT", "REVIEW_WARNING"];
const scopeWords = (sc: string): string => (sc === "general" ? "everywhere" : sc === "narrator" ? "in narration" : `for ${sc.replace(":", " ")}`);

export function resolveGuidance(st: StyleState, ctx: ApplyContext, today: Date | null = null): Guidance {
  const leftOut: LeftOut[] = [];
  const out = (r: Rule, reason: string) => { leftOut.push({ id: r.id, text: r.text, reason }); };
  const replaced = new Map(st.rules.filter((r) => r.status === "approved" && r.supersedes).map((r) => [r.supersedes!, r.id]));
  const day = today ? today.toISOString().slice(0, 10) : null;
  let live: Rule[] = [];
  for (const r of st.rules) {
    if (r.status !== "approved") out(r, r.status === "proposed" ? "waiting for your decision; not used until you approve it" : r.status === "rejected" ? "you rejected it" : r.status === "superseded" ? "replaced by a later rule" : "retired");
    else if (replaced.has(r.id)) out(r, `replaced by ${replaced.get(r.id)!}`);
    else if (!scopeApplies(r.scope, ctx)) out(r, `applies only ${scopeWords(r.scope)}`);
    else if (r.until && (day === null || day > r.until)) out(r, day === null ? `temporary until ${r.until}; no date was given, so it was not applied` : `temporary rule that ended on ${r.until}`);
    else live.push(r);
  }
  // A narrower rule may replace a broader one inside its own scope; the replaced rule is always named.
  for (const o of live.filter((r) => r.overrides)) {
    const target = live.find((r) => r.id === o.overrides);
    if (target && rankOf(o) > rankOf(target)) { live = live.filter((r) => r !== target); out(target, `overridden here by ${o.id} (${scopeWords(o.scope)})`); }
  }
  const main = live.filter((r) => r.kind !== "exception");
  for (const x of live.filter((r) => r.kind === "exception" && !main.some((m) => m.id === r.exceptionTo))) out(x, `an exception to ${x.exceptionTo!}, which does not apply here`);
  const applied = main
    .map((rule): Applied => ({ rule, type: typeOf(rule), layer: layerOf(rule), why: `you approved this ${scopeWords(rule.scope)}`, exceptions: live.filter((x) => x.kind === "exception" && x.exceptionTo === rule.id) }))
    .sort((a, b) => rankOf(b.rule) - rankOf(a.rule) || Number(b.type === "REQUIRE") - Number(a.type === "REQUIRE") || (a.rule.id < b.rule.id ? -1 : 1));
  const conflicts: GuidanceConflict[] = [];
  applied.forEach((a, i) => {
    for (const b of applied.slice(i + 1)) {
      const declared = (a.rule.conflictsWith ?? []).includes(b.rule.id) || (b.rule.conflictsWith ?? []).includes(a.rule.id);
      const shared = a.rule.fields.filter((f) => b.rule.fields.includes(f));
      const opposed = shared.length > 0 && ((TOWARDS.includes(a.type) && AGAINST.includes(b.type)) || (AGAINST.includes(a.type) && TOWARDS.includes(b.type)));
      if (!declared && !opposed) continue;
      const about = shared.join(", ") || "recorded as incompatible";
      const narrower = rankOf(a.rule) > rankOf(b.rule) && !(b.type === "REQUIRE" && a.type !== "REQUIRE");
      conflicts.push({
        a: a.rule.id, b: b.rule.id, about, resolution: narrower ? "narrower-leads" : "author-decides", leads: narrower ? a.rule.id : null,
        explanation: narrower ? `${a.rule.id} is more specific (${scopeWords(a.rule.scope)}), so it leads here; ${b.rule.id} still applies elsewhere` : `neither ${a.rule.id} nor ${b.rule.id} clearly outranks the other; you decide which leads`,
      });
    }
  });
  return { applied, leftOut, conflicts };
}

/** Style guidance that mentions a locked fact is disclosed. Lexical only: it finds the fact's id or its recorded wording. */
export function styleVersusCanon(applied: readonly Applied[], facts: readonly VFact[]): string[] {
  const out: string[] = [];
  for (const a of applied) for (const f of facts) {
    if (f.status !== "locked") continue;
    const text = a.rule.text.toLowerCase();
    if (text.includes(f.id.toLowerCase()) || (f.match && f.match.length >= 4 && text.includes(f.match.toLowerCase()))) out.push(`style rule ${a.rule.id} mentions something canon already settles (${f.id}: ${f.subject}, ${f.key}); canon comes first`);
  }
  return out;
}

// ---------- references ----------

export interface References { readonly positive: readonly Evidence[]; readonly counter: readonly Evidence[]; readonly leftOut: readonly { id: string; reason: string }[] }

/** Approved, in-scope references only. A counterexample is never returned as something to imitate. */
export function referencesFor(st: StyleState, ctx: ApplyContext): References {
  const positive: Evidence[] = [];
  const counter: Evidence[] = [];
  const leftOut: { id: string; reason: string }[] = [];
  for (const e of st.evidence) {
    const no = (reason: string) => { leftOut.push({ id: e.id, reason }); };
    if (e.status !== "approved") no(e.status === "rejected" ? "you rejected it" : "you have not approved its use as a reference");
    else if (!scopeApplies(e.scope, ctx)) no(`applies only ${scopeWords(e.scope)}`);
    else if (e.quality === "negative") counter.push(e);
    else if (e.quality !== "gold" && e.quality !== "silver") no(`class ${e.quality}: not used as a reference`);
    else if (e.origin === "MODEL_GENERATED_UNREVIEWED") no("model-written and never reviewed by you");
    else positive.push(e);
  }
  return { positive, counter, leftOut };
}

export function addReference(vault: string, r: { quality: Evidence["quality"]; origin: Origin; file: string | null; reason: string | null; scope: string }, clock: () => Date): string {
  if (r.origin === "MODEL_GENERATED_UNREVIEWED" && (r.quality === "gold" || r.quality === "silver")) throw new Error("REFERENCE_UNREVIEWED: model-written text you have not reviewed cannot be a positive reference");
  return addEvidence(vault, { quality: r.quality, provenance: ORIGIN_PROVENANCE[r.origin], file: r.file, reason: r.reason, scope: r.scope }, clock, { origin: r.origin, status: "proposed" });
}

function checkSource(vault: string, src: DecisionSource): void {
  if (src.kind !== "transcribed") return;
  if (readMarker(vault).scopePolicy === "terminal-only") throw new Error("AUTHOR_TERMINAL_REQUIRED: this vault records style decisions only from the author's own terminal");
  if (src.words.trim().length < 3) throw new Error("AUTHOR_WORDS_REQUIRED: record the author's own words for this decision");
}
const decidedBy = (src: DecisionSource, clock: () => Date): Rec => (src.kind === "transcribed" ? { decidedBy: decidedByText(src, clock), authorWords: src.words } : { decidedBy: decidedByText(src, clock) });

export function decideReference(vault: string, id: string, decision: "approved" | "rejected" | "retired", src: DecisionSource, clock: () => Date, quality?: Evidence["quality"]): void {
  checkSource(vault, src);
  const cur = mustBeClean(vault).evidence.find((e) => e.id === id);
  if (!cur) throw new Error(`UNKNOWN_REFERENCE: ${id}`);
  if (decision === "retired" ? cur.status !== "approved" : cur.status === "approved" || cur.status === "rejected" || cur.status === "retired") throw new Error(`INVALID_TRANSITION: ${id} is ${cur.status ?? "undecided"}; cannot become ${decision}`);
  const q = quality ?? cur.quality;
  if (!(QUALITY as readonly string[]).includes(q)) throw new Error(`USAGE: quality must be one of ${QUALITY.join(", ")}`);
  if (decision === "approved" && q === "unclassified") throw new Error("REFERENCE_UNCLASSIFIED: say whether it is gold, silver, bronze or a negative example before approving it");
  if (decision === "approved" && cur.origin === "MODEL_GENERATED_UNREVIEWED" && (q === "gold" || q === "silver")) throw new Error("REFERENCE_UNREVIEWED: model-written text you have not reviewed cannot be a positive reference");
  const items = readList(path.join(styleDir(vault), "evidence.yaml"));
  writeFile(vault, "evidence.yaml", items.map((m) => (m["id"] === id ? { ...m, quality: q, status: decision, ...decidedBy(src, clock) } : m)), clock);
  mustBeClean(vault);
  snapshot(vault, `reference ${id} ${decision}`, clock);
}

// ---------- proposing and amending rules ----------

export interface NewRule {
  readonly text: string; readonly scope: string; readonly type: RuleType; readonly kind?: Rule["kind"]; readonly layer?: RuleLayer; readonly fields?: readonly Field[];
  readonly supports?: readonly string[]; readonly contradicts?: readonly string[]; readonly exceptionTo?: string; readonly supersedes?: string;
  readonly overrides?: string; readonly until?: string; readonly conflictsWith?: readonly string[]; readonly origin?: string;
}

export function proposePreference(vault: string, r: NewRule, clock: () => Date): string {
  const kind = r.kind ?? (r.type === "CONTEXTUAL_EXCEPTION" ? "exception" : "explicit-preference");
  if ((r.type === "CONTEXTUAL_EXCEPTION") !== (kind === "exception")) throw new Error("RULE_TYPE_MISMATCH: a contextual exception must name the rule it is an exception to, and nothing else may");
  if (r.type === "REQUIRE" && kind !== "explicit-preference") throw new Error("REQUIRE_NEEDS_INSTRUCTION: only something the author has said outright can be a requirement; use a preference instead");
  if (r.type !== "REQUIRE" && /^\s*(never|always|no\b|under no circumstances)/i.test(r.text)) throw new Error("BROAD_BAN: this wording is absolute but the rule is only a preference; word it as a default, or ask the author whether it is a requirement");
  if (r.overrides) {
    const target = mustBeClean(vault).rules.find((x) => x.id === r.overrides);
    if (!target) throw new Error(`UNKNOWN_RULE: ${r.overrides}`);
    if (rankOf({ ...target, scope: r.scope, layer: r.layer ?? "editorial-preference" }) <= rankOf(target)) throw new Error(`OVERRIDE_NOT_NARROWER: an override must be narrower than ${r.overrides} (${target.scope})`);
  }
  const extra: Rec = { type: r.type };
  if (r.layer) extra["layer"] = r.layer;
  if (r.overrides) extra["overrides"] = r.overrides;
  if (r.until) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(r.until)) throw new Error("USAGE: --until takes a date, YYYY-MM-DD");
    extra["until"] = r.until;
  }
  if (r.conflictsWith?.length) {
    const known = mustBeClean(vault).rules.map((x) => x.id);
    const missing = r.conflictsWith.find((x) => !known.includes(x));
    if (missing) throw new Error(`UNKNOWN_RULE: ${missing}`);
    extra["conflictsWith"] = [...r.conflictsWith];
  }
  if (r.origin) extra["origin"] = r.origin;
  return proposeRule(vault, {
    kind, scope: r.scope, text: r.text, ...(r.fields?.length ? { fields: [...r.fields] } : {}), ...(r.supports?.length ? { supports: [...r.supports] } : {}), ...(r.contradicts?.length ? { contradicts: [...r.contradicts] } : {}),
    ...(r.exceptionTo ? { exceptionTo: r.exceptionTo } : {}), ...(r.supersedes ? { supersedes: r.supersedes } : {}),
  }, clock, extra);
}

/** The author's own amended wording, approved in one decision. The earlier rule is kept: superseded if it was approved, rejected if it was only proposed. */
export function amendRule(vault: string, id: string, change: { text: string; scope?: string; type?: RuleType }, src: DecisionSource, clock: () => Date): string {
  checkSource(vault, src);
  const cur = mustBeClean(vault).rules.find((r) => r.id === id);
  if (!cur) throw new Error(`UNKNOWN_RULE: ${id}`);
  if (cur.status !== "approved" && cur.status !== "proposed") throw new Error(`INVALID_TRANSITION: ${id} is ${cur.status}; it cannot be amended`);
  const next = proposePreference(vault, {
    text: change.text, scope: change.scope ?? cur.scope, type: change.type ?? typeOf(cur), kind: cur.kind, fields: cur.fields, supports: cur.supports, contradicts: cur.contradicts, supersedes: id, origin: "author-amendment",
    ...(cur.layer && !change.scope ? { layer: cur.layer } : {}), ...(cur.exceptionTo ? { exceptionTo: cur.exceptionTo } : {}), ...(cur.until ? { until: cur.until } : {}),
    ...(cur.overrides ? { overrides: cur.overrides } : {}), ...(cur.conflictsWith ? { conflictsWith: cur.conflictsWith } : {}),
  }, clock);
  if (cur.status === "proposed") decideRule(vault, id, "rejected", src, clock);
  decideRule(vault, next, "approved", src, clock);
  return next;
}

// ---------- exceptions that lost their rule ----------

/** The first wording of a rule. It stays the same however often the rule is reworded, so it identifies the rule. */
export function ruleRoot(st: StyleState, id: string): string {
  const seen = new Set<string>();
  let cur = id;
  for (;;) {
    const before = st.rules.find((r) => r.id === cur)?.supersedes;
    if (!before || seen.has(cur)) return cur;
    seen.add(cur);
    cur = before;
  }
}

export interface Orphan { readonly id: string; readonly text: string; readonly target: string; readonly reason: string; readonly suggestion: string | null }

/** Approved exceptions whose rule no longer applies. Reported, with a suggestion only when exactly one current rule has the same root. Never repaired without the author. */
export function orphanedExceptions(st: StyleState): Orphan[] {
  const live = st.rules.filter((r) => r.status === "approved");
  return live.filter((r) => r.exceptionTo && !live.some((x) => x.id === r.exceptionTo)).map((r) => {
    const target = st.rules.find((x) => x.id === r.exceptionTo);
    const same = target ? live.filter((x) => x.kind !== "exception" && ruleRoot(st, x.id) === ruleRoot(st, target.id)) : [];
    const what = !target ? "does not exist" : target.status === "superseded" ? "was reworded" : target.status === "retired" ? "was retired" : `is ${target.status}`;
    return { id: r.id, text: r.text, target: r.exceptionTo!, reason: `its rule ${r.exceptionTo!} ${what}, so this exception has no effect`, suggestion: same.length === 1 ? same[0]!.id : null };
  });
}

/** The author's decision to attach one orphaned exception to a current rule. Its wording and scope do not change. */
export function reattachException(vault: string, id: string, to: string, src: DecisionSource, clock: () => Date): void {
  checkSource(vault, src);
  const st = loadStyle(vault);
  if (!orphanedExceptions(st).some((o) => o.id === id)) throw new Error(`NOT_ORPHANED: ${id} is not an approved exception that has lost its rule`);
  const rule = st.rules.find((r) => r.id === to);
  if (!rule || rule.status !== "approved" || rule.kind === "exception") throw new Error(`UNKNOWN_RULE: ${to} is not a rule that applies now`);
  const items = readList(path.join(styleDir(vault), "rules.yaml"));
  const { decidedBy: by, authorWords } = decidedBy(src, clock);
  writeFile(vault, "rules.yaml", items.map((m) => (m["id"] === id ? { ...m, exceptionTo: to, reattachedBy: by!, ...(authorWords ? { reattachWords: authorWords } : {}) } : m)), clock);
  mustBeClean(vault);
  snapshot(vault, `exception ${id} attached to ${to}`, clock);
}

// ---------- history and comparison ----------

function versionRecords(vault: string, v: number, f: "rules.yaml" | "evidence.yaml"): Map<string, Rec> {
  const abs = path.join(styleDir(vault), "versions", `v${String(v).padStart(4, "0")}`, f);
  if (!Number.isInteger(v) || !fs.existsSync(abs)) throw new Error(`UNKNOWN_VERSION: ${v}`);
  const raw = decodeStrict(fs.readFileSync(abs));
  if (raw.split("\n").every((l) => l.trim() === "" || l.trim().startsWith("#"))) return new Map();
  return new Map((toPlain(parseYaml(raw)) as Rec[]).map((m) => [String(m["id"]), m]));
}

export interface HistoryEntry { readonly version: number; readonly at: string; readonly status: string; readonly text: string; readonly reason: string; readonly words: string | null }

/** Every recorded state of one rule or reference, read from the immutable versions. */
export function historyOf(vault: string, id: string): HistoryEntry[] {
  const out: HistoryEntry[] = [];
  let last = "";
  for (const v of listVersions(vault)) {
    const m = versionRecords(vault, v.version, id.startsWith("EV-") ? "evidence.yaml" : "rules.yaml").get(id);
    const now = m ? JSON.stringify(m) : "";
    if (now === last) continue;
    last = now;
    out.push({ version: v.version, at: v.at, status: m ? String(m["status"] ?? "recorded") : "not present", text: m ? String(m["text"] ?? m["reason"] ?? "") : "", reason: v.reason, words: m && typeof m["authorWords"] === "string" ? m["authorWords"] : null });
  }
  if (!out.length) throw new Error(`UNKNOWN_RULE: ${id}`);
  return out;
}

export interface ProfileDiff { readonly added: readonly string[]; readonly removed: readonly string[]; readonly changed: readonly { id: string; fields: readonly { field: string; before: string; after: string }[] }[] }

export function compareVersions(vault: string, a: number, b: number): ProfileDiff {
  const added: string[] = [], removed: string[] = [], changed: { id: string; fields: { field: string; before: string; after: string }[] }[] = [];
  for (const f of ["rules.yaml", "evidence.yaml"] as const) {
    const A = versionRecords(vault, a, f), B = versionRecords(vault, b, f);
    for (const id of new Set([...A.keys(), ...B.keys()])) {
      const x = A.get(id), y = B.get(id);
      if (!x) { added.push(id); continue; }
      if (!y) { removed.push(id); continue; }
      const show = (v: Plain | undefined) => (v === undefined ? "(none)" : typeof v === "string" ? v : JSON.stringify(v));
      const fields = [...new Set([...Object.keys(x), ...Object.keys(y)])].filter((k) => show(x[k]) !== show(y[k])).map((field) => ({ field, before: show(x[field]), after: show(y[field]) }));
      if (fields.length) changed.push({ id, fields });
    }
  }
  return { added, removed, changed };
}

/** The current profile grouped by layer, keeping measured voice and references apart from preferences. */
export function profileByLayer(vault: string): Readonly<Record<RuleLayer, readonly Rule[]>> {
  const g: Record<RuleLayer, Rule[]> = { "explicit-instruction": [], "editorial-preference": [], "craft-principle": [], book: [], narrator: [], character: [], genre: [] };
  for (const r of loadStyle(vault).rules) if (r.status === "approved" && r.kind !== "exception") g[layerOf(r)].push(r);
  return g;
}
