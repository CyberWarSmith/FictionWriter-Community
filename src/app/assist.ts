/**
 * Working with an assistant, whichever one it is, or by copy and paste.
 *
 * prepare() decides what would be sent and shows it. Nothing leaves the program in this step. send() sends exactly
 * that, once. What comes back is kept as a proposal beside the book. Only the author can put it into a scene, and
 * only through the engine's own single-use instruction.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { randomBytes } from "node:crypto";
import { authorise, listScopes, withdrawScope, writeProse, type AuthorPresence } from "../adapters/vault/authoring.js";
import { assembleContext, type ContextPack } from "../adapters/vault/context.js";
import { runEditorial, saveEditorial, type EdFinding } from "../adapters/vault/editorial.js";
import { derive, loadBook, type VBook, type VScene } from "../adapters/vault/load.js";
import { diffParagraphs } from "../adapters/vault/passage.js";
import { paraHash, perceive, renderPerceived } from "../adapters/vault/perception.js";
import { referencesFor } from "../adapters/vault/preferences.js";
import { loadStyle } from "../adapters/vault/style.js";
import { participantInputUnchecked, runTableRead, saveTableRead, type Participant } from "../adapters/vault/tableread.js";
import { paragraphs } from "../adapters/vault/text.js";
import { budget, fingerprint, renderParts, type Budget, type Part } from "../ai/budget.js";
import { EXCHANGE_NOTES, EXCHANGE_PROSE, EXCHANGE_SUGGESTIONS, parseReply, tidyProse, type EdNote, type Reply } from "../ai/exchange.js";
import type { FinishReason, Message, Usage } from "../ai/types.js";
import { COMMON_INSTRUCTIONS, workflow, WORKFLOW_IDS, type WorkflowId } from "../workflows/library.js";
import { home, isStandIn, people, plainNames, sceneName, type Clock } from "./library.js";

export const TASKS = ["companion", "directed", "collaborative", "revision", "review", "continuity", "voice", "table-read"] as const;
export type Task = (typeof TASKS)[number];
export interface Ask {
  readonly task: Task;
  readonly text: string;
  readonly scene?: string | null;
  readonly paragraphs?: readonly [number, number] | null;
  /** For a table read: the one person whose package this is. */
  readonly who?: string | null;
  readonly conversation?: string | null;
  readonly topic?: string | null;
  /** Optional parts the author has chosen to leave out. */
  readonly leaveOut?: readonly string[];
  readonly answerTokens?: number;
}
export interface Prepared {
  readonly ask: Ask; readonly title: string; readonly instructions: string; readonly parts: readonly Part[]; readonly messages: readonly Message[]; readonly budget: Budget;
  readonly fingerprint: string; readonly writes: boolean; readonly notes: readonly string[]; readonly base: string | null;
}

const WORKFLOW: Record<Task, WorkflowId> = { companion: "novel-development", directed: "directed-drafting", collaborative: "collaborative-drafting", revision: "passage-revision", review: "editorial-review", continuity: "continuity-review", voice: "voice-review", "table-read": "character-table-read" };
export const writesProse = (t: Task) => t === "directed" || t === "collaborative" || t === "revision";
const TITLES: Record<Task, string> = { companion: "Writing Companion", directed: "Directed Authoring", collaborative: "Collaborative Authoring", revision: "Revising a passage", review: "Editorial Review", continuity: "Continuity Review", voice: "Voice and style review", "table-read": "Character Table Read" };
const RANK: Readonly<Record<string, [rank: number, essential: boolean, title?: string]>> = {
  "This scene": [3, true], "Scene card": [3, true, "The author's plan for this scene"], "Current prose": [3, true, "The scene as it is now"],
  Facts: [4, true, "Established facts the viewpoint character knows"], "World facts in force": [4, true, "Established facts about the world"], "Characters in this scene": [4, true], "Book development": [4, false, "What the author has decided about the book"], "Series lore": [4, true, "The shared world"],
  "Relationships now": [6, true], "Relationship history": [6, false], "Current character states": [6, true, "How they are at this point"], "Character development": [6, false, "More about the characters"],
  "Timeline so far": [7, false], "Story so far": [7, false], "Open threads and setups": [7, false], "Promises in play": [7, false], "Deliberate motifs": [7, false], Locations: [7, false],
  "Your style guidance": [8, false, "How this author likes to write"], "Author preferences": [8, false, "How this author likes to write (earlier notes)"], "Genre rules": [8, false], "Approaches to avoid": [8, false],
  "Style examples": [9, false], "Approved references": [9, false], "Approved counterexamples": [9, false],
};
const clip = (t: string, words: number) => { const w = t.trim().split(/\s+/); return w.length <= words ? t.trim() : `[...] ${w.slice(-words).join(" ")}`; };
const numbered = (body: string, r: readonly [number, number] | null = null) => paragraphs(body).map((p, i) => `[${i + 1}]${r && i + 1 >= r[0] && i + 1 <= r[1] ? " (TO BE REWRITTEN)" : ""} ${p}`).join("\n\n");

