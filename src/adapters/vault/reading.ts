/**
 * Reading copies with a recorded baseline. Deterministic; no model.
 *
 * Every generated copy has a baseline in _fw/reading/: RC-nnnn.yaml (which scenes, at which versions, in which
 * order, under which headings, and which paragraph belongs to which scene) and RC-nnnn.copy.md (the exact text
 * that was generated). The baseline is written BEFORE the copy, so an interruption can leave a baseline without
 * its copy, but never a copy whose origin is unknown.
 *
 * Rules:
 *  - A copy is replaced only when it is, byte for byte, something this engine generated, or an edited copy whose
 *    every change the author has already put back into the scenes. Anything else stops the rebuild.
 *  - An edit is mapped to a scene only when there is one possible scene. Headings, dividers, front matter and
 *    passages that moved between scenes are reported and never guessed.
 *  - Nothing reaches a scene without the author's decision on one exact comparison. If the copy or any scene
 *    changed after that comparison was shown, nothing is written.
 *  - The edited copy and the earlier version of every changed scene are kept.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { checkBook, keepEditedCopy, readingCopy, type BookCheck } from "./check.js";
import { loadBook, readMarker, type VBook } from "./load.js";
import { canonicalProse, decodeStrict, paragraphs, proseHash2, sha256, splitFrontmatter } from "./text.js";
import { currentSha, rawSha, readJournal, safeWrite } from "./write.js";
import { parseYaml, serialiseYaml, toPlain, type Plain } from "./yaml.js";
import { align, joinKept, renderHunk, renderSideBySide, spliceKept, splitKeep } from "./align.js";
import type { DecisionSource } from "./preferences.js";

export const READING_FORMAT = "fw-reading-1";
type UnitKind = "front" | "heading" | "divider" | "card" | "missing" | "prose";
/** One paragraph of a generated copy and where it came from. `index` is the paragraph's number within its scene, from 0. */
export interface Unit { readonly kind: UnitKind; readonly scene: string | null; readonly index: number; readonly text: string }
export interface BaselineScene { readonly id: string; readonly file: string; readonly chapter: number; readonly hash: string; readonly count: number }
export interface Baseline {
  readonly id: string; readonly at: string; readonly copySha: string;
  readonly headings: readonly string[]; readonly scenes: readonly BaselineScene[]; readonly units: readonly Unit[];
}
export type CopyState = "absent" | "unchanged" | "earlier-copy" | "edited" | "reconciled" | "unknown-origin" | "history-unavailable" | "interrupted";
export interface SourceChange { readonly kind: "scene-text" | "scene-added" | "scene-removed" | "scene-id" | "order" | "heading"; readonly detail: string; readonly scene: string | null }
export interface CopyStatus { readonly state: CopyState; readonly copySha: string | null; readonly baseline: Baseline | null; readonly sources: readonly SourceChange[]; readonly problems: readonly string[] }

/** A rebuild that stopped on purpose. Nothing was changed. */
export class ReadingCopyStop extends Error {
  constructor(readonly status: CopyStatus, message: string) { super(message); }
}

const copyRel = (b: VBook) => `${b.rel}/_generated/reading-copy.md`;
const dirRel = (b: VBook) => `${b.rel}/_fw/reading`;
const generated = (b: VBook) => [`${b.rel}/_generated/`];
const absOf = (vault: string, rel: string) => path.join(vault, ...rel.split("/"));
const heading = (c: { number: number; title: string | null }) => `## Chapter ${c.number}${c.title ? `: ${c.title}` : ""}`;

