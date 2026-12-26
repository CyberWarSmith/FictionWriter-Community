/**
 * Changes an author makes directly to a book's text and shape. Deterministic; no model.
 *
 * - saveScene: the author's own edit of a scene's prose. Refused if the file changed since it was opened.
 *   Earlier text is kept in _fw/history: always before a large cut, otherwise at most every fifteen minutes.
 * - chapters and scenes can be added, renamed and moved. Moving changes only the reading order in book.yaml.
 * - a scene that is taken out is set aside, not deleted: its file is kept in _fw/set-aside and can come back.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { countWords } from "./align.js";
import { loadBook, type VBook, type VScene } from "./load.js";
import { sceneFileWith } from "./reading.js";
import { canonicalProse, decodeStrict, proseHash2, splitFrontmatter } from "./text.js";
import { rawSha, safeWrite } from "./write.js";
import { parseYaml, serialiseYaml, toPlain, type Plain } from "./yaml.js";

type PMap = Record<string, Plain>;
const KEEP_EVERY_MS = 15 * 60_000;
export const shaOf = (bytes: Uint8Array): string => rawSha(bytes);
const abs = (vault: string, rel: string) => path.join(vault, ...rel.split("/"));

/** Finished references and earlier drafts are evidence. Nothing in the program writes to them. */
export function mustBeWorking(b: VBook): void {
  if (b.standing) throw new Error(`BOOK_NOT_WRITABLE: "${b.title}" is kept as ${b.standing === "reference" ? "a finished reference" : "an earlier draft"}, so it is not changed here`);
}
const sceneOf = (b: VBook, id: string): VScene => { const s = b.scenes.find((x) => x.id === id); if (!s) throw new Error(`SCENE_UNKNOWN: ${id} is not in this book`); return s; };

export interface SavedScene { readonly sha: string; readonly hash: string; readonly words: number; readonly kept: string | null; readonly changed: boolean }

function keepEarlier(vault: string, b: VBook, scene: string, bytes: Uint8Array, clock: () => Date): string {
  const stamp = clock().toISOString().replace(/[-:.]/g, "").replace("T", "-").slice(0, 18);
  for (let n = 0; ; n++) {
    const rel = `${b.rel}/_fw/history/EDIT-${stamp}${n ? `-${n}` : ""}-${scene}.before.md`;
    if (fs.existsSync(abs(vault, rel))) continue;
    safeWrite(vault, rel, decodeStrict(bytes), { kind: "absent" }, { allowed: [`${b.rel}/_fw/history/`], op: "keep-before-edit", actor: "engine", clock });
    return rel;
  }
}
function lastKept(b: VBook, scene: string): number {
  const dir = path.join(b.root, "_fw", "history");
  if (!fs.existsSync(dir)) return 0;
  return Math.max(0, ...fs.readdirSync(dir).filter((n) => n.startsWith("EDIT-") && new RegExp(`^EDIT-[0-9]{8}-[0-9]{9}(?:-\\d+)?-${scene}\\.before\\.md$`).test(n)).map((n) => fs.statSync(path.join(dir, n)).mtimeMs));
}

/** Saves the author's own text into one scene, keeping its details, line endings and byte-order mark. */
export function saveScene(vault: string, slug: string, scene: string, body: string, expectSha: string, clock: () => Date, o: { alwaysKeep?: boolean } = {}): SavedScene {
  const b = loadBook(vault, slug);
  mustBeWorking(b);
  const s = sceneOf(b, scene);
  const bytes = fs.readFileSync(abs(vault, s.file));
  if (rawSha(bytes) !== expectSha) throw new Error(`SCENE_CHANGED_ELSEWHERE: ${s.file} was changed by another program since it was opened here; nothing was overwritten`);
  const clean = canonicalProse(body).replace(/^\n+/, "").replace(/\s+$/, "");
  const next = sceneFileWith(bytes, clean === "" ? "" : `${clean}\n`);
  const words = countWords(clean);
  if (rawSha(next) === expectSha) return { sha: expectSha, hash: s.proseHash, words, kept: null, changed: false };
  const before = countWords(s.body);
  const bigCut = before - words > 50 || (before > 0 && words === 0);
  const kept = before > 0 && (o.alwaysKeep || bigCut || clock().getTime() - lastKept(b, scene) > KEEP_EVERY_MS) ? keepEarlier(vault, b, scene, bytes, clock) : null;
  const r = safeWrite(vault, s.file, next, { kind: "sha256", value: expectSha }, { allowed: [`${b.rel}/scenes/`], op: "author-edit", actor: "author", clock });
  return { sha: r.after, hash: proseHash2(clean === "" ? "" : `${clean}\n`), words, kept, changed: true };
}

