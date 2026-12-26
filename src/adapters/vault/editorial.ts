/**
 * Editorial intelligence. Format fw-editorial-1. Deterministic layer only:
 * it gathers located, evidence-bound findings from the engine checks, the prose review and the story
 * records for one scene, prioritises them, separates matters of fact from matters of taste, keeps
 * positive observations, and stores the review with its discussion. It never rewrites prose.
 *
 * Semantic modules (emotional credibility, dialogue naturalness, viewpoint slips in narration, pacing,
 * scene purpose) are the assistant's advisory review; their findings are recorded through the same
 * register with origin "assistant", so they are version-bound and discussable like the rest, and are
 * always labelled as judgement.
 *
 * Saved under books/<slug>/_fw/editorial/ER-NNNN.yaml. A review is bound to the scene's prose hash;
 * after revision, `reassessEditorial` ("Better?") reports each finding as resolved, persists or stale
 * (its paragraph changed, so the old finding may no longer apply: reopen or close it).
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { parseYaml, toPlain, serialiseYaml, type Plain } from "./yaml.js";
import { decodeStrict, paragraphs, sha256 } from "./text.js";
import { safeWrite, rawSha } from "./write.js";
import { loadBook, type VBook, type VScene } from "./load.js";
import { checkBook } from "./check.js";
import { explainIssue } from "../../explain/explain.js";
import { reviewProse } from "./prose-review.js";
import { loadStory, storyFindings, loadReviewExceptions } from "./story.js";
import { paraHash } from "./perception.js";

export const EDITORIAL_FORMAT = "fw-editorial-1";
export const RESPONSES = ["accept", "reject", "modify", "own-correction", "disagree", "alternatives", "better", "exception", "reopen", "note"] as const;
export type Response = (typeof RESPONSES)[number];

export interface EdFinding {
  readonly id: string;
  readonly key: string;
  readonly module: string;
  readonly priority: 1 | 2 | 3;
  readonly nature: "fact" | "pattern" | "taste";
  readonly origin: "engine" | "prose-review" | "story-records" | "assistant";
  readonly title: string;
  readonly paragraphs: readonly number[];
  readonly paragraphHashes: readonly string[];
  readonly evidence: readonly string[];
  readonly why: string;
  readonly action: string;
  readonly status: "open" | "accepted" | "rejected" | "exception" | "resolved" | "stale";
  readonly discussion: readonly { at: string; response: Response; text: string; by: string }[];
}
export interface EdReview {
  readonly id: string;
  readonly scene: string;
  readonly proseHash: string;
  readonly at: string;
  readonly findings: readonly EdFinding[];
  readonly positives: readonly string[];
  readonly notRun: readonly string[];
}

const MODULE_OF: Record<string, string> = {
  CANON_CONFLICT: "canon consistency", CLAIM_EARLY: "canon consistency", KNOWLEDGE_EARLY: "character knowledge", UNKNOWN_FACT: "canon consistency",
  DAY_BACKWARDS: "timeline and chronology", SEQUENCE_BACKWARDS: "timeline and chronology", REQUIRES_LATER: "scene purpose and dependencies",
  PHRASE: "repetition", OPENING: "repetition", GESTURE: "repetition", TEXT_EMPTY: "completeness", HANDOFF_OPEN: "completeness",
  DUPLICATE_PARAGRAPH: "repetition", NEAR_DUPLICATE_PARAGRAPH: "repetition", REPEATED_GESTURE: "repetition", REPEATED_SENTENCE_ARCHITECTURE: "sentence rhythm",
  REPEATED_OPENING: "repetition", SHORT_SENTENCE_RUN: "sentence rhythm", ONE_SENTENCE_PARAGRAPHS: "sentence rhythm", TRIPLET_CONSTRUCTION: "sentence rhythm",
  FIGURATIVE_DENSITY: "simile and metaphor density", EXPLAINED_SUBTEXT: "exposition", HEDGE_ADVERBS: "generic language", STOCK_EMOTION: "generic language",
  DIALOGUE_ATTRIBUTION_AMBIGUITY: "physical staging", DIALOGUE_TAG_VARIETY: "dialogue", SPEAKER_KNOWLEDGE: "character knowledge",
  RECIPIENT_NOT_PRESENT: "character knowledge", EVIDENCE_NOT_IN_TEXT: "continuity", PROPOSAL_STALE: "continuity", EVIDENCE_MISSING: "continuity",
};

const PROSE_LABEL: Record<string, string> = {
  DUPLICATE_PARAGRAPH: "Duplicated paragraph", NEAR_DUPLICATE_PARAGRAPH: "Nearly duplicated paragraph", REPEATED_GESTURE: "Repeated gesture",
  REPEATED_SENTENCE_ARCHITECTURE: "Repeated sentence shape", REPEATED_OPENING: "Repeated sentence opening", SHORT_SENTENCE_RUN: "Run of short sentences",
  ONE_SENTENCE_PARAGRAPHS: "Many one-sentence paragraphs", TRIPLET_CONSTRUCTION: "Lists of three", FIGURATIVE_DENSITY: "Comparisons",
  EXPLAINED_SUBTEXT: "Description followed by its explanation", HEDGE_ADVERBS: "Hedging adverbs", STOCK_EMOTION: "Stock emotional shorthand",
  DIALOGUE_ATTRIBUTION_AMBIGUITY: "Unattributed dialogue run", DIALOGUE_TAG_VARIETY: "Varied speech tags",
};

/** Modules the deterministic layer does not cover; the assistant may review them and record findings with origin "assistant". */
export const ADVISORY_MODULES = ["emotional credibility", "dialogue naturalness", "viewpoint consistency (narration)", "pacing", "character voice", "relationship development", "author preference compliance", "excessive description"];

