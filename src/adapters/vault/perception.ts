/**
 * Perception and presence layer for character table reads.
 * Format fw-perception-1. Deterministic; no model; no semantic understanding is claimed.
 *
 * Problem: a scene is narrated through one point of view. Its narration mixes what anyone in
 * the room could see or hear with the POV character's private thoughts, memories and
 * intentions, and with the narrator's own explanation. A participant other than the POV
 * character must not receive the private material just because they are in the scene.
 *
 * Deterministic segmentation of each paragraph:
 *   spoken        text inside double quotes (straight or curly): audible to those present;
 *   private-comm  blockquote lines (text messages, letters): only the sender, or characters an
 *                 accepted record names;
 *   thought       emphasised (*...* or _..._) text outside quotes: by convention direct thought;
 *   narration     everything else outside quotes: NOT classifiable deterministically. It can be
 *                 action, expression, thought, memory, intention or narrator explanation;
 *   divider       a scene break line.
 * Delivery to a non-POV participant, for each paragraph they are present in:
 *   - spoken segments (with the speaker when attributed, otherwise "unattributed");
 *   - private-comm only if they sent it or an accepted record lists them;
 *   - narration and thought ONLY where an accepted perception record marks an exact span as
 *     observable (action, expression, audible) and perceivable by them;
 *   - everything else is WITHHELD, and counted in a restricted-coverage diagnostic.
 * The POV character receives the paragraph as written (it is their own perception), except
 * spans an accepted record marks narrator-only.
 *
 * Presence: a name does not prove presence and a pronoun does not prove absence.
 *   Per paragraph a character is classed as speaker (attributed dialogue), named in narration
 *   (candidate), mentioned (named only inside someone's dialogue or emphasis) or remembered
 *   (named next to a memory cue). Derived presence runs from the first to the last paragraph
 *   with speaker or candidate evidence; paragraphs inside that span with no evidence are
 *   "assumed (ambiguous)". Derived presence is always labelled unconfirmed. Accepted records
 *   (role present or absent over a paragraph range) override derivation for that range.
 *
 * Accepted records live in canon/perception.yaml, an author register. The assistant can only
 * propose them (proposal kind "perception"); a record whose sceneHash no longer matches the
 * scene's prose is stale and ignored (with a diagnostic), never applied to a different text.
 * Proposed records are never applied: they could only ever widen what a character receives.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { derive, namedIn, type VBook, type VScene } from "./load.js";
import { decodeStrict, paragraphs, sha256 } from "./text.js";
import { parseYaml, toPlain, type Plain } from "./yaml.js";

export const PERCEPTION_FORMAT = "fw-perception-1";

export type SegmentKind = "spoken" | "narration" | "thought" | "private-comm" | "divider";

export interface Segment {
  readonly kind: SegmentKind;
  readonly text: string;
  /** Character ID for attributed speech or the sender of a private message; null when unknown. */
  readonly speaker: string | null;
}

export type ObservableKind = "action" | "expression" | "audible" | "private-comm" | "narrator-only";
export type PresenceRole = "present" | "absent";

export interface PerceptionRecord {
  readonly id: string;
  readonly scene: string;
  readonly sceneHash: string;
  readonly kind: "presence" | "observable" | "speaker";
  readonly character: string | null;
  readonly paragraphs: readonly [number, number] | null;
  readonly role: PresenceRole | null;
  readonly paragraphHash: string | null;
  readonly text: string | null;
  readonly observable: ObservableKind | null;
  readonly perceivedBy: readonly string[];
}

export const paraHash = (t: string): string => `p:${sha256(t).slice(0, 16)}`;

