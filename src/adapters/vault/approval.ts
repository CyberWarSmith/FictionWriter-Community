/**
 * Vault approvals, format fw-approval-1.
 *
 * Per-scene, content-bound records with whole-book release validation:
 * - Each scene: FWCANON-1 proseHash, metaHash, and the locked-fact value anchors present.
 * - Every character, fact, relationship and state record, and book.yaml, by canonical hash.
 * Any difference makes the approval stale for release (approval is
 * against the complete content and is invalidated by any change). The per-scene breakdown
 * says where. A line-ending-only change keeps every hash (FWCANON-1).
 *
 * This is an adapter record, not a v1 Approval (v1 stays frozen with by: fixture-author).
 */
import { finding, type AdapterFinding } from "./findings.js";
import { derive, type VBook } from "./load.js";
import { canonicalProse, recordHash, paragraphs, sha256, CANON_RULE, CANON_RULE_2 } from "./text.js";
import { segmentParagraph } from "./perception.js";
import type { Plain } from "./yaml.js";

export interface ApprovalScene {
  readonly id: string;
  readonly proseHash: string;
  readonly metaHash: string;
  readonly anchors: readonly string[];
  /** fw-approval-2 only: each statement of a locked value, "factId|paragraphHash|ordinal|context". */
  readonly occurrences: readonly string[];
}

export type ApprovalMethod = "author-terminal" | "author-app";

export interface ApprovalRecord {
  /** fw-approval-1: FWCANON-1, no occurrences. fw-approval-2: FWCANON-2 with occurrences. */
  readonly format: "fw-approval-1" | "fw-approval-2";
  readonly id: string;
  readonly book: string;
  readonly by: string;
  /** How the approval was given. Neither proves who the person was. */
  readonly method: ApprovalMethod;
  readonly canonRule: string;
  readonly createdAt: string;
  readonly bookRecord: string;
  readonly scenes: readonly ApprovalScene[];
  readonly records: Readonly<Record<string, string>>;
}

/** Locked facts with a declared match text that appear in the scene's prose. */
export function anchorsIn(book: VBook, body: string): string[] {
  const text = canonicalProse(body).toLowerCase();
  return book.facts.filter((f) => f.status === "locked" && f.match && text.includes(f.match.toLowerCase())).map((f) => f.id).sort();
}

/** Per-record hashes: what an approval covers besides scenes. */
export function recordHashes(book: VBook): Record<string, string> {
  const out: Record<string, string> = {};
  for (const c of book.characters) out[`character:${c.id}`] = c.hash;
  for (const f of book.facts) { const { line: _l, ...r } = f; out[`fact:${f.id}`] = recordHash(r); }
  for (const r of book.relationships) { const { line: _l, ...x } = r; out[`relationship:${r.id}`] = recordHash(x); }
  for (const s of book.explicitStates) { const { line: _l, ...x } = s; out[`state:${s.characterId}@${s.fromScene}`] = recordHash(x); }
  for (const t of book.timeline) { const { line: _l, ...x } = t; out[`timeline:${t.id}`] = recordHash(x); }
  for (const t of book.threads) { const { line: _l, ...x } = t; out[`thread:${t.id}`] = recordHash(x); }
  return out;
}

/**
 * Occurrence identity: every case-insensitive statement of a locked fact's match text,
 * identified by its own surrounding words (up to 20 characters either side, clipped at the
 * sentence or quotation edge) and an ordinal among identical statements. That identity does not
 * depend on where the paragraph is, so reordering and moving paragraphs keep it, and an edit
 * elsewhere in the same paragraph does not disturb it. Each carries its context: narration,
 * spoken (a character says it: it may be a lie or a mistake), thought (a belief) or private-comm.
 * Not semantic: a value expressed in other words is not found.
 */
function around(p: string, at: number, len: number): string {
  let pre = p.slice(Math.max(0, at - 20), at);
  const cut = Math.max(...[".", "!", "?", "\"", "“", "”", "\n"].map((c) => pre.lastIndexOf(c)));
  if (cut >= 0) pre = pre.slice(cut + 1);
  let suf = p.slice(at + len, at + len + 20);
  const ends = [".", "!", "?", "\"", "“", "”", "\n"].map((c) => suf.indexOf(c)).filter((i) => i >= 0);
  if (ends.length) suf = suf.slice(0, Math.min(...ends) + 1);
  return `${pre}\u0000${suf}`.toLowerCase();
}
export function occurrencesIn(book: VBook, body: string): string[] {
  const out: string[] = [];
  const paras = paragraphs(body);
  for (const f of book.facts) {
    if (f.status !== "locked" || !f.match) continue;
    const needle = f.match.toLowerCase();
    const seen = new Map<string, number>();
    paras.forEach((p) => {
      const low = p.toLowerCase();
      const segs = segmentParagraph(book, p);
      for (let at = low.indexOf(needle); at !== -1; at = low.indexOf(needle, at + needle.length)) {
        const id = `c:${sha256(around(p, at, needle.length)).slice(0, 16)}`;
        const ord = (seen.get(id) ?? 0) + 1;
        seen.set(id, ord);
        let pos = 0;
        let ctx = "narration";
        for (const sg of segs) {
          const i = p.indexOf(sg.text, pos);
          if (i !== -1 && at >= i && at < i + sg.text.length) { ctx = sg.kind === "divider" ? "narration" : sg.kind; break; }
          if (i !== -1) pos = i + sg.text.length;
        }
        out.push(`${f.id}|${id}|${ord}|${ctx}`);
      }
    });
  }
  return out.sort();
}

