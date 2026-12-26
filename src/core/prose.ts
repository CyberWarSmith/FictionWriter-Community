/**
 * Mechanical prose analysis for profile romance-0.1.
 *
 * The engine measures and reports. It never rewrites, normalises or stores
 * changed text. All positions refer to the original string:
 * - one-based line and one-based Unicode code-point column;
 * - CRLF and LF are each one line break (a lone CR is an ordinary character);
 * - a non-BMP character (for example an emoji) is one column;
 * - a decomposed accent is two columns, a precomposed one is one column.
 *
 * Tokens are runs of letters, numbers and combining marks (\p{L}\p{N}\p{M}),
 * with internal straight (U+0027) or curly (U+2019) apostrophes. A token's
 * comparison key is: JS default lowercase, curly apostrophe to straight, then
 * NFC. Word counts count original tokens.
 *
 * Sentences end at runs of . ? ! or at the end of the text. Empty sentences
 * are omitted. This approximation splits abbreviations and decimals, and does
 * not end a sentence at a paragraph break without punctuation.
 *
 * Thresholds are the provisional test defaults of the specification, not
 * findings about any author's voice.
 */
import { structuralIssue, type Issue, type TextLocation } from "./issue.js";
import type { IssueCode } from "./codes.js";

/** romance-0.1 provisional test thresholds (specifications/PROSE_VALIDATION.md). */
export const PROSE_PROFILE = Object.freeze({
  phraseLength: 4,
  phraseMinimum: 3,
  openingLength: 2,
  openingMinimum: 3,
  gesture: Object.freeze(["raised", "an", "eyebrow"]),
  gestureMinimum: 3,
  forbidden: "\u2014",
});

export interface SceneMetrics {
  readonly sceneId: string;
  readonly words: number;
  readonly sentenceLengths: readonly number[];
}

export interface SceneProse {
  readonly metrics: SceneMetrics;
  /** EM_DASH errors and PHRASE, OPENING, GESTURE warnings, in discovery order. */
  readonly issues: readonly Issue[];
}

interface Token {
  readonly key: string;
  readonly at: TextLocation;
}

const TOKEN_OR_END = /([\p{L}\p{N}\p{M}]+(?:['\u2019][\p{L}\p{N}\p{M}]+)*)|([.?!]+)/gu;

/** Analyses one scene's text. `path` is the scene's text pointer. */
export function analyseScene(text: string, sceneId: string, path: string): SceneProse {
  const locate = locator(text);
  const sentences: Token[][] = [];
  let current: Token[] = [];
  let words = 0;
  for (const match of text.matchAll(TOKEN_OR_END)) {
    const word = match[1];
    if (word !== undefined) {
      words++;
      current.push({ key: comparisonKey(word), at: locate(match.index) });
    } else if (current.length > 0) {
      sentences.push(current);
      current = [];
    }
  }
  if (current.length > 0) sentences.push(current);

  const issues: Issue[] = [];
  const dashes = locateAll(text, PROSE_PROFILE.forbidden, locate);
  if (dashes.length > 0) issues.push(proseIssue("EM_DASH", path, sceneId, dashes));

  // PHRASE: each four-token sequence within a sentence, three or more times.
  for (const locations of repeated(windows(sentences, PROSE_PROFILE.phraseLength), PROSE_PROFILE.phraseMinimum)) {
    issues.push(proseIssue("PHRASE", path, sceneId, locations));
  }
  // OPENING: the same first two tokens on three or more sentences.
  const openings = sentences
    .filter((s) => s.length >= PROSE_PROFILE.openingLength)
    .map((s) => ({ key: keyOf(s.slice(0, PROSE_PROFILE.openingLength)), at: (s[0] as Token).at }));
  for (const locations of repeated(openings, PROSE_PROFILE.openingMinimum)) {
    issues.push(proseIssue("OPENING", path, sceneId, locations));
  }
  // GESTURE: the contiguous gesture within a sentence, three or more times.
  const gestureKey = keyOf(PROSE_PROFILE.gesture.map((key) => ({ key, at: { line: 0, column: 0 } })));
  const gestures = windows(sentences, PROSE_PROFILE.gesture.length).filter((w) => w.key === gestureKey);
  if (gestures.length >= PROSE_PROFILE.gestureMinimum) {
    issues.push(proseIssue("GESTURE", path, sceneId, gestures.map((g) => g.at)));
  }

  return Object.freeze({
    metrics: Object.freeze({
      sceneId,
      words,
      sentenceLengths: Object.freeze(sentences.map((s) => s.length)),
    }),
    issues: Object.freeze(issues),
  });
}

/** JS default lowercase, curly apostrophe to straight, then NFC. Comparison only. */
export function comparisonKey(token: string): string {
  return token.toLowerCase().replaceAll("\u2019", "'").normalize("NFC");
}

/**
 * Maps a UTF-16 index of `text` to its one-based line and code-point column.
 * CRLF counts as one break: the CR takes the column before the break.
 */
export function locator(text: string): (utf16Index: number) => TextLocation {
  const lines = new Array<number>(text.length + 1);
  const columns = new Array<number>(text.length + 1);
  let line = 1;
  let column = 1;
  let i = 0;
  while (i < text.length) {
    const width = (text.codePointAt(i) ?? 0) > 0xffff ? 2 : 1;
    for (let k = 0; k < width; k++) {
      lines[i + k] = line;
      columns[i + k] = column;
    }
    const ch = text[i];
    if (ch === "\n") {
      line++;
      column = 1;
    } else if (!(ch === "\r" && text[i + 1] === "\n")) {
      column++;
    }
    i += width;
  }
  lines[text.length] = line;
  columns[text.length] = column;
  return (index) => Object.freeze({ line: lines[index] ?? line, column: columns[index] ?? column });
}

function locateAll(text: string, needle: string, locate: (i: number) => TextLocation): TextLocation[] {
  const found: TextLocation[] = [];
  for (let i = text.indexOf(needle); i !== -1; i = text.indexOf(needle, i + needle.length)) found.push(locate(i));
  return found;
}

function keyOf(tokens: readonly Token[]): string {
  return JSON.stringify(tokens.map((t) => t.key));
}

/** Every contiguous window of `size` tokens inside one sentence, in reading order. */
function windows(sentences: readonly Token[][], size: number): { key: string; at: TextLocation }[] {
  const out: { key: string; at: TextLocation }[] = [];
  for (const s of sentences) {
    for (let i = 0; i + size <= s.length; i++) out.push({ key: keyOf(s.slice(i, i + size)), at: (s[i] as Token).at });
  }
  return out;
}

/** Locations of every key seen at least `minimum` times, ordered by first occurrence. */
function repeated(items: readonly { key: string; at: TextLocation }[], minimum: number): TextLocation[][] {
  const groups = new Map<string, TextLocation[]>();
  for (const { key, at } of items) groups.set(key, [...(groups.get(key) ?? []), at]);
  return [...groups.values()].filter((locations) => locations.length >= minimum);
}

function proseIssue(code: IssueCode, path: string, sceneId: string, locations: readonly TextLocation[]): Issue {
  const base = structuralIssue(code, path, sceneId);
  return Object.freeze({ ...base, locations: Object.freeze([...locations]), count: locations.length });
}
