import * as path from "node:path";
/**
 * fw-annotations-1: deterministic extraction of author editorial annotations.
 *
 * Conventions:
 *  1. Inline comments are enclosed between paired `||` delimiters.
 *  2. An unmatched `||` introduces an end-of-line comment that runs to the end of that line.
 *  3. A line may hold several annotation blocks.
 *  4. A block may hold several observations.
 *  5. A single `|` inside a block separates observations; it never starts a block.
 *
 * Nothing is discarded: every block keeps its exact raw text and byte offsets, and the stripped
 * text is never assumed to reconstruct the original prose. Where the target of an annotation
 * (phrase, sentence, paragraph, earlier passage) cannot be told from the layout, the uncertainty is
 * recorded, not resolved. This module reads no files and calls no model.
 */
import { createHash } from "node:crypto";

export const ANNOTATION_FORMAT = "fw-annotations-1";

export type BlockKind = "inline" | "end-of-line";

export interface Observation {
  /** Exact text between separators, untrimmed. */
  readonly raw: string;
  /** Same text with surrounding whitespace removed (nothing else changed). */
  readonly text: string;
  /** Quoted strings inside the observation: candidate replacement or cited wording (unconfirmed). */
  readonly quoted: readonly string[];
}

export interface AnnotationBlock {
  readonly id: string;
  readonly file: string;
  /** 1-based line number in the annotated file. */
  readonly line: number;
  /** 1-based paragraph number (paragraphs are separated by blank lines) in the annotated file. */
  readonly paragraph: number;
  readonly kind: BlockKind;
  /** UTF-8 byte offsets in the annotated file: [start of opening delimiter, end of block). */
  readonly byteStart: number;
  readonly byteEnd: number;
  /** UTF-16 code-unit offsets within the line (for display). */
  readonly colStart: number;
  readonly colEnd: number;
  /** Exact block text including delimiters. */
  readonly raw: string;
  /** Exact text between the delimiters (or after the opening delimiter for end-of-line). */
  readonly body: string;
  readonly observations: readonly Observation[];
  /** Up to `context` characters of the line's prose before and after the block (annotations removed). */
  readonly before: string;
  readonly after: string;
  /** Where the comment is placed, which bounds what it might refer to. */
  readonly placement: "after-text" | "line-start" | "own-line" | "mid-sentence";
  /** Candidate targets the layout allows; more than one means the target is uncertain. */
  readonly candidateTargets: readonly ("phrase" | "sentence" | "paragraph" | "earlier-passage")[];
  readonly flags: readonly string[];
}

export interface ExtractResult {
  readonly format: typeof ANNOTATION_FORMAT;
  readonly file: string;
  readonly sha256: string;
  readonly bytes: number;
  readonly lines: number;
  readonly blocks: readonly AnnotationBlock[];
  /** The annotated text with every block removed and nothing else changed (line structure kept). */
  readonly stripped: string;
  /** Problems with the delimiters themselves (for example `|||`). */
  readonly delimiterIssues: readonly { line: number; col: number; issue: string }[];
}

const sha = (b: Uint8Array | string): string => createHash("sha256").update(b).digest("hex");
const utf8Len = (s: string): number => Buffer.byteLength(s, "utf8");
const QUOTED = /"([^"\n]+)"|\u201c([^\u201d\n]+)\u201d|'([^'\n]{2,})'(?![a-z])/g;

function splitObservations(body: string): Observation[] {
  // A single `|` separates observations. `||` cannot occur inside a body (it would have closed it).
  const parts = body.split("|");
  return parts.map((raw) => {
    const quoted: string[] = [];
    for (const m of raw.matchAll(QUOTED)) quoted.push((m[1] ?? m[2] ?? m[3] ?? "").trim());
    return { raw, text: raw.trim(), quoted };
  });
}

interface Delim { col: number; triple: boolean }