const SPEECH_VERBS = "said|says|asked|asks|replied|answered|called|shouted|whispered|murmured|added|muttered|told|began|went on|snapped|admitted|offered";
const MEMORY_CUE = /\b(remember(?:ed|s)?|recall(?:ed|s)?|thought of|memory of|used to|would have|had once|letter from|in (?:her|his|their) (?:head|mind))\b/i;
/** A beat like this usually shows someone receiving a line, not saying it, so it never attributes one. */
const RECEIVING = "heard|overheard|listened|flinched|froze|stiffened|winced|blinked|waited|ignored|said nothing|made no reply|did not answer|didn['\u2019]t answer|did not reply|didn['\u2019]t reply|stayed silent|kept quiet|remembered|recalled|wondered|knew|realised|realized|thought|read";
/** Narration that introduces written words ("The note on the door read") rather than speech. */
const WRITTEN = /\b(?:letter|note|sign|message|text|email|card|label|screen|page|poster|notice|list|inscription)\b[^.!?]*(?:\b(?:read|reads|said|says|ran|began)\b[^.!?]*|:\s*)$/i;
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

function namesOf(book: VBook): { id: string; names: string[] }[] {
  return book.characters.map((c) => ({ id: c.id, names: [...new Set([c.name, c.name.split(/\s+/)[0]!, ...c.aliases].filter((n) => n.length >= 2))] }));
}

/** Splits one paragraph into segments. Exact text is kept; concatenation of segment texts equals the paragraph except quote marks are kept inside spoken segments. */
/**
 * `cast` (optional): the scene's cast. When given, a pronoun tag ("she said") is attributed only if exactly
 * one cast member's bible `pronouns` begins with that pronoun. Without cast, behaviour is unchanged.
 */