function partsOf(b: VBook, pack: ContextPack, skip: readonly string[] = []): Part[] {
  const by = new Map<string, string[]>();
  for (const i of pack.items) if (i.status !== "proposed" && !skip.includes(i.section) && i.section !== "Your instruction") by.set(i.section, [...(by.get(i.section) ?? []), i.text]);
  return [...by].map(([s, lines]): Part => { const [rank, essential, title] = RANK[s] ?? [s.startsWith("Series") || s.startsWith("Shared") ? 4 : 7, false]; return { id: `s:${s}`, title: title ?? s, rank, essential, included: true, text: plainNames(b, lines.map((l) => `- ${l}`).join("\n")) }; });
}
const part = (id: string, title: string, rank: number, essential: boolean, text: string): Part => ({ id, title, rank, essential, included: true, text });

function scenePart(b: VBook, s: VScene): Part {
  const cast = (derive(b).cast.get(s.id)?.cast ?? [s.pov]).filter((c) => !isStandIn(c)).map((c) => b.characters.find((x) => x.id === c)?.name ?? c);
  const i = b.scenes.indexOf(s);
  return part("scene", "This scene", 3, true, [`${b.title}, ${sceneName(b, s.id)} (scene ${i + 1} of ${b.scenes.length}).`, isStandIn(s.pov) ? "The author has not said whose viewpoint it has." : `Viewpoint: ${b.characters.find((c) => c.id === s.pov)?.name}.`, `Story day ${s.storyDay}.`, cast.length ? `Present: ${cast.join(", ")}.` : "", s.purpose && !/^(Not decided yet|Unspecified)/.test(s.purpose) ? `What it is for: ${s.purpose}` : ""].filter(Boolean).join("\n"));
}

/** Who must not know what. Only facts the viewpoint character already knows are named; anything else is not sent at all. */
function boundaries(b: VBook, s: VScene, pack: ContextPack, notes: string[]): Part[] {
  const known = new Set(pack.items.filter((i) => i.section === "Facts").map((i) => i.id)), lines: string[] = [];
  for (const [cid, ids] of Object.entries(pack.hiddenTruths)) if (cid !== s.pov && !isStandIn(cid)) for (const id of ids.filter((x) => known.has(x))) { const f = b.facts.find((x) => x.id === id)!; lines.push(`- ${b.characters.find((c) => c.id === cid)?.name} does not know this yet, and must not know, say or hint at it: ${plainNames(b, f.subject)}, ${f.key}: ${f.value}`); }
  const held = new Set(Object.values(pack.hiddenTruths).flat().filter((x) => !known.has(x)));
  if (held.size && !isStandIn(s.pov) && pack.viewer !== "author") notes.push(`${held.size} settled fact(s) that the viewpoint character does not know are left out, so that they cannot slip into the scene.`);
  return lines.length ? [part("unknown", "Who does not know what", 5, true, lines.join("\n"))] : [];
}
function referenceText(vault: string, b: VBook, s: VScene): Part[] {
  const cast = derive(b).cast.get(s.id)?.cast ?? [s.pov];
  const refs = referencesFor(loadStyle(vault), { book: path.basename(b.root), characters: cast, genre: b.genre, contexts: [], narrator: true, scene: s.id });
  const read = (f: string | null) => { if (!f) return ""; const abs = path.resolve(vault, f); if (path.relative(vault, abs).startsWith("..") || path.isAbsolute(path.relative(vault, abs)) || !/\.(md|txt)$/i.test(abs) || !fs.existsSync(abs) || fs.lstatSync(abs).isSymbolicLink()) return ""; return fs.readFileSync(abs, "utf8").replace(/^\uFEFF?---\r?\n[\s\S]*?\r?\n---\r?\n/, "").trim(); };
  return refs.positive.map((e, i) => ({ e, t: read(e.file), i })).filter((x) => x.t).slice(0, 3).map(({ e, t, i }) => part(`ref:${e.id}`, `A passage in the author's chosen style, ${i + 1} (for its manner only; do not reuse its events or sentences)`, 9, false, t.split(/\s+/).slice(0, 900).join(" ")));
}