/** Labels every paragraph of the generated text by rebuilding its layout, then checks that the two agree exactly. */
function unitsOf(book: VBook, copy: string): Unit[] {
  const units: Unit[] = [];
  const all = paragraphs(copy);
  const put = (kind: UnitKind, scene: string | null, texts: readonly string[]) => texts.forEach((text, index) => units.push({ kind, scene, index, text }));
  put("front", null, all.slice(0, 2));
  for (const ch of book.chapters) {
    put("heading", null, [heading(ch)]);
    ch.scenes.forEach((sid, i) => {
      if (i > 0) put("divider", null, ["* * *"]);
      const s = book.scenes.find((x) => x.id === sid);
      if (!s) { put("missing", sid, [`> [MISSING SCENE ${sid}]`]); return; }
      if (s.handoff?.status === "pending") put("card", sid, paragraphs([`> **[ AUTHOR REQUIRED: ${s.handoff.id} ]** This scene is reserved for the author.`, `> Location: ${s.handoff.location}`, `> Entry: ${s.handoff.entry}`, `> Exit: ${s.handoff.exit}`, `> Boundaries: ${s.handoff.boundaries}`].join("\n")));
      put("prose", sid, paragraphs(canonicalProse(s.body).trim()));
    });
  }
  if (units.length !== all.length || units.some((u, i) => u.text !== all[i])) throw new Error("READING_COPY_LAYOUT: the copy could not be matched to its scenes, so it was not written");
  return units;
}

function baselineIds(root: string): string[] {
  const dir = path.join(root, "_fw", "reading");
  return fs.existsSync(dir) ? fs.readdirSync(dir).map((n) => /^(RC-\d{4})\.yaml$/.exec(n)?.[1]).filter((x): x is string => !!x).sort() : [];
}
const nextNo = (root: string, prefix: string): string => {
  const dir = path.join(root, "_fw", "reading");
  const n = fs.existsSync(dir) ? fs.readdirSync(dir).map((x) => new RegExp(`^${prefix}-(\\d{4})`).exec(x)).filter(Boolean).map((m) => Number(m![1])) : [];
  return `${prefix}-${String((n.length ? Math.max(...n) : 0) + 1).padStart(4, "0")}`;
};

/** Reads one baseline and proves it whole: the kept text must still have the checksum recorded for it. */
function readBaseline(book: VBook, id: string): Baseline {
  const dir = path.join(book.root, "_fw", "reading");
  const r = toPlain(parseYaml(decodeStrict(fs.readFileSync(path.join(dir, `${id}.yaml`))))) as Record<string, Plain>;
  if (r["format"] !== READING_FORMAT) throw new Error("not a reading-copy record");
  const bytes = fs.readFileSync(path.join(dir, `${id}.copy.md`));
  if (rawSha(bytes) !== r["copySha"]) throw new Error("the kept text does not match its record");
  const paras = paragraphs(decodeStrict(bytes));
  const units: Unit[] = [];
  for (const run of r["layout"] as Record<string, string>[]) for (let i = 0; i < Number(run["count"]); i++) units.push({ kind: run["kind"] as UnitKind, scene: run["scene"] || null, index: i, text: paras[units.length] ?? "" });
  if (units.length !== paras.length) throw new Error("the record does not cover the whole copy");
  const scenes = (r["scenes"] as Record<string, string>[]).map((s) => ({ id: s["id"]!, file: s["file"]!, chapter: Number(s["chapter"]), hash: s["hash"]!, count: Number(s["count"]) }));
  return { id, at: String(r["at"]), copySha: String(r["copySha"]), headings: r["headings"] as string[], scenes, units };
}

const chapterOf = (b: VBook, id: string) => b.chapters.find((c) => c.scenes.includes(id))?.number ?? 0;

function sourceChanges(book: VBook, base: Baseline): SourceChange[] {
  const out: SourceChange[] = [];
  const now = book.chapters.flatMap((c) => c.scenes);
  const was = base.scenes.map((s) => s.id);
  for (const s of base.scenes) {
    const cur = book.scenes.find((x) => x.id === s.id);
    if (cur) { if (cur.proseHash !== s.hash) out.push({ kind: "scene-text", scene: s.id, detail: `${s.id} was changed after this copy was made` }); continue; }
    const renamed = book.allScenes.find((x) => x.file === s.file && x.id !== s.id);
    out.push(renamed ? { kind: "scene-id", scene: s.id, detail: `the file of ${s.id} now has the ID ${renamed.id}` } : { kind: "scene-removed", scene: s.id, detail: `${s.id} is no longer in the book` });
  }
  for (const id of now) if (!was.includes(id)) out.push({ kind: "scene-added", scene: id, detail: `${id} was added after this copy was made` });
  const place = (id: string, chapter: number) => `${chapter}/${id}`;
  const kept = now.filter((x) => was.includes(x)).map((x) => place(x, chapterOf(book, x)));
  if (kept.join() !== base.scenes.filter((s) => now.includes(s.id)).map((s) => place(s.id, s.chapter)).join()) out.push({ kind: "order", scene: null, detail: "scenes were moved after this copy was made" });
  if (book.chapters.map(heading).join("\n") !== base.headings.join("\n")) out.push({ kind: "heading", scene: null, detail: "chapter headings were changed after this copy was made" });
  return out;
}