export function runEditorial(vault: string, slug: string, sceneId: string, clock: () => Date): EdReview {
  const c = checkBook(vault, slug);
  const book = c.book;
  const scene = book.scenes.find((s) => s.id === sceneId);
  if (!scene) throw new Error(`UNKNOWN_SCENE: ${sceneId}`);
  const paras = paragraphs(scene.body);
  const raw: Omit<EdFinding, "id" | "status" | "discussion">[] = [];
  const hashesFor = (ns: readonly number[]) => ns.map((n) => (paras[n - 1] ? paraHash(paras[n - 1]!) : "")).filter(Boolean);
  // 1. Engine findings for this scene, explained.
  const idx = book.scenes.findIndex((s) => s.id === sceneId);
  c.report.issues.filter((i) => i.sceneId === sceneId || (i.code === "KNOWLEDGE_EARLY" && i.path.startsWith("/book/states/"))).forEach((i, n) => {
    if (i.code.startsWith("APPROVAL")) return;
    if (i.code === "KNOWLEDGE_EARLY" && i.sceneId !== sceneId) return;
    const d = explainIssue(c.compiled.envelope, i, n);
    const lines = d.manuscript.map((q) => q.line);
    const ps = lines.map((ln) => lineToPara(scene, ln)).filter((x): x is number => x !== null);
    raw.push({ key: `${i.code}|${i.path}`, module: MODULE_OF[i.code] ?? "continuity", priority: i.severity === "error" ? 1 : 2, nature: i.severity === "error" ? "fact" : "pattern", origin: "engine", title: d.title, paragraphs: [...new Set(ps)], paragraphHashes: hashesFor(ps), evidence: d.manuscript.map((q) => q.text), why: d.why, action: d.recommended ? `Suggested: ${d.choices.find((x) => x.id === d.recommended!.choice)?.label ?? ""}` : d.choices.length ? `Options: ${d.choices.map((x) => x.label).join("; ")}` : "Your call." });
  });
  void idx;
  // 1b. Vault adapter findings for this scene (records, approvals, handoffs). Structured detail only.
  for (const a of c.adapter.filter((x) => x.sceneId === sceneId && !x.code.startsWith("APPROVAL"))) {
    raw.push({ key: `${a.code}|${a.file ?? ""}|${a.line ?? ""}`, module: MODULE_OF[a.code] ?? "continuity", priority: a.severity === "error" ? 1 : 2, nature: a.severity === "error" ? "fact" : "pattern", origin: "engine", title: `${a.code}: ${a.detail}`, paragraphs: [], paragraphHashes: [], evidence: [], why: a.blocksRelease ? "This blocks a release copy until it is resolved." : "Recorded by the vault checks.", action: "See fw explain for options." });
  }
  // 2. Prose review (author exceptions applied and reported).
  const names = book.characters.flatMap((ch) => [ch.name.split(" ")[0] ?? ch.name, ...ch.aliases]);
  const exceptions = loadReviewExceptions(book).filter((e) => e.scene === null || e.scene === sceneId).map((e) => ({ code: e.code, reason: e.reason, scope: (e.scene ? "scene" : "book") as "scene" | "book", ...(e.match ? { match: e.match } : {}) }));
  const pr = reviewProse({ paragraphs: paras, sceneId, options: { names, exceptions } });
  for (const f of pr.findings) {
    raw.push({ key: `${f.code}|${f.subject}|${sha256(f.evidence.join("|")).slice(0, 12)}`, module: MODULE_OF[f.code] ?? "prose", priority: f.layer === "mechanical" ? 2 : 3, nature: f.layer === "heuristic" ? "taste" : "pattern", origin: "prose-review", title: `${PROSE_LABEL[f.code] ?? f.code}${f.subject ? `: ${f.subject}` : ""} (${f.count === 1 ? "once" : `${f.count} times`})`, paragraphs: f.paragraphs, paragraphHashes: hashesFor(f.paragraphs), evidence: f.evidence.slice(0, 6), why: f.why, action: `It may be fine: ${f.note}` });
  }
  // 3. Story-record findings for this scene.
  const story = loadStory(book);
  const sf = storyFindings(book, story).filter((x) => x.scene === sceneId);
  const noEvidence = sf.filter((x) => x.code === "EVIDENCE_MISSING").map((x) => x.record);
  if (noEvidence.length) raw.push({ key: `EVIDENCE_MISSING|${sha256(noEvidence.join(",")).slice(0, 12)}`, module: "continuity", priority: 3, nature: "pattern", origin: "story-records", title: `${noEvidence.length} accepted record(s) have no quotation from the text: ${noEvidence.join(", ")}`, paragraphs: [], paragraphHashes: [], evidence: [], why: "They rest on your decision alone. That is allowed; a quotation lets the checks notice if the prose later stops supporting them.", action: "Optional: add the line that supports each one." });
  for (const f of sf.filter((x) => x.code !== "EVIDENCE_MISSING")) {
    const p = /paragraph (\d+)/.exec(f.detail);
    const ps = p ? [Number(p[1])] : [];
    raw.push({ key: `${f.code}|${f.record}|${sha256(f.detail).slice(0, 12)}`, module: MODULE_OF[f.code] ?? "continuity", priority: f.layer === "inference" ? 2 : 1, nature: f.layer === "inference" ? "pattern" : "fact", origin: "story-records", title: `${f.record}: ${f.detail}`, paragraphs: ps, paragraphHashes: hashesFor(ps), evidence: [], why: f.layer === "inference" ? "A question about the records, not an error: the line may be a guess, a lie or a slip." : "The records and the text disagree.", action: "Decide whether the text or the record should change, or record why both are right." });
  }
  raw.sort((a, b) => a.priority - b.priority || (a.paragraphs[0] ?? 0) - (b.paragraphs[0] ?? 0) || a.key.localeCompare(b.key));
  const findings: EdFinding[] = raw.map((f, i) => ({ ...f, id: `E${String(i + 1).padStart(2, "0")}`, status: "open", discussion: [] }));
  // Positive observations: checks that ran and found nothing, stated as observations not grades.
  const positives: string[] = [];
  const has = (m: string) => findings.some((f) => f.module === m);
  if (!findings.some((f) => f.origin === "engine" && f.nature === "fact")) positives.push("No canon, knowledge or chronology conflicts in this scene's records.");
  if (!has("repetition")) positives.push("No repeated paragraphs, gestures, phrases or openings at the review thresholds.");
  if (!has("generic language")) positives.push("No stock emotional shorthand or hedge-adverb clusters found by the word lists.");
  if (!has("simile and metaphor density")) positives.push("Comparisons are sparse by the marker count.");
  if (!pr.findings.some((f) => f.code === "DIALOGUE_TAG_VARIETY") && /["\u201c]/.test(scene.body)) positives.push("Dialogue tags stay plain; nothing draws attention to itself.");
  if (pr.exceptions.length) positives.push(`${pr.exceptions.length} pattern(s) you marked as intended are respected.`);
  const review: EdReview = { id: "", scene: sceneId, proseHash: scene.proseHash, at: clock().toISOString(), findings, positives, notRun: ADVISORY_MODULES };
  return review;
}

function lineToPara(scene: VScene, line: number): number | null {
  // Lines in explain quotes are 1-based in the engine text (scene body); count blank-line-separated blocks.
  const lines = scene.body.replace(/\r\n?/g, "\n").split("\n");
  let p = 0, inPara = false;
  for (let i = 0; i < lines.length && i < line; i++) {
    const blank = lines[i]!.trim() === "";
    if (!blank && !inPara) { p++; inPara = true; }
    if (blank) inPara = false;
  }
  return p || null;
}

// ---------- storage, responses, reassessment ----------

const edDir = (book: VBook) => `${book.rel}/_fw/editorial`;
function toPlainReview(r: EdReview): Record<string, Plain> {
  return {
    format: EDITORIAL_FORMAT, id: r.id, scene: r.scene, proseHash: r.proseHash, at: r.at,
    positives: [...r.positives], notRun: [...r.notRun],
    findings: r.findings.map((f) => ({
      id: f.id, key: f.key, module: f.module, priority: String(f.priority), nature: f.nature, origin: f.origin, title: f.title,
      paragraphs: f.paragraphs.map(String), paragraphHashes: [...f.paragraphHashes], evidence: [...f.evidence], why: f.why, action: f.action, status: f.status,
      discussion: f.discussion.map((d) => ({ at: d.at, response: d.response, text: d.text, by: d.by })),
    })),
  };
}
function fromPlain(p: Plain): EdReview {
  const m = p as Record<string, Plain>;
  const str = (x: Plain | undefined) => (typeof x === "string" ? x : "");
  const arr = (x: Plain | undefined) => (Array.isArray(x) ? (x as Plain[]) : []);
  return {
    id: str(m["id"]), scene: str(m["scene"]), proseHash: str(m["proseHash"]), at: str(m["at"]), positives: arr(m["positives"]).map(str), notRun: arr(m["notRun"]).map(str),
    findings: arr(m["findings"]).map((x) => {
      const f = x as Record<string, Plain>;
      return {
        id: str(f["id"]), key: str(f["key"]), module: str(f["module"]), priority: Number(str(f["priority"])) as 1 | 2 | 3, nature: str(f["nature"]) as EdFinding["nature"], origin: str(f["origin"]) as EdFinding["origin"],
        title: str(f["title"]), paragraphs: arr(f["paragraphs"]).map((y) => Number(str(y))), paragraphHashes: arr(f["paragraphHashes"]).map(str), evidence: arr(f["evidence"]).map(str),
        why: str(f["why"]), action: str(f["action"]), status: str(f["status"]) as EdFinding["status"],
        discussion: arr(f["discussion"]).map((d) => { const dd = d as Record<string, Plain>; return { at: str(dd["at"]), response: str(dd["response"]) as Response, text: str(dd["text"]), by: str(dd["by"]) }; }),
      };
    }),
  };
}

export function saveEditorial(vault: string, slug: string, r: EdReview, clock: () => Date): string {
  const book = loadBook(vault, slug);
  const dir = path.join(vault, edDir(book));
  const n = fs.existsSync(dir) ? fs.readdirSync(dir).map((x) => /^ER-(\d{4})\.yaml$/.exec(x)?.[1]).filter((x): x is string => !!x).map(Number) : [];
  const id = `ER-${String((n.length ? Math.max(...n) : 0) + 1).padStart(4, "0")}`;
  safeWrite(vault, `${edDir(book)}/${id}.yaml`, `# ${EDITORIAL_FORMAT}. Advisory only: nothing here changes the manuscript.\n${serialiseYaml(toPlainReview({ ...r, id }))}`, { kind: "absent" }, { allowed: [`${edDir(book)}/`], op: "editorial-review", actor: "assistant", clock });
  return id;
}

export function loadEditorial(vault: string, slug: string, id: string): EdReview {
  const book = loadBook(vault, slug);
  const abs = path.join(vault, edDir(book), `${id}.yaml`);
  if (!fs.existsSync(abs)) throw new Error(`UNKNOWN_REVIEW: ${id}`);
  return fromPlain(toPlain(parseYaml(decodeStrict(fs.readFileSync(abs)))));
}

const NEXT_STATUS: Partial<Record<Response, EdFinding["status"]>> = { accept: "accepted", reject: "rejected", exception: "exception", reopen: "open", "own-correction": "accepted", modify: "accepted" };

/** Records the author's response; the discussion is appended, never replaced. Nothing in the manuscript changes. */
export function respondEditorial(vault: string, slug: string, id: string, findingId: string, response: Response, text: string, by: "author-terminal" | "author-app" | "author-transcribed", clock: () => Date): EdFinding {
  if ((response === "disagree" || response === "exception" || response === "modify" || response === "own-correction") && text.trim().length < 3) throw new Error("COMMENT_REQUIRED: say what you changed or why");
  const book = loadBook(vault, slug);
  const abs = path.join(vault, edDir(book), `${id}.yaml`);
  const r = loadEditorial(vault, slug, id);
  const f = r.findings.find((x) => x.id === findingId);
  if (!f) throw new Error(`UNKNOWN_FINDING: ${findingId}`);
  const nf: EdFinding = { ...f, status: NEXT_STATUS[response] ?? f.status, discussion: [...f.discussion, { at: clock().toISOString(), response, text, by }] };
  const next: EdReview = { ...r, findings: r.findings.map((x) => (x === f ? nf : x)) };
  safeWrite(vault, `${edDir(book)}/${id}.yaml`, `# ${EDITORIAL_FORMAT}. Advisory only: nothing here changes the manuscript.\n${serialiseYaml(toPlainReview(next))}`, { kind: "sha256", value: rawSha(fs.readFileSync(abs)) }, { allowed: [`${edDir(book)}/`], op: "editorial-response", actor: "assistant", clock });
  return nf;
}

export interface Reassessed { readonly id: string; readonly title: string; readonly was: EdFinding["status"]; readonly now: "resolved" | "persists" | "stale" | "unchanged-scene" }

/** "Better?": re-runs the deterministic review on the current text and compares finding by finding. */
export function reassessEditorial(vault: string, slug: string, id: string, clock: () => Date): { scene: string; changed: boolean; items: Reassessed[]; newFindings: EdFinding[] } {
  const prev = loadEditorial(vault, slug, id);
  const cur = runEditorial(vault, slug, prev.scene, clock);
  const changed = cur.proseHash !== prev.proseHash;
  const curKeys = new Map(cur.findings.map((f) => [f.key, f]));
  const book = loadBook(vault, slug);
  const scene = book.scenes.find((s) => s.id === prev.scene)!;
  const nowHashes = new Set(paragraphs(scene.body).map(paraHash));
  const items: Reassessed[] = prev.findings.map((f) => {
    if (!changed) return { id: f.id, title: f.title, was: f.status, now: "unchanged-scene" };
    if (curKeys.has(f.key)) return { id: f.id, title: f.title, was: f.status, now: "persists" };
    const touched = f.paragraphHashes.length > 0 && f.paragraphHashes.some((h) => !nowHashes.has(h));
    return { id: f.id, title: f.title, was: f.status, now: touched || f.paragraphHashes.length === 0 ? "resolved" : "stale" };
  });
  const prevKeys = new Set(prev.findings.map((f) => f.key));
  return { scene: prev.scene, changed, items, newFindings: cur.findings.filter((f) => !prevKeys.has(f.key)) };
}

export function renderEditorial(r: EdReview): string {
  const L: string[] = [`Editorial review ${r.id || "(not saved)"} of ${r.scene} (version ${r.proseHash.slice(0, 18)}). Advisory: nothing here changes your text.`];
  if (r.positives.length) L.push("", "What is working (by these checks):", ...r.positives.map((p) => `  + ${p}`));
  const groups: [string, EdFinding[]][] = [["Matters of fact (records and text disagree)", r.findings.filter((f) => f.nature === "fact")], ["Patterns worth a look", r.findings.filter((f) => f.nature === "pattern")], ["Matters of taste (word-list guesses; your call)", r.findings.filter((f) => f.nature === "taste")]];
  for (const [h, fs2] of groups) {
    if (!fs2.length) continue;
    L.push("", `${h}:`);
    for (const f of fs2) {
      L.push(`  ${f.id} [${f.module}${f.paragraphs.length ? `; paragraph ${f.paragraphs.join(", ")}` : ""}${f.status !== "open" ? `; ${f.status}` : ""}] ${f.title}`);
      for (const e of f.evidence.slice(0, 3)) L.push(`       \u201c${e}\u201d`);
      L.push(`       Why: ${f.why}`, `       ${f.action}`);
      for (const d of f.discussion) L.push(`       - ${d.response} (${d.by}): ${d.text}`);
    }
  }
  if (!r.findings.length) L.push("", "No findings from the deterministic checks.");
  L.push("", `Not covered by these checks (ask the assistant for an advisory read): ${r.notRun.join(", ")}.`);
  return L.join("\n");
}
