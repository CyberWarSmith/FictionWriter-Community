/**
 * Named drafts, comparison and selective restoration. Deterministic; no model; no Git.
 *
 * The scenes in the book folder are always the WORKING draft. A preserved draft is a complete copy of the
 * manuscript and its story records under _fw/drafts/D-nnnn/files/, with a checksum for every file in draft.yaml.
 * draft.yaml is written last, so a copy without it is unfinished and is never offered as a draft. Preserved
 * drafts are never written to again; a damaged one is reported, not used.
 *
 * _fw/drafts/working.yaml says what the working draft is called, which preserved draft it came from, and how:
 *   continues             starts with the earlier prose
 *   rebuild-from-outline  starts with no prose; the plan, cast and world are kept, what happened is not
 * Words that are still exactly as they were in the parent are reported as inherited, never as new writing.
 *
 * Starting from an outline changes many files. The intended change is recorded first, so an interruption can be
 * finished or reported, file by file, without guessing.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { loadBook, type VBook } from "./load.js";
import { inventory } from "./fsguard.js";
import { canonicalProse, decodeStrict, paragraphs, proseHash2, sha256, splitFrontmatter } from "./text.js";
import { rawSha, readJournal, safeWrite } from "./write.js";
import { parseYaml, serialiseYaml, toPlain, type Plain } from "./yaml.js";
import { align, countWords, joinKept, renderHunk, renderSideBySide, spliceKept, splitKeep } from "./align.js";
import { authorDecision, sceneFileWith } from "./reading.js";
import { loadStory } from "./story.js";
import type { DecisionSource } from "./preferences.js";

export const DRAFT_FORMAT = "fw-draft-1";
export const LINEAGE = ["continues", "rebuild-from-outline"] as const;
export type Lineage = (typeof LINEAGE)[number];
export interface DraftFile { readonly path: string; readonly sha: string }
export interface Draft { readonly id: string; readonly name: string; readonly at: string; readonly parent: string | null; readonly lineage: Lineage; readonly reason: string; readonly files: readonly DraftFile[]; readonly damaged: readonly string[] }
export interface Working { readonly name: string; readonly parent: string | null; readonly lineage: Lineage; readonly since: string | null }

/** What a draft holds: the manuscript and everything that says what is true in it. Working records under _fw and generated files are not part of it. */
const PART = /^(book\.yaml$|scenes\/|bible\/|canon\/|story\/)/;
/** Records of what happened in the old prose. A rebuild must not start with characters already knowing or having lived it. */
const HAPPENED = /^(canon\/(states|relationships|timeline|perception)|story\/(knowledge|relationships))\.yaml$/;

const root = (b: VBook) => path.join(b.root, "_fw", "drafts");
const relRoot = (b: VBook) => `${b.rel}/_fw/drafts`;
const yaml = (abs: string) => toPlain(parseYaml(decodeStrict(fs.readFileSync(abs)))) as Record<string, Plain>;

function bookFiles(vault: string, b: VBook): { path: string; abs: string }[] {
  const inv = inventory(vault, b.rel);
  const unsafe = inv.findings.filter((f) => f.code === "PATH_UNSAFE" || f.code === "PATH_CASE_COLLISION");
  if (unsafe.length) throw new Error(`DRAFT_REFUSED: ${unsafe.map((f) => `${f.file}: ${f.detail}`).join("; ")}`);
  return inv.files.map((f) => ({ path: f.rel.slice(b.rel.length + 1), abs: f.abs })).filter((f) => PART.test(f.path));
}

export function listDrafts(b: VBook): Draft[] {
  if (!fs.existsSync(root(b))) return [];
  return fs.readdirSync(root(b)).filter((n) => /^D-\d{4}$/.test(n) && fs.existsSync(path.join(root(b), n, "draft.yaml"))).sort().map((id) => {
    const r = yaml(path.join(root(b), id, "draft.yaml"));
    const files = (r["files"] as Record<string, string>[]).map((f) => ({ path: f["path"]!, sha: f["sha"]! }));
    const damaged = files.filter((f) => { const abs = path.join(root(b), id, "files", ...f.path.split("/")); return !fs.existsSync(abs) || rawSha(fs.readFileSync(abs)) !== f.sha; }).map((f) => f.path);
    return { id, name: String(r["name"]), at: String(r["at"]), parent: r["parent"] ? String(r["parent"]) : null, lineage: String(r["lineage"]) as Lineage, reason: String(r["reason"] ?? ""), files, damaged };
  });
}