export function buildApproval(book: VBook, id: string, by: string, createdAt: string, method: ApprovalMethod = "author-terminal"): ApprovalRecord {
  return {
    format: "fw-approval-2", id, book: book.id, by, method, canonRule: CANON_RULE_2, createdAt,
    bookRecord: book.bookHash,
    scenes: book.scenes.map((s) => ({ id: s.id, proseHash: s.proseHash, metaHash: s.metaHash, anchors: anchorsIn(book, s.body), occurrences: occurrencesIn(book, s.body) })),
    records: recordHashes(book),
  };
}

export function approvalToPlain(a: ApprovalRecord): { [k: string]: Plain } {
  return {
    format: a.format, id: a.id, book: a.book, by: a.by, method: a.method, canonRule: a.canonRule, createdAt: a.createdAt, bookRecord: a.bookRecord,
    scenes: a.scenes.map((s) => ({ id: s.id, proseHash: s.proseHash, metaHash: s.metaHash, anchors: [...s.anchors], ...(a.format === "fw-approval-2" ? { occurrences: [...s.occurrences] } : {}) })),
    records: Object.entries(a.records).sort(([x], [y]) => (x < y ? -1 : x > y ? 1 : 0)).map(([key, hash]) => ({ key, hash })),
  };
}

export function approvalFromPlain(p: unknown): ApprovalRecord {
  const o = p as Record<string, unknown>;
  const s = (k: string) => { const v = o[k]; if (typeof v !== "string" || v === "") throw new Error(`approval.${k}`); return v; };
  const v2 = o["format"] === "fw-approval-2";
  // Each format has exactly one canonical rule: a FWCANON-1 approval is never silently promoted.
  if (!((o["format"] === "fw-approval-1" && o["canonRule"] === CANON_RULE) || (v2 && o["canonRule"] === CANON_RULE_2)) || (o["method"] !== "author-terminal" && o["method"] !== "author-app")) throw new Error("approval format, method or canonRule");
  const scenes = o["scenes"];
  const records = o["records"];
  if (!Array.isArray(scenes) || !Array.isArray(records)) throw new Error("approval scenes or records");
  const recordMap: Record<string, string> = {};
  for (const r of records as Record<string, unknown>[]) {
    if (typeof r["key"] !== "string" || typeof r["hash"] !== "string") throw new Error("approval record entry");
    recordMap[r["key"]] = r["hash"];
  }
  return {
    format: v2 ? "fw-approval-2" : "fw-approval-1", id: s("id"), book: s("book"), by: s("by"), method: o["method"] as ApprovalMethod, canonRule: v2 ? CANON_RULE_2 : CANON_RULE, createdAt: s("createdAt"), bookRecord: s("bookRecord"),
    scenes: scenes.map((x) => {
      const r = x as Record<string, unknown>;
      if (typeof r["id"] !== "string" || typeof r["proseHash"] !== "string" || typeof r["metaHash"] !== "string") throw new Error("approval scene");
      const anchors = r["anchors"];
      const occ = r["occurrences"];
      return { id: r["id"], proseHash: r["proseHash"], metaHash: r["metaHash"], anchors: Array.isArray(anchors) ? anchors.map(String) : [], occurrences: v2 && Array.isArray(occ) ? occ.map(String) : [] };
    }),
    records: recordMap,
  };
}

/**
 * Compares the book with its latest approval. Returns findings (never throws).
 * `authorId` must match the approval's `by`.
 */