export function prepare(vault: string, slug: string, ask: Ask, limits: { context: number | null; answer: number | null; wanted?: number | null }): Prepared {
  if (!(TASKS as readonly string[]).includes(ask.task)) throw new Error("USAGE: unknown kind of request");
  const b = loadBook(vault, slug), notes: string[] = [];
  const s = ask.scene ? b.scenes.find((x) => x.id === ask.scene) : undefined;
  if (ask.scene && !s) throw new Error("SCENE_UNKNOWN: that scene is not in the book now");
  if (ask.task !== "companion" && !s) throw new Error("SCENE_NEEDED: choose a scene first");
  const text = ask.text.trim();
  const written = !!s?.body.trim();
  if (writesProse(ask.task)) {
    if (b.standing) throw new Error("BOOK_NOT_WRITABLE: this book is kept for reference and is not changed");
    if (text.length < 12) throw new Error("INSTRUCTION_NEEDED: say in a sentence or more what you want in this scene");
    if (s!.handoff?.status === "pending") throw new Error("SCENE_RESERVED: you have kept this scene to write yourself. Release it first if you have changed your mind");
    if (ask.task === "revision" && !ask.paragraphs) throw new Error("PASSAGE_NEEDED: choose the paragraphs to change");
  } else if (ask.task !== "companion" && !written) throw new Error("SCENE_EMPTY: this scene has no text yet, so there is nothing to read");
  if (ask.task === "companion" && !text) throw new Error("USAGE: write something first");
  const range = ask.task === "revision" ? ask.paragraphs! : null;
  if (range && (range[0] < 1 || range[1] < range[0] || range[1] > paragraphs(s!.body).length)) throw new Error("PASSAGE_UNKNOWN: those paragraphs are not in the scene now");
  let parts: Part[] = [];
  if (ask.topic && !(WORKFLOW_IDS as readonly string[]).includes(ask.topic)) throw new Error("USAGE: unknown topic");
  const flow = ask.task === "companion" && (WORKFLOW_IDS as readonly string[]).includes(ask.topic ?? "") ? (ask.topic as WorkflowId) : WORKFLOW[ask.task];
  if (ask.task === "table-read") {
    const who = b.characters.find((c) => c.id === ask.who);
    if (!who || isStandIn(who.id)) throw new Error("PERSON_NEEDED: choose who should read the scene");
    const audit = participantInputUnchecked(vault, slug, s!.id, who.id);
    if (audit.hits.length) throw new Error(`SECRET_WOULD_LEAK: this package would hold ${audit.hits.length} thing(s) that ${who.name} does not know, so it was not made. The words are in text ${who.name} can see or hear; that may itself be a mistake in the scene`);
    const pack = assembleContext(vault, slug, s!.id, { task: "table-read", viewer: { kind: "character", id: who.id }, budget: 40 });
    const view = perceive(b, s!, who.id);
    if (!view.paragraphs.length) throw new Error(`NOT_PRESENT: ${who.name} does not seem to be present in this scene`);
    parts = partsOf(b, pack, ["This scene"]).map((p) => ({ ...p, essential: true, title: p.id === "s:Facts" ? "What you know" : p.title }));
    parts.unshift(part("you", "Who you are", 1, true, `You are ${who.name}.${who.voice ? ` How you talk: ${who.voice}` : ""}`));
    parts.push(part("perceived", "What you see, hear and take part in, paragraph by paragraph", 3, true, view.paragraphs.map((p) => `[${p.index}] ${renderPerceived(b, p, who.id)}`).join("\n\n")));
    if (view.diagnostics.length) notes.push(...view.diagnostics.map((d) => plainNames(b, d)));
  } else if (s) {
    const pack = assembleContext(vault, slug, s.id, { task: writesProse(ask.task) ? "draft" : "review", viewer: { kind: ask.task === "companion" || ask.task === "continuity" ? "author" : "narrator" }, budget: 40, today: new Date() });
    parts = partsOf(b, pack, ["This scene", "Current prose", "Style examples", "Approved references", "Approved counterexamples"]);
    if (pack.viewer === "author") parts = parts.map((p) => (p.id === "s:Facts" ? { ...p, title: "Established facts, including secrets" } : p));
    else if (isStandIn(s.pov)) notes.push("You have not said whose viewpoint this scene has. Settled facts are therefore left out. Choose a viewpoint in the scene's details to include what that person knows.");
    parts.unshift(scenePart(b, s));
    parts.push(...boundaries(b, s, pack, notes));
    if (written) parts.push(part("prose", range ? "The scene as it is now, with the paragraphs to rewrite marked" : "The scene as it is now", 3, true, ask.task === "companion" ? s.body.trim() : numbered(s.body, range)));
    const i = b.scenes.indexOf(s), before = b.scenes[i - 1], after = b.scenes[i + 1];
    if (before?.body.trim() && ask.task !== "voice") parts.push(part("before", "How the scene before it ends", 7, false, clip(before.body, ask.task === "continuity" ? 3000 : 350)));
    if (after?.body.trim() && writesProse(ask.task)) parts.push(part("after", "How the scene after it begins", 7, false, after.body.trim().split(/\s+/).slice(0, 200).join(" ")));
    if (writesProse(ask.task) || ask.task === "voice") parts.push(...referenceText(vault, b, s));
    for (const c of pack.conflicts) notes.push(`Two records disagree: ${plainNames(b, c)}`);
    const om = Object.entries(pack.omitted).filter(([, n]) => n > 0);
    if (om.length) notes.push(`Not everything fitted into the background: ${om.map(([k, n]) => `${n} more under "${k}"`).join(", ")}.`);
  } else {
    const h = home(vault, slug);
    parts.push(part("book", "The book", 3, true, [`Title: ${b.title}.`, `${h.scenes} scene(s) in ${h.chapters.length} chapter(s); ${h.written} written; ${h.words} words.`, ...h.chapters.map((c) => `Chapter ${c.number}${c.title ? ` (${c.title})` : ""}: ${c.scenes.map((x) => `${x.name}${x.words ? "" : " (not written)"}`).join("; ") || "no scenes yet"}`)].join("\n")));
    if (people(b).length) parts.push(part("people", "The characters", 4, true, people(b).map((c) => `- ${c.name}: ${c.baseline}`).join("\n")));
    for (const [i, r] of h.record.filter((x) => ["Your decisions", "Open questions and suggestions waiting for you", "Set up earlier, not paid off yet", "The series up to this point"].includes(x.title)).entries()) if (r.lines.length) parts.push(part(`r${i}`, r.title === "Your decisions" ? "What the author has decided" : r.title === "Open questions and suggestions waiting for you" ? "Open questions and suggestions; none of this is settled" : r.title, 4 + i, i === 0, r.lines.map((l) => `- ${l}`).join("\n")));
    const plans = b.scenes.filter((x) => !/^(Not decided yet|Unspecified)/.test(x.purpose));
    if (plans.length) parts.push(part("plans", "What each scene is for", 7, false, plans.map((x) => `- ${sceneName(b, x.id)}: ${x.purpose}`).join("\n")));
  }
  const conv = ask.task === "companion" && ask.conversation ? readConversation(vault, slug, ask.conversation) : null;
  const earlier = conv?.turns.filter((t) => t.text.trim()) ?? [];
  if (earlier.length) parts.push(part("history", "Earlier in this conversation", 10, false, earlier.map((t) => `${t.role === "author" ? "Author" : "Assistant"}: ${t.text}`).join("\n\n")));
  const drop = new Set(ask.leaveOut ?? []);
  parts = parts.filter((p) => p.text.trim()).map((p) => ({ ...p, included: p.essential || !drop.has(p.id) }));
  const form = writesProse(ask.task) ? `${EXCHANGE_PROSE}\n\n${EXCHANGE_SUGGESTIONS}` : ask.task === "companion" ? EXCHANGE_SUGGESTIONS : EXCHANGE_NOTES;
  const instructions = `${COMMON_INSTRUCTIONS}\n\n# What you are doing now: ${ask.task === "companion" ? workflow(flow).name : TITLES[ask.task]}\n${workflow(flow).sections.Instructions}\n\n# How to answer\n${form}`;
  const history: Message[] = parts.some((p) => p.id === "history" && p.included) ? earlier.map((t): Message => ({ role: t.role === "author" ? "user" : "assistant", text: t.text })) : [];
  const said = text || { review: "Please review this scene.", continuity: "Please check this scene for contradictions.", voice: "Please compare this scene with how I like to write.", "table-read": "Please read the scene and give your notes." }[ask.task as "review"] || "";
  const background = renderParts(parts.filter((p) => p.id !== "history"));
  const last: Message = { role: "user", text: `# Background from the author's project\n\n${background}\n\n# What the author asks\n${said}${range ? `\n\nRewrite only paragraph${range[0] === range[1] ? ` ${range[0]}` : `s ${range[0]} to ${range[1]}`}. Between the two PROSE lines, give only the new text for ${range[0] === range[1] ? "that paragraph" : "those paragraphs"}, without numbers.` : ""}` };
  const messages = merge([...history, last]);
  const reserve = Math.min(limits.answer ?? Infinity, ask.answerTokens ?? limits.wanted ?? (writesProse(ask.task) ? 8000 : 4000), limits.context ? Math.floor(limits.context / 2) : Infinity);
  const bud = budget(instructions, `${history.map((m) => m.text).join("\n")}\n${said}`, parts.filter((p) => p.id !== "history" || !history.length), limits.context, reserve);
  if (!text && ask.task !== "companion") notes.push("You have not added a question of your own, so a general one is used.");
  return { ask, title: TITLES[ask.task], instructions, parts, messages, budget: bud, writes: writesProse(ask.task), notes, base: s?.proseHash ?? null, fingerprint: fingerprint({ instructions, messages, reserve, base: s?.proseHash ?? null, task: ask.task, paragraphs: range }) };
}
/** Some services accept only alternating speakers that begin with the author. */
function merge(ms: readonly Message[]): Message[] {
  const out: Message[] = [];
  for (const m of ms) { const l = out.at(-1); if (l && l.role === m.role) out[out.length - 1] = { role: m.role, text: `${l.text}\n\n${m.text}` }; else if (out.length || m.role === "user") out.push(m); }
  return out;
}
/** The whole package as one text, to paste into any assistant. */
export function asPrompt(p: Prepared): string {
  return `${p.instructions}\n\n${p.messages.map((m, i) => (i === p.messages.length - 1 ? m.text : `# ${m.role === "user" ? "The author said earlier" : "You answered earlier"}\n${m.text}`)).join("\n\n")}\n`;
}