/** What is at the reading copy's place now, and what has happened to its scenes since. Changes nothing. */
export function readingStatus(vault: string, slug: string, loaded?: VBook): CopyStatus {
  const book = loaded ?? loadBook(vault, slug);
  const rel = copyRel(book);
  const cur = currentSha(absOf(vault, rel));
  const problems: string[] = [];
  const good: Baseline[] = [];
  for (const id of baselineIds(book.root)) {
    try { good.push(readBaseline(book, id)); } catch (e) { problems.push(`${id}: ${e instanceof Error ? e.message : "unreadable"}`); }
  }
  const last = good[good.length - 1] ?? null;
  const at = (state: CopyState, baseline: Baseline | null): CopyStatus => ({ state, copySha: cur, baseline, sources: baseline ? sourceChanges(book, baseline) : [], problems });
  const journal = readJournal(vault);
  if (journal.some((j) => j.status === "started" && (j.target === rel || j.target.startsWith(`${dirRel(book)}/`)))) return at("interrupted", last);
  if (cur === null) return at("absent", last);
  const own = [...good].reverse().find((b) => b.copySha === cur);
  if (own) return at(own === last ? "unchanged" : "earlier-copy", own);
  // Earlier copies have no baseline, but the write log proves which exact text the engine wrote.
  if (journal.some((j) => j.op === "reading-copy" && j.target === rel && j.after === cur)) return at("earlier-copy", null);
  if (problems.length) return at("history-unavailable", last);
  // An edited copy still shares most of its text with the copy it was made from. A file from elsewhere does not.
  const text = safeText(absOf(vault, rel));
  const from = text === null ? null : editedFrom(good, text);
  if (!from) return at("unknown-origin", null);
  const left = analyse(book, from, paragraphs(text!));
  return at(left.scenes.length || left.unplaced.length ? "edited" : "reconciled", from);
}

function safeText(abs: string): string | null { try { return decodeStrict(fs.readFileSync(abs)); } catch { return null; } }

/** The baseline an edited copy came from: by its own "Generated" line, or, if that line was edited away, by shared paragraphs. */
function editedFrom(good: readonly Baseline[], text: string): Baseline | null {
  const stamp = /^> READING COPY\..*Generated (\S+?)\.$/m.exec(text)?.[1];
  const byStamp = stamp ? good.filter((b) => b.units.some((u) => u.kind === "front" && u.text.includes(`Generated ${stamp}.`))) : [];
  if (byStamp.length === 1) return byStamp[0]!;
  const have = new Set(paragraphs(text));
  const share = (b: Baseline) => { const p = b.units.filter((u) => u.kind === "prose"); return p.length ? p.filter((u) => have.has(u.text)).length / p.length : 0; };
  const best = [...(byStamp.length ? byStamp : good)].sort((x, y) => share(y) - share(x) || (x.id < y.id ? 1 : -1))[0];
  return best && share(best) >= 0.5 ? best : null;
}

const EXPLAIN: Readonly<Record<string, string>> = {
  edited: "This reading copy has been edited by hand, and those edits are not in your scenes yet.",
  "unknown-origin": "There is already a file here that FictionWriter did not make, or that it can no longer recognise.",
  "history-unavailable": "The record of how this reading copy was made is damaged or missing, so it is not possible to tell whether you have edited it.",
  interrupted: "An earlier save was interrupted before it finished.",
};

