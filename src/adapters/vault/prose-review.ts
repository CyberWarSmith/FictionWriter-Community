/**
 * Prose review. A deterministic, evidence-bound aid that helps an author REVIEW
 * habitual prose patterns in a scene.
 *
 * What it is not: it is not an authorship detector and never claims to know whether a person
 * or a model wrote a text. It is not a quality score. It never rewrites prose; optional
 * `alternatives` are offered only for purely mechanical issues (an exact duplicate paragraph)
 * and only when asked for.
 *
 * Every evidence string is an exact slice of the input paragraph it is attributed to. Lexicons
 * and thresholds are options so an author profile can supply its own. The same input always
 * gives byte-identical output: no clock, no randomness, no model, no network.
 */

export const PROSE_REVIEW_FORMAT = "fw-prose-review-1";

export type ReviewLayer = "mechanical" | "structural" | "heuristic";

export type ReviewCode =
  | "DUPLICATE_PARAGRAPH"
  | "NEAR_DUPLICATE_PARAGRAPH"
  | "REPEATED_GESTURE"
  | "REPEATED_SENTENCE_ARCHITECTURE"
  | "REPEATED_OPENING"
  | "SHORT_SENTENCE_RUN"
  | "ONE_SENTENCE_PARAGRAPHS"
  | "TRIPLET_CONSTRUCTION"
  | "FIGURATIVE_DENSITY"
  | "EXPLAINED_SUBTEXT"
  | "HEDGE_ADVERBS"
  | "STOCK_EMOTION"
  | "DIALOGUE_ATTRIBUTION_AMBIGUITY"
  | "DIALOGUE_TAG_VARIETY";

export const REVIEW_CODES: readonly ReviewCode[] = [
  "DUPLICATE_PARAGRAPH",
  "NEAR_DUPLICATE_PARAGRAPH",
  "REPEATED_GESTURE",
  "REPEATED_SENTENCE_ARCHITECTURE",
  "REPEATED_OPENING",
  "SHORT_SENTENCE_RUN",
  "ONE_SENTENCE_PARAGRAPHS",
  "TRIPLET_CONSTRUCTION",
  "FIGURATIVE_DENSITY",
  "EXPLAINED_SUBTEXT",
  "HEDGE_ADVERBS",
  "STOCK_EMOTION",
  "DIALOGUE_ATTRIBUTION_AMBIGUITY",
  "DIALOGUE_TAG_VARIETY",
];

export interface ReviewInstance {
  /** 1-based index into the input paragraphs array. */
  paragraph: number;
  /** Exact substring of that input paragraph. */
  text: string;
}

export interface ReviewFinding {
  code: ReviewCode;
  layer: ReviewLayer;
  /** What the finding is about (a gesture family, an opening word, a signature), or null. */
  subject: string | null;
  /** 1-based paragraph indices, ascending, unique. */
  paragraphs: number[];
  /** Unique exact substrings of the input, in first-seen order. */
  evidence: string[];
  instances: ReviewInstance[];
  count: number;
  /** Groups of paragraphs where instances fall close together; empty when not relevant. */
  clusters: number[][];
  metrics: Record<string, number>;
  why: string;
  note: string;
  alternatives?: string[];
}

export interface ReviewException {
  code: string;
  /** Case-insensitive text; when given, only instances whose evidence contains it are suppressed. */
  match?: string;
  scope?: "scene" | "book";
  reason: string;
}

export interface ExceptionReport {
  code: string;
  match: string | null;
  scope: "scene" | "book";
  reason: string;
  suppressedFindings: number;
  suppressedInstances: number;
  paragraphs: number[];
}

export interface OverlapSuppression {
  code: ReviewCode;
  paragraph: number;
  duplicateOf: number;
  reason: string;
}

export interface ReviewOptions {
  /** Turn individual checks off (true or absent means on). */
  checks?: Partial<Record<ReviewCode, boolean>>;
  exceptions?: ReviewException[];
  /** Offer alternatives for purely mechanical findings. Default false. */
  includeAlternatives?: boolean;
  /** Let lexicon checks look inside quoted dialogue. Default false. */
  includeDialogue?: boolean;
  /** Character names, used to classify sentence openings. */
  names?: string[];
  duplicateMinWords?: number;
  nearDuplicateOverlap?: number;
  gestureLexicon?: Record<string, string[]>;
  gestureFamilyThreshold?: number;
  gestureTotalPer1000?: number;
  gestureTotalMinCount?: number;
  clusterWindow?: number;
  architectureRunLength?: number;
  pairMinWords?: number;
  openingParagraphThreshold?: number;
  openingRunLength?: number;
  shortSentenceMaxWords?: number;
  shortSentenceRunLength?: number;
  oneSentenceParagraphMinCount?: number;
  oneSentenceParagraphRatio?: number;
  /** Only one-sentence paragraphs of at most this many words count. */
  oneSentenceParagraphMaxWords?: number;
  tripletThreshold?: number;
  figurativeMarkers?: string[];
  figurativePer1000?: number;
  figurativeMinCount?: number;
  subtextPatterns?: string[];
  subtextMinCount?: number;
  hedgeWords?: string[];
  hedgePer1000?: number;
  hedgeMinCount?: number;
  stockEmotionPhrases?: string[];
  stockEmotionMinCount?: number;
  unattributedRunLength?: number;
  speechVerbs?: string[];
  plainSpeechVerbs?: string[];
  tagVarietyMinOther?: number;
}

export interface ReviewResult {
  format: typeof PROSE_REVIEW_FORMAT;
  sceneId: string | null;
  notice: string;
  stats: { paragraphs: number; nonEmptyParagraphs: number; words: number; sentences: number };
  findings: ReviewFinding[];
  exceptions: ExceptionReport[];
  suppressed: OverlapSuppression[];
}

export const REVIEW_NOTICE =
  "This review counts habitual patterns for the author to consider. It does not judge quality, does not rewrite anything, and cannot tell whether a person or a model wrote the text.";

export const DEFAULT_GESTURE_LEXICON: Readonly<Record<string, readonly string[]>> = {
  nod: ["nod", "nods", "nodded", "nodding"],
  sigh: ["sigh", "sighs", "sighed", "sighing"],
  shrug: ["shrug", "shrugs", "shrugged", "shrugging"],
  smile: ["smile", "smiles", "smiled", "smiling"],
  grin: ["grin", "grins", "grinned", "grinning"],
  frown: ["frown", "frowns", "frowned", "frowning"],
  swallow: ["swallowed"],
  exhale: ["exhaled"],
  breath: ["breath"],
  jaw: ["jaw tightened"],
  eyebrow: ["raised an eyebrow"],
  "hand through hair": ["ran a hand through"],
};

export const DEFAULT_FIGURATIVE_MARKERS: readonly string[] = ["like a", "like an", "like the", "as if", "as though", "the way a", "the way the"];

export const DEFAULT_SUBTEXT_PATTERNS: readonly string[] = [
  "as if to say",
  "as though to say",
  "which meant",
  "the kind of ... that",
  "a gesture that said",
  "a look that said",
  "something like",
  "in a way that suggested",
];

