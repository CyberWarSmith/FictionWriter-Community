/**
 * Novel development and scene planning. Format fw-plan-1.
 * Deterministic; no model. A plan is guidance and a statement of intent, never permission to draft.
 *
 * books/<slug>/story/plan.yaml holds a list of entries, each with a `type`:
 *   development  one topic of the book's development (premise, tone, dramatic question, ...): proposed,
 *                accepted, rejected, or OPEN (an unresolved question kept unresolved). May carry
 *                alternatives, each with its consequences.
 *   arc          a character, relationship or plot arc, with optional beats at scenes.
 *   setup        a setup and (optionally) its payoff scene; an unpaid setup is an outstanding promise.
 *   card         extra scene-card detail for an existing scene: emotional entry and exit, word budget, pacing.
 *   alternative  an alternative scene proposal (not a scene; never drafted from).
 * No entry is approved automatically. Nothing here enforces a template structure: no acts, beats or
 * conflicts are required or suggested by the software.
 *
 * Impact analysis: a proposed move, removal or insertion is applied to an in-memory copy of the
 * compiled book; the core validator runs before and after, and the differences are explained in plain
 * language, with plan-level checks (setup after payoff, chronology running backwards, records tied to
 * a removed scene). Files are never moved by the analysis.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { parseYaml, toPlain, serialiseYaml, type Plain } from "./yaml.js";
import { decodeStrict } from "./text.js";
import { safeWrite, rawSha } from "./write.js";
import { decidedByText, type DecisionSource } from "./decision.js";
import { compile, type VBook } from "./load.js";
import { validate } from "../../core/report.js";
import { explainIssue } from "../../explain/explain.js";
import { loadStory, storyDir } from "./story.js";

export const PLAN_FORMAT = "fw-plan-1";
export const PLAN_TYPES = ["development", "arc", "setup", "card", "alternative"] as const;
export const DEV_TOPICS = [
  "premise", "genre", "readership", "tone", "setting", "viewpoint", "principal-characters", "supporting-cast", "relationship-structure",
  "dramatic-question", "personal-stakes", "external-pressures", "internal-tensions", "emotional-destination", "opening", "ending",
  "themes", "target-length", "constraints", "other",
] as const;
export const PLAN_STATUS = ["proposed", "accepted", "rejected", "open", "superseded"] as const;

export interface Alternative { readonly label: string; readonly text: string; readonly consequences: string }
export interface PlanEntry {
  readonly id: string;
  readonly type: (typeof PLAN_TYPES)[number];
  readonly status: (typeof PLAN_STATUS)[number];
  readonly topic: string | null;
  readonly text: string;
  readonly alternatives: readonly Alternative[];
  readonly scene: string | null;
  readonly payoffScene: string | null;
  readonly kind: string | null;
  readonly subject: string | null;
  readonly entry: string | null;
  readonly exit: string | null;
  readonly wordBudget: number | null;
  readonly pacing: string | null;
  readonly beats: readonly { scene: string; text: string }[];
  readonly decidedBy: string | null;
  readonly authorWords: string | null;
  readonly origin: string;
  readonly supersedes: string | null;
}

type PMap = Record<string, Plain>;
const isMap = (x: Plain | undefined): x is PMap => typeof x === "object" && x !== null && !Array.isArray(x);
const sv = (m: PMap, k: string): string | null => (typeof m[k] === "string" ? (m[k] as string) : null);
const planFile = (book: VBook) => path.join(storyDir(book), "plan.yaml");
const planRel = (book: VBook) => `${book.rel}/story/plan.yaml`;

function readRaw(book: VBook): PMap[] {
  const abs = planFile(book);
  if (!fs.existsSync(abs)) return [];
  const raw = decodeStrict(fs.readFileSync(abs));
  if (raw.split("\n").every((l) => l.trim() === "" || l.trim().startsWith("#"))) return [];
  const p = toPlain(parseYaml(raw));
  if (!Array.isArray(p)) throw new Error("plan.yaml: expected a list");
  return p.map((x, i) => { if (!isMap(x)) throw new Error(`plan[${i}]: expected a record`); return x; });
}

export function loadPlan(book: VBook): { entries: PlanEntry[]; problems: string[] } {
  const problems: string[] = [];
  const entries: PlanEntry[] = [];
  let raw: PMap[] = [];
  try { raw = readRaw(book); } catch (e) { return { entries, problems: [e instanceof Error ? e.message : "plan.yaml invalid"] }; }
  const sceneIds = new Set(book.scenes.map((s) => s.id));
  raw.forEach((m, i) => {
    const w = `plan[${i}]`;
    const type = sv(m, "type");
    const status = sv(m, "status") ?? "proposed";
    if (!type || !(PLAN_TYPES as readonly string[]).includes(type)) { problems.push(`${w}: type must be one of ${PLAN_TYPES.join(", ")}`); return; }
    if (!(PLAN_STATUS as readonly string[]).includes(status)) { problems.push(`${w}: status must be one of ${PLAN_STATUS.join(", ")}`); return; }
    const id = sv(m, "id");
    if (!id) { problems.push(`${w}: id is required`); return; }
    const topic = sv(m, "topic");
    if (type === "development" && (!topic || !(DEV_TOPICS as readonly string[]).includes(topic))) { problems.push(`${w} (${id}): topic must be one of ${DEV_TOPICS.join(", ")}`); return; }
    const scene = sv(m, "scene");
    if ((type === "card" || type === "setup") && (!scene || !sceneIds.has(scene))) { problems.push(`${w} (${id}): scene ${scene ?? "(none)"} is not in the reading order`); return; }
    const payoffScene = sv(m, "payoffScene");
    if (payoffScene && !sceneIds.has(payoffScene)) problems.push(`${w} (${id}): payoff scene ${payoffScene} is not in the reading order`);
    if (status === "accepted" && !sv(m, "decidedBy")) { problems.push(`${w} (${id}): accepted without a recorded decision`); return; }
    const wb = sv(m, "wordBudget");
    const alts = Array.isArray(m["alternatives"]) ? (m["alternatives"] as Plain[]).filter(isMap).map((a) => ({ label: sv(a, "label") ?? "", text: sv(a, "text") ?? "", consequences: sv(a, "consequences") ?? "" })) : [];
    const beats = Array.isArray(m["beats"]) ? (m["beats"] as Plain[]).filter(isMap).map((b) => ({ scene: sv(b, "scene") ?? "", text: sv(b, "text") ?? "" })) : [];
    entries.push({
      id, type: type as PlanEntry["type"], status: status as PlanEntry["status"], topic, text: sv(m, "text") ?? "", alternatives: alts, scene, payoffScene,
      kind: sv(m, "kind"), subject: sv(m, "subject"), entry: sv(m, "entry"), exit: sv(m, "exit"), wordBudget: wb && /^\d+$/.test(wb) ? Number(wb) : null,
      pacing: sv(m, "pacing"), beats, decidedBy: sv(m, "decidedBy"), authorWords: sv(m, "authorWords"), origin: sv(m, "origin") ?? "assistant", supersedes: sv(m, "supersedes"),
    });
  });
  const seen = new Set<string>();
  for (const e of entries) { if (seen.has(e.id)) problems.push(`duplicate id ${e.id}`); seen.add(e.id); }
  return { entries, problems };
}

function writePlan(vault: string, book: VBook, items: readonly Plain[], clock: () => Date): void {
  const abs = planFile(book);
  const body = items.length ? serialiseYaml({ items }).split("\n").slice(1).map((l) => l.slice(2)).join("\n") : "";
  const content = `# ${PLAN_FORMAT}. A plan is guidance, never permission to draft. Entries are proposals until the author decides; OPEN entries are questions kept open.\n${body}`;
  safeWrite(vault, planRel(book), content, fs.existsSync(abs) ? { kind: "sha256", value: rawSha(fs.readFileSync(abs)) } : { kind: "absent" }, { allowed: [`${book.rel}/story/`], op: "plan-record", actor: "assistant", clock });
}

/** Adds a plan entry as proposed (or open, for a question the author wants kept unresolved). Never accepted on creation. */
export function proposePlan(vault: string, book: VBook, entry: PMap & { type: string }, clock: () => Date, opts: { open?: boolean } = {}): string {
  const cur = readRaw(book);
  const prefix = ({ development: "DV-", arc: "AR-", setup: "SU-", card: "SC-", alternative: "AL-" } as Record<string, string>)[entry.type];
  if (!prefix) throw new Error(`PLAN_TYPE_INVALID: ${entry.type}`);
  const n = cur.map((m) => sv(m, "id") ?? "").filter((x) => x.startsWith(prefix)).map((x) => Number(x.slice(3))).filter(Number.isFinite);
  const id = `${prefix}${String((n.length ? Math.max(...n) : 0) + 1).padStart(4, "0")}`;
  const rec: PMap = { id, ...entry, status: opts.open ? "open" : "proposed" };
  delete rec["decidedBy"]; delete rec["authorWords"];
  writePlan(vault, book, [...cur, rec], clock);
  const after = loadPlan(book);
  if (after.problems.length) {
    writePlan(vault, book, cur, clock);
    throw new Error(`PLAN_RECORD_INVALID (not saved): ${after.problems.join("; ")}`);
  }
  return id;
}

