/**
 * Series-level records: one continuing cast and world shared by several books. Format fw-universe-1.
 * Deterministic; no model. Nothing here is specific to any one series.
 *
 * Files under series/<id>/ (all optional beside series.yaml and lore.yaml):
 *   books.yaml            the books in story order, and which scenes are flashbacks
 *   characters/<id>.yaml  one file per continuing character: names, entries, and where they appear
 *   relationships.yaml    one row per change, per dimension, per perspective; never assumed to be mutual
 *   truths.yaml           what is so in the story, whoever knows it
 *   knowledge.yaml        who knows, believes, suspects or has worked out what, and from when
 *   decisions.yaml        the author's creative decisions, kept apart from software decisions
 *
 * Time. Every record is "at" a point: <book>@before (between books), <book>@open, <book>/<scene>@before,
 * <book>/<scene>@after or <book>@close. A question is asked at a point, and later records do not exist for it.
 * A record marked historical describes an earlier time: it is true from its point on, but never changes how
 * someone is now. The same goes for anything placed in a scene listed as a flashback.
 *
 * Authority. A record counts only when it is accepted. That happens by the author's decision, or, for a record
 * copied from a source the author designated, when its quotation is really in that source and nothing recorded
 * disagrees. Interpretations, plans and suggestions stay proposals. A disagreement is kept and reported.
 *
 * Separation. Only the folder of the series a book names is ever read. A book's character is the series
 * character only when the author has linked them; the same name is offered as a question, never assumed.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { listBooks, loadBook, readMarker, type VBook } from "./load.js";
import { isReparse } from "./fsguard.js";
import { decodeStrict, sha256 } from "./text.js";
import { rawSha, safeWrite } from "./write.js";
import { parseYaml, serialiseYaml, toPlain, type Plain } from "./yaml.js";
import { authorDecision } from "./reading.js";
import type { DecisionSource } from "./preferences.js";

export const EVIDENCE = ["AUTHOR_RULING", "MANUSCRIPT_CONFIRMED", "WIKI_CONFIRMED", "AUTHOR_ATTESTED", "CONSISTENT_WITH_SOURCE", "INTERPRETATION", "PROPOSED", "REJECTED", "ABANDONED", "SUPERSEDED", "AMBIGUOUS", "REQUIRES_AUTHOR_DECISION"] as const;
export type EvidenceClass = (typeof EVIDENCE)[number];
/** Only these can stand behind an accepted record. */
const SETTLED: readonly EvidenceClass[] = ["AUTHOR_RULING", "MANUSCRIPT_CONFIRMED", "WIKI_CONFIRMED", "AUTHOR_ATTESTED", "CONSISTENT_WITH_SOURCE"];
export const ASPECTS = ["identity", "personality", "history", "physical", "competence", "limitation", "motivation", "value", "speech", "habit", "experience", "occupation", "public", "emotional-state", "physical-state", "circumstances", "objective", "belief", "open-question", "future"] as const;
export type Aspect = (typeof ASPECTS)[number];
/** How someone is at the moment. The latest one replaces the one before; the rest add up. */
const PASSING: readonly Aspect[] = ["emotional-state", "physical-state", "circumstances", "objective"];
/** What a narrator who is close to one person may use about somebody else. */
const OUTWARD: readonly Aspect[] = ["identity", "personality", "physical", "competence", "speech", "habit", "occupation", "public"];
export const NAME_FORMS = ["name", "former-name", "alias", "nickname", "address"] as const;
export const TIES = ["family", "friendship", "romantic", "professional", "community", "rivalry", "other"] as const;
export const TIE_DIMENSIONS = ["shared-history", "familiarity", "trust", "affection", "attraction", "commitment", "emotional-intimacy", "physical-intimacy", "agreement", "boundary", "obligation", "disclosure", "misunderstanding", "disagreement", "private-humour", "ritual", "expectation", "structure", "status"] as const;
export const KNOWING = ["knows", "believes", "believes-wrongly", "suspects", "unaware"] as const;
export const BASIS = ["direct", "inferred"] as const;

interface Common {
  readonly id: string; readonly status: "proposed" | "accepted" | "rejected"; readonly class: EvidenceClass;
  readonly at: string; readonly until: string | null; readonly historical: boolean;
  readonly source: string | null; readonly quote: string | null; readonly confidence: string | null;
  readonly decidedBy: string | null; readonly authorWords: string | null; readonly supersedes: string | null; readonly note: string | null;
}
export interface NameRow extends Common { readonly form: (typeof NAME_FORMS)[number]; readonly text: string; readonly by: string | null }
export interface EntryRow extends Common { readonly aspect: Aspect; readonly key: string | null; readonly text: string }
export interface SeriesCharacter { readonly id: string; readonly name: string; readonly appearsAs: readonly string[]; readonly names: readonly NameRow[]; readonly entries: readonly EntryRow[] }
export interface TieRow extends Common { readonly members: readonly string[]; readonly kind: (typeof TIES)[number]; readonly dimension: (typeof TIE_DIMENSIONS)[number]; readonly perspective: string; readonly text: string }
export interface TruthRow extends Common { readonly about: string; readonly text: string; readonly planned: boolean }
export interface KnowRow extends Common { readonly holder: string; readonly about: string; readonly state: (typeof KNOWING)[number]; readonly basis: (typeof BASIS)[number]; readonly text: string }
export interface DecisionRow extends Common { readonly subject: string; readonly text: string; readonly reason: string | null }
export interface SeriesBook { readonly book: string; readonly flashbacks: readonly string[] }
export interface Universe {
  readonly id: string; readonly title: string; readonly books: readonly SeriesBook[]; readonly characters: readonly SeriesCharacter[];
  readonly ties: readonly TieRow[]; readonly truths: readonly TruthRow[]; readonly knowledge: readonly KnowRow[]; readonly decisions: readonly DecisionRow[];
  readonly problems: readonly string[];
}

