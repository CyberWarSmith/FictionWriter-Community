/**
 * Picking a long book up again, and watching how its voice moves. Deterministic; no model; changes nothing.
 *
 * resume     reads the project's files, nothing else, and says where things stand. Each line names the record it
 *            came from. A record that cannot be read is reported in its place; the rest is still given.
 * continuity compares early, middle and recent scenes. It counts things. A count is not a judgement: a book may
 *            change on purpose. It suggests no edits, sets no targets, and never changes the style profile.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { listBooks, loadBook, type VBook, type VScene } from "./load.js";
import { latestApproval } from "./check.js";
import { listProposals, listScopes } from "./authoring.js";
import { loadPlan } from "./planning.js";
import { loadStory } from "./story.js";
import { loadStyle } from "./style.js";
import { readingStatus } from "./reading.js";
import { draftWords, listDrafts, workingDraft } from "./drafts.js";
import { characterAt, conflictsIn, knowledgeAt, loadUniverse, possibleLinks, serialiseSeq, Timeline, truthsAt, unawareOf } from "./universe.js";
import { DEFAULT_FIGURATIVE_MARKERS, DEFAULT_GESTURE_LEXICON, DEFAULT_STOCK_EMOTION } from "./prose-review.js";
import { countWords } from "./align.js";
import { canonicalProse, decodeStrict, paragraphs, sha256 } from "./text.js";
import { rawSha, readJournal, safeWrite } from "./write.js";
import { parseYaml, toPlain } from "./yaml.js";
import { authorDecision } from "./reading.js";
import type { DecisionSource } from "./preferences.js";

export interface Line { readonly text: string; readonly source: string }
export interface Section { readonly title: string; readonly lines: readonly Line[]; readonly problem: string | null }
export interface Resume { readonly book: string; readonly at: string | null; readonly sections: readonly Section[] }

/** Where the book stands: read from the files each time, so a new conversation needs no memory of an old one. */
export function resume(vault: string, slug: string): Resume {
  const b = loadBook(vault, slug);
  const sections: Section[] = [];
  const section = (title: string, f: () => Line[]) => { try { const lines = f(); if (lines.length) sections.push({ title, lines, problem: null }); } catch (e) { sections.push({ title, lines: [], problem: e instanceof Error ? e.message : "could not be read" }); } };
  const written = b.scenes.filter((s) => s.body.trim());
  const last = written.at(-1) ?? null;
  const next = b.scenes.find((s) => !s.body.trim()) ?? null;
  const chapter = (s: VScene) => b.chapters.find((c) => c.scenes.includes(s.id))!;
  const where = (s: VScene) => `chapter ${chapter(s).number}, ${s.id}${s.title ? ` "${s.title}"` : ""}`;
  section("Where you are", () => {
    const w = workingDraft(b);
    const n = draftWords(vault, slug);
    const out: Line[] = [{ text: `${b.title}: ${b.scenes.length} scene(s) in ${b.chapters.length} chapter(s), ${written.length} with prose, ${n.total} words${n.parent ? ` (${n.inherited} unchanged from ${n.parent}, ${n.changedOrNew} changed or new)` : ""}`, source: `${b.rel}/book.yaml` }];
    if (b.standing) out.push({ text: b.standing === "reference" ? "This is a finished book kept for reference. It is not written in." : "This is an earlier draft kept for reference. It is not canon.", source: `${b.rel}/book.yaml` });
    else out.push({ text: `Working draft: "${w.name}"${w.lineage === "rebuild-from-outline" ? `, rebuilt from the outline (the earlier draft is ${w.parent})` : w.parent ? `, continued from ${w.parent}` : ""}`, source: `${b.rel}/_fw/drafts` });
    if (b.series) { const u = loadUniverse(vault, b.series); const i = u.books.findIndex((x) => x.book === slug); out.push({ text: i < 0 ? `It names the series ${u.id}, but is not in its list of books` : `Book ${i + 1} of ${u.books.length} listed in ${u.title}`, source: `series/${u.id}/books.yaml` }); }
    out.push({ text: last ? `Last scene with prose, in reading order: ${where(last)}` : "No scene has prose yet", source: last?.file ?? b.rel });
    if (next && !b.standing) out.push({ text: `Next planned scene without prose: ${where(next)}. ${next.purpose}`, source: next.file });
    return out;
  });
  section("Last changes", () => {
    const j = readJournal(vault).filter((x) => x.target.startsWith(`${b.rel}/scenes/`) && x.status === "completed").at(-1);
    const a = latestApproval(b);
    const scopes = listScopes(b);
    const out: Line[] = [];
    if (j) out.push({ text: `Last scene saved by the program: ${b.allScenes.find((s) => s.file === j.target)?.id ?? j.target} (${j.op}). Edits made in another editor are not in this record`, source: `.fictionwriter/journal/${j.id}` });
    out.push({ text: a.error ? `The last approval cannot be read: ${a.error}` : a.record ? `Last approval: ${a.record.id}, ${a.record.scenes.filter((s) => b.scenes.some((x) => x.id === s.id && (x.proseHash === s.proseHash || x.proseHashV1 === s.proseHash))).length} of ${a.record.scenes.length} scene(s) unchanged since` : "Nothing has been approved yet", source: a.file ?? `${b.rel}/_fw` });
    const s = scopes.filter((x) => x.status === "active");
    if (s.length) out.push({ text: `Drafting instructions not used yet: ${s.map((x) => `${x.id} (${x.scene})`).join("; ")}`, source: `${b.rel}/_fw` });
    return out;
  });
  const plan = (() => { try { return loadPlan(b); } catch { return null; } })();
  section("Your decisions", () => { if (!plan) throw new Error("the plan cannot be read"); return [...plan.problems.map((p) => ({ text: `Record problem: ${p}`, source: `${b.rel}/story/plan.yaml` })), ...plan.entries.filter((e) => e.status === "accepted" && e.type === "development").map((e) => ({ text: `${e.topic ? `${e.topic}: ` : ""}${e.text}`, source: `${b.rel}/story/plan.yaml ${e.id}` }))]; });
  section("Open questions and suggestions waiting for you", () => [
    ...(plan?.entries.filter((e) => e.status === "open" || e.status === "proposed") ?? []).map((e) => ({ text: `${e.status === "open" ? "Open" : "Suggested"}: ${e.text}`, source: `${b.rel}/story/plan.yaml ${e.id}` })),
    ...listProposals(b).filter((p) => p.authorDecision === "pending").map((p) => ({ text: `Suggested ${p.kind}: ${p.rationale}`, source: `${b.rel}/proposals ${p.id}` })),
    ...((): Line[] => { const s = loadStory(b); return [...s.problems.map((p) => ({ text: `Record problem: ${p}`, source: `${b.rel}/story` })), ...[...s.knowledge, ...s.relationships].filter((k) => k.status === "proposed").map((k) => ({ text: `Suggested record ${k.id}`, source: `${b.rel}/story` }))]; })(),
  ]);
  section("Editorial notes still open", () => {
    const dir = path.join(b.root, "_fw", "editorial");
    if (!fs.existsSync(dir)) return [];
    return fs.readdirSync(dir).filter((n) => /\.(yaml|json)$/.test(n)).sort().map((n) => ({ text: `Review ${n.replace(/\.\w+$/, "")} is on file`, source: `${b.rel}/_fw/editorial/${n}` }));
  });
  section("Set up earlier, not paid off yet", () => {
    const seen = last ? b.scenes.indexOf(last) : -1;
    const at = (id: string | null) => (id ? b.scenes.findIndex((s) => s.id === id) : -1);
    return b.threads.filter((t) => t.status === "open" && (t.setupIn === null || at(t.setupIn) <= seen)).map((t) => ({ text: `${t.summary}${t.setupIn ? ` (set up in ${t.setupIn})` : ""}${t.payoffIn ? `; planned to pay off in ${t.payoffIn}` : "; no payoff planned"}`, source: `${b.rel}/canon/threads.yaml ${t.id}` }));
  });
  if (b.series) section("The series up to this point", () => {
    const u = loadUniverse(vault, b.series!);
    if (!u.books.some((x) => x.book === slug)) return [];
    const time = new Timeline(vault, u.books);
    const point = next ? `${slug}/${next.id}@before` : last ? `${slug}/${last.id}@after` : `${slug}@open`;
    const dir = `series/${u.id}`;
    const out: Line[] = u.problems.map((p) => ({ text: `Record problem: ${p}`, source: dir }));
    const here = u.characters.filter((c) => c.appearsAs.some((a) => a.startsWith(`${slug}/`)));
    for (const c of here) { const s = characterAt(u, time, c.id, point); out.push({ text: `${c.name}: ${s.now.map((e) => `${e.aspect} "${e.text}"`).join("; ") || "no present state recorded"}; ${knowledgeAt(u, time, c.id, point).length} thing(s) known or believed`, source: `${dir}/characters/${c.id}.yaml` }); }
    for (const t of truthsAt(u, time, point)) { const not = unawareOf(u, time, t.about, here.map((c) => c.id), point); if (not.length && not.length < here.length) out.push({ text: `Not everyone knows about "${t.about}": ${not.map((x) => u.characters.find((c) => c.id === x)!.name).join(", ")} do not`, source: `${dir}/truths.yaml ${t.id}` }); }
    for (const c of conflictsIn(u, time)) out.push({ text: `${c.a} and ${c.b} disagree about ${c.about}. You decide`, source: dir });
    for (const p of possibleLinks(vault, u).filter((x) => x.book === slug)) out.push({ text: `Is ${p.name} in this book the same person as ${p.candidates.join(" or ")}? Nobody has said`, source: `${dir}/characters` });
    for (const d of u.decisions.filter((x) => x.status === "accepted")) out.push({ text: `Decided for the series: ${d.subject}: ${d.text}`, source: `${dir}/decisions.yaml ${d.id}` });
    return out;
  });
  section("Needs attention", () => {
    const out: Line[] = readJournal(vault).filter((j) => j.status === "started").map((j) => ({ text: "A save was interrupted. Run fw recover", source: `.fictionwriter/journal/${j.id}` }));
    if (listBooks(vault).length && !b.standing) { const r = readingStatus(vault, slug); if (!["absent", "unchanged", "reconciled", "earlier-copy"].includes(r.state)) out.push({ text: "The reading copy may hold edits that are not in your scenes", source: `${b.rel}/_generated/reading-copy.md` }); }
    for (const d of listDrafts(b).filter((x) => x.damaged.length)) out.push({ text: `${d.id} no longer matches its record`, source: `${b.rel}/_fw/drafts/${d.id}` });
    for (const f of b.findings.filter((x) => x.severity === "error")) out.push({ text: f.detail, source: f.file ?? b.rel });
    for (const p of dueReviews(vault, slug)) out.push({ text: `Optional: ${p.words} words is a point where some writers look back over the voice (fw continuity)`, source: "review points" });
    return out;
  });
  return { book: b.title, at: next?.id ?? last?.id ?? null, sections };
}

