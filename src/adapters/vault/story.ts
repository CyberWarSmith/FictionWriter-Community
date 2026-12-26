/**
 * Story records: knowledge events, world facts with time and belief,
 * relationship history and progressive character bibles. Format fw-story-1. Deterministic; no model.
 *
 * Files (all optional) under books/<slug>/story/:
 *   knowledge.yaml      knowledge events: who learned, believed, suspected or misunderstood what, when, from whom
 *   world.yaml          world entities and their time-dependent attributes
 *   relationships.yaml  relationship history: one row per change, per dimension, per perspective
 *   characters/<id>.yaml progressive character bible entries
 *
 * Principles:
 *   - A character's assertion is not established truth (`truth: claimed` never becomes canon).
 *   - Being told something does not establish belief: each recipient has their own state.
 *   - Presence does not establish perception, and perception does not establish understanding.
 *   - Knowledge is a sequence of events, never a list re-typed after every scene.
 *   - Nothing here is canon until decided: every entry is proposed, accepted or rejected, and a
 *     decision records who decided and, for a decision transcribed from conversation, the author's
 *     own words. Locked canon facts and approvals stay terminal-only (unchanged).
 *   - Derived information (presence, quotations found) is kept apart from semantic decisions.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { derive, type VBook, type VScene } from "./load.js";
import { parseYaml, toPlain, serialiseYaml, type Plain } from "./yaml.js";
import { decodeStrict } from "./text.js";
import { segmentParagraph, presenceOf } from "./perception.js";
import { safeWrite, rawSha } from "./write.js";
import { decidedByText, type DecisionSource } from "./decision.js";

export const STORY_FORMAT = "fw-story-1";

export const CHANNELS = ["observed", "told", "overheard", "reported", "read", "inferred", "guessed", "deceived"] as const;
export const KNOWLEDGE_STATES = ["knows", "believes", "suspects", "doubts", "misunderstands", "disbelieves", "unaware"] as const;
export const TRUTH = ["established", "claimed", "false", "unknown"] as const;
export const STATUS = ["proposed", "accepted", "rejected", "superseded"] as const;
export type Channel = (typeof CHANNELS)[number];
export type KState = (typeof KNOWLEDGE_STATES)[number];
export type Truth = (typeof TRUTH)[number];
export type Status = (typeof STATUS)[number];

interface Decided {
  readonly id: string;
  readonly status: Status;
  readonly origin: "author" | "assistant" | "table-read" | "derived";
  readonly decidedBy: string | null;
  readonly authorWords: string | null;
  readonly basedOnHash: string | null;
  readonly note: string | null;
}

export interface Recipient { readonly character: string; readonly state: KState; readonly note: string | null }
export interface KnowledgeEvent extends Decided {
  readonly scene: string;
  readonly paragraph: number | null;
  readonly about: string | null;
  readonly content: string;
  readonly channel: Channel;
  readonly source: string;
  readonly speaker: string | null;
  readonly truth: Truth;
  readonly recipients: readonly Recipient[];
  readonly effective: string;
  readonly storyTime: string | null;
  readonly evidence: string | null;
  readonly confidence: "certain" | "likely" | "uncertain";
  readonly exceptions: string | null;
}

export const ATTRIBUTE_KINDS = ["constant", "measurement", "estimate", "belief", "rule"] as const;
export interface WorldAttribute extends Decided {
  readonly entity: string;
  readonly key: string;
  readonly value: string;
  readonly kind: (typeof ATTRIBUTE_KINDS)[number];
  readonly holder: string | null;
  readonly from: string;
  readonly until: string | null;
  readonly at: string | null;
  readonly evidence: string | null;
}
export const ENTITY_KINDS = ["location", "layout", "business", "organisation", "object", "technology", "rule", "geography", "travel", "ownership", "event", "other"] as const;
export interface WorldEntity { readonly id: string; readonly kind: (typeof ENTITY_KINDS)[number]; readonly name: string; readonly summary: string | null; readonly visibility: "public" | "private"; readonly attributes: readonly WorldAttribute[] }

export const DIMENSIONS = ["shared-history", "affection", "attraction", "trust", "respect", "commitment", "conflict", "expectations", "boundaries", "agreements", "private-knowledge", "misunderstanding", "dependency", "intimacy", "disclosure", "tension", "repair", "private-language", "joke", "ritual", "label"] as const;
export interface RelationshipChange extends Decided {
  readonly members: readonly string[];
  readonly scene: string;
  readonly dimension: (typeof DIMENSIONS)[number];
  readonly perspective: string;
  readonly change: string;
  readonly evidence: string | null;
}

export const BIBLE_FIELDS = [
  "identity", "address", "pronouns", "background", "occupation", "competence", "limitations", "responsibilities", "interests",
  "motivations", "needs", "desires", "fears", "values", "moral-limits", "humour", "speech-rhythm", "vocabulary",
  "when-embarrassed", "under-pressure", "when-wrong", "when-challenged", "when-attracted", "relationships", "independent-life",
  "emotional-development", "contradictions", "arc", "is-not", "public", "goals", "history",
] as const;
export type BibleField = (typeof BIBLE_FIELDS)[number];
export interface BibleEntry extends Decided { readonly field: BibleField; readonly text: string; readonly from: string | null; readonly supersedes: string | null }
export interface Bible { readonly character: string; readonly depth: "sketch" | "developed" | "full"; readonly entries: readonly BibleEntry[]; readonly newCharacter: { readonly name: string; readonly status: Status } | null }

export interface StoryFinding { readonly code: string; readonly layer: "structural" | "mechanical" | "inference"; readonly scene: string | null; readonly record: string; readonly detail: string }

export interface Story {
  readonly knowledge: readonly KnowledgeEvent[];
  readonly world: readonly WorldEntity[];
  readonly relationships: readonly RelationshipChange[];
  readonly bibles: readonly Bible[];
  readonly problems: readonly string[];
}

// ---------- reading ----------

type PMap = Record<string, Plain>;
const isMap = (x: Plain | undefined): x is PMap => typeof x === "object" && x !== null && !Array.isArray(x);
const sv = (m: PMap, k: string): string | null => (typeof m[k] === "string" ? (m[k] as string) : null);
const req = (m: PMap, k: string, w: string): string => { const v = sv(m, k); if (v === null || v.trim() === "") throw new Error(`${w}: ${k} is required`); return v; };
const oneOf = <T extends string>(m: PMap, k: string, w: string, vals: readonly T[], dflt?: T): T => {
  const v = sv(m, k) ?? dflt;
  if (v === undefined || !(vals as readonly string[]).includes(v)) throw new Error(`${w}: ${k} must be one of ${vals.join(", ")}`);
  return v as T;
};
const list = (m: PMap, k: string): Plain[] => (Array.isArray(m[k]) ? (m[k] as Plain[]) : []);
const allowed = (m: PMap, keys: readonly string[], w: string): void => { for (const k of Object.keys(m)) if (!keys.includes(k)) throw new Error(`${w}: unknown field ${k}`); };
const DECIDED_KEYS = ["id", "status", "origin", "decidedBy", "authorWords", "basedOnHash", "note"];
function decided(m: PMap, w: string): Decided {
  const id = req(m, "id", w);
  return {
    id, status: oneOf(m, "status", w, STATUS, "proposed"), origin: oneOf(m, "origin", w, ["author", "assistant", "table-read", "derived"] as const, "assistant"),
    decidedBy: sv(m, "decidedBy"), authorWords: sv(m, "authorWords"), basedOnHash: sv(m, "basedOnHash"), note: sv(m, "note"),
  };
}

function readSeq(abs: string): PMap[] {
  if (!fs.existsSync(abs)) return [];
  const raw = decodeStrict(fs.readFileSync(abs));
  if (raw.split("\n").every((l) => l.trim() === "" || l.trim().startsWith("#"))) return [];
  const p = toPlain(parseYaml(raw));
  if (p === null) return [];
  if (!Array.isArray(p)) throw new Error(`${path.basename(abs)}: expected a list`);
  return p.map((x, i) => { if (!isMap(x)) throw new Error(`${path.basename(abs)}[${i}]: expected a record`); return x; });
}

export function storyDir(book: VBook): string { return path.join(book.root, "story"); }

export function loadStory(book: VBook): Story {
  const dir = storyDir(book);
  const problems: string[] = [];
  const knowledge: KnowledgeEvent[] = [];
  const guard = <T>(w: string, f: () => T): T | null => { try { return f(); } catch (e) { problems.push(e instanceof Error ? e.message : `${w}: invalid`); return null; } };
  readSeqSafe(path.join(dir, "knowledge.yaml"), problems).forEach((m, i) => {
    const w = `knowledge[${i}]`;
    const ev = guard(w, (): KnowledgeEvent => {
      allowed(m, [...DECIDED_KEYS, "scene", "paragraph", "about", "content", "channel", "source", "speaker", "truth", "recipients", "effective", "storyTime", "evidence", "confidence", "exceptions"], w);
      const recipients = list(m, "recipients").map((r, j): Recipient => {
        if (!isMap(r)) throw new Error(`${w}.recipients[${j}]: expected a record`);
        allowed(r, ["character", "state", "note"], `${w}.recipients[${j}]`);
        return { character: req(r, "character", `${w}.recipients[${j}]`), state: oneOf(r, "state", `${w}.recipients[${j}]`, KNOWLEDGE_STATES), note: sv(r, "note") };
      });
      if (recipients.length === 0) throw new Error(`${w}: at least one recipient is required`);
      const scene = req(m, "scene", w);
      const para = sv(m, "paragraph");
      return {
        ...decided(m, w), scene, paragraph: para && /^\d+$/.test(para) ? Number(para) : null, about: sv(m, "about"), content: req(m, "content", w),
        channel: oneOf(m, "channel", w, CHANNELS), source: req(m, "source", w), speaker: sv(m, "speaker"), truth: oneOf(m, "truth", w, TRUTH, "unknown"),
        recipients, effective: sv(m, "effective") ?? scene, storyTime: sv(m, "storyTime"), evidence: sv(m, "evidence"),
        confidence: oneOf(m, "confidence", w, ["certain", "likely", "uncertain"] as const, "likely"), exceptions: sv(m, "exceptions"),
      };
    });
    if (ev) knowledge.push(ev);
  });
  const world: WorldEntity[] = [];
  readSeqSafe(path.join(dir, "world.yaml"), problems).forEach((m, i) => {
    const w = `world[${i}]`;
    const ent = guard(w, (): WorldEntity => {
      allowed(m, ["id", "kind", "name", "summary", "visibility", "attributes"], w);
      const id = req(m, "id", w);
      return {
        id, kind: oneOf(m, "kind", w, ENTITY_KINDS, "other"), name: req(m, "name", w), summary: sv(m, "summary"), visibility: oneOf(m, "visibility", w, ["public", "private"] as const, "public"),
        attributes: list(m, "attributes").map((a, j): WorldAttribute => {
          const wa = `${w}.attributes[${j}]`;
          if (!isMap(a)) throw new Error(`${wa}: expected a record`);
          allowed(a, [...DECIDED_KEYS, "key", "value", "kind", "holder", "from", "until", "at", "evidence"], wa);
          const kind = oneOf(a, "kind", wa, ATTRIBUTE_KINDS, "constant");
          const holder = sv(a, "holder");
          if (kind === "belief" && !holder) throw new Error(`${wa}: a belief needs a holder (whose belief it is)`);
          return { ...decided(a, wa), entity: id, key: req(a, "key", wa), value: req(a, "value", wa), kind, holder, from: req(a, "from", wa), until: sv(a, "until"), at: sv(a, "at"), evidence: sv(a, "evidence") };
        }),
      };
    });
    if (ent) world.push(ent);
  });
  const relationships: RelationshipChange[] = [];
  readSeqSafe(path.join(dir, "relationships.yaml"), problems).forEach((m, i) => {
    const w = `relationships[${i}]`;
    const rc = guard(w, (): RelationshipChange => {
      allowed(m, [...DECIDED_KEYS, "members", "scene", "dimension", "perspective", "change", "evidence"], w);
      const members = list(m, "members").filter((x): x is string => typeof x === "string");
      if (members.length < 2) throw new Error(`${w}: members needs at least two characters`);
      const perspective = sv(m, "perspective") ?? "shared";
      if (perspective !== "shared" && !members.includes(perspective)) throw new Error(`${w}: perspective must be a member or "shared"`);
      return { ...decided(m, w), members, scene: req(m, "scene", w), dimension: oneOf(m, "dimension", w, DIMENSIONS), perspective, change: req(m, "change", w), evidence: sv(m, "evidence") };
    });
    if (rc) relationships.push(rc);
  });
  const bibles: Bible[] = [];
  const cdir = path.join(dir, "characters");
  if (fs.existsSync(cdir)) for (const n of fs.readdirSync(cdir).filter((x) => x.endsWith(".yaml")).sort()) {
    const b = guard(n, (): Bible => {
      const p = toPlain(parseYaml(decodeStrict(fs.readFileSync(path.join(cdir, n)))));
      if (!isMap(p)) throw new Error(`${n}: expected a record`);
      allowed(p, ["format", "character", "depth", "entries", "name", "status", "decidedBy", "authorWords"], n);
      const character = req(p, "character", n);
      if (`${character}.yaml` !== n) throw new Error(`${n}: character must match the file name`);
      return {
        character, depth: oneOf(p, "depth", n, ["sketch", "developed", "full"] as const, "sketch"),
        newCharacter: sv(p, "name") ? { name: sv(p, "name")!, status: oneOf(p, "status", n, STATUS, "proposed") } : null,
        entries: list(p, "entries").map((e, j): BibleEntry => {
          const we = `${n}.entries[${j}]`;
          if (!isMap(e)) throw new Error(`${we}: expected a record`);
          allowed(e, [...DECIDED_KEYS, "field", "text", "from", "supersedes"], we);
          return { ...decided(e, we), field: oneOf(e, "field", we, BIBLE_FIELDS), text: req(e, "text", we), from: sv(e, "from"), supersedes: sv(e, "supersedes") };
        }),
      };
    });
    if (b) bibles.push(b);
  }
  // Identifiers are unique across all story records.
  const seen = new Map<string, number>();
  for (const id of [...knowledge.map((x) => x.id), ...world.flatMap((e) => [e.id, ...e.attributes.map((a) => a.id)]), ...relationships.map((x) => x.id), ...bibles.flatMap((b) => b.entries.map((e) => e.id))]) seen.set(id, (seen.get(id) ?? 0) + 1);
  for (const [id, n] of seen) if (n > 1) problems.push(`duplicate id ${id}: neither copy is trusted`);
  return { knowledge, world, relationships, bibles, problems };
}

function readSeqSafe(abs: string, problems: string[]): PMap[] {
  try { return readSeq(abs); } catch (e) { problems.push(`${path.basename(abs)}: ${e instanceof Error ? e.message : "invalid"}`); return []; }
}

// ---------- queries ----------

export function position(book: VBook, sceneId: string): number { return book.scenes.findIndex((s) => s.id === sceneId); }

export interface KnowledgeRow { readonly about: string; readonly content: string; readonly state: KState | "knows (record)"; readonly via: string; readonly scene: string; readonly truth: Truth | "established"; readonly event: string | null }

/** What a character knows, believes, suspects or misunderstands at a scene: accepted events only, latest per subject. */
export function knowledgeAt(book: VBook, story: Story, characterId: string, sceneId: string): KnowledgeRow[] {
  const here = position(book, sceneId);
  if (here < 0) throw new Error(`UNKNOWN_SCENE: ${sceneId}`);
  const rows = new Map<string, KnowledgeRow>();
  // Records the engine already uses: explicit states and the POV character's `learns`.
  for (const st of book.explicitStates) {
    if (st.characterId !== characterId) continue;
    const p = position(book, st.fromScene);
    if (p < 0 || p > here) continue;
    for (const f of st.knows) { const fact = book.facts.find((x) => x.id === f); rows.set(f, { about: f, content: fact ? `${fact.key}: ${fact.value}` : f, state: "knows (record)", via: `state record from ${st.fromScene}`, scene: st.fromScene, truth: "established", event: null }); }
  }
  for (const sc of book.scenes.slice(0, here + 1)) if (sc.pov === characterId) for (const f of sc.learns) {
    const fact = book.facts.find((x) => x.id === f);
    rows.set(f, { about: f, content: fact ? `${fact.key}: ${fact.value}` : f, state: "knows (record)", via: `learns in ${sc.id}`, scene: sc.id, truth: "established", event: null });
  }
  const events = story.knowledge.filter((e) => e.status === "accepted" && position(book, e.effective) >= 0 && position(book, e.effective) <= here)
    .sort((a, b) => position(book, a.effective) - position(book, b.effective) || a.id.localeCompare(b.id));
  for (const e of events) for (const r of e.recipients) {
    if (r.character !== characterId) continue;
    const key = e.about ?? `${e.id}`;
    rows.set(key, { about: key, content: e.content, state: r.state, via: `${e.channel}${e.speaker ? ` by ${e.speaker}` : e.source !== "narration" ? ` from ${e.source}` : ""}`, scene: e.scene, truth: e.truth, event: e.id });
  }
  return [...rows.values()].sort((a, b) => a.about.localeCompare(b.about));
}

