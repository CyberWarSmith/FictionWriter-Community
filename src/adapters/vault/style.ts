/**
 * Author style management. Format fw-style-1. Deterministic; no model; no training.
 *
 * Files under author/style/ (one vault belongs to one author; see profile.ts):
 *   evidence.yaml  evidence items: quality class (gold, silver, bronze, negative, excluded) and, SEPARATELY,
 *                  provenance (author, model, mixed, unknown). Quality never implies authorship.
 *   rules.yaml     rules and preferences: explicit preference, acquired principle, comparative preference,
 *                  context-specific exception. Scoped (general, genre, narrator, book, character within a book,
 *                  context). Life cycle: proposed -> approved | rejected; approved -> superseded | retired.
 *   versions/      every change writes an immutable numbered snapshot of both files; rollback restores an
 *                  earlier snapshot as a NEW version (history is never rewritten).
 *
 * Measurement (candidate fingerprint fields): computed ONLY from evidence that is author-written
 * (provenance author) and author-endorsed (gold or silver). Anything else, including model prose of any
 * class, is never measured as the author's style. With no such evidence every field is UNKNOWN.
 * Negative evidence can support an "avoid" rule; it never produces a positive measurement.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { parseYaml, toPlain, serialiseYaml, type Plain } from "./yaml.js";
import { decodeStrict, canonicalProse } from "./text.js";
import { safeWrite, rawSha } from "./write.js";
import { decidedByText, type DecisionSource } from "./decision.js";
import { readMarker } from "./load.js";

export const STYLE_FORMAT = "fw-style-1";
export const QUALITY = ["gold", "silver", "bronze", "negative", "excluded", "unclassified"] as const;
export const PROVENANCE = ["author", "model", "mixed", "unknown"] as const;
/** Exactly where a text came from. Recorded, never inferred from its owner, editor or location. */
export const ORIGINS = ["AUTHOR_WRITTEN", "AUTHOR_REVISED_MODEL_DRAFT", "COLLABORATIVE", "MODEL_GENERATED_AUTHOR_ACCEPTED", "MODEL_GENERATED_UNREVIEWED", "REFERENCE_ONLY", "UNKNOWN"] as const;
export type Origin = (typeof ORIGINS)[number];
/** The coarse provenance each origin implies. A record that states a different one is refused. */
export const ORIGIN_PROVENANCE: Readonly<Record<Origin, (typeof PROVENANCE)[number]>> = {
  AUTHOR_WRITTEN: "author", AUTHOR_REVISED_MODEL_DRAFT: "mixed", COLLABORATIVE: "mixed", MODEL_GENERATED_AUTHOR_ACCEPTED: "model",
  MODEL_GENERATED_UNREVIEWED: "model", REFERENCE_ONLY: "unknown", UNKNOWN: "unknown",
};
/** How strongly a rule applies. Only REQUIRE is binding. */
export const RULE_TYPES = ["REQUIRE", "AVOID_BY_DEFAULT", "PREFER", "CONSIDER", "REVIEW_WARNING", "CONTEXTUAL_EXCEPTION"] as const;
export type RuleType = (typeof RULE_TYPES)[number];
/** The profile layer a rule belongs to. Measured voice and references are layers too, but are never rules. */
export const RULE_LAYERS = ["explicit-instruction", "editorial-preference", "craft-principle", "book", "narrator", "character", "genre"] as const;
export type RuleLayer = (typeof RULE_LAYERS)[number];
export const RULE_KINDS = ["explicit-preference", "acquired-principle", "comparative-preference", "exception"] as const;
export const RULE_STATUS = ["proposed", "approved", "rejected", "superseded", "retired"] as const;
export const FIELDS = [
  "narrative-distance", "viewpoint", "sentence-length", "sentence-length-variation", "paragraph-length", "paragraph-length-variation",
  "dialogue-density", "dialogue-attribution", "dialogue-interruptions", "punctuation", "contractions", "lexical-choices", "humour",
  "emotional-restraint", "subtext", "character-language", "physical-gestures", "description-density", "figurative-language",
  "repeated-sentence-architecture", "repeated-openings-conclusions", "explanatory-narration", "artificial-emotional-significance",
  "stock-romantic-imagery", "artificial-suspense", "over-explanation", "atmospheric-description", "competence-agency", "narrative-specificity",
] as const;
export type Field = (typeof FIELDS)[number];