export function segmentParagraph(book: VBook, para: string, cast?: readonly string[]): Segment[] {
  const lines = para.split("\n");
  if (lines.every((l) => /^\s*(\*\s*\*\s*\*|\*\*\*|~~~|\u2014\s*\u2014\s*\u2014|-\s*-\s*-)\s*$/.test(l))) return [{ kind: "divider", text: para, speaker: null }];
  if (lines.every((l) => /^\s*>/.test(l))) {
    const m = /^\s*>\s*\*{0,2}([^:*]{2,40}?)\*{0,2}\s*:/.exec(lines[0]!);
    const sender = m ? namesOf(book).find((c) => c.names.some((n) => n.toLowerCase() === m[1]!.trim().toLowerCase()))?.id ?? null : null;
    return [{ kind: "private-comm", text: para, speaker: sender }];
  }
  const raw: { kind: SegmentKind; text: string }[] = [];
  const re = /"[^"]*"|“[^”]*”/g;
  let last = 0;
  for (let m = re.exec(para); m; m = re.exec(para)) {
    if (m.index > last) raw.push({ kind: "narration", text: para.slice(last, m.index) });
    raw.push({ kind: "spoken", text: m[0] });
    last = m.index + m[0].length;
  }
  if (last < para.length) raw.push({ kind: "narration", text: para.slice(last) });
  // Split emphasis out of narration as thought.
  const segs: { kind: SegmentKind; text: string }[] = [];
  for (const r of raw) {
    if (r.kind !== "narration") { segs.push(r); continue; }
    const em = /(?<![*\w])\*(?!\s)[^*\n]+?\*(?![*\w])|(?<![_\w])_(?!\s)[^_\n]+?_(?![_\w])/g;
    let at = 0;
    for (let m = em.exec(r.text); m; m = em.exec(r.text)) {
      if (m.index > at) segs.push({ kind: "narration", text: r.text.slice(at, m.index) });
      segs.push({ kind: "thought", text: m[0] });
      at = m.index + m[0].length;
    }
    if (at < r.text.length) segs.push({ kind: "narration", text: r.text.slice(at) });
  }
  const chars = namesOf(book);
  const nameIn = (text: string): string[] => chars.filter((c) => c.names.some((n) => new RegExp(`(?<![\\p{L}\\p{N}])${esc(n)}(?![\\p{L}\\p{N}])`, "u").test(text))).map((c) => c.id);
  const tagAfter = (text: string): string | null => {
    for (const c of chars) for (const n of c.names) {
      if (new RegExp(`^[\\s,.;:!?\u2014\u2013-]*(?:${esc(n)}\\s+(?:${SPEECH_VERBS})|(?:${SPEECH_VERBS})\\s+${esc(n)})(?![\\p{L}])`, "iu").test(text)) return c.id;
    }
    if (cast) {
      const m = new RegExp(`^[\\s,.;:!?\u2014\u2013-]*(he|she|they)\\s+(?:${SPEECH_VERBS})(?![\\p{L}])`, "iu").exec(text);
      if (m) {
        const pr = m[1]!.toLowerCase();
        const hits = book.characters.filter((c) => cast.includes(c.id) && (c.pronouns ?? "").toLowerCase().split("/")[0]!.trim() === pr);
        if (hits.length === 1) return hits[0]!.id;
      }
    }
    return null;
  };
  const beatBefore = (text: string): string | null => {
    // The last sentence before the quote, when it starts with a character's name ("Rook set the cup down.").
    const sentences = text.trim().split(/(?<=[.!?])\s+/);
    const lastS = sentences[sentences.length - 1] ?? "";
    for (const c of chars) for (const n of c.names) if (new RegExp(`^${esc(n)}(?![\\p{L}\\p{N}])`, "u").test(lastS)) return c.id;
    for (const c of chars) for (const n of c.names) if (new RegExp(`(?<![\\p{L}\\p{N}])${esc(n)}\\s+(?:${SPEECH_VERBS})[^.!?]*[,:]?\\s*$`, "iu").test(text)) return c.id;
    return null;
  };
  /** True when the beat before a line does not show that this character said it. */
  const doubtful = (id: string, quote: string, beat: string): boolean => {
    const c = chars.find((x) => x.id === id)!;
    const lastS = beat.trim().split(/(?<=[.!?])\s+/).pop() ?? "";
    return WRITTEN.test(beat.trim()) || c.names.some((n) => new RegExp(`(?<![\\p{L}\\p{N}])${esc(n)}(?![\\p{L}\\p{N}])`, "u").test(quote)) || new RegExp(`^\\S+\\s+(?:${RECEIVING})(?![\\p{L}])`, "iu").test(lastS);
  };
  /**
   * A line with no speech tag, in a paragraph whose action beats all belong to one person present,
   * is taken as theirs. Anything less clear stays unattributed: two people acting in the paragraph, a beat
   * that shows someone listening or reacting, a line that names the person acting (they are being spoken
   * to), written words, a remembered person, or someone who is not in the scene.
   */
  const attributeByBeat = (list: Segment[]): Segment[] => {
    if (!list.some((x) => x.kind === "spoken" && x.speaker === null)) return list;
    const actors = new Set<string>();
    let unclear = false;
    list.forEach((x, i) => {
      if (x.kind !== "narration") return;
      if (WRITTEN.test(x.text.trim()) && list[i + 1]?.kind === "spoken") unclear = true;
      for (const sentence of x.text.trim().replace(/^[\s,\u2013\u2014-]+/, "").split(/(?<=[.!?])\s+/)) {
        const named = chars.find((c) => c.names.some((n) => new RegExp(`^${esc(n)}(?!['\u2019]s)(?![\\p{L}\\p{N}])`, "u").test(sentence)));
        const pr = /^(he|she|they)\b/i.exec(sentence)?.[1]?.toLowerCase();
        const byPronoun = pr ? book.characters.filter((c) => cast!.includes(c.id) && (c.pronouns ?? "").toLowerCase().split("/")[0]!.trim() === pr) : [];
        if (pr && byPronoun.length !== 1) { unclear = true; continue; }
        const id = named?.id ?? byPronoun[0]?.id;
        if (!id) continue;
        if (!cast!.includes(id) || MEMORY_CUE.test(sentence) || new RegExp(`^\\S+(?:\\s+\\p{Lu}\\p{L}+)?\\s+(?:${RECEIVING})(?![\\p{L}])`, "iu").test(sentence)) unclear = true;
        actors.add(id);
      }
    });
    for (const x of list) if (x.kind === "spoken" && x.speaker) actors.add(x.speaker);
    if (unclear || actors.size !== 1) return list;
    const who = [...actors][0]!;
    const names = chars.find((c) => c.id === who)!.names;
    if (list.some((x) => x.kind === "spoken" && names.some((n) => new RegExp(`(?<![\\p{L}\\p{N}])${esc(n)}(?![\\p{L}\\p{N}])`, "u").test(x.text)))) return list;
    return list.map((x) => (x.kind === "spoken" && x.speaker === null ? { ...x, speaker: who } : x));
  };
  const out: Segment[] = [];
  segs.forEach((s, i) => {
    if (s.kind !== "spoken") { out.push({ kind: s.kind, text: s.text, speaker: null }); return; }
    const after = segs[i + 1]?.kind === "narration" ? tagAfter(segs[i + 1]!.text) : null;
    const before = segs[i - 1]?.kind === "narration" ? beatBefore(segs[i - 1]!.text) : null;
    let speaker = after ?? before;
    if (cast && speaker && !after && doubtful(speaker, s.text, segs[i - 1]!.text)) speaker = null;
    if (!speaker) {
      // A continuation of an attributed speaker in the same paragraph ("...," she said. "And another thing.")
      const prev = out[i - 2];
      const gap = segs[i - 1];
      if (prev?.kind === "spoken" && prev.speaker && gap?.kind === "narration" && nameIn(gap.text).every((x) => x === prev.speaker)) speaker = prev.speaker;
    }
    out.push({ kind: "spoken", text: s.text, speaker });
  });
  return cast ? attributeByBeat(out) : out;
}