/** Value of each world attribute at a scene, keeping constants, measurements, estimates and beliefs apart. */
export function worldAt(book: VBook, story: Story, sceneId: string, viewer: string | null): { entity: WorldEntity; attributes: WorldAttribute[] }[] {
  const here = position(book, sceneId);
  if (here < 0) throw new Error(`UNKNOWN_SCENE: ${sceneId}`);
  return story.world.filter((e) => viewer === null || e.visibility === "public").map((entity) => {
    const live = entity.attributes.filter((a) => a.status === "accepted" && position(book, a.from) >= 0 && position(book, a.from) <= here && (a.until === null || position(book, a.until) > here))
      .filter((a) => a.kind !== "belief" || viewer === null || a.holder === viewer);
    // Latest per (key, kind, holder): an estimate never overwrites a measurement, a belief never overwrites a fact.
    const latest = new Map<string, WorldAttribute>();
    for (const a of live.sort((x, y) => position(book, x.from) - position(book, y.from))) latest.set(`${a.key}|${a.kind}|${a.holder ?? ""}`, a);
    return { entity, attributes: [...latest.values()] };
  }).filter((x) => x.attributes.length > 0 || viewer === null);
}

/** Relationship history up to a scene, by dimension and perspective; earlier rows are never overwritten. */
export function relationshipHistory(book: VBook, story: Story, a: string, b: string, sceneId: string | null): RelationshipChange[] {
  const here = sceneId ? position(book, sceneId) : Number.POSITIVE_INFINITY;
  return story.relationships.filter((r) => r.status === "accepted" && r.members.includes(a) && r.members.includes(b) && position(book, r.scene) >= 0 && position(book, r.scene) <= here)
    .sort((x, y) => position(book, x.scene) - position(book, y.scene) || x.id.localeCompare(y.id));
}

