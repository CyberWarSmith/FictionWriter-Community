/**
 * Story records and suggestions. Two ways in, and they stay apart:
 *   the author fills in a form: that is the author's own decision, so it counts at once;
 *   anyone else, person or program, can only suggest: a suggestion has no effect until the author accepts it.
 */
import * as path from "node:path";
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import { decideProposal, listProposals, propose, type AuthorPresence } from "../adapters/vault/authoring.js";
import type { DecisionSource } from "../adapters/vault/decision.js";
import { loadBook, type VBook } from "../adapters/vault/load.js";
import { decidePlan, loadPlan, proposePlan, DEV_TOPICS } from "../adapters/vault/planning.js";
import { proposePreference } from "../adapters/vault/preferences.js";
import { adoptCharacter, BIBLE_FIELDS, bibleView, CHANNELS, decideStory, DIMENSIONS, ENTITY_KINDS, KNOWLEDGE_STATES, knowledgeAt, loadStory, newCharacter, proposeStory, relationshipHistory, worldAt, type StoryFile } from "../adapters/vault/story.js";
import { decideRule, loadStyle } from "../adapters/vault/style.js";
import { decideSeries, loadUniverse, proposeSeries, type SeriesFile } from "../adapters/vault/universe.js";
import { safeWrite } from "../adapters/vault/write.js";
import { serialiseYaml, type Plain } from "../adapters/vault/yaml.js";
import type { Suggestion } from "../ai/exchange.js";
import { digest } from "./confirm.js";
import { freshId, isStandIn, people, plainNames, sceneName, slugify, type Clock } from "./library.js";

type Row = Record<string, Plain>;
export type SharedRow = Row;
/** The author acting in the window. The presence object can be made only from a confirmation or a request in the author's own session. */
export const byAuthor = (vault: string): DecisionSource => ({ kind: "app", who: authorId(vault) });
const authorId = (vault: string): string => /^author:\s*(\S+)/m.exec(fs.readFileSync(path.join(vault, ".fictionwriter", "vault.yaml"), "utf8"))?.[1] ?? "author";
const need = (v: unknown, what: string): string => { const t = typeof v === "string" ? v.trim() : ""; if (!t) throw new Error(`USAGE: ${what}`); return t; };
const oneOf = <T extends string>(v: unknown, all: readonly T[], d: T): T => ((all as readonly unknown[]).includes(v) ? (v as T) : d);

// ---------- the author's own entries ----------

export function addCharacter(vault: string, slug: string, c: { name: string; about: string; pronouns?: string; public?: string; voice?: string }, clock: Clock): string {
  const b = loadBook(vault, slug), story = loadStory(b);
  const name = need(c.name, "give the character a name");
  const id = `ch-${freshId(name, "person", (x) => b.characters.some((y) => y.id === `ch-${x}`) || story.bibles.some((y) => y.character === `ch-${x}`))}`;
  const row: Row = { id, name, baseline: c.about?.trim() || "Not described yet." };
  for (const k of ["pronouns", "public", "voice"] as const) if (c[k]?.trim()) row[k] = c[k]!.trim();
  safeWrite(vault, `${b.rel}/bible/characters/${id.slice(3)}.md`, `---\n${serialiseYaml(row)}---\n`, { kind: "absent" }, { allowed: [`${b.rel}/bible/characters/`], op: "new-character", actor: "author", clock });
  return id;
}
function settle(vault: string, slug: string, id: string, clock: Clock): string { decideStory(vault, loadBook(vault, slug), id, "accepted", byAuthor(vault), "terminal-only", clock); return id; }
const anyScene = (b: VBook, want: unknown): string => { const s = b.scenes.find((x) => x.id === want) ?? (want ? undefined : b.scenes[0]); if (!s) throw new Error("SCENE_NEEDED: this needs a place in the story. Add a scene first, or choose one"); return s.id; };