/** The text kept before a change, by the name `sceneVersions` gives it. */
export function keptText(vault: string, slug: string, scene: string, from: string): string {
  const b = loadBook(vault, slug);
  const m = /^before ([A-Za-z0-9-]+)$/.exec(from);
  const file = m ? path.join(b.root, "_fw", "history", `${m[1]}.before.md`) : "";
  if (!m || !fs.existsSync(file)) throw new Error(`VERSION_UNKNOWN: ${from}`);
  const f = splitFrontmatter(decodeStrict(fs.readFileSync(file)));
  if ((toPlain(parseYaml(f.frontmatter)) as PMap)["id"] !== scene) throw new Error(`VERSION_UNKNOWN: ${from} is not an earlier version of this scene`);
  return f.body;
}

export interface SceneDetails { readonly title?: string; readonly pov?: string; readonly storyDay?: number; readonly purpose?: string; readonly cast?: readonly string[] | null; readonly learns?: readonly string[] }

/** Changes a scene's own details and nothing else. The prose bytes are carried over exactly. */
export function editSceneDetails(vault: string, slug: string, scene: string, d: SceneDetails, clock: () => Date): void {
  const b = loadBook(vault, slug);
  mustBeWorking(b);
  const s = sceneOf(b, scene);
  const bytes = fs.readFileSync(abs(vault, s.file));
  const f = splitFrontmatter(decodeStrict(bytes));
  const m = toPlain(parseYaml(f.frontmatter)) as PMap;
  if (d.title !== undefined) { if (d.title.trim()) m["title"] = d.title.trim(); else delete m["title"]; }
  if (d.pov !== undefined) { if (!b.characters.some((c) => c.id === d.pov)) throw new Error(`UNKNOWN_CHARACTER: ${d.pov}`); m["pov"] = d.pov; }
  if (d.storyDay !== undefined) { if (!Number.isInteger(d.storyDay)) throw new Error("USAGE: the story day is a whole number"); m["storyDay"] = String(d.storyDay); }
  if (d.purpose !== undefined) { if (!d.purpose.trim()) throw new Error("USAGE: say in a few words what the scene is for"); m["purpose"] = d.purpose.trim(); }
  if (d.cast !== undefined) { if (d.cast === null || !d.cast.length) delete m["cast"]; else { for (const c of d.cast) if (!b.characters.some((x) => x.id === c)) throw new Error(`UNKNOWN_CHARACTER: ${c}`); m["cast"] = [...d.cast]; } }
  if (d.learns !== undefined) { for (const l of d.learns) if (!b.facts.some((x) => x.id === l)) throw new Error(`UNKNOWN_FACT: ${l}`); if (d.learns.length) m["learns"] = [...d.learns]; else delete m["learns"]; }
  const crlf = f.head.includes("\r\n");
  const head = `---\n${serialiseYaml(m)}---\n`;
  const next = `${f.hadBom ? "\uFEFF" : ""}${crlf ? head.replace(/\n/g, "\r\n") : head}${f.body}`;
  if (rawSha(next) === rawSha(bytes)) return;
  safeWrite(vault, s.file, next, { kind: "sha256", value: rawSha(bytes) }, { allowed: [`${b.rel}/scenes/`], op: "scene-details", actor: "author", clock });
  const after = loadBook(vault, slug).scenes.find((x) => x.id === scene);
  if (!after || after.proseHash !== s.proseHash) {
    safeWrite(vault, s.file, decodeStrict(bytes), { kind: "sha256", value: rawSha(next) }, { allowed: [`${b.rel}/scenes/`], op: "scene-details-undo", actor: "engine", clock });
    throw new Error("SCENE_DETAILS_INVALID: those details could not be read back, so they were not kept");
  }
}