// ---------- conversations and answers, kept beside the book ----------

export interface Turn {
  readonly id: string; readonly role: "author" | "assistant"; readonly at: string; readonly text: string; readonly task: Task; readonly scene: string | null;
  readonly reply?: Reply; readonly via?: "direct" | "pasted"; readonly model?: string; readonly finish?: FinishReason; readonly usage?: Usage; readonly error?: string;
  /** An empty scope: offered by an outside assistant without an instruction made in the window. */
  readonly draft?: { readonly scope: string; readonly base: string; readonly paragraphs: readonly [number, number] | null; readonly state: "waiting" | "ready" | "used" | "set-aside" };
  readonly filed?: readonly number[]; readonly saved?: string; readonly who?: string;
}
export interface Conversation { readonly format: 1; readonly id: string; readonly title: string; readonly task: Task; readonly scene: string | null; readonly topic: string | null; readonly started: string; readonly turns: readonly Turn[] }

const dirOf = (vault: string, slug: string) => path.join(vault, ".fictionwriter", "conversations", slug);
const CID = /^c-\d{8}-\d{6}-[0-9a-f]{6}$/;
export function readConversation(vault: string, slug: string, id: string): Conversation {
  const f = path.join(dirOf(vault, slug), `${id}.json`);
  if (!CID.test(id) || !/^[a-z0-9-]+$/.test(slug) || !fs.existsSync(f)) throw new Error("CONVERSATION_UNKNOWN: that conversation cannot be found");
  try { const c = JSON.parse(fs.readFileSync(f, "utf8")) as Conversation; if (c.format !== 1) throw new Error("format"); return c; } catch { throw new Error("CONVERSATION_DAMAGED: that conversation cannot be read. Your book does not depend on it"); }
}
export function listConversations(vault: string, slug: string): { id: string; title: string; task: Task; scene: string | null; at: string; turns: number }[] {
  const d = dirOf(vault, slug);
  if (!fs.existsSync(d)) return [];
  return fs.readdirSync(d).filter((n) => CID.test(n.replace(/\.json$/, ""))).flatMap((n) => { try { return [readConversation(vault, slug, n.slice(0, -5))]; } catch { return []; } })
    // The newest first. The id holds whole seconds only, so the full time decides.
    .sort((a, b) => (a.started < b.started ? 1 : a.started > b.started ? -1 : 0))
    .map((c) => ({ id: c.id, title: c.title, task: c.task, scene: c.scene, at: c.turns.at(-1)?.at ?? c.started, turns: c.turns.length }));
}
function save(vault: string, slug: string, c: Conversation): Conversation {
  const d = dirOf(vault, slug), f = path.join(d, `${c.id}.json`), tmp = `${f}.${randomBytes(3).toString("hex")}.tmp`;
  fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(tmp, `${JSON.stringify(c, null, 1)}\n`, { flag: "wx" });
  fs.renameSync(tmp, f);
  return c;
}
export function deleteConversation(vault: string, slug: string, id: string): void { readConversation(vault, slug, id); fs.rmSync(path.join(dirOf(vault, slug), `${id}.json`)); }
const stamp = (clock: Clock) => clock().toISOString().replace(/[-:]/g, "").replace("T", "-").slice(0, 15);
const tid = () => `t-${randomBytes(5).toString("hex")}`;
const change = (vault: string, slug: string, id: string, turn: string, how: (t: Turn) => Turn): Conversation => { const c = readConversation(vault, slug, id); if (!c.turns.some((t) => t.id === turn)) throw new Error("TURN_UNKNOWN: that answer cannot be found"); return save(vault, slug, { ...c, turns: c.turns.map((t) => (t.id === turn ? how(t) : t)) }); };

