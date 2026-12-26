/**
 * Character table read, synthetic prototype.
 *
 * The orchestration is deterministic and transport-independent. A participant is anything that
 * takes ONE character's context pack plus the paragraphs that character is present for and
 * returns notes. Here: scripted test doubles (deterministic). A model-backed participant (for
 * example a separate conversation given only the pack) uses the same contract outside this
 * program; this module never calls a model.
 *
 * Guarantees:
 *  - each participant gets its own pack built for that character's viewer (no shared state);
 *  - notes are bound to the scene proseHash and to each paragraph's hash;
 *  - after an edit, notes on changed paragraphs are stale, and reassessment runs only there;
 *  - "Better?" compares problems on the changed paragraphs before and after;
 *  - one participant failing leaves the others' results intact (partial completion recorded);
 *  - duplicate notes are merged; conflicting notes are kept side by side, never resolved;
 *  - nothing here edits prose, promotes canon, resolves an issue or approves anything.
 */
import { assembleContext, renderPack, type ContextPack } from "./context.js";
import { loadBook, derive, namedIn, type VBook } from "./load.js";
import { paragraphs, sha256 } from "./text.js";
import { perceive, presenceOf, renderPerceived, auditInput } from "./perception.js";
import { safeWrite } from "./write.js";
import { AuthorityError } from "./authoring.js";
import { serialiseYaml, type Plain } from "./yaml.js";
import * as fs from "node:fs";
import * as path from "node:path";

export type NoteKind = "works" | "problem" | "question";

export interface Note {
  readonly participant: string;
  readonly kind: NoteKind;
  readonly paragraph: number; // 1-based
  readonly paragraphHash: string;
  readonly text: string;
  /** Optional, participant-supplied: a short subject tag ("knowledge:ft-ledger", "voice", "motive"). */
  readonly topic?: string;
  /** Optional: a quotation from the text this participant was given. Verified below. */
  readonly evidence?: string;
  /** Optional: the participant's own certainty. */
  readonly certainty?: "sure" | "unsure";
  /** Set by the orchestrator: the evidence quote occurs in this participant's own perceived input. */
  readonly evidenceVerified?: boolean;
}

export interface Section {
  readonly scene: string;
  readonly proseHash: string;
  /** Each paragraph as this participant perceives it: never the raw paragraph for a non-POV character. */
  readonly paragraphs: readonly { index: number; hash: string; text: string; withheld: number }[];
  /** Restricted-coverage, presence and staleness diagnostics for this participant. */
  readonly diagnostics: readonly string[];
}

export type Participant = (characterId: string, pack: ContextPack, section: Section) => readonly Omit<Note, "participant" | "paragraphHash">[];

export interface ParticipantResult {
  readonly characterId: string;
  readonly status: "completed" | "failed" | "skipped-limit";
  readonly packDigest: string;
  readonly paragraphs: readonly number[];
  readonly error: string | null;
}

export interface TableRead {
  readonly book: string;
  readonly scene: string;
  readonly proseHash: string;
  readonly paragraphHashes: readonly string[];
  readonly participants: readonly ParticipantResult[];
  readonly notes: readonly Note[];
  readonly duplicatesMerged: number;
  readonly disagreements: readonly string[];
  readonly kind: "scripted" | "external";
  /** Per participant: what was withheld or uncertain about their input. */
  readonly diagnostics: Readonly<Record<string, readonly string[]>>;
}

export interface TableReadOptions {
  readonly characters: readonly string[] | null;
  readonly participants: "scripted" | Readonly<Record<string, Participant>>;
  readonly maxParticipants?: number;
  readonly maxNotesEach?: number;
  /** Only these paragraphs (1-based) are read; used for targeted reassessment. */
  readonly onlyParagraphs?: readonly number[];
}

const paraHash = (t: string) => `p:${sha256(t).slice(0, 16)}`;

/**
 * Paragraphs in which a character is taken to be present (perception.ts presenceOf): the POV
 * throughout; otherwise accepted presence records, or a derived, unconfirmed span from the first
 * to the last paragraph where they speak or are named in narration (not merely mentioned).
 */
export function presence(book: VBook, sceneId: string, characterId: string): number[] {
  const s = book.scenes.find((x) => x.id === sceneId)!;
  return [...presenceOf(book, s, characterId).paragraphs];
}

