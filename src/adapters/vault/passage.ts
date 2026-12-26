/**
 * Numbered read-only scene view and version-bound passage selection.
 *
 * Numbers and anchors are computed on demand from the current prose and never written into the
 * manuscript. A paragraph's anchor is `p:` plus the first 16 hex digits of the SHA-256 of its
 * exact canonical text, the same identity table reads and canon occurrences use. The scene
 * version is its FWCANON-2 proseHash.
 *
 * Selection binds three things: the scene version, the paragraph range and the anchors of the
 * selected paragraphs. A drafting scope made from a selection refuses to apply if any of them
 * no longer holds, so the assistant never revises a paragraph it identified in an earlier text.
 */
import type { VBook, VScene } from "./load.js";
import { paragraphs } from "./text.js";
import { paraHash, segmentParagraph } from "./perception.js";

export interface ViewParagraph {
  readonly n: number;
  readonly anchor: string;
  readonly words: number;
  readonly kinds: readonly string[];
  readonly text: string;
}

export interface SceneView {
  readonly scene: string;
  readonly file: string;
  readonly version: string;
  readonly paragraphs: readonly ViewParagraph[];
}

const words = (t: string) => (t.match(/[\p{L}\p{N}][\p{L}\p{N}'’-]*/gu) ?? []).length;

export function sceneView(book: VBook, scene: VScene): SceneView {
  return {
    scene: scene.id, file: scene.file, version: scene.proseHash,
    paragraphs: paragraphs(scene.body).map((t, i) => ({ n: i + 1, anchor: paraHash(t), words: words(t), kinds: [...new Set(segmentParagraph(book, t).map((s) => s.kind))], text: t })),
  };
}

export function renderView(v: SceneView, opts: { full?: boolean } = {}): string {
  const out = [`${v.scene}  (${v.file})`, `version ${v.version}`, `${v.paragraphs.length} paragraph(s). Numbers are for reference only; they are not in the file.`, ""];
  for (const p of v.paragraphs) {
    const body = opts.full ? p.text : p.text.length > 160 ? `${p.text.slice(0, 157).replace(/\s+\S*$/, "")} ...` : p.text;
    out.push(`[${p.n}] ${p.anchor}  ${p.words} words  (${p.kinds.join(", ")})`);
    out.push(...body.split("\n").map((l) => `    ${l}`), "");
  }
  return `${out.join("\n")}\n`;
}

export class SelectionError extends Error {
  constructor(readonly code: string, reason: string) {
    super(`${code}: ${reason}`);
  }
}

export interface Selection {
  readonly scene: string;
  readonly version: string;
  readonly range: readonly [number, number];
  readonly anchors: readonly string[];
  readonly preview: string;
}

/**
 * Resolves "4", "4-6", "p:<anchor>" or "p:<a>..p:<b>" against the current text. With `expect`, the
 * scene must still be at that version. An anchor that occurs twice (identical paragraphs) is
 * ambiguous and refused rather than guessed.
 */
export function selectPassage(v: SceneView, spec: string, expect?: string | null): Selection {
  if (expect && expect !== v.version) throw new SelectionError("PASSAGE_VERSION_CHANGED", `${v.scene} changed since version ${expect.slice(0, 13)}...; view it again before selecting`);
  const at = (a: string): number => {
    const hits = v.paragraphs.filter((p) => p.anchor === a || (a.length >= 8 && p.anchor.startsWith(a)));
    if (hits.length === 0) throw new SelectionError("PASSAGE_ANCHOR_UNKNOWN", `no paragraph with anchor ${a} in the current text`);
    if (hits.length > 1) throw new SelectionError("PASSAGE_ANCHOR_AMBIGUOUS", `anchor ${a} matches ${hits.length} paragraphs; use numbers from a fresh view`);
    return hits[0]!.n;
  };
  let range: [number, number];
  const s = spec.trim();
  if (/^\d+$/.test(s)) range = [Number(s), Number(s)];
  else if (/^\d+-\d+$/.test(s)) range = s.split("-").map(Number) as [number, number];
  else if (/^p:[0-9a-f]+$/.test(s)) range = [at(s), at(s)];
  else if (/^p:[0-9a-f]+\.\.p:[0-9a-f]+$/.test(s)) { const [a, b] = s.split(".."); range = [at(a!), at(b!)]; }
  else throw new SelectionError("PASSAGE_SPEC_INVALID", `'${spec}' is not a paragraph number, range (4-6) or anchor (p:...)`);
  if (range[0] < 1 || range[1] < range[0] || range[1] > v.paragraphs.length) throw new SelectionError("PASSAGE_RANGE_INVALID", `paragraphs ${range[0]}-${range[1]} do not exist (the scene has ${v.paragraphs.length})`);
  const chosen = v.paragraphs.slice(range[0] - 1, range[1]);
  return { scene: v.scene, version: v.version, range, anchors: chosen.map((p) => p.anchor), preview: chosen.map((p) => `[${p.n}] ${p.text}`).join("\n\n") };
}

export interface ParagraphChange {
  readonly kind: "unchanged" | "changed" | "added" | "removed";
  readonly before: number | null;
  readonly after: number | null;
  readonly beforeText: string | null;
  readonly afterText: string | null;
}

/** Paragraph-level difference (longest common subsequence of exact paragraph texts). */
export function diffParagraphs(beforeBody: string, afterBody: string): ParagraphChange[] {
  const a = paragraphs(beforeBody);
  const b = paragraphs(afterBody);
  const L: number[][] = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0));
  for (let i = a.length - 1; i >= 0; i--) for (let j = b.length - 1; j >= 0; j--) L[i]![j] = a[i] === b[j] ? L[i + 1]![j + 1]! + 1 : Math.max(L[i + 1]![j]!, L[i]![j + 1]!);
  const raw: ParagraphChange[] = [];
  let i = 0, j = 0;
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && a[i] === b[j]) { raw.push({ kind: "unchanged", before: i + 1, after: j + 1, beforeText: a[i]!, afterText: b[j]! }); i++; j++; }
    else if (i < a.length && (j >= b.length || L[i + 1]![j]! >= L[i]![j + 1]!)) { raw.push({ kind: "removed", before: i + 1, after: null, beforeText: a[i]!, afterText: null }); i++; }
    else { raw.push({ kind: "added", before: null, after: j + 1, beforeText: null, afterText: b[j]! }); j++; }
  }
  // A removed paragraph immediately followed by an added one is shown as one changed paragraph.
  const out: ParagraphChange[] = [];
  for (let k = 0; k < raw.length; k++) {
    const r = raw[k]!, n = raw[k + 1];
    if (r.kind === "removed" && n?.kind === "added") { out.push({ kind: "changed", before: r.before, after: n.after, beforeText: r.beforeText, afterText: n.afterText }); k++; }
    else out.push(r);
  }
  return out;
}

export function renderDiff(changes: readonly ParagraphChange[]): string {
  const out: string[] = [];
  for (const c of changes) {
    if (c.kind === "unchanged") continue;
    const label = c.kind === "changed" ? `CHANGED paragraph ${c.before} (now ${c.after})` : c.kind === "added" ? `ADDED paragraph ${c.after}` : `REMOVED paragraph ${c.before}`;
    out.push(label);
    if (c.beforeText !== null) out.push(...c.beforeText.split("\n").map((l) => `  - ${l}`));
    if (c.afterText !== null) out.push(...c.afterText.split("\n").map((l) => `  + ${l}`));
    out.push("");
  }
  const unchanged = changes.filter((c) => c.kind === "unchanged").length;
  out.push(`${unchanged} paragraph(s) unchanged.`);
  return `${out.join("\n")}\n`;
}