export function addTrait(vault: string, slug: string, who: string, o: { field: string; text: string; from?: string }, clock: Clock): string {
  return settle(vault, slug, proposeStory(vault, loadBook(vault, slug), `characters/${who}` as StoryFile, { field: oneOf(o.field, BIBLE_FIELDS, "history"), text: need(o.text, "say what should be recorded"), origin: "author", ...(o.from ? { from: o.from } : {}) }, clock), clock);
}
export function addRelationship(vault: string, slug: string, o: { a: string; b: string; scene?: string; dimension: string; view: string; text: string }, clock: Clock): string {
  const b = loadBook(vault, slug);
  if (o.a === o.b) throw new Error("USAGE: choose two different people");
  return settle(vault, slug, proposeStory(vault, b, "relationships", { members: [o.a, o.b], scene: anyScene(b, o.scene), dimension: oneOf(o.dimension, DIMENSIONS, "shared-history"), perspective: o.view === o.a || o.view === o.b ? o.view : "shared", change: need(o.text, "say what is so, or what changed"), origin: "author" }, clock), clock);
}
function worldEntry(vault: string, b: VBook, o: { name: string; kind?: string; about: string; detail?: string; scene?: string }, origin: "author" | "assistant", clock: Clock): string {
  const name = need(o.name, "give it a name");
  const old = loadStory(b).world.find((w) => w.name.toLowerCase() === name.toLowerCase());
  const ids = loadStory(b).world.map((w) => w.id);
  return proposeStory(vault, b, "world", { entity: old?.id ?? `we-${freshId(name, "thing", (x) => ids.includes(`we-${x}`))}`, entityName: name, entityKind: oneOf(o.kind, ENTITY_KINDS, "other"), key: o.detail?.trim() || "about", value: need(o.about, "say what is true about it"), kind: "constant", from: anyScene(b, o.scene), origin }, clock);
}
export function addWorld(vault: string, slug: string, o: { name: string; kind?: string; about: string; detail?: string; scene?: string }, clock: Clock): string { return settle(vault, slug, worldEntry(vault, loadBook(vault, slug), o, "author", clock), clock); }
export function addKnowledge(vault: string, slug: string, o: { who: string; state: string; text: string; scene?: string; channel?: string }, clock: Clock): string {
  const b = loadBook(vault, slug), scene = anyScene(b, o.scene);
  return settle(vault, slug, proposeStory(vault, b, "knowledge", { scene, content: need(o.text, "say what they know or believe"), channel: oneOf(o.channel, CHANNELS, "observed"), source: scene, truth: "unknown", recipients: [{ character: need(o.who, "choose a person"), state: oneOf(o.state, KNOWLEDGE_STATES, "knows") }], origin: "author" }, clock), clock);
}
/** A settled fact, open or secret, with the people who know it from a given scene on. The program checks scenes against it. */
export function addFact(vault: string, slug: string, o: { subject: string; key: string; value: string; scene?: string; secret?: boolean; words?: string; knownBy?: string[]; learnedIn?: string }, who: AuthorPresence, clock: Clock): string {
  const b = loadBook(vault, slug), scene = anyScene(b, o.scene);
  const key = need(o.key, "say what the fact is about");
  if (!b.characters.some((c) => c.id === o.subject) || isStandIn(o.subject)) throw new Error("PERSON_NEEDED: choose the person this fact is about. Truths about places, objects and rules go under World");
  const id = `ft-${freshId(`${key}`, "fact", (x) => b.facts.some((f) => f.id === `ft-${x}`))}`;
  const p = propose(vault, slug, { kind: "fact", origin: "author", record: { id, subject: need(o.subject, "say who or what this is about"), key, value: need(o.value, "say what is true"), source: `author, ${clock().toISOString().slice(0, 10)}`, fromScene: scene, visibility: o.secret ? "secret" : "open", ...(o.words?.trim() ? { match: o.words.trim() } : {}) }, rationale: "Entered by the author" });
  decideProposal(vault, slug, p.id, "accepted", who, clock);
  for (const c of o.knownBy ?? []) knowsFact(vault, slug, c, id, o.learnedIn ?? scene, who, clock);
  return id;
}
/** Records that a person knows a settled fact from this scene on, keeping what they knew before. */
export function knowsFact(vault: string, slug: string, who: string, fact: string, scene: string, by: AuthorPresence, clock: Clock): void {
  const b = loadBook(vault, slug), at = b.scenes.findIndex((s) => s.id === scene);
  if (at < 0 || !b.characters.some((c) => c.id === who) || !b.facts.some((f) => f.id === fact)) throw new Error("USAGE: choose a person, a fact and a scene in this book");
  const earlier = b.explicitStates.filter((s) => s.characterId === who && b.scenes.findIndex((x) => x.id === s.fromScene) <= at).at(-1);
  const p = propose(vault, slug, { kind: "state", origin: "author", record: { characterId: who, fromScene: scene, condition: earlier?.condition ?? "as before", knows: [...new Set([...(earlier?.knows ?? []), fact])] }, rationale: "Entered by the author" });
  decideProposal(vault, slug, p.id, "accepted", by, clock);
}
export function addEvent(vault: string, slug: string, o: { day: number; text: string; scene?: string }, who: AuthorPresence, clock: Clock): string {
  const b = loadBook(vault, slug);
  if (!Number.isInteger(o.day)) throw new Error("USAGE: the story day is a whole number");
  const id = `tl-${freshId(o.text, "event", (x) => b.timeline.some((t) => t.id === `tl-${x}`))}`;
  const p = propose(vault, slug, { kind: "timeline", origin: "author", record: { id, storyDay: String(o.day), ...(o.scene ? { scene: o.scene } : {}), summary: need(o.text, "say what happens") }, rationale: "Entered by the author" });
  decideProposal(vault, slug, p.id, "accepted", who, clock);
  return id;
}
export function addPlan(vault: string, slug: string, o: { type: "development" | "setup" | "card"; topic?: string; text?: string; open?: boolean; scene?: string; payoff?: string; entry?: string; exit?: string; words?: number }, clock: Clock): string {
  const b = loadBook(vault, slug);
  const row: Row & { type: string } = { type: o.type, origin: "author" };
  if (o.type === "development") { row["topic"] = oneOf(o.topic, DEV_TOPICS, "other"); row["text"] = need(o.text, "say what you have decided, or what is still open"); }
  else if (o.type === "setup") { row["scene"] = anyScene(b, o.scene); row["text"] = need(o.text, "say what is set up"); if (o.payoff) row["payoffScene"] = o.payoff; }
  else { row["scene"] = anyScene(b, o.scene); if (o.entry?.trim()) row["entry"] = o.entry.trim(); if (o.exit?.trim()) row["exit"] = o.exit.trim(); if (o.words) row["wordBudget"] = String(Math.round(o.words)); if (o.text?.trim()) row["pacing"] = o.text.trim(); }
  const id = proposePlan(vault, b, row, clock, { open: o.open === true });
  if (!o.open) decidePlan(vault, loadBook(vault, slug), id, "accepted", byAuthor(vault), "terminal-only", clock);
  return id;
}