export function approvalFindings(book: VBook, approval: ApprovalRecord | null, authorId: string, file: string | null): AdapterFinding[] {
  const out: AdapterFinding[] = [];
  const bookYaml = `${book.rel}/book.yaml`;
  if (!approval) return [finding("APPROVAL_NONE", bookYaml, "no approval record; the author approves with `fw approve` in their own terminal")];
  if (approval.book !== book.id || approval.by !== authorId) {
    return [finding("APPROVAL_INVALID", file, "approval is for another book or another author profile")];
  }
  if (approval.bookRecord !== book.bookHash) out.push(finding("APPROVAL_STALE_RECORD", bookYaml, "book.yaml (identity or reading order) changed since approval"));
  const approvedIds = approval.scenes.map((s) => s.id);
  const currentIds = book.scenes.map((s) => s.id);
  const added = currentIds.filter((x) => !approvedIds.includes(x));
  const removed = approvedIds.filter((x) => !currentIds.includes(x));
  if (added.length || removed.length) out.push(finding("APPROVAL_SCENE_SET", bookYaml, `added: ${added.join(", ") || "none"}; removed: ${removed.join(", ") || "none"}`));
  const d = derive(book);
  const changedRecords = new Set<string>();
  const now = recordHashes(book);
  for (const k of new Set([...Object.keys(now), ...Object.keys(approval.records)])) {
    if (now[k] !== approval.records[k]) changedRecords.add(k);
  }
  for (const k of [...changedRecords].sort()) {
    const kind = k.split(":")[0]!;
    const fileFor = kind === "character" ? book.characters.find((c) => `character:${c.id}` === k)?.file ?? `${book.rel}/bible/characters` : `${book.rel}/canon/${kind === "fact" ? "facts" : kind === "relationship" ? "relationships" : kind === "state" ? "states" : kind}.yaml`;
    out.push(finding("APPROVAL_STALE_RECORD", fileFor, `${k} ${now[k] === undefined ? "removed" : approval.records[k] === undefined ? "added" : "changed"} since approval`));
  }
  const legacy = approval.format === "fw-approval-1";
  if (legacy) out.push(finding("APPROVAL_LEGACY_RULE", file, `${approval.id} was recorded under FWCANON-1: a trailing-newline-only edit still counts as a change for it. Re-approving records FWCANON-2`));
  for (const s0 of book.scenes) {
    // A FWCANON-1 approval is compared with the FWCANON-1 hash of the scene, so its meaning never changes.
    const s = legacy ? { ...s0, proseHash: s0.proseHashV1 } : s0;
    const a = approval.scenes.find((x) => x.id === s.id);
    if (!a) continue;
    if (a.proseHash !== s.proseHash) out.push(finding("APPROVAL_STALE_SCENE", s.file, "prose changed since approval", { sceneId: s.id }));
    if (a.metaHash !== s.metaHash) out.push(finding("APPROVAL_STALE_SCENE", s.file, "scene metadata changed since approval", { sceneId: s.id }));
    for (const lost of a.anchors.filter((x) => !anchorsIn(book, s.body).includes(x))) {
      out.push(finding("CANON_ANCHOR_LOST", s.file, `locked fact ${lost} was stated here at approval and is no longer found; check the value`, { sceneId: s.id }));
    }
    if (!legacy && a.proseHash !== s.proseHash) out.push(...occurrenceFindings(book, s, a));
    // Records changed elsewhere that this approved, unchanged scene depends on.
    if (a.proseHash === s.proseHash && a.metaHash === s.metaHash) {
      const cast = d.cast.get(s.id)?.cast ?? [];
      const reasons: string[] = [];
      for (const k of changedRecords) {
        const [kind, rid] = [k.split(":")[0], k.slice(k.indexOf(":") + 1)];
        if (kind === "character" && cast.includes(rid)) reasons.push(`character ${rid} record changed`);
        if (kind === "fact" && ((d.claims.get(s.id) ?? []).some((c) => c.factId === rid) || s.learns.includes(rid))) reasons.push(`fact ${rid} changed`);
        if (kind === "relationship") {
          const r = book.relationships.find((x) => x.id === rid);
          if (r && r.members.every((m) => cast.includes(m))) reasons.push(`relationship ${rid} changed`);
        }
      }
      if (reasons.length) out.push(finding("REVIEW_REQUIRED", s.file, reasons.sort().join("; "), { sceneId: s.id }));
    }
  }
  return out;
}

const CONTEXT_WORDS: Record<string, string> = {
  narration: "narration that asserted it (possible contradiction of canon)",
  spoken: "a character's line that stated it (may be intended: a lie or a mistake)",
  thought: "a character's thought (a belief, not necessarily the truth)",
  "private-comm": "a message that stated it",
};

/**
 * Occurrence-aware comparison for an fw-approval-2 scene whose prose changed. Every
 * approved statement of a locked value must still be present (same paragraph text, same
 * ordinal). A paragraph that was only moved keeps its statements. A statement that is gone is
 * reported even when the value is still stated elsewhere in the scene, with the context it had,
 * as a review requirement: the software cannot tell a deliberate change from a mistake.
 */
export function occurrenceFindings(book: VBook, s: { id: string; file: string; body: string }, a: ApprovalScene): AdapterFinding[] {
  const now = new Set(occurrencesIn(book, s.body));
  const out: AdapterFinding[] = [];
  const byFact = new Map<string, string[]>();
  for (const o of a.occurrences) if (!now.has(o)) byFact.set(o.split("|")[0]!, [...(byFact.get(o.split("|")[0]!) ?? []), o]);
  for (const [fact, lost] of [...byFact].sort()) {
    const approvedCount = a.occurrences.filter((o) => o.startsWith(`${fact}|`)).length;
    const nowCount = [...now].filter((o) => o.startsWith(`${fact}|`)).length;
    const ctxs = [...new Set(lost.map((o) => o.split("|")[3]!))].map((c) => CONTEXT_WORDS[c] ?? c);
    out.push(finding("CANON_OCCURRENCE_CHANGED", s.file,
      `locked fact ${fact}: ${lost.length} of ${approvedCount} approved statement(s) no longer found with their approved wording (${ctxs.join("; ")}); ${nowCount} statement(s) now. Review whether the value still holds`,
      { sceneId: s.id }));
  }
  return out;
}
