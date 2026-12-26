/**
 * Starting a new vault, book and planned scene. Deterministic.
 *
 * - initVault: only into an EMPTY folder (never over existing material). Writes the vault marker and a
 *   minimal author profile, and a START-HERE note for the author.
 * - newBook: a book with no scenes yet. Nothing about plot, structure or genre is assumed.
 * - addScene: a PLANNED scene file with no prose, appended to a chapter of the reading order. A plan is
 *   not permission to draft; drafting still needs `fw authorise`.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { serialiseYaml, parseYaml, toPlain, type Plain } from "./yaml.js";
import { decodeStrict } from "./text.js";
import { safeWrite, rawSha } from "./write.js";
import { GENRE_UNSPECIFIED, listBooks, loadBook } from "./load.js";

const ID = /^[a-z0-9][a-z0-9-]{1,40}$/;

export function initVault(dir: string, o: { authorId: string; authorName: string; vaultName: string }): string[] {
  if (!/^au-[a-z0-9-]+$/.test(o.authorId)) throw new Error("AUTHOR_ID_INVALID: use au- followed by lower-case letters, digits or hyphens");
  if (fs.existsSync(dir) && fs.readdirSync(dir).length > 0) throw new Error("VAULT_DIR_NOT_EMPTY: choose a new, empty folder; nothing was written");
  fs.mkdirSync(path.join(dir, ".fictionwriter"), { recursive: true });
  fs.mkdirSync(path.join(dir, "author"), { recursive: true });
  fs.mkdirSync(path.join(dir, "books"), { recursive: true });
  const files: [string, string][] = [
    [".fictionwriter/vault.yaml", `# FictionWriter vault marker.\n${serialiseYaml({ format: "fw-vault-1", author: o.authorId, name: o.vaultName })}`],
    ["author/profile.yaml", `# This vault's author. Preferences live in author/style/ and start empty.\n${serialiseYaml({ format: "fw-author-1", id: o.authorId, name: o.authorName })}`],
    ["START-HERE.md", "# Your FictionWriter vault\n\nThis folder holds your books. You can open it in Obsidian or any editor.\n\nTalk to the assistant in ordinary language: \"Let's develop a new book\", \"I have an idea for a character\", \"Write the scene\" (once you have said which scene and how), \"What remains unresolved?\".\n\nNothing the assistant suggests becomes part of your book until you decide. Approving the book and accepting canon happen only in your own terminal.\n"],
  ];
  for (const [rel, body] of files) fs.writeFileSync(path.join(dir, ...rel.split("/")), body, { flag: "wx" });
  return files.map((f) => f[0]);
}

export function newBlankBook(vault: string, o: { slug: string; title: string; id?: string; genre?: string; chapters?: string[]; profile?: "romance-0.1" | "fiction-1" }, clock: () => Date): string {
  if (!ID.test(o.slug)) throw new Error("BOOK_SLUG_INVALID: lower-case letters, digits and hyphens");
  if (listBooks(vault).some((b) => b.slug === o.slug)) throw new Error(`BOOK_EXISTS: ${o.slug}`);
  if (!o.title.trim()) throw new Error("USAGE: a book needs a title");
  const order = (o.chapters?.length ? o.chapters : ["Chapter 1"]).map((t) => ({ title: t, scenes: [] as string[] }));
  const rel = `books/${o.slug}/book.yaml`;
  const body = `# ${o.title}. Reading order is the order list.\n${serialiseYaml({ format: "fw-book-1", id: o.id ?? `bk-${o.slug}`, title: o.title, ...(o.genre ? { genre: o.genre } : {}), profile: o.profile ?? "romance-0.1", order: order.map((c) => ({ title: c.title, scenes: [] })), retired: [] })}`;
  safeWrite(vault, rel, body, { kind: "absent" }, { allowed: [`books/${o.slug}/`], op: "new-book", actor: "assistant", clock });
  return rel;
}

/** Records or changes a book's genre, or the choice not to give one. The rest of book.yaml keeps its values and its comments at the top. */
export function setGenre(vault: string, slug: string, genre: string, clock: () => Date): void {
  if (!/^[a-z0-9-]+$/.test(genre)) throw new Error(`USAGE: a genre is one word in lower case, such as romance, or ${GENRE_UNSPECIFIED}`);
  const abs = path.join(vault, "books", slug, "book.yaml");
  const bytes = fs.readFileSync(abs);
  const text = decodeStrict(bytes);
  const line = /^genre:[^\r\n]*/m;
  const next = line.test(text) ? text.replace(line, `genre: ${genre}`) : text.replace(/^(title:[^\r\n]*)(\r?\n)/m, `$1$2genre: ${genre}$2`);
  if (next === text && !line.test(text)) throw new Error("BOOK_INVALID: book.yaml has no title line to put the genre after; nothing was changed");
  safeWrite(vault, `books/${slug}/book.yaml`, next, { kind: "sha256", value: rawSha(bytes) }, { allowed: [`books/${slug}/`], op: "set-genre", actor: "assistant", clock });
}

export function addScene(vault: string, slug: string, s: { id: string; title: string; pov: string; storyDay: number; purpose: string; chapter: number }, clock: () => Date): string {
  const book = loadBook(vault, slug);
  if (!/^sc-[a-z0-9-]+$/.test(s.id)) throw new Error("SCENE_ID_INVALID: use sc- followed by lower-case letters, digits or hyphens");
  if (book.scenes.some((x) => x.id === s.id) || book.chapters.some((c) => c.scenes.includes(s.id))) throw new Error(`SCENE_EXISTS: ${s.id}`);
  if (!book.characters.some((c) => c.id === s.pov)) throw new Error(`UNKNOWN_CHARACTER: ${s.pov} (adopt the character first)`);
  const bookAbs = path.join(vault, "books", slug, "book.yaml");
  const doc = toPlain(parseYaml(decodeStrict(fs.readFileSync(bookAbs)))) as Record<string, Plain>;
  const order = (doc["order"] as Record<string, Plain>[]).map((c) => ({ ...c }));
  const ch = order[s.chapter - 1];
  if (!ch) throw new Error(`CHAPTER_UNKNOWN: ${s.chapter} (the book has ${order.length})`);
  const n = book.scenes.length + 1;
  const folder = `${String(s.chapter).padStart(2, "0")}-${String(ch["title"] ?? "chapter").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "chapter"}`;
  const file = `${String(n * 10).padStart(3, "0")}-${s.id.slice(3)}.md`;
  const sceneRel = `books/${slug}/scenes/${folder}/${file}`;
  const fm = serialiseYaml({ id: s.id, title: s.title, pov: s.pov, storyDay: String(s.storyDay), purpose: s.purpose });
  safeWrite(vault, sceneRel, `---\n${fm}---\n`, { kind: "absent" }, { allowed: [`books/${slug}/scenes/`], op: "new-scene", actor: "assistant", clock });
  order[s.chapter - 1] = { ...ch, scenes: [...((ch["scenes"] as string[]) ?? []), s.id] };
  const header = decodeStrict(fs.readFileSync(bookAbs)).split("\n").filter((l) => l.startsWith("#")).join("\n");
  safeWrite(vault, `books/${slug}/book.yaml`, `${header ? `${header}\n` : ""}${serialiseYaml({ ...doc, order })}`, { kind: "sha256", value: rawSha(fs.readFileSync(bookAbs)) }, { allowed: [`books/${slug}/`], op: "new-scene", actor: "assistant", clock });
  return sceneRel;
}