/** Current bible entries: accepted, not superseded by another accepted entry. */
export function bibleView(story: Story, characterId: string, opts: { includeProposed?: boolean } = {}): { field: BibleField; text: string; id: string; status: Status }[] {
  const b = story.bibles.find((x) => x.character === characterId);
  if (!b) return [];
  const superseded = new Set(b.entries.filter((e) => e.status === "accepted" && e.supersedes).map((e) => e.supersedes!));
  return b.entries.filter((e) => (e.status === "accepted" && !superseded.has(e.id)) || (opts.includeProposed && e.status === "proposed"))
    .map((e) => ({ field: e.field, text: e.text, id: e.id, status: e.status }));
}

// ---------- checks ----------

const norm = (s: string): string => s.replace(/[\u2018\u2019]/g, "'").replace(/[\u201c\u201d]/g, '"').replace(/\s+/g, " ").trim().toLowerCase();

export function storyFindings(book: VBook, story: Story): StoryFinding[] {
  const out: StoryFinding[] = [];
  const sceneOf = (id: string): VScene | undefined => book.scenes.find((s) => s.id === id);
  for (const p of story.problems) out.push({ code: "STORY_RECORD_INVALID", layer: "structural", scene: null, record: "story/", detail: p });
  const evidenceCheck = (rec: string, sceneId: string, evidence: string | null, status: Status, basedOnHash: string | null): void => {
    const sc = sceneOf(sceneId);
    if (!sc) { out.push({ code: "STORY_SCENE_UNKNOWN", layer: "structural", scene: null, record: rec, detail: `refers to scene ${sceneId}, which is not in the reading order` }); return; }
    if (status === "proposed" && basedOnHash && basedOnHash !== sc.proseHash && basedOnHash !== sc.proseHashV1) out.push({ code: "PROPOSAL_STALE", layer: "mechanical", scene: sc.id, record: rec, detail: "proposed against an earlier version of the scene; review it against the current text" });
    if (status === "rejected" || status === "superseded") return;
    if (evidence === null) { if (status === "accepted") out.push({ code: "EVIDENCE_MISSING", layer: "structural", scene: sc.id, record: rec, detail: "no source quotation recorded; the entry rests on the author's decision alone" }); return; }
    if (!norm(sc.body).includes(norm(evidence))) out.push({ code: "EVIDENCE_NOT_IN_TEXT", layer: "mechanical", scene: sc.id, record: rec, detail: `the quoted evidence is no longer in ${sc.id}; the prose may have changed` });
  };
  for (const e of story.knowledge) {
    evidenceCheck(e.id, e.scene, e.evidence, e.status, e.basedOnHash);
    const sc = sceneOf(e.scene);
    if (!sc || e.status === "rejected") continue;
    if (position(book, e.effective) < position(book, e.scene)) out.push({ code: "KNOWLEDGE_BEFORE_EVENT", layer: "structural", scene: sc.id, record: e.id, detail: `effective from ${e.effective}, before the scene where it happens` });
    if (["observed", "told", "overheard"].includes(e.channel)) for (const r of e.recipients) {
      if (r.state === "unaware") continue;
      const pres = presenceOf(book, sc, r.character);
      const present = pres.rows.some((row) => row.present);
      if (!present) out.push({ code: "RECIPIENT_NOT_PRESENT", layer: "inference", scene: sc.id, record: e.id, detail: `${r.character} ${r.state} it by being ${e.channel === "observed" ? "there" : e.channel}, but the scene gives no sign that ${r.character} is present (presence is derived, unconfirmed)` });
    }
  }
  for (const ent of story.world) for (const a of ent.attributes) evidenceCheck(`${ent.id}/${a.id}`, a.from, a.evidence, a.status, a.basedOnHash);
  for (const r of story.relationships) evidenceCheck(r.id, r.scene, r.evidence, r.status, r.basedOnHash);
  out.push(...speakerKnowledge(book, story));
  return out;
}