// ---------- suggestions ----------

/** Files one of an assistant's suggestions. It can only ever become a suggestion. */
export function fileSuggestion(vault: string, slug: string, s: Suggestion, scene: string | null, clock: Clock): string {
  const b = loadBook(vault, slug), f = s.fields, about = f["about"] ?? "";
  const find = (n: string | undefined) => { const q = (n ?? "").trim().toLowerCase(); return q ? people(b).find((c) => c.name.toLowerCase() === q || c.aliases.some((a) => a.toLowerCase() === q)) ?? (() => { const m = people(b).filter((c) => c.name.toLowerCase().split(/\s+/)[0] === q.split(/\s+/)[0]); return m.length === 1 ? m[0] : undefined; })() : undefined; };
  const at = b.scenes.some((x) => x.id === scene) ? scene! : b.scenes[0]?.id;
  const idea = (text: string, open = false) => proposePlan(vault, b, { type: "development", topic: oneOf(slugify(f["topic"] ?? ""), DEV_TOPICS, "other"), text, origin: "assistant" }, clock, { open });
  switch (s.kind) {
    case "character": {
      const c = find(f["name"]);
      if (c) return proposeStory(vault, b, `characters/${c.id}` as StoryFile, { field: "history", text: about, origin: "assistant" }, clock);
      if (!f["name"]?.trim()) return idea(about);
      const st = loadStory(b);
      return newCharacter(vault, b, { id: `ch-${freshId(f["name"], "person", (x) => b.characters.some((y) => y.id === `ch-${x}`) || st.bibles.some((y) => y.character === `ch-${x}`))}`, name: f["name"].trim(), summary: about }, clock);
    }
    case "relationship": {
      const two = (f["between"] ?? "").split(/\s*(?:,|&|\+|\band\b)\s*/i).map(find).filter((x) => !!x);
      return two.length === 2 && two[0] !== two[1] && at ? proposeStory(vault, b, "relationships", { members: two.map((x) => x!.id), scene: at, dimension: "shared-history", perspective: "shared", change: about, origin: "assistant" }, clock) : idea(`${f["between"] ? `${f["between"]}: ` : ""}${about}`);
    }
    case "world": return at && f["name"] ? worldEntry(vault, b, { name: f["name"], about, scene: at }, "assistant", clock) : idea(`${f["name"] ? `${f["name"]}: ` : ""}${about}`);
    case "knowledge": { const c = find(f["who"]); return c && at ? proposeStory(vault, b, "knowledge", { scene: at, content: about, channel: oneOf(f["how"], CHANNELS, "observed"), source: at, truth: "unknown", recipients: [{ character: c.id, state: "knows" }], origin: "assistant" }, clock) : idea(`${f["who"] ? `${f["who"]}: ` : ""}${about}`); }
    case "timeline": { const d = Number(/-?\d+/.exec(f["day"] ?? "")?.[0]); return Number.isInteger(d) ? propose(vault, slug, { kind: "timeline", origin: "assistant", record: { id: `tl-${freshId(about, "event", (x) => b.timeline.some((t) => t.id === `tl-${x}`))}`, storyDay: String(d), summary: about }, rationale: `Day ${d}: ${about}` }).id : idea(about); }
    case "question": return idea(about, true);
    case "preference": return proposePreference(vault, { text: about, scope: "general", type: /^\s*(never|always|no\b)/i.test(about) ? "REQUIRE" : "PREFER", origin: "assistant-suggestion" }, clock);
    default: return idea(about);
  }
}