export interface Evidence {
  readonly id: string;
  readonly author: string;
  readonly quality: (typeof QUALITY)[number];
  readonly provenance: (typeof PROVENANCE)[number];
  readonly file: string | null;
  readonly reason: string | null;
  readonly scope: string;
  /** Set on references that need the author's approval before any use; absent on earlier evidence. */
  readonly status?: string;
  readonly origin?: Origin;
}
export interface Rule {
  readonly id: string;
  readonly author: string;
  readonly kind: (typeof RULE_KINDS)[number];
  readonly scope: string;
  readonly text: string;
  readonly status: (typeof RULE_STATUS)[number];
  readonly fields: readonly Field[];
  readonly supports: readonly string[];
  readonly contradicts: readonly string[];
  readonly exceptionTo: string | null;
  readonly supersedes: string | null;
  readonly decidedBy: string | null;
  readonly authorWords: string | null;
  readonly origin: string;
  readonly type?: RuleType;
  readonly layer?: RuleLayer;
  /** Broader rule this one replaces within its own narrower scope (the broader rule stays approved elsewhere). */
  readonly overrides?: string;
  /** Last day (YYYY-MM-DD) a temporary rule applies. */
  readonly until?: string;
  /** Rules the author or assistant has recorded as incompatible with this one. */
  readonly conflictsWith?: readonly string[];
}
export interface StyleState { readonly evidence: readonly Evidence[]; readonly rules: readonly Rule[]; readonly problems: readonly string[]; readonly version: number }

type PMap = Record<string, Plain>;
const isMap = (x: Plain | undefined): x is PMap => typeof x === "object" && x !== null && !Array.isArray(x);
const s = (m: PMap, k: string): string | null => (typeof m[k] === "string" ? (m[k] as string) : null);
const ls = (m: PMap, k: string): string[] => (Array.isArray(m[k]) ? (m[k] as Plain[]).filter((x): x is string => typeof x === "string") : []);
function pick<T extends string>(m: PMap, k: string, w: string, vals: readonly T[], d?: T): T {
  const v = s(m, k) ?? d;
  if (v === undefined || !(vals as readonly string[]).includes(v)) throw new Error(`${w}: ${k} must be one of ${vals.join(", ")}`);
  return v as T;
}
const SCOPE_RE = /^(general|narrator|genre:[\w-]+|book:[\w-]+|character:[\w-]+\/[\w-]+|context:[\w-]+|scene:[\w-]+\/[\w-]+)$/;

export const styleDir = (vault: string) => path.join(vault, "author", "style");
export function readList(abs: string): PMap[] {
  if (!fs.existsSync(abs)) return [];
  const raw = decodeStrict(fs.readFileSync(abs));
  if (raw.split("\n").every((l) => l.trim() === "" || l.trim().startsWith("#"))) return [];
  const p = toPlain(parseYaml(raw));
  if (!Array.isArray(p)) throw new Error(`${path.basename(abs)}: expected a list`);
  return p.map((x, i) => { if (!isMap(x)) throw new Error(`${path.basename(abs)}[${i}]: expected a record`); return x; });
}

