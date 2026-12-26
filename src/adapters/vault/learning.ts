/**
 * Editorial learning. Deterministic; no model; no training.
 *
 * Seven things are kept apart and never turned into one another silently:
 *   manuscript prose; author annotation; editorial suggestion; proposed revision; accepted revision;
 *   proposed preference; approved preference.
 * An annotated file is only ever read. A cleaned copy is written separately, after a preview, and only when
 * every doubtful marker has been confirmed. A lesson is a note about one passage. Lessons can support a
 * PROPOSED preference; only the author's decision (style.ts) approves one.
 *
 * Feedback guard: a preference is evidence of the author only if the author did something. Model output,
 * including model output the author accepted, never supports a preference; neither does a "revision" that is
 * in fact the assistant's own text unchanged. Without this, the system would learn its own habits and call
 * them the author's voice.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { extractAnnotations, type AnnotationBlock, type ExtractResult } from "../../annotations/extract.js";
import { diffParagraphs, type ParagraphChange } from "./passage.js";
import { reviewProse } from "./prose-review.js";
import { canonicalProse, decodeStrict, paragraphs, proseHash2 } from "./text.js";
import { listBooks, readMarker } from "./load.js";
import { rawSha, safeWrite } from "./write.js";
import { parseYaml, serialiseYaml, toPlain, type Plain } from "./yaml.js";
import { readList } from "./style.js";
import { proposePreference, type NewRule } from "./preferences.js";

export const LESSON_SOURCES = ["AUTHOR_ANNOTATION", "AUTHOR_REVISION", "AUTHOR_STATEMENT", "EDITORIAL_SUGGESTION", "MODEL_OUTPUT"] as const;
export type LessonSource = (typeof LESSON_SOURCES)[number];
const FROM_AUTHOR: readonly LessonSource[] = ["AUTHOR_ANNOTATION", "AUTHOR_REVISION", "AUTHOR_STATEMENT"];

// ---------- annotations ----------

export interface AnnotationPreview {
  readonly file: string;
  readonly sha256: string;
  readonly blocks: readonly (AnnotationBlock & { readonly doubts: readonly string[] })[];
  readonly clean: string;
  readonly needsConfirmation: readonly string[];
}

const wc = (t: string) => (t.match(/[\p{L}\p{N}][\p{L}\p{N}'\u2019-]*/gu) ?? []).length;
const LONG_COMMENT = 40;

/** Reasons a marker might not mean what the convention says, so that prose is never removed on a guess. */
function doubtsOf(res: ExtractResult): Map<string, string[]> {
  const byLine = new Map<number, AnnotationBlock[]>();
  for (const b of res.blocks) byLine.set(b.line, [...(byLine.get(b.line) ?? []), b]);
  const open = [...byLine].filter(([, bs]) => bs.some((b) => b.kind === "end-of-line")).map(([l]) => l).sort((a, b) => a - b);
  const out = new Map<string, string[]>();
  for (const b of res.blocks) {
    const why: string[] = [];
    if (res.delimiterIssues.some((d) => d.line === b.line)) why.push("three or more | in a row on this line");
    if (b.body.trim() === "") why.push("the comment is empty; || may be part of the text");
    if (b.kind === "end-of-line" && byLine.get(b.line)!.length > 1) why.push("an odd number of || on this line, so the pairs could be read more than one way");
    if (b.kind === "end-of-line" && open.some((l) => l !== b.line && Math.abs(l - b.line) <= 3)) why.push("a nearby line also has an unclosed ||; this may be one comment written over several lines");
    if (wc(b.body) > LONG_COMMENT) why.push(`the marked text is ${wc(b.body)} words long and may include story prose`);
    if (why.length) out.set(b.id, why);
  }
  return out;
}

export function previewAnnotations(file: string, bytes: Uint8Array): AnnotationPreview {
  const res = extractAnnotations(path.basename(file), bytes);
  const doubts = doubtsOf(res);
  return { file: path.basename(file), sha256: res.sha256, blocks: res.blocks.map((b) => ({ ...b, doubts: doubts.get(b.id) ?? [] })), clean: res.stripped, needsConfirmation: [...doubts.keys()] };
}