type PMap = Record<string, Plain>;
const isMap = (x: Plain | undefined): x is PMap => typeof x === "object" && x !== null && !Array.isArray(x);
const sv = (m: PMap, k: string): string | null => (typeof m[k] === "string" && m[k] !== "" ? (m[k] as string) : null);
const need = (m: PMap, k: string, w: string): string => { const v = sv(m, k); if (v === null || !v.trim()) throw new Error(`${w}: ${k} is required`); return v; };
const pick = <T extends string>(m: PMap, k: string, w: string, vals: readonly T[], d?: T): T => { const v = sv(m, k) ?? d; if (v === undefined || !(vals as readonly string[]).includes(v)) throw new Error(`${w}: ${k} must be one of ${vals.join(", ")}`); return v as T; };
const strs = (m: PMap, k: string): string[] => (Array.isArray(m[k]) ? (m[k] as Plain[]).filter((x): x is string => typeof x === "string") : []);
const maps = (x: Plain | undefined): PMap[] => (Array.isArray(x) ? x.filter(isMap) : []);
const COMMON = ["id", "status", "class", "at", "until", "historical", "source", "quote", "confidence", "decidedBy", "authorWords", "supersedes", "note"];
const only = (m: PMap, keys: readonly string[], w: string) => { for (const k of Object.keys(m)) if (!keys.includes(k)) throw new Error(`${w}: unknown field ${k}`); };

const ID = /^[a-z0-9][a-z0-9-]{1,60}$/;
export function seriesDir(vault: string, id: string): string {
  if (!ID.test(id)) throw new Error("SERIES_ID_INVALID: lower-case letters, digits and hyphens");
  return path.join(vault, "series", id);
}
function readDoc(abs: string): Plain {
  if (!fs.existsSync(abs)) return [];
  if (isReparse(abs)) throw new Error(`${path.basename(abs)} is a link; it is not read`);
  const raw = decodeStrict(fs.readFileSync(abs));
  return raw.split("\n").every((l) => !l.trim() || l.trim().startsWith("#")) ? [] : toPlain(parseYaml(raw));
}

// ---------- points in time ----------

export class Timeline {
  private readonly scenes = new Map<string, readonly string[]>();
  constructor(private readonly vault: string, readonly books: readonly SeriesBook[]) {}
  private order(book: string): readonly string[] {
    let s = this.scenes.get(book);
    if (!s) { s = listBooks(this.vault).some((b) => b.slug === book) ? loadBook(this.vault, book).chapters.flatMap((c) => c.scenes) : []; this.scenes.set(book, s); }
    return s;
  }
  /** A sortable place, or an error that says what is wrong. Never a guess. */
  place(point: string): readonly [number, number] {
    const m = /^([a-z0-9-]+)(?:\/([a-z0-9-]+))?@(before|open|after|close)$/.exec(point);
    if (!m) throw new Error(`POINT_INVALID: "${point}" (use book@before, book@open, book/scene@before, book/scene@after or book@close)`);
    const n = this.books.findIndex((b) => b.book === m[1]);
    if (n < 0) throw new Error(`POINT_UNKNOWN: ${m[1]} is not one of this series' books`);
    if (!m[2]) { if (m[3] === "after") throw new Error(`POINT_INVALID: "${point}" (a book has @before, @open and @close)`); return [n, m[3] === "before" ? -1 : m[3] === "open" ? 0 : Number.MAX_SAFE_INTEGER]; }
    if (m[3] !== "before" && m[3] !== "after") throw new Error(`POINT_INVALID: "${point}" (a scene has @before and @after)`);
    const i = this.order(m[1]!).indexOf(m[2]);
    if (i < 0) throw new Error(`POINT_UNKNOWN: ${m[2]} is not in the reading order of ${m[1]}`);
    return [n, i * 2 + (m[3] === "before" ? 1 : 2)];
  }
  compare(a: string, b: string): number { const x = this.place(a), y = this.place(b); return x[0] - y[0] || x[1] - y[1]; }
  inFlashback(point: string): boolean { const m = /^([^/@]+)\/([^@]+)@/.exec(point); return !!m && !!this.books.find((b) => b.book === m[1])?.flashbacks.includes(m[2]!); }
}

// ---------- reading ----------