export function explainStop(st: CopyStatus): string {
  const L = [`READING_COPY_KEPT: ${EXPLAIN[st.state] ?? ""} Nothing was changed.`];
  if (st.state === "interrupted") return `${L[0]}\nRun fw recover to see what happened, then try again.`;
  L.push("You can:");
  if (st.state === "edited") L.push("  1. see your edits next to the scenes they belong to: fw reading-copy <book> compare", "  2. keep the edited copy under another name and make a fresh one from the scenes: fw reading-copy <book> --set-aside");
  else L.push("  1. move or rename that file yourself, then ask again", "  2. keep it under another name and make a fresh copy from the scenes: fw reading-copy <book> --set-aside");
  if (st.sources.length) L.push("The scenes have changed as well:", ...st.sources.map((s) => `  - ${s.detail}`));
  return L.join("\n");
}

export interface MadeCopy { readonly rel: string; readonly baseline: string; readonly kept: string | null; readonly check: BookCheck }

/** Makes the reading copy, or stops without touching anything when the file there might hold someone's work. */
export function makeReadingCopy(vault: string, slug: string, clock: () => Date, o: { setAside?: boolean; interruptAfter?: "baseline" } = {}): MadeCopy {
  const check = checkBook(vault, slug);
  const book = check.book;
  const st = readingStatus(vault, slug, book);
  if (st.state === "interrupted") throw new ReadingCopyStop(st, explainStop(st));
  if (["edited", "unknown-origin", "history-unavailable"].includes(st.state) && !o.setAside) throw new ReadingCopyStop(st, explainStop(st));
  const at = clock().toISOString();
  const text = readingCopy(check, at);
  const id = nextNo(book.root, "RC");
  const units = unitsOf(book, text);
  const layout: Record<string, string>[] = [];
  for (const u of units) {
    const l = layout[layout.length - 1];
    if (l && u.index > 0 && l["kind"] === u.kind && l["scene"] === (u.scene ?? "")) l["count"] = String(Number(l["count"]) + 1);
    else layout.push({ kind: u.kind, scene: u.scene ?? "", count: "1" });
  }
  const opts = { allowed: [`${dirRel(book)}/`], op: "reading-baseline", actor: "engine" as const, clock };
  safeWrite(vault, `${dirRel(book)}/${id}.copy.md`, text, { kind: "absent" }, opts);
  safeWrite(vault, `${dirRel(book)}/${id}.yaml`, serialiseYaml({
    format: READING_FORMAT, id, at, copySha: rawSha(text), headings: book.chapters.map(heading),
    scenes: book.scenes.map((s) => ({ id: s.id, file: s.file, chapter: String(chapterOf(book, s.id)), hash: s.proseHash, count: String(units.filter((u) => u.kind === "prose" && u.scene === s.id).length) })),
    layout,
  }), { kind: "absent" }, opts);
  if (o.interruptAfter === "baseline") throw new Error("SIMULATED_INTERRUPTION");
  // Kept whenever it is not exactly an engine-made copy. The replacement below is refused if the file changes after this.
  const kept = keepEditedCopy(vault, copyRel(book), generated(book));
  safeWrite(vault, copyRel(book), text, st.copySha === null ? { kind: "absent" } : { kind: "sha256", value: st.copySha }, { allowed: generated(book), op: "reading-copy", actor: "engine", clock });
  return { rel: copyRel(book), baseline: id, kept, check };
}

// ---------- comparing an edited copy with the scenes ----------

export interface CopyEdit { readonly before: readonly string[]; readonly after: readonly string[]; readonly from: number; readonly to: number }
export interface SceneEdits {
  readonly scene: string; readonly file: string;
  /** ready: can go back as shown. both-changed: the scene changed too, so the author chooses. unavailable: the scene is gone, renamed or duplicated. */
  readonly status: "ready" | "both-changed" | "unavailable";
  readonly edits: readonly CopyEdit[];
  /** The scene body as it would become (LF line endings); only when ready. */
  readonly proposed: string | null;
}
export interface UnplacedEdit { readonly reason: string; readonly before: readonly string[]; readonly after: readonly string[] }
export interface Comparison { readonly id: string; readonly status: CopyStatus; readonly scenes: readonly SceneEdits[]; readonly unplaced: readonly UnplacedEdit[] }