export type PresenceEvidence = "pov" | "speaker" | "named" | "dialogue" | "mentioned" | "remembered" | "assumed" | "accepted-present" | "accepted-absent" | "none";

export interface PresenceRow {
  readonly paragraph: number;
  readonly evidence: PresenceEvidence;
  readonly present: boolean;
}

export interface PresenceResult {
  readonly character: string;
  readonly rows: readonly PresenceRow[];
  readonly paragraphs: readonly number[];
  readonly confirmed: boolean;
  readonly diagnostics: readonly string[];
}

export function loadPerception(book: VBook): { records: PerceptionRecord[]; problems: string[] } {
  const abs = path.join(book.root, "canon", "perception.yaml");
  if (!fs.existsSync(abs)) return { records: [], problems: [] };
  const problems: string[] = [];
  let list: Plain;
  try {
    list = toPlain(parseYaml(decodeStrict(fs.readFileSync(abs)).replace(/^\uFEFF/, "")));
  } catch (e) {
    return { records: [], problems: [`canon/perception.yaml unreadable: ${e instanceof Error ? e.message : "error"}`] };
  }
  if (!Array.isArray(list)) return { records: [], problems: ["canon/perception.yaml must be a list"] };
  const allowed = ["id", "scene", "sceneHash", "kind", "character", "paragraphs", "role", "paragraphHash", "text", "observable", "perceivedBy", "note"];
  const records: PerceptionRecord[] = [];
  list.forEach((x, i) => {
    const r = x as Record<string, Plain>;
    const bad = Object.keys(r ?? {}).filter((k) => !allowed.includes(k));
    const s = (k: string) => (typeof r[k] === "string" && r[k] !== "" ? (r[k] as string) : null);
    const kind = s("kind");
    if (bad.length || !s("id") || !s("scene") || !s("sceneHash") || (kind !== "presence" && kind !== "observable" && kind !== "speaker")) { problems.push(`perception[${i}] invalid (unknown field, or id, scene, sceneHash or kind missing)`); return; }
    const pr = s("paragraphs");
    const range = pr && /^\d+-\d+$/.test(pr) ? (pr.split("-").map(Number) as [number, number]) : pr && /^\d+$/.test(pr) ? ([Number(pr), Number(pr)] as [number, number]) : null;
    const role = s("role");
    const obs = s("observable");
    const by = Array.isArray(r["perceivedBy"]) ? (r["perceivedBy"] as Plain[]).map(String) : [];
    if (kind === "presence" && (!s("character") || !range || (role !== "present" && role !== "absent"))) { problems.push(`perception[${i}] presence needs character, paragraphs and role present|absent`); return; }
    if (kind === "observable" && (!s("paragraphHash") || !s("text") || !obs || !["action", "expression", "audible", "private-comm", "narrator-only"].includes(obs))) { problems.push(`perception[${i}] observable needs paragraphHash, text and observable kind`); return; }
    if (kind === "speaker" && (!s("paragraphHash") || !s("text") || !s("character"))) { problems.push(`perception[${i}] speaker needs paragraphHash, text and character`); return; }
    records.push({
      id: s("id")!, scene: s("scene")!, sceneHash: s("sceneHash")!, kind, character: s("character"), paragraphs: range,
      role: role as PresenceRole | null, paragraphHash: s("paragraphHash"), text: s("text"), observable: obs as ObservableKind | null, perceivedBy: by,
    });
  });
  return { records, problems };
}