export function renderResume(r: Resume): string {
  const L: string[] = [`${r.book}: where things stand`];
  for (const s of r.sections) { L.push("", s.title); if (s.problem) L.push(`  This part could not be read: ${s.problem}`); for (const l of s.lines) L.push(`  - ${l.text}  [${l.source}]`); }
  return `${L.join("\n")}\n`;
}

// ---------- voice ----------

export interface Voice {
  readonly scenes: readonly string[]; readonly words: number;
  readonly measures: Readonly<Record<string, number>>;
  readonly openings: readonly { readonly word: string; readonly share: number }[];
}
const sentencesOf = (t: string) => t.replace(/[\u201c\u201d"]/g, " ").split(/(?<=[.!?\u2026])\s+/).map((s) => s.trim()).filter((s) => /\p{L}/u.test(s));
const count = (hay: string, needles: readonly string[]) => needles.reduce((n, x) => n + hay.split(x.toLowerCase()).length - 1, 0);
const mean = (x: readonly number[]) => (x.length ? x.reduce((a, b) => a + b, 0) / x.length : 0);
const round = (n: number) => Math.round(n * 10) / 10;
const DISTANCE = [" felt ", " noticed ", " realised ", " realized ", " wondered ", " could see ", " could hear ", " watched ", " knew that "];
const CONSTRUCTION = [/\bnot (?:just |only |because )?[^.,;!?]{2,40}[,;] but\b/g, /\bit wasn['\u2019]t [^.;!?]{2,50}[.;] it was\b/g, /\bsomething (?:like|close to|in (?:his|her|their|the)) /g];
const EXPLAIN = [/\bwhich meant\b/g, /\bbecause (?:he|she|they) (?:was|were|had)\b/g, /\b(?:he|she|they) was (?:trying|afraid|angry|happy|sad|nervous) (?:to|because|that)\b/g];
const speechOf = (p: string) => (p.match(/["\u201c][^"\u201c\u201d]*["\u201d]?/g) ?? []).join(" ");

export function measureVoice(scenes: readonly VScene[]): Voice {
  const paras = scenes.flatMap((s) => paragraphs(s.body));
  const all = paras.join("\n\n"), low = ` ${all.toLowerCase().replace(/\u2019/g, "'")} `;
  const words = countWords(all);
  const per = (n: number) => round((n * 1000) / Math.max(words, 1));
  const sents = paras.flatMap(sentencesOf), len = sents.map(countWords), m = mean(len);
  const first = new Map<string, number>();
  for (const s of sents) { const w = /[\p{L}'\u2019]+/u.exec(s)?.[0].toLowerCase(); if (w) first.set(w, (first.get(w) ?? 0) + 1); }
  const re = (rs: readonly RegExp[]) => rs.reduce((n, r) => n + (low.match(r)?.length ?? 0), 0);
  return {
    scenes: scenes.map((s) => s.id), words,
    measures: {
      "words in a sentence, on average": round(m), "variation in sentence length": round(Math.sqrt(mean(len.map((x) => (x - m) ** 2)))), "words in a paragraph, on average": round(mean(paras.map(countWords))),
      "share of words in dialogue (%)": round((100 * paras.reduce((n, p) => n + countWords(speechOf(p)), 0)) / Math.max(words, 1)),
      "comparisons (like a, as if), per 1,000 words": per(count(low, DEFAULT_FIGURATIVE_MARKERS)), "stock emotional phrases, per 1,000 words": per(count(low, DEFAULT_STOCK_EMOTION)),
      "small gestures, per 1,000 words": per(count(low, Object.values(DEFAULT_GESTURE_LEXICON).flat())), "\"not this but that\" shapes, per 1,000 words": per(re(CONSTRUCTION)),
      "explaining phrases, per 1,000 words": per(re(EXPLAIN)), "distancing verbs (felt, noticed), per 1,000 words": per(count(low, DISTANCE)), "exclamation marks, per 1,000 words": per(all.split("!").length - 1),
    },
    openings: [...first].sort((a, b) => b[1] - a[1]).slice(0, 5).map(([word, n]) => ({ word, share: round((100 * n) / Math.max(sents.length, 1)) })),
  };
}

export interface Speaker { readonly character: string; readonly words: number; readonly line: number; readonly questions: number; readonly contractions: number }
/** Speech in paragraphs that name exactly one character outside the quotation marks. Everything else is left out rather than guessed. */
export function speakers(b: VBook, scenes: readonly VScene[]): Speaker[] {
  const said = new Map<string, string[]>();
  for (const p of scenes.flatMap((s) => paragraphs(s.body))) {
    const speech = speechOf(p);
    if (!speech) continue;
    const rest = p.replace(/["\u201c][^"\u201c\u201d]*["\u201d]?/g, " ");
    const who = b.characters.filter((c) => [c.name, c.name.split(" ")[0]!, ...c.aliases].some((n) => n && new RegExp(`(?<![\\p{L}])${n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\p{L}])`, "u").test(rest)));
    if (who.length === 1) (said.get(who[0]!.id) ?? said.set(who[0]!.id, []).get(who[0]!.id)!).push(speech);
  }
  return [...said].map(([character, lines]) => { const t = lines.join(" "), w = Math.max(countWords(t), 1); return { character, words: countWords(t), line: round(mean(lines.map(countWords))), questions: round((100 * (t.split("?").length - 1)) / lines.length), contractions: round((100 * (t.match(/\p{L}['\u2019](?:t|s|re|ve|ll|d|m)\b/giu)?.length ?? 0)) / w) }; });
}
const apart = (a: Speaker, b: Speaker) => Math.abs(a.line - b.line) / 10 + Math.abs(a.questions - b.questions) / 50 + Math.abs(a.contractions - b.contractions) / 10;

export interface Continuity { readonly parts: Readonly<Record<"early" | "middle" | "recent", Voice>>; readonly notes: readonly string[]; readonly preferences: number; readonly words: number }

export function continuity(vault: string, slug: string): Continuity {
  const b = loadBook(vault, slug);
  const written = b.scenes.filter((s) => s.body.trim());
  if (written.length < 3) throw new Error("TOO_SHORT: comparing early, middle and recent scenes needs at least three scenes with prose");
  const third = Math.max(1, Math.floor(written.length / 3)), mid = Math.floor((written.length - third) / 2);
  const early = written.slice(0, third), middle = written.slice(mid, mid + third), recent = written.slice(-third);
  const parts = { early: measureVoice(early), middle: measureVoice(middle), recent: measureVoice(recent) };
  const notes: string[] = [];
  for (const [k, was] of Object.entries(parts.early.measures)) { const now = parts.recent.measures[k]!; if (Math.abs(now - was) >= Math.max(1, Math.max(was, now) * 0.4)) notes.push(`${k}: ${was} early, ${parts.middle.measures[k]!} in the middle, ${now} recently`); }
  for (const o of parts.recent.openings) { const was = parts.early.openings.find((x) => x.word === o.word)?.share ?? 0; if (o.share >= 15 && o.share >= was * 1.5) notes.push(`${o.share}% of recent sentences begin with "${o.word}" (${was ? `${was}%` : "few"} early)`); }
  const s0 = speakers(b, early).filter((s) => s.words >= 60), s1 = speakers(b, recent).filter((s) => s.words >= 60);
  s0.forEach((x, i) => { for (const y of s0.slice(i + 1)) { const x1 = s1.find((s) => s.character === x.character), y1 = s1.find((s) => s.character === y.character); if (x1 && y1 && apart(x, y) >= 0.3 && apart(x1, y1) < apart(x, y) / 2) notes.push(`${x.character} and ${y.character} speak more alike recently than early on (length of lines, questions, contractions)`); } });
  const seen = new Map<string, string>(), repeats = new Map<string, number>();
  for (const s of written) { const w = canonicalProse(s.body).toLowerCase().match(/[\p{L}'\u2019]+/gu) ?? []; let run = ""; for (let i = 0; i + 10 <= w.length; i += 1) { const k = w.slice(i, i + 10).join(" "), f = seen.get(k); const other = f && f !== s.id ? f : ""; if (other && other !== run) repeats.set(`${other}|${s.id}`, (repeats.get(`${other}|${s.id}`) ?? 0) + 1); run = other; if (!f) seen.set(k, s.id); } }
  for (const [k, n] of [...repeats].sort((a, z) => z[1] - a[1]).slice(0, 5)) notes.push(`${k.replace("|", " and ")} share ${n} passage(s) of ten words or more; some may be deliberate`);
  if (b.series) {
    const u = loadUniverse(vault, b.series);
    for (const c of u.characters) for (const n of c.names.filter((x) => x.status === "accepted" && (x.form === "nickname" || x.form === "address"))) { const has = (l: readonly VScene[]) => l.some((s) => s.body.includes(n.text)); if (has(early) && !has(recent)) notes.push(`"${n.text}" (for ${c.name}) is used early and not recently`); }
  }
  return { parts, notes, preferences: loadStyle(vault).rules.filter((r) => r.status === "approved").length, words: written.reduce((n, s) => n + countWords(s.body), 0) };
}

export function renderContinuity(c: Continuity): string {
  const L = ["Early, middle and recent scenes compared. These are counts, not judgements, and nothing has been changed.", "", "Measured in this book (early / middle / recent):"];
  for (const k of Object.keys(c.parts.early.measures)) L.push(`  ${k}: ${c.parts.early.measures[k]} / ${c.parts.middle.measures[k]} / ${c.parts.recent.measures[k]}`);
  L.push("", c.notes.length ? "Differences you may want to look at:" : "No large differences.", ...c.notes.map((n) => `  - ${n}`), "", `Your ${c.preferences} approved style preference(s) are separate from these counts and are unchanged.`);
  return `${L.join("\n")}\n`;
}

// ---------- optional review points ----------

export const REVIEW_POINTS = [10_000, 25_000, 50_000] as const;
const pointsRel = (slug: string) => `books/${slug}/_fw/review-points.yaml`;
function settled(vault: string, slug: string): { words: number; hash: string }[] {
  const f = path.join(vault, ...pointsRel(slug).split("/"));
  if (!fs.existsSync(f)) return [];
  const p = toPlain(parseYaml(decodeStrict(fs.readFileSync(f))));
  return Array.isArray(p) ? p.map((x) => ({ words: Number((x as Record<string, string>)["words"]), hash: (x as Record<string, string>)["hash"] ?? "" })) : [];
}
/** Points passed and not yet answered. They never stop anything. */
export function dueReviews(vault: string, slug: string): { words: number }[] {
  const b = loadBook(vault, slug);
  if (b.standing) return [];
  const total = b.scenes.reduce((n, s) => n + countWords(s.body), 0), done = settled(vault, slug);
  const passed = REVIEW_POINTS.filter((p) => total >= p && !done.some((d) => d.words === p));
  return passed.length ? [{ words: passed.at(-1)! }] : [];
}
/** Records that the author has looked, or does not want to. Smaller points are settled with it. */
export function settleReview(vault: string, slug: string, words: number, src: DecisionSource, clock: () => Date): void {
  const by = authorDecision(vault, src, "answer a review point");
  if (!(REVIEW_POINTS as readonly number[]).includes(words)) throw new Error(`USAGE: a review point is one of ${REVIEW_POINTS.join(", ")}`);
  const b = loadBook(vault, slug), f = path.join(vault, ...pointsRel(slug).split("/"));
  const old = fs.existsSync(f) ? (toPlain(parseYaml(decodeStrict(fs.readFileSync(f)))) as Record<string, string>[]) : [];
  const rows = [...old, ...REVIEW_POINTS.filter((p) => p <= words && !old.some((o) => o["words"] === String(p))).map((p) => ({ words: String(p), at: clock().toISOString(), hash: sha256(b.scenes.map((s) => s.proseHash).join("\n")).slice(0, 16), ...by }))];
  safeWrite(vault, pointsRel(slug), serialiseSeq(rows), fs.existsSync(f) ? { kind: "sha256", value: rawSha(fs.readFileSync(f)) } : { kind: "absent" }, { allowed: [`books/${slug}/_fw/`], op: "review-point", actor: "engine", clock });
}