export function workingDraft(b: VBook): Working {
  const f = path.join(root(b), "working.yaml");
  if (!fs.existsSync(f)) return { name: "Draft 1", parent: null, lineage: "continues", since: null };
  const r = yaml(f);
  return { name: String(r["name"]), parent: r["parent"] ? String(r["parent"]) : null, lineage: String(r["lineage"]) as Lineage, since: String(r["since"]) };
}

function findDraft(b: VBook, key: string): Draft {
  const all = listDrafts(b).filter((d) => d.id === key || d.name.toLowerCase() === key.toLowerCase());
  if (all.length !== 1) throw new Error(all.length ? `DRAFT_AMBIGUOUS: ${all.length} drafts are called "${key}"; use the ID (${all.map((d) => d.id).join(", ")})` : `DRAFT_UNKNOWN: ${key}`);
  if (all[0]!.damaged.length) throw new Error(`DRAFT_DAMAGED: ${all[0]!.id} no longer matches its record (${all[0]!.damaged.slice(0, 3).join(", ")}); it is not used. Restore it from a backup copy`);
  return all[0]!;
}

function pendingOp(b: VBook): string | null {
  const dir = root(b);
  if (!fs.existsSync(dir)) return null;
  return fs.readdirSync(dir).filter((n) => /^OP-\d{4}\.yaml$/.test(n)).sort().find((n) => yaml(path.join(dir, n))["status"] === "started") ?? null;
}

/** Copies the working draft into a new preserved draft and reads every file back. The working draft is not touched. */
export function preserveDraft(vault: string, slug: string, o: { reason: string; clock: () => Date; interruptAfter?: number }): Draft {
  const b = loadBook(vault, slug);
  if (pendingOp(b)) throw new Error("DRAFT_UNFINISHED: starting a draft was interrupted; run fw draft <book> recover first");
  const w = workingDraft(b);
  const used = fs.existsSync(root(b)) ? fs.readdirSync(root(b)).map((n) => /^D-(\d{4})$/.exec(n)?.[1]).filter(Boolean).map(Number) : [];
  const id = `D-${String((used.length ? Math.max(...used) : 0) + 1).padStart(4, "0")}`;
  const base = `${relRoot(b)}/${id}/`;
  const opts = { allowed: [base], op: `preserve ${id}`, actor: "engine" as const, clock: o.clock };
  const src = bookFiles(vault, b).map((f) => ({ ...f, bytes: fs.readFileSync(f.abs) }));
  src.forEach((f, i) => {
    if (o.interruptAfter === i) throw new Error("SIMULATED_INTERRUPTION");
    safeWrite(vault, `${base}files/${f.path}`, decodeStrict(f.bytes), { kind: "absent" }, opts);
  });
  const changed = src.filter((f) => rawSha(fs.readFileSync(f.abs)) !== rawSha(f.bytes) || rawSha(fs.readFileSync(path.join(root(b), id, "files", ...f.path.split("/")))) !== rawSha(f.bytes));
  if (changed.length || bookFiles(vault, b).length !== src.length) throw new Error(`DRAFT_NOT_KEPT: ${changed[0]?.path ?? "a file"} changed while the draft was being copied; try again. Nothing in your book was changed`);
  safeWrite(vault, `${base}draft.yaml`, serialiseYaml({
    format: DRAFT_FORMAT, id, name: w.name, at: o.clock().toISOString(), parent: w.parent ?? "", lineage: w.lineage, reason: o.reason,
    files: src.map((f) => ({ path: f.path, sha: rawSha(f.bytes) })),
  }), { kind: "absent" }, opts);
  return findDraft(loadBook(vault, slug), id);
}

interface Step { readonly path: string; readonly before: string; readonly content: string }

/** What a scene file becomes at the start of a rebuild: its card, no prose, and any passage reserved for the author waiting again. */
function emptied(text: string): string {
  const s = splitFrontmatter(text);
  return `${s.hadBom ? "\uFEFF" : ""}${s.head.replace(/^(\s+status:\s*)(supplied|reconciled)(\s*)$/m, "$1pending$3")}`;
}