/** Accepted records for a scene that still match its prose; stale ones are reported, never applied. */
export function recordsFor(book: VBook, scene: VScene): { applied: PerceptionRecord[]; stale: PerceptionRecord[]; problems: string[] } {
  const { records, problems } = loadPerception(book);
  const mine = records.filter((r) => r.scene === scene.id);
  return { applied: mine.filter((r) => r.sceneHash === scene.proseHash), stale: mine.filter((r) => r.sceneHash !== scene.proseHash), problems };
}

function attributedSpeakers(book: VBook, para: string, applied: readonly PerceptionRecord[]): string[] {
  const ph = paraHash(para);
  const ids = segmentParagraph(book, para).filter((s) => s.kind === "spoken" && s.speaker).map((s) => s.speaker!);
  for (const r of applied) if (r.kind === "speaker" && r.paragraphHash === ph && para.includes(r.text!)) ids.push(r.character!);
  return [...new Set(ids)];
}

/** Presence of one character across a scene's paragraphs. */
export function presenceOf(book: VBook, scene: VScene, characterId: string): PresenceResult {
  const paras = paragraphs(scene.body);
  const { applied, stale } = recordsFor(book, scene);
  const diagnostics: string[] = [];
  if (stale.some((r) => r.character === characterId || r.kind !== "presence")) diagnostics.push(`PERCEPTION_STALE: ${stale.length} accepted record(s) for ${scene.id} were made for an earlier version of the prose and were not applied`);
  if (scene.pov === characterId) {
    return { character: characterId, rows: paras.map((_, i) => ({ paragraph: i + 1, evidence: "pov", present: true })), paragraphs: paras.map((_, i) => i + 1), confirmed: true, diagnostics };
  }
  const ev: PresenceEvidence[] = paras.map((p) => {
    if (attributedSpeakers(book, p, applied).includes(characterId)) return "speaker";
    const segs = segmentParagraph(book, p);
    const inNarr = segs.filter((s) => s.kind === "narration").map((s) => s.text).join(" ");
    const inOther = segs.filter((s) => s.kind !== "narration").map((s) => s.text).join(" ");
    if (namedIn(book, inNarr).includes(characterId)) {
      const sentence = inNarr.split(/(?<=[.!?])\s+/).find((x) => namedIn(book, x).includes(characterId)) ?? "";
      return MEMORY_CUE.test(sentence) ? "remembered" : "named";
    }
    if (namedIn(book, inOther).includes(characterId)) return "mentioned";
    return "none";
  });
  // When this is the only character other than the POV with any evidence in the scene, dialogue
  // that is unattributed or tagged only by a pronoun is taken as theirs: "dialogue" evidence,
  // still unconfirmed. With two or more such characters nothing is guessed.
  const others = book.characters.filter((c) => c.id !== scene.pov && paras.some((p) => namedIn(book, p).includes(c.id) || attributedSpeakers(book, p, applied).includes(c.id))).map((c) => c.id);
  const soleOther = others.length === 1 && others[0] === characterId;
  const ev2: PresenceEvidence[] = ev.map((e, i) => {
    if (e !== "none" || !soleOther) return e;
    const unattributed = segmentParagraph(book, paras[i]!).some((sg) => sg.kind === "spoken" && sg.speaker === null);
    return unattributed ? "dialogue" : e;
  });
  const strong = ev2.map((e, i) => (e === "speaker" || e === "named" || e === "dialogue" ? i : -1)).filter((i) => i >= 0);
  let rows: PresenceRow[] = ev2.map((e, i) => {
    const inSpan = strong.length > 0 && i >= strong[0]! && i <= strong[strong.length - 1]!;
    const evidence: PresenceEvidence = e === "speaker" || e === "named" || e === "dialogue" ? e : inSpan && (e === "none" || e === "mentioned") ? "assumed" : e;
    return { paragraph: i + 1, evidence, present: evidence === "speaker" || evidence === "named" || evidence === "dialogue" || evidence === "assumed" };
  });
  const accepted = applied.filter((r) => r.kind === "presence" && r.character === characterId);
  for (const r of accepted) {
    rows = rows.map((row) => row.paragraph >= r.paragraphs![0] && row.paragraph <= r.paragraphs![1] ? { paragraph: row.paragraph, evidence: r.role === "present" ? "accepted-present" : "accepted-absent", present: r.role === "present" } : row);
  }
  const confirmed = accepted.length > 0 && rows.every((r) => r.evidence === "accepted-present" || r.evidence === "accepted-absent");
  if (!confirmed) {
    diagnostics.push(`PRESENCE_UNCONFIRMED: ${characterId} presence in ${scene.id} is derived from names and dialogue tags, not confirmed by the author`);
    if (rows.some((r) => r.evidence === "assumed")) diagnostics.push(`PRESENCE_AMBIGUOUS: paragraphs ${rows.filter((r) => r.evidence === "assumed").map((r) => r.paragraph).join(", ")} have no name or attributed line for ${characterId}; assumed present because they fall inside the span`);
    const outside = rows.filter((r) => !r.present && r.evidence === "none").length;
    if (strong.length && outside) diagnostics.push(`PRESENCE_COVERAGE: ${outside} paragraph(s) outside the derived span were not given to ${characterId}; a character referred to only by pronoun there would be missed`);
  }
  return { character: characterId, rows, paragraphs: rows.filter((r) => r.present).map((r) => r.paragraph), confirmed, diagnostics };
}

