/**
 * Every request the window can make, in one table. Each one checks its input, calls the shared operations
 * and returns plain data. An act that only the author may perform is marked by using a confirmation; there is no
 * other way in this file to obtain the engine's proof of the author's presence.
 */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { approve, type AuthorPresence } from "../adapters/vault/authoring.js";
import { checkBook } from "../adapters/vault/check.js";
import { continuity } from "../adapters/vault/continuity.js";
import { makeCopy, restoreCopy, verifyCopy } from "../adapters/vault/copy.js";
import { compareDrafts, LINEAGE, newDraft } from "../adapters/vault/drafts.js";
import { loadEditorial, reassessEditorial, respondEditorial, RESPONSES, runEditorial, saveEditorial } from "../adapters/vault/editorial.js";
import { derive, loadBook } from "../adapters/vault/load.js";
import { impactOf } from "../adapters/vault/planning.js";
import { addReference, amendRule, decideReference, historyOf, proposePreference } from "../adapters/vault/preferences.js";
import { applyReadingEdits, compareReadingCopy, explainStop, makeReadingCopy, readingStatus } from "../adapters/vault/reading.js";
import { setGenre } from "../adapters/vault/setup.js";
import * as S from "../adapters/vault/structure.js";
import { decideRule, listVersions, loadStyle, ORIGINS, rollback, RULE_TYPES, type RuleType } from "../adapters/vault/style.js";
import { recordResponse } from "../adapters/vault/tableread.js";
import { paragraphs } from "../adapters/vault/text.js";
import { addSeriesBook, conflictsIn, linkCharacter, loadUniverse, newSeries, newSeriesCharacter, possibleLinks, Timeline } from "../adapters/vault/universe.js";
import { recover, safeWrite } from "../adapters/vault/write.js";
import { parseYaml, serialiseYaml, toPlain, type Plain } from "../adapters/vault/yaml.js";
import { adapterFor, adapters } from "../ai/adapters.js";
import { type EdNote, parseReply } from "../ai/exchange.js";
import { checkBaseUrl } from "../ai/http.js";
import { AiError, PROVIDER_IDS, type Connection, type ModelInfo, type Privacy, type ProviderId } from "../ai/types.js";
import { workflows } from "../workflows/library.js";
import * as A from "./assist.js";
import { assistantSetups } from "./assistants.js";
import { Confirmations, digest } from "./confirm.js";
import { createDemo } from "./demo.js";
import { resourceRoot } from "../workflows/library.js";
import * as L from "./library.js";
import * as R from "./records.js";
import type { Secrets } from "./secrets.js";
import { readSettings, writeSettings, type Settings } from "./settings.js";

export const VERSION = "0.1.0-beta.3";
type In = Record<string, unknown>;
export type Emit = (event: Record<string, unknown>) => void;
const s = (i: In, k: string, d = ""): string => { const v = i[k]; if (v === undefined || v === null) return d; if (typeof v !== "string") throw new Error(`USAGE: ${k} must be text`); if (v.length > 5_000_000) throw new Error(`USAGE: ${k} is too long`); return v; };
const n = (i: In, k: string): number => { const v = typeof i[k] === "string" && i[k] !== "" ? Number(i[k]) : i[k]; if (typeof v !== "number" || !Number.isFinite(v)) throw new Error(`USAGE: ${k} must be a number`); return v; };
const optN = (i: In, k: string): number | null => (i[k] === undefined || i[k] === null || i[k] === "" ? null : n(i, k));
const list = (i: In, k: string): string[] => (Array.isArray(i[k]) ? (i[k] as unknown[]).filter((x): x is string => typeof x === "string") : []);
const opt = <K extends string>(k: K, v: string): { [P in K]?: string } => (v.trim() ? { [k]: v } as { [P in K]?: string } : {});
const SLUG = /^[a-z0-9][a-z0-9-]{0,60}$/;

/** An error as the window shows it. Code names go to the details, not into the sentence. */
export function plainError(e: unknown): { code: string; message: string; partial?: string } {
  if (e instanceof AiError) return { code: e.kind, message: e.message, ...(e.detail.partial ? { partial: e.detail.partial } : {}) };
  const t = e instanceof Error ? e.message : "Something went wrong";
  const m = /^([A-Z][A-Z_]+)(?: \([^)]*\))?:\s*([\s\S]*)$/.exec(t);
  const said = (m ? m[2]! : t).replace(/\bfw recover\b/g, "Check for interrupted saves, in Backup and recovery").replace(/\s*\((?:see |run )?fw [^)]*\)/g, "").replace(/ENOENT[^,]*,?/g, "a file is missing").trim();
  return { code: m?.[1] ?? "UNEXPECTED", message: `${said.charAt(0).toUpperCase()}${said.slice(1)}${/[.!?]$/.test(said) ? "" : "."}` };
}

export class App {
  settings: Settings;
  readonly problem: string | null;
  readonly confirm = new Confirmations();
  private models = new Map<string, ModelInfo[]>();
  private running = new Map<string, AbortController>();
  constructor(readonly dataDir: string, readonly secrets: Secrets, readonly clock: L.Clock = () => new Date()) { const r = readSettings(dataDir); this.settings = r.settings; this.problem = r.problem; }

  private put(next: Partial<Settings>): void { this.settings = { ...this.settings, ...next }; writeSettings(this.dataDir, this.settings); }
  get vault(): string { const v = this.settings.current; if (!v) throw new Error("NO_LIBRARY: open or create a library first"); if (L.lookAt(v).state !== "library") throw new Error("LIBRARY_MISSING: the library folder cannot be found. It may be on a drive that is not connected"); return v; }
  private slug(i: In): string { const x = s(i, "book"); if (!SLUG.test(x)) throw new Error("BOOK_UNKNOWN: choose a book first"); return x; }

  // ---------- connections ----------
  private shape(c: Connection) {
    const a = adapterFor(c.provider), at = checkBaseUrl(c.baseUrl), k = this.settings.known[c.id], info = this.models.get(c.id)?.find((m) => m.id === c.model) ?? (k && k.model === c.model ? k : undefined);
    const goesOut = info?.runsRemotely || (c.provider === "ollama" && /[:-]cloud$/.test(c.model ?? ""));
    return { ...c, name: a.name, privacy: (goesOut ? "remote" : at.privacy) as Privacy, key: this.secrets.state(c.id), needsKey: a.auth === "required", agreed: this.settings.agreed[c.id] === this.destination(c), context: c.contextTokens ?? info?.contextTokens ?? null, answer: c.maxOutputTokens ?? info?.maxOutputTokens ?? null, contextFrom: c.contextTokens ? "you" : info?.contextTokens ? "the service" : null, capabilities: { ...a.capabilities } };
  }
  private destination(c: Connection): string { return `${c.provider} ${c.baseUrl} ${c.model ?? ""}`; }
  private conn(id: string): Connection { const c = this.settings.connections.find((x) => x.id === id); if (!c) throw new Error("CONNECTION_UNKNOWN: that connection no longer exists"); return c; }
  private active() { const c = this.settings.connections.find((x) => x.id === this.settings.active); return c ? this.shape(c) : null; }
  private limits() { const c = this.active(); return { context: c?.context ?? null, answer: c?.answer ?? null, wanted: c?.maxOutputTokens ?? null }; }
  private remember(c: Connection): void { const m = this.models.get(c.id)?.find((x) => x.id === c.model); if (m && c.model) this.put({ known: { ...this.settings.known, [c.id]: { model: c.model, contextTokens: m.contextTokens ?? null, maxOutputTokens: m.maxOutputTokens ?? null, runsRemotely: m.runsRemotely === true } } }); }

