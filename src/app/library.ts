/**
 * What an author can do with a library, in one place. The window, the MCP server and the tests all use these
 * operations, so no rule lives in the window. Everything is checked and saved by the same engine the command line
 * uses. No AI is needed for any of it.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { countWords } from "../adapters/vault/align.js";
import { listProposals } from "../adapters/vault/authoring.js";
import { checkBook } from "../adapters/vault/check.js";
import { resume } from "../adapters/vault/continuity.js";
import { listDrafts, sceneVersions, viewDraft, workingDraft } from "../adapters/vault/drafts.js";
import { explainStoryFinding, explainVaultFinding } from "../adapters/vault/explain-findings.js";
import { convert, splitManuscript, visible } from "../adapters/vault/importer.js";
import { derive, listBooks, loadBook, readMarker, type VBook, type VScene } from "../adapters/vault/load.js";
import { loadPlan } from "../adapters/vault/planning.js";
import { readingStatus } from "../adapters/vault/reading.js";
import { addScene, initVault, newBlankBook } from "../adapters/vault/setup.js";
import { loadStory, storyFindings } from "../adapters/vault/story.js";
import { keptText, listAside } from "../adapters/vault/structure.js";
import { loadUniverse } from "../adapters/vault/universe.js";
import { rawSha, readJournal, safeWrite } from "../adapters/vault/write.js";
import { resourceRoot } from "../workflows/library.js";
import { serialiseYaml, type Plain } from "../adapters/vault/yaml.js";
import { explainAll } from "../explain/explain.js";
import { docxToMarkdown, manuscriptDocx, type ManuscriptPart } from "../formats/docx.js";

export type Clock = () => Date;
export const slugify = (t: string, max = 32): string => t.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/['’]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, max).replace(/-+$/, "");
/** A short name for a file or record that the author never has to see or choose. */
export function freshId(title: string, fallback: string, taken: (id: string) => boolean): string {
  let base = slugify(title);
  if (base.length < 2) base = fallback;
  if (!taken(base)) return base;
  for (let n = 2; ; n++) if (!taken(`${base}-${n}`)) return `${base}-${n}`;
}

// ---------- libraries ----------

/** Windows puts quotation marks round an address when it is copied from File Explorer. */
export const unquote = (t: string): string => t.trim().replace(/^"(.*)"$/, "$1").trim();