/** Records the author's request. For story text this is also where the engine's single-use instruction is made. */
export function begin(vault: string, slug: string, p: Prepared, who: AuthorPresence | null, clock: Clock): { conversation: string; turn: string } {
  let draft: Turn["draft"];
  if (p.writes) {
    if (!who) throw new Error("CONFIRMATION_NEEDED: only you can ask for story text to be written");
    const b = loadBook(vault, slug), s = b.scenes.find((x) => x.id === p.ask.scene)!;
    const sc = authorise(vault, slug, { scenes: [s.id], mode: p.ask.task === "collaborative" ? "collaborative" : "directed", instruction: p.ask.text.trim(), ...(p.ask.task === "revision" ? { paragraphs: p.ask.paragraphs! } : { replaceExisting: true }), recordedBy: "author-app", expectVersion: p.base!, clock })[0]!;
    draft = { scope: sc.id, base: p.base!, paragraphs: p.ask.task === "revision" ? p.ask.paragraphs! : null, state: "waiting" };
  }
  const old = p.ask.conversation ? readConversation(vault, slug, p.ask.conversation) : null;
  const c: Conversation = old ?? { format: 1, id: `c-${stamp(clock)}-${randomBytes(3).toString("hex")}`, title: (p.ask.text.trim() || p.title).replace(/\s+/g, " ").slice(0, 70), task: p.ask.task, scene: p.ask.scene ?? null, topic: p.ask.topic ?? null, started: clock().toISOString(), turns: [] };
  const t: Turn = { id: tid(), role: "author", at: clock().toISOString(), text: p.ask.text.trim(), task: p.ask.task, scene: p.ask.scene ?? null, ...(draft ? { draft } : {}), ...(p.ask.who ? { who: p.ask.who } : {}) };
  save(vault, slug, { ...c, turns: [...c.turns, t] });
  return { conversation: c.id, turn: t.id };
}
/** A request that brought nothing back. Its instruction is withdrawn, so that it cannot be used by anything later. */
export function failed(vault: string, slug: string, id: string, turn: string, message: string, partial: string, who: AuthorPresence | null, clock: Clock): void {
  const t = readConversation(vault, slug, id).turns.find((x) => x.id === turn);
  if (t?.draft?.state === "waiting" && who) { try { withdrawScope(vault, slug, t.draft.scope, who); } catch { /* already used or withdrawn */ } }
  change(vault, slug, id, turn, (x) => ({ ...x, ...(x.draft ? { draft: { ...x.draft, state: "set-aside" as const } } : {}), error: message }));
  if (partial.trim()) { const c = readConversation(vault, slug, id); save(vault, slug, { ...c, turns: [...c.turns, { id: tid(), role: "assistant", at: clock().toISOString(), text: partial, task: t!.task, scene: t!.scene, finish: "interrupted", error: "This answer is incomplete. It is kept so that you can read it." }] }); }
}