export function loadUniverse(vault: string, id: string): Universe {
  const dir = seriesDir(vault, id);
  const head = readDoc(path.join(dir, "series.yaml"));
  if (!isMap(head)) throw new Error(`SERIES_UNKNOWN: ${id}`);
  if (sv(head, "id") !== id) throw new Error(`SERIES_INVALID: series.yaml says ${sv(head, "id") ?? "nothing"}, but the folder is ${id}`);
  const problems: string[] = [];
  const guard = <T>(w: string, f: () => T): T | null => { try { return f(); } catch (e) { problems.push(`${w}: ${e instanceof Error ? e.message : "invalid"}`); return null; } };
  const books = maps(guard("books.yaml", () => readDoc(path.join(dir, "books.yaml"))) ?? []).flatMap((m, i) => guard(`books[${i}]`, (): SeriesBook => {
    only(m, ["book", "flashbacks"], `books[${i}]`);
    const book = need(m, "book", `books[${i}]`);
    const b = listBooks(vault).some((x) => x.slug === book) ? loadBook(vault, book) : null;
    if (b && b.series !== id) throw new Error(`${book} belongs to ${b.series ?? "no series"}, not ${id}`);
    if (b?.standing === "previous-draft") throw new Error(`${book} is an earlier draft kept for reference; it is not part of the story's history`);
    return { book, flashbacks: strs(m, "flashbacks") };
  }) ?? []);
  if (new Set(books.map((b) => b.book)).size !== books.length) problems.push("books.yaml: a book is listed twice");
  const time = new Timeline(vault, books);
  const common = (m: PMap, w: string): Common => {
    const c: Common = {
      id: need(m, "id", w), status: pick(m, "status", w, ["proposed", "accepted", "rejected"] as const, "proposed"), class: pick(m, "class", w, EVIDENCE, "PROPOSED"),
      at: need(m, "at", w), until: sv(m, "until"), historical: sv(m, "historical") === "yes", source: sv(m, "source"), quote: sv(m, "quote"), confidence: sv(m, "confidence"),
      decidedBy: sv(m, "decidedBy"), authorWords: sv(m, "authorWords"), supersedes: sv(m, "supersedes"), note: sv(m, "note"),
    };
    time.place(c.at);
    if (c.until && time.compare(c.until, c.at) <= 0) throw new Error(`${w}: it ends before it begins`);
    if (c.status === "accepted" && !c.decidedBy) throw new Error(`${w}: accepted without a record of who decided`);
    if (c.status === "accepted" && !SETTLED.includes(c.class)) throw new Error(`${w}: ${c.class} cannot stand as established`);
    return c;
  };
  const rows = <T>(file: string, each: (m: PMap, w: string) => T): T[] => maps(guard(file, () => readDoc(path.join(dir, file))) ?? []).flatMap((m, i) => guard(`${file}[${i}]`, () => each(m, `${file.replace(".yaml", "")}[${i}]`)) ?? []);
  const characters: SeriesCharacter[] = [];
  const cdir = path.join(dir, "characters");
  if (fs.existsSync(cdir) && !isReparse(cdir)) for (const n of fs.readdirSync(cdir).filter((x) => x.endsWith(".yaml")).sort()) {
    const c = guard(n, (): SeriesCharacter => {
      const m = readDoc(path.join(cdir, n));
      if (!isMap(m)) throw new Error("expected a record");
      only(m, ["format", "id", "name", "appearsAs", "names", "entries"], n);
      const cid = need(m, "id", n);
      if (`${cid}.yaml` !== n) throw new Error("the ID must match the file name");
      const names = maps(m["names"]).flatMap((r, i) => guard(`${n}.names[${i}]`, (): NameRow => { const w = `names[${i}]`; only(r, [...COMMON, "form", "text", "by"], w); return { ...common(r, w), form: pick(r, "form", w, NAME_FORMS), text: need(r, "text", w), by: sv(r, "by") }; }) ?? []);
      const entries = maps(m["entries"]).flatMap((r, i) => guard(`${n}.entries[${i}]`, (): EntryRow => { const w = `entries[${i}]`; only(r, [...COMMON, "aspect", "key", "text"], w); return { ...common(r, w), aspect: pick(r, "aspect", w, ASPECTS), key: sv(r, "key"), text: need(r, "text", w) }; }) ?? []);
      return { id: cid, name: need(m, "name", n), appearsAs: strs(m, "appearsAs"), names, entries };
    });
    if (c) characters.push(c);
  }
  const known = new Set(characters.map((c) => c.id));
  const isPerson = (x: string, w: string) => { if (!known.has(x)) throw new Error(`${w}: ${x} is not a character of this series`); };
  const ties = rows("relationships.yaml", (m, w): TieRow => {
    only(m, [...COMMON, "members", "kind", "dimension", "perspective", "text"], w);
    const members = strs(m, "members");
    if (members.length < 2) throw new Error(`${w}: a relationship needs at least two people`);
    members.forEach((x) => isPerson(x, w));
    const perspective = need(m, "perspective", w);
    if (perspective !== "shared" && !members.includes(perspective)) throw new Error(`${w}: perspective is one of the members, or shared`);
    return { ...common(m, w), members, kind: pick(m, "kind", w, TIES, "other"), dimension: pick(m, "dimension", w, TIE_DIMENSIONS), perspective, text: need(m, "text", w) };
  });
  const truths = rows("truths.yaml", (m, w): TruthRow => { only(m, [...COMMON, "about", "text", "planned"], w); return { ...common(m, w), about: need(m, "about", w), text: need(m, "text", w), planned: sv(m, "planned") === "yes" }; });
  const knowledge = rows("knowledge.yaml", (m, w): KnowRow => {
    only(m, [...COMMON, "holder", "about", "state", "basis", "text"], w);
    const holder = need(m, "holder", w);
    if (holder !== "reader" && holder !== "narrator") isPerson(holder, w);
    return { ...common(m, w), holder, about: need(m, "about", w), state: pick(m, "state", w, KNOWING), basis: pick(m, "basis", w, BASIS, "direct"), text: need(m, "text", w) };
  });
  const decisions = rows("decisions.yaml", (m, w): DecisionRow => { only(m, [...COMMON, "subject", "text", "reason"], w); return { ...common(m, w), subject: need(m, "subject", w), text: need(m, "text", w), reason: sv(m, "reason") }; });
  const seen = new Map<string, number>();
  for (const r of [...characters.flatMap((c) => [...c.names, ...c.entries]), ...ties, ...truths, ...knowledge, ...decisions]) seen.set(r.id, (seen.get(r.id) ?? 0) + 1);
  for (const [x, n] of seen) if (n > 1) problems.push(`${x} is used ${n} times`);
  const links = new Map<string, string>();
  for (const c of characters) for (const a of c.appearsAs) { if (links.has(a)) problems.push(`${a} is linked to both ${links.get(a)!} and ${c.id}`); links.set(a, c.id); }
  return { id, title: sv(head, "title") ?? id, books, characters, ties, truths, knowledge, decisions, problems };
}