/** Positions of `||` delimiters on a line, scanning left to right without overlap. */
function delimiters(line: string): Delim[] {
  const out: Delim[] = [];
  let i = 0;
  while (i < line.length - 1) {
    if (line[i] === "|" && line[i + 1] === "|") {
      const triple = line[i + 2] === "|";
      out.push({ col: i, triple });
      i += 2;
    } else i++;
  }
  return out;
}

export function extractAnnotations(file: string, data: Uint8Array | string, opts: { context?: number } = {}): ExtractResult {
  const context = opts.context ?? 120;
  const bytes = typeof data === "string" ? Buffer.from(data, "utf8") : Buffer.from(data);
  const text = bytes.toString("utf8");
  if (Buffer.from(text, "utf8").length !== bytes.length || text.includes("\uFFFD")) throw new Error(`${file}: not valid UTF-8`);
  // Keep the original line terminator so byte offsets stay exact.
  const rawLines = text.split(/(?<=\n)/);
  const blocks: AnnotationBlock[] = [];
  const issues: { line: number; col: number; issue: string }[] = [];
  const strippedLines: string[] = [];
  let byteBase = 0;
  let paragraph = 0;
  let prevBlank = true;
  let seq = 0;
  rawLines.forEach((full, idx) => {
    const lineNo = idx + 1;
    const eol = full.endsWith("\r\n") ? "\r\n" : full.endsWith("\n") ? "\n" : "";
    const line = full.slice(0, full.length - eol.length);
    const blank = line.trim() === "";
    if (!blank && prevBlank) paragraph++;
    prevBlank = blank;
    const ds = delimiters(line);
    for (const d of ds) if (d.triple) issues.push({ line: lineNo, col: d.col + 1, issue: "three or more consecutive '|': read as '||' followed by '|' (observation separator)" });
    // Pair delimiters; an odd final delimiter opens an end-of-line comment.
    const spans: { start: number; end: number; bodyStart: number; bodyEnd: number; kind: BlockKind }[] = [];
    for (let k = 0; k < ds.length; k += 2) {
      const open = ds[k]!;
      const close = ds[k + 1];
      if (close) spans.push({ start: open.col, end: close.col + 2, bodyStart: open.col + 2, bodyEnd: close.col, kind: "inline" });
      else spans.push({ start: open.col, end: line.length, bodyStart: open.col + 2, bodyEnd: line.length, kind: "end-of-line" });
    }
    // Stripped line: remove every span, change nothing else.
    let stripped = "";
    let cur = 0;
    for (const s of spans) { stripped += line.slice(cur, s.start); cur = s.end; }
    stripped += line.slice(cur);
    strippedLines.push(stripped + eol);
    const prose = stripped;
    spans.forEach((s) => {
      seq++;
      const body = line.slice(s.bodyStart, s.bodyEnd);
      // Context: prose on the same line (other blocks removed).
      const beforeRaw = (() => { let out = ""; let c = 0; for (const o of spans) { if (o.start >= s.start) break; out += line.slice(c, o.start); c = o.end; } return out + line.slice(c, s.start); })();
      const afterRaw = (() => { let out = ""; let c = s.end; for (const o of spans) { if (o.start < s.end) continue; out += line.slice(c, o.start); c = o.end; } return out + line.slice(c); })();
      const before = beforeRaw.slice(-context);
      const after = afterRaw.slice(0, context);
      const ownLine = prose.trim() === "";
      const beforeTrim = beforeRaw.trimEnd();
      const placement: AnnotationBlock["placement"] = ownLine ? "own-line"
        : beforeRaw.trim() === "" ? "line-start"
        : /[.!?"'\u201d\u2019)]$/.test(beforeTrim) ? "after-text"
        : "mid-sentence";
      const candidateTargets: AnnotationBlock["candidateTargets"] = placement === "own-line" ? ["paragraph", "earlier-passage"]
        : placement === "line-start" ? ["sentence", "paragraph", "earlier-passage"]
        : placement === "mid-sentence" ? ["phrase", "sentence"]
        : ["phrase", "sentence", "paragraph"];
      const observations = splitObservations(body);
      const flags: string[] = [];
      if (observations.length > 1) flags.push("multiple-observations");
      if (s.kind === "end-of-line") flags.push("end-of-line");
      if (body.trim() === "") flags.push("empty-body");
      if (observations.some((o) => o.text === "")) flags.push("empty-observation");
      if (observations.some((o) => o.quoted.length > 0)) flags.push("quoted-wording");
      const byteStart = byteBase + utf8Len(line.slice(0, s.start));
      const byteEnd = byteBase + utf8Len(line.slice(0, s.end));
      blocks.push({
        id: `${file.replace(/\.[^.]*$/, "")}-A${String(seq).padStart(3, "0")}`,
        file, line: lineNo, paragraph, kind: s.kind, byteStart, byteEnd, colStart: s.start, colEnd: s.end,
        raw: line.slice(s.start, s.end), body, observations, before, after, placement, candidateTargets, flags,
      });
    });
    byteBase += utf8Len(full);
  });
  return { format: ANNOTATION_FORMAT, file, sha256: sha(bytes), bytes: bytes.length, lines: rawLines.length, blocks, stripped: strippedLines.join(""), delimiterIssues: issues };
}

/** Whitespace-normalised paragraphs (blank-line separated) with their 1-based numbers. */
export function paragraphsOf(text: string): { n: number; text: string }[] {
  const out: { n: number; text: string }[] = [];
  let n = 0;
  for (const p of text.replace(/\r\n?/g, "\n").split(/\n\s*\n/)) {
    const t = p.replace(/\s+/g, " ").trim();
    if (t) out.push({ n: ++n, text: t });
  }
  return out;
}

const tokens = (s: string): string[] => s.toLowerCase().replace(/[\u2018\u2019]/g, "'").replace(/[\u201c\u201d]/g, '"').match(/[a-z0-9']+/g) ?? [];

/** Token-set Dice similarity, 0 to 1. */
export function similarity(a: string, b: string): number {
  const A = tokens(a), B = tokens(b);
  if (A.length === 0 && B.length === 0) return 1;
  const count = new Map<string, number>();
  for (const t of A) count.set(t, (count.get(t) ?? 0) + 1);
  let common = 0;
  for (const t of B) { const c = count.get(t) ?? 0; if (c > 0) { common++; count.set(t, c - 1); } }
  return (2 * common) / (A.length + B.length);
}

export type MappingConfidence = "exact" | "high" | "partial" | "none";

export interface ParagraphMapping {
  readonly annotated: number;
  readonly source: number | null;
  readonly score: number;
  readonly confidence: MappingConfidence;
  /** Present when two source paragraphs score within 0.02 of each other. */
  readonly ambiguousWith?: number;
}

export interface BlockMapping {
  readonly id: string;
  readonly sourceParagraph: number | null;
  readonly confidence: MappingConfidence;
  /** Source text the comment most likely follows (exact substring of the source when found). */
  readonly anchor: string | null;
  readonly anchorFoundInSource: boolean;
  readonly ambiguity: readonly string[];
}

/**
 * Aligns the stripped annotated text with the unannotated source, paragraph by paragraph, then places
 * each block. Exact and high mappings are evidence; partial and none are reported, never guessed.
 */
export function mapToSource(res: ExtractResult, source: string): { paragraphs: ParagraphMapping[]; blocks: BlockMapping[]; sourceSha256: string; unmatchedSource: number[] } {
  const ann = paragraphsOf(res.stripped);
  const src = paragraphsOf(source);
  const normSource = source.replace(/\r\n?/g, "\n").replace(/\s+/g, " ");
  const paragraphs: ParagraphMapping[] = ann.map((p) => {
    let best: { n: number; s: number } | null = null;
    let second: { n: number; s: number } | null = null;
    for (const q of src) {
      const s = p.text === q.text ? 1 : similarity(p.text, q.text);
      if (!best || s > best.s) { second = best; best = { n: q.n, s }; } else if (!second || s > second.s) second = { n: q.n, s };
    }
    const score = best ? Math.round(best.s * 1000) / 1000 : 0;
    const exact = !!best && src.find((q) => q.n === best!.n)!.text === p.text;
    const confidence: MappingConfidence = !best || best.s < 0.5 ? "none" : exact ? "exact" : best.s >= 0.9 ? "high" : "partial";
    const m: ParagraphMapping = { annotated: p.n, source: confidence === "none" ? null : best!.n, score, confidence };
    return second && best && best.s - second.s < 0.02 && best.s >= 0.5 ? { ...m, ambiguousWith: second.n } : m;
  });
  // Annotated paragraph numbers in `res.blocks` count paragraphs of the annotated file, which can include
  // annotation-only paragraphs; re-derive the paragraph number of each block in the stripped text.
  const strippedParaOfLine = (() => {
    const map = new Map<number, number>();
    let n = 0, prevBlank = true;
    res.stripped.split(/(?<=\n)/).forEach((l, i) => { const blank = l.trim() === ""; if (!blank && prevBlank) n++; prevBlank = blank; map.set(i + 1, blank ? (n === 0 ? 0 : -n) : n); });
    return map;
  })();
  const blocks: BlockMapping[] = res.blocks.map((b) => {
    const ambiguity: string[] = [];
    let pn = strippedParaOfLine.get(b.line) ?? 0;
    if (pn <= 0) { ambiguity.push("comment stands on its own line: it may refer to the paragraph before it or a longer earlier passage"); pn = Math.abs(pn); }
    const pm = paragraphs.find((m) => m.annotated === pn);
    if (b.candidateTargets.length > 1) ambiguity.push(`target could be: ${b.candidateTargets.join(", ")}`);
    if (b.flags.includes("multiple-observations")) ambiguity.push(`${b.observations.length} observations in one block; each may target a different span`);
    if (pm?.ambiguousWith) ambiguity.push(`paragraph matches source ${pm.source} and ${pm.ambiguousWith} almost equally`);
    if (!pm || pm.confidence === "none") ambiguity.push("no source paragraph found for this location");
    else if (pm.confidence === "partial") ambiguity.push("annotated paragraph differs materially from the source (edits or wrapping)");
    // Anchor: the last sentence fragment before the block, checked as an exact substring of the source.
    const lead = b.before.replace(/\s+/g, " ").trim();
    const frag = lead.length === 0 ? null : (lead.match(/[^.!?]*[.!?]?["'\u201d\u2019]?\s*$/)?.[0] ?? lead).trim().slice(-160) || lead.slice(-160);
    let anchor: string | null = frag && frag.length > 0 ? frag : null;
    let found = anchor !== null && normSource.includes(anchor);
    if (anchor && !found) {
      // Try the longest suffix of at least 20 characters that does occur in the source.
      for (let k = anchor.length - 1; k >= 20; k--) { const tail = anchor.slice(anchor.length - k); if (normSource.includes(tail)) { anchor = tail; found = true; break; } }
      if (!found) ambiguity.push("text before the comment is not found verbatim in the source");
    }
    return { id: b.id, sourceParagraph: pm?.source ?? null, confidence: pm?.confidence ?? "none", anchor, anchorFoundInSource: found, ambiguity };
  });
  const mapped = new Set(paragraphs.map((p) => p.source).filter((x): x is number => x !== null));
  return { paragraphs, blocks, sourceSha256: sha(source), unmatchedSource: src.map((q) => q.n).filter((n) => !mapped.has(n)) };
}

/**
 * True when `child` is `parent` or inside it, comparing whole path segments (case-insensitively, as on
 * Windows). A sibling folder whose name merely starts with the parent's name is NOT inside it.
 */
export function isInside(child: string, parent: string): boolean {
  const rel = path.relative(parent.toLowerCase(), child.toLowerCase());
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}