export const DEFAULT_HEDGE_WORDS: readonly string[] = ["slightly", "somehow", "almost", "a little", "just", "really", "somewhat"];

export const DEFAULT_STOCK_EMOTION: readonly string[] = [
  "let out a breath",
  "breath she didn't know",
  "breath he didn't know",
  "heart hammered",
  "heart skipped",
  "something shifted",
  "a beat passed",
  "the weight of",
  "electricity",
  "butterflies",
  "warmth spread",
  "stomach dropped",
];

export const DEFAULT_SPEECH_VERBS: readonly string[] = [
  "said", "says", "asked", "asks", "replied", "answered", "added", "murmured", "whispered", "breathed",
  "hissed", "growled", "exclaimed", "snapped", "muttered", "shouted", "called", "cried", "demanded", "told",
];

export const DEFAULT_PLAIN_SPEECH_VERBS: readonly string[] = ["said", "says", "asked", "asks"];

const WHY: Record<ReviewCode, string> = {
  DUPLICATE_PARAGRAPH: "A paragraph that appears twice may be a paste or merge accident.",
  NEAR_DUPLICATE_PARAGRAPH: "Two paragraphs that share almost all their words may be an unfinished revision left in place.",
  REPEATED_GESTURE: "Readers may notice the same physical reaction recurring, and it can start to stand in for more specific behaviour.",
  REPEATED_SENTENCE_ARCHITECTURE: "Sentences built on the same frame in a row can make a passage feel mechanical, even when each sentence is fine alone.",
  REPEATED_OPENING: "Several sentences opening on the same word can flatten rhythm, unless the echo is deliberate.",
  SHORT_SENTENCE_RUN: "A run of very short sentences adds emphasis; used often, the emphasis may wear thin.",
  ONE_SENTENCE_PARAGRAPHS: "Many one-sentence paragraphs can make every beat feel equally weighted.",
  TRIPLET_CONSTRUCTION: "Frequent lists of three may begin to feel like a habit rather than a choice.",
  FIGURATIVE_DENSITY: "A high density of comparisons may compete for the reader's attention.",
  EXPLAINED_SUBTEXT: "Explaining what a gesture or look means may leave the reader less to infer.",
  HEDGE_ADVERBS: "Frequent qualifiers may soften statements that could stand on their own.",
  STOCK_EMOTION: "Familiar emotional shorthand may read as generic where a specific sensation would be stronger.",
  DIALOGUE_ATTRIBUTION_AMBIGUITY: "Several lines of dialogue with no tag or beat may leave a reader unsure who is speaking.",
  DIALOGUE_TAG_VARIETY: "Speech tags other than said and asked draw some attention to themselves; this is a count, not a judgement.",
};

const NOTE: Record<ReviewCode, string> = {
  DUPLICATE_PARAGRAPH: "A repeated paragraph may be a deliberate refrain or motif.",
  NEAR_DUPLICATE_PARAGRAPH: "Near repetition may be deliberate, for example a scene that echoes an earlier one.",
  REPEATED_GESTURE: "A recurring gesture may be a character trait or a motif.",
  REPEATED_SENTENCE_ARCHITECTURE: "Parallel structure may be a deliberate rhetorical effect.",
  REPEATED_OPENING: "Anaphora (repeating an opening word) is a legitimate rhetorical device.",
  SHORT_SENTENCE_RUN: "Short sentences may suit action, shock or a character's state of mind.",
  ONE_SENTENCE_PARAGRAPHS: "Short paragraphs may suit pace, genre or a deliberate visual rhythm.",
  TRIPLET_CONSTRUCTION: "A list of three may simply be a list of three things.",
  FIGURATIVE_DENSITY: "Some of these may be literal comparisons; the marker list is a guess.",
  EXPLAINED_SUBTEXT: "A narrator's interpretation may be part of the point of view; the pattern list is a guess.",
  HEDGE_ADVERBS: "Qualifiers may be part of a narrator's voice or deliberate precision.",
  STOCK_EMOTION: "A familiar phrase may be literal (for example real electricity) or a deliberate voice choice.",
  DIALOGUE_ATTRIBUTION_AMBIGUITY: "The speaker may be perfectly clear from context, alternation or voice.",
  DIALOGUE_TAG_VARIETY: "Varied tags may suit the voice or genre; action beats are counted alongside for comparison.",
};

const LAYER: Record<ReviewCode, ReviewLayer> = {
  DUPLICATE_PARAGRAPH: "mechanical",
  NEAR_DUPLICATE_PARAGRAPH: "structural",
  REPEATED_GESTURE: "heuristic",
  REPEATED_SENTENCE_ARCHITECTURE: "structural",
  REPEATED_OPENING: "structural",
  SHORT_SENTENCE_RUN: "structural",
  ONE_SENTENCE_PARAGRAPHS: "structural",
  TRIPLET_CONSTRUCTION: "heuristic",
  FIGURATIVE_DENSITY: "heuristic",
  EXPLAINED_SUBTEXT: "heuristic",
  HEDGE_ADVERBS: "heuristic",
  STOCK_EMOTION: "heuristic",
  DIALOGUE_ATTRIBUTION_AMBIGUITY: "structural",
  DIALOGUE_TAG_VARIETY: "structural",
};

const PRONOUNS = new Set(["i", "he", "she", "they", "we", "it", "you", "his", "her", "their", "its", "my", "our", "your", "him", "them", "me", "us"]);
const ARTICLES = new Set(["the", "a", "an", "this", "that", "these", "those"]);

interface Resolved {
  checks: Partial<Record<ReviewCode, boolean>>;
  exceptions: ReviewException[];
  includeAlternatives: boolean;
  includeDialogue: boolean;
  names: string[];
  duplicateMinWords: number;
  nearDuplicateOverlap: number;
  gestureLexicon: Record<string, readonly string[]>;
  gestureFamilyThreshold: number;
  gestureTotalPer1000: number;
  gestureTotalMinCount: number;
  clusterWindow: number;
  architectureRunLength: number;
  pairMinWords: number;
  openingParagraphThreshold: number;
  openingRunLength: number;
  shortSentenceMaxWords: number;
  shortSentenceRunLength: number;
  oneSentenceParagraphMinCount: number;
  oneSentenceParagraphRatio: number;
  oneSentenceParagraphMaxWords: number;
  tripletThreshold: number;
  figurativeMarkers: readonly string[];
  figurativePer1000: number;
  figurativeMinCount: number;
  subtextPatterns: readonly string[];
  subtextMinCount: number;
  hedgeWords: readonly string[];
  hedgePer1000: number;
  hedgeMinCount: number;
  stockEmotionPhrases: readonly string[];
  stockEmotionMinCount: number;
  unattributedRunLength: number;
  speechVerbs: readonly string[];
  plainSpeechVerbs: readonly string[];
  tagVarietyMinOther: number;
}