export function compareReadingCopy(vault: string, slug: string): Comparison {
  const book = loadBook(vault, slug);
  const st = readingStatus(vault, slug, book);
  const base = st.baseline;
  if (st.state === "absent") throw new Error("READING_COPY_ABSENT: there is no reading copy to compare");
  if (st.state === "interrupted" || (!base && st.state !== "earlier-copy")) throw new ReadingCopyStop(st, `${explainStop(st)}\nWithout a usable record the edits cannot be matched to scenes.`);
  if (!base || st.state === "unchanged" || st.state === "earlier-copy") return finish(vault, st, [], []);
  const found = analyse(book, base, paragraphs(decodeStrict(fs.readFileSync(absOf(vault, copyRel(book))))));
  return finish(vault, st, found.scenes, found.unplaced);
}

/** Every edit in the copy that is not already in the scenes. Edits the author has moved across, by hand or with apply, are not listed again. */
function analyse(book: VBook, base: Baseline, edited: readonly string[]): { scenes: SceneEdits[]; unplaced: UnplacedEdit[] } {
  const units = base.units;
  const hunks = align(units.map((u) => u.text), edited);
  const perScene = new Map<string, CopyEdit[]>();
  const unplaced: UnplacedEdit[] = [];
  const gone = new Map<string, string | null>(); // paragraphs taken out, and the scene they came from
  for (const h of hunks) for (const u of units.slice(h.a0, h.a1)) if (u.kind === "prose") gone.set(u.text, u.scene);
  // A passage taken out of one scene and put into another is one change in two places. Neither half may be applied alone.
  const moved = new Set(hunks.flatMap((h) => { const p = placeOf(base, h.a0, h.a1); return edited.slice(h.b0, h.b1).filter((t) => gone.has(t) && gone.get(t) !== p.scene); }));
  for (const h of hunks) {
    const before = units.slice(h.a0, h.a1), after = edited.slice(h.b0, h.b1);
    const place = placeOf(base, h.a0, h.a1);
    const travels = after.some((t) => moved.has(t)) || before.some((u) => moved.has(u.text));
    if (place.scene === null || travels) { unplaced.push({ reason: travels || place.scene !== null ? "a passage seems to have been moved from one scene to another" : place.reason, before: before.map((u) => u.text), after }); continue; }
    perScene.set(place.scene, [...(perScene.get(place.scene) ?? []), { before: before.map((u) => u.text), after, from: place.index, to: place.index + before.length }]);
  }
  const scenes = [...perScene].map(([id, edits]): SceneEdits | null => {
    const was = base.scenes.find((s) => s.id === id)!;
    const cur = book.scenes.find((s) => s.id === id);
    if (!cur) return { scene: id, file: was.file, status: "unavailable", edits, proposed: null };
    const wanted = units.filter((u) => u.kind === "prose" && u.scene === id).map((u) => u.text);
    for (const e of [...edits].reverse()) wanted.splice(e.from, e.to - e.from, ...e.after);
    if (paragraphs(cur.body).map((t) => t.trim()).join("\n\n") === wanted.map((t) => t.trim()).join("\n\n")) return null; // already there
    if (cur.proseHash !== was.hash) return { scene: id, file: cur.file, status: "both-changed", edits, proposed: null };
    let kept = splitKeep(canonicalProse(cur.body));
    // The copy drops blank space around a scene, so the kept pieces must still line up with what was copied.
    if (kept.items.length !== was.count) return { scene: id, file: cur.file, status: "both-changed", edits, proposed: null };
    for (const e of [...edits].reverse()) kept = spliceKept(kept, e.from, e.to, e.after);
    return { scene: id, file: cur.file, status: "ready", edits, proposed: joinKept(kept) };
  }).filter((x): x is SceneEdits => x !== null);
  return { scenes, unplaced };
}