/** Takes an answer in, from a connection or from a paste. It is text and nothing else. */
export function receive(vault: string, slug: string, id: string, turn: string, raw: string, how: { via: "direct" | "pasted"; model: string; finish: FinishReason; usage?: Usage }, clock: Clock): Turn {
  const c = readConversation(vault, slug, id), q = c.turns.find((t) => t.id === turn && t.role === "author");
  if (!q) throw new Error("TURN_UNKNOWN: the request this answers cannot be found");
  if (!raw.trim()) throw new Error("REPLY_EMPTY: there is nothing in this answer");
  const reply = parseReply(raw);
  const t: Turn = { id: tid(), role: "assistant", at: clock().toISOString(), text: raw.trim(), task: q.task, scene: q.scene, reply, via: how.via, model: how.model, finish: how.finish, ...(how.usage ? { usage: how.usage } : {}), ...(q.draft ? { draft: { ...q.draft, state: "ready" as const } } : {}), ...(q.who ? { who: q.who } : {}) };
  let saved: string | undefined;
  if (reply.notes.length && q.scene && (q.task === "review" || q.task === "continuity" || q.task === "voice")) saved = saveNotes(vault, slug, q.scene, q.task, reply.notes, clock);
  const done = { ...t, ...(saved ? { saved } : {}) };
  save(vault, slug, { ...c, turns: [...c.turns.map((x) => (x.id === turn && x.draft ? { ...x, draft: { ...x.draft, state: "ready" as const } } : x)), done] });
  return done;
}