type Order = { title?: string; scenes: string[] }[];
/** Rewrites book.yaml from its own values, keeping the comments at the top. Refuses a file that changed meanwhile. */
function changeBook(vault: string, slug: string, op: string, clock: () => Date, change: (doc: PMap, order: Order) => Order): void {
  const b = loadBook(vault, slug);
  mustBeWorking(b);
  const rel = `${b.rel}/book.yaml`;
  const bytes = fs.readFileSync(abs(vault, rel));
  const text = decodeStrict(bytes);
  const doc = toPlain(parseYaml(text.replace(/^\uFEFF/, ""))) as PMap;
  const order = ((doc["order"] as PMap[]) ?? []).map((c) => ({ ...(typeof c["title"] === "string" ? { title: c["title"] } : {}), scenes: Array.isArray(c["scenes"]) ? (c["scenes"] as string[]).slice() : [] }));
  const next = change(doc, order);
  const all = next.flatMap((c) => c.scenes);
  if (new Set(all).size !== all.length) throw new Error("ORDER_INVALID: a scene would be listed twice");
  const top = text.split(/\r?\n/).filter((l) => l.startsWith("#")).join("\n");
  safeWrite(vault, rel, `${top ? `${top}\n` : ""}${serialiseYaml({ ...doc, order: next.map((c) => ({ ...(c.title ? { title: c.title } : {}), scenes: c.scenes })) })}`, { kind: "sha256", value: rawSha(bytes) }, { allowed: [`${b.rel}/`], op, actor: "author", clock });
}
const chapterAt = (o: Order, n: number) => { const c = o[n - 1]; if (!c) throw new Error(`CHAPTER_UNKNOWN: ${n} (the book has ${o.length})`); return c; };

export function setBookTitle(vault: string, slug: string, title: string, clock: () => Date): void {
  if (!title.trim()) throw new Error("USAGE: a book needs a title");
  changeBook(vault, slug, "book-title", clock, (doc, o) => { doc["title"] = title.trim(); return o; });
}
export function addChapter(vault: string, slug: string, title: string, after: number | null, clock: () => Date): number {
  let at = 0;
  changeBook(vault, slug, "add-chapter", clock, (_d, o) => { at = after === null ? o.length : after; if (at < 0 || at > o.length) throw new Error(`CHAPTER_UNKNOWN: ${after}`); o.splice(at, 0, { ...(title.trim() ? { title: title.trim() } : {}), scenes: [] }); return o; });
  return at + 1;
}
export function renameChapter(vault: string, slug: string, chapter: number, title: string, clock: () => Date): void {
  changeBook(vault, slug, "rename-chapter", clock, (_d, o) => { const c = chapterAt(o, chapter); if (title.trim()) c.title = title.trim(); else delete c.title; return o; });
}
export function moveChapter(vault: string, slug: string, chapter: number, to: number, clock: () => Date): void {
  changeBook(vault, slug, "move-chapter", clock, (_d, o) => { const c = chapterAt(o, chapter); chapterAt(o, to); o.splice(chapter - 1, 1); o.splice(to - 1, 0, c); return o; });
}
/** Only an empty chapter can be removed, so no scene can disappear with it. */
export function removeEmptyChapter(vault: string, slug: string, chapter: number, clock: () => Date): void {
  changeBook(vault, slug, "remove-chapter", clock, (_d, o) => { if (chapterAt(o, chapter).scenes.length) throw new Error("CHAPTER_NOT_EMPTY: move its scenes first"); if (o.length === 1) throw new Error("CHAPTER_LAST: a book keeps at least one chapter"); o.splice(chapter - 1, 1); return o; });
}
/** `position` counts from 1 within the chapter; one past the end puts the scene last. */
export function moveScene(vault: string, slug: string, scene: string, chapter: number, position: number, clock: () => Date): void {
  changeBook(vault, slug, "move-scene", clock, (_d, o) => {
    const from = o.find((c) => c.scenes.includes(scene));
    if (!from) throw new Error(`SCENE_UNKNOWN: ${scene}`);
    const to = chapterAt(o, chapter);
    from.scenes.splice(from.scenes.indexOf(scene), 1);
    to.scenes.splice(Math.max(0, Math.min(to.scenes.length, position - 1)), 0, scene);
    return o;
  });
}