export function decidePlan(vault: string, book: VBook, id: string, decision: "accepted" | "rejected" | "open", src: DecisionSource, policy: "transcribed-allowed" | "terminal-only", clock: () => Date, choose?: string): void {
  if (src.kind === "transcribed" && policy === "terminal-only") throw new Error("AUTHOR_TERMINAL_REQUIRED: this vault records plan decisions only from the author's own terminal");
  if (src.kind === "transcribed" && src.words.trim().length < 3) throw new Error("AUTHOR_WORDS_REQUIRED: record the author's own words for this decision");
  const cur = readRaw(book);
  const it = cur.find((m) => m["id"] === id);
  if (!it) throw new Error(`UNKNOWN_RECORD: ${id}`);
  if (it["status"] !== "proposed" && it["status"] !== "open") throw new Error(`ALREADY_DECIDED: ${id} is ${String(it["status"])}`);
  const next = cur.map((m) => {
    if (m !== it) return m;
    const o: PMap = { ...m, status: decision };
    if (decision !== "open") o["decidedBy"] = decidedByText(src, clock);
    if (src.kind === "transcribed") o["authorWords"] = src.words;
    if (choose) {
      // The author chose one of the offered alternatives: it becomes the text; the others stay recorded.
      const alts = Array.isArray(m["alternatives"]) ? (m["alternatives"] as Plain[]).filter(isMap) : [];
      const pick = alts.find((a) => a["label"] === choose);
      if (!pick) throw new Error(`UNKNOWN_ALTERNATIVE: ${choose}`);
      o["text"] = sv(pick, "text") ?? "";
      o["chosen"] = choose;
    }
    return o;
  });
  writePlan(vault, book, next, clock);
}