function outlineSteps(vault: string, b: VBook): Step[] {
  const steps: Step[] = [];
  for (const f of bookFiles(vault, b)) {
    const bytes = fs.readFileSync(f.abs);
    const text = decodeStrict(bytes);
    const content = f.path.startsWith("scenes/") && f.path.endsWith(".md") ? emptied(text) : HAPPENED.test(f.path) ? "# Empty: this draft was started from the outline. The earlier draft keeps its own records.\n" : text;
    if (content !== text) steps.push({ path: f.path, before: rawSha(bytes), content });
  }
  return steps;
}

export interface NewDraftResult { readonly kept: Draft; readonly working: Working; readonly emptied: number; readonly carried: readonly string[] }

/** Keeps the present draft exactly as it is and starts a new working draft, on the author's decision. */
export function newDraft(vault: string, slug: string, o: { name: string; lineage: Lineage; src: DecisionSource; clock: () => Date; interruptAfter?: number }): NewDraftResult {
  const decision = authorDecision(vault, o.src, "start a new draft");
  if (!o.name.trim()) throw new Error("USAGE: a new draft needs a name");
  const b = loadBook(vault, slug);
  if (b.standing) throw new Error("BOOK_IS_REFERENCE: this book is kept as a finished reference; it has no working draft");
  const w = workingDraft(b);
  if ([w.name, ...listDrafts(b).map((d) => d.name)].some((n) => n.toLowerCase() === o.name.trim().toLowerCase())) throw new Error(`DRAFT_NAME_USED: there is already a draft called "${o.name.trim()}"`);
  if (readJournal(vault).some((j) => j.status === "started")) throw new Error("JOURNAL_INCOMPLETE: a save was interrupted; run fw recover first");
  const kept = preserveDraft(vault, slug, { reason: `kept before "${o.name.trim()}" was started`, clock: o.clock });
  const working: Working = { name: o.name.trim(), parent: kept.id, lineage: o.lineage, since: o.clock().toISOString() };
  const steps = o.lineage === "rebuild-from-outline" ? outlineSteps(vault, b) : [];
  const op = `${relRoot(b)}/OP-${kept.id.slice(2)}.yaml`;
  const eng = { allowed: [`${relRoot(b)}/`], op: `new-draft ${kept.id}`, actor: "engine" as const, clock: o.clock };
  safeWrite(vault, op, serialiseYaml({ format: "fw-draft-op-1", status: "started", name: working.name, parent: kept.id, lineage: o.lineage, since: working.since!, steps: steps.map((s) => ({ path: s.path, before: s.before, after: rawSha(s.content) })), ...decision }), { kind: "absent" }, eng);
  runSteps(vault, b, kept, o.clock, o.interruptAfter);
  const after = loadBook(vault, slug);
  const carried = [after.facts.length ? `${after.facts.length} canon fact(s)` : "", after.threads.length ? `${after.threads.length} thread(s) and motif(s)` : "", after.scenes.some((s) => s.learns.length) ? "what each scene card says its viewpoint character learns" : ""].filter(Boolean);
  return { kept, working, emptied: steps.filter((s) => s.path.startsWith("scenes/")).length, carried };
}

/** Finishes a recorded draft start. Each file must be exactly as it was before, or already as intended; anything else is left alone and reported. */
function runSteps(vault: string, b: VBook, kept: Draft, clock: () => Date, interruptAfter?: number): string[] {
  const name = pendingOp(b)!;
  const opAbs = path.join(root(b), name);
  const op = yaml(opAbs);
  const conflicts: string[] = [];
  (op["steps"] as Record<string, string>[]).forEach((s, i) => {
    if (interruptAfter === i) throw new Error("SIMULATED_INTERRUPTION");
    const abs = path.join(b.root, ...s["path"]!.split("/"));
    const cur = fs.existsSync(abs) ? rawSha(fs.readFileSync(abs)) : "absent";
    if (cur === s["after"]) return;
    if (cur !== s["before"]) { conflicts.push(s["path"]!); return; }
    const old = decodeStrict(fs.readFileSync(path.join(root(b), kept.id, "files", ...s["path"]!.split("/"))));
    const content = s["path"]!.startsWith("scenes/") ? emptied(old) : "# Empty: this draft was started from the outline. The earlier draft keeps its own records.\n";
    safeWrite(vault, `${b.rel}/${s["path"]!}`, content, { kind: "sha256", value: cur }, { allowed: [`${b.rel}/`], op: `new-draft ${kept.id}`, actor: "author", clock });
  });
  if (conflicts.length) throw new Error(`DRAFT_CONFLICT: ${conflicts.join(", ")} changed after the new draft was requested, so they were left alone. The earlier draft is complete in ${kept.id}. Decide what should happen to those files, then run fw draft <book> recover again`);
  const eng = { allowed: [`${relRoot(b)}/`], op: `new-draft ${kept.id}`, actor: "engine" as const, clock };
  const wAbs = path.join(root(b), "working.yaml");
  const text = serialiseYaml({ format: DRAFT_FORMAT, name: String(op["name"]), parent: kept.id, lineage: String(op["lineage"]), since: String(op["since"]) });
  safeWrite(vault, `${relRoot(b)}/working.yaml`, text, fs.existsSync(wAbs) ? { kind: "sha256", value: rawSha(fs.readFileSync(wAbs)) } : { kind: "absent" }, eng);
  safeWrite(vault, `${relRoot(b)}/${name}`, serialiseYaml({ ...op, status: "completed" }), { kind: "sha256", value: rawSha(fs.readFileSync(opAbs)) }, eng);
  return [];
}