// ---------- questions ----------

/** Accepted records in force at a point. A later replacement does not reach back: before it, the earlier record still holds. */
function inForce<T extends Common>(rows: readonly T[], time: Timeline, point: string): T[] {
  const begun = rows.filter((r) => r.status === "accepted" && time.compare(r.at, point) <= 0);
  const replaced = new Set(begun.map((r) => r.supersedes).filter(Boolean));
  return begun.filter((r) => !replaced.has(r.id) && (r.until === null || time.compare(r.until, point) > 0)).sort((a, b) => time.compare(a.at, b.at));
}
const lastBy = <T>(rows: readonly T[], key: (r: T) => string): T[] => [...new Map(rows.map((r) => [key(r), r])).values()];

export function characterAt(u: Universe, time: Timeline, id: string, point: string): { character: SeriesCharacter; names: NameRow[]; lasting: EntryRow[]; now: EntryRow[] } {
  const character = u.characters.find((c) => c.id === id);
  if (!character) throw new Error(`CHARACTER_UNKNOWN: ${id} is not a character of ${u.id}`);
  const live = inForce(character.entries, time, point).filter((e) => e.aspect !== "future");
  const now = live.filter((e) => PASSING.includes(e.aspect) && !e.historical && !time.inFlashback(e.at));
  return { character, names: inForce(character.names, time, point), lasting: live.filter((e) => !PASSING.includes(e.aspect) || e.historical), now: lastBy(now, (e) => `${e.aspect}|${e.key ?? ""}`) };
}
export function knowledgeAt(u: Universe, time: Timeline, holder: string, point: string): KnowRow[] {
  return lastBy(inForce(u.knowledge.filter((k) => k.holder === holder), time, point), (k) => k.about);
}
export function truthsAt(u: Universe, time: Timeline, point: string): TruthRow[] { return lastBy(inForce(u.truths.filter((t) => !t.planned), time, point), (t) => t.about); }
/** Every change up to a point, oldest first. `perspective` limits it to what is shared and that person's own side. */
export function tiesAt(u: Universe, time: Timeline, members: readonly string[], point: string, perspective: string | null = null): TieRow[] {
  return inForce(u.ties.filter((t) => members.every((m) => t.members.includes(m)) && (perspective === null || t.perspective === "shared" || t.perspective === perspective)), time, point);
}
/** Who does not know a truth at a point. Suspecting or being wrong is not knowing. */
export function unawareOf(u: Universe, time: Timeline, about: string, people: readonly string[], point: string): string[] {
  return people.filter((p) => !knowledgeAt(u, time, p, point).some((k) => k.about === about && k.state === "knows"));
}