const norm = (t: string) => t.replace(/[\u2018\u2019]/g, "'").replace(/[\u201c\u201d]/g, '"').replace(/[*_]/g, "").replace(/\s+/g, " ").trim().toLowerCase();
/** Where a note's quotation really is. A note whose words are not in the scene is kept, and says so. */
export function placeNote(paras: readonly string[], n: EdNote): { paragraph: number | null; found: boolean | null } {
  if (!n.quote) return { paragraph: n.paragraph && n.paragraph <= paras.length ? n.paragraph : null, found: null };
  const q = norm(n.quote).replace(/^\.{3}|\.{3}$|…/g, "").trim(), has = (i: number) => !!paras[i] && !!q && norm(paras[i]).includes(q);
  if (n.paragraph && has(n.paragraph - 1)) return { paragraph: n.paragraph, found: true };
  const i = paras.findIndex((_p, k) => has(k));
  return i >= 0 ? { paragraph: i + 1, found: true } : { paragraph: n.paragraph && n.paragraph <= paras.length ? n.paragraph : null, found: false };
}
export function saveNotes(vault: string, slug: string, scene: string, task: Task, notes: readonly EdNote[], clock: Clock): string {
  const r = runEditorial(vault, slug, scene, clock), paras = paragraphs(loadBook(vault, slug).scenes.find((s) => s.id === scene)!.body);
  const mine = notes.map((n, i): EdFinding => { const at = placeNote(paras, n); return { id: `A${i + 1}`, key: `assistant|${task}|${i}|${norm(n.text).slice(0, 60)}`, module: task === "continuity" ? "continuity" : task === "voice" ? "author preference compliance" : n.kind === "works" ? "what works" : "editorial", priority: n.kind === "problem" ? 2 : 3, nature: "taste", origin: "assistant", title: n.text.split(/(?<=[.!?])\s/)[0]!.slice(0, 200), paragraphs: at.paragraph ? [at.paragraph] : [], paragraphHashes: at.paragraph ? [paraHash(paras[at.paragraph - 1]!)] : [], evidence: n.quote ? [n.quote] : [], why: `${n.text}${at.found === false ? " (The words it quotes are not in the scene, so treat this note with care.)" : ""}`, action: n.kind === "works" ? "Nothing to do: it says this works." : "You decide. Nothing changes unless you change it.", status: "open", discussion: [] }; });
  return saveEditorial(vault, slug, { ...r, findings: [...mine, ...r.findings] }, clock);
}

/** Joins the answers of a table read into one record. Each person's answer is checked against what that person was given. */
export function finishTableRead(vault: string, slug: string, scene: string, answers: readonly { who: string; notes: readonly EdNote[]; error?: string }[]): string {
  const ps: Record<string, Participant> = {};
  for (const a of answers) ps[a.who] = (_c, _p, sec) => {
    if (a.error) throw new Error(a.error);
    return a.notes.map((n) => { const near = n.quote ? sec.paragraphs.find((x) => norm(x.text).includes(norm(n.quote!))) : undefined; return { kind: n.kind, paragraph: near?.index ?? n.paragraph ?? sec.paragraphs[0]!.index, text: n.text, ...(n.quote ? { evidence: near ? exact(near.text, n.quote) : n.quote } : {}) }; });
  };
  const t = runTableRead(vault, slug, scene, { characters: answers.map((a) => a.who), participants: ps, maxParticipants: 12, maxNotesEach: 20 });
  return path.basename(saveTableRead(vault, slug, t), ".yaml");
}
/** The quotation in the text's own spelling, so that only punctuation style can differ. */
function exact(text: string, quote: string): string { const re = new RegExp(norm(quote).split(" ").map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/'/g, "['\u2018\u2019]").replace(/"/g, '["\u201c\u201d]')).join("[\\s*_]+"), "i"); return re.exec(text)?.[0] ?? quote; }