  // ---------- requests ----------
  private ask(i: In): A.Ask {
    const p = Array.isArray(i["paragraphs"]) ? (i["paragraphs"] as unknown[]).map(Number) : null;
    return { task: s(i, "task") as A.Task, text: s(i, "text"), scene: s(i, "scene") || null, paragraphs: p && p.length === 2 && p.every(Number.isInteger) ? [p[0]!, p[1]!] : null, who: s(i, "who") || null, conversation: s(i, "conversation") || null, topic: s(i, "topic") || null, leaveOut: list(i, "leaveOut"), ...(optN(i, "answerTokens") ? { answerTokens: Math.max(100, Math.round(n(i, "answerTokens"))) } : {}) };
  }
  private view(p: A.Prepared, manual: boolean) {
    const c = manual ? null : this.active();
    return { title: p.title, instructions: p.instructions, complete: A.asPrompt(p), parts: p.parts.map((x) => ({ id: x.id, title: x.title, text: x.text, essential: x.essential, included: x.included, rank: x.rank })), budget: p.budget, writes: p.writes, notes: p.notes, connection: c, ticket: this.confirm.issue(manual ? "copy" : "send", { p: p.fingerprint, to: c ? this.destination(c) : null }) };
  }
  private ready() {
    const c = this.active();
    if (!c) throw new Error("NO_CONNECTION: no AI connection is switched on. Set one up in Settings, or copy the prompt and paste the answer yourself");
    if (!c.model) throw new AiError("not-configured", "Choose a model for this connection in Settings first.");
    if (!c.agreed) throw new Error("AGREEMENT_NEEDED: agree first to where this text will be sent");
    return c;
  }

  /** Sends one prepared request, once. Text is passed on as it arrives. */
  async send(i: In, emit: Emit): Promise<void> {
    const v = this.vault, slug = this.slug(i), c = this.ready(), adapter = adapterFor(c.provider);
    const asks = s(i, "task") === "table-read" ? list(i, "people").map((who) => this.ask({ ...i, who })) : [this.ask(i)];
    if (!asks.length) throw new Error("PERSON_NEEDED: choose at least one person");
    const ps = asks.map((a) => A.prepare(v, slug, a, this.limits()));
    const who = this.confirm.use(i["ticket"], ps.length > 1 || asks[0]!.task === "table-read" ? "send-all" : "send", asks[0]!.task === "table-read" ? { all: ps.map((p) => p.fingerprint), to: this.destination(c) } : { p: ps[0]!.fingerprint, to: this.destination(c) });
    for (const p of ps) if (p.budget.fit === "too-long") throw new AiError("context-overflow", p.budget.explanation);
    const secret = this.secrets.get(c.id);
    if (c.needsKey && !secret) throw new AiError("missing-credentials", `${c.name} needs an API key, and none is available. Add one in Settings.`);
    const ctl = new AbortController(), job = digest([Date.now(), Math.random()]).slice(0, 16);
    this.running.set(job, ctl);
    emit({ type: "started", job });
    try {
      if (asks[0]!.task === "table-read") return await this.tableRead(v, slug, ps, c, secret, ctl, emit);
      const p = ps[0]!, at = A.begin(v, slug, p, who, this.clock);
      emit({ type: "conversation", id: at.conversation });
      try {
        const r = await adapter.generate(c, secret, { instructions: p.instructions, messages: p.messages, maxOutputTokens: p.budget.reserved, signal: ctl.signal, onText: (t) => emit({ type: "text", text: t }) });
        if (!r.text.trim()) throw new AiError(r.finish === "refused" ? "refused" : r.finish === "context-full" ? "context-overflow" : r.finish === "length" ? "truncated" : "malformed", r.finish === "refused" ? `${c.name} declined to write this. You can write it yourself, change what you ask for, or keep the scene as one that you will write.` : r.finish === "length" ? "The model used all its room without giving an answer. Ask for a smaller piece, or raise the longest answer under Settings, Change." : `${c.name} sent back an empty answer.`, { mayHaveCost: true });
        const t = A.receive(v, slug, at.conversation, at.turn, r.text, { via: "direct", model: r.model ?? c.model!, finish: r.finish, usage: r.usage }, this.clock);
        emit({ type: "done", conversation: at.conversation, turn: t });
      } catch (e) {
        const pe = plainError(e);
        A.failed(v, slug, at.conversation, at.turn, pe.message, pe.partial ?? "", who, this.clock);
        emit({ type: "error", ...pe, mayHaveCost: e instanceof AiError && e.detail.mayHaveCost === true, conversation: at.conversation });
      }
    } finally { this.running.delete(job); }
  }
  /** One separate request for each person, one after another. Nobody's request contains anybody else's answer. */
  private async tableRead(v: string, slug: string, ps: readonly A.Prepared[], c: ReturnType<App["shape"]>, secret: string | null, ctl: AbortController, emit: Emit): Promise<void> {
    const answers: { who: string; notes: readonly EdNote[]; error?: string }[] = [];
    for (const [k, p] of ps.entries()) {
      const who = p.ask.who!;
      emit({ type: "person", who, number: k + 1, of: ps.length });
      try {
        const r = await adapterFor(c.provider).generate(c, secret, { instructions: p.instructions, messages: p.messages, maxOutputTokens: p.budget.reserved, signal: ctl.signal });
        answers.push({ who, notes: this.notesFrom(r.text) });
      } catch (e) {
        answers.push({ who, notes: [], error: plainError(e).message });
        emit({ type: "person-failed", who, message: plainError(e).message });
        // A cancelled, refused-for-money or badly set up request would only fail again, so the rest are not sent.
        if (e instanceof AiError && ["cancelled", "exhausted-balance", "invalid-credentials", "expired-credentials", "missing-credentials", "account-restricted", "unsupported-model", "connection", "rate-limited"].includes(e.kind)) { for (const q of ps.slice(k + 1)) answers.push({ who: q.ask.who!, notes: [], error: "not asked, because an earlier request failed" }); break; }
      }
    }
    if (answers.every((a) => a.error)) { emit({ type: "error", code: "TABLE_READ_FAILED", message: answers[0]!.error! }); return; }
    emit({ type: "done", tableRead: A.finishTableRead(v, slug, ps[0]!.ask.scene!, answers) });
  }
  private notesFrom(raw: string) { const r = parseReply(raw); return r.notes.length ? r.notes : r.conversation.trim() ? [{ kind: "question" as const, paragraph: null, quote: null, text: r.conversation.trim() }] : []; }

