/**
 * Paragraph alignment for long texts. Deterministic; no model.
 *
 * `align` finds which paragraphs of two texts are the same and groups everything else into hunks. Small
 * inputs use an exact longest common subsequence. Large ones are first split at paragraphs that occur
 * exactly once on both sides, so a whole novel can be compared without a table of every pair.
 *
 * `splitKeep` cuts a text into paragraphs AND the exact blank space between them, so a change to one
 * paragraph can be put back without touching a single other character.
 */
export interface Hunk {
  /** Half-open ranges: before[a0, a1) was replaced by after[b0, b1). Either side may be empty. */
  readonly a0: number; readonly a1: number; readonly b0: number; readonly b1: number;
}

const EXACT_LIMIT = 2_000_000;

export function align(a: readonly string[], b: readonly string[]): Hunk[] {
  const pairs: [number, number][] = [];
  match(a, b, 0, a.length, 0, b.length, pairs);
  const out: Hunk[] = [];
  let i = 0, j = 0;
  for (const [x, y] of [...pairs, [a.length, b.length] as [number, number]]) {
    if (x > i || y > j) out.push({ a0: i, a1: x, b0: j, b1: y });
    i = x + 1; j = y + 1;
  }
  return out;
}

function match(a: readonly string[], b: readonly string[], a0: number, a1: number, b0: number, b1: number, out: [number, number][]): void {
  while (a0 < a1 && b0 < b1 && a[a0] === b[b0]) out.push([a0++, b0++]);
  const tail: [number, number][] = [];
  while (a0 < a1 && b0 < b1 && a[a1 - 1] === b[b1 - 1]) tail.push([--a1, --b1]);
  if (a0 < a1 && b0 < b1) {
    if ((a1 - a0) * (b1 - b0) <= EXACT_LIMIT) exact(a, b, a0, a1, b0, b1, out);
    else {
      const anchors = uniquePairs(a, b, a0, a1, b0, b1);
      let i = a0, j = b0;
      for (const [x, y] of anchors) { match(a, b, i, x, j, y, out); out.push([x, y]); i = x + 1; j = y + 1; }
      // With no anchor at all the whole range is one replaced block: true, if coarse.
      if (anchors.length) match(a, b, i, a1, j, b1, out);
    }
  }
  out.push(...tail.reverse());
}

function exact(a: readonly string[], b: readonly string[], a0: number, a1: number, b0: number, b1: number, out: [number, number][]): void {
  const n = a1 - a0, m = b1 - b0, w = m + 1;
  const L = new Uint32Array((n + 1) * w);
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) L[i * w + j] = a[a0 + i] === b[b0 + j] ? L[(i + 1) * w + j + 1]! + 1 : Math.max(L[(i + 1) * w + j]!, L[i * w + j + 1]!);
  for (let i = 0, j = 0; i < n && j < m;) {
    if (a[a0 + i] === b[b0 + j]) { out.push([a0 + i, b0 + j]); i++; j++; } else if (L[(i + 1) * w + j]! >= L[i * w + j + 1]!) i++; else j++;
  }
}

/** Paragraphs found exactly once on each side, in an order both sides agree on (longest increasing run). */
function uniquePairs(a: readonly string[], b: readonly string[], a0: number, a1: number, b0: number, b1: number): [number, number][] {
  const once = (t: readonly string[], from: number, to: number) => { const m = new Map<string, number>(); for (let i = from; i < to; i++) m.set(t[i]!, m.has(t[i]!) ? -1 : i); return m; };
  const A = once(a, a0, a1), B = once(b, b0, b1);
  const both: [number, number][] = [];
  for (const [t, i] of A) { const j = B.get(t); if (i >= 0 && j !== undefined && j >= 0) both.push([i, j]); }
  both.sort((x, y) => x[0] - y[0]);
  const ends: number[] = [], prev = new Array<number>(both.length).fill(-1);
  both.forEach(([, j], k) => {
    let lo = 0, hi = ends.length;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (both[ends[mid]!]![1] < j) lo = mid + 1; else hi = mid; }
    prev[k] = lo > 0 ? ends[lo - 1]! : -1;
    ends[lo] = k;
  });
  const run: [number, number][] = [];
  for (let k = ends.length ? ends[ends.length - 1]! : -1; k >= 0; k = prev[k]!) run.push(both[k]!);
  return run.reverse();
}

export interface Kept { readonly lead: string; readonly items: readonly { readonly text: string; readonly sep: string }[] }

/** `lead` + every item's text and separator, joined, is exactly the input. Line endings must already be LF. */
export function splitKeep(text: string): Kept {
  const lead = /^\n*/.exec(text)![0];
  const rest = text.slice(lead.length);
  const items: { text: string; sep: string }[] = [];
  const re = /\n[ \t]*\n+|\n+$/g;
  let at = 0;
  for (let m = re.exec(rest); m; m = re.exec(rest)) { items.push({ text: rest.slice(at, m.index), sep: m[0] }); at = m.index + m[0].length; }
  if (at < rest.length) items.push({ text: rest.slice(at), sep: "" });
  return { lead, items };
}

export function joinKept(k: Kept): string { return k.lead + k.items.map((i) => i.text + i.sep).join(""); }

/** Replaces items [from, to) with new paragraphs. Every other character stays as it was. */
export function spliceKept(k: Kept, from: number, to: number, paras: readonly string[]): Kept {
  const items = [...k.items];
  const added = paras.map((text) => ({ text, sep: "\n\n" }));
  if (added.length) {
    if (to >= items.length) added[added.length - 1]!.sep = items.length ? items[items.length - 1]!.sep : "\n";
    else if (to > from) added[added.length - 1]!.sep = items[to - 1]!.sep;
    if (from > 0 && from === items.length) items[from - 1] = { ...items[from - 1]!, sep: "\n\n" };
  } else if (to >= items.length && from > 0 && to > from) items[from - 1] = { ...items[from - 1]!, sep: items[items.length - 1]!.sep };
  items.splice(from, to - from, ...added);
  return { lead: k.lead, items };
}

export const countWords = (t: string): number => (t.match(/[\p{L}\p{N}][\p{L}\p{N}'\u2019-]*/gu) ?? []).length;

/** One changed place, as an author can read it: "-" was there, "+" is there now. */
export function renderHunk(before: readonly string[], after: readonly string[]): string {
  const mark = (sign: string, t: string) => t.split("\n").map((l) => `  ${sign} ${l}`).join("\n");
  return [...before.map((t) => mark("-", t)), ...after.map((t) => mark("+", t))].join("\n\n");
}

/** The same place in two columns. Long lines are wrapped; nothing is shortened. */
export function renderSideBySide(before: readonly string[], after: readonly string[], width = 56): string {
  const wrap = (t: string): string[] => t.split("\n").flatMap((line) => {
    const out: string[] = []; let cur = "";
    for (const w of line.split(" ")) { if (cur && cur.length + 1 + w.length > width) { out.push(cur); cur = w; } else cur = cur ? `${cur} ${w}` : w; }
    return [...out, cur];
  });
  const L: string[] = [];
  for (let i = 0; i < Math.max(before.length, after.length); i++) {
    const l = wrap(before[i] ?? ""), r = wrap(after[i] ?? "");
    for (let k = 0; k < Math.max(l.length, r.length); k++) L.push(`  ${(l[k] ?? "").padEnd(width)} | ${r[k] ?? ""}`.trimEnd());
    L.push(`  ${"".padEnd(width)} |`);
  }
  return L.slice(0, -1).join("\n");
}