export function recoverDraft(vault: string, slug: string, clock: () => Date): string {
  const b = loadBook(vault, slug);
  const op = pendingOp(b);
  const loose = fs.existsSync(root(b)) ? fs.readdirSync(root(b)).filter((n) => /^D-\d{4}$/.test(n) && !fs.existsSync(path.join(root(b), n, "draft.yaml"))) : [];
  const note = loose.length ? ` Unfinished copies that are not drafts, kept but not used: ${loose.join(", ")}.` : "";
  if (!op) return `No draft was left half started.${note}`;
  const parent = String(yaml(path.join(root(b), op))["parent"]);
  runSteps(vault, b, findDraft(b, parent), clock);
  return `The new draft is now fully started; the earlier one is ${parent}.${note}`;
}

// ---------- looking at drafts ----------

export interface DraftScene { readonly id: string; readonly title: string | null; readonly chapter: number; readonly body: string; readonly file: string }
export interface DraftView { readonly key: string; readonly name: string; readonly scenes: readonly DraftScene[] }

/** One draft's scenes in its own reading order. "working" is the book as it is now. */
export function viewDraft(vault: string, slug: string, key: string): DraftView {
  const b = loadBook(vault, slug);
  if (key === "working" || key.toLowerCase() === workingDraft(b).name.toLowerCase()) {
    return { key: "working", name: workingDraft(b).name, scenes: b.scenes.map((s) => ({ id: s.id, title: s.title, chapter: b.chapters.find((c) => c.scenes.includes(s.id))!.number, body: canonicalProse(s.body), file: s.file })) };
  }
  const d = findDraft(b, key);
  const base = path.join(root(b), d.id, "files");
  const order = (yaml(path.join(base, "book.yaml"))["order"] ?? []) as Record<string, Plain>[];
  const byId = new Map<string, Omit<DraftScene, "chapter">>();
  for (const f of d.files.filter((x) => /^scenes\/.*\.md$/.test(x.path))) {
    const s = splitFrontmatter(decodeStrict(fs.readFileSync(path.join(base, ...f.path.split("/")))));
    const m = toPlain(parseYaml(s.frontmatter)) as Record<string, string>;
    if (m["id"]) byId.set(m["id"], { id: m["id"], title: m["title"] ?? null, body: canonicalProse(s.body), file: f.path });
  }
  const scenes = order.flatMap((c, i) => ((c["scenes"] ?? []) as string[]).flatMap((id) => (byId.has(id) ? [{ ...byId.get(id)!, chapter: i + 1 }] : [])));
  return { key: d.id, name: d.name, scenes };
}

export interface SceneDiff { readonly scene: string; readonly kind: "same" | "changed" | "only-first" | "only-second"; readonly moved: boolean; readonly chapters: readonly [number | null, number | null]; readonly hunks: readonly { before: readonly string[]; after: readonly string[] }[]; readonly words: readonly [number, number] }