export interface PerceivedLine {
  readonly kind: "spoken" | "observable" | "private-comm" | "own-narration" | "divider";
  readonly text: string;
  readonly speaker: string | null;
  /** For observable lines: the accepted record that allowed it. */
  readonly basis: string;
}

export interface PerceivedParagraph {
  readonly index: number;
  readonly hash: string;
  readonly lines: readonly PerceivedLine[];
  readonly withheld: number;
}

/**
 * What one participant perceives of a scene: only the paragraphs they are present for, and
 * within those only what they could hear or see. Pure function of the book; the
 * participant input is built from this and nothing else.
 */
export function perceive(book: VBook, scene: VScene, characterId: string, only?: readonly number[]): { paragraphs: PerceivedParagraph[]; diagnostics: string[]; presence: PresenceResult } {
  const paras = paragraphs(scene.body);
  const pres = presenceOf(book, scene, characterId);
  const { applied } = recordsFor(book, scene);
  const sceneCast = derive(book).cast.get(scene.id)?.cast ?? [scene.pov];
  const diagnostics = [...pres.diagnostics];
  const out: PerceivedParagraph[] = [];
  let withheldTotal = 0;
  for (const i of pres.paragraphs) {
    if (only && !only.includes(i)) continue;
    const text = paras[i - 1]!;
    const ph = paraHash(text);
    const recs = applied.filter((r) => r.kind === "observable" && r.paragraphHash === ph && text.includes(r.text!));
    const lines: PerceivedLine[] = [];
    let withheld = 0;
    if (scene.pov === characterId) {
      // The POV character's own perception, minus anything the author marked narrator-only.
      let own = text;
      for (const r of recs.filter((x) => x.observable === "narrator-only")) { own = own.split(r.text!).join("[narrator-only text withheld]"); withheld++; }
      lines.push({ kind: "own-narration", text: own, speaker: characterId, basis: "point-of-view character" });
    } else {
      const speakerRecs = applied.filter((r) => r.kind === "speaker" && r.paragraphHash === ph);
      for (const s of segmentParagraph(book, text, sceneCast)) {
        if (s.kind === "divider") { lines.push({ kind: "divider", text: s.text.trim(), speaker: null, basis: "scene break" }); continue; }
        if (s.kind === "spoken") {
          const acc = speakerRecs.find((r) => s.text.includes(r.text!) || r.text!.includes(s.text));
          lines.push({ kind: "spoken", text: s.text, speaker: acc?.character ?? s.speaker, basis: acc ? `speaker record ${acc.id}` : s.speaker ? "dialogue tag" : "unattributed" });
          continue;
        }
        if (s.kind === "private-comm") {
          const acc = recs.find((r) => r.observable === "private-comm" && s.text.includes(r.text!) && r.perceivedBy.includes(characterId));
          if (s.speaker === characterId || acc) lines.push({ kind: "private-comm", text: s.text, speaker: s.speaker, basis: acc ? `record ${acc.id}` : "sender" });
          else withheld++;
          continue;
        }
        // narration or thought: only accepted observable spans perceivable by this character.
        const allowed = recs.filter((r) => r.observable !== "narrator-only" && r.observable !== "private-comm" && s.text.includes(r.text!) && (r.perceivedBy.includes(characterId) || r.perceivedBy.includes("present")));
        for (const r of allowed) lines.push({ kind: "observable", text: `${r.observable}: ${r.text}`, speaker: null, basis: `record ${r.id}` });
        if (s.text.trim() !== "" && allowed.reduce((n, r) => n + r.text!.length, 0) < s.text.trim().length) withheld++;
      }
    }
    withheldTotal += withheld;
    out.push({ index: i, hash: ph, lines, withheld });
  }
  if (withheldTotal > 0 && scene.pov !== characterId) diagnostics.push(`RESTRICTED_COVERAGE: ${withheldTotal} narration, thought or private segment(s) withheld from ${characterId}; only dialogue and accepted observable actions are supplied`);
  return { paragraphs: out, diagnostics, presence: pres };
}