export interface Conflict { readonly a: string; readonly b: string; readonly about: string; readonly texts: readonly [string, string] }
/** Records about the same named point that say different things and that nobody has settled. */
export function conflictsIn(u: Universe, time: Timeline): Conflict[] {
  const groups = new Map<string, Common[] & { text?: string }[]>();
  const put = (k: string, r: Common & { text: string }) => { (groups.get(k) ?? groups.set(k, []).get(k)!).push(r); };
  for (const c of u.characters) for (const e of c.entries) if (e.key && e.aspect !== "future") put(`${c.id}, ${e.aspect}, ${e.key}`, e);
  for (const t of u.truths) if (!t.planned) put(t.about, t);
  const out: Conflict[] = [];
  for (const [about, rows] of groups) {
    const live = (rows as (Common & { text: string })[]).filter((r) => r.status !== "rejected");
    const gone = new Set(live.filter((r) => r.status === "accepted").map((r) => r.supersedes));
    live.filter((r) => !gone.has(r.id)).forEach((a, i, all) => {
      for (const b of all.slice(i + 1)) {
        if (same(a.text, b.text) || a.supersedes === b.id || b.supersedes === a.id) continue;
        const apart = (a.until && time.compare(a.until, b.at) <= 0) || (b.until && time.compare(b.until, a.at) <= 0);
        if (!apart) out.push({ a: a.id, b: b.id, about, texts: [a.text, b.text] });
      }
    });
  }
  return out;
}
const same = (a: string, b: string) => a.trim().toLowerCase().replace(/\s+/g, " ") === b.trim().toLowerCase().replace(/\s+/g, " ");

/** Characters in books of this series who share a name with a series character but are not linked. A question for the author, never an answer. */
export function possibleLinks(vault: string, u: Universe): { book: string; character: string; name: string; candidates: readonly string[] }[] {
  const linked = new Set(u.characters.flatMap((c) => c.appearsAs));
  return u.books.filter((b) => listBooks(vault).some((x) => x.slug === b.book)).flatMap((b) => loadBook(vault, b.book).characters.filter((c) => !linked.has(`${b.book}/${c.id}`)).map((c) => {
    const names = [c.name, ...c.aliases].map((n) => n.toLowerCase());
    return { book: b.book, character: c.id, name: c.name, candidates: u.characters.filter((s) => [s.name, ...s.names.map((n) => n.text)].some((n) => names.includes(n.toLowerCase()))).map((s) => s.id) };
  })).filter((x) => x.candidates.length);
}

// ---------- what one viewer may be given before a scene ----------

export interface SeriesItem { readonly section: string; readonly id: string; readonly text: string; readonly source: string; readonly why: string }
export interface SeriesView { readonly items: readonly SeriesItem[]; readonly withheld: Readonly<Record<string, number>>; readonly problems: readonly string[]; readonly conflicts: readonly string[] }