function resolve(o: ReviewOptions): Resolved {
  return {
    checks: o.checks ?? {},
    exceptions: o.exceptions ?? [],
    includeAlternatives: o.includeAlternatives ?? false,
    includeDialogue: o.includeDialogue ?? false,
    names: o.names ?? [],
    duplicateMinWords: o.duplicateMinWords ?? 4,
    nearDuplicateOverlap: o.nearDuplicateOverlap ?? 0.9,
    gestureLexicon: o.gestureLexicon ?? DEFAULT_GESTURE_LEXICON,
    gestureFamilyThreshold: o.gestureFamilyThreshold ?? 3,
    gestureTotalPer1000: o.gestureTotalPer1000 ?? 6,
    gestureTotalMinCount: o.gestureTotalMinCount ?? 4,
    clusterWindow: o.clusterWindow ?? 2,
    architectureRunLength: o.architectureRunLength ?? 3,
    pairMinWords: o.pairMinWords ?? 10,
    openingParagraphThreshold: o.openingParagraphThreshold ?? 3,
    openingRunLength: o.openingRunLength ?? 4,
    shortSentenceMaxWords: o.shortSentenceMaxWords ?? 4,
    shortSentenceRunLength: o.shortSentenceRunLength ?? 3,
    oneSentenceParagraphMinCount: o.oneSentenceParagraphMinCount ?? 4,
    oneSentenceParagraphRatio: o.oneSentenceParagraphRatio ?? 0.5,
    oneSentenceParagraphMaxWords: o.oneSentenceParagraphMaxWords ?? 12,
    tripletThreshold: o.tripletThreshold ?? 3,
    figurativeMarkers: o.figurativeMarkers ?? DEFAULT_FIGURATIVE_MARKERS,
    figurativePer1000: o.figurativePer1000 ?? 8,
    figurativeMinCount: o.figurativeMinCount ?? 3,
    subtextPatterns: o.subtextPatterns ?? DEFAULT_SUBTEXT_PATTERNS,
    subtextMinCount: o.subtextMinCount ?? 1,
    hedgeWords: o.hedgeWords ?? DEFAULT_HEDGE_WORDS,
    hedgePer1000: o.hedgePer1000 ?? 10,
    hedgeMinCount: o.hedgeMinCount ?? 3,
    stockEmotionPhrases: o.stockEmotionPhrases ?? DEFAULT_STOCK_EMOTION,
    stockEmotionMinCount: o.stockEmotionMinCount ?? 1,
    unattributedRunLength: o.unattributedRunLength ?? 3,
    speechVerbs: o.speechVerbs ?? DEFAULT_SPEECH_VERBS,
    plainSpeechVerbs: o.plainSpeechVerbs ?? DEFAULT_PLAIN_SPEECH_VERBS,
    tagVarietyMinOther: o.tagVarietyMinOther ?? 1,
  };
}

// ---------------------------------------------------------------------------------------------
// Text model

interface Tok { start: number; end: number; w: string }
interface Sent { para: number; start: number; end: number; text: string; words: Tok[]; dialogue: boolean }
interface Para {
  index: number;
  text: string;
  /** Same length as text, with quoted dialogue blanked to spaces. */
  mask: string;
  quoted: Array<[number, number]>;
  words: Tok[];
  sentences: Sent[];
}