  // ---------- the table ----------
  readonly ops: Readonly<Record<string, (i: In) => unknown>> = {
    state: () => { const v = this.settings.current, at = v ? L.lookAt(v) : null; return { version: VERSION, docs: path.join(resourceRoot(), "docs"), settings: { theme: this.settings.theme, textSize: this.settings.textSize }, problem: this.problem, library: at?.state === "library" ? L.overview(at.path) : null, missing: v && at?.state !== "library" ? v : null, libraries: this.settings.libraries.map((p) => ({ path: p, here: L.lookAt(p).state === "library" })), connection: this.active(), suggested: path.join(os.homedir(), "FictionWriter"), suggestedBackup: path.join(os.homedir(), "FictionWriter Backups"), canKeepKeys: this.secrets.canKeep }; },
    "settings.save": (i) => { this.put({ theme: i["theme"] === "light" || i["theme"] === "dark" ? i["theme"] : "auto", textSize: Math.min(28, Math.max(14, optN(i, "textSize") ?? 18)) }); return {}; },
    "library.look": (i) => L.lookAt(s(i, "path")),
    "library.create": (i) => { const p = L.createLibrary(s(i, "path"), s(i, "author"), s(i, "name")); this.put({ libraries: [...new Set([p, ...this.settings.libraries])], current: p }); return { path: p }; },
    "library.open": (i) => { const at = L.lookAt(s(i, "path")); if (at.state !== "library") throw new Error(`FOLDER_NOT_USABLE: ${at.problem ?? "there is no FictionWriter library in that folder"}`); this.put({ libraries: [...new Set([at.path, ...this.settings.libraries])], current: at.path }); return { path: at.path }; },
    "library.forget": (i) => { const p = s(i, "path"); this.put({ libraries: this.settings.libraries.filter((x) => x !== p), current: this.settings.current === p ? null : this.settings.current }); return {}; },
    "library.close": () => { this.put({ current: null }); return {}; },

    "demo.create": () => createDemo(this.vault, this.present(), this.clock),
    "book.create": (i) => ({ book: L.createBook(this.vault, { title: s(i, "title"), genre: s(i, "genre"), firstChapter: s(i, "chapter") }, this.clock) }),
    "book.readFile": (i) => { const r = L.readManuscript(s(i, "name"), Buffer.from(s(i, "data"), "base64")); return { ...r, text: r.text.slice(0, 1500) }; },
    "book.import": (i) => { const r = L.importManuscript(this.vault, s(i, "name"), Buffer.from(s(i, "data"), "base64"), s(i, "title"), this.clock); return { book: r.slug, scenes: r.scenes, words: r.report.words, notes: r.report.notes }; },
    "book.home": (i) => L.home(this.vault, this.slug(i)),
    "book.manuscript": (i) => L.manuscript(this.vault, this.slug(i)),
    "book.edit": (i) => { const b = this.slug(i); if (s(i, "title").trim()) S.setBookTitle(this.vault, b, s(i, "title"), this.clock); if (i["genre"] !== undefined) setGenre(this.vault, b, L.slugify(s(i, "genre")) || "unspecified", this.clock); return {}; },
    "book.check": (i) => L.problems(this.vault, this.slug(i)),
    "book.voice": (i) => continuity(this.vault, this.slug(i)),

    "chapter.add": (i) => ({ number: S.addChapter(this.vault, this.slug(i), s(i, "title"), optN(i, "after"), this.clock) }),
    "chapter.rename": (i) => { S.renameChapter(this.vault, this.slug(i), n(i, "chapter"), s(i, "title"), this.clock); return {}; },
    "chapter.move": (i) => { S.moveChapter(this.vault, this.slug(i), n(i, "chapter"), n(i, "to"), this.clock); return {}; },
    "chapter.remove": (i) => { S.removeEmptyChapter(this.vault, this.slug(i), n(i, "chapter"), this.clock); return {}; },
    "scene.add": (i) => ({ scene: L.createScene(this.vault, this.slug(i), { title: s(i, "title"), chapter: n(i, "chapter"), purpose: s(i, "purpose"), pov: s(i, "pov") || undefined, storyDay: optN(i, "day") ?? undefined }, this.clock) }),
    "scene.get": (i) => L.scene(this.vault, this.slug(i), s(i, "scene")),
    "scene.save": (i) => S.saveScene(this.vault, this.slug(i), s(i, "scene"), s(i, "body"), s(i, "sha"), this.clock, { alwaysKeep: i["keep"] === true }),
    "scene.details": (i) => { S.editSceneDetails(this.vault, this.slug(i), s(i, "scene"), { ...(i["title"] !== undefined ? { title: s(i, "title") } : {}), ...(s(i, "pov") ? { pov: s(i, "pov") } : {}), ...(optN(i, "day") !== null ? { storyDay: n(i, "day") } : {}), ...(i["purpose"] !== undefined ? { purpose: s(i, "purpose").trim() || "Not decided yet" } : {}), ...(Array.isArray(i["cast"]) ? { cast: list(i, "cast") } : {}) }, this.clock); return L.scene(this.vault, this.slug(i), s(i, "scene")); },
    "scene.move": (i) => { S.moveScene(this.vault, this.slug(i), s(i, "scene"), n(i, "chapter"), n(i, "position"), this.clock); return {}; },
    "scene.impact": (i) => { const b = loadBook(this.vault, this.slug(i)), r = impactOf(b, s(i, "op") === "remove" ? { op: "remove", scene: s(i, "scene") } : { op: "move", scene: s(i, "scene"), after: s(i, "after") || null }); return { problems: r.newProblems.map((x) => L.plainNames(b, x)), warnings: r.planWarnings.map((x) => L.plainNames(b, x)) }; },
    "scene.setAside": (i) => { S.setSceneAside(this.vault, this.slug(i), s(i, "scene"), this.clock); return {}; },
    "scene.bringBack": (i) => ({ scene: S.bringSceneBack(this.vault, this.slug(i), s(i, "key"), n(i, "chapter"), this.clock) }),
    "scene.versions": (i) => L.versions(this.vault, this.slug(i), s(i, "scene")),
    "scene.version": (i) => ({ text: L.versionText(this.vault, this.slug(i), s(i, "scene"), s(i, "from")) }),
    "scene.reserve": (i) => { this.reserve(this.slug(i), s(i, "scene"), i["on"] === true, i); return L.scene(this.vault, this.slug(i), s(i, "scene")); },

    "story.get": (i) => R.story(this.vault, this.slug(i)),
    "character.get": (i) => R.character(this.vault, this.slug(i), s(i, "id"), s(i, "scene") || null),
    "character.add": (i) => ({ id: R.addCharacter(this.vault, this.slug(i), { name: s(i, "name"), about: s(i, "about"), ...opt("pronouns", s(i, "pronouns")), ...opt("public", s(i, "public")), ...opt("voice", s(i, "voice")) }, this.clock) }),
    "character.edit": (i) => { S.editCharacter(this.vault, this.slug(i), s(i, "id"), { ...(i["name"] !== undefined ? { name: s(i, "name") } : {}), ...(i["about"] !== undefined ? { baseline: s(i, "about").trim() || "Not described yet." } : {}), ...(i["voice"] !== undefined ? { voice: s(i, "voice") } : {}), ...(i["public"] !== undefined ? { public: s(i, "public") } : {}), ...(i["pronouns"] !== undefined ? { pronouns: s(i, "pronouns") } : {}), ...(i["aliases"] !== undefined ? { aliases: s(i, "aliases").split(",") } : {}) }, this.clock); return {}; },
    "character.trait": (i) => { R.addTrait(this.vault, this.slug(i), s(i, "id"), { field: s(i, "field"), text: s(i, "text") }, this.clock); return {}; },
    "story.relationship": (i) => { R.addRelationship(this.vault, this.slug(i), { a: s(i, "a"), b: s(i, "b"), dimension: s(i, "dimension"), view: s(i, "view"), text: s(i, "text"), ...opt("scene", s(i, "scene")) }, this.clock); return {}; },
    "story.world": (i) => { R.addWorld(this.vault, this.slug(i), { name: s(i, "name"), kind: s(i, "kind"), about: s(i, "about"), detail: s(i, "detail"), ...opt("scene", s(i, "scene")) }, this.clock); return {}; },
    "story.knowledge": (i) => { R.addKnowledge(this.vault, this.slug(i), { who: s(i, "who"), state: s(i, "state"), text: s(i, "text"), channel: s(i, "channel"), ...opt("scene", s(i, "scene")) }, this.clock); return {}; },
    "story.plan": (i) => { const t = s(i, "type"); R.addPlan(this.vault, this.slug(i), { type: t === "setup" || t === "card" ? t : "development", topic: s(i, "topic"), text: s(i, "text"), open: i["open"] === true, ...opt("scene", s(i, "scene")), ...opt("payoff", s(i, "payoff")), entry: s(i, "entry"), exit: s(i, "exit"), ...(optN(i, "words") ? { words: n(i, "words") } : {}) }, this.clock); return {}; },
    "story.answer": (i) => { R.answerOpen(this.vault, this.slug(i), s(i, "id"), s(i, "text"), this.clock); return {}; },
    "story.fact": (i) => { const f = this.fact(i); return { text: `${f.subject}, ${f.key}: ${f.value}`, token: this.confirm.issue("fact", { book: this.slug(i), f }) }; },
    "story.fact.settle": (i) => { const f = this.fact(i), who = this.confirm.use(i["token"], "fact", { book: this.slug(i), f }); return { id: R.addFact(this.vault, this.slug(i), f, who, this.clock) }; },
    "story.event": (i) => ({ token: this.confirm.issue("event", { book: this.slug(i), day: n(i, "day"), text: s(i, "text"), scene: s(i, "scene") }) }),
    "story.event.settle": (i) => { const who = this.confirm.use(i["token"], "event", { book: this.slug(i), day: n(i, "day"), text: s(i, "text"), scene: s(i, "scene") }); return { id: R.addEvent(this.vault, this.slug(i), { day: n(i, "day"), text: s(i, "text"), ...opt("scene", s(i, "scene")) }, who, this.clock) }; },
    waiting: (i) => { const b = s(i, "book") ? this.slug(i) : null; return R.waiting(this.vault, b).map(({ content, ...w }) => ({ ...w, token: this.confirm.issue(`decide ${w.key}`, content) })); },
    decide: (i) => { const b = s(i, "book") ? this.slug(i) : null, key = s(i, "key"), it = R.waiting(this.vault, b).find((w) => w.key === key); if (!it) throw new Error("ALREADY_DECIDED: that suggestion is no longer waiting"); const who = this.confirm.use(i["token"], `decide ${key}`, it.content); R.decide(this.vault, b, key, i["yes"] === true, who, this.clock); return {}; },

    "universe.create": (i) => { const id = L.freshId(s(i, "title"), "universe", (x) => fs.existsSync(path.join(this.vault, "series", x))); newSeries(this.vault, id, s(i, "title"), this.clock); return { id }; },
    "universe.get": (i) => this.universe(s(i, "id")),
    "universe.addBook": (i) => { addSeriesBook(this.vault, s(i, "id"), this.slug(i), s(i, "after") || L.listUniverses(this.vault).find((u) => u.id === s(i, "id"))?.books.at(-1) || null, this.clock); return {}; },
    "universe.addCharacter": (i) => { const u = loadUniverse(this.vault, s(i, "id")); const id = `ch-${L.freshId(s(i, "name"), "person", (x) => u.characters.some((c) => c.id === `ch-${x}`))}`; newSeriesCharacter(this.vault, u.id, id, s(i, "name"), this.clock); return { id }; },
    "universe.link": (i) => { linkCharacter(this.vault, s(i, "id"), s(i, "character"), this.slug(i), s(i, "person"), R.byAuthor(this.vault), this.clock); return {}; },
    "universe.record": (i) => { this.shared(i); return {}; },

    "assist.tasks": () => [...workflows().values()].map((w) => ({ id: w.id, name: w.name, mode: w.mode, purpose: w.sections.Purpose, limits: w.sections.Limits, withoutAi: w.sections["Without AI"] })),
    "assist.prepare": (i) => this.view(A.prepare(this.vault, this.slug(i), this.ask(i), this.limits()), i["manual"] === true),
    "assist.prepareTableRead": (i) => { const c = i["manual"] === true ? null : this.active(), ps = list(i, "people").map((who) => A.prepare(this.vault, this.slug(i), this.ask({ ...i, task: "table-read", who }), this.limits())); if (!ps.length) throw new Error("PERSON_NEEDED: choose at least one person"); return { connection: c, packages: ps.map((p) => ({ who: p.ask.who, prompt: A.asPrompt(p), notes: p.notes, budget: p.budget })), ticket: this.confirm.issue(c ? "send-all" : "copy-all", { all: ps.map((p) => p.fingerprint), to: c ? this.destination(c) : null }) }; },
    "assist.cast": (i) => { const b = loadBook(this.vault, this.slug(i)), sc = b.scenes.find((x) => x.id === s(i, "scene")); return sc ? (derive(b).cast.get(sc.id)?.cast ?? [sc.pov]).filter((c) => !L.isStandIn(c)).map((c) => ({ id: c, name: b.characters.find((x) => x.id === c)?.name ?? c })) : []; },
    "assist.copy": (i) => { const p = A.prepare(this.vault, this.slug(i), this.ask(i), { context: null, answer: null }); const who = this.confirm.use(i["ticket"], "copy", { p: p.fingerprint, to: null }); const at = A.begin(this.vault, this.slug(i), p, who, this.clock); return { ...at, prompt: A.asPrompt(p) }; },
    "assist.paste": (i) => A.receive(this.vault, this.slug(i), s(i, "conversation"), s(i, "turn"), s(i, "reply"), { via: "pasted", model: s(i, "model").trim().slice(0, 80) || "pasted from another assistant", finish: "complete" }, this.clock),
    "assist.pasteTableRead": (i) => { const a = (Array.isArray(i["answers"]) ? i["answers"] as In[] : []).filter((x) => s(x, "reply").trim()).map((x) => ({ who: s(x, "who"), notes: this.notesFrom(s(x, "reply")) })); if (!a.length) throw new Error("REPLY_EMPTY: paste at least one answer"); return { tableRead: A.finishTableRead(this.vault, this.slug(i), s(i, "scene"), a) }; },
    "assist.cancel": (i) => { this.running.get(s(i, "job"))?.abort(); return {}; },
    "assist.conversations": (i) => A.listConversations(this.vault, this.slug(i)),
    "assist.conversation": (i) => A.readConversation(this.vault, this.slug(i), s(i, "id")),
    "assist.deleteConversation": (i) => { A.deleteConversation(this.vault, this.slug(i), s(i, "id")); return {}; },
    "assist.previewDraft": (i) => { const p = A.previewDraft(this.vault, this.slug(i), s(i, "conversation"), s(i, "turn"), typeof i["edited"] === "string" ? i["edited"] : null, optN(i, "pick") ?? 0); const { body, ...rest } = p; return { ...rest, token: p.problem ? null : this.confirm.issue("apply", { scene: p.scene, base: p.base, scope: p.draft.scope, body }) }; },
    "assist.applyDraft": (i) => { const p = A.previewDraft(this.vault, this.slug(i), s(i, "conversation"), s(i, "turn"), typeof i["edited"] === "string" ? i["edited"] : null, optN(i, "pick") ?? 0); if (p.problem) throw new Error(`DRAFT_NOT_USABLE: ${p.problem}`); const who = this.confirm.use(i["token"], "apply", { scene: p.scene, base: p.base, scope: p.draft.scope, body: p.body }); return A.applyDraft(this.vault, this.slug(i), s(i, "conversation"), s(i, "turn"), p.body, who, this.clock); },
    "assist.setAside": (i) => { const who = this.present(); A.setDraftAside(this.vault, this.slug(i), s(i, "conversation"), s(i, "turn"), who); return {}; },
    "assist.keepSuggestion": (i) => { const t = A.readConversation(this.vault, this.slug(i), s(i, "conversation")).turns.find((x) => x.id === s(i, "turn")), k = n(i, "number"), g = t?.reply?.suggestions[k]; if (!g || t!.filed?.includes(k)) throw new Error("ALREADY_DECIDED: that suggestion has already been kept, or cannot be found"); R.fileSuggestion(this.vault, this.slug(i), g, t!.scene, this.clock); A.markFiled(this.vault, this.slug(i), s(i, "conversation"), t!.id, k); return {}; },

    "review.run": (i) => { const r = runEditorial(this.vault, this.slug(i), s(i, "scene"), this.clock); return { id: saveEditorial(this.vault, this.slug(i), r, this.clock) }; },
    "review.list": (i) => this.reviews(this.slug(i)),
    "review.get": (i) => { const b = loadBook(this.vault, this.slug(i)), r = loadEditorial(this.vault, this.slug(i), s(i, "id")), sc = b.scenes.find((x) => x.id === r.scene); return { ...r, sceneName: L.sceneName(b, r.scene), changed: sc?.proseHash !== r.proseHash, findings: r.findings.map((f) => ({ ...f, title: L.plainNames(b, f.title), why: L.plainNames(b, f.why), action: L.plainNames(b, f.action) })) }; },
    "review.respond": (i) => { const r = s(i, "response"); if (!(RESPONSES as readonly string[]).includes(r)) throw new Error("USAGE: choose an answer"); respondEditorial(this.vault, this.slug(i), s(i, "id"), s(i, "finding"), r as (typeof RESPONSES)[number], s(i, "text"), "author-app", this.clock); return {}; },
    "review.again": (i) => { const b = loadBook(this.vault, this.slug(i)), r = reassessEditorial(this.vault, this.slug(i), s(i, "id"), this.clock); return { ...r, items: r.items.filter((x) => !x.id.startsWith("A")).map((x) => ({ ...x, title: L.plainNames(b, x.title) })), asked: r.items.filter((x) => x.id.startsWith("A")).length }; },
    "tableread.get": (i) => this.readTable(this.slug(i), s(i, "id")),
    "tableread.respond": (i) => { const r = s(i, "response"); if (!["agree", "disagree", "will-revise", "intended", "later"].includes(r)) throw new Error("USAGE: choose an answer"); recordResponse(this.vault, this.slug(i), s(i, "id"), { note: s(i, "note"), response: r as "agree", comment: s(i, "text"), recordedBy: "author-app" }); return {}; },

    "copy.status": (i) => { const r = readingStatus(this.vault, this.slug(i)); return { state: r.state, explanation: ["edited", "unknown-origin", "history-unavailable", "interrupted"].includes(r.state) ? explainStop(r) : null, changes: r.sources.length }; },
    "copy.make": (i) => { const r = makeReadingCopy(this.vault, this.slug(i), this.clock, { setAside: i["keepOld"] === true }); return { path: path.join(this.vault, ...r.rel.split("/")), kept: r.kept }; },
    "copy.compare": (i) => { const c = compareReadingCopy(this.vault, this.slug(i)), b = loadBook(this.vault, this.slug(i)); return { id: c.id, scenes: c.scenes.map((x) => ({ ...x, name: L.sceneName(b, x.scene) })), unplaced: c.unplaced, token: this.confirm.issue("reading-edits", { book: this.slug(i), id: c.id }) }; },
    "copy.apply": (i) => { this.confirm.use(i["token"], "reading-edits", { book: this.slug(i), id: s(i, "id") }); return applyReadingEdits(this.vault, this.slug(i), { expect: s(i, "id"), ...(Array.isArray(i["scenes"]) ? { scenes: list(i, "scenes") } : {}), src: R.byAuthor(this.vault), clock: this.clock }); },
    "export.word": (i) => ({ name: `${L.slugify(loadBook(this.vault, this.slug(i)).title, 60) || "book"}.docx`, type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", data: L.wordDocument(this.vault, this.slug(i), this.clock).toString("base64") }),
    "export.markdown": (i) => ({ name: `${L.slugify(loadBook(this.vault, this.slug(i)).title, 60) || "book"}.md`, type: "text/markdown", data: Buffer.from(L.markdownDocument(this.vault, this.slug(i)), "utf8").toString("base64") }),
    "draft.new": (i) => { const l = s(i, "lineage"); const r = newDraft(this.vault, this.slug(i), { name: s(i, "name"), lineage: (LINEAGE as readonly string[]).includes(l) ? (l as "continues") : "continues", src: R.byAuthor(this.vault), clock: this.clock }); return { kept: r.kept.name, emptied: r.emptied }; },
    "draft.compare": (i) => { const b = loadBook(this.vault, this.slug(i)), r = compareDrafts(this.vault, this.slug(i), s(i, "draft"), "now"); return r.scenes.map((x) => ({ name: r.second.scenes.find((y) => y.id === x.scene)?.title ?? r.first.scenes.find((y) => y.id === x.scene)?.title ?? L.sceneName(b, x.scene), kind: x.kind, moved: x.moved, hunks: x.hunks })); },
    "ready.look": (i) => { const c = checkBook(this.vault, this.slug(i)), p = L.problems(this.vault, this.slug(i)); const empty = c.book.scenes.filter((x) => !x.body.trim()).map((x) => L.sceneName(c.book, x.id)); return { approved: c.approval ? { at: c.approval.createdAt, fits: !c.adapter.some((f) => f.code.startsWith("APPROVAL_")) } : null, empty, problems: p.items.filter((x) => x.level === "problem").length, words: c.book.scenes.reduce((k, x) => k + paragraphs(x.body).join(" ").split(/\s+/).filter(Boolean).length, 0), token: this.confirm.issue("approve", this.bookState(this.slug(i))) }; },
    "ready.approve": (i) => { const who = this.confirm.use(i["token"], "approve", this.bookState(this.slug(i))); return { id: approve(this.vault, this.slug(i), who, this.clock) }; },

    "profile.get": () => { const st = loadStyle(this.vault); const show = (r: (typeof st.rules)[number]) => ({ id: r.id, text: r.text, strength: r.type ?? "PREFER", scope: r.scope, status: r.status, exceptionTo: r.exceptionTo ?? null }); return { rules: st.rules.filter((r) => r.status === "approved").map(show), references: st.evidence.map((e) => ({ id: e.id, quality: e.quality, origin: e.origin ?? e.provenance, reason: e.reason, file: e.file, status: e.status ?? "earlier" })), versions: listVersions(this.vault).reverse(), problems: st.problems, strengths: RULE_TYPES.filter((t) => t !== "CONTEXTUAL_EXCEPTION"), origins: ORIGINS }; },
    "profile.add": (i) => { const t = s(i, "strength"); const exc = s(i, "exceptionTo"); const id = proposePreference(this.vault, { text: s(i, "text"), scope: this.scope(i), type: exc ? "CONTEXTUAL_EXCEPTION" : (RULE_TYPES as readonly string[]).includes(t) ? (t as RuleType) : "PREFER", ...(exc ? { exceptionTo: exc } : {}), origin: "author-window" }, this.clock); decideRule(this.vault, id, "approved", R.byAuthor(this.vault), this.clock); return { id }; },
    "profile.reword": (i) => ({ id: amendRule(this.vault, s(i, "id"), { text: s(i, "text") }, R.byAuthor(this.vault), this.clock) }),
    "profile.retire": (i) => { decideRule(this.vault, s(i, "id"), "retired", R.byAuthor(this.vault), this.clock); return {}; },
    "profile.history": (i) => historyOf(this.vault, s(i, "id")),
    "profile.back": (i) => ({ version: rollback(this.vault, n(i, "version"), R.byAuthor(this.vault), this.clock) }),
    "profile.reference": (i) => { const text = s(i, "text").trim(); if (text.length < 40) throw new Error("USAGE: a sample needs at least a few sentences"); const rel = `author/style/samples/${L.freshId(s(i, "name"), "sample", (x) => fs.existsSync(path.join(this.vault, "author", "style", "samples", `${x}.md`)))}.md`; safeWrite(this.vault, rel, `${text.replace(/\r\n?/g, "\n")}\n`, { kind: "absent" }, { allowed: ["author/style/"], op: "add-sample", actor: "author", clock: this.clock }); const o = s(i, "origin"); const id = addReference(this.vault, { quality: i["avoid"] === true ? "negative" : "silver", origin: (ORIGINS as readonly string[]).includes(o) ? (o as "AUTHOR_WRITTEN") : "UNKNOWN", file: rel, reason: s(i, "reason") || null, scope: "general" }, this.clock); decideReference(this.vault, id, "approved", R.byAuthor(this.vault), this.clock); return { id }; },
    "profile.dropReference": (i) => { decideReference(this.vault, s(i, "id"), "retired", R.byAuthor(this.vault), this.clock); return {}; },

    "backup.make": (i) => { const to = path.join(L.unquote(s(i, "path")), `FictionWriter backup ${this.clock().toISOString().slice(0, 16).replace("T", " ").replace(":", "-")}`); if (!path.isAbsolute(L.unquote(s(i, "path")))) throw new Error("USAGE: give the whole address of a folder, such as E:\\Backups"); const r = makeCopy(this.vault, to, this.clock); verifyCopy(to); return { path: to, files: r.files, bytes: r.bytes }; },
    "backup.check": (i) => { const r = verifyCopy(L.unquote(s(i, "path"))); return { files: r.files, bytes: r.bytes }; },
    "backup.restore": (i) => { if (L.inProgram(path.resolve(L.unquote(s(i, "to"))))) throw new Error("FOLDER_NOT_USABLE: that folder belongs to the program and is removed with it. Choose a folder somewhere else"); const r = restoreCopy(L.unquote(s(i, "path")), L.unquote(s(i, "to"))); return { path: L.lookAt(L.unquote(s(i, "to"))).path, files: r.files }; },
    "recovery.look": () => recover(this.vault, false),
    "recovery.do": () => recover(this.vault, true),

    "connection.kinds": () => adapters().map((a) => ({ id: a.id, name: a.name, address: a.defaultBaseUrl, needsKey: a.auth === "required", local: a.id === "ollama" || a.id === "lmstudio" })),
    "connection.list": () => ({ connections: this.settings.connections.map((c) => this.shape(c)), active: this.settings.active, canKeepKeys: this.secrets.canKeep }),
    "connection.save": (i) => {
      const provider = s(i, "provider") as ProviderId; if (!(PROVIDER_IDS as readonly string[]).includes(provider)) throw new Error("USAGE: choose a kind of connection");
      const a = adapterFor(provider), at = checkBaseUrl(s(i, "address").trim() || a.defaultBaseUrl), id = s(i, "id") || `con-${digest([Date.now(), Math.random()]).slice(0, 10)}`;
      const old = this.settings.connections.find((c) => c.id === id);
      const c: Connection = { id, provider, label: s(i, "label").trim().slice(0, 60) || a.name, baseUrl: at.url, model: s(i, "model").trim() || null, contextTokens: optN(i, "context"), maxOutputTokens: optN(i, "answer") };
      // A key belongs to the address it was entered for. It never travels to a new one.
      if (old && (old.baseUrl !== c.baseUrl || old.provider !== c.provider)) { this.secrets.forget(id); this.models.delete(id); const { [id]: _old, ...known } = this.settings.known; this.put({ known }); }
      if (s(i, "key").trim()) this.secrets.set(id, s(i, "key"), i["keepKey"] === true);
      this.put({ connections: old ? this.settings.connections.map((x) => (x.id === id ? c : x)) : [...this.settings.connections, c] });
      this.remember(c);
      return this.shape(c);
    },
    "connection.remove": (i) => { const id = s(i, "id"); this.secrets.forget(id); const { [id]: _gone, ...agreed } = this.settings.agreed, { [id]: _known, ...known } = this.settings.known; this.put({ connections: this.settings.connections.filter((c) => c.id !== id), active: this.settings.active === id ? null : this.settings.active, agreed, known }); return {}; },
    "connection.forgetKey": (i) => { this.secrets.forget(s(i, "id")); return {}; },
    "connection.use": (i) => { const id = s(i, "id"); if (id) this.conn(id); this.put({ active: id || null }); return { connection: this.active() }; },
    "connection.agree": (i) => { const c = this.conn(s(i, "id")); if (s(i, "address") !== c.baseUrl) throw new Error("AGREEMENT_STALE: the address has changed; read it again"); this.put({ agreed: { ...this.settings.agreed, [c.id]: this.destination(c) } }); return this.shape(c); },
    "connection.models": async (i) => { const c = this.conn(s(i, "id")); const m = await adapterFor(c.provider).listModels(c, this.secrets.get(c.id)); this.models.set(c.id, m); this.remember(c); return m; },
    /** Asks for one short made-up answer. It uses no story text, and may cost a very small amount. */
    "connection.try": async (i) => { const c = this.conn(s(i, "id")); if (i["mayCost"] !== true) throw new Error("AGREEMENT_NEEDED: say first that a small charge is all right"); const r = await adapterFor(c.provider).generate(c, this.secrets.get(c.id), { instructions: "Answer in one short sentence.", messages: [{ role: "user", text: "Say that the connection works." }], maxOutputTokens: 1000 }); return { text: r.text.slice(0, 300), finish: r.finish, model: r.model, usage: r.usage }; },

    assistants: (i) => assistantSetups(this.vault, s(i, "book") ? this.slug(i) : null),
    diagnostics: () => ({ text: this.diagnostics() }),
  };

  // ---------- pieces used above ----------
  /** A direct act in the author's own session that takes nothing away and settles nothing in the story. */
  private present(): AuthorPresence { const t = this.confirm.issue("present", 1); return this.confirm.use(t, "present", 1); }
  private bookState(slug: string) { const b = loadBook(this.vault, slug); return { book: b.bookHash, scenes: b.scenes.map((x) => [x.id, x.proseHash, x.metaHash]), records: b.registerHashes, people: b.characters.map((c) => c.hash) }; }
  private fact(i: In) { return { subject: s(i, "subject"), key: s(i, "key"), value: s(i, "value"), secret: i["secret"] === true, words: s(i, "words"), knownBy: list(i, "knownBy"), ...opt("scene", s(i, "scene")), ...opt("learnedIn", s(i, "learnedIn")) }; }
  private scope(i: In): string { const k = s(i, "scope"); return k === "narrator" ? k : k === "book" ? `book:${this.slug(i)}` : k === "character" ? `character:${s(i, "who")}` : "general"; }
  private reserve(slug: string, id: string, on: boolean, i: In): void {
    const v = this.vault, b = loadBook(v, slug), sc = b.scenes.find((x) => x.id === id);
    S.mustBeWorking(b);
    if (!sc) throw new Error("SCENE_UNKNOWN: that scene is not in the book now");
    const abs = path.join(v, sc.file), bytes = fs.readFileSync(abs), t = bytes.toString("utf8"), m = /^(\uFEFF?---\r?\n)([\s\S]*?\r?\n)(---\r?\n)/.exec(t);
    if (!m) throw new Error("SCENE_UNREADABLE: the details at the top of this scene cannot be read");
    const d = toPlain(parseYaml(m[2]!)) as Record<string, Plain>;
    if (on) d["handoff"] = { id: `ah-${id.slice(3)}`, status: "pending", location: s(i, "location").trim() || "The whole scene", entry: s(i, "entry").trim() || "Not described", exit: s(i, "exit").trim() || "Not described", boundaries: s(i, "limits").trim() || "None recorded", payoff: s(i, "payoff").trim() || "None recorded", resume: "The next scene" };
    else if (sc.handoff) { if (sc.body.trim()) d["handoff"] = { ...sc.handoff, status: "supplied" }; else delete d["handoff"]; }
    const nl = m[1]!.includes("\r\n") ? "\r\n" : "\n", next = `${m[1]}${serialiseYaml(d).replace(/\n/g, nl)}${m[3]}${t.slice(m[0].length)}`;
    safeWrite(v, sc.file, next, { kind: "sha256", value: S.shaOf(bytes) }, { allowed: [`${b.rel}/scenes/`], op: on ? "reserve-scene" : "release-scene", actor: "author", clock: this.clock });
  }
  private reviews(slug: string) {
    const b = loadBook(this.vault, slug), at = (d: string, re: RegExp) => { const x = path.join(b.root, "_fw", d); return fs.existsSync(x) ? fs.readdirSync(x).filter((k) => re.test(k)).sort().reverse() : []; };
    return {
      reviews: at("editorial", /^ER-\d+\.yaml$/).slice(0, 60).flatMap((k) => { try { const r = loadEditorial(this.vault, slug, k.slice(0, -5)); return [{ id: r.id || k.slice(0, -5), scene: L.sceneName(b, r.scene), at: r.at, open: r.findings.filter((f) => f.status === "open").length, assistant: r.findings.some((f) => f.origin === "assistant"), changed: b.scenes.find((x) => x.id === r.scene)?.proseHash !== r.proseHash }]; } catch { return []; } }),
      tableReads: at("tableread", /^TR-\d+\.yaml$/).slice(0, 60).flatMap((k) => { try { const t = this.readTable(slug, k.slice(0, -5)); return [{ id: t.id, scene: t.sceneName, people: t.people.map((p) => p.name), notes: t.notes.length, changed: t.changed }]; } catch { return []; } }),
    };
  }
  private readTable(slug: string, id: string) {
    if (!/^TR-\d{4}$/.test(id)) throw new Error("TABLEREAD_UNKNOWN: that table read cannot be found");
    const b = loadBook(this.vault, slug), dir = path.join(b.root, "_fw", "tableread");
    const read = (f: string) => toPlain(parseYaml(fs.readFileSync(path.join(dir, f), "utf8"))) as Record<string, Plain>;
    const t = read(`${id}.yaml`), rows = (x: Plain | undefined) => (Array.isArray(x) ? (x as Record<string, string>[]) : []), name = (c: string) => b.characters.find((x) => x.id === c)?.name ?? c;
    const answers = fs.readdirSync(dir).filter((f) => f.startsWith(`${id}.R-`)).sort().map((f) => read(f) as Record<string, string>);
    const sc = b.scenes.find((x) => x.id === t["scene"]), paras = sc ? paragraphs(sc.body) : [];
    return { id, scene: String(t["scene"]), sceneName: L.sceneName(b, String(t["scene"])), changed: sc?.proseHash !== t["proseHash"], people: rows(t["participants"]).map((p) => ({ name: name(p["characterId"]!), status: p["status"]!, error: p["error"] || null })), notes: rows(t["notes"]).map((x) => ({ key: x["key"]!, who: name(x["participant"]!), kind: x["kind"]!, paragraph: Number(x["paragraph"]), text: x["text"]!, quote: x["evidence"] || null, checked: x["evidenceVerified"] === "yes" || x["evidenceVerified"] === "true", passage: paras[Number(x["paragraph"]) - 1]?.slice(0, 280) ?? null, answers: answers.filter((a) => a["note"] === x["key"]).map((a) => ({ response: a["response"]!, comment: a["comment"]! })) })), disagreements: (Array.isArray(t["disagreements"]) ? t["disagreements"] as string[] : []).map((x) => L.plainNames(b, x)) };
  }
  private universe(id: string) {
    const v = this.vault, u = loadUniverse(v, id), name = (x: string) => u.characters.find((c) => c.id === x)?.name ?? x, titles = new Map(L.overview(v).books.map((b) => [b.slug, b.title]));
    const live = <T extends { status: string }>(xs: readonly T[]) => xs.filter((x) => x.status === "accepted");
    let conflicts: string[] = [], links: { book: string; title: string; person: string; name: string; candidates: { id: string; name: string }[] }[] = [];
    try { conflicts = conflictsIn(u, new Timeline(v, u.books)).map((c) => `${name(c.about)}: "${c.texts[0]}" and "${c.texts[1]}"`); links = possibleLinks(v, u).map((l) => ({ book: l.book, title: titles.get(l.book) ?? l.book, person: l.character, name: l.name, candidates: l.candidates.map((c) => ({ id: c, name: name(c) })) })); } catch (e) { conflicts = [plainError(e).message]; }
    return { id, title: u.title, problems: u.problems, conflicts, links, books: u.books.map((b) => ({ slug: b.book, title: titles.get(b.book) ?? b.book })), others: L.overview(v).books.filter((b) => !b.universe && b.standing !== "previous-draft").map((b) => ({ slug: b.slug, title: b.title })),
      characters: u.characters.map((c) => ({ id: c.id, name: c.name, in: c.appearsAs.map((a) => titles.get(a.split("/")[0]!) ?? a), entries: live(c.entries).map((e) => ({ what: e.aspect.replace(/-/g, " "), text: e.text })) })),
      relationships: live(u.ties).map((t) => ({ between: t.members.map(name).join(" and "), what: t.dimension.replace(/-/g, " "), text: t.text })), truths: live(u.truths).map((t) => ({ about: t.about, text: t.text, planned: t.planned })), knowledge: live(u.knowledge).map((k) => ({ who: name(k.holder), about: k.about, state: k.state, text: k.text })), decisions: live(u.decisions).map((d) => ({ subject: d.subject, text: d.text })),
      waiting: R.universeWaiting(v, id).map(({ content, ...w }) => ({ ...w, token: this.confirm.issue(`decide ${w.key}`, content) })) };
  }
  private shared(i: In): void {
    const id = s(i, "id"), k = s(i, "kind"), text = s(i, "text").trim(), need = (x: string, what: string) => { if (!x.trim()) throw new Error(`USAGE: ${what}`); return x.trim(); };
    need(text, "write what should be recorded");
    const add = (file: "truths" | "decisions" | "relationships" | "knowledge" | "character", row: R.SharedRow, who?: string) => R.addShared(this.vault, id, { file, row, ...(who ? { who } : {}) }, this.clock);
    if (k === "truth") add("truths", { about: need(s(i, "about"), "say what it is about"), text });
    else if (k === "decision") add("decisions", { subject: need(s(i, "about"), "say what it is about"), text });
    else if (k === "character") add("character", { aspect: s(i, "aspect") || "history", text }, need(s(i, "who"), "choose a person"));
    else if (k === "relationship") add("relationships", { members: [need(s(i, "a"), "choose two people"), need(s(i, "b"), "choose two people")], kind: s(i, "tie") || "other", dimension: s(i, "dimension") || "shared-history", perspective: "shared", text });
    else if (k === "knowledge") add("knowledge", { holder: need(s(i, "who"), "choose a person"), about: need(s(i, "about"), "say what it is about"), state: s(i, "state") || "knows", basis: "direct", text });
    else throw new Error("USAGE: choose what to record");
  }
  /** Facts about the program, for a problem report. No title, name, folder, address, key or text of any kind. */
  private diagnostics(): string {
    const v = this.settings.current, ok = v && L.lookAt(v).state === "library";
    let books = 0, waiting = 0;
    if (ok) { try { const o = L.overview(v); books = o.books.length; waiting = o.interrupted; } catch { /* reported as unreadable below */ books = -1; } }
    return [`FictionWriter ${VERSION}`, `Node ${process.versions.node}, ${process.platform} ${process.arch}, Windows build ${os.release()}`, `Library open: ${ok ? "yes" : v ? "no, its folder cannot be read" : "no"}`, `Books: ${books < 0 ? "cannot be read" : books}`, `Interrupted saves: ${waiting}`, `Connection kinds set up: ${this.settings.connections.map((c) => c.provider).join(", ") || "none"}`, `A connection is switched on: ${this.settings.active ? "yes" : "no"}`, `Settings problem: ${this.problem ? "yes" : "no"}`, "", "This report leaves out your name, titles, folders, story text, addresses and keys."].join("\n");
  }
}