/** The single scene a change belongs to, or why there is none. Dividers and headings are firm boundaries. */
function placeOf(base: Baseline, a0: number, a1: number): { scene: string; index: number } | { scene: null; reason: string } {
  const units = base.units;
  const touched = units.slice(a0, a1);
  if (touched.length) {
    const odd = touched.find((u) => u.kind !== "prose");
    if (odd) return { scene: null, reason: { heading: "a chapter heading was changed", divider: "a break between scenes was changed", front: "the title or the notice at the top was changed", card: "a card reserving a scene for you was changed", missing: "a missing-scene notice was changed", prose: "" }[odd.kind] };
    if (touched.some((u) => u.scene !== touched[0]!.scene)) return { scene: null, reason: "the change runs across two scenes" };
    return { scene: touched[0]!.scene!, index: touched[0]!.index };
  }
  const prev = units[a0 - 1], next = units[a0];
  if (prev?.kind === "prose") return { scene: prev.scene!, index: prev.index + 1 };
  if (next?.kind === "prose") return { scene: next.scene!, index: 0 };
  // Text typed where only an empty scene can be: between two boundaries that enclose exactly one scene.
  const boundary = (n: number) => units.slice(0, n).filter((u) => u.kind === "divider" || u.kind === "heading").length;
  const starts: string[] = [];
  let seen = 0;
  for (let i = 0; i < base.headings.length; i++) {
    const inChapter = base.scenes.filter((s) => s.chapter === i + 1);
    seen += 1;
    inChapter.forEach((s, k) => { if (k > 0) seen += 1; if (seen === boundary(a0) && s.count === 0) starts.push(s.id); });
  }
  if (starts.length === 1) return { scene: starts[0]!, index: 0 };
  return { scene: null, reason: "the new text is not inside any scene" };
}

function finish(vault: string, st: CopyStatus, scenes: SceneEdits[], unplaced: UnplacedEdit[]): Comparison {
  const seen = scenes.map((s) => { const abs = absOf(vault, s.file); return `${s.scene}:${fs.existsSync(abs) ? rawSha(fs.readFileSync(abs)) : "none"}`; });
  return { id: `cmp:${sha256([st.copySha, st.baseline?.id ?? "none", ...seen].join("|")).slice(0, 16)}`, status: st, scenes, unplaced };
}

export function renderComparison(c: Comparison, o: { sideBySide?: boolean } = {}): string {
  const show = (b: readonly string[], a: readonly string[]) => (o.sideBySide ? renderSideBySide(b, a) : renderHunk(b, a));
  const L: string[] = [];
  if (!c.scenes.length && !c.unplaced.length) L.push("You have not changed the reading copy.");
  else L.push(`Your edits touch ${c.scenes.length} scene(s)${c.unplaced.length ? `, and ${c.unplaced.length} change(s) need you to say where they belong` : ""}. ${o.sideBySide ? "Left: as generated. Right: your edit." : "- was in the copy as generated; + is your edit."}`);
  for (const s of c.scenes) {
    L.push("", `${s.scene}: ${s.edits.length} change(s). ${s.status === "ready" ? "Ready to go back into the scene." : s.status === "both-changed" ? "The scene itself has also changed since this copy was made. Both versions are kept; tell me which to use." : "This scene is no longer in the book under that ID. Your text is kept; tell me where it should go."}`);
    for (const e of s.edits) L.push("", show(e.before, e.after));
  }
  for (const u of c.unplaced) L.push("", `Not placed: ${u.reason}.`, "", show(u.before, u.after));
  if (c.status.sources.length) L.push("", "Since this copy was made, the book itself changed:", ...c.status.sources.map((s) => `  - ${s.detail}`));
  if (c.scenes.some((s) => s.status === "ready")) L.push("", `Nothing has been written. To put these back: fw reading-copy <book> apply --expect ${c.id} [--scenes a,b] --words "<your words>"`);
  return `${L.join("\n")}\n`;
}

// ---------- putting edits back ----------

export interface ApplyResult { readonly record: string; readonly written: readonly string[]; readonly left: readonly string[]; readonly complete: boolean; readonly kept: string | null }

export function authorDecision(vault: string, src: DecisionSource, what: string): { decidedBy: string; authorWords?: string } {
  if (src.kind !== "transcribed") return { decidedBy: `author-${src.kind}:${src.who}` };
  if (readMarker(vault).scopePolicy === "terminal-only") throw new Error(`AUTHOR_TERMINAL_REQUIRED: this project accepts a decision to ${what} only from the author's own terminal`);
  if (src.words.trim().length < 3) throw new Error(`AUTHOR_WORDS_REQUIRED: record the author's own words for the decision to ${what}`);
  return { decidedBy: "assistant-transcribed", authorWords: src.words };
}