export interface Waiting { readonly key: string; readonly kind: string; readonly text: string; readonly detail: string; readonly from: string; readonly stale: boolean; readonly content: string }
/** Everything waiting for the author. `content` identifies the exact record, so a decision fits only what was shown. */
export function waiting(vault: string, slug: string | null): Waiting[] {
  const out: Waiting[] = [];
  const add = (key: string, kind: string, text: string, detail: string, origin: string, rec: unknown, stale = false) => out.push({ key, kind, text, detail, from: origin === "author" ? "you" : origin === "table-read" ? "a table read" : "an assistant", stale, content: digest(rec) });
  if (slug) {
    const b = loadBook(vault, slug), st = loadStory(b);
    const n = (id: string) => b.characters.find((c) => c.id === id)?.name ?? id;
    const old = (h: string | null, scene: string) => !!h && b.scenes.find((s) => s.id === scene)?.proseHash !== h;
    for (const x of st.bibles) {
      if (x.newCharacter?.status === "proposed") { const e = x.entries.find((y) => y.field === "identity"); add(`new:${x.character}`, "New character", `${x.newCharacter.name}: ${e?.text ?? ""}`, "Accepting adds this person to the book", e?.origin ?? "assistant", x); continue; }
      for (const e of x.entries.filter((y) => y.status === "proposed")) add(`story:${e.id}`, "Character", `${n(x.character)}: ${e.text}`, e.field.replace(/-/g, " "), e.origin, e);
    }
    for (const r of st.relationships.filter((x) => x.status === "proposed")) add(`story:${r.id}`, "Relationship", `${r.members.map(n).join(" and ")}: ${r.change}`, `${r.dimension.replace(/-/g, " ")}, ${r.perspective === "shared" ? "for both" : `as ${n(r.perspective)} sees it`}, from ${sceneName(b, r.scene)}`, r.origin, r, old(r.basedOnHash, r.scene));
    for (const w of st.world) for (const a of w.attributes.filter((x) => x.status === "proposed")) add(`story:${a.id}`, "World", `${w.name}: ${a.value}`, `${a.key}, from ${sceneName(b, a.from)}`, a.origin, a, old(a.basedOnHash, a.from));
    for (const k of st.knowledge.filter((x) => x.status === "proposed")) add(`story:${k.id}`, "Who knows what", `${k.recipients.map((r) => `${n(r.character)} ${r.state}`).join(", ")}: ${k.content}`, `from ${sceneName(b, k.scene)}`, k.origin, k, old(k.basedOnHash, k.scene));
    for (const p of loadPlan(b).entries.filter((e) => e.status === "proposed")) add(`plan:${p.id}`, "Plan", p.text || [p.entry, p.exit].filter(Boolean).join(" to "), (p.topic ?? p.type).replace(/-/g, " "), p.origin, p);
    for (const p of listProposals(b).filter((x) => x.authorDecision === "pending")) add(`canon:${p.id}`, p.kind === "timeline" ? "Timeline" : "Settled fact", plainNames(b, p.rationale || Object.values(p.record).filter((x) => typeof x === "string").join(", ")), "Accepting makes this a settled part of the story", p.origin, { id: p.id, sha: p.rawSha }, !!p.basedOnScene && old(p.basedOnHash, p.basedOnScene));
    if (b.series) out.push(...universeWaiting(vault, b.series));
  }
  for (const r of loadStyle(vault).rules.filter((x) => x.status === "proposed")) add(`rule:${r.id}`, "Writing preference", r.text, r.scope === "general" ? "everywhere" : r.scope.replace(":", " "), "assistant", r);
  return out;
}
export function universeWaiting(vault: string, id: string): Waiting[] {
  const u = loadUniverse(vault, id), n = (x: string) => u.characters.find((c) => c.id === x)?.name ?? x;
  const w = (r: { id: string }, kind: string, text: string, detail: string): Waiting => ({ key: `universe:${id}:${r.id}`, kind, text, detail, from: "an assistant or an import", stale: false, content: digest(r) });
  const p = <T extends { status: string }>(xs: readonly T[]) => xs.filter((x) => x.status === "proposed");
  return [
    ...u.characters.flatMap((c) => [...p(c.entries).map((e) => w(e, "Shared character", `${c.name}: ${e.text}`, e.aspect.replace(/-/g, " "))), ...p(c.names).map((e) => w(e, "Shared character", `${c.name} is also called ${e.text}`, e.form))]),
    ...p(u.ties).map((t) => w(t, "Shared relationship", `${t.members.map(n).join(" and ")}: ${t.text}`, t.dimension.replace(/-/g, " "))), ...p(u.truths).map((t) => w(t, "Shared truth", `${t.about}: ${t.text}`, "")),
    ...p(u.knowledge).map((k) => w(k, "Who knows what", `${n(k.holder)}: ${k.text}`, k.about)), ...p(u.decisions).map((d) => w(d, "Decision", `${d.subject}: ${d.text}`, "")),
  ];
}
/** Only the author reaches this. The caller must already have matched the confirmation to `content`. */
export function decide(vault: string, slug: string | null, key: string, yes: boolean, who: AuthorPresence, clock: Clock): void {
  const [kind, id, rest] = key.split(":") as [string, string, string | undefined];
  const src = byAuthor(vault);
  const book = () => { if (!slug) throw new Error("USAGE: open the book first"); return loadBook(vault, slug); };
  if (kind === "story") decideStory(vault, book(), id, yes ? "accepted" : "rejected", src, "terminal-only", clock);
  else if (kind === "plan") decidePlan(vault, book(), id, yes ? "accepted" : "rejected", src, "terminal-only", clock);
  else if (kind === "canon") decideProposal(vault, slug!, id, yes ? "accepted" : "rejected", who, clock);
  else if (kind === "rule") decideRule(vault, id, yes ? "approved" : "rejected", src, clock);
  else if (kind === "universe" && rest) decideSeries(vault, id, rest, yes ? "accepted" : "rejected", src, clock);
  else if (kind === "new") {
    const e = loadStory(book()).bibles.find((x) => x.character === id)?.entries.filter((x) => x.field === "identity" && x.status === "proposed") ?? [];
    for (const x of e) decideStory(vault, book(), x.id, yes ? "accepted" : "rejected", src, "terminal-only", clock);
    if (yes) adoptCharacter(vault, book(), id, src, "terminal-only", {}, clock); else rejectNew(vault, book(), id, clock);
  } else throw new Error(`UNKNOWN_RECORD: ${key}`);
}
function rejectNew(vault: string, b: VBook, id: string, clock: Clock): void {
  const rel = `${b.rel}/story/characters/${id}.yaml`, abs = path.join(vault, rel), t = fs.readFileSync(abs, "utf8");
  const next = t.replace(/^status: "?proposed"?$/m, "status: rejected");
  if (next !== t) safeWrite(vault, rel, next, { kind: "sha256", value: digestFile(abs) }, { allowed: [`${b.rel}/story/`], op: "reject-character", actor: "author", clock });
}
const digestFile = (abs: string) => createHash("sha256").update(fs.readFileSync(abs)).digest("hex");