/** Renders perceived paragraphs as the text a participant reads. Speaker names come from the bible. */
export function renderPerceived(book: VBook, p: PerceivedParagraph, viewer?: string): string {
  const nameOf = (id: string | null) => (id ? book.characters.find((c) => c.id === id)?.name ?? id : "Someone (unattributed)");
  const lines = p.lines.map((l) => {
    if (l.kind === "own-narration") return l.text;
    // With a viewer, a participant is told which lines are their own, and that an unattributed
    // line may be theirs. Without a viewer the rendering is unchanged.
    if (l.kind === "spoken" && viewer && l.speaker === viewer) return `You (${nameOf(viewer)}) say: ${l.text}`;
    if (l.kind === "spoken" && viewer && l.speaker === null) return `Someone (unattributed; it may be you) says: ${l.text}`;
    if (l.kind === "spoken") return `${nameOf(l.speaker)} says: ${l.text}`;
    if (l.kind === "private-comm") return `Message: ${l.text}`;
    if (l.kind === "observable") return `You notice (${l.text})`;
    return l.text;
  });
  if (p.withheld) lines.push(`[${p.withheld} passage(s) of narration withheld: not something you could hear or see]`);
  return lines.join("\n");
}

/**
 * Pre-invocation audit: checks the exact text that would be given to a participant
 * against sentinel strings it must not contain. Returns the sentinels found (never the context).
 */
export function auditInput(input: string, sentinels: readonly string[]): string[] {
  const low = input.toLowerCase();
  return sentinels.filter((s) => s.trim() !== "" && low.includes(s.toLowerCase()));
}