// ---------- reports ----------

export interface PlanReport {
  readonly development: { topic: string; accepted: string[]; proposed: string[]; open: string[] }[];
  readonly outstandingPromises: { id: string; text: string; scene: string }[];
  readonly cards: { scene: string; entry: string | null; exit: string | null; wordBudget: number | null; actualWords: number; pacing: string | null }[];
  readonly problems: string[];
}

export function planReport(book: VBook): PlanReport {
  const { entries, problems } = loadPlan(book);
  const live = entries.filter((e) => e.status !== "rejected" && e.status !== "superseded");
  const order = new Map(book.scenes.map((s, i) => [s.id, i]));
  const development = DEV_TOPICS.map((topic) => {
    const t = live.filter((e) => e.type === "development" && e.topic === topic);
    return { topic, accepted: t.filter((e) => e.status === "accepted").map((e) => e.text), proposed: t.filter((e) => e.status === "proposed").map((e) => `${e.id}: ${e.text}${e.alternatives.length ? ` (alternatives: ${e.alternatives.map((a) => a.label).join(", ")})` : ""}`), open: t.filter((e) => e.status === "open").map((e) => `${e.id}: ${e.text}`) };
  }).filter((d) => d.accepted.length + d.proposed.length + d.open.length > 0);
  const outstandingPromises = live.filter((e) => e.type === "setup" && e.status === "accepted" && !e.payoffScene).map((e) => ({ id: e.id, text: e.text, scene: e.scene! }));
  for (const e of live.filter((x) => x.type === "setup" && x.payoffScene && x.scene)) {
    if ((order.get(e.payoffScene!) ?? 0) <= (order.get(e.scene!) ?? 0)) problems.push(`${e.id}: the payoff (${e.payoffScene}) does not come after the setup (${e.scene})`);
  }
  const wordsOf = (t: string) => (t.match(/[\p{L}\p{N}][\p{L}\p{N}'\u2019-]*/gu) ?? []).length;
  const cards = live.filter((e) => e.type === "card").map((e) => ({ scene: e.scene!, entry: e.entry, exit: e.exit, wordBudget: e.wordBudget, actualWords: wordsOf(book.scenes.find((s) => s.id === e.scene)!.body), pacing: e.pacing }));
  return { development, outstandingPromises, cards, problems };
}

// ---------- impact analysis ----------

export type PlanChange = { op: "move"; scene: string; after: string | null } | { op: "remove"; scene: string } | { op: "insert"; id: string; after: string | null; storyDay?: number };

export interface Impact { readonly change: string; readonly newProblems: string[]; readonly resolved: string[]; readonly planWarnings: string[]; readonly recordsTouched: string[]; readonly note: string }

/** Plain-language consequences of a reading-order change, computed on an in-memory copy. Nothing on disk changes. */
export function impactOf(book: VBook, change: PlanChange): Impact {
  const compiled = compile(book);
  const env = JSON.parse(JSON.stringify(compiled.envelope)) as { book: { scenes: { id: string; storyDay?: number; text?: string }[]; approval: unknown } };
  env.book.approval = null;
  const before = validate(env).issues.filter((i) => !i.code.startsWith("APPROVAL"));
  const ids = env.book.scenes.map((s) => s.id);
  const idx = (id: string) => { const i = ids.indexOf(id); if (i < 0) throw new Error(`UNKNOWN_SCENE: ${id}`); return i; };
  const after = JSON.parse(JSON.stringify(env)) as typeof env;
  let label: string;
  if (change.op === "remove") {
    after.book.scenes.splice(idx(change.scene), 1);
    label = `remove ${change.scene}`;
  } else if (change.op === "move") {
    const [s] = after.book.scenes.splice(idx(change.scene), 1);
    const at = change.after === null ? 0 : after.book.scenes.findIndex((x) => x.id === change.after) + 1;
    if (change.after !== null && at === 0) throw new Error(`UNKNOWN_SCENE: ${change.after}`);
    after.book.scenes.splice(at, 0, s!);
    label = `move ${change.scene} ${change.after ? `after ${change.after}` : "to the start"}`;
  } else {
    if (ids.includes(change.id)) throw new Error(`SCENE_EXISTS: ${change.id}`);
    const at = change.after === null ? 0 : idx(change.after) + 1;
    const prevDay = at > 0 ? after.book.scenes[at - 1]!.storyDay : undefined;
    const prev = after.book.scenes[Math.max(0, at - 1)] as unknown as Record<string, unknown>;
    // A placeholder with no prose, claims, requirements or handoff: only its position matters here.
    after.book.scenes.splice(at, 0, { id: change.id, chapter: prev["chapter"], sequence: 0, storyDay: change.storyDay ?? (prev["storyDay"] as number | undefined) ?? 1, purpose: "(planned)", pov: prev["pov"], cast: [prev["pov"]], requires: [], claims: [], text: "", handoff: null } as never);
    label = `insert a new scene ${change.id} ${change.after ? `after ${change.after}` : "at the start"}`;
  }
  after.book.scenes.forEach((s, i) => { (s as unknown as Record<string, unknown>)["sequence"] = i + 1; });
  const afterIssues = validate(after).issues.filter((i) => !i.code.startsWith("APPROVAL") && !(change.op === "insert" && i.sceneId === change.id && i.code === "TEXT_EMPTY"));
  // Key findings by scene ID, not position, so a shifted scene is not reported as new and resolved.
  const keyIn = (e: typeof env) => (i: { code: string; path: string }) => `${i.code}|${i.path.replace(/^\/book\/scenes\/(\d+)/, (_, n: string) => `/book/scenes/${e.book.scenes[Number(n)]?.id ?? n}`)}`;
  const beforeKeys = new Set(before.map(keyIn(env)));
  const afterKeys = new Set(afterIssues.map(keyIn(after)));
  const key = { before: keyIn(env), after: keyIn(after) };
  const explain = (env2: unknown, i: (typeof afterIssues)[number], n: number) => explainIssue(env2 as never, i, n).title;
  const uniq = (xs: string[]) => [...new Set(xs)];
  const newProblems = uniq(afterIssues.filter((i) => !beforeKeys.has(key.after(i))).map((i, n) => explain(after, i, n)));
  const resolved = uniq(before.filter((i) => !afterKeys.has(key.before(i))).map((i, n) => explain(env, i, n)));
  // Plan-level checks.
  const planWarnings: string[] = [];
  const newOrder = new Map(after.book.scenes.map((s, i) => [s.id, i]));
  const days = after.book.scenes.map((s) => s.storyDay ?? 0);
  for (let i = 1; i < days.length; i++) if (days[i]! < days[i - 1]!) planWarnings.push(`Chronology would run backwards: ${after.book.scenes[i]!.id} (day ${days[i]}) would follow ${after.book.scenes[i - 1]!.id} (day ${days[i - 1]}). Non-linear chronology is not supported yet; this would read as a flashback without any marker.`);
  const plan = loadPlan(book).entries.filter((e) => e.status === "accepted" || e.status === "proposed");
  for (const e of plan.filter((x) => x.type === "setup")) {
    if (e.scene && !newOrder.has(e.scene)) planWarnings.push(`Setup ${e.id} ("${e.text}") happens in the removed scene; its payoff${e.payoffScene ? ` in ${e.payoffScene}` : ""} would have nothing to pay off.`);
    else if (e.payoffScene && !newOrder.has(e.payoffScene)) planWarnings.push(`Setup ${e.id} ("${e.text}") would lose its payoff scene and become an outstanding promise.`);
    else if (e.scene && e.payoffScene && newOrder.get(e.payoffScene)! <= newOrder.get(e.scene)!) planWarnings.push(`Setup ${e.id} ("${e.text}"): the payoff in ${e.payoffScene} would come before the setup in ${e.scene}.`);
  }
  for (const e of plan.filter((x) => x.type === "card" && x.scene && !newOrder.has(x.scene))) planWarnings.push(`Scene card ${e.id} belongs to the removed scene.`);
  const story = loadStory(book);
  const recordsTouched: string[] = [];
  const gone = (s: string | null) => s !== null && !newOrder.has(s);
  for (const k of story.knowledge.filter((x) => x.status !== "rejected")) if (gone(k.scene) || gone(k.effective)) recordsTouched.push(`Knowledge event ${k.id} ("${k.content}") is tied to the removed scene.`);
  for (const r of story.relationships.filter((x) => x.status !== "rejected")) if (gone(r.scene)) recordsTouched.push(`Relationship change ${r.id} ("${r.change}") is tied to the removed scene.`);
  for (const ent of story.world) for (const a of ent.attributes) {
    if (gone(a.from) || gone(a.until)) recordsTouched.push(`World fact ${a.id} (${ent.name}: ${a.key}) starts or ends at the removed scene.`);
    else if (a.until && newOrder.get(a.until)! <= newOrder.get(a.from)!) planWarnings.push(`World fact ${a.id} (${ent.name}: ${a.key}) would end before it begins.`);
  }
  for (const k of story.knowledge.filter((x) => x.status === "accepted" && newOrder.has(x.effective))) {
    const later = book.scenes.filter((s) => newOrder.get(s.id)! < newOrder.get(k.effective)! && (book.scenes.findIndex((x) => x.id === s.id) > book.scenes.findIndex((x) => x.id === k.effective)));
    if (later.length) planWarnings.push(`Knowledge event ${k.id} ("${k.content}") would now take effect after ${later.map((s) => s.id).join(", ")}, which used to follow it; check what those scenes assume the characters know.`);
  }
  return {
    change: label, newProblems, resolved, planWarnings, recordsTouched,
    note: "Analysis only: no file was moved or changed. Approvals are left out of this comparison; any reading-order change makes an existing approval stale.",
  };
}

export function renderImpact(i: Impact): string {
  const sec = (h: string, xs: readonly string[]) => (xs.length ? [h, ...xs.map((x) => `  - ${x}`)] : []);
  const lines = [`If you ${i.change}:`];
  if (!i.newProblems.length && !i.planWarnings.length && !i.recordsTouched.length) lines.push("  Nothing in the records would conflict.");
  lines.push(...sec("New problems the checks would find:", i.newProblems), ...sec("Problems this would resolve:", i.resolved), ...sec("Plan and chronology:", i.planWarnings), ...sec("Records tied to the change:", i.recordsTouched), i.note);
  return lines.join("\n");
}