const WORD_RE = /[\p{L}\p{N}]+(?:['\u2019][\p{L}]+)*/gu;

function tokens(text: string, from = 0, to = text.length): Tok[] {
  const out: Tok[] = [];
  const re = new RegExp(WORD_RE.source, "gu");
  re.lastIndex = from;
  for (let m = re.exec(text); m !== null && m.index < to; m = re.exec(text)) {
    out.push({ start: m.index, end: m.index + m[0].length, w: m[0] });
  }
  return out;
}

function quotedSpans(t: string): Array<[number, number]> {
  const spans: Array<[number, number]> = [];
  let open = -1;
  let single = false;
  for (let i = 0; i < t.length; i++) {
    const c = t[i] as string;
    if (open < 0) {
      if (c === '"' || c === "\u201C") {
        open = i;
        single = false;
      } else if (c === "\u2018") {
        open = i;
        single = true;
      }
    } else if (single) {
      if (c === "\u2019" && !/[\p{L}]/u.test(t[i + 1] ?? " ")) {
        spans.push([open, i + 1]);
        open = -1;
      }
    } else if (c === '"' || c === "\u201D") {
      spans.push([open, i + 1]);
      open = -1;
    }
  }
  if (open >= 0) spans.push([open, t.length]);
  return spans;
}

function maskSpans(t: string, spans: Array<[number, number]>): string {
  let out = "";
  let at = 0;
  for (const [s, e] of spans) {
    out += t.slice(at, s) + " ".repeat(e - s);
    at = e;
  }
  return out + t.slice(at);
}

function overlaps(spans: Array<[number, number]>, s: number, e: number): boolean {
  return spans.some(([a, b]) => a < e && s < b);
}

function splitSentences(p: Omit<Para, "sentences">): Sent[] {
  const t = p.text;
  const ends: number[] = [];
  const re = /[.!?\u2026]+["'\u201D\u2019)\]]*(?=\s|$)/gu;
  const next = /\S/gu;
  for (let m = re.exec(t); m !== null; m = re.exec(t)) {
    const end = m.index + m[0].length;
    next.lastIndex = end;
    const n = next.exec(t);
    if (n !== null && /\p{Ll}/u.test(n[0])) continue;
    ends.push(end);
  }
  if (ends[ends.length - 1] !== t.length) ends.push(t.length);
  const out: Sent[] = [];
  let from = 0;
  let w0 = 0;
  for (const end of ends) {
    let start = from;
    while (start < end && /\s/.test(t[start] as string)) start++;
    let stop = end;
    while (stop > start && /\s/.test(t[stop - 1] as string)) stop--;
    from = end;
    while (w0 < p.words.length && (p.words[w0] as Tok).start < start) w0++;
    let w1 = w0;
    while (w1 < p.words.length && (p.words[w1] as Tok).end <= stop) w1++;
    const words = p.words.slice(w0, w1);
    w0 = w1;
    if (words.length === 0) continue;
    out.push({ para: p.index, start, end: stop, text: t.slice(start, stop), words, dialogue: overlaps(p.quoted, start, stop) });
  }
  return out;
}

function buildPara(text: string, index: number): Para {
  const quoted = quotedSpans(text);
  const base = { index, text, mask: maskSpans(text, quoted), quoted, words: tokens(text) };
  return { ...base, sentences: splitSentences(base) };
}

// ---------------------------------------------------------------------------------------------
// Helpers

interface Draft {
  code: ReviewCode;
  subject: string | null;
  instances: ReviewInstance[];
  count: number;
  clusters: number[][];
  metrics: Record<string, number>;
  alternatives: string[] | null;
  /** Instances needed for the finding to stand after instance-level exceptions. */
  minCount: number;
  window: number | null;
  /** Lexicon entry per instance, used to rebuild the subject breakdown after exceptions. */
  labels: string[] | null;
}

function breakdownSubject(labels: string[]): string {
  const counts = new Map<string, number>();
  for (const l of labels) counts.set(l, (counts.get(l) ?? 0) + 1);
  return [...counts].sort((a, b) => b[1] - a[1] || cmp(a[0], b[0])).map(([k, v]) => `${k} ${v}`).join(", ");
}

/** The only way an evidence string is made: an exact slice of the paragraph. */
function inst(p: Para, s: number, e: number): ReviewInstance {
  return { paragraph: p.index, text: p.text.slice(s, e) };
}

function draft(code: ReviewCode, subject: string | null, instances: ReviewInstance[], extra: Partial<Pick<Draft, "count" | "metrics" | "alternatives" | "minCount" | "window" | "labels">> = {}): Draft {
  const window = extra.window ?? null;
  return {
    code,
    subject,
    instances,
    count: extra.count ?? instances.length,
    clusters: window === null ? [] : clustersOf(instances.map((i) => i.paragraph), window),
    metrics: extra.metrics ?? {},
    alternatives: extra.alternatives ?? null,
    minCount: extra.minCount ?? 1,
    window,
    labels: extra.labels ?? null,
  };
}

function clustersOf(paragraphs: number[], window: number): number[][] {
  const sorted = [...paragraphs].sort((a, b) => a - b);
  const groups: number[][] = [];
  let cur: number[] = [];
  let members = 0;
  let last = Number.NaN;
  for (const p of sorted) {
    if (cur.length > 0 && p - last <= window) {
      if (cur[cur.length - 1] !== p) cur.push(p);
      members++;
    } else {
      if (members >= 2) groups.push(cur);
      cur = [p];
      members = 1;
    }
    last = p;
  }
  if (members >= 2) groups.push(cur);
  return groups;
}

/** Locale-independent code-unit comparison, so ordering never depends on the machine. */
function cmp(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Builds a case-insensitive whole-word regex for a phrase; "..." is a short gap within a sentence. */
function phraseRegex(phrase: string): RegExp {
  const parts = phrase.trim().split(/\s+/).filter((x) => x.length > 0);
  const body = parts.map((x) => (x === "..." ? "[^.!?]{1,40}?" : escapeRe(x).replace(/'/g, "['\u2019]"))).join("\\s+");
  return new RegExp(`(?<![\\p{L}\\p{N}])${body}(?![\\p{L}\\p{N}])`, "giu");
}

function findAll(text: string, re: RegExp): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  const r = new RegExp(re.source, re.flags.includes("g") ? re.flags : re.flags + "g");
  for (let m = r.exec(text); m !== null; m = r.exec(text)) {
    if (m[0].length === 0) {
      r.lastIndex++;
      continue;
    }
    out.push([m.index, m.index + m[0].length]);
  }
  return out;
}

/** A leading slice of at most `max` characters, cut at a word boundary. Still an exact substring. */
function lead(p: Para, start: number, end: number, max: number): ReviewInstance {
  let s = start;
  while (s < end && /\s/.test(p.text[s] as string)) s++;
  let e = end;
  while (e > s && /\s/.test(p.text[e - 1] as string)) e--;
  if (e - s > max) {
    const cut = p.text.lastIndexOf(" ", s + max);
    e = cut > s ? cut : s + max;
    while (e > s && /[\s,;:]/.test(p.text[e - 1] as string)) e--;
  }
  return inst(p, s, e);
}

function per1000(count: number, words: number): number {
  return words === 0 ? 0 : Math.round((count * 10000) / words) / 10;
}

function lexiconScan(paras: Para[], phrases: readonly string[], o: Resolved): Array<{ phrase: string; i: ReviewInstance; at: number }> {
  const hits: Array<{ phrase: string; i: ReviewInstance; at: number }> = [];
  const res = phrases.map((ph) => ({ ph, re: phraseRegex(ph) }));
  for (const p of paras) {
    const hay = o.includeDialogue ? p.text : p.mask;
    const local: Array<{ phrase: string; i: ReviewInstance; at: number }> = [];
    for (const { ph, re } of res) for (const [s, e] of findAll(hay, re)) local.push({ phrase: ph, i: inst(p, s, e), at: s });
    local.sort((a, b) => a.at - b.at || cmp(a.phrase, b.phrase));
    hits.push(...local);
  }
  return hits;
}

// ---------------------------------------------------------------------------------------------
// Checks

function checkDuplicates(paras: Para[], o: Resolved, dupCopies: Map<number, number>): Draft[] {
  const out: Draft[] = [];
  const eligible = paras.filter((p) => p.words.length >= o.duplicateMinWords);
  const norm = (t: string): string => t.replace(/\s+/g, " ").trim().toLowerCase();
  const groups = new Map<string, Para[]>();
  for (const p of eligible) {
    const k = norm(p.text);
    const g = groups.get(k);
    if (g) g.push(p);
    else groups.set(k, [p]);
  }
  const exactGroupOf = new Map<number, string>();
  if (o.checks.DUPLICATE_PARAGRAPH !== false) {
    for (const [k, group] of groups) {
      if (group.length > 1) {
        const first = group[0] as Para;
        for (const p of group) exactGroupOf.set(p.index, k);
        for (const p of group.slice(1)) dupCopies.set(p.index, first.index);
        const alternatives = o.includeAlternatives ? group.slice(1).map((p) => `Delete paragraph ${p.index} if the repetition is not intended.`) : null;
        out.push(draft("DUPLICATE_PARAGRAPH", null, group.map((p) => lead(p, 0, p.text.length, 160)), { alternatives, metrics: { copies: group.length } }));
      }
    }
  }
  if (o.checks.NEAR_DUPLICATE_PARAGRAPH !== false) {
    const bags = eligible.map((p) => {
      const m = new Map<string, number>();
      for (const w of p.words) m.set(w.w.toLowerCase(), (m.get(w.w.toLowerCase()) ?? 0) + 1);
      return { p, m, n: p.words.length };
    });
    for (let i = 0; i < bags.length; i++) {
      for (let j = i + 1; j < bags.length; j++) {
        const a = bags[i]!;
        const b = bags[j]!;
        const ga = exactGroupOf.get(a.p.index);
        if (ga !== undefined && ga === exactGroupOf.get(b.p.index)) continue;
        if (norm(a.p.text) === norm(b.p.text)) continue;
        let shared = 0;
        for (const [w, c] of a.m) shared += Math.min(c, b.m.get(w) ?? 0);
        const overlap = shared / Math.max(a.n, b.n);
        if (overlap >= o.nearDuplicateOverlap) {
          if (!dupCopies.has(b.p.index)) dupCopies.set(b.p.index, a.p.index);
          out.push(draft("NEAR_DUPLICATE_PARAGRAPH", null, [lead(a.p, 0, a.p.text.length, 160), lead(b.p, 0, b.p.text.length, 160)], {
            metrics: { overlapPercent: Math.floor(overlap * 100) },
          }));
        }
      }
    }
  }
  return out;
}

function checkGestures(paras: Para[], words: number, o: Resolved): Draft[] {
  const out: Draft[] = [];
  const all: ReviewInstance[] = [];
  const families = Object.keys(o.gestureLexicon).sort();
  for (const fam of families) {
    const hits = lexiconScan(paras, o.gestureLexicon[fam] ?? [], { ...o, includeDialogue: true }).map((h) => h.i);
    all.push(...hits);
    if (hits.length >= o.gestureFamilyThreshold) {
      out.push(draft("REPEATED_GESTURE", fam, hits, { window: o.clusterWindow, minCount: o.gestureFamilyThreshold, metrics: { per1000: per1000(hits.length, words) } }));
    }
  }
  const density = per1000(all.length, words);
  if (all.length >= o.gestureTotalMinCount && density >= o.gestureTotalPer1000) {
    const ordered = [...all].sort((a, b) => a.paragraph - b.paragraph);
    out.push(draft("REPEATED_GESTURE", "all gestures", ordered, { window: o.clusterWindow, minCount: o.gestureTotalMinCount, metrics: { per1000: density } }));
  }
  return out;
}

/** Narrative sentences in document order; null marks a break (a dialogue sentence). */
function narrativeSequence(paras: Para[]): Array<Sent | null> {
  const seq: Array<Sent | null> = [];
  for (const p of paras) for (const s of p.sentences) seq.push(s.dialogue ? null : s);
  return seq;
}

function runsOf<T>(seq: Array<Sent | null>, key: (s: Sent) => T | null): Array<{ key: T; items: Sent[] }> {
  const runs: Array<{ key: T; items: Sent[] }> = [];
  let cur: { key: T; items: Sent[] } | null = null;
  for (const s of seq) {
    const k = s === null ? null : key(s);
    if (s === null || k === null) {
      if (cur) runs.push(cur);
      cur = null;
      continue;
    }
    if (cur && cur.key === k) cur.items.push(s);
    else {
      if (cur) runs.push(cur);
      cur = { key: k, items: [s] };
    }
  }
  if (cur) runs.push(cur);
  return runs;
}

function sentInst(paras: Map<number, Para>, s: Sent): ReviewInstance {
  return inst(paras.get(s.para) as Para, s.start, s.end);
}

interface Shape { cls: string; bucket: string; skel: string; sig: string; n: number }

function shapeOf(s: Sent, names: Set<string>): Shape {
  const first = (s.words[0] as Tok).w;
  const lc = first.toLowerCase();
  const cls = PRONOUNS.has(lc) ? "pronoun" : ARTICLES.has(lc) ? "article" : names.has(first) ? "name" : "other";
  const n = s.words.length;
  const bucket = n <= 4 ? "xs" : n <= 9 ? "s" : n <= 17 ? "m" : n <= 29 ? "l" : "xl";
  const commas = Math.min(3, (s.text.match(/,/g) ?? []).length);
  const dash = /\u2014|\u2013|--| - /.test(s.text);
  const colon = /[:;]/.test(s.text);
  const ing = /,\s*\p{L}+ing\b[^,]*$/u.test(s.text);
  const term = (s.text.match(/[.!?\u2026](?=[^.!?\u2026]*$)/u) ?? ["none"])[0];
  const skel = `c${commas}${dash ? "d" : ""}${colon ? "k" : ""}${ing ? "g" : ""}${term}`;
  return { cls, bucket, skel, sig: `${cls}/${bucket}/${skel}`, n };
}

const BUCKET_TEXT: Record<string, string> = { xs: "up to 4 words", s: "5 to 9 words", m: "10 to 17 words", l: "18 to 29 words", xl: "30 or more words" };

function describeShape(sh: Shape): string {
  const commas = sh.skel.match(/^c(\d)/)?.[1] ?? "0";
  const parts = [`${sh.cls} opening`, BUCKET_TEXT[sh.bucket] ?? sh.bucket, `${commas === "3" ? "3 or more" : commas} comma${commas === "1" ? "" : "s"}`];
  if (sh.skel.includes("d")) parts.push("a dash");
  if (sh.skel.includes("k")) parts.push("a colon or semicolon");
  if (sh.skel.includes("g")) parts.push("ends with an -ing clause");
  return parts.join(", ");
}

function checkArchitecture(paras: Para[], byIndex: Map<number, Para>, names: Set<string>, o: Resolved): Draft[] {
  const out: Draft[] = [];
  const seq = narrativeSequence(paras);
  const shapes = new Map<Sent, Shape>();
  for (const s of seq) if (s) shapes.set(s, shapeOf(s, names));
  const inRun = new Set<Sent>();
  for (const run of runsOf(seq, (s) => shapes.get(s)!.sig)) {
    const sh = shapes.get(run.items[0] as Sent) as Shape;
    if (sh.bucket === "xs" || run.items.length < o.architectureRunLength) continue;
    for (const s of run.items) inRun.add(s);
    out.push(draft("REPEATED_SENTENCE_ARCHITECTURE", describeShape(sh), run.items.map((s) => sentInst(byIndex, s)), { minCount: o.architectureRunLength }));
  }
  const pairs: ReviewInstance[] = [];
  let pairCount = 0;
  for (let i = 0; i + 1 < seq.length; i++) {
    const a = seq[i];
    const b = seq[i + 1];
    if (!a || !b || (inRun.has(a) && inRun.has(b))) continue;
    const sa = shapes.get(a) as Shape;
    const sb = shapes.get(b) as Shape;
    if (sa.cls === sb.cls && sa.skel === sb.skel && sa.n >= o.pairMinWords && sb.n >= o.pairMinWords && Math.abs(sa.n - sb.n) <= 1) {
      pairs.push(sentInst(byIndex, a), sentInst(byIndex, b));
      pairCount++;
    }
  }
  if (pairCount > 0) out.push(draft("REPEATED_SENTENCE_ARCHITECTURE", "back-to-back sentences of matching length and shape", pairs, { count: pairCount, metrics: { pairs: pairCount } }));
  return out;
}

function openingInst(byIndex: Map<number, Para>, s: Sent): ReviewInstance {
  const last = s.words[Math.min(2, s.words.length - 1)] as Tok;
  return inst(byIndex.get(s.para) as Para, s.start, last.end);
}

function checkOpenings(paras: Para[], byIndex: Map<number, Para>, o: Resolved): Draft[] {
  const out: Draft[] = [];
  const flagged = new Set<string>();
  for (const p of paras) {
    const groups = new Map<string, Sent[]>();
    for (const s of p.sentences) {
      if (s.dialogue) continue;
      const k = (s.words[0] as Tok).w.toLowerCase();
      const g = groups.get(k);
      if (g) g.push(s);
      else groups.set(k, [s]);
    }
    for (const [k, g] of groups) {
      if (g.length >= o.openingParagraphThreshold) {
        flagged.add(`${p.index}/${k}`);
        out.push(draft("REPEATED_OPENING", k, g.map((s) => openingInst(byIndex, s)), { minCount: o.openingParagraphThreshold }));
      }
    }
  }
  for (const run of runsOf(narrativeSequence(paras), (s) => (s.words[0] as Tok).w.toLowerCase())) {
    if (run.items.length < o.openingRunLength) continue;
    const paraSet = new Set(run.items.map((s) => s.para));
    if (paraSet.size === 1 && flagged.has(`${run.items[0]!.para}/${run.key}`)) continue;
    out.push(draft("REPEATED_OPENING", run.key, run.items.map((s) => openingInst(byIndex, s)), { minCount: o.openingRunLength }));
  }
  return out;
}

function checkShort(paras: Para[], byIndex: Map<number, Para>, o: Resolved): Draft[] {
  const out: Draft[] = [];
  if (o.checks.SHORT_SENTENCE_RUN !== false) {
    for (const run of runsOf(narrativeSequence(paras), (s) => (s.words.length <= o.shortSentenceMaxWords ? "short" : null))) {
      if (run.items.length >= o.shortSentenceRunLength) {
        out.push(draft("SHORT_SENTENCE_RUN", null, run.items.map((s) => sentInst(byIndex, s)), { minCount: o.shortSentenceRunLength }));
      }
    }
  }
  if (o.checks.ONE_SENTENCE_PARAGRAPHS !== false) {
    const narrative = paras.filter((p) => p.quoted.length === 0 && p.sentences.length > 0);
    const single = narrative.filter((p) => p.sentences.length === 1 && p.words.length <= o.oneSentenceParagraphMaxWords);
    const ratio = narrative.length === 0 ? 0 : single.length / narrative.length;
    if (single.length >= o.oneSentenceParagraphMinCount && ratio >= o.oneSentenceParagraphRatio) {
      out.push(draft("ONE_SENTENCE_PARAGRAPHS", null, single.map((p) => sentInst(byIndex, p.sentences[0] as Sent)), {
        minCount: o.oneSentenceParagraphMinCount,
        metrics: { oneSentenceParagraphs: single.length, narrativeParagraphs: narrative.length, percent: Math.round(ratio * 100) },
      }));
    }
  }
  return out;
}

const ITEM = "[\\p{L}'\\u2019-]+(?:[ ][\\p{L}'\\u2019-]+){0,2}";
const TRIPLET_SYNDETIC = new RegExp(`(?<![\\p{L}'\\u2019-])${ITEM},[ ]${ITEM},?[ ](?:and|or)[ ]${ITEM}(?![\\p{L}])`, "gu");
const TRIPLET_ASYNDETIC = new RegExp(`(?<![\\p{L}'\\u2019-])${ITEM},[ ]${ITEM},[ ](?!(?:and|or)[ ])${ITEM}(?=[.!?])`, "gu");

/** The first list item may have swallowed words before the list; keep as many words as the second item has. */
function trimFirstItem(t: string, s: number, e: number): number {
  const m = t.slice(s, e);
  const c1 = m.indexOf(", ");
  const c2 = m.indexOf(",", c1 + 2);
  if (c1 < 0 || c2 < 0) return s;
  const second = m.slice(c1 + 2, c2).split(" ").length;
  const first = m.slice(0, c1).split(" ");
  if (first.length <= second) return s;
  return s + first.slice(0, first.length - second).join(" ").length + 1;
}

function checkTriplets(paras: Para[], o: Resolved): Draft[] {
  const hits: ReviewInstance[] = [];
  for (const p of paras) {
    const hay = o.includeDialogue ? p.text : p.mask;
    const syn = findAll(hay, TRIPLET_SYNDETIC);
    const asyn = findAll(hay, TRIPLET_ASYNDETIC).filter(([s, e]) => !syn.some(([a, b]) => a < e && s < b));
    for (const [s, e] of [...syn, ...asyn].sort((x, y) => x[0] - y[0])) hits.push(inst(p, trimFirstItem(p.text, s, e), e));
  }
  if (hits.length < o.tripletThreshold) return [];
  return [draft("TRIPLET_CONSTRUCTION", null, hits, { window: o.clusterWindow, minCount: o.tripletThreshold })];
}

function checkDensityLexicon(code: ReviewCode, paras: Para[], words: number, phrases: readonly string[], minCount: number, minPer1000: number, o: Resolved): Draft[] {
  const hits = lexiconScan(paras, phrases, o);
  const density = per1000(hits.length, words);
  if (hits.length < minCount || density < minPer1000) return [];
  const labels = hits.map((h) => h.phrase);
  return [draft(code, breakdownSubject(labels), hits.map((h) => h.i), { window: o.clusterWindow, minCount, metrics: { per1000: density }, labels })];
}

function checkDialogue(paras: Para[], o: Resolved): Draft[] {
  const out: Draft[] = [];
  const verbs = new Set(o.speechVerbs.map((v) => v.toLowerCase()));
  const plain = new Set(o.plainSpeechVerbs.map((v) => v.toLowerCase()));
  if (o.checks.DIALOGUE_ATTRIBUTION_AMBIGUITY !== false) {
    let run: Para[] = [];
    const flush = (): void => {
      if (run.length >= o.unattributedRunLength) {
        out.push(draft("DIALOGUE_ATTRIBUTION_AMBIGUITY", null, run.map((p) => lead(p, 0, p.text.length, 60)), { minCount: o.unattributedRunLength }));
      }
      run = [];
    };
    for (const p of paras) {
      if (p.quoted.length > 0 && !/[\p{L}\p{N}]/u.test(p.mask)) run.push(p);
      else flush();
    }
    flush();
  }
  if (o.checks.DIALOGUE_TAG_VARIETY !== false) {
    let tags = 0;
    let plainTags = 0;
    let beats = 0;
    const other: ReviewInstance[] = [];
    const otherVerbs = new Map<string, number>();
    for (const p of paras) {
      if (p.quoted.length === 0) continue;
      const bounds: Array<[number, number]> = [];
      let at = 0;
      for (const [s, e] of p.quoted) {
        bounds.push([at, s]);
        at = e;
      }
      bounds.push([at, p.text.length]);
      for (const [segS, segE] of bounds) {
        const afterQuote = p.quoted.some(([, e]) => e === segS);
        const beforeQuote = p.quoted.some(([s]) => s === segE);
        const pieces = findAll(p.text.slice(segS, segE), /[^.!?\u2026]+[.!?\u2026]*/gu).map(([s, e]): [number, number] => [s + segS, e + segS]);
        pieces.forEach(([s, e], k) => {
          const ws = tokens(p.text, s, e).filter((w) => w.end <= e);
          if (ws.length === 0) return;
          const adjacent = (k === 0 && afterQuote) || (k === pieces.length - 1 && beforeQuote);
          const verb = ws.find((w) => verbs.has(w.w.toLowerCase()));
          if (adjacent && verb) {
            tags++;
            const v = verb.w.toLowerCase();
            if (plain.has(v)) plainTags++;
            else {
              otherVerbs.set(v, (otherVerbs.get(v) ?? 0) + 1);
              other.push(inst(p, (ws[0] as Tok).start, (ws[ws.length - 1] as Tok).end));
            }
          } else beats++;
        });
      }
    }
    if (other.length >= o.tagVarietyMinOther && other.length > 0) {
      const subject = [...otherVerbs].sort((a, b) => b[1] - a[1] || cmp(a[0], b[0])).map(([k, v]) => `${k} ${v}`).join(", ");
      out.push(draft("DIALOGUE_TAG_VARIETY", subject, other, { minCount: o.tagVarietyMinOther, metrics: { tags, plainTags, otherTags: other.length, actionBeats: beats } }));
    }
  }
  return out;
}

function runChecks(paras: Para[], o: Resolved): Draft[] {
  const on = (c: ReviewCode): boolean => o.checks[c] !== false;
  const byIndex = new Map(paras.map((p) => [p.index, p] as const));
  const words = paras.reduce((n, p) => n + p.words.length, 0);
  const names = new Set(o.names);
  for (const p of paras) {
    for (const s of p.sentences) {
      for (const w of s.words.slice(1)) if (/^\p{Lu}/u.test(w.w) && w.w !== "I" && !PRONOUNS.has(w.w.toLowerCase())) names.add(w.w);
    }
  }
  const out: Draft[] = [];
  if (on("REPEATED_GESTURE")) out.push(...checkGestures(paras, words, o));
  if (on("REPEATED_SENTENCE_ARCHITECTURE")) out.push(...checkArchitecture(paras, byIndex, names, o));
  if (on("REPEATED_OPENING")) out.push(...checkOpenings(paras, byIndex, o));
  out.push(...checkShort(paras, byIndex, o));
  if (on("TRIPLET_CONSTRUCTION")) out.push(...checkTriplets(paras, o));
  if (on("FIGURATIVE_DENSITY")) out.push(...checkDensityLexicon("FIGURATIVE_DENSITY", paras, words, o.figurativeMarkers, o.figurativeMinCount, o.figurativePer1000, o));
  if (on("EXPLAINED_SUBTEXT")) out.push(...checkDensityLexicon("EXPLAINED_SUBTEXT", paras, words, o.subtextPatterns, o.subtextMinCount, 0, o));
  if (on("HEDGE_ADVERBS")) out.push(...checkDensityLexicon("HEDGE_ADVERBS", paras, words, o.hedgeWords, o.hedgeMinCount, o.hedgePer1000, o));
  if (on("STOCK_EMOTION")) out.push(...checkDensityLexicon("STOCK_EMOTION", paras, words, o.stockEmotionPhrases, o.stockEmotionMinCount, 0, o));
  out.push(...checkDialogue(paras, o));
  return out;
}

// ---------------------------------------------------------------------------------------------
// Assembly

function validate(input: unknown): { paragraphs: string[]; sceneId: string | null; options: ReviewOptions } {
  if (typeof input !== "object" || input === null) throw new TypeError("reviewProse: input must be an object");
  const rec = input as { paragraphs?: unknown; sceneId?: unknown; options?: unknown };
  if (!Array.isArray(rec.paragraphs)) throw new TypeError("reviewProse: paragraphs must be an array of strings");
  rec.paragraphs.forEach((p, i) => {
    if (typeof p !== "string") throw new TypeError(`reviewProse: paragraph ${i + 1} is not a string`);
  });
  if (rec.sceneId !== undefined && typeof rec.sceneId !== "string") throw new TypeError("reviewProse: sceneId must be a string");
  if (rec.options !== undefined && (typeof rec.options !== "object" || rec.options === null)) throw new TypeError("reviewProse: options must be an object");
  const options = (rec.options ?? {}) as ReviewOptions;
  for (const [i, ex] of (options.exceptions ?? []).entries()) {
    if (typeof ex !== "object" || ex === null || typeof ex.code !== "string" || ex.code.length === 0) throw new TypeError(`reviewProse: exception ${i + 1} needs a code`);
    if (typeof ex.reason !== "string" || ex.reason.trim().length === 0) throw new TypeError(`reviewProse: exception ${i + 1} needs a reason; suppression is never silent`);
    if (ex.match !== undefined && (typeof ex.match !== "string" || ex.match.length === 0)) throw new TypeError(`reviewProse: exception ${i + 1} match must be non-empty text`);
    if (ex.scope !== undefined && ex.scope !== "scene" && ex.scope !== "book") throw new TypeError(`reviewProse: exception ${i + 1} scope must be scene or book`);
  }
  return { paragraphs: rec.paragraphs as string[], sceneId: (rec.sceneId as string | undefined) ?? null, options };
}

function finalise(d: Draft): ReviewFinding {
  const paragraphs = [...new Set(d.instances.map((i) => i.paragraph))].sort((a, b) => a - b);
  const evidence: string[] = [];
  for (const i of d.instances) if (!evidence.includes(i.text)) evidence.push(i.text);
  const f: ReviewFinding = {
    code: d.code,
    layer: LAYER[d.code],
    subject: d.subject,
    paragraphs,
    evidence,
    instances: d.instances,
    count: d.count,
    clusters: d.clusters,
    metrics: d.metrics,
    why: WHY[d.code],
    note: NOTE[d.code],
  };
  if (d.alternatives) f.alternatives = d.alternatives;
  return f;
}

function applyExceptions(drafts: Draft[], exceptions: ReviewException[]): { kept: Draft[]; reports: ExceptionReport[] } {
  const reports: ExceptionReport[] = exceptions.map((ex) => ({
    code: ex.code,
    match: ex.match ?? null,
    scope: ex.scope ?? "scene",
    reason: ex.reason,
    suppressedFindings: 0,
    suppressedInstances: 0,
    paragraphs: [],
  }));
  const kept: Draft[] = [];
  for (const d0 of drafts) {
    let d: Draft | null = d0;
    exceptions.forEach((ex, k) => {
      if (d === null || ex.code !== d.code) return;
      const rep = reports[k] as ExceptionReport;
      const needle = ex.match?.toLowerCase();
      const removed = needle === undefined ? d.instances : d.instances.filter((i) => i.text.toLowerCase().includes(needle));
      if (removed.length === 0) return;
      for (const i of removed) if (!rep.paragraphs.includes(i.paragraph)) rep.paragraphs.push(i.paragraph);
      rep.paragraphs.sort((a, b) => a - b);
      rep.suppressedInstances += removed.length;
      const remaining = d.instances.filter((i) => !removed.includes(i));
      if (remaining.length === 0 || remaining.length < d.minCount) {
        rep.suppressedFindings += 1;
        d = null;
        return;
      }
      const ratio = d.count === d.instances.length ? 1 : d.count / d.instances.length;
      const labels = d.labels === null ? null : d.labels.filter((_, n) => !removed.includes((d as Draft).instances[n] as ReviewInstance));
      d = {
        ...d,
        subject: labels === null ? d.subject : breakdownSubject(labels),
        labels,
        instances: remaining,
        count: ratio === 1 ? remaining.length : Math.max(1, Math.round(remaining.length * ratio)),
        clusters: d.window === null ? [] : clustersOf(remaining.map((i) => i.paragraph), d.window),
        metrics: { ...d.metrics, exceptedInstances: (d.metrics["exceptedInstances"] ?? 0) + removed.length },
      };
    });
    if (d !== null) kept.push(d);
  }
  return { kept, reports };
}

function sortDrafts(ds: Draft[]): Draft[] {
  const key = (d: Draft): number => d.instances.reduce((m, i) => Math.min(m, i.paragraph), Number.MAX_SAFE_INTEGER);
  return [...ds].sort(
    (a, b) =>
      key(a) - key(b) ||
      REVIEW_CODES.indexOf(a.code) - REVIEW_CODES.indexOf(b.code) ||
      cmp(a.subject ?? "", b.subject ?? "") ||
      cmp(a.instances.map((i) => i.text).join("\n"), b.instances.map((i) => i.text).join("\n")),
  );
}

export function reviewProse(input: { paragraphs: string[]; sceneId?: string; options?: ReviewOptions }): ReviewResult {
  const { paragraphs, sceneId, options } = validate(input);
  const o = resolve(options);
  const paras = paragraphs.map((t, i) => ({ t, i })).filter(({ t }) => t.trim().length > 0).map(({ t, i }) => buildPara(t, i + 1));

  const dupCopies = new Map<number, number>();
  const dupDrafts = checkDuplicates(paras, o, dupCopies);
  const active = paras.filter((p) => !dupCopies.has(p.index));
  const drafts = [...dupDrafts, ...runChecks(active, o)];

  const suppressed: OverlapSuppression[] = [];
  if (dupCopies.size > 0) {
    const seen = new Set<string>();
    for (const d of runChecks(paras, o)) {
      for (const i of d.instances) {
        const of = dupCopies.get(i.paragraph);
        const k = `${d.code}/${i.paragraph}`;
        if (of === undefined || seen.has(k)) continue;
        seen.add(k);
        suppressed.push({
          code: d.code,
          paragraph: i.paragraph,
          duplicateOf: of,
          reason: `Paragraph ${i.paragraph} repeats paragraph ${of}; its ${d.code} evidence is not reported twice.`,
        });
      }
    }
    suppressed.sort((a, b) => a.paragraph - b.paragraph || REVIEW_CODES.indexOf(a.code) - REVIEW_CODES.indexOf(b.code));
  }

  const { kept, reports } = applyExceptions(sortDrafts(drafts), o.exceptions);
  return {
    format: PROSE_REVIEW_FORMAT,
    sceneId,
    notice: REVIEW_NOTICE,
    stats: {
      paragraphs: paragraphs.length,
      nonEmptyParagraphs: paras.length,
      words: paras.reduce((n, p) => n + p.words.length, 0),
      sentences: paras.reduce((n, p) => n + p.sentences.length, 0),
    },
    findings: kept.map(finalise),
    exceptions: reports,
    suppressed,
  };
}

// ---------------------------------------------------------------------------------------------
// Rendering

const LABEL: Record<ReviewCode, string> = {
  DUPLICATE_PARAGRAPH: "Duplicate paragraph",
  NEAR_DUPLICATE_PARAGRAPH: "Near-duplicate paragraphs",
  REPEATED_GESTURE: "Repeated gesture",
  REPEATED_SENTENCE_ARCHITECTURE: "Repeated sentence shape",
  REPEATED_OPENING: "Repeated sentence opening",
  SHORT_SENTENCE_RUN: "Run of very short sentences",
  ONE_SENTENCE_PARAGRAPHS: "Many one-sentence paragraphs",
  TRIPLET_CONSTRUCTION: "Lists of three",
  FIGURATIVE_DENSITY: "Density of comparisons",
  EXPLAINED_SUBTEXT: "Explained subtext",
  HEDGE_ADVERBS: "Qualifying words",
  STOCK_EMOTION: "Familiar emotional shorthand",
  DIALOGUE_ATTRIBUTION_AMBIGUITY: "Dialogue without a named speaker",
  DIALOGUE_TAG_VARIETY: "Speech tags other than said or asked",
};

const LAYER_TEXT: Record<ReviewLayer, string> = {
  mechanical: "exact check",
  structural: "counted pattern",
  heuristic: "word-list guess, may be wrong",
};

function plural(n: number, one: string, many: string): string {
  return `${n} ${n === 1 ? one : many}`;
}

function listParas(ps: number[]): string {
  return ps.length === 1 ? `paragraph ${ps[0]}` : `paragraphs ${ps.join(", ")}`;
}

export function renderReview(result: ReviewResult, opts: { maxEvidence?: number; maxEvidenceLength?: number } = {}): string {
  const maxEvidence = opts.maxEvidence ?? 5;
  const maxLen = opts.maxEvidenceLength ?? 100;
  const lines: string[] = [];
  lines.push(result.sceneId === null ? "Prose review" : `Prose review: scene ${result.sceneId}`);
  lines.push(result.notice);
  lines.push(`Read ${plural(result.stats.nonEmptyParagraphs, "paragraph", "paragraphs")}, ${plural(result.stats.words, "word", "words")}, ${plural(result.stats.sentences, "sentence", "sentences")}.`);
  lines.push("");
  if (result.findings.length === 0) lines.push("No patterns reached their thresholds.");
  else lines.push(`${plural(result.findings.length, "pattern", "patterns")} to consider:`);
  result.findings.forEach((f, n) => {
    lines.push("");
    const subject = f.subject === null ? "" : ` (${f.subject})`;
    lines.push(`${n + 1}. ${LABEL[f.code]}${subject}: ${plural(f.count, "time", "times")} in ${listParas(f.paragraphs)}. [${LAYER_TEXT[f.layer]}; ${f.code}]`);
    const metrics = Object.entries(f.metrics).map(([k, v]) => `${k} ${v}`);
    if (metrics.length > 0) lines.push(`   Measures: ${metrics.join(", ")}.`);
    if (f.clusters.length > 0) lines.push(`   Close together in: ${f.clusters.map((c) => c.join("+")).join("; ")}.`);
    lines.push(`   Why it may matter: ${f.why}`);
    lines.push(`   It may be fine: ${f.note}`);
    lines.push("   Evidence:");
    for (const i of f.instances.slice(0, maxEvidence)) {
      const t = i.text.length > maxLen ? `${i.text.slice(0, maxLen)}...` : i.text;
      lines.push(`   - paragraph ${i.paragraph}: "${t}"`);
    }
    if (f.instances.length > maxEvidence) lines.push(`   - and ${f.instances.length - maxEvidence} more.`);
    if (f.alternatives) for (const a of f.alternatives) lines.push(`   Option: ${a}`);
  });
  const used = result.exceptions;
  if (used.length > 0) {
    lines.push("");
    lines.push("Exceptions you set:");
    for (const e of used) {
      const what = e.match === null ? e.code : `${e.code} matching "${e.match}"`;
      lines.push(`- ${what} (${e.scope}): suppressed ${plural(e.suppressedFindings, "finding", "findings")} and ${plural(e.suppressedInstances, "instance", "instances")}. Reason: ${e.reason}`);
    }
  }
  if (result.suppressed.length > 0) {
    lines.push("");
    lines.push("Not reported twice because the paragraph is a duplicate:");
    for (const s of result.suppressed) lines.push(`- paragraph ${s.paragraph} (copy of paragraph ${s.duplicateOf}): ${LABEL[s.code]}`);
  }
  return lines.join("\n") + "\n";
}