// ---------- looking things up ----------

export function character(vault: string, slug: string, id: string, scene: string | null) {
  const b = loadBook(vault, slug), c = b.characters.find((x) => x.id === id), st = loadStory(b);
  if (!c) throw new Error("UNKNOWN_CHARACTER: that person is not in the book");
  const at = scene && b.scenes.some((s) => s.id === scene) ? scene : b.scenes.at(-1)?.id ?? null;
  const facts = at ? b.explicitStates.filter((s) => s.characterId === id && b.scenes.findIndex((x) => x.id === s.fromScene) <= b.scenes.findIndex((x) => x.id === at)).at(-1)?.knows ?? [] : [];
  return {
    id, name: c.name, about: c.baseline, voice: c.voice, public: c.public, pronouns: c.pronouns, aliases: c.aliases,
    entries: bibleView(st, id).filter((e) => e.field !== "identity").map((e) => ({ field: e.field.replace(/-/g, " "), text: e.text })),
    knows: at ? [...facts.map((f) => { const x = b.facts.find((y) => y.id === f); return { state: "knows", text: x ? `${b.characters.find((y) => y.id === x.subject)?.name ?? x.subject}, ${x.key}: ${x.value}` : f }; }), ...knowledgeAt(b, st, id, at).filter((k) => k.event).map((k) => ({ state: k.state, text: k.content }))] : [],
    relationships: people(b).filter((o) => o.id !== id).map((o) => ({ with: o.name, id: o.id, history: relationshipHistory(b, st, id, o.id, at).map((r) => ({ scene: sceneName(b, r.scene), what: r.dimension.replace(/-/g, " "), view: r.perspective === "shared" ? "both" : b.characters.find((x) => x.id === r.perspective)?.name ?? "", text: r.change })) })).filter((r) => r.history.length),
    scenes: b.scenes.filter((s) => s.pov === id || (s.cast ?? []).includes(id)).map((s) => ({ id: s.id, name: sceneName(b, s.id) })), asOf: at ? sceneName(b, at) : null,
  };
}
export function story(vault: string, slug: string) {
  const b = loadBook(vault, slug), st = loadStory(b), plan = loadPlan(b).entries, last = b.scenes.at(-1)?.id;
  const n = (id: string) => (isStandIn(id) ? "nobody yet" : b.characters.find((c) => c.id === id)?.name ?? id);
  return {
    people: people(b).map((c) => ({ id: c.id, name: c.name, about: c.baseline })), scenes: b.scenes.map((s) => ({ id: s.id, name: sceneName(b, s.id), day: s.storyDay, pov: isStandIn(s.pov) ? null : n(s.pov), purpose: s.purpose === "Not decided yet" ? "" : s.purpose, written: !!s.body.trim() })),
    relationships: st.relationships.filter((r) => r.status === "accepted").map((r) => ({ between: r.members.map(n).join(" and "), what: r.dimension.replace(/-/g, " "), view: r.perspective === "shared" ? "both" : n(r.perspective), text: r.change, scene: sceneName(b, r.scene) })),
    world: last ? worldAt(b, st, last, null).filter((w) => w.attributes.length).map((w) => ({ name: w.entity.name, kind: w.entity.kind, facts: w.attributes.map((a) => ({ what: a.key, text: a.value })) })) : [],
    facts: b.facts.map((f) => ({ id: f.id, about: isStandIn(f.subject) ? "" : n(f.subject), what: f.key, value: f.value, secret: f.visibility === "secret", from: sceneName(b, f.fromScene), knownBy: people(b).filter((c) => b.explicitStates.some((s) => s.characterId === c.id && s.knows.includes(f.id))).map((c) => c.name) })),
    timeline: [...b.timeline].sort((x, y) => x.storyDay - y.storyDay).map((t) => ({ day: t.storyDay, text: t.summary, scene: t.scene ? sceneName(b, t.scene) : null })),
    decided: plan.filter((e) => e.type === "development" && e.status === "accepted").map((e) => ({ id: e.id, topic: e.topic!.replace(/-/g, " "), text: e.text })), open: plan.filter((e) => e.status === "open").map((e) => ({ id: e.id, topic: (e.topic ?? "").replace(/-/g, " "), text: e.text })),
    setups: plan.filter((e) => e.type === "setup" && e.status === "accepted").map((e) => ({ text: e.text, scene: sceneName(b, e.scene), payoff: e.payoffScene ? sceneName(b, e.payoffScene) : null })),
    cards: plan.filter((e) => e.type === "card" && e.status === "accepted").map((e) => ({ scene: e.scene, entry: e.entry, exit: e.exit, words: e.wordBudget, note: e.pacing })),
    choices: { topics: DEV_TOPICS, dimensions: DIMENSIONS, fields: BIBLE_FIELDS.filter((f) => f !== "identity"), kinds: ENTITY_KINDS, states: KNOWLEDGE_STATES, channels: CHANNELS },
  };
}
/** Settles an open question with the author's answer. */
export function answerOpen(vault: string, slug: string, id: string, text: string, clock: Clock): void {
  const b = loadBook(vault, slug), q = loadPlan(b).entries.find((e) => e.id === id && e.status === "open");
  if (!q) throw new Error("UNKNOWN_RECORD: that question is no longer open");
  addPlan(vault, slug, { type: "development", topic: q.topic ?? "other", text: `${q.text} ${need(text, "give your answer")}` }, clock);
  decidePlan(vault, loadBook(vault, slug), id, "rejected", byAuthor(vault), "terminal-only", clock);
}
export function addShared(vault: string, id: string, o: { file: "truths" | "decisions" | "relationships" | "knowledge" | "character"; who?: string; row: Row }, clock: Clock): void {
  const u = loadUniverse(vault, id);
  if (!u.books.length) throw new Error("BOOK_NEEDED: put a book in this universe first, so that there is a point in the story to begin from");
  const row: Row = { at: `${u.books[0]!.book}@open`, ...o.row };
  const f = (o.file === "character" ? `characters/${o.who ?? ""}` : o.file) as SeriesFile;
  const rid = proposeSeries(vault, id, f, row, clock);
  decideSeries(vault, id, rid, "accepted", byAuthor(vault), clock);
}