export function compareDrafts(vault: string, slug: string, a: string, z: string, o: { chapter?: number; scene?: string; dialogue?: boolean } = {}): { first: DraftView; second: DraftView; scenes: SceneDiff[] } {
  const first = viewDraft(vault, slug, a), second = viewDraft(vault, slug, z);
  const ids = [...new Set([...first.scenes, ...second.scenes].map((s) => s.id))];
  const inA = ids.filter((x) => first.scenes.some((s) => s.id === x) && second.scenes.some((s) => s.id === x));
  const order = second.scenes.filter((s) => inA.includes(s.id)).map((s) => s.id);
  const steady = new Set<string>();
  { const h = align(inA, order); const out = new Set(h.flatMap((x) => inA.slice(x.a0, x.a1))); for (const x of inA) if (!out.has(x)) steady.add(x); }
  const scenes = ids.map((id): SceneDiff => {
    const x = first.scenes.find((s) => s.id === id), y = second.scenes.find((s) => s.id === id);
    const pick = (t: string) => (o.dialogue ? dialogueOf(t) : paragraphs(t));
    const p = x ? pick(x.body) : [], q = y ? pick(y.body) : [];
    const hunks = align(p, q).map((h) => ({ before: p.slice(h.a0, h.a1), after: q.slice(h.b0, h.b1) }));
    return { scene: id, kind: !x ? "only-second" : !y ? "only-first" : hunks.length ? "changed" : "same", moved: !!x && !!y && (!steady.has(id) || x.chapter !== y.chapter), chapters: [x?.chapter ?? null, y?.chapter ?? null], hunks, words: [x ? countWords(x.body) : 0, y ? countWords(y.body) : 0] };
  }).filter((s) => (o.scene ? s.scene === o.scene : true) && (o.chapter ? s.chapters.includes(o.chapter) : true));
  if (o.scene && !scenes.length) throw new Error(`SCENE_UNKNOWN: ${o.scene} is in neither draft`);
  return { first, second, scenes };
}

export function renderDrafts(r: ReturnType<typeof compareDrafts>, o: { sideBySide?: boolean; summary?: boolean } = {}): string {
  const L = [`"${r.first.name}" (${r.first.key}) compared with "${r.second.name}" (${r.second.key}). ${o.sideBySide ? "Left: the first. Right: the second." : "- is in the first; + is in the second."}`];
  for (const s of r.scenes) {
    const what = { same: "no change", changed: `${s.hunks.length} change(s)`, "only-first": "only in the first", "only-second": "only in the second" }[s.kind];
    L.push("", `${s.scene}: ${what}${s.moved ? "; it is in a different place" : ""} (${s.words[0]} and ${s.words[1]} words)`);
    if (!o.summary) for (const h of s.hunks) L.push("", o.sideBySide ? renderSideBySide(h.before, h.after) : renderHunk(h.before, h.after));
  }
  return `${L.join("\n")}\n`;
}