/** Deterministic scripted participant (test double). Flags a fact value the character could not know. */
export function scriptedParticipant(book: VBook): Participant {
  return (cid, pack, section) => {
    const known = new Set(pack.items.filter((i) => i.section === "Facts").map((i) => i.id));
    const notes: Omit<Note, "participant" | "paragraphHash">[] = [];
    const me = book.characters.find((c) => c.id === cid)!;
    for (const p of section.paragraphs) {
      for (const f of book.facts) {
        if (!f.match || known.has(f.id)) continue;
        // A character who does not know the fact must not state it in their own dialogue.
        const spoken = [...p.text.matchAll(/["“]([^"”]+)["”]/g)].map((m) => m[1]!.toLowerCase());
        if (spoken.some((q) => q.includes(f.match!.toLowerCase())) && namedIn(book, p.text).includes(cid)) {
          notes.push({ kind: "problem", paragraph: p.index, topic: `knowledge:${f.id}`, certainty: "sure", text: `${me.name}: as far as I know, I could not know '${f.key}' yet (${f.id}).` });
        }
      }
      if (/["“]/.test(p.text) && namedIn(book, p.text).includes(cid)) notes.push({ kind: "works", paragraph: p.index, topic: "voice", text: `${me.name}: this exchange sounds like me.` });
    }
    return notes;
  };
}

export function runTableRead(vault: string, slug: string, sceneId: string, opts: TableReadOptions): TableRead {
  const book = loadBook(vault, slug);
  const scene = book.scenes.find((s) => s.id === sceneId);
  if (!scene) throw new Error(`TABLEREAD_SCENE_UNKNOWN: ${sceneId}`);
  const paras = paragraphs(scene.body);
  if (!paras.length) throw new Error(`TABLEREAD_NO_PROSE: ${sceneId} has no prose to read`);
  const cast = derive(book).cast.get(sceneId)?.cast ?? [scene.pov];
  const chosen = (opts.characters ?? cast).filter((c) => cast.includes(c));
  const limit = opts.maxParticipants ?? 4;
  const maxNotes = opts.maxNotesEach ?? 10;
  const results: ParticipantResult[] = [];
  const raw: Note[] = [];
  const diagnostics: Record<string, string[]> = {};
  chosen.forEach((cid, n) => {
    const view = perceive(book, scene, cid, opts.onlyParagraphs);
    const present = view.paragraphs.map((p) => p.index);
    diagnostics[cid] = view.diagnostics;
    if (n >= limit) { results.push({ characterId: cid, status: "skipped-limit", packDigest: "", paragraphs: present, error: null }); return; }
    const pack = assembleContext(vault, slug, sceneId, { task: "table-read", viewer: { kind: "character", id: cid } });
    const packDigest = sha256(JSON.stringify(pack)).slice(0, 16);
    const section: Section = { scene: sceneId, proseHash: scene.proseHash, paragraphs: view.paragraphs.map((p) => ({ index: p.index, hash: p.hash, text: renderPerceived(book, p, cid), withheld: p.withheld })), diagnostics: view.diagnostics };
    const fn = opts.participants === "scripted" ? scriptedParticipant(book) : opts.participants[cid];
    try {
      if (!fn) throw new Error("no participant available");
      if (!present.length) { results.push({ characterId: cid, status: "completed", packDigest, paragraphs: [], error: null }); return; }
      const got = fn(cid, pack, section).slice(0, maxNotes);
      const seenText = section.paragraphs.map((p) => p.text).join("\n").toLowerCase();
      for (const g of got) {
        if (!present.includes(g.paragraph)) continue; // a participant may only comment where present
        // Evidence must come from what THIS participant was given; a quote from elsewhere is flagged, not trusted.
        const ev = g.evidence === undefined ? {} : { evidenceVerified: g.evidence.trim() !== "" && seenText.includes(g.evidence.trim().toLowerCase()) };
        raw.push({ ...g, ...ev, participant: cid, paragraphHash: paraHash(paras[g.paragraph - 1]!) });
      }
      results.push({ characterId: cid, status: "completed", packDigest, paragraphs: present, error: null });
    } catch (e) {
      results.push({ characterId: cid, status: "failed", packDigest, paragraphs: present, error: e instanceof Error ? e.message : "failed" });
    }
  });
  const seen = new Set<string>();
  const notes: Note[] = [];
  let duplicatesMerged = 0;
  for (const n of raw) {
    const k = noteKey(n);
    if (seen.has(k)) { duplicatesMerged++; continue; }
    seen.add(k);
    notes.push(n);
  }
  const disagreements: string[] = [];
  const byPara = new Map<number, Note[]>();
  for (const n of notes) byPara.set(n.paragraph, [...(byPara.get(n.paragraph) ?? []), n]);
  for (const [p, list] of byPara) {
    const works = list.filter((x) => x.kind === "works").map((x) => x.participant);
    const probs = list.filter((x) => x.kind === "problem").map((x) => x.participant);
    if (works.length && probs.length && works.some((w) => !probs.includes(w))) disagreements.push(`paragraph ${p}: ${[...new Set(works)].join(", ")} say it works; ${[...new Set(probs)].join(", ")} raise a problem. Kept for the author.`);
  }
  return { book: book.id, scene: sceneId, proseHash: scene.proseHash, paragraphHashes: paras.map(paraHash), participants: results, notes, duplicatesMerged, disagreements, kind: opts.participants === "scripted" ? "scripted" : "external", diagnostics };
}

/** Stable identity of a note: participant, kind, paragraph version and wording. */
export function noteKey(n: Note): string { return `${n.participant}|${n.kind}|${n.paragraphHash}|${sha256(n.text).slice(0, 12)}`; }

export interface NoteGroup {
  readonly paragraph: number;
  readonly kind: NoteKind;
  readonly topic: string | null;
  /** Every member keeps its own words; grouping never rewrites or merges reasoning. */
  readonly members: readonly Note[];
  /**
   * same-topic: two or more participants, each given only their own perception, used the same topic
   *   tag (deterministic). This is NOT a claim that they make the same point: an earlier model trial
   *   showed two participants tagging "voice" for different concerns. The author judges;
   * advisory: same paragraph and kind but no shared topic; may or may not be the same point (the
   *   author decides; never presented as agreement);
   * single: one participant.
   */
  readonly agreement: "same-topic" | "advisory" | "single";
}

/**
 * Group related notes without erasing individual reasoning. Deterministic: only
 * participant-supplied topic tags create a "same-topic" group; everything else that shares a
 * paragraph and kind is at most "advisory". No grouping ever asserts agreement. Disagreements (works versus problem) are reported
 * separately by runTableRead and are never grouped away.
 */
export function groupNotes(t: TableRead): NoteGroup[] {
  const groups: NoteGroup[] = [];
  const byKey = new Map<string, Note[]>();
  for (const n of t.notes) {
    const k = `${n.paragraph}|${n.kind}|${n.topic ?? ""}`;
    byKey.set(k, [...(byKey.get(k) ?? []), n]);
  }
  const untagged = new Map<string, Note[]>();
  for (const [k, list] of byKey) {
    const [para, kind, topic] = k.split("|");
    const who = new Set(list.map((n) => n.participant));
    if (topic) groups.push({ paragraph: Number(para), kind: kind as NoteKind, topic, members: list, agreement: who.size > 1 ? "same-topic" : "single" });
    else untagged.set(`${para}|${kind}`, list);
  }
  for (const [k, list] of untagged) {
    const [para, kind] = k.split("|");
    const who = new Set(list.map((n) => n.participant));
    const tagged = groups.filter((g) => g.paragraph === Number(para) && g.kind === kind);
    const advisory = who.size > 1 || tagged.length > 0;
    groups.push({ paragraph: Number(para), kind: kind as NoteKind, topic: null, members: list, agreement: advisory ? "advisory" : "single" });
  }
  return groups.sort((a, b) => a.paragraph - b.paragraph || a.kind.localeCompare(b.kind) || (a.topic ?? "").localeCompare(b.topic ?? ""));
}

export type ResponseKind = "agree" | "disagree" | "will-revise" | "intended" | "later";
export interface NoteResponse { readonly note: string; readonly response: ResponseKind; readonly comment: string; readonly recordedBy: "author-terminal" | "author-app" | "author-transcribed" }

/** Record the author's response to one note, in a new file beside the table read (never edits the read). */
export function recordResponse(vault: string, slug: string, tableRead: string, r: NoteResponse): string {
  const book = loadBook(vault, slug);
  if (!/^TR-\d{4}$/.test(tableRead)) throw new Error(`TABLEREAD_UNKNOWN: ${tableRead}`);
  const dir = path.join(book.root, "_fw", "tableread");
  if (!fs.existsSync(path.join(dir, `${tableRead}.yaml`))) throw new Error(`TABLEREAD_UNKNOWN: ${tableRead}`);
  const src = fs.readFileSync(path.join(dir, `${tableRead}.yaml`), "utf8");
  if (!src.includes(`key: "${r.note}"`) && !src.includes(`key: ${r.note}`)) throw new Error(`NOTE_UNKNOWN: ${r.note} is not in ${tableRead}`);
  const n = fs.readdirSync(dir).filter((x) => x.startsWith(`${tableRead}.R-`)).length;
  const rel = `${book.rel}/_fw/tableread/${tableRead}.R-${String(n + 1).padStart(4, "0")}.yaml`;
  safeWrite(vault, rel, serialiseYaml({ format: "fw-tableread-response-1", tableRead, note: r.note, response: r.response, comment: r.comment, recordedBy: r.recordedBy }), { kind: "absent" }, { allowed: [`${book.rel}/_fw/tableread/`], op: "tableread-response", actor: r.recordedBy === "author-terminal" ? "author" : "assistant" });
  return rel;
}

export interface Reassessment {
  readonly stale: readonly Note[];
  readonly current: readonly Note[];
  readonly changedParagraphs: readonly number[];
  readonly after: TableRead | null;
  readonly better: { resolved: number; persisting: number; introduced: number } | null;
}

/** After an edit: which notes still apply, and (optionally) a targeted re-read of changed paragraphs only. */
export function reassess(vault: string, slug: string, previous: TableRead, opts?: Omit<TableReadOptions, "onlyParagraphs">): Reassessment {
  const book = loadBook(vault, slug);
  const scene = book.scenes.find((s) => s.id === previous.scene)!;
  const nowHashes = paragraphs(scene.body).map(paraHash);
  const current = previous.notes.filter((n) => nowHashes.includes(n.paragraphHash));
  const stale = previous.notes.filter((n) => !nowHashes.includes(n.paragraphHash));
  const changed = nowHashes.map((h, i) => (previous.paragraphHashes.includes(h) ? 0 : i + 1)).filter((x) => x > 0);
  if (!opts || !changed.length) return { stale, current, changedParagraphs: changed, after: null, better: null };
  const after = runTableRead(vault, slug, previous.scene, { ...opts, onlyParagraphs: changed });
  const keyOf = (n: Note) => `${n.participant}|${n.text}`;
  const before = new Set(stale.filter((n) => n.kind === "problem").map(keyOf));
  const now = new Set(after.notes.filter((n) => n.kind === "problem").map(keyOf));
  return {
    stale, current, changedParagraphs: changed, after,
    better: { resolved: [...before].filter((k) => !now.has(k)).length, persisting: [...before].filter((k) => now.has(k)).length, introduced: [...now].filter((k) => !before.has(k)).length },
  };
}

/**
 * Targeted "Better?" for ONE note: re-reads only the changed paragraphs, only with that note's
 * participant. "not revised": the paragraph is unchanged since the note.
 */
export function betterFor(vault: string, slug: string, previous: TableRead, key: string, opts: Omit<TableReadOptions, "onlyParagraphs" | "characters">): { status: "not revised" | "resolved" | "persists"; newProblems: readonly Note[] } {
  const note = previous.notes.find((n) => noteKey(n) === key);
  if (!note) throw new Error(`NOTE_UNKNOWN: ${key}`);
  const r = reassess(vault, slug, previous, { ...opts, characters: [note.participant] });
  if (!r.stale.some((n) => noteKey(n) === key)) return { status: "not revised", newProblems: [] };
  const same = (n: Note) => n.participant === note.participant && n.kind === note.kind && (note.topic ? n.topic === note.topic : n.text === note.text);
  const after = r.after?.notes ?? [];
  return { status: after.some(same) ? "persists" : "resolved", newProblems: after.filter((n) => n.kind === "problem" && !same(n)) };
}

export function renderTableRead(t: TableRead): string {
  const out = [`Table read of ${t.scene} (${t.kind} participants), bound to ${t.proseHash}`];
  for (const p of t.participants) out.push(`  ${p.characterId}: ${p.status}${p.error ? ` (${p.error})` : ""}; reads paragraphs ${p.paragraphs.join(", ") || "none"}`);
  for (const g of groupNotes(t)) {
    const head = g.agreement === "same-topic" ? `${[...new Set(g.members.map((m) => m.participant))].join(" and ")} each raised something about ${g.topic}, separately; whether it is the same point is for you to judge` : g.agreement === "advisory" ? "possibly related (advisory grouping; not claimed as agreement)" : g.members[0]!.participant;
    out.push(`  [${g.kind}] para ${g.paragraph}${g.topic ? ` (${g.topic})` : ""}: ${head}`);
    for (const n of g.members) out.push(`      ${n.participant}${n.certainty === "unsure" ? " (unsure)" : ""}: ${n.text}${n.evidence !== undefined ? ` [evidence ${n.evidenceVerified ? "found in their input" : "NOT in their input: check for leakage"}]` : ""}`);
  }
  if (t.duplicatesMerged) out.push(`  duplicates merged: ${t.duplicatesMerged}`);
  for (const d of t.disagreements) out.push(`  DISAGREEMENT ${d}`);
  out.push("  Notes are observations for the author. Nothing was rewritten, promoted, resolved or approved.");
  return `${out.join("\n")}\n`;
}

export function saveTableRead(vault: string, slug: string, t: TableRead): string {
  const book = loadBook(vault, slug);
  const dir = path.join(book.root, "_fw", "tableread");
  const n = fs.existsSync(dir) ? fs.readdirSync(dir).filter((x) => /^TR-\d{4}\.yaml$/.test(x)).length : 0;
  const rel = `${book.rel}/_fw/tableread/TR-${String(n + 1).padStart(4, "0")}.yaml`;
  const plain: { [k: string]: Plain } = {
    format: "fw-tableread-1", book: t.book, scene: t.scene, proseHash: t.proseHash, kind: t.kind, paragraphHashes: [...t.paragraphHashes],
    participants: t.participants.map((p) => ({ characterId: p.characterId, status: p.status, packDigest: p.packDigest || "none", paragraphs: p.paragraphs.map(String), error: p.error ?? "" })),
    notes: t.notes.map((x) => ({ key: noteKey(x), participant: x.participant, kind: x.kind, paragraph: String(x.paragraph), paragraphHash: x.paragraphHash, text: x.text, topic: x.topic ?? "", evidence: x.evidence ?? "", evidenceVerified: x.evidenceVerified === undefined ? "n/a" : String(x.evidenceVerified), certainty: x.certainty ?? "" })),
    disagreements: [...t.disagreements], authorDecision: "pending",
  };
  safeWrite(vault, rel, serialiseYaml(plain), { kind: "absent" }, { allowed: [`${book.rel}/_fw/tableread/`], op: "tableread", actor: "engine" });
  return rel;
}

/**
 * The exact text a participant receives, audited before release.
 * Shared by tableread-input, tableread-export and the import transfer check, so all three agree byte for byte.
 */
/** The participant's input and its audit result, without enforcing the audit. Callers must refuse when hits is not empty. */
export function participantInputUnchecked(vault: string, slug: string, sceneId: string, cid: string, only?: readonly number[]): { text: string; sha256: string; sentinelsChecked: number; hits: readonly string[] } {
  const b = loadBook(vault, slug);
  const s = b.scenes.find((x) => x.id === sceneId);
  if (!s) throw new Error(`TABLEREAD_SCENE_UNKNOWN: ${sceneId}`);
  if (!b.characters.some((c) => c.id === cid)) throw new Error(`CHARACTER_UNKNOWN: ${cid}`);
  const pack = assembleContext(vault, slug, s.id, { task: "table-read", viewer: { kind: "character", id: cid } });
  const view = perceive(b, s, cid, only);
  const text = [renderPack(pack), `# What you perceive of ${s.id} (version ${s.proseHash})`, ...view.paragraphs.map((p) => `[${p.index}] ${p.hash}\n${renderPerceived(b, p, cid)}`), "", "## Input diagnostics", ...(view.diagnostics.length ? view.diagnostics.map((x) => `- ${x}`) : ["- none"]), ""].join("\n");
  const knownIds = new Set(pack.items.filter((i) => i.section === "Facts").map((i) => i.id));
  const sentinels = b.facts.filter((f) => !knownIds.has(f.id) && f.match && f.visibility === "secret").map((f) => f.match!);
  const hits = auditInput(text, sentinels);
  return { text, sha256: sha256(text), sentinelsChecked: sentinels.length, hits };
}

/** The participant's input, refused (INPUT_AUDIT_FAILED) if any secret the participant does not know would reach it. */
export function participantInput(vault: string, slug: string, sceneId: string, cid: string, only?: readonly number[]): { text: string; sha256: string; sentinelsChecked: number } {
  const pi = participantInputUnchecked(vault, slug, sceneId, cid, only);
  if (pi.hits.length) throw new AuthorityError("INPUT_AUDIT_FAILED", `${pi.hits.length} secret value(s) unknown to ${cid} would reach the participant; nothing exported`);
  return { text: pi.text, sha256: pi.sha256, sentinelsChecked: pi.sentinelsChecked };
}