const asideDir = (b: VBook) => `${b.rel}/_fw/set-aside`;
/** Takes a scene out of the book and keeps it. The copy is written and checked before anything is taken away. */
export function setSceneAside(vault: string, slug: string, scene: string, clock: () => Date): string {
  const b = loadBook(vault, slug);
  mustBeWorking(b);
  const s = sceneOf(b, scene);
  const bytes = fs.readFileSync(abs(vault, s.file));
  let rel = `${asideDir(b)}/${scene}.md`;
  for (let n = 2; fs.existsSync(abs(vault, rel)); n++) rel = `${asideDir(b)}/${scene}--${n}.md`;
  safeWrite(vault, rel, decodeStrict(bytes), { kind: "absent" }, { allowed: [`${asideDir(b)}/`], op: "set-aside", actor: "author", clock });
  if (rawSha(fs.readFileSync(abs(vault, rel))) !== rawSha(bytes)) throw new Error("SET_ASIDE_FAILED: the kept copy is not the same; the scene is still in the book");
  changeBook(vault, slug, "set-aside", clock, (_d, o) => { for (const c of o) c.scenes = c.scenes.filter((x) => x !== scene); return o; });
  if (rawSha(fs.readFileSync(abs(vault, s.file))) === rawSha(bytes)) fs.unlinkSync(abs(vault, s.file));
  return rel;
}
export function listAside(vault: string, slug: string): { key: string; id: string; title: string | null; words: number; opening: string }[] {
  const b = loadBook(vault, slug);
  const dir = abs(vault, asideDir(b));
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).filter((n) => n.endsWith(".md")).sort().map((n) => {
    const f = splitFrontmatter(decodeStrict(fs.readFileSync(path.join(dir, n))));
    const m = toPlain(parseYaml(f.frontmatter)) as PMap;
    return { key: n.slice(0, -3), id: String(m["id"] ?? ""), title: typeof m["title"] === "string" ? m["title"] : null, words: countWords(f.body), opening: f.body.trim().slice(0, 160) };
  });
}
/** Puts a scene back at the end of a chapter. The kept copy stays where it is. */
export function bringSceneBack(vault: string, slug: string, key: string, chapter: number, clock: () => Date): string {
  const b = loadBook(vault, slug);
  mustBeWorking(b);
  const it = listAside(vault, slug).find((x) => x.key === key);
  if (!it) throw new Error(`SCENE_UNKNOWN: ${key} is not among the scenes set aside`);
  if (b.allScenes.some((s) => s.id === it.id)) throw new Error("SCENE_EXISTS: that scene is already in the book");
  if (!b.chapters[chapter - 1]) throw new Error(`CHAPTER_UNKNOWN: ${chapter}`);
  const rel = `${b.rel}/scenes/${String(chapter).padStart(2, "0")}-returned/${it.id.slice(3)}.md`;
  safeWrite(vault, rel, decodeStrict(fs.readFileSync(abs(vault, `${asideDir(b)}/${key}.md`))), { kind: "absent" }, { allowed: [`${b.rel}/scenes/`], op: "bring-back", actor: "author", clock });
  changeBook(vault, slug, "bring-back", clock, (_d, o) => { chapterAt(o, chapter).scenes.push(it.id); return o; });
  return it.id;
}

export interface CharacterDetails { readonly name?: string; readonly baseline?: string; readonly voice?: string; readonly public?: string; readonly pronouns?: string; readonly aliases?: readonly string[] }
/** The author's own change to a character's page. The free notes under the details are carried over exactly. */
export function editCharacter(vault: string, slug: string, id: string, d: CharacterDetails, clock: () => Date): void {
  const b = loadBook(vault, slug);
  mustBeWorking(b);
  const c = b.characters.find((x) => x.id === id);
  if (!c) throw new Error(`UNKNOWN_CHARACTER: ${id}`);
  const bytes = fs.readFileSync(abs(vault, c.file));
  const f = splitFrontmatter(decodeStrict(bytes));
  const m = toPlain(parseYaml(f.frontmatter)) as PMap;
  for (const k of ["name", "baseline"] as const) if (d[k] !== undefined) { if (!d[k]!.trim()) throw new Error("USAGE: a character needs a name and a short description"); m[k] = d[k]!.trim(); }
  for (const k of ["voice", "public", "pronouns"] as const) if (d[k] !== undefined) { if (d[k]!.trim()) m[k] = d[k]!.trim(); else delete m[k]; }
  if (d.aliases !== undefined) { const a = d.aliases.map((x) => x.trim()).filter(Boolean); if (a.length) m["aliases"] = a; else delete m["aliases"]; }
  const head = `---\n${serialiseYaml(m)}---\n`;
  const next = `${f.hadBom ? "\uFEFF" : ""}${f.head.includes("\r\n") ? head.replace(/\n/g, "\r\n") : head}${f.body}`;
  if (rawSha(next) !== rawSha(bytes)) safeWrite(vault, c.file, next, { kind: "sha256", value: rawSha(bytes) }, { allowed: [`${b.rel}/bible/characters/`], op: "edit-character", actor: "author", clock });
}
