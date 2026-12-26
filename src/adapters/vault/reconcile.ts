/**
 * B-assisted reconciliation. Format fw-reconcile-1. EXPERIMENTAL.
 *
 * After an authorised draft or revision, gather everything the system knows or has been told about
 * one scene and sort it for the author:
 *   A  mechanically verifiable metadata (derived here, deterministic; nothing to accept)
 *   B  routine proposals (assistant or table-read origin, not stale, no conflict, low-impact kinds)
 *   C  material author decisions (relationships, states, timeline, perception, secret facts,
 *      resolved threads, author-required passages)
 *   D  uncertain or conflicting information (stale proposals, value conflicts with locked canon or
 *      with another pending proposal, canon occurrence changes, ambiguous presence)
 *   E  rejected or superseded information about this scene
 * Every item carries its provenance and the scene version it was based on.
 *
 * Routine (B) proposals can be accepted together as one batch. The batch id is a hash of the scene
 * version and of every listed proposal's exact bytes, so accepting the batch accepts exactly what the
 * author was shown: any change to the scene or to a listed proposal changes the id and the batch is
 * refused. Accepting stays an author act (the CLI asks for a typed confirmation, as for `accept`).
 *
 * No semantic understanding is claimed. Classification uses record kinds, ids, values and hashes only.
 * Nothing here promotes anything: the only write path is acceptBatch, which calls decideProposal.
 */
import { createHash } from "node:crypto";
import { checkBook } from "./check.js";
import { derive, type VBook } from "./load.js";
import { listProposals, decideProposal, AuthorityError, type AuthorPresence, type Proposal } from "./authoring.js";
import { presenceOf } from "./perception.js";
import { loadBook } from "./load.js";

export const RECONCILE_FORMAT = "fw-reconcile-1";
export type RCategory = "A" | "B" | "C" | "D" | "E";
export interface RItem {
  readonly category: RCategory;
  readonly kind: string;
  readonly summary: string;
  readonly provenance: string;
  readonly basedOn: string | null;
  readonly proposal: string | null;
}
export interface Reconciliation {
  readonly format: typeof RECONCILE_FORMAT;
  readonly book: string;
  readonly scene: string;
  readonly sceneVersion: string;
  readonly items: readonly RItem[];
  readonly batch: { readonly id: string; readonly proposals: readonly string[] } | null;
  readonly counts: Readonly<Record<RCategory, number>>;
}