export function renderAnnotationPreview(p: AnnotationPreview): string {
  const L = [`${p.blocks.length} comment(s) found in ${p.file}. PREVIEW: nothing has been written, and your file will not be changed.`, ""];
  for (const b of p.blocks) {
    L.push(`${b.id}  line ${b.line}, paragraph ${b.paragraph}${b.kind === "end-of-line" ? " (no closing ||, so it runs to the end of the line)" : ""}`);
    if (b.before.trim()) L.push(`    after: ...${b.before.trim().slice(-70)}`);
    for (const o of b.observations) if (o.text) L.push(`    you wrote: ${o.text}`);
    if (b.candidateTargets.length > 1) L.push(`    this could be about the ${b.candidateTargets.join(" or the ")}`);
    for (const d of b.doubts) L.push(`    CHECK THIS: ${d}`);
  }
  L.push("", p.needsConfirmation.length ? `${p.needsConfirmation.length} marker(s) are doubtful. No clean copy can be made until you confirm that they are comments: ${p.needsConfirmation.join(", ")}` : "No doubtful markers. A clean copy can be saved beside this record if you want one.");
  return `${L.join("\n")}\n`;
}

/** Saves the comments, and a separate clean copy, under author/learning/. The source is read again afterwards and must be unchanged. */
export function saveAnnotations(vault: string, sourceAbs: string, confirm: readonly string[], clock: () => Date): { id: string; record: string; clean: string } {
  const bytes = fs.readFileSync(sourceAbs);
  const p = previewAnnotations(sourceAbs, bytes);
  if (!p.blocks.length) throw new Error("NO_ANNOTATIONS: no || comments were found; nothing was written");
  const open = p.needsConfirmation.filter((x) => !confirm.includes(x));
  if (open.length) throw new Error(`ANNOTATION_AMBIGUOUS: check these markers first, so no story text is removed by mistake: ${open.join(", ")}`);
  const dir = path.join(vault, "author", "learning");
  const n = fs.existsSync(dir) ? fs.readdirSync(dir).filter((x) => /^AN-\d{4}\.yaml$/.test(x)).length : 0;
  const id = `AN-${String(n + 1).padStart(4, "0")}`;
  const opts = { allowed: ["author/learning/"], op: "annotations", actor: "assistant" as const, clock };
  const record = `author/learning/${id}.yaml`, clean = `author/learning/${id}.clean.md`;
  safeWrite(vault, clean, p.clean, { kind: "absent" }, opts);
  safeWrite(vault, record, serialiseYaml({
    format: "fw-author-annotations-1", id, author: readMarker(vault).author, source: p.file, sourceSha256: p.sha256, confirmed: [...confirm],
    annotations: p.blocks.map((b) => ({ id: b.id, line: String(b.line), paragraph: String(b.paragraph), kind: b.kind, raw: b.raw, before: b.before, targets: [...b.candidateTargets] })),
  }), { kind: "absent" }, opts);
  if (rawSha(fs.readFileSync(sourceAbs)) !== p.sha256) throw new Error("SOURCE_CHANGED: the annotated file changed while it was being read; check the saved record");
  return { id, record, clean };
}

// ---------- comparing a draft with the author's revision ----------

export interface RevisionComparison {
  readonly changes: readonly ParagraphChange[];
  readonly wordsBefore: number;
  readonly wordsAfter: number;
  /** Counted differences only. Each is a question for the author, never a conclusion. */
  readonly observations: readonly { readonly about: string; readonly before: number; readonly after: number; readonly text: string }[];
}