/**
 * A character voices a secret fact (its `match` text inside their attributed dialogue) at a
 * point where nothing records that they know it. Inference layer: the line could be a guess, a lie
 * or a slip, so this asks the author; it never decides.
 */
export function speakerKnowledge(book: VBook, story: Story): StoryFinding[] {
  const out: StoryFinding[] = [];
  const secrets = book.facts.filter((f) => f.visibility === "secret" && f.match);
  if (!secrets.length) return out;
  const d = derive(book);
  for (const sc of book.scenes) {
    const paras = sc.body.replace(/\r\n?/g, "\n").split(/\n[ \t]*\n/);
    const cast = d.cast.get(sc.id)?.cast ?? [sc.pov];
    paras.forEach((para, i) => {
      for (const seg of segmentParagraph(book, para, cast)) {
        if (seg.kind !== "spoken" || !seg.speaker) continue;
        for (const f of secrets) {
          if (!norm(seg.text).includes(norm(f.match!))) continue;
          const known = knowledgeAt(book, story, seg.speaker, sc.id).some((k) => k.about === f.id && k.state !== "unaware" && k.state !== "disbelieves");
          if (!known) out.push({ code: "SPEAKER_KNOWLEDGE", layer: "inference", scene: sc.id, record: f.id, detail: `paragraph ${i + 1}: ${seg.speaker} says "${f.match}" (secret ${f.id}) but no record shows ${seg.speaker} knows it by ${sc.id}; a guess, a lie, a slip, or a missing knowledge event?` });
        }
      }
    });
  }
  return out;
}