export function seriesView(vault: string, book: VBook, slug: string, sceneId: string, cast: readonly string[], pov: string, viewer: { kind: "author" | "narrator" | "reader" } | { kind: "character"; id: string }): SeriesView | null {
  if (!book.series || !fs.existsSync(path.join(seriesDir(vault, book.series), "books.yaml"))) return null;
  const u = loadUniverse(vault, book.series);
  if (!u.books.some((b) => b.book === slug)) return { items: [], withheld: {}, problems: [`this book is not in the list of books for ${u.id}, so no series history is used`], conflicts: [] };
  const time = new Timeline(vault, u.books);
  const point = `${slug}/${sceneId}@before`;
  const items: SeriesItem[] = [];
  const withheld: Record<string, number> = {};
  const hold = (k: string, n = 1) => { if (n) withheld[k] = (withheld[k] ?? 0) + n; };
  const src = `series/${u.id}`;
  const linked = (bookChar: string) => u.characters.find((c) => c.appearsAs.includes(`${slug}/${bookChar}`));
  const me = viewer.kind === "character" ? linked(viewer.id) : viewer.kind === "narrator" ? linked(pov) : null;
  const people = cast.map(linked).filter((c): c is SeriesCharacter => !!c);
  if (viewer.kind === "reader") {
    for (const k of knowledgeAt(u, time, "reader", point)) items.push({ section: "What the reader knows from earlier books", id: k.id, text: k.text, source: `${src}/knowledge.yaml`, why: `recorded from ${k.at}` });
    return { items, withheld, problems: u.problems, conflicts: [] };
  }
  const name = (id: string) => u.characters.find((c) => c.id === id)?.name ?? id;
  for (const p of people) {
    const c = characterAt(u, time, p.id, point);
    const own = viewer.kind === "author" || p.id === me?.id;
    const may = (e: EntryRow) => own || (viewer.kind === "narrator" ? OUTWARD.includes(e.aspect) : e.aspect === "public");
    const all = [...c.lasting, ...c.now];
    for (const e of all.filter(may)) items.push({ section: "Series: characters", id: e.id, text: `${p.name}, ${e.aspect}${e.key ? ` (${e.key})` : ""}${e.historical ? ", earlier in life" : ""}: ${e.text}`, source: `${src}/characters/${p.id}.yaml`, why: PASSING.includes(e.aspect) && !e.historical ? `how things stand, from ${e.at}` : `established from ${e.at}` });
    hold("series records private to someone else", all.filter((e) => !may(e)).length);
    for (const n of c.names) {
      const usable = viewer.kind === "author" || n.by === null || n.by === me?.id;
      if (usable) items.push({ section: "Series: names and forms of address", id: n.id, text: `${p.name}: "${n.text}" (${n.form}${n.by ? `, used by ${name(n.by)}` : ""})`, source: `${src}/characters/${p.id}.yaml`, why: `in use from ${n.at}` }); else hold("forms of address others use");
    }
    const futures = p.entries.filter((e) => e.aspect === "future").length + p.entries.filter((e) => e.status === "accepted" && e.aspect !== "future" && time.compare(e.at, point) > 0).length;
    hold("series records from later in the story, or only planned", futures);
  }
  people.forEach((a, i) => { for (const b of people.slice(i + 1)) {
    const rows = tiesAt(u, time, [a.id, b.id], point);
    const mine = rows.filter((r) => viewer.kind === "author" || r.perspective === "shared" ? viewer.kind !== "character" || r.members.includes(me?.id ?? "") : r.perspective === me?.id);
    for (const r of mine) items.push({ section: "Series: relationships so far", id: r.id, text: `${r.members.map(name).join(" and ")}, ${r.dimension} (${r.perspective === "shared" ? "shared" : `${name(r.perspective)}'s side`}): ${r.text}`, source: `${src}/relationships.yaml`, why: `from ${r.at}` });
    hold("another person's side of a relationship", rows.length - mine.length);
  } });
  const holders = viewer.kind === "author" ? people.map((p) => p.id) : me ? [me.id] : [];
  for (const h of holders) for (const k of knowledgeAt(u, time, h, point)) items.push({ section: "Series: what they know", id: k.id, text: `${name(h)} ${{ knows: "knows", believes: "believes", "believes-wrongly": viewer.kind === "character" ? "believes" : "wrongly believes", suspects: "suspects", unaware: "does not know" }[k.state]}${k.basis === "inferred" ? " (worked out, not told)" : ""}: ${k.text}`, source: `${src}/knowledge.yaml`, why: `from ${k.at}` });
  if (viewer.kind !== "character") for (const t of truthsAt(u, time, point)) {
    const not = unawareOf(u, time, t.about, people.map((p) => p.id), point);
    // The narrator is told that a secret exists and who must not show it, not what it is, unless the viewpoint character knows it.
    const open = viewer.kind === "author" || (me && !not.includes(me.id));
    if (open) items.push({ section: "Series: what is true", id: t.id, text: `${t.about}: ${t.text}${not.length ? ` (NOT known to ${not.map(name).join(", ")})` : ""}`, source: `${src}/truths.yaml`, why: `true from ${t.at}` }); else hold("series truths the viewpoint character does not know");
  }
  const conflicts = conflictsIn(u, time).map((c) => `series: ${c.a} and ${c.b} disagree about ${viewer.kind === "author" ? `${c.about}: "${c.texts[0]}" / "${c.texts[1]}"` : "a recorded point"}; you decide`);
  return { items, withheld, problems: u.problems, conflicts: viewer.kind === "character" ? [] : conflicts };
}

// ---------- writing ----------

export type SeriesFile = "relationships" | "truths" | "knowledge" | "decisions" | `characters/${string}`;
const PREFIX: Readonly<Record<string, string>> = { relationships: "SR", truths: "ST", knowledge: "SK", decisions: "SD", characters: "SC" };

/** A list of records as text. */
export function serialiseSeq(rows: readonly PMap[]): string {
  return rows.length ? serialiseYaml({ items: rows }).split("\n").slice(1).map((l) => l.slice(2)).join("\n") : "";
}

const HEAD = "# fw-universe-1. Entries count only when accepted. Edit freely; the tools read this again.\n";
function save(vault: string, series: string, rel: string, value: Plain, clock: () => Date, op: string): void {
  const full = `series/${series}/${rel}`;
  const abs = path.join(seriesDir(vault, series), ...rel.split("/"));
  const body = Array.isArray(value) ? serialiseSeq(maps(value)) : serialiseYaml(value as PMap);
  const old = fs.existsSync(abs) ? fs.readFileSync(abs) : null;
  safeWrite(vault, full, HEAD + body, old ? { kind: "sha256", value: rawSha(old) } : { kind: "absent" }, { allowed: [`series/${series}/`], op, actor: "assistant", clock });
}
const allIds = (u: Universe) => [...u.characters.flatMap((c) => [...c.names, ...c.entries]), ...u.ties, ...u.truths, ...u.knowledge, ...u.decisions].map((r) => r.id);
function freeId(u: Universe, f: SeriesFile): string {
  const p = `${PREFIX[f.split("/")[0]!]}-`;
  const n = allIds(u).filter((x) => x.startsWith(p)).map((x) => Number(x.slice(p.length))).filter(Number.isFinite);
  return `${p}${String((n.length ? Math.max(...n) : 0) + 1).padStart(4, "0")}`;
}
function clean(vault: string, series: string): Universe {
  const u = loadUniverse(vault, series);
  if (u.problems.length) throw new Error(`SERIES_RECORD_INVALID: fix these first: ${u.problems.join("; ")}`);
  return u;
}

export function newSeries(vault: string, id: string, title: string, clock: () => Date): void {
  readMarker(vault);
  if (!title.trim()) throw new Error("USAGE: a series needs a title");
  if (fs.existsSync(path.join(seriesDir(vault, id), "series.yaml"))) throw new Error(`SERIES_EXISTS: ${id}`);
  safeWrite(vault, `series/${id}/series.yaml`, serialiseYaml({ format: "fw-series-1", id, title }), { kind: "absent" }, { allowed: [`series/${id}/`], op: "new-series", actor: "assistant", clock });
  save(vault, id, "books.yaml", [], clock, "new-series");
}

/** Puts a book in the series, last or after a named one. The book must already say which series it belongs to, or say nothing. */
export function addSeriesBook(vault: string, series: string, slug: string, after: string | null, clock: () => Date): void {
  const u = clean(vault, series);
  const b = loadBook(vault, slug);
  if (b.series && b.series !== series) throw new Error(`BOOK_IN_ANOTHER_SERIES: ${slug} belongs to ${b.series}`);
  if (u.books.some((x) => x.book === slug)) throw new Error(`BOOK_ALREADY_LISTED: ${slug}`);
  if (b.standing === "previous-draft") throw new Error(`BOOK_IS_PREVIOUS_DRAFT: ${slug} is kept for reference and is not part of the story's history`);
  const at = after === null ? u.books.length : u.books.findIndex((x) => x.book === after) + 1;
  if (after !== null && at === 0) throw new Error(`BOOK_UNKNOWN: ${after} is not in this series`);
  if (!b.series) {
    const abs = path.join(vault, "books", slug, "book.yaml");
    const bytes = fs.readFileSync(abs);
    const text = decodeStrict(bytes);
    const next = text.replace(/^(title:[^\r\n]*)(\r?\n)/m, `$1$2series: ${series}$2`);
    if (next === text) throw new Error("BOOK_INVALID: book.yaml has no title line; nothing was changed");
    safeWrite(vault, `books/${slug}/book.yaml`, next, { kind: "sha256", value: rawSha(bytes) }, { allowed: [`books/${slug}/`], op: "series-book", actor: "assistant", clock });
  }
  const books = [...u.books];
  books.splice(at, 0, { book: slug, flashbacks: [] });
  save(vault, series, "books.yaml", books.map((x) => ({ book: x.book, ...(x.flashbacks.length ? { flashbacks: x.flashbacks } : {}) })), clock, "series-book");
  clean(vault, series);
}

/** Starts a continuing character: an ID and a name, nothing assumed. */
export function newSeriesCharacter(vault: string, series: string, id: string, name: string, clock: () => Date): void {
  const u = clean(vault, series);
  if (!/^ch-[a-z0-9-]+$/.test(id)) throw new Error("CHARACTER_ID_INVALID: use ch- followed by lower-case letters, digits or hyphens");
  if (u.characters.some((c) => c.id === id)) throw new Error(`CHARACTER_EXISTS: ${id}`);
  if (!name.trim()) throw new Error("USAGE: a character needs a name");
  save(vault, series, `characters/${id}.yaml`, { format: "fw-universe-1", id, name, appearsAs: [], names: [], entries: [] }, clock, "series-character");
}

/** The author says that this book's character is that series character. */
export function linkCharacter(vault: string, series: string, id: string, slug: string, bookChar: string, src: DecisionSource, clock: () => Date): void {
  authorDecision(vault, src, "link a character to the series");
  const u = clean(vault, series);
  if (!u.characters.some((c) => c.id === id)) throw new Error(`CHARACTER_UNKNOWN: ${id}`);
  if (!u.books.some((b) => b.book === slug)) throw new Error(`BOOK_UNKNOWN: ${slug} is not in this series`);
  if (!loadBook(vault, slug).characters.some((c) => c.id === bookChar)) throw new Error(`CHARACTER_UNKNOWN: ${bookChar} in ${slug}`);
  const link = `${slug}/${bookChar}`;
  const taken = u.characters.find((c) => c.appearsAs.includes(link));
  if (taken) throw new Error(`ALREADY_LINKED: ${link} is ${taken.id}`);
  change(vault, series, `characters/${id}`, (doc) => ({ ...(doc as PMap), appearsAs: [...strs(doc as PMap, "appearsAs"), link] }), clock, "series-link");
}

function change(vault: string, series: string, f: SeriesFile, how: (doc: Plain) => Plain, clock: () => Date, op: string): void {
  const abs = path.join(seriesDir(vault, series), `${f}.yaml`);
  const before = readDoc(abs);
  const had = fs.existsSync(abs) ? fs.readFileSync(abs) : null;
  save(vault, series, `${f}.yaml`, how(before), clock, op);
  const problems = loadUniverse(vault, series).problems;
  if (!problems.length) return;
  // A record that would make the series invalid is not kept: the earlier text goes back, byte for byte.
  safeWrite(vault, `series/${series}/${f}.yaml`, had ? decodeStrict(had) : HEAD, { kind: "sha256", value: rawSha(fs.readFileSync(abs)) }, { allowed: [`series/${series}/`], op: `${op}-undo`, actor: "engine", clock });
  throw new Error(`SERIES_RECORD_INVALID (not saved): ${problems.join("; ")}`);
}

const add = (f: SeriesFile, row: PMap, list: "names" | "entries") => (doc: Plain): Plain => (f.startsWith("characters/") ? { ...(doc as PMap), [list]: [...maps((doc as PMap)[list]), row] } : [...maps(doc), row]);

/** Adds a proposal. It has no effect until the author accepts it. */
export function proposeSeries(vault: string, series: string, f: SeriesFile, entry: PMap, clock: () => Date): string {
  const u = clean(vault, series);
  if (f.startsWith("characters/") && !u.characters.some((c) => `characters/${c.id}` === f)) throw new Error(`CHARACTER_UNKNOWN: ${f.slice(11)}`);
  const id = freeId(u, f);
  const row: PMap = { id, status: "proposed", ...entry, class: SETTLED.includes(entry["class"] as EvidenceClass) || !entry["class"] ? "PROPOSED" : entry["class"] };
  row["id"] = id; row["status"] = "proposed"; delete row["decidedBy"]; delete row["authorWords"];
  change(vault, series, f, add(f, row, "form" in entry ? "names" : "entries"), clock, "series-propose");
  return id;
}

/** The author accepts or rejects one record. Accepting an interpretation makes it the author's ruling. */
export function decideSeries(vault: string, series: string, id: string, decision: "accepted" | "rejected", src: DecisionSource, clock: () => Date): void {
  const by = authorDecision(vault, src, "settle a series record");
  const u = clean(vault, series);
  const f = fileOf(u, id);
  const mark = (r: PMap): PMap => {
    if (r["id"] !== id) return r;
    if (r["status"] !== "proposed") throw new Error(`ALREADY_DECIDED: ${id} is ${String(r["status"])}`);
    return { ...r, status: decision, class: decision === "accepted" ? "AUTHOR_RULING" : "REJECTED", ...by, decidedBy: by.authorWords ? `assistant-transcribed:${clock().toISOString()}` : by.decidedBy };
  };
  change(vault, series, f, (doc) => (Array.isArray(doc) ? maps(doc).map(mark) : { ...(doc as PMap), names: maps((doc as PMap)["names"]).map(mark), entries: maps((doc as PMap)["entries"]).map(mark) }), clock, "series-decide");
}
function fileOf(u: Universe, id: string): SeriesFile {
  const c = u.characters.find((x) => [...x.names, ...x.entries].some((r) => r.id === id));
  if (c) return `characters/${c.id}`;
  for (const [f, rows] of [["relationships", u.ties], ["truths", u.truths], ["knowledge", u.knowledge], ["decisions", u.decisions]] as const) if (rows.some((r) => r.id === id)) return f;
  throw new Error(`UNKNOWN_RECORD: ${id}`);
}

export interface SourceProof { readonly id: string; readonly role: string; readonly text: string }
const norm = (t: string) => t.replace(/[\u2018\u2019]/g, "'").replace(/[\u201c\u201d]/g, '"').replace(/\s+/g, " ").trim().toLowerCase();
const WIKI_ROLES = ["canon", "character", "relationship", "timeline"];

/**
 * Files a record copied from a source the author designated. It is accepted without asking only when the source
 * is a finished manuscript or an approved reference, the quotation is really in it, and nothing recorded
 * disagrees. Otherwise it is kept as a proposal that says why.
 */
export function fileSourced(vault: string, series: string, f: SeriesFile, entry: PMap, proof: SourceProof, clock: () => Date): { id: string; accepted: boolean; reason: string } {
  const quote = typeof entry["quote"] === "string" ? entry["quote"] : "";
  const cls: EvidenceClass | null = proof.role === "manuscript" ? "MANUSCRIPT_CONFIRMED" : WIKI_ROLES.includes(proof.role) ? "WIKI_CONFIRMED" : null;
  const row = { ...entry, source: proof.id };
  let why = "";
  if (!cls) why = `a ${proof.role} source shows what was planned, tried or said, not what is established`;
  else if (norm(quote).length < 12) why = "it has no quotation long enough to check";
  else if (!norm(proof.text).includes(norm(quote))) why = "its quotation is not in the source";
  else if (entry["aspect"] === "future" || entry["planned"] === "yes") why = "it describes the future";
  else if (entry["class"] !== undefined && entry["class"] !== cls) why = `it is marked ${String(entry["class"])}`;
  const id = proposeSeries(vault, series, f, { ...row, class: cls && !why ? "PROPOSED" : (entry["class"] as string) ?? "REQUIRES_AUTHOR_DECISION" }, clock);
  if (!why) {
    const u = loadUniverse(vault, series);
    const hit = conflictsIn(u, new Timeline(vault, u.books)).find((c) => c.a === id || c.b === id);
    if (hit) why = `it disagrees with ${hit.a === id ? hit.b : hit.a}`;
  }
  const settle = (r: PMap): PMap => (r["id"] !== id ? r : why ? { ...r, note: [r["note"], `Not filed automatically: ${why}`].filter(Boolean).join(" ") } : { ...r, status: "accepted", class: cls!, decidedBy: `source-checked:${proof.id}:${sha256(norm(quote)).slice(0, 12)}` });
  change(vault, series, f, (doc) => (Array.isArray(doc) ? maps(doc).map(settle) : { ...(doc as PMap), names: maps((doc as PMap)["names"]).map(settle), entries: maps((doc as PMap)["entries"]).map(settle) }), clock, "series-source");
  return { id, accepted: !why, reason: why || `its quotation is in ${proof.id}` };
}
