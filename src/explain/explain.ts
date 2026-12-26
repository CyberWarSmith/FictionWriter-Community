/**
 * Author-facing diagnostics and corrections.
 *
 * Turns an engine issue (a code and a JSON pointer) into an explanation an author can act on:
 * what is wrong, where, what the manuscript says, what the record says, whether the disagreement is
 * definite or inferred, why it matters, the correction choices, a recommendation only when the
 * evidence supports one, whether a choice changes prose, metadata or both, and whether it is a
 * material creative decision.
 *
 * Evidence rule: every quotation is an exact substring of the scene text; nothing is paraphrased as a
 * quote. When the text does not settle the question, the explanation says so and makes no
 * recommendation. Prose is never changed by a correction here: a prose change is always an author or
 * scoped-assistant revision. Pure: no files, no clock, no model.
 */
import { ISSUE_CODES, type IssueCode } from "../core/codes.js";
import type { Issue } from "../core/issue.js";

export type Basis = "definite" | "inferred" | "unresolved";
export type ChangeKind = "metadata" | "prose" | "both" | "none";

export interface Patch { readonly op: "set" | "remove"; readonly path: string; readonly value?: unknown }

export interface Choice {
  readonly id: string;
  readonly label: string;
  readonly changes: ChangeKind;
  /** True when choosing it decides something about the story (canon, knowledge, plot). */
  readonly creativeDecision: boolean;
  /** Metadata patches the tool can apply after the author agrees. Absent for prose changes. */
  readonly patches?: readonly Patch[];
}

export interface Quote { readonly sceneId: string; readonly text: string; readonly line: number }

export interface Diagnostic {
  readonly id: string;
  readonly code: string;
  readonly pointer: string;
  readonly severity: string;
  readonly title: string;
  readonly where: { readonly sceneId: string | null; readonly chapter: number | null; readonly record: string };
  readonly manuscript: readonly Quote[];
  readonly manuscriptNote: string | null;
  readonly record: string | null;
  readonly canon: string | null;
  readonly basis: Basis;
  readonly why: string;
  readonly choices: readonly Choice[];
  readonly recommended: { readonly choice: string; readonly reason: string } | null;
  readonly cannotResolve: string | null;
}

type Obj = Record<string, unknown>;
const isObj = (x: unknown): x is Obj => typeof x === "object" && x !== null && !Array.isArray(x);
const arr = (x: unknown): unknown[] => (Array.isArray(x) ? x : []);
const s = (x: unknown): string => (typeof x === "string" ? x : x === undefined || x === null ? "" : JSON.stringify(x));

export function parsePointer(p: string): string[] {
  if (p === "") return [];
  return p.slice(1).split("/").map((t) => t.replaceAll("~1", "/").replaceAll("~0", "~"));
}
export function getAt(root: unknown, p: string): unknown {
  let cur: unknown = root;
  for (const t of parsePointer(p)) {
    if (Array.isArray(cur)) cur = cur[Number(t)];
    else if (isObj(cur)) cur = cur[t];
    else return undefined;
  }
  return cur;
}