/** Only what is inside double quotation marks, one entry per paragraph that has any. */
export function dialogueOf(body: string): string[] {
  return paragraphs(body).map((p) => (p.match(/["\u201c][^"\u201c\u201d]*["\u201d]?/g) ?? []).join(" ")).filter(Boolean);
}

/** How much of the working draft is still word for word its parent's. */
export function draftWords(vault: string, slug: string): { total: number; inherited: number; changedOrNew: number; parent: string | null } {
  const b = loadBook(vault, slug);
  const parent = workingDraft(b).parent;
  const old = new Map<string, number>();
  if (parent) for (const s of viewDraft(vault, slug, parent).scenes) for (const p of paragraphs(s.body)) old.set(p, (old.get(p) ?? 0) + 1);
  let total = 0, inherited = 0;
  for (const s of b.scenes) for (const p of paragraphs(s.body)) {
    const n = countWords(p);
    total += n;
    const left = old.get(p) ?? 0;
    if (left > 0) { inherited += n; old.set(p, left - 1); }
  }
  return { total, inherited, changedOrNew: total - inherited, parent };
}

// ---------- what was taken out, and what still leans on it ----------

export interface Removed { readonly scene: string; readonly wholeScene: boolean; readonly passages: readonly string[]; readonly dependents: readonly { readonly scene: string | null; readonly why: string }[] }

/** Passages of an earlier draft that are nowhere in the working draft, and the later scenes whose records rely on them. Records only: it does not read meaning. */
export function removedSince(vault: string, slug: string, key: string): Removed[] {
  const b = loadBook(vault, slug);
  const old = viewDraft(vault, slug, key);
  const now = new Set(b.scenes.flatMap((s) => paragraphs(s.body)));
  const nowText = b.scenes.map((s) => canonicalProse(s.body)).join("\n\n").toLowerCase();
  const story = loadStory(b);
  const pos = (id: string) => b.scenes.findIndex((s) => s.id === id);
  return old.scenes.flatMap((s) => {
    const passages = paragraphs(s.body).filter((p) => !now.has(p));
    const wholeScene = pos(s.id) < 0;
    if (!passages.length && !wholeScene) return [];
    const lost = passages.join("\n\n").toLowerCase();
    // A wording counts as lost only when it was in what was removed and is nowhere in the working draft.
    const isLost = (t: string | null): boolean => !!t && lost.includes(t.toLowerCase()) && !nowText.includes(t.toLowerCase());
    const dependents: { scene: string | null; why: string }[] = [];
    const later = (id: string) => pos(id) >= 0 && (wholeScene || pos(id) > pos(s.id));
    if (wholeScene) for (const x of b.scenes) if (x.requires.includes(s.id)) dependents.push({ scene: x.id, why: `says it depends on ${s.id}` });
    for (const f of b.facts) {
      if (!isLost(f.match) && !(wholeScene && (f.fromScene === s.id || f.source === s.id))) continue;
      const users = b.scenes.filter((x) => later(x.id) && (x.claims.some((c) => c.factId === f.id) || x.learns.includes(f.id)));
      for (const x of users) dependents.push({ scene: x.id, why: `uses ${f.id} (${f.subject}, ${f.key}), which was shown in ${s.id}` });
      if (!users.length) dependents.push({ scene: null, why: `${f.id} (${f.subject}, ${f.key}) was shown in ${s.id}; no later scene is recorded as using it` });
    }
    for (const t of b.threads) if (t.setupIn === s.id && (wholeScene || isLost(t.phrase)) && t.payoffIn) dependents.push({ scene: t.payoffIn, why: `pays off ${t.id}, which was set up in ${s.id}` });
    for (const k of story.knowledge) if (k.scene === s.id && k.status === "accepted" && (wholeScene || isLost(k.evidence))) dependents.push({ scene: null, why: `${k.recipients.map((r) => r.character).join(", ")} learned "${k.content}" there (${k.id})` });
    return [{ scene: s.id, wholeScene, passages, dependents }];
  });
}

// ---------- putting back one passage ----------

export interface RestorePlan { readonly id: string; readonly scene: string; readonly from: string; readonly before: readonly string[]; readonly after: readonly string[]; readonly content: string; readonly file: string; readonly baseSha: string }
export interface RestoreAsk {
  readonly draft: string; readonly scene: string;
  /** Paragraphs of the earlier version, from 1. Absent: the whole scene. */
  readonly paragraphs?: readonly [number, number];
  /** Where it goes in the working scene: over these paragraphs, or after this one (0 is the start). */
  readonly replace?: readonly [number, number]; readonly after?: number;
}

export function planRestore(vault: string, slug: string, a: RestoreAsk): RestorePlan {
  const b = loadBook(vault, slug);
  if (b.standing) throw new Error("BOOK_IS_REFERENCE: this book is kept as a finished reference and is not changed");
  const old = viewDraft(vault, slug, a.draft).scenes.find((s) => s.id === a.scene);
  if (!old) throw new Error(`SCENE_UNKNOWN: ${a.scene} is not in that draft`);
  const cur = b.scenes.find((s) => s.id === a.scene);
  if (!cur) throw new Error(`SCENE_NOT_IN_WORKING_DRAFT: ${a.scene} is no longer in the book. Add the scene first; its earlier text is kept`);
  const paras = paragraphs(old.body);
  const inside = (r: readonly [number, number], n: number, whose: string) => { if (r[0] < 1 || r[1] < r[0] || r[1] > n) throw new Error(`RANGE_INVALID: paragraphs ${r[0]}-${r[1]} do not exist in the ${whose} version (it has ${n})`); };
  if (a.paragraphs) inside(a.paragraphs, paras.length, "earlier");
  const take = a.paragraphs ? paras.slice(a.paragraphs[0] - 1, a.paragraphs[1]) : paras;
  const kept = splitKeep(canonicalProse(cur.body));
  const n = kept.items.length;
  let from = 0, to = n;
  if (a.replace) { inside(a.replace, n, "present"); from = a.replace[0] - 1; to = a.replace[1]; } else if (a.after !== undefined) { if (a.after < 0 || a.after > n) throw new Error(`RANGE_INVALID: there is no paragraph ${a.after} in the present version (it has ${n})`); from = to = a.after; } else if (a.paragraphs) throw new Error("WHERE_REQUIRED: say which present paragraphs the passage replaces, or which one it goes after");
  const abs = path.join(vault, ...cur.file.split("/"));
  const bytes = fs.readFileSync(abs);
  const body = !a.paragraphs && !a.replace && a.after === undefined ? old.body : joinKept(spliceKept(kept, from, to, take));
  const content = sceneFileWith(bytes, body);
  return { id: `rst:${sha256([rawSha(bytes), rawSha(content), a.draft].join("|")).slice(0, 16)}`, scene: a.scene, from: a.draft, before: kept.items.slice(from, to).map((i) => i.text), after: take, content, file: cur.file, baseSha: rawSha(bytes) };
}

/** Puts back exactly what the author was shown, and nothing else. The version it replaces is kept. */
export function applyRestore(vault: string, slug: string, a: RestoreAsk, o: { expect: string; src: DecisionSource; clock: () => Date }): { file: string; kept: string } {
  const decision = authorDecision(vault, o.src, "restore earlier text");
  const p = planRestore(vault, slug, a);
  if (p.id !== o.expect) throw new Error("RESTORE_STALE: the scene or the request changed after the preview was shown; nothing was written. Preview it again");
  const b = loadBook(vault, slug);
  const dir = path.join(b.root, "_fw", "history");
  const n = fs.existsSync(dir) ? fs.readdirSync(dir).map((x) => /^RS-(\d{4})/.exec(x)?.[1]).filter(Boolean).map(Number) : [];
  const id = `RS-${String((n.length ? Math.max(...n) : 0) + 1).padStart(4, "0")}`;
  const kept = `${b.rel}/_fw/history/${id}-${p.scene}.before.md`;
  const eng = { op: `restore-passage ${id}`, actor: "engine" as const, clock: o.clock, allowed: [`${b.rel}/_fw/history/`] };
  safeWrite(vault, kept, decodeStrict(fs.readFileSync(path.join(vault, ...p.file.split("/")))), { kind: "absent" }, eng);
  safeWrite(vault, p.file, p.content, { kind: "sha256", value: p.baseSha }, { ...eng, actor: "author", allowed: [`${b.rel}/scenes/`] });
  safeWrite(vault, `${b.rel}/_fw/history/${id}.yaml`, serialiseYaml({ format: "fw-restore-1", id, at: o.clock().toISOString(), scene: p.scene, draft: p.from, before: p.baseSha, after: rawSha(p.content), ...decision }), { kind: "absent" }, eng);
  return { file: p.file, kept };
}

/** Every kept version of one scene, oldest first: preserved drafts and the versions kept before each change. */
export function sceneVersions(vault: string, slug: string, scene: string): { from: string; at: string; words: number; hash: string }[] {
  const b = loadBook(vault, slug);
  const out: { from: string; at: string; words: number; hash: string }[] = [];
  for (const d of listDrafts(b)) {
    if (d.damaged.length) { out.push({ from: `${d.id} (damaged; not read)`, at: d.at, words: 0, hash: "" }); continue; }
    const s = viewDraft(vault, slug, d.id).scenes.find((x) => x.id === scene);
    if (s) out.push({ from: `${d.id} "${d.name}"`, at: d.at, words: countWords(s.body), hash: proseHash2(s.body) });
  }
  const dir = path.join(b.root, "_fw", "history");
  if (fs.existsSync(dir)) for (const n of fs.readdirSync(dir).filter((x) => x.endsWith(".before.md")).sort()) {
    const abs = path.join(dir, n);
    const s = splitFrontmatter(decodeStrict(fs.readFileSync(abs)));
    if ((toPlain(parseYaml(s.frontmatter)) as Record<string, string>)["id"] === scene) out.push({ from: `before ${n.replace(/\.before\.md$/, "")}`, at: fs.statSync(abs).mtime.toISOString(), words: countWords(s.body), hash: proseHash2(s.body) });
  }
  const cur = b.scenes.find((s) => s.id === scene);
  if (!cur && !out.length) throw new Error(`SCENE_UNKNOWN: ${scene}`);
  out.sort((x, y) => (x.at < y.at ? -1 : x.at > y.at ? 1 : 0));
  if (cur) out.push({ from: "now", at: "", words: countWords(cur.body), hash: cur.proseHash });
  return out;
}