// ---------- writing (proposals and decisions) ----------

export type StoryFile = "knowledge" | "world" | "relationships" | "review-exceptions" | `characters/${string}`;
function fileRel(book: VBook, f: StoryFile): string { return `${book.rel}/story/${f}.yaml`; }

/** FW-YAML-1 serialises maps; a top-level list is written as a wrapped key, then dedented. */
export function toYaml(value: Plain): string {
  if (typeof value === "string") throw new Error("a story file must be a list or a record");
  if (!Array.isArray(value)) return serialiseYaml(value as PMap);
  if ((value as Plain[]).length === 0) return "";
  const body = serialiseYaml({ items: value });
  return body.split("\n").slice(1).map((l) => l.slice(2)).join("\n");
}

function writeYaml(vault: string, book: VBook, f: StoryFile, value: Plain, clock: () => Date): void {
  const rel = fileRel(book, f);
  const abs = path.join(vault, rel);
  const content = `# ${STORY_FORMAT} ${f}. Entries are proposals until the author decides. Edit freely; the tools re-read it.\n${toYaml(value)}`;
  safeWrite(vault, rel, content, fs.existsSync(abs) ? { kind: "sha256", value: rawSha(fs.readFileSync(abs)) } : { kind: "absent" }, { allowed: [`${book.rel}/story/`], op: "story-record", actor: "assistant", clock });
}