/** Exact, case-insensitive occurrences of `needle` in a scene, each returned as its whole sentence. */
export function findInText(sceneId: string, text: string, needle: string): Quote[] {
  if (!needle.trim()) return [];
  const out: Quote[] = [];
  const lower = text.toLowerCase();
  const n = needle.toLowerCase();
  let from = 0;
  for (;;) {
    const at = lower.indexOf(n, from);
    if (at < 0) break;
    // Whole-word boundaries so "six" does not match "sixty".
    const before = text[at - 1] ?? " ";
    const after = text[at + needle.length] ?? " ";
    if (!/[A-Za-z0-9]/.test(before) && !/[A-Za-z0-9]/.test(after)) {
      let st = at; while (st > 0 && !/[.!?\n]/.test(text[st - 1]!)) st--;
      let en = at + needle.length; while (en < text.length && !/[.!?\n]/.test(text[en]!)) en++;
      if (en < text.length && /[.!?]/.test(text[en]!)) en++;
      while (en < text.length && /["'\u201d\u2019]/.test(text[en]!)) en++;
      const quote = text.slice(st, en).trim();
      out.push({ sceneId, text: quote.length > 240 ? `${quote.slice(0, 237)}...` : quote, line: text.slice(0, at).split("\n").length });
    }
    from = at + n.length;
  }
  return out;
}

function nearestIds(id: string, pool: readonly string[]): string[] {
  const d = (a: string, b: string): number => {
    const m = Array.from({ length: b.length + 1 }, (_, i) => i);
    for (let i = 1; i <= a.length; i++) {
      let prev = m[0]!; m[0] = i;
      for (let j = 1; j <= b.length; j++) { const t = m[j]!; m[j] = Math.min(m[j]! + 1, m[j - 1]! + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1)); prev = t; }
    }
    return m[b.length]!;
  };
  return pool.map((p) => [p, d(id, p)] as const).filter(([, k]) => k <= Math.max(2, Math.floor(id.length / 3))).sort((a, b) => a[1] - b[1] || a[0].localeCompare(b[0])).map(([p]) => p).slice(0, 3);
}

interface Book { scenes: Obj[]; facts: Obj[]; states: Obj[]; characters: Obj[]; relationships: Obj[] }
function bookOf(envelope: unknown): Book {
  const b = isObj(envelope) && isObj(envelope["book"]) ? envelope["book"] : {};
  const g = (k: string): Obj[] => arr(b[k]).filter(isObj);
  return { scenes: g("scenes"), facts: g("facts"), states: g("states"), characters: g("characters"), relationships: g("relationships") };
}
const nameOf = (b: Book, id: string): string => s(b.characters.find((c) => c["id"] === id)?.["name"]) || id;
const sceneLabel = (sc: Obj | undefined): string => (sc ? `scene ${s(sc["id"])} (chapter ${s(sc["chapter"])})` : "an unknown scene");
const factText = (f: Obj): string => `${s(f["subject"])} ${s(f["key"])} = "${s(f["value"])}"`;

const WHY: Partial<Record<IssueCode, string>> = {
  CANON_CONFLICT: "Readers notice when a settled detail changes without a reason, and later checks rely on the record being right.",
  KNOWLEDGE_EARLY: "A character acting on something before they could know it breaks the reader's trust in the viewpoint.",
  CLAIM_EARLY: "The scene relies on a detail the story has not established yet.",
  UNKNOWN_CHARACTER: "The record points at a character that does not exist, so checks that depend on it are skipped.",
  UNKNOWN_SCENE: "The record points at a scene that does not exist, so checks that depend on it are skipped.",
  UNKNOWN_FACT: "The record points at a fact that does not exist, so checks that depend on it are skipped.",
  DEPENDENCY_ORDER: "A scene depends on something that only happens later in the reading order.",
  TIME_ORDER: "Story days go backwards in the reading order; this is either a flashback (not yet supported) or a slip.",
  CHAPTER_ORDER: "Chapter numbers go backwards in the reading order.",
  EM_DASH: "Your house style excludes em dashes.",
  PHRASE: "The same four-word sequence occurs three or more times in the scene; it may be a deliberate echo or motif, or an accidental repetition.",
  OPENING: "Three or more sentences start with the same two words; deliberate rhythm or habit, you decide.",
  GESTURE: "The same gesture appears three or more times in the scene.",
  HANDOFF_OPEN: "A passage reserved for you is still unwritten, so the book cannot be complete.",
  APPROVAL_MISSING: "The book has no approval; only you can give one.",
  APPROVAL_STALE: "Something changed after your approval; only you can re-approve.",
  FACT_NOT_APPROVED: "A detail the scene relies on is still a proposal, not canon.",
  TEXT_EMPTY: "The scene has no prose yet.",
  RESERVED_MARKER: "The prose contains a marker reserved for the engine.",
};

type IssueIn = Pick<Issue, "code" | "path" | "sceneId" | "severity"> & { readonly locations?: Issue["locations"] };

const TITLE: Partial<Record<IssueCode, string>> = {
  PHRASE: "A repeated four-word phrase", OPENING: "Repeated sentence openings", GESTURE: "A repeated gesture", EM_DASH: "An em dash",
  TEXT_EMPTY: "No prose yet", HANDOFF_OPEN: "An unwritten author-reserved passage", APPROVAL_STALE: "A change since your approval",
  DEPENDENCY_ORDER: "A scene depends on a later scene", TIME_ORDER: "Story days run backwards", CHAPTER_ORDER: "Chapter numbers run backwards",
  RESERVED_MARKER: "A reserved marker in the prose", FACT_NOT_APPROVED: "A detail that is still only a proposal",
};

export function explainIssue(envelope: unknown, issue: IssueIn, idx = 0): Diagnostic {
  const b = bookOf(envelope);
  const segs = parsePointer(issue.path);
  const code = issue.code as IssueCode;
  const id = `D${String(idx + 1).padStart(3, "0")}`;
  const sceneIdx = segs[1] === "scenes" ? Number(segs[2]) : -1;
  const scene = sceneIdx >= 0 ? b.scenes[sceneIdx] : issue.sceneId ? b.scenes.find((x) => x["id"] === issue.sceneId) : undefined;
  const base = {
    id, code: issue.code, pointer: issue.path, severity: issue.severity,
    where: { sceneId: scene ? s(scene["id"]) : issue.sceneId, chapter: scene && typeof scene["chapter"] === "number" ? scene["chapter"] : null, record: issue.path },
    why: WHY[code] ?? "See the engine's catalogue entry for this code.",
  };
  const generic = (title: string, extra: Partial<Diagnostic> = {}): Diagnostic => ({
    ...base, title, manuscript: [], manuscriptNote: null, record: null, canon: null, basis: "definite", choices: [], recommended: null, cannotResolve: null, ...extra,
  });

  // A scene claim that disagrees with locked canon.
  if (code === "CANON_CONFLICT" && segs[1] === "scenes" && segs[3] === "claims") {
    const claim = isObj(getAt(envelope, `/book/scenes/${segs[2]}/claims/${segs[4]}`)) ? (getAt(envelope, `/book/scenes/${segs[2]}/claims/${segs[4]}`) as Obj) : {};
    const fact = b.facts.find((f) => f["id"] === claim["factId"]);
    const recorded = s(claim["value"]);
    const canonV = fact ? s(fact["value"]) : "";
    const text = s(scene?.["text"]);
    const sid = s(scene?.["id"]);
    const hitsRecord = findInText(sid, text, recorded);
    const hitsCanon = findInText(sid, text, canonV);
    const fixRecord: Choice = { id: "fix-record", label: `Correct the scene's continuity record to "${canonV}" and leave the manuscript unchanged`, changes: "metadata", creativeDecision: false, patches: [{ op: "set", path: issue.path, value: canonV }] };
    const reviseProse: Choice = { id: "revise-prose", label: `Revise the prose to say "${canonV}" (an author edit or a scoped revision)`, changes: "prose", creativeDecision: false };
    const changeCanon: Choice = { id: "change-canon", label: `Make "${recorded}" the established value instead (changes canon for every scene; your decision)`, changes: "metadata", creativeDecision: true };
    const both = hitsRecord.length > 0 && hitsCanon.length > 0;
    const title = `${sceneLabel(scene)} records ${fact ? `${nameOf(b, s(fact["subject"]))}'s ${s(fact["key"])}` : s(claim["factId"])} as "${recorded}", but the established canon says "${canonV}".`;
    if (hitsCanon.length > 0 && hitsRecord.length === 0) {
      return generic(title, {
        manuscript: hitsCanon, record: recorded, canon: canonV, basis: "definite",
        manuscriptNote: `The scene text says "${canonV}", which agrees with canon; "${recorded}" does not appear in the scene.`,
        choices: [fixRecord, changeCanon], recommended: { choice: "fix-record", reason: "The manuscript and canon agree; only the continuity record is wrong, so correcting it changes nothing a reader sees." },
      });
    }
    if (hitsRecord.length > 0 && hitsCanon.length === 0) {
      return generic(title, {
        manuscript: hitsRecord, record: recorded, canon: canonV, basis: "definite",
        manuscriptNote: `The scene text says "${recorded}", which contradicts canon ("${canonV}").`,
        choices: [reviseProse, changeCanon], recommended: null,
        cannotResolve: "Whether the prose or the canon should change is a story decision; the evidence cannot settle it.",
      });
    }
    return generic(title, {
      manuscript: both ? [...hitsRecord, ...hitsCanon] : [], record: recorded, canon: canonV, basis: "unresolved",
      manuscriptNote: both ? `The scene text contains both "${recorded}" and "${canonV}".` : `Neither "${recorded}" nor "${canonV}" appears verbatim in the scene (it may be worded differently).`,
      choices: [fixRecord, reviseProse, changeCanon], recommended: null,
      cannotResolve: "The text does not show which value the scene intends; please read the passage and choose.",
    });
  }

  // Two locked facts disagree.
  if (code === "CANON_CONFLICT" && segs[1] === "facts") {
    const f = b.facts[Number(segs[2])];
    const rivals = f ? b.facts.filter((g) => g !== f && g["subject"] === f["subject"] && g["key"] === f["key"] && g["status"] === "locked") : [];
    return generic(`Two established facts disagree: ${f ? factText(f) : issue.path} versus ${rivals.map(factText).join(", ") || "another fact"}.`, {
      record: f ? s(f["value"]) : null, canon: rivals.map((r) => s(r["value"])).join(", ") || null, basis: "definite",
      choices: (f ? [f, ...rivals] : []).map((x) => ({ id: `keep-${s(x["id"])}`, label: `Keep "${s(x["value"])}" (${s(x["id"])}) and retire the other value`, changes: "metadata" as const, creativeDecision: true })),
      cannotResolve: "Which value is true is a story decision.",
    });
  }

  // A character knows something before it exists in the story.
  if (code === "KNOWLEDGE_EARLY" && segs[1] === "states") {
    const st = b.states[Number(segs[2])];
    const factId = s(getAt(envelope, issue.path));
    const fact = b.facts.find((f) => f["id"] === factId);
    const who = st ? nameOf(b, s(st["characterId"])) : "a character";
    const stScene = st ? b.scenes.find((x) => x["id"] === st["fromScene"]) : undefined;
    const quotes = fact && stScene ? findInText(s(stScene["id"]), s(stScene["text"]), s(fact["value"])) : [];
    return generic(`${who}'s knowledge from ${sceneLabel(stScene)} includes ${fact ? factText(fact) : factId}, but that fact is only established from scene ${s(fact?.["fromScene"])}.`, {
      where: { ...base.where, sceneId: stScene ? s(stScene["id"]) : null },
      manuscript: quotes, record: `${who} knows ${factId} from ${s(st?.["fromScene"])}`, canon: fact ? `${factId} established from ${s(fact["fromScene"])}` : null,
      basis: quotes.length ? "inferred" : "definite",
      manuscriptNote: quotes.length ? `The value appears in that scene's text; check whether ${who} actually hears or says it there.` : `The value does not appear verbatim in that scene's text.`,
      choices: [
        { id: "remove-knowledge", label: `Remove ${factId} from ${who}'s knowledge at that point (the record was early)`, changes: "metadata", creativeDecision: false, patches: [{ op: "remove", path: issue.path }] },
        { id: "move-fact-earlier", label: `Establish ${factId} earlier, from ${s(st?.["fromScene"])} (changes when the story reveals it)`, changes: "metadata", creativeDecision: true, ...(fact ? { patches: [{ op: "set", path: `/book/facts/${b.facts.indexOf(fact)}/fromScene`, value: s(st?.["fromScene"]) }] } : {}) },
      ],
      recommended: quotes.length === 0 ? { choice: "remove-knowledge", reason: "Nothing in that scene's text shows the value, so the knowledge entry looks premature." } : null,
      cannotResolve: quotes.length ? "The text mentions the value; whether the character learns it here is a story decision." : null,
    });
  }

  // References to things that do not exist.
  if (code === "UNKNOWN_CHARACTER" || code === "UNKNOWN_SCENE" || code === "UNKNOWN_FACT") {
    const val = s(getAt(envelope, issue.path));
    const pool = code === "UNKNOWN_CHARACTER" ? b.characters : code === "UNKNOWN_SCENE" ? b.scenes : b.facts;
    const near = nearestIds(val, pool.map((x) => s(x["id"])));
    const kind = code === "UNKNOWN_CHARACTER" ? "character" : code === "UNKNOWN_SCENE" ? "scene" : "fact";
    return generic(`The record refers to ${kind} "${val}", which does not exist.`, {
      record: val, basis: "definite",
      choices: near.map((n) => ({ id: `use-${n}`, label: `Change it to "${n}" (looks like a typing slip)`, changes: "metadata" as const, creativeDecision: false, patches: [{ op: "set" as const, path: issue.path, value: n }] })),
      recommended: near.length === 1 ? { choice: `use-${near[0]}`, reason: `"${near[0]}" is the only existing ${kind} with a similar identifier.` } : null,
      cannotResolve: near.length === 1 ? null : near.length === 0 ? `No existing ${kind} has a similar identifier; it may need creating.` : "Several identifiers are similar; please choose.",
    });
  }

  if (code === "CLAIM_EARLY") {
    const claim = getAt(envelope, issue.path) as Obj | undefined;
    const fact = b.facts.find((f) => f["id"] === claim?.["factId"]);
    return generic(`${sceneLabel(scene)} relies on ${fact ? factText(fact) : s(claim?.["factId"])}, which the story only establishes from scene ${s(fact?.["fromScene"])}.`, {
      basis: "definite",
      choices: [
        { id: "remove-claim", label: "Remove the claim from this scene's record (the scene does not rely on it)", changes: "metadata", creativeDecision: false, patches: [{ op: "remove", path: issue.path }] },
        { id: "move-fact-earlier", label: "Establish the fact earlier (changes when the story reveals it)", changes: "metadata", creativeDecision: true },
        { id: "revise-prose", label: "Revise the prose so it does not rely on the fact yet", changes: "prose", creativeDecision: false },
      ],
      cannotResolve: "Which way to fix the order is a story decision.",
    });
  }

  // Everything else: say what the engine knows, plainly, without inventing detail.
  const textQuotes: Quote[] = [];
  if (scene && segs[3] === "text" && issue.locations) {
    const lines = s(scene["text"]).split("\n");
    for (const loc of issue.locations.slice(0, 3)) {
      const ln = lines[loc.line - 1];
      if (ln === undefined) continue;
      const chars = [...ln];
      const at = Math.max(0, loc.column - 1);
      let st = at; while (st > 0 && !/[.!?]/.test(chars[st - 1]!)) st--;
      let en = at; while (en < chars.length && !/[.!?]/.test(chars[en]!)) en++;
      const q = chars.slice(st, Math.min(chars.length, en + 1)).join("").trim();
      if (q) textQuotes.push({ sceneId: s(scene["id"]), text: q.length > 240 ? `${q.slice(0, 237)}...` : q, line: loc.line });
    }
  }
  const def = (ISSUE_CODES as Record<string, { severity: string } | undefined>)[issue.code];
  return generic(`${TITLE[code] ?? issue.code.replaceAll("_", " ").toLowerCase()} in ${scene ? sceneLabel(scene) : "the book's records"}.`, {
    basis: "definite", manuscript: textQuotes,
    cannotResolve: def ? null : "This code is not in the engine's catalogue.",
    choices: code === "APPROVAL_MISSING" || code === "APPROVAL_STALE" ? [{ id: "author-approve", label: "Approve in your own terminal when you are satisfied", changes: "none", creativeDecision: true }]
      : code === "HANDOFF_OPEN" ? [{ id: "write-passage", label: "Write the reserved passage yourself", changes: "prose", creativeDecision: true }]
      : code === "EM_DASH" || code === "PHRASE" || code === "OPENING" || code === "GESTURE" ? [{ id: "revise-prose", label: "Revise the wording (your edit or a scoped revision)", changes: "prose", creativeDecision: false }, { id: "keep", label: "Keep it deliberately", changes: "none", creativeDecision: false }]
      : [],
  });
}

export function explainAll(envelope: unknown, issues: readonly IssueIn[]): Diagnostic[] {
  return issues.map((i, k) => explainIssue(envelope, i, k));
}

/** Applies patches to a deep copy; refuses a path that does not exist. Never touches scene text. */
export function applyPatches(envelope: unknown, patches: readonly Patch[]): unknown {
  const copy: unknown = JSON.parse(JSON.stringify(envelope));
  for (const p of patches) {
    const segs = parsePointer(p.path);
    if (segs.includes("text")) throw new Error("REFUSED: corrections never change prose");
    const last = segs.pop();
    const parent = getAt(copy, segs.length ? "/" + segs.map((t) => t.replaceAll("~", "~0").replaceAll("/", "~1")).join("/") : "");
    if (last === undefined || parent === undefined || parent === null) throw new Error(`REFUSED: ${p.path} does not exist`);
    if (Array.isArray(parent)) {
      const i = Number(last);
      if (!Number.isInteger(i) || i < 0 || i >= parent.length) throw new Error(`REFUSED: ${p.path} does not exist`);
      if (p.op === "remove") parent.splice(i, 1); else parent[i] = p.value;
    } else if (isObj(parent)) {
      if (!(last in parent)) throw new Error(`REFUSED: ${p.path} does not exist`);
      if (p.op === "remove") delete parent[last]; else parent[last] = p.value;
    } else throw new Error(`REFUSED: ${p.path} does not exist`);
  }
  return copy;
}

export function renderDiagnostic(d: Diagnostic): string {
  const L: string[] = [];
  L.push(`${d.id}. ${d.title}`);
  L.push(`   Where: ${d.where.sceneId ? `scene ${d.where.sceneId}${d.where.chapter !== null ? `, chapter ${d.where.chapter}` : ""}` : "book records"}. Record: ${d.where.record}`);
  for (const q of d.manuscript.slice(0, 3)) L.push(`   The manuscript says (${q.sceneId}, line ${q.line}): \u201c${q.text}\u201d`);
  if (d.manuscriptNote) L.push(`   ${d.manuscriptNote}`);
  L.push(`   ${d.basis === "definite" && d.severity === "warning" && d.manuscript.length ? "This is a pattern found in the text, not an error; you decide." : d.basis === "definite" ? "This is a definite disagreement." : d.basis === "inferred" ? "This is an inference from the text; please check it." : "The evidence does not settle this."}`);
  L.push(`   Why it matters: ${d.why}`);
  d.choices.forEach((c, i) => L.push(`   Option ${i + 1} [${c.id}]: ${c.label}. Changes: ${c.changes}${c.creativeDecision ? "; your creative decision" : ""}.`));
  if (d.recommended) L.push(`   Recommended: ${d.recommended.choice}. ${d.recommended.reason}`);
  if (d.cannotResolve) L.push(`   Not resolved automatically: ${d.cannotResolve}`);
  L.push(`   (engine code ${d.code}, ${d.severity})`);
  return L.join("\n");
}