export function loadStyle(vault: string): StyleState {
  const author = readMarker(vault).author;
  const dir = styleDir(vault);
  const problems: string[] = [];
  const evidence: Evidence[] = [];
  const rules: Rule[] = [];
  const guard = (w: string, f: () => void) => { try { f(); } catch (e) { problems.push(e instanceof Error ? e.message : `${w}: invalid`); } };
  guard("evidence.yaml", () => readList(path.join(dir, "evidence.yaml")).forEach((m, i) => guard(`evidence[${i}]`, () => {
    const w = `evidence[${i}]`;
    const e: Evidence = { id: s(m, "id") ?? "", author: s(m, "author") ?? "", quality: pick(m, "quality", w, QUALITY), provenance: pick(m, "provenance", w, PROVENANCE, "unknown"), file: s(m, "file"), reason: s(m, "reason"), scope: s(m, "scope") ?? "general", ...(s(m, "status") ? { status: pick(m, "status", w, ["proposed", "approved", "rejected", "retired"] as const) } : {}), ...(s(m, "origin") ? { origin: pick(m, "origin", w, ORIGINS) } : {}) };
    if (!e.id) throw new Error(`${w}: id is required`);
    if (e.author !== author) throw new Error(`${w} (${e.id}): belongs to ${e.author || "no author"}, not this vault's author; refused, never merged`);
    if (e.quality === "negative" && !e.reason) throw new Error(`${w} (${e.id}): a negative example needs a reason`);
    if (!SCOPE_RE.test(e.scope)) throw new Error(`${w} (${e.id}): scope '${e.scope}' is not recognised`);
    if (e.origin && ORIGIN_PROVENANCE[e.origin] !== e.provenance) throw new Error(`${w} (${e.id}): origin ${e.origin} does not agree with provenance ${e.provenance}`);
    if (e.file && (e.file.includes("..") || path.isAbsolute(e.file))) throw new Error(`${w} (${e.id}): file must be inside the vault`);
    evidence.push(e);
  })));
  guard("rules.yaml", () => readList(path.join(dir, "rules.yaml")).forEach((m, i) => guard(`rules[${i}]`, () => {
    const w = `rules[${i}]`;
    const r: Rule = {
      id: s(m, "id") ?? "", author: s(m, "author") ?? "", kind: pick(m, "kind", w, RULE_KINDS), scope: s(m, "scope") ?? "general", text: s(m, "text") ?? "",
      status: pick(m, "status", w, RULE_STATUS, "proposed"), fields: ls(m, "fields").map((f) => { if (!(FIELDS as readonly string[]).includes(f)) throw new Error(`${w}: unknown field ${f}`); return f as Field; }),
      supports: ls(m, "supports"), contradicts: ls(m, "contradicts"), exceptionTo: s(m, "exceptionTo"), supersedes: s(m, "supersedes"),
      decidedBy: s(m, "decidedBy"), authorWords: s(m, "authorWords"), origin: s(m, "origin") ?? "assistant",
      ...(s(m, "type") ? { type: pick(m, "type", w, RULE_TYPES) } : {}), ...(s(m, "layer") ? { layer: pick(m, "layer", w, RULE_LAYERS) } : {}),
      ...(s(m, "overrides") ? { overrides: s(m, "overrides")! } : {}), ...(s(m, "until") ? { until: s(m, "until")! } : {}), ...(ls(m, "conflictsWith").length ? { conflictsWith: ls(m, "conflictsWith") } : {}),
    };
    if (r.until && !/^\d{4}-\d{2}-\d{2}$/.test(r.until)) throw new Error(`${w} (${r.id}): until must be a date, YYYY-MM-DD`);
    if (!r.id || !r.text) throw new Error(`${w}: id and text are required`);
    if (r.author !== author) throw new Error(`${w} (${r.id}): belongs to ${r.author || "no author"}, not this vault's author; refused, never merged`);
    if (!SCOPE_RE.test(r.scope)) throw new Error(`${w} (${r.id}): scope '${r.scope}' is not recognised`);
    if (r.kind === "exception" && !r.exceptionTo) throw new Error(`${w} (${r.id}): an exception must name the rule it is an exception to`);
    if (r.status === "approved" && !r.decidedBy) throw new Error(`${w} (${r.id}): approved without a recorded decision`);
    rules.push(r);
  })));
  const ids = new Set(evidence.map((e) => e.id));
  for (const r of rules) for (const x of [...r.supports, ...r.contradicts]) if (!ids.has(x)) problems.push(`rule ${r.id}: evidence ${x} does not exist`);
  const rids = new Set(rules.map((r) => r.id));
  for (const r of rules) for (const x of [r.exceptionTo, r.supersedes, r.overrides, ...(r.conflictsWith ?? [])]) if (x && !rids.has(x)) problems.push(`rule ${r.id}: refers to rule ${x}, which does not exist`);
  return { evidence, rules, problems, version: currentVersion(vault) };
}