function nextId(prefix: string, ids: readonly string[]): string {
  const n = ids.filter((x) => x.startsWith(prefix)).map((x) => Number(x.slice(prefix.length))).filter(Number.isFinite);
  return `${prefix}${String((n.length ? Math.max(...n) : 0) + 1).padStart(4, "0")}`;
}

/** Adds a proposed entry. Never accepted on creation, whoever proposes it. */
export function proposeStory(vault: string, book: VBook, f: StoryFile, entry: PMap, clock: () => Date): string {
  const story = loadStory(book);
  if (story.problems.length) throw new Error(`STORY_RECORD_INVALID: fix these first: ${story.problems.join("; ")}`);
  const abs = path.join(vault, fileRel(book, f));
  const prefix = f === "knowledge" ? "KE-" : f === "world" ? "W-" : f === "relationships" ? "RC-" : "BE-";
  const allIds = [...story.knowledge.map((x) => x.id), ...story.world.flatMap((e) => [e.id, ...e.attributes.map((a) => a.id)]), ...story.relationships.map((x) => x.id), ...story.bibles.flatMap((b) => b.entries.map((e) => e.id))];
  const sceneId = typeof entry["scene"] === "string" ? entry["scene"] : typeof entry["from"] === "string" ? entry["from"] : null;
  const sc = sceneId ? book.scenes.find((s) => s.id === sceneId) : undefined;
  const base: PMap = { ...entry, status: "proposed" };
  delete base["decidedBy"]; delete base["authorWords"];
  if (sc && !base["basedOnHash"]) base["basedOnHash"] = sc.proseHash;
  if (f.startsWith("characters/")) {
    const ch = f.slice("characters/".length);
    if (!book.characters.some((c) => c.id === ch) && !fs.existsSync(abs)) throw new Error(`UNKNOWN_CHARACTER: ${ch} (create a new character with newCharacter first)`);
    const cur = fs.existsSync(abs) ? toPlain(parseYaml(decodeStrict(fs.readFileSync(abs)))) : { format: "fw-bible-1", character: ch, depth: "sketch", entries: [] };
    if (!isMap(cur)) throw new Error("bible file is not a record");
    const id = nextId(prefix, allIds);
    const next = { ...cur, entries: [...list(cur, "entries"), { id, ...base }] };
    writeYaml(vault, book, f, next, clock);
    revertIfInvalid(vault, book, f, cur, id, clock);
    return id;
  }
  if (f === "world" && typeof entry["entity"] === "string") {
    // Attribute on an existing or new entity.
    const cur = readSeq(abs);
    const entityId = entry["entity"];
    const id = nextId(prefix, allIds);
    const attr: PMap = { id, ...base }; delete attr["entity"]; delete attr["entityName"]; delete attr["entityKind"];
    const found = cur.find((e) => e["id"] === entityId);
    const nextSeq: Plain[] = found ? cur.map((e) => (e === found ? { ...e, attributes: [...list(e, "attributes"), attr] } : e))
      : [...cur, { id: entityId, kind: typeof entry["entityKind"] === "string" ? entry["entityKind"] : "other", name: typeof entry["entityName"] === "string" ? entry["entityName"] : entityId, attributes: [attr] }];
    writeYaml(vault, book, f, nextSeq, clock);
    revertIfInvalid(vault, book, f, cur, id, clock);
    return id;
  }
  const cur = readSeq(abs);
  const id = nextId(prefix, allIds);
  writeYaml(vault, book, f, [...cur, { id, ...base }], clock);
  revertIfInvalid(vault, book, f, cur, id, clock);
  return id;
}