const ROUTINE_KINDS = new Set(["fact", "thread"]);
const words = (t: string) => (t.match(/[\p{L}\p{N}][\p{L}\p{N}'’-]*/gu) ?? []).length;
const s = (v: unknown) => (v === undefined || v === null ? "" : String(v));

function classify(book: VBook, p: Proposal, sceneHashes: readonly string[], pending: readonly Proposal[]): { category: RCategory; why: string } {
  if (p.authorDecision === "rejected") return { category: "E", why: "rejected by the author" };
  if (p.basedOnHash && !sceneHashes.includes(p.basedOnHash)) return { category: "D", why: "based on an earlier version of the scene; re-check before deciding" };
  if (!p.basedOnHash) return { category: "D", why: "no source version recorded" };
  const r = p.record;
  if (p.kind === "fact") {
    const clash = book.facts.find((f) => f.status === "locked" && f.subject === s(r["subject"]) && f.key === s(r["key"]) && f.value !== s(r["value"]));
    if (clash) return { category: "D", why: `conflicts with locked ${clash.id} (${clash.key}: ${clash.value})` };
    const dup = book.facts.find((f) => f.id === s(r["id"]));
    if (dup) return { category: "D", why: `record id ${dup.id} already exists in canon` };
    const rival = pending.find((q) => q.id !== p.id && q.kind === "fact" && !!q.basedOnHash && sceneHashes.includes(q.basedOnHash) && s(q.record["subject"]) === s(r["subject"]) && s(q.record["key"]) === s(r["key"]) && s(q.record["value"]) !== s(r["value"]));
    if (rival) return { category: "D", why: `another pending proposal (${rival.id}) gives a different value` };
    if (s(r["visibility"]) === "secret") return { category: "C", why: "a secret: decides who may know it" };
  }
  if (p.kind === "thread" && s(r["status"]) === "resolved") return { category: "C", why: "resolves a narrative thread" };
  if (!ROUTINE_KINDS.has(p.kind)) return { category: "C", why: `${p.kind} changes are material creative decisions` };
  if (p.origin === "author") return { category: "C", why: "the author's own proposal" };
  return { category: "B", why: "routine: new, consistent with locked canon, current scene version" };
}

export function reconcile(vault: string, slug: string, sceneId: string): Reconciliation {
  const c = checkBook(vault, slug);
  const book = c.book;
  const scene = book.scenes.find((x) => x.id === sceneId);
  if (!scene) throw new AuthorityError("SCENE_UNKNOWN", sceneId);
  const items: RItem[] = [];
  const add = (category: RCategory, kind: string, summary: string, provenance: string, basedOn: string | null = scene.proseHash, proposal: string | null = null) => items.push({ category, kind, summary, provenance, basedOn, proposal });

  // A: derived, deterministic.
  const d = derive(book);
  const paras = scene.body.split(/\n\s*\n/).filter((x) => x.trim() !== "");
  add("A", "size", `${words(scene.body)} words in ${paras.length} paragraphs`, "derived");
  add("A", "cast", `cast: ${(d.cast.get(scene.id)?.cast ?? []).join(", ") || "none"}${d.cast.get(scene.id)?.derived ? " (derived from names in the prose)" : ""}`, "derived");
  for (const ch of book.characters) {
    const pr = presenceOf(book, scene, ch.id);
    const ev = new Map<string, number>();
    for (const row of pr.rows) if (row.evidence !== "none") ev.set(row.evidence, (ev.get(row.evidence) ?? 0) + 1);
    if (ev.size === 0) continue;
    add("A", "presence", `${ch.id}: ${[...ev].map(([k, n]) => `${k} x${n}`).join(", ")}${pr.confirmed ? " (author-confirmed)" : ""}`, "derived");
    if (!pr.confirmed && ev.has("dialogue")) add("D", "presence", `${ch.id}: speech attributed only because they are the sole other character present; not confirmed`, "derived");
  }
  const referenced = (d.claims.get(scene.id) ?? []).map((x) => x.factId);
  add("A", "canon referenced", `locked facts stated: ${[...new Set(referenced)].join(", ") || "none"}`, "derived");
  if (scene.handoff) add("C", "author-required", `${scene.handoff.id} is ${scene.handoff.status}; only the author writes it`, "scene card");
  for (const f of c.adapter.filter((x) => x.sceneId === scene.id)) {
    if (f.code === "CANON_OCCURRENCE_CHANGED" || f.code === "CANON_ANCHOR_LOST" || f.code === "REVIEW_REQUIRED") add("D", "canon change", `${f.code}: ${f.detail}`, "check");
    else if (f.code === "APPROVAL_STALE_SCENE") add("A", "approval", "changed since the book was approved", "check");
    else if (f.severity !== "info") add("A", "finding", `${f.code}: ${f.detail}`, "check");
  }
  for (const f of c.core.filter((x) => x.sceneId === scene.id)) add(f.code.startsWith("CANON") || f.code.startsWith("KNOWLEDGE") || f.code.startsWith("CLAIM") ? "D" : "A", "finding", `${f.code}`, "engine");

  // B to E: proposals about this scene.
  const all = listProposals(book).filter((p) => p.basedOnScene === scene.id && p.authorDecision !== "accepted");
  const pending = all.filter((p) => p.authorDecision === "pending");
  const hashes = [scene.proseHash, scene.proseHashV1];
  const routine: Proposal[] = [];
  for (const p of all) {
    const k = classify(book, p, hashes, pending);
    const r = p.record;
    const what = p.kind === "fact" ? `${s(r["subject"])} ${s(r["key"])} = ${s(r["value"])}` : `${p.kind} ${s(r["id"]) || `${s(r["characterId"])} from ${s(r["fromScene"])}`}`;
    items.push({ category: k.category, kind: `proposal (${p.kind})`, summary: `${p.id}: ${what}. ${k.why}`, provenance: `origin ${p.origin}; rationale: ${p.rationale}`, basedOn: p.basedOnHash, proposal: p.id });
    if (k.category === "B") routine.push(p);
  }
  const batch = routine.length ? { id: batchId(scene.proseHash, routine), proposals: routine.map((p) => p.id) } : null;
  const counts = { A: 0, B: 0, C: 0, D: 0, E: 0 } as Record<RCategory, number>;
  for (const i of items) counts[i.category]++;
  return { format: RECONCILE_FORMAT, book: book.id, scene: scene.id, sceneVersion: scene.proseHash, items, batch, counts };
}

function batchId(version: string, ps: readonly Proposal[]): string {
  const h = createHash("sha256").update(version);
  for (const p of [...ps].sort((a, b) => a.id.localeCompare(b.id))) h.update(`\n${p.id}:${p.rawSha}`);
  return `RB-${h.digest("hex").slice(0, 12)}`;
}

/** Author act: accept exactly the routine batch the author was shown. Refused if anything changed. */
export function acceptBatch(vault: string, slug: string, sceneId: string, id: string, author: AuthorPresence, clock: () => Date = () => new Date()): string[] {
  const r = reconcile(vault, slug, sceneId);
  if (!r.batch || r.batch.id !== id) throw new AuthorityError("BATCH_CHANGED", `batch ${id} no longer matches ${sceneId} (now ${r.batch?.id ?? "no routine batch"}); run fw reconcile again and review it`);
  for (const p of r.batch.proposals) decideProposal(vault, slug, p, "accepted", author, clock);
  loadBook(vault, slug);
  return [...r.batch.proposals];
}

const TITLE: Record<RCategory, string> = {
  A: "A. Worked out automatically (nothing for you to do)",
  B: "B. Routine lore proposals (can be accepted together)",
  C: "C. Decisions only you should make",
  D: "D. Uncertain or conflicting (look before deciding)",
  E: "E. Rejected or superseded",
};
export function renderReconciliation(r: Reconciliation): string {
  const out = [`Reconciliation for ${r.scene} (version ${r.sceneVersion}). ${RECONCILE_FORMAT}, experimental. Nothing here is canon until you accept it.`];
  for (const cat of ["C", "D", "B", "A", "E"] as RCategory[]) {
    const its = r.items.filter((i) => i.category === cat);
    if (!its.length) continue;
    out.push("", `${TITLE[cat]}: ${its.length}`);
    for (const i of its) out.push(`  - ${i.summary}${cat === "A" ? "" : ` [${i.provenance}]`}`);
  }
  // Batch acceptance is an isolated experiment, not part of the ordinary
  // workflow, so the batch is not advertised here. Decide each proposal in conversation or with fw accept.
  if (r.batch) out.push("", `${r.batch.proposals.length} routine proposal(s) listed under B. Review them one at a time (fw accept / fw reject, or ask the assistant to walk through them).`);
  return out.join("\n") + "\n";
}