// ---------- which rules apply ----------

export interface ApplyContext { readonly book: string | null; readonly characters: readonly string[]; readonly genre: string | null; readonly contexts: readonly string[]; readonly narrator: boolean; readonly scene?: string }

/** True when a scope covers this context. A character or scene scope applies only within its own book. */
export function scopeApplies(sc: string, ctx: ApplyContext): boolean {
  if (sc === "general") return true;
  if (sc === "narrator") return ctx.narrator;
  const [k, v] = [sc.slice(0, sc.indexOf(":")), sc.slice(sc.indexOf(":") + 1)];
  if (k === "genre") return v === ctx.genre;
  if (k === "book") return v === ctx.book;
  if (k === "context") return ctx.contexts.includes(v);
  if (k === "character") { const [b, c] = v.split("/"); return b === ctx.book && ctx.characters.includes(c!); }
  if (k === "scene") return ctx.book !== null && ctx.scene !== undefined && v === `${ctx.book}/${ctx.scene}`;
  return false;
}

/** Approved, non-superseded, non-retired rules for a context. A character rule applies only within its own book. */
export function applicableRules(st: StyleState, ctx: ApplyContext): { rule: Rule; exceptions: Rule[] }[] {
  const superseded = new Set(st.rules.filter((r) => r.status === "approved" && r.supersedes).map((r) => r.supersedes!));
  const live = st.rules.filter((r) => r.status === "approved" && !superseded.has(r.id));
  const applies = (sc: string): boolean => scopeApplies(sc, ctx);
  return live.filter((r) => r.kind !== "exception" && applies(r.scope)).map((rule) => ({ rule, exceptions: live.filter((x) => x.kind === "exception" && x.exceptionTo === rule.id && applies(x.scope)) }));
}

// ---------- measurement ----------

export interface Measure { readonly field: Field; readonly value: string; readonly basis: readonly string[]; readonly note: string }