/** A proposal that would leave the story records invalid is not kept: the previous content is written back (as plan proposals do). */
function revertIfInvalid(vault: string, book: VBook, f: StoryFile, previous: Plain, id: string, clock: () => Date): void {
  const s = loadStory(book);
  if (!s.problems.length) return;
  writeYaml(vault, book, f, previous, clock);
  throw new Error(`STORY_RECORD_INVALID (not saved): ${id} ${s.problems.join("; ")}`);
}

function validateAfterWrite(book: VBook, id: string): void {
  const s = loadStory(book);
  if (s.problems.length) throw new Error(`STORY_RECORD_INVALID after writing ${id}: ${s.problems.join("; ")} (the previous version is in the vault journal backup)`);
}

export type { DecisionSource } from "./decision.js";

/**
 * Records the author's decision on one story entry. In conversation the assistant may record it only
 * with the author's own words (verbatim, at least 3 characters), marked as transcribed; a vault with
 * scopePolicy terminal-only refuses that. Never decides more than the one entry named.
 */
export function decideStory(vault: string, book: VBook, id: string, decision: "accepted" | "rejected", src: DecisionSource, policy: "transcribed-allowed" | "terminal-only", clock: () => Date): StoryFile {
  if (src.kind === "transcribed" && policy === "terminal-only") throw new Error("AUTHOR_TERMINAL_REQUIRED: this vault records story decisions only from the author's own terminal");
  if (src.kind === "transcribed" && src.words.trim().length < 3) throw new Error("AUTHOR_WORDS_REQUIRED: record the author's own words for this decision");
  const files: StoryFile[] = ["knowledge", "world", "relationships", ...(fs.existsSync(path.join(storyDir(book), "characters")) ? fs.readdirSync(path.join(storyDir(book), "characters")).filter((n) => n.endsWith(".yaml")).map((n) => `characters/${n.slice(0, -5)}` as StoryFile) : [])];
  for (const f of files) {
    const abs = path.join(vault, fileRel(book, f));
    if (!fs.existsSync(abs)) continue;
    const doc = toPlain(parseYaml(decodeStrict(fs.readFileSync(abs))));
    let hit = false;
    const mark = (e: Plain): Plain => {
      if (!isMap(e) || e["id"] !== id) return e;
      if (e["status"] !== "proposed") throw new Error(`ALREADY_DECIDED: ${id} is ${String(e["status"])}`);
      hit = true;
      const out: PMap = { ...e, status: decision, decidedBy: decidedByText(src, clock) };
      if (src.kind === "transcribed") out["authorWords"] = src.words;
      return out;
    };
    let next: Plain;
    if (Array.isArray(doc)) next = doc.map((e) => (isMap(e) && Array.isArray(e["attributes"]) ? { ...e, attributes: (e["attributes"] as Plain[]).map(mark) } : mark(e)));
    else if (isMap(doc)) next = { ...doc, entries: list(doc, "entries").map(mark) };
    else continue;
    if (!hit) continue;
    writeYaml(vault, book, f, next, clock);
    return f;
  }
  throw new Error(`UNKNOWN_RECORD: ${id}`);
}

// ---------- new characters ----------

/**
 * Starts a NEW character as a proposal: story/characters/<id>.yaml with a name and a short identity.
 * Nothing in the book changes (no bible file, so no effect on validation or approvals) until the author
 * adopts it. No backstory, trauma or diagnosis is added by default: only what the author described.
 */
export function newCharacter(vault: string, book: VBook, c: { id: string; name: string; summary: string }, clock: () => Date): string {
  if (!/^ch-[a-z0-9-]+$/.test(c.id)) throw new Error("CHARACTER_ID_INVALID: use ch- followed by lower-case letters, digits or hyphens");
  if (book.characters.some((x) => x.id === c.id)) throw new Error(`CHARACTER_EXISTS: ${c.id}`);
  const f = `characters/${c.id}` as StoryFile;
  if (fs.existsSync(path.join(vault, fileRel(book, f)))) throw new Error(`CHARACTER_EXISTS: ${c.id} is already proposed`);
  if (!c.name.trim() || !c.summary.trim()) throw new Error("USAGE: a new character needs a name and a short description");
  const story = loadStory(book);
  const allIds = story.bibles.flatMap((b) => b.entries.map((e) => e.id));
  const id = nextId("BE-", allIds);
  writeYaml(vault, book, f, { format: "fw-bible-1", character: c.id, name: c.name, status: "proposed", depth: "sketch", entries: [{ id, status: "proposed", field: "identity", text: c.summary, origin: "author" }] }, clock);
  validateAfterWrite(book, id);
  return id;
}

/**
 * The author adopts a proposed new character: writes bible/characters/<name>.md from the ACCEPTED
 * identity (and optional public line and pronouns), marks the story file accepted. Refuses if the
 * identity entry is not accepted, so the bible always reflects a decision.
 */