/** Keeps a text that an outside assistant offers. It stays beside the book until the author compares it and puts it in. */
export function offerDraft(vault: string, slug: string, o: { scene: string; text: string; paragraphs: readonly [number, number] | null; from: string; note: string }, clock: Clock): { conversation: string; words: number } {
  const b = loadBook(vault, slug), s = b.scenes.find((x) => x.id === o.scene);
  if (!s) throw new Error("SCENE_UNKNOWN: that scene is not in the book now");
  if (b.standing) throw new Error("BOOK_NOT_WRITABLE: this book is kept for reference and is not changed");
  if (s.handoff?.status === "pending") throw new Error("SCENE_RESERVED: the author is keeping this scene to write alone. Do not offer text for it");
  const n = paragraphs(s.body).length, r = o.paragraphs;
  if (r && (r[0] < 1 || r[1] < r[0] || r[1] > n)) throw new Error(`PASSAGE_UNKNOWN: the scene has ${n} paragraph(s) now`);
  const tidy = tidyProse(o.text);
  if (!tidy.text.trim()) throw new Error("REPLY_EMPTY: there is no text");
  const task: Task = r ? "revision" : "directed", at = clock().toISOString();
  const c: Conversation = { format: 1, id: `c-${stamp(clock)}-${randomBytes(3).toString("hex")}`, title: `Offered for ${sceneName(b, s.id)}`, task, scene: s.id, topic: null, started: at, turns: [{ id: tid(), role: "assistant", at, text: o.note.trim() || "Text offered by an outside assistant.", task, scene: s.id, via: "pasted", model: o.from, finish: "complete", reply: { version: 1, conversation: o.note.trim(), prose: [{ text: tidy.text, complete: true, tidied: tidy.tidied }], suggestions: [], notes: [], problems: [] }, draft: { scope: "", base: s.proseHash, paragraphs: r, state: "ready" } }] };
  save(vault, slug, c);
  return { conversation: c.id, words: tidy.text.split(/\s+/).length };
}
/** What an answer would do to the scene. Nothing is written. */
export function previewDraft(vault: string, slug: string, id: string, turn: string, edited: string | null, pick = 0) {
  const t = readConversation(vault, slug, id).turns.find((x) => x.id === turn);
  if (!t?.draft || t.role !== "assistant") throw new Error("DRAFT_UNKNOWN: there is no story text here to use");
  const piece = t.reply?.prose[pick];
  const source = edited ?? piece?.text ?? "";
  if (!source.trim()) throw new Error("DRAFT_NOT_MARKED: the answer does not say which part is the story text. Copy the part you want into the box");
  const tidy = tidyProse(source);
  const b = loadBook(vault, slug), s = b.scenes.find((x) => x.id === t.scene);
  if (!s) throw new Error("SCENE_UNKNOWN: that scene is not in the book now");
  const paras = paragraphs(s.body), r = t.draft.paragraphs;
  const body = r ? [...paras.slice(0, r[0] - 1), ...paragraphs(tidy.text), ...paras.slice(r[1])].join("\n\n") : tidy.text;
  const scope = listScopes(b).find((x) => x.id === t.draft!.scope);
  const problem = t.draft.state === "used" ? "This has already been put into the scene." : s.proseHash !== t.draft.base ? "The scene has changed since you asked for this, so it cannot be put in directly. You can copy what you want from it, or ask again." : t.draft.state === "set-aside" ? "You set this aside. Ask again if you want new text." : !t.draft.scope ? (b.standing ? "This book is kept for reference and is not changed." : s.handoff?.status === "pending" ? "You are keeping this scene to write yourself." : null) : scope?.status !== "active" ? "The instruction this belongs to has been used or withdrawn. Ask again." : scope.expiresAt && scope.expiresAt <= new Date().toISOString() ? "You asked for this more than a day ago, so the instruction has lapsed. Ask again, or copy what you want from it." : null;
  return { scene: s.id, name: sceneName(b, s.id), text: tidy.text, body, tidied: [...(piece?.tidied ?? []), ...tidy.tidied], complete: edited !== null || (piece?.complete !== false && t.finish === "complete"), changes: diffParagraphs(s.body, `${body}\n`), replaces: paras.length > 0 && !r, problem, draft: t.draft, model: t.model ?? "unnamed assistant", base: s.proseHash };
}
export function applyDraft(vault: string, slug: string, id: string, turn: string, body: string, _who: AuthorPresence, clock: Clock) {
  const t = readConversation(vault, slug, id).turns.find((x) => x.id === turn)!;
  // For an offered text, the author's confirmation of exactly this text is the instruction. It is made and used here.
  const scope = t.draft!.scope || authorise(vault, slug, { scenes: [t.scene!], mode: "directed", instruction: "Put in the text that an outside assistant offered, exactly as shown to me.", ...(t.draft!.paragraphs ? { paragraphs: t.draft!.paragraphs } : { replaceExisting: true }), recordedBy: "author-app", expectVersion: t.draft!.base, clock })[0]!.id;
  const r = writeProse(vault, slug, scope, t.scene!, body, t.model ?? "unnamed assistant", { clock });
  const c = readConversation(vault, slug, id);
  save(vault, slug, { ...c, turns: c.turns.map((x) => (x.draft && (x.id === turn || (x.draft.scope && x.draft.scope === t.draft!.scope)) ? { ...x, draft: { ...x.draft, state: "used" as const } } : x)) });
  return { words: r.words, scope: r.scope, scene: r.scene };
}
export function setDraftAside(vault: string, slug: string, id: string, turn: string, who: AuthorPresence): void {
  const c = readConversation(vault, slug, id), d = c.turns.find((x) => x.id === turn)?.draft;
  if (!d) throw new Error("DRAFT_UNKNOWN: there is no story text here");
  if (d.state !== "used" && d.scope) { try { withdrawScope(vault, slug, d.scope, who); } catch { /* no longer active */ } }
  save(vault, slug, { ...c, turns: c.turns.map((x) => (x.draft && x.draft.state !== "used" && (x.id === turn || (d.scope && x.draft.scope === d.scope)) ? { ...x, draft: { ...x.draft, state: "set-aside" as const } } : x)) });
}
export const markFiled = (vault: string, slug: string, id: string, turn: string, n: number) => change(vault, slug, id, turn, (t) => ({ ...t, filed: [...new Set([...(t.filed ?? []), n])] }));