const sentencesOf = (t: string) => t.replace(/\s+/g, " ").split(/(?<=[.!?]["\u201d\u2019]?)\s+(?=["\u201c\u2018]?[A-Z])/).filter((x) => /\w/.test(x));
const wordsOf = (t: string) => t.match(/[\p{L}\p{N}][\p{L}\p{N}'\u2019-]*/gu) ?? [];
const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / Math.max(1, xs.length);
const sd = (xs: number[]) => { const m = mean(xs); return Math.sqrt(mean(xs.map((x) => (x - m) ** 2))); };
const r1 = (x: number) => Math.round(x * 10) / 10;

/**
 * Measures only what can be counted, only from author-written gold or silver evidence. Every other
 * field is reported UNKNOWN with the reason; nothing is estimated from negative feedback.
 */
export function measureProfile(vault: string, st: StyleState): { measured: Measure[]; unknown: { field: Field; reason: string }[]; basis: string[]; refused: { id: string; reason: string }[] } {
  const refused: { id: string; reason: string }[] = [];
  const usable = st.evidence.filter((e) => {
    if (e.provenance !== "author") { refused.push({ id: e.id, reason: `provenance ${e.provenance}: never measured as the author's style` }); return false; }
    if (e.quality !== "gold" && e.quality !== "silver") { refused.push({ id: e.id, reason: `quality ${e.quality}: only gold and silver are measured` }); return false; }
    if (e.status !== undefined && e.status !== "approved") { refused.push({ id: e.id, reason: `reference ${e.status}: the author has not approved its use` }); return false; }
    if (!e.file) { refused.push({ id: e.id, reason: "no text file" }); return false; }
    return true;
  });
  const texts = usable.map((e) => ({ id: e.id, text: canonicalProse(decodeStrict(fs.readFileSync(path.join(vault, e.file!)))).replace(/^---\n[\s\S]*?\n---\n/, "") }));
  const basis = texts.map((t) => t.id);
  const all = texts.map((t) => t.text).join("\n\n");
  const countable: Field[] = ["sentence-length", "sentence-length-variation", "paragraph-length", "paragraph-length-variation", "dialogue-density", "contractions", "punctuation"];
  const unknown = FIELDS.filter((f) => !countable.includes(f) || !texts.length).map((field) => ({ field, reason: !texts.length ? "no author-written gold or silver evidence" : "not measurable by counting; needs author-approved rules or examples" }));
  if (!texts.length) return { measured: [], unknown, basis, refused };
  const words = wordsOf(all);
  const sl = sentencesOf(all).map((x) => wordsOf(x).length);
  const paras = all.split(/\n\s*\n/).filter((p) => /\w/.test(p)).map((p) => wordsOf(p).length);
  const quoted = (all.match(/["\u201c][^"\u201d]*["\u201d]/g) ?? []).map((q) => wordsOf(q).length).reduce((a, b) => a + b, 0);
  const contr = words.filter((w) => /\p{L}['\u2019](s|t|re|ve|ll|d|m)$/iu.test(w)).length;
  const per1000 = (re: RegExp) => r1(((all.match(re) ?? []).length / Math.max(1, words.length)) * 1000);
  const n = `${words.length} words from ${basis.length} author-written example(s); small samples are indicative only`;
  return {
    measured: [
      { field: "sentence-length", value: `mean ${r1(mean(sl))} words, median ${[...sl].sort((a, b) => a - b)[Math.floor(sl.length / 2)] ?? 0}`, basis, note: n },
      { field: "sentence-length-variation", value: `sd ${r1(sd(sl))} words; shortest ${Math.min(...sl)}, longest ${Math.max(...sl)}`, basis, note: n },
      { field: "paragraph-length", value: `mean ${r1(mean(paras))} words over ${paras.length} paragraphs`, basis, note: n },
      { field: "paragraph-length-variation", value: `sd ${r1(sd(paras))} words`, basis, note: n },
      { field: "dialogue-density", value: `${r1((quoted / Math.max(1, words.length)) * 100)}% of words inside quotation marks`, basis, note: n },
      { field: "contractions", value: `${r1((contr / Math.max(1, words.length)) * 1000)} per 1000 words`, basis, note: n },
      { field: "punctuation", value: `per 1000 words: semicolons ${per1000(/;/g)}, colons ${per1000(/:/g)}, dashes ${per1000(/\u2014|\u2013| - /g)}, ellipses ${per1000(/\.\.\.|\u2026/g)}, exclamations ${per1000(/!/g)}, questions ${per1000(/\?/g)}`, basis, note: n },
    ],
    unknown, basis, refused,
  };
}

// ---------- versioned writes, decisions and rollback ----------

function versionsDir(vault: string) { return path.join(styleDir(vault), "versions"); }
function currentVersion(vault: string): number {
  const d = versionsDir(vault);
  if (!fs.existsSync(d)) return 0;
  const n = fs.readdirSync(d).map((x) => /^v(\d{4})$/.exec(x)?.[1]).filter((x): x is string => !!x).map(Number);
  return n.length ? Math.max(...n) : 0;
}
const vname = (v: number) => `v${String(v).padStart(4, "0")}`;
const EMPTY = (f: string) => `# ${STYLE_FORMAT} ${f}. (empty)\n`;

function toYamlList(items: readonly Plain[]): string {
  if (!items.length) return "";
  return serialiseYaml({ items }).split("\n").slice(1).map((l) => l.slice(2)).join("\n");
}

/** Immutable copy of both files, verbatim, plus meta.yaml: author/style/versions/vNNNN/. */
export function snapshot(vault: string, reason: string, clock: () => Date): number {
  const dir = styleDir(vault);
  const v = currentVersion(vault) + 1;
  const base = `author/style/versions/${vname(v)}/`;
  const opts = { allowed: [base], op: "style-version", actor: "assistant" as const, clock };
  for (const f of ["evidence.yaml", "rules.yaml"]) {
    const abs = path.join(dir, f);
    safeWrite(vault, `${base}${f}`, fs.existsSync(abs) ? decodeStrict(fs.readFileSync(abs)) : EMPTY(f), { kind: "absent" }, opts);
  }
  safeWrite(vault, `${base}meta.yaml`, serialiseYaml({ format: STYLE_FORMAT, version: String(v), at: clock().toISOString(), reason }), { kind: "absent" }, opts);
  return v;
}

export function writeFile(vault: string, f: "evidence.yaml" | "rules.yaml", items: readonly Plain[], clock: () => Date): void {
  const rel = `author/style/${f}`;
  const abs = path.join(vault, rel);
  const content = `# ${STYLE_FORMAT} ${f}. Proposed entries do nothing until the author approves them.\n${toYamlList(items)}`;
  safeWrite(vault, rel, content, fs.existsSync(abs) ? { kind: "sha256", value: rawSha(fs.readFileSync(abs)) } : { kind: "absent" }, { allowed: ["author/style/"], op: "style-record", actor: "assistant", clock });
}

function nextId(prefix: string, ids: readonly string[]): string {
  const n = ids.filter((x) => x.startsWith(prefix)).map((x) => Number(x.slice(prefix.length))).filter(Number.isFinite);
  return `${prefix}${String((n.length ? Math.max(...n) : 0) + 1).padStart(4, "0")}`;
}

export function mustBeClean(vault: string): StyleState {
  const st = loadStyle(vault);
  if (st.problems.length) throw new Error(`STYLE_RECORD_INVALID: ${st.problems.join("; ")}`);
  return st;
}

export function addEvidence(vault: string, e: Omit<Evidence, "id" | "author" | "status">, clock: () => Date, extra: Readonly<Record<string, Plain>> = {}): string {
  const st = mustBeClean(vault);
  if (st.version === 0) snapshot(vault, "baseline before first change", clock);
  const id = nextId("EV-", st.evidence.map((x) => x.id));
  const items = readList(path.join(styleDir(vault), "evidence.yaml"));
  const rec: PMap = { id, author: readMarker(vault).author, quality: e.quality, provenance: e.provenance, scope: e.scope };
  if (e.file) rec["file"] = e.file;
  if (e.reason) rec["reason"] = e.reason;
  Object.assign(rec, extra);
  writeFile(vault, "evidence.yaml", [...items, rec], clock);
  mustBeClean(vault);
  snapshot(vault, `evidence ${id} added`, clock);
  return id;
}

export function proposeRule(vault: string, r: { kind: Rule["kind"]; scope: string; text: string; fields?: Field[]; supports?: string[]; contradicts?: string[]; exceptionTo?: string; supersedes?: string }, clock: () => Date, extra: Readonly<Record<string, Plain>> = {}): string {
  const st = mustBeClean(vault);
  if (st.version === 0) snapshot(vault, "baseline before first change", clock);
  const id = nextId("SR-", st.rules.map((x) => x.id));
  const rec: PMap = { id, author: readMarker(vault).author, kind: r.kind, scope: r.scope, text: r.text, status: "proposed", origin: "assistant" };
  if (r.fields?.length) rec["fields"] = r.fields;
  if (r.supports?.length) rec["supports"] = r.supports;
  if (r.contradicts?.length) rec["contradicts"] = r.contradicts;
  if (r.exceptionTo) rec["exceptionTo"] = r.exceptionTo;
  if (r.supersedes) rec["supersedes"] = r.supersedes;
  Object.assign(rec, extra);
  // A positive rule resting only on negative evidence is refused: negative feedback alone does not establish a fingerprint.
  const sup = (r.supports ?? []).map((x) => st.evidence.find((e) => e.id === x));
  if (r.kind !== "exception" && sup.length && sup.every((e) => e?.quality === "negative") && !/^(avoid|do not|don't|never)\b/i.test(r.text.trim())) {
    throw new Error("NEGATIVE_ONLY: a positive rule cannot rest on negative evidence alone; phrase it as something to avoid, or add positive evidence");
  }
  writeFile(vault, "rules.yaml", [...readList(path.join(styleDir(vault), "rules.yaml")), rec], clock);
  mustBeClean(vault);
  snapshot(vault, `rule ${id} proposed`, clock);
  return id;
}

export type StyleDecision = "approved" | "rejected" | "retired";
export function decideRule(vault: string, id: string, decision: StyleDecision, src: DecisionSource, clock: () => Date): void {
  if (src.kind === "transcribed") {
    if (readMarker(vault).scopePolicy === "terminal-only") throw new Error("AUTHOR_TERMINAL_REQUIRED: this vault records style decisions only from the author's own terminal");
    if (src.words.trim().length < 3) throw new Error("AUTHOR_WORDS_REQUIRED: record the author's own words for this decision");
  }
  mustBeClean(vault);
  const items = readList(path.join(styleDir(vault), "rules.yaml"));
  const cur = items.find((m) => m["id"] === id);
  if (!cur) throw new Error(`UNKNOWN_RULE: ${id}`);
  const status = cur["status"];
  if (decision === "retired" ? status !== "approved" : status !== "proposed") throw new Error(`INVALID_TRANSITION: ${id} is ${String(status)}; cannot become ${decision}`);
  const old = decision === "approved" && typeof cur["supersedes"] === "string" ? cur["supersedes"] : null;
  // Rules that point at the replaced rule follow it to its replacement, or they would silently stop applying.
  const follow = (m: PMap): PMap => {
    if (old === null || (m["status"] !== "approved" && m["status"] !== "proposed")) return m;
    const o: PMap = { ...m };
    for (const k of ["exceptionTo", "overrides"]) if (o[k] === old) o[k] = id;
    if (ls(m, "conflictsWith").includes(old)) o["conflictsWith"] = [...new Set(ls(m, "conflictsWith").map((x) => (x === old ? id : x)))];
    return o;
  };
  const next = items.map((m) => {
    if (m === cur) {
      const o: PMap = { ...m, status: decision, decidedBy: decidedByText(src, clock) };
      if (src.kind === "transcribed") o["authorWords"] = src.words;
      return o;
    }
    // Approving a superseding rule marks the old one superseded (its text is kept).
    if (decision === "approved" && typeof cur["supersedes"] === "string" && m["id"] === cur["supersedes"] && m["status"] === "approved") return { ...m, status: "superseded" };
    return follow(m);
  });
  writeFile(vault, "rules.yaml", next, clock);
  mustBeClean(vault);
  snapshot(vault, `rule ${id} ${decision}`, clock);
}

export function listVersions(vault: string): { version: number; at: string; reason: string }[] {
  const d = versionsDir(vault);
  if (!fs.existsSync(d)) return [];
  return fs.readdirSync(d).filter((x) => /^v\d{4}$/.test(x)).sort().map((x) => {
    const m = toPlain(parseYaml(decodeStrict(fs.readFileSync(path.join(d, x, "meta.yaml"))))) as PMap;
    return { version: Number(s(m, "version")), at: s(m, "at") ?? "", reason: s(m, "reason") ?? "" };
  });
}

/** Restores an earlier version's files as a new version. Requires the author's decision like any other change. */
export function rollback(vault: string, to: number, src: DecisionSource, clock: () => Date): number {
  if (src.kind === "transcribed" && readMarker(vault).scopePolicy === "terminal-only") throw new Error("AUTHOR_TERMINAL_REQUIRED: this vault records style decisions only from the author's own terminal");
  if (src.kind === "transcribed" && src.words.trim().length < 3) throw new Error("AUTHOR_WORDS_REQUIRED: record the author's own words for this rollback");
  const src0 = path.join(versionsDir(vault), vname(to));
  if (!Number.isInteger(to) || !fs.existsSync(path.join(src0, "meta.yaml"))) throw new Error(`UNKNOWN_VERSION: ${to}`);
  for (const name of ["evidence.yaml", "rules.yaml"]) {
    const rel = `author/style/${name}`;
    const abs = path.join(vault, rel);
    const content = decodeStrict(fs.readFileSync(path.join(src0, name)));
    safeWrite(vault, rel, content, fs.existsSync(abs) ? { kind: "sha256", value: rawSha(fs.readFileSync(abs)) } : { kind: "absent" }, { allowed: ["author/style/"], op: "style-rollback", actor: "assistant", clock });
  }
  mustBeClean(vault);
  return snapshot(vault, `rollback to v${to} (${src.kind === "transcribed" ? `transcribed: ${src.words}` : decidedByText(src, clock)})`, clock);
}