export function adoptCharacter(vault: string, book: VBook, characterId: string, src: DecisionSource, policy: "transcribed-allowed" | "terminal-only", extra: { pronouns?: string; publicLine?: string; aliases?: string[] }, clock: () => Date): string {
  if (src.kind === "transcribed" && policy === "terminal-only") throw new Error("AUTHOR_TERMINAL_REQUIRED: this vault adds characters only from the author's own terminal");
  if (src.kind === "transcribed" && src.words.trim().length < 3) throw new Error("AUTHOR_WORDS_REQUIRED: record the author's own words for this decision");
  const story = loadStory(book);
  const b = story.bibles.find((x) => x.character === characterId);
  if (!b?.newCharacter) throw new Error(`UNKNOWN_RECORD: no proposed new character ${characterId}`);
  if (b.newCharacter.status !== "proposed") throw new Error(`ALREADY_DECIDED: ${characterId} is ${b.newCharacter.status}`);
  const identity = bibleView(story, characterId).filter((e) => e.field === "identity").map((e) => e.text);
  if (!identity.length) throw new Error(`IDENTITY_NOT_ACCEPTED: accept ${characterId}'s identity entry first (fw story decide)`);
  const file = `${characterId.slice(3)}.md`;
  const rel = `${book.rel}/bible/characters/${file}`;
  const fm: Record<string, Plain> = { id: characterId, name: b.newCharacter.name, baseline: identity.join(" ") };
  if (extra.aliases?.length) fm["aliases"] = extra.aliases;
  if (extra.pronouns) fm["pronouns"] = extra.pronouns;
  if (extra.publicLine) fm["public"] = extra.publicLine;
  const body = `---\n${serialiseYaml(fm)}---\nFree author notes. Never parsed by the engine.\n\nAdopted from story/characters/${characterId}.yaml; developing entries stay there.\n`;
  safeWrite(vault, rel, body, { kind: "absent" }, { allowed: [`${book.rel}/bible/characters/`], op: "adopt-character", actor: "assistant", clock });
  const abs = path.join(vault, fileRel(book, `characters/${characterId}` as StoryFile));
  const doc = toPlain(parseYaml(decodeStrict(fs.readFileSync(abs)))) as PMap;
  const decided: PMap = { ...doc, status: "accepted", decidedBy: decidedByText(src, clock) };
  if (src.kind === "transcribed") decided["authorWords"] = src.words;
  writeYaml(vault, book, `characters/${characterId}` as StoryFile, decided, clock);
  return rel;
}

// ---------- prose-review exceptions and false positives ----------

export interface ReviewExceptionRecord { readonly id: string; readonly code: string; readonly reason: string; readonly scene: string | null; readonly match: string | null; readonly falsePositive: boolean; readonly at: string }

export function loadReviewExceptions(book: VBook): ReviewExceptionRecord[] {
  return readSeq(path.join(storyDir(book), "review-exceptions.yaml")).map((m, i) => {
    const w = `review-exceptions[${i}]`;
    return { id: req(m, "id", w), code: req(m, "code", w), reason: req(m, "reason", w), scene: sv(m, "scene"), match: sv(m, "match"), falsePositive: sv(m, "falsePositive") === "yes", at: sv(m, "at") ?? "" };
  });
}

/** Records an author decision to stop showing a review pattern. The reason is required; nothing is silent. */
export function addReviewException(vault: string, book: VBook, e: { code: string; reason: string; scene: string | null; match?: string; falsePositive: boolean }, clock: () => Date): string {
  if (e.reason.trim().length < 3) throw new Error("REASON_REQUIRED: say why this pattern is fine here");
  const cur = readSeq(path.join(storyDir(book), "review-exceptions.yaml"));
  const id = nextId("RX-", cur.map((m) => String(m["id"] ?? "")));
  const rec: PMap = { id, code: e.code, reason: e.reason, falsePositive: e.falsePositive ? "yes" : "no", at: clock().toISOString() };
  if (e.scene) rec["scene"] = e.scene;
  if (e.match) rec["match"] = e.match;
  writeYaml(vault, book, "review-exceptions" as StoryFile, [...cur, rec], clock);
  return id;
}

// ---------- rendering ----------

const STATE_WORDS: Record<string, string> = { knows: "knows", believes: "believes (may be wrong)", suspects: "suspects", doubts: "doubts", misunderstands: "has misunderstood", disbelieves: "was told but does not believe", unaware: "does not know", "knows (record)": "knows" };

export function renderKnowledge(book: VBook, characterId: string, sceneId: string, rows: KnowledgeRow[]): string {
  const name = book.characters.find((c) => c.id === characterId)?.name ?? characterId;
  if (!rows.length) return `${name} at ${sceneId}: nothing recorded yet. (Knowledge comes from accepted knowledge events, state records and scene learns.)`;
  return [`What ${name} knows, believes or suspects at ${sceneId} (accepted records only):`, ...rows.map((r) => `  - ${STATE_WORDS[r.state] ?? r.state}: ${r.content} [${r.via}, ${r.scene}${r.truth === "claimed" ? "; this is only what someone said" : r.truth === "false" ? "; this is not true" : ""}${r.event ? `; ${r.event}` : ""}]`)].join("\n");
}