/** Replaces one scene's prose, keeping its details, byte-order mark and line endings. Fails if the file changed. */
export function sceneFileWith(bytes: Uint8Array, body: string): string {
  const split = splitFrontmatter(decodeStrict(bytes));
  const crlf = split.head.includes("\r\n");
  return `${split.hadBom ? "\uFEFF" : ""}${split.head}${crlf ? body.replace(/\n/g, "\r\n") : body}`;
}

/** Puts the chosen, unambiguous edits into their scenes: only the exact comparison the author saw, only on the author's decision. */
export function applyReadingEdits(vault: string, slug: string, o: { expect: string; scenes?: readonly string[]; src: DecisionSource; clock: () => Date; beforeWrite?: (scene: string) => void }): ApplyResult {
  const decision = authorDecision(vault, o.src, "change scenes from a reading copy");
  if (loadBook(vault, slug).standing) throw new Error("BOOK_IS_REFERENCE: this book is kept for reference and is not changed");
  const c = compareReadingCopy(vault, slug);
  if (c.id !== o.expect) throw new Error("COMPARISON_STALE: the reading copy or a scene changed after this comparison was shown; nothing was written. Compare again");
  const ready = c.scenes.filter((s) => s.status === "ready");
  const chosen = o.scenes ? ready.filter((s) => o.scenes!.includes(s.scene)) : ready;
  const bad = (o.scenes ?? []).filter((id) => !ready.some((s) => s.scene === id));
  if (bad.length) throw new Error(`NOT_READY: ${bad.join(", ")} cannot be put back automatically; nothing was written`);
  if (!chosen.length) throw new Error("NOTHING_TO_APPLY: no change can be put back automatically; nothing was written");
  const book = loadBook(vault, slug);
  const record = nextNo(book.root, "RA");
  const kept = keepEditedCopy(vault, copyRel(book), generated(book));
  const engine = { op: `reading-edits ${record}`, actor: "engine" as const, clock: o.clock };
  // Every byte the edits depend on is read once and checked against the comparison before the first scene is written.
  const work = chosen.map((s) => { const bytes = fs.readFileSync(absOf(vault, s.file)); return { s, bytes, sha: rawSha(bytes) }; });
  if (compareReadingCopy(vault, slug).id !== o.expect) throw new Error("COMPARISON_STALE: something changed while the edits were being prepared; nothing was written. Compare again");
  for (const w of work) safeWrite(vault, `${book.rel}/_fw/history/${record}-${w.s.scene}.before.md`, decodeStrict(w.bytes), { kind: "absent" }, { ...engine, allowed: [`${book.rel}/_fw/history/`] });
  const written: string[] = [];
  let failure: unknown = null;
  for (const w of work) {
    try {
      o.beforeWrite?.(w.s.scene);
      safeWrite(vault, w.s.file, sceneFileWith(w.bytes, w.s.proposed!), { kind: "sha256", value: w.sha }, { ...engine, actor: "author", allowed: [`${book.rel}/scenes/`] });
      written.push(w.s.scene);
    } catch (e) { failure = e; break; }
  }
  const left = [...c.scenes.map((s) => s.scene).filter((id) => !written.includes(id)), ...c.unplaced.map((u) => u.reason)];
  const complete = failure === null && left.length === 0;
  safeWrite(vault, `${dirRel(book)}/${record}.yaml`, serialiseYaml({
    format: "fw-reading-apply-1", id: record, at: o.clock().toISOString(), comparison: c.id, copySha: c.status.copySha!, complete: complete ? "yes" : "no", origin: "author-edit",
    scenes: work.filter((w) => written.includes(w.s.scene)).map((w) => ({ id: w.s.scene, before: rawSha(w.bytes), after: proseHash2(w.s.proposed!) })), left, ...decision,
  }), { kind: "absent" }, { ...engine, allowed: [`${dirRel(book)}/`] });
  if (failure) throw new Error(`NOT_FINISHED: ${written.length} of ${work.length} scene(s) were changed (${written.join(", ") || "none"}); the rest were not. Your edited copy and every earlier scene are kept (${record}). Cause: ${failure instanceof Error ? failure.message : "unknown"}`);
  return { record, written, left, complete, kept };
}