export const SYNC_WORDS = /^(onedrive|dropbox|google drive|googledrive|icloud ?drive|box|nextcloud|syncthing)/i;
export interface Place { readonly path: string; readonly state: "new" | "empty" | "library" | "other"; readonly synced: boolean; readonly problem: string | null }
/** Where the program itself is: the folder with all its versions, or the folder it runs from. */
const HERE = resourceRoot(), PROGRAM = path.basename(path.dirname(path.dirname(HERE))) === "versions" ? path.dirname(path.dirname(path.dirname(HERE))) : HERE;
export const inProgram = (p: string): boolean => { const r = path.relative(PROGRAM, p); return !r.startsWith("..") && !path.isAbsolute(r); };
export function lookAt(given: string): Place {
  const dir = unquote(given);
  if (!dir.trim() || !path.isAbsolute(dir.trim())) return { path: dir, state: "other", synced: false, problem: "Give the whole address of a folder, such as D:\\Writing\\My Library" };
  let p = path.resolve(dir.trim());
  try { if (fs.existsSync(p)) p = fs.realpathSync.native(p); } catch { /* reported below */ }
  const synced = p.split(path.sep).some((s) => SYNC_WORDS.test(s));
  // An update or a removal of the program must never meet somebody's books.
  if (inProgram(p) && !fs.existsSync(path.join(p, ".fictionwriter", "vault.yaml"))) return { path: p, state: "other", synced, problem: "That folder belongs to the program and is removed with it. Choose a folder somewhere else" };
  if (!fs.existsSync(p)) return { path: p, state: "new", synced, problem: null };
  if (!fs.statSync(p).isDirectory()) return { path: p, state: "other", synced, problem: "That is a file, not a folder" };
  if (fs.existsSync(path.join(p, ".fictionwriter", "vault.yaml"))) { try { readMarker(p); return { path: p, state: "library", synced, problem: null }; } catch (e) { return { path: p, state: "other", synced, problem: /^format:\s*["']?fw-vault-(?!1\b)\d+/m.test(fs.readFileSync(path.join(p, ".fictionwriter", "vault.yaml"), "utf8")) ? "This library was made by a newer version of FictionWriter. Nothing in it was changed. Install the newer version to open it, or restore a backup that you made before" : `This library cannot be opened: ${e instanceof Error ? e.message : ""}` }; } }
  return fs.readdirSync(p).length ? { path: p, state: "other", synced, problem: "That folder already holds other files. Choose a new or empty folder, so that nothing gets mixed up" } : { path: p, state: "empty", synced, problem: null };
}
export function createLibrary(dir: string, authorName: string, libraryName: string): string {
  const at = lookAt(dir);
  if (at.problem) throw new Error(`FOLDER_NOT_USABLE: ${at.problem}`);
  if (at.state === "library") throw new Error("FOLDER_NOT_USABLE: there is already a library there. Open it instead");
  const name = authorName.trim() || "Author";
  initVault(at.path, { authorId: `au-${slugify(name) || "author"}`, authorName: name, vaultName: libraryName.trim() || "My library" });
  fs.writeFileSync(path.join(at.path, "START-HERE.md"), "# Your FictionWriter library\n\nThis folder holds your books, as ordinary text files. You can read them in any editor, with or without FictionWriter.\n\n- `books` holds each book: its scenes, characters and records.\n- `series` holds each universe that several books share.\n- `author` holds your writing preferences.\n\nTo keep your writing safe, use Backup in FictionWriter. Uninstalling FictionWriter does not touch this folder.\n");
  return fs.realpathSync.native(at.path);
}

export interface BookCard { slug: string; title: string; words: number; scenes: number; written: number; chapters: number; genre: string | null; universe: string | null; standing: string | null; problem: string | null; changed: string | null }
export function overview(vault: string) {
  const m = readMarker(vault);
  const books = listBooks(vault).map((x): BookCard => {
    try {
      const b = loadBook(vault, x.slug);
      const written = b.scenes.filter((s) => s.body.trim());
      const changed = Math.max(0, ...b.scenes.map((s) => fs.statSync(path.join(vault, s.file)).mtimeMs));
      return { slug: x.slug, title: b.title, words: written.reduce((n, s) => n + countWords(s.body), 0), scenes: b.scenes.length, written: written.length, chapters: b.chapters.length, genre: b.genreState === "set" ? b.genre : null, universe: b.series, standing: b.standing, problem: null, changed: changed ? new Date(changed).toISOString() : null };
    } catch (e) { return { slug: x.slug, title: x.title, words: 0, scenes: 0, written: 0, chapters: 0, genre: null, universe: null, standing: null, problem: e instanceof Error ? e.message : "cannot be read", changed: null }; }
  });
  return { name: m.name, path: vault, books, universes: listUniverses(vault), interrupted: readJournal(vault).filter((j) => j.status === "started").length };
}
export function listUniverses(vault: string): { id: string; title: string; books: string[]; characters: number; problem: string | null }[] {
  const dir = path.join(vault, "series");
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).filter((n) => fs.existsSync(path.join(dir, n, "series.yaml"))).sort().map((id) => {
    try { const u = loadUniverse(vault, id); return { id, title: u.title, books: u.books.map((b) => b.book), characters: u.characters.length, problem: u.problems[0] ?? null }; }
    catch (e) { return { id, title: id, books: [], characters: 0, problem: e instanceof Error ? e.message : "cannot be read" }; }
  });
}

// ---------- books ----------

/** Stands in for a viewpoint until the author chooses one. It is not a person in the story. */
export const STAND_IN = "ch-unspecified";
const STAND_IN_FILE = `---\n${serialiseYaml({ id: STAND_IN, name: "Viewpoint not chosen", baseline: "Stands in until you choose whose viewpoint a scene has. Not a person in the story." })}---\n`;
export const isStandIn = (id: string) => id === STAND_IN;
export const people = (b: VBook) => b.characters.filter((c) => !isStandIn(c.id));

export function createBook(vault: string, o: { title: string; genre?: string | undefined; firstChapter?: string | undefined }, clock: Clock): string {
  if (!o.title.trim()) throw new Error("USAGE: give the book a title. You can change it later");
  const slug = freshId(o.title, "book", (x) => fs.existsSync(path.join(vault, "books", x)));
  newBlankBook(vault, { slug, title: o.title.trim(), genre: slugify(o.genre ?? "") || "unspecified", chapters: [o.firstChapter?.trim() || "Chapter one"], profile: "fiction-1" }, clock);
  safeWrite(vault, `books/${slug}/bible/characters/unspecified.md`, STAND_IN_FILE, { kind: "absent" }, { allowed: [`books/${slug}/`], op: "new-book", actor: "engine", clock });
  return slug;
}

export function createScene(vault: string, slug: string, o: { title?: string | undefined; chapter: number; pov?: string | undefined; storyDay?: number | undefined; purpose?: string | undefined }, clock: Clock): string {
  const b = loadBook(vault, slug);
  if (b.standing) throw new Error("BOOK_NOT_WRITABLE: this book is kept for reference and is not changed");
  const taken = new Set([...b.allScenes.map((s) => s.id), ...b.retired, ...listAside(vault, slug).map((a) => a.id)]);
  const id = `sc-${freshId(o.title ?? "", "scene", (x) => taken.has(`sc-${x}`))}`;
  const pov = o.pov || (b.characters.some((c) => c.id === STAND_IN) ? STAND_IN : b.characters[0]?.id);
  if (!pov) { safeWrite(vault, `${b.rel}/bible/characters/unspecified.md`, STAND_IN_FILE, { kind: "absent" }, { allowed: [`${b.rel}/bible/characters/`], op: "stand-in", actor: "engine", clock }); }
  const day = o.storyDay ?? b.scenes.at(-1)?.storyDay ?? 1;
  addScene(vault, slug, { id, title: o.title?.trim() || "Untitled scene", pov: pov ?? STAND_IN, storyDay: day, purpose: o.purpose?.trim() || "Not decided yet", chapter: o.chapter }, clock);
  return id;
}

export interface ReadFile { readonly title: string; readonly text: string; readonly notes: readonly string[]; readonly chapters: readonly { title: string | null; scenes: number; words: number }[]; readonly words: number; readonly problems: readonly string[] }
export function readManuscript(name: string, bytes: Uint8Array): ReadFile {
  const ext = path.extname(name).toLowerCase(), base = path.basename(name, path.extname(name));
  let text: string, notes: string[] = [], problems: string[] = [], title = base;
  if (ext === ".docx") { const d = docxToMarkdown(bytes); text = d.markdown; notes = [...d.notes]; }
  else if (ext === ".md" || ext === ".markdown" || ext === ".txt") { const c = convert(name, bytes); text = c.working; notes = [...c.notes]; problems = [...c.problems]; title = c.title; }
  else throw new Error(`IMPORT_UNSUPPORTED: ${ext || "this kind of"} file cannot be read. Save it as a Word (.docx), Markdown (.md) or text (.txt) file first`);
  const s = splitManuscript(text, "x");
  return { title, text, notes: [...notes, ...s.notes], problems: [...problems, ...s.problems], words: countWords(text), chapters: s.chapters.map((c) => ({ title: c.title, scenes: c.scenes.length, words: c.scenes.reduce((n, x) => n + x.words, 0) })) };
}

/** Brings a manuscript in as a working book. The file it came from is only read. The text as it arrived is kept beside the book. */
export function importManuscript(vault: string, name: string, bytes: Uint8Array, titleIn: string, clock: Clock): { slug: string; report: ReadFile; scenes: number } {
  const r = readManuscript(name, bytes);
  if (r.problems.length) throw new Error(`IMPORT_REFUSED: ${r.problems[0]}`);
  const title = titleIn.trim() || r.title;
  const slug = freshId(title, "book", (x) => fs.existsSync(path.join(vault, "books", x)));
  const split = splitManuscript(r.text, slug);
  const base = `books/${slug}/`;
  const w = { allowed: [base], op: "import-manuscript", actor: "engine" as const, clock };
  const put = (rel: string, body: string) => safeWrite(vault, `${base}${rel}`, body, { kind: "absent" }, w);
  put("bible/characters/unspecified.md", STAND_IN_FILE);
  put("_fw/import/as-it-arrived.md", r.text);
  let k = 0;
  for (const [i, c] of split.chapters.entries()) for (const s of c.scenes) put(`scenes/${String(i + 1).padStart(2, "0")}/${String(++k * 10).padStart(4, "0")}-${s.id.slice(3)}.md`, `---\n${serialiseYaml({ id: s.id, pov: STAND_IN, storyDay: "1", purpose: "Not decided yet", note: "Brought in from a manuscript. Viewpoint, day and purpose were not recorded." })}---\n${s.body}`);
  put("_fw/import/record.yaml", serialiseYaml({ format: "fw-import-1", file: path.basename(name), sha256: rawSha(bytes), at: clock().toISOString(), words: String(r.words), notes: [...r.notes] }));
  const chapters = split.chapters.map((c) => ({ ...(c.title ? { title: c.title } : {}), scenes: c.scenes.map((s) => s.id) }));
  // The book's own record goes last, so an interrupted import never looks like a finished one.
  put("book.yaml", `# ${title.replace(/[\r\n]/g, " ")}\n${serialiseYaml({ format: "fw-book-1", id: `bk-${slug}`, title, genre: "unspecified", profile: "fiction-1", order: chapters, retired: [] })}`);
  const b = loadBook(vault, slug);
  if (b.scenes.map((s) => visible(s.body)).join("") !== split.chapters.flatMap((c) => c.scenes).map((s) => visible(s.body)).join("")) {
    // The book's own record was written a moment ago by this import. Without it the folder is not a book.
    fs.rmSync(path.join(vault, base, "book.yaml"));
    throw new Error("IMPORT_NOT_VERIFIED: the book does not read back as the file did. Your file is untouched. Please report this");
  }
  return { slug, report: r, scenes: b.scenes.length };
}

const nameOf = (b: VBook, id: string) => (isStandIn(id) ? null : b.characters.find((c) => c.id === id)?.name ?? id);
export const sceneName = (b: VBook, id: string | null): string => { const s = id ? b.allScenes.find((x) => x.id === id) : undefined; if (!s) return id ?? ""; const c = b.chapters.find((x) => x.scenes.includes(id!)); return s.title && s.title !== "Untitled scene" ? s.title : `Chapter ${c?.number ?? "?"}, scene ${(c?.scenes.indexOf(id!) ?? 0) + 1}`; };

export function manuscript(vault: string, slug: string) {
  const b = loadBook(vault, slug);
  const by = new Map(b.scenes.map((s) => [s.id, s]));
  return {
    slug, title: b.title, standing: b.standing, genre: b.genreState === "set" ? b.genre : null, universe: b.series, draft: workingDraft(b).name,
    words: b.scenes.reduce((n, s) => n + countWords(s.body), 0),
    chapters: b.chapters.map((c) => ({ number: c.number, title: c.title, scenes: c.scenes.map((id) => { const s = by.get(id); return s ? { id, name: sceneName(b, id), title: s.title, words: countWords(s.body), pov: nameOf(b, s.pov), day: s.storyDay, reserved: s.handoff?.status === "pending" } : { id, name: "Missing scene", title: null, words: 0, pov: null, day: 0, reserved: false, missing: true }; }) })),
    aside: listAside(vault, slug), people: people(b).map((c) => ({ id: c.id, name: c.name })),
  };
}
export function scene(vault: string, slug: string, id: string) {
  const b = loadBook(vault, slug);
  const s = b.scenes.find((x) => x.id === id);
  if (!s) throw new Error(`SCENE_UNKNOWN: that scene is not in the book now`);
  const i = b.scenes.indexOf(s);
  return {
    id, name: sceneName(b, id), title: s.title, body: s.body.trim(), sha: rawSha(fs.readFileSync(path.join(vault, s.file))), hash: s.proseHash, words: countWords(s.body), pov: isStandIn(s.pov) ? null : s.pov, day: s.storyDay,
    purpose: s.purpose === "Not decided yet" ? "" : s.purpose, cast: s.cast ?? null, present: (derive(b).cast.get(id)?.cast ?? [s.pov]).filter((c) => !isStandIn(c)), learns: s.learns, reserved: s.handoff, standing: b.standing, file: s.file,
    previous: b.scenes[i - 1]?.id ?? null, next: b.scenes[i + 1]?.id ?? null,
  };
}
export function versions(vault: string, slug: string, id: string) {
  return sceneVersions(vault, slug, id).reverse().map((v) => ({ ...v, label: v.from === "now" ? "The scene as it is now" : v.from.startsWith("before ") ? "Kept before a change" : `Draft ${v.from}` }));
}
export function versionText(vault: string, slug: string, id: string, from: string): string {
  if (from === "now") return scene(vault, slug, id).body;
  if (from.startsWith("before ")) return keptText(vault, slug, id, from).trim();
  const d = viewDraft(vault, slug, from.split(" ")[0]!).scenes.find((x) => x.id === id);
  if (!d) throw new Error("VERSION_UNKNOWN: that version cannot be found");
  return d.body.trim();
}

/** Where a book stands, from its own files and nothing else. */
export function home(vault: string, slug: string) {
  const b = loadBook(vault, slug);
  const r = resume(vault, slug);
  const st = loadStory(b), plan = loadPlan(b);
  const written = b.scenes.filter((s) => s.body.trim());
  const last = [...b.scenes].map((s) => ({ s, at: fs.statSync(path.join(vault, s.file)).mtimeMs })).sort((x, y) => y.at - x.at)[0]?.s;
  const nextEmpty = b.scenes.find((s) => !s.body.trim());
  return {
    ...manuscript(vault, slug), written: written.length, scenes: b.scenes.length,
    last: last ? { id: last.id, name: sceneName(b, last.id) } : null, nextEmpty: nextEmpty ? { id: nextEmpty.id, name: sceneName(b, nextEmpty.id) } : null,
    waiting: st.knowledge.filter((x) => x.status === "proposed").length + st.relationships.filter((x) => x.status === "proposed").length + st.world.flatMap((w) => w.attributes).filter((x) => x.status === "proposed").length + st.bibles.flatMap((x) => x.entries).filter((x) => x.status === "proposed").length + plan.entries.filter((e) => e.status === "proposed").length + listProposals(b).filter((p) => p.authorDecision === "pending").length,
    open: plan.entries.filter((e) => e.status === "open").map((e) => e.text), reserved: b.scenes.filter((s) => s.handoff?.status === "pending").map((s) => ({ id: s.id, name: sceneName(b, s.id) })),
    counts: { characters: people(b).length, facts: b.facts.length, timeline: b.timeline.length }, drafts: listDrafts(b).map((d) => ({ id: d.id, name: d.name, at: d.at })), readingCopy: readingStatus(vault, slug).state,
    record: r.sections.map((s) => ({ title: s.title, lines: s.lines.map((l) => tidyLine(b, l.text)), problem: s.problem })),
  };
}
/** Counts and draft numbers as a person would say them. */
const tidyLine = (b: VBook, t: string): string => plainNames(b, t).replace(/\b(\d+) ([a-z]+)\(s\)/g, (_m, n: string, w: string) => `${n} ${w}${n === "1" ? "" : "s"}`).replace(/\bD-\d{4}\b/g, (m) => listDrafts(b).find((d) => d.id === m)?.name ?? "an earlier draft");
/** Replaces the program's own short names with the names the author gave. */
export function plainNames(b: VBook, t: string): string {
  return t.replace(/\b(sc-[a-z0-9-]+)(?: "([^"]*)")?/g, (m, id: string, title?: string) => (b.allScenes.some((s) => s.id === id) ? `"${title && title !== "Untitled scene" ? title : sceneName(b, id)}"` : m)).replace(/\b(ch-[a-z0-9-]+)\b/g, (m) => (isStandIn(m) ? "no chosen viewpoint" : b.characters.find((c) => c.id === m)?.name ?? m)).replace(/\((secret )?(ft-[a-z0-9-]+)\)|\b(ft-[a-z0-9-]+)\b/g, (m, _s, x?: string, y?: string) => { const f = b.facts.find((k) => k.id === (x ?? y)); return f ? (x ? `(${_s ? "a secret: " : ""}${b.characters.find((c) => c.id === f.subject)?.name ?? f.subject}, ${f.key})` : `${b.characters.find((c) => c.id === f.subject)?.name ?? f.subject}, ${f.key}`) : m; });
}

export interface PlainProblem { title: string; why: string; says: string; scene: string | null; level: "problem" | "question" | "note"; options: { label: string; effect: string }[]; quotes: string[] }
/** Everything the program itself can check, in plain words. It needs no AI and judges no writing. */
export function problems(vault: string, slug: string): { items: PlainProblem[]; checked: string } {
  const c = checkBook(vault, slug), b = c.book, story = loadStory(b);
  const items: PlainProblem[] = [];
  const plain = (t: string) => plainNames(b, t);
  // Before a book is finished, a missing approval and an unwritten scene are ordinary, not problems.
  const quiet = new Set(["APPROVAL_NONE", "APPROVAL_MISSING", "TEXT_EMPTY", "PROPOSAL_PENDING", "APPROVAL_SCENE_SET", "APPROVAL_STALE_SCENE", "APPROVAL_STALE_RECORD"]);
  const live = c.report.issues.filter((i) => c.core.some((x) => x.code === i.code && x.pointer === i.path) && !quiet.has(i.code) && !c.core.some((x) => x.code === i.code && x.pointer === i.path && x.motif));
  const ds = explainAll(c.compiled.envelope, live);
  ds.forEach((d, i) => items.push({ title: plain(d.title), why: plain(d.why), says: plain(d.manuscriptNote ?? ""), scene: live[i]!.sceneId, level: live[i]!.severity === "error" ? "problem" : "question", options: d.choices.map((x) => ({ label: plain(x.label), effect: x.changes === "prose" ? "changes the text" : x.changes === "metadata" ? "changes a record" : x.changes === "both" ? "changes the text and a record" : "changes nothing" })), quotes: d.manuscript.map((q) => q.text) }));
  for (const f of c.adapter.filter((x) => !quiet.has(x.code) && x.code !== "MOTIF_INTENTIONAL")) { const p = explainVaultFinding(b, f); items.push({ title: p.title, why: plain(`${p.whyTheyDisagree}.`), says: plain(p.textSays), scene: f.sceneId, level: f.severity === "error" && f.code !== "AUTHOR_REQUIRED_OPEN" ? "problem" : "note", options: [...p.options], quotes: [] }); }
  const found = storyFindings(b, story), bare = found.filter((f) => f.code === "EVIDENCE_MISSING").length;
  // Entering a record without quoting the text is the ordinary way to work, so it is mentioned once.
  if (bare) items.push({ title: `${bare} of your records quote no line of the text`, why: "That is allowed. A quotation only helps you find the place again.", says: "", scene: null, level: "note", options: [], quotes: [] });
  for (const f of found.filter((x) => x.code !== "EVIDENCE_MISSING")) { const p = explainStoryFinding(b, story, f); items.push({ title: p.title, why: plain(p.whyTheyDisagree), says: plain(p.textSays), scene: f.scene, level: p.certainty === "definite" && f.code !== "PROPOSAL_STALE" ? "problem" : "question", options: [...p.options], quotes: [] }); }
  for (const p of [...story.problems, ...loadPlan(b).problems]) items.push({ title: "A record cannot be read", why: p, says: "", scene: null, level: "problem", options: [], quotes: [] });
  return { items: items.sort((x, y) => "pqn".indexOf(x.level[0]!) - "pqn".indexOf(y.level[0]!)), checked: "The program compared the recorded days, facts, knowledge and exact wording. It cannot judge the writing, and it cannot see everything a scene implies." };
}

// ---------- copies to read ----------

export function parts(b: VBook): ManuscriptPart[] {
  const out: ManuscriptPart[] = [{ kind: "title", text: b.title }];
  const text = (s: VScene) => s.body.trim().split(/\n{2,}/).filter((p) => p.trim()).map((p): ManuscriptPart => (/^\s*(?:\*\s*){3}$/.test(p) ? { kind: "break", text: "* * *" } : { kind: "text", text: p.trim() }));
  for (const c of b.chapters) {
    out.push({ kind: "chapter", text: c.title || `Chapter ${c.number}` });
    let any = false;
    for (const id of c.scenes) {
      const s = b.scenes.find((x) => x.id === id);
      if (!s || (!s.body.trim() && !s.handoff)) continue;
      if (any) out.push({ kind: "break", text: "* * *" });
      any = true;
      if (s.handoff?.status === "pending") out.push({ kind: "notice", text: "[A scene the author has still to write belongs here.]" });
      out.push(...text(s));
    }
  }
  return out;
}
export function wordDocument(vault: string, slug: string, clock: Clock): Buffer { const b = loadBook(vault, slug); return manuscriptDocx(parts(b), b.title, clock()); }
export function markdownDocument(vault: string, slug: string): string {
  return `${parts(loadBook(vault, slug)).map((p) => (p.kind === "title" ? `# ${p.text}` : p.kind === "chapter" ? `## ${p.text}` : p.kind === "notice" ? `*${p.text}*` : p.text)).join("\n\n")}\n`;
}

export type Row = Record<string, Plain>;