export function compareRevision(original: string, revised: string): RevisionComparison {
  const count = (t: string) => {
    const m = new Map<string, number>();
    for (const f of reviewProse({ paragraphs: paragraphs(t), sceneId: "text", options: {} }).findings) m.set(f.code, (m.get(f.code) ?? 0) + f.count);
    const prose = canonicalProse(t).replace(/["\u201c][^"\u201d]*["\u201d]/g, " ");
    m.set("SIMILES", (prose.match(/\b(?:like an?|like the|as if|as though|as \w+ as)\b/gi) ?? []).length);
    m.set("SPOKEN_LINES", (t.match(/["\u201c][^"\u201d]+["\u201d]/g) ?? []).length);
    return m;
  };
  const a = count(original), b = count(revised);
  const NAMES: Record<string, string> = {
    SIMILES: "comparisons (like a, as if)", SPOKEN_LINES: "spoken lines", STOCK_EMOTION: "stock emotional wording", EXPLAINED_SUBTEXT: "explanations of what was already shown", REPEATED_GESTURE: "repeated gestures",
    SHORT_SENTENCE_RUN: "runs of very short sentences", HEDGE_ADVERBS: "hedging words", FIGURATIVE_DENSITY: "clusters of figurative language", TRIPLET_CONSTRUCTION: "groups of three", REPEATED_OPENING: "repeated sentence openings",
  };
  const observations = [...new Set([...a.keys(), ...b.keys()])].filter((k) => (a.get(k) ?? 0) !== (b.get(k) ?? 0)).sort().map((k) => {
    const x = a.get(k) ?? 0, y = b.get(k) ?? 0, name = NAMES[k] ?? k.toLowerCase().replace(/_/g, " ");
    return { about: k, before: x, after: y, text: `${name}: ${x} before, ${y} after. ${y < x ? "You removed some" : "You added some"}. Was that for this passage only, or something you usually prefer?` };
  });
  return { changes: diffParagraphs(original, revised), wordsBefore: wc(canonicalProse(original)), wordsAfter: wc(canonicalProse(revised)), observations };
}

// ---------- lessons ----------

export interface Lesson { readonly id: string; readonly source: LessonSource; readonly ref: string; readonly text: string; readonly reach: "local" | "recurring"; readonly status: "noted" | "proposed" | "withdrawn"; readonly rule: string | null }

const LESSONS = "author/learning/lessons.yaml";
export function loadLessons(vault: string): Lesson[] {
  const author = readMarker(vault).author;
  return readList(path.join(vault, ...LESSONS.split("/"))).map((m, i) => {
    const g = (k: string) => (typeof m[k] === "string" ? (m[k] as string) : "");
    if (g("author") !== author) throw new Error(`LESSON_FOREIGN: lesson ${g("id") || i} belongs to another author; refused`);
    if (!(LESSON_SOURCES as readonly string[]).includes(g("source"))) throw new Error(`LESSON_INVALID: lesson ${g("id") || i} has no recognised source`);
    return { id: g("id"), source: g("source") as LessonSource, ref: g("ref"), text: g("text"), reach: g("reach") === "recurring" ? "recurring" : "local", status: (g("status") || "noted") as Lesson["status"], rule: g("rule") || null };
  });
}

function saveLessons(vault: string, list: readonly Lesson[], clock: () => Date): void {
  const abs = path.join(vault, ...LESSONS.split("/"));
  const author = readMarker(vault).author;
  const items: Plain[] = list.map((l) => ({ id: l.id, author, source: l.source, ref: l.ref, text: l.text, reach: l.reach, status: l.status, rule: l.rule ?? "" }));
  const body = items.length ? serialiseYaml({ items }).split("\n").slice(1).map((l) => l.slice(2)).join("\n") : "";
  safeWrite(vault, LESSONS, `# fw-lessons-1. Notes about single passages. A lesson is not a preference and is never applied to drafting.\n${body}`, fs.existsSync(abs) ? { kind: "sha256", value: rawSha(fs.readFileSync(abs)) } : { kind: "absent" }, { allowed: ["author/learning/"], op: "lesson", actor: "assistant", clock });
}

/** True when this exact prose was written by the assistant under any instruction in this vault. */
export function isAssistantText(vault: string, prose: string): boolean {
  // Normalised exactly as writeProse stores it, so surrounding blank lines do not disguise the assistant's text.
  const h = proseHash2(`${canonicalProse(prose).replace(/^\n+/, "").replace(/\s+$/, "")}\n`);
  for (const b of listBooks(vault)) {
    const dir = path.join(vault, "books", b.slug, "_fw", "provenance");
    if (!fs.existsSync(dir)) continue;
    for (const n of fs.readdirSync(dir).filter((x) => x.endsWith(".yaml"))) if ((toPlain(parseYaml(decodeStrict(fs.readFileSync(path.join(dir, n))))) as Record<string, Plain>)["after"] === h) return true;
  }
  return false;
}

export function addLesson(vault: string, l: { source: LessonSource; ref: string; text: string; reach: "local" | "recurring"; revisedText?: string }, clock: () => Date): string {
  if (!l.text.trim() || !l.ref.trim()) throw new Error("USAGE: a lesson needs its text and the passage or comment it came from");
  if (l.source === "AUTHOR_REVISION") {
    if (l.revisedText === undefined) throw new Error("REVISION_REQUIRED: give the revised text, so that the assistant's own wording is not counted as yours");
    if (isAssistantText(vault, l.revisedText)) throw new Error("FEEDBACK_LOOP: that text is exactly what the assistant wrote, so it says nothing about the author's preferences");
  }
  const list = loadLessons(vault);
  const id = `LS-${String(Math.max(0, ...list.map((x) => Number(x.id.slice(3)) || 0)) + 1).padStart(4, "0")}`;
  saveLessons(vault, [...list, { id, source: l.source, ref: l.ref, text: l.text, reach: l.reach, status: "noted", rule: null }], clock);
  return id;
}

/** Changes a lesson's reach, or withdraws it. The record is kept. */
export function updateLesson(vault: string, id: string, to: "local" | "recurring" | "withdrawn", clock: () => Date): void {
  const list = loadLessons(vault);
  if (!list.some((x) => x.id === id)) throw new Error(`UNKNOWN_LESSON: ${id}`);
  saveLessons(vault, list.map((x) => (x.id !== id ? x : to === "withdrawn" ? { ...x, status: "withdrawn" } : { ...x, reach: to })), clock);
}

/** Turns lessons into a PROPOSED preference. Never approves it. */
export function proposeFromLessons(vault: string, ids: readonly string[], rule: Omit<NewRule, "origin">, clock: () => Date): string {
  const list = loadLessons(vault);
  const chosen = [...new Set(ids)].map((id) => { const l = list.find((x) => x.id === id); if (!l) throw new Error(`UNKNOWN_LESSON: ${id}`); return l; });
  if (!chosen.length) throw new Error("USAGE: name at least one lesson");
  const model = chosen.filter((l) => !FROM_AUTHOR.includes(l.source));
  if (model.length) throw new Error(`FEEDBACK_LOOP: ${model.map((l) => l.id).join(", ")} came from the assistant or a review, not from the author; it cannot support a preference`);
  const gone = chosen.filter((l) => l.status === "withdrawn");
  if (gone.length) throw new Error(`LESSON_WITHDRAWN: ${gone.map((l) => l.id).join(", ")}`);
  const broad = !rule.scope.startsWith("scene:");
  const local = chosen.filter((l) => l.reach === "local");
  if (broad && local.length) throw new Error(`LESSON_LOCAL: ${local.map((l) => l.id).join(", ")} was marked as being about one passage only; ask the author whether it applies more widely`);
  const said = chosen.some((l) => l.source === "AUTHOR_STATEMENT");
  if (broad && !said && new Set(chosen.map((l) => l.ref)).size < 2) throw new Error("ONE_EXAMPLE: one passage does not show a general preference; add a second separate example, limit it to the scene, or record the author saying so");
  const id = proposePreference(vault, { ...rule, origin: `lessons:${chosen.map((l) => l.id).join(",")}` }, clock);
  saveLessons(vault, list.map((l) => (chosen.includes(l) ? { ...l, status: "proposed", rule: id } : l)), clock);
  return id;
}
