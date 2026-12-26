/**
 * Authoring contracts. Modes A (directed) and B
 * (collaborative) only. Autonomous story progression has no code path.
 *
 * Drafting scope: the only thing that lets the assistant write manuscript prose.
 *  - Created from one explicit author instruction for ONE scene (or one passage of one scene).
 *    A chapter instruction becomes one scope per scene listed in that chapter at that moment.
 *  - Bound to the scene's proseHash at authorisation: if the prose changes first, the scope
 *    no longer applies and the author must re-authorise.
 *  - Single use: it is consumed BEFORE the write, so a failed or interrupted write can never
 *    leave a reusable scope behind.
 *  - Nothing else creates a scope: not an outline, not a scene plan, not an approval, not a
 *    previous scope, not a discussion. There is no "continue" or "next scene" operation.
 * Passage revision: text outside the authorised paragraphs must be byte-identical
 * (FWCANON-1) or the write is refused.
 *
 * Author-only acts (approve, accept or reject a proposal) require an AuthorPresence, which
 * the CLI grants only on an interactive terminal with a typed confirmation. An assistant's
 * tool shells have no terminal, so the assistant cannot perform them. Limitation: the
 * software cannot prove who typed at a terminal; it guarantees the act was interactive,
 * explicit and recorded, not identity.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { loadBook, readMarker, type VBook, type VScene } from "./load.js";
import { safeWrite, rawSha, currentSha, ConcurrentChangeError, WriteLockedError } from "./write.js";
import { parseYaml, serialiseYaml, toPlain, type Plain } from "./yaml.js";
import { decodeStrict, paragraphs, proseHash2 as proseHash, splitFrontmatter, canonicalProse } from "./text.js";
import { buildApproval, approvalToPlain } from "./approval.js";
import { paraHash } from "./perception.js";
import { diffParagraphs, type ParagraphChange } from "./passage.js";

export class AuthorityError extends Error {
  constructor(readonly code: string, reason: string) {
    super(`${code}: ${reason}`);
  }
}

/** Evidence that an author act was confirmed interactively. Created only by the CLI's terminal path. */
export class AuthorPresence {
  private constructor(readonly method: "author-terminal" | "author-app", readonly confirmed: string) {}
  /** The CLI calls this only after an interactive terminal confirmation. */
  static fromInteractiveConfirmation(isTTY: boolean, typed: string, expected: string): AuthorPresence {
    if (!isTTY) throw new AuthorityError("AUTHOR_TERMINAL_REQUIRED", "this is an author act; run it in your own terminal (no terminal is attached)");
    if (typed.trim() !== expected) throw new AuthorityError("AUTHOR_CONFIRMATION_MISMATCH", `confirmation must be exactly '${expected}'`);
    return new AuthorPresence("author-terminal", expected);
  }
  /**
   * The local application calls this only for a request from its own window, inside a protected session, that
   * returns the single-use confirmation issued for exactly this act. No assistant interface can reach it.
   */
  static fromAppConfirmation(given: string, issued: string): AuthorPresence {
    if (issued.length < 16 || given !== issued) throw new AuthorityError("AUTHOR_CONFIRMATION_MISMATCH", "this was not confirmed in the application window");
    return new AuthorPresence("author-app", "confirmed in the application window");
  }
  /** For automated tests of the author path only; never reachable from the CLI. */
  static forSyntheticTest(): AuthorPresence {
    return new AuthorPresence("author-terminal", "synthetic-test");
  }
}

export type ScopeMode = "directed" | "collaborative";
export type ScopeKind = "scene-draft" | "passage-revision";

export interface Scope {
  readonly id: string;
  readonly book: string;
  readonly mode: ScopeMode;
  readonly kind: ScopeKind;
  readonly scene: string;
  readonly paragraphs: readonly [number, number] | null;
  readonly replaceExisting: boolean;
  readonly instruction: string;
  readonly recordedBy: "author-terminal" | "author-app" | "assistant-transcribed";
  readonly baseProseHash: string;
  readonly status: "active" | "consumed" | "withdrawn";
  readonly group: string | null;
  /** When the instruction lapses (ISO time), or null for no expiry. */
  readonly expiresAt: string | null;
  /** For a passage revision, the anchors of the selected paragraphs at authorisation. */
  readonly anchors: readonly string[];
  readonly file: string;
  readonly rawSha: string;
}

const W_SCOPES = (b: VBook) => [`${b.rel}/_fw/scopes/`];

function nextId(dirAbs: string, prefix: string): string {
  const n = fs.existsSync(dirAbs) ? fs.readdirSync(dirAbs).map((x) => new RegExp(`^${prefix}-(\\d{4})`).exec(x)).filter(Boolean).map((m) => Number(m![1])) : [];
  return `${prefix}-${String((n.length ? Math.max(...n) : 0) + 1).padStart(4, "0")}`;
}

export function listScopes(book: VBook): Scope[] {
  const dir = path.join(book.root, "_fw", "scopes");
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).filter((n) => /^SCOPE-\d{4}\.yaml$/.test(n)).sort().map((n) => {
    const bytes = fs.readFileSync(path.join(dir, n));
    const r = toPlain(parseYaml(decodeStrict(bytes))) as Record<string, string>;
    const para = r["paragraphs"] ? (r["paragraphs"].split("-").map(Number) as [number, number]) : null;
    return {
      id: r["id"]!, book: r["book"]!, mode: r["mode"] as ScopeMode, kind: r["kind"] as ScopeKind, scene: r["scene"]!, paragraphs: para,
      replaceExisting: r["replaceExisting"] === "yes", instruction: r["instruction"]!, recordedBy: r["recordedBy"] as Scope["recordedBy"],
      baseProseHash: r["baseProseHash"]!, status: r["status"] as Scope["status"], group: r["group"] && r["group"] !== "none" ? r["group"] : null,
      expiresAt: r["expiresAt"] ? r["expiresAt"] : null, anchors: r["anchors"] ? r["anchors"].split(",") : [],
      file: `${book.rel}/_fw/scopes/${n}`, rawSha: rawSha(bytes),
    };
  });
}

function scopePlain(s: Omit<Scope, "file" | "rawSha">): { [k: string]: Plain } {
  return {
    format: "fw-scope-1", id: s.id, book: s.book, mode: s.mode, kind: s.kind, scene: s.scene,
    paragraphs: s.paragraphs ? `${s.paragraphs[0]}-${s.paragraphs[1]}` : "", replaceExisting: s.replaceExisting ? "yes" : "no",
    instruction: s.instruction, recordedBy: s.recordedBy, baseProseHash: s.baseProseHash, status: s.status, group: s.group ?? "none",
    ...(s.expiresAt ? { expiresAt: s.expiresAt } : {}), ...(s.anchors.length ? { anchors: s.anchors.join(",") } : {}),
  };
}

export interface AuthoriseRequest {
  readonly scenes: readonly string[];
  readonly mode: ScopeMode;
  readonly instruction: string;
  readonly paragraphs?: readonly [number, number];
  readonly replaceExisting?: boolean;
  readonly recordedBy: Scope["recordedBy"];
  /** Lifetime of the instruction in hours (default 24; 0 means no expiry). */
  readonly expiresInHours?: number;
  /** The scene version the author was looking at; refused if the scene has changed since. */
  readonly expectVersion?: string;
  readonly clock?: () => Date;
}

/**
 * Records an explicit drafting instruction as one single-use scope per named scene.
 * The instruction must be the author's words; an empty or generic instruction is refused.
 */
export function authorise(vault: string, slug: string, req: AuthoriseRequest): Scope[] {
  const book = loadBook(vault, slug);
  if (readMarker(vault).scopePolicy === "terminal-only" && req.recordedBy === "assistant-transcribed") {
    throw new AuthorityError("SCOPE_TERMINAL_ONLY", "this vault accepts drafting instructions only from the author's own terminal (scopePolicy: terminal-only)");
  }
  if (book.standing) throw new AuthorityError("BOOK_NOT_WRITABLE", `this book is kept as ${book.standing === "reference" ? "a finished reference" : "an earlier draft for reference"}; the assistant does not write in it`);
  const clock = req.clock ?? (() => new Date());
  const hours = req.expiresInHours ?? 24;
  const expiresAt = hours > 0 ? new Date(clock().getTime() + hours * 3600_000).toISOString() : null;
  const instruction = req.instruction.trim();
  if (instruction.length < 12) throw new AuthorityError("SCOPE_INSTRUCTION_REQUIRED", "a drafting scope needs the author's explicit instruction");
  if (req.scenes.length === 0) throw new AuthorityError("SCOPE_TARGET_REQUIRED", "name the scene to write");
  if (req.paragraphs && req.scenes.length !== 1) throw new AuthorityError("SCOPE_TARGET_REQUIRED", "a passage revision names exactly one scene");
  const group = req.scenes.length > 1 ? `G-${rawSha(instruction + req.scenes.join(",")).slice(0, 8)}` : null;
  const made: Scope[] = [];
  for (const sceneId of req.scenes) {
    const scene = book.scenes.find((s) => s.id === sceneId);
    if (!scene) throw new AuthorityError("SCOPE_TARGET_UNKNOWN", `${sceneId} is not a listed scene in this book`);
    if (scene.handoff?.status === "pending" && !req.paragraphs) {
      throw new AuthorityError("SCOPE_AUTHOR_REQUIRED", `${sceneId} is reserved for the author (handoff ${scene.handoff.id}); the assistant does not draft it`);
    }
    if (req.expectVersion && req.expectVersion !== scene.proseHash) throw new AuthorityError("PASSAGE_VERSION_CHANGED", `${sceneId} changed since the version the author was shown; view it again`);
    const paras = paragraphs(scene.body);
    if (req.paragraphs && (req.paragraphs[0] < 1 || req.paragraphs[1] < req.paragraphs[0] || req.paragraphs[1] > paras.length)) throw new AuthorityError("SCOPE_RANGE_INVALID", `paragraphs ${req.paragraphs[0]}-${req.paragraphs[1]} do not exist in ${sceneId} (it has ${paras.length})`);
    const anchors = req.paragraphs ? paras.slice(req.paragraphs[0] - 1, req.paragraphs[1]).map(paraHash) : [];
    const id = nextId(path.join(book.root, "_fw", "scopes"), "SCOPE");
    const rec = {
      id, book: book.id, mode: req.mode, kind: (req.paragraphs ? "passage-revision" : "scene-draft") as ScopeKind, scene: sceneId,
      paragraphs: req.paragraphs ?? null, replaceExisting: req.replaceExisting === true, instruction, recordedBy: req.recordedBy,
      baseProseHash: scene.proseHash, status: "active" as const, group, expiresAt, anchors,
    };
    const rel = `${book.rel}/_fw/scopes/${id}.yaml`;
    safeWrite(vault, rel, serialiseYaml(scopePlain(rec)), { kind: "absent" }, { allowed: W_SCOPES(book), op: "authorise-scope", actor: req.recordedBy === "assistant-transcribed" ? "assistant" : "author" });
    made.push({ ...rec, file: rel, rawSha: currentSha(path.join(vault, ...rel.split("/")))! });
  }
  return made;
}

function setScopeStatus(vault: string, book: VBook, scope: Scope, status: Scope["status"]): void {
  const { file: _f, rawSha: _r, ...rest } = scope;
  safeWrite(vault, scope.file, serialiseYaml(scopePlain({ ...rest, status })), { kind: "sha256", value: scope.rawSha }, { allowed: W_SCOPES(book), op: `scope-${status}`, actor: "engine" });
}

export function withdrawScope(vault: string, slug: string, scopeId: string, _author: AuthorPresence): void {
  const book = loadBook(vault, slug);
  const s = listScopes(book).find((x) => x.id === scopeId);
  if (!s || s.status !== "active") throw new AuthorityError("SCOPE_NOT_ACTIVE", `${scopeId} is not active`);
  setScopeStatus(vault, book, s, "withdrawn");
}

export interface ProseWriteResult {
  readonly scene: string; readonly file: string; readonly scope: string; readonly before: string; readonly after: string; readonly words: number;
  /** Paragraph-level difference between the old and new prose. */
  readonly changes: readonly ParagraphChange[];
  /** True when nothing was written and the scope is still active (preview). */
  readonly preview: boolean;
}

export interface WriteProseOptions {
  /** Show what would change; write nothing and keep the scope active. */
  readonly preview?: boolean;
  readonly clock?: () => Date;
}

/**
 * Writes assistant-generated prose into a scene body under an active scope, then consumes it.
 * Frontmatter bytes are preserved exactly; the file's line-ending style is kept.
 */
export function writeProse(vault: string, slug: string, scopeId: string, sceneId: string, newBody: string, model: string, wopts: WriteProseOptions = {}): ProseWriteResult {
  const book = loadBook(vault, slug);
  const scope = listScopes(book).find((s) => s.id === scopeId);
  if (!scope) throw new AuthorityError("SCOPE_UNKNOWN", `${scopeId} does not exist; prose is written only under an explicit author instruction`);
  if (scope.status !== "active") throw new AuthorityError("SCOPE_NOT_ACTIVE", `${scopeId} is ${scope.status}; a completed instruction cannot authorise further writing`);
  if (scope.expiresAt && (wopts.clock ?? (() => new Date()))().toISOString() >= scope.expiresAt) throw new AuthorityError("SCOPE_EXPIRED", `${scopeId} expired at ${scope.expiresAt}; ask the author to give the instruction again`);
  if (scope.scene !== sceneId) throw new AuthorityError("SCOPE_TARGET_MISMATCH", `${scopeId} authorises ${scope.scene}, not ${sceneId}`);
  const scene = book.scenes.find((s) => s.id === sceneId);
  if (!scene) throw new AuthorityError("SCOPE_TARGET_UNKNOWN", `${sceneId} is not a listed scene`);
  if (scene.proseHash !== scope.baseProseHash) throw new AuthorityError("SCOPE_BASE_CHANGED", `${sceneId} changed after the instruction was given; ask the author to re-authorise`);
  const oldParas = paragraphs(scene.body);
  const newCanon = canonicalProse(newBody).replace(/^\n+/, "").replace(/\s+$/, "");
  if (newCanon === "") throw new AuthorityError("PROSE_EMPTY", "no prose supplied");
  if (scope.kind === "scene-draft" && oldParas.length > 0 && !scope.replaceExisting) {
    throw new AuthorityError("SCOPE_WOULD_OVERWRITE", `${sceneId} already has prose; the instruction did not authorise replacing it (use a passage revision)`);
  }
  if (scope.kind === "passage-revision") {
    const [a, b] = scope.paragraphs!;
    if (a < 1 || b < a || b > oldParas.length) throw new AuthorityError("SCOPE_RANGE_INVALID", `paragraphs ${a}-${b} do not exist`);
    if (scope.anchors.length && oldParas.slice(a - 1, b).map(paraHash).join(",") !== scope.anchors.join(",")) throw new AuthorityError("PASSAGE_ANCHOR_CHANGED", `the selected paragraphs ${a}-${b} are not the ones the author chose`);
    const np = paragraphs(newCanon);
    const before = oldParas.slice(0, a - 1);
    const after = oldParas.slice(b);
    const okBefore = np.slice(0, before.length).join("\n\n") === before.join("\n\n");
    const okAfter = after.length === 0 || np.slice(np.length - after.length).join("\n\n") === after.join("\n\n");
    if (!okBefore || !okAfter || np.length < before.length + after.length + 1) {
      throw new AuthorityError("SCOPE_OUTSIDE_RANGE", `changes outside paragraphs ${a}-${b} are not authorised`);
    }
  }
  const abs = path.join(vault, ...scene.file.split("/"));
  const bytes = fs.readFileSync(abs);
  const split = splitFrontmatter(decodeStrict(bytes));
  const crlf = split.head.includes("\r\n");
  const body = `${newCanon}\n`;
  const content = `${split.hadBom ? "\uFEFF" : ""}${split.head}${crlf ? body.replace(/\n/g, "\r\n") : body}`;
  const changes = diffParagraphs(scene.body, body);
  const words = (newCanon.match(/[\p{L}\p{N}][\p{L}\p{N}'’-]*/gu) ?? []).length;
  if (wopts.preview) return { scene: sceneId, file: scene.file, scope: scope.id, before: scene.proseHash, after: proseHash(body), words, changes, preview: true };
  // Consume first: a failed write must not leave the instruction reusable.
  setScopeStatus(vault, book, scope, "consumed");
  // Keep the exact previous file so the author can restore it (fw restore); never overwritten.
  safeWrite(vault, `${book.rel}/_fw/history/${scope.id}.before.md`, decodeStrict(bytes), { kind: "absent" }, { allowed: [`${book.rel}/_fw/history/`], op: `history ${scope.id}`, actor: "engine" });
  let res: ReturnType<typeof safeWrite>;
  try {
    res = safeWrite(vault, scene.file, content, { kind: "sha256", value: rawSha(bytes) }, { allowed: [`${book.rel}/scenes/`], op: `write-prose ${scope.id}`, actor: "assistant" });
  } catch (e) {
    if (e instanceof WriteLockedError) throw new AuthorityError("WRITE_LOCKED", `another program is using ${scene.file}, so the scene was not changed. The instruction ${scope.id} is used up all the same; close the file elsewhere and give the instruction again`);
    throw e;
  }
  const prov = `${book.rel}/_fw/provenance/${res.journalId}.yaml`;
  safeWrite(vault, prov, serialiseYaml({
    format: "fw-provenance-1", scene: sceneId, file: scene.file, scope: scope.id, mode: scope.mode, kind: scope.kind,
    instruction: scope.instruction, origin: "assistant", model, before: scene.proseHash, after: proseHash(body), journal: res.journalId, writtenSha: res.after,
  }), { kind: "absent" }, { allowed: [`${book.rel}/_fw/provenance/`], op: "provenance", actor: "engine" });
  return { scene: sceneId, file: scene.file, scope: scope.id, before: scene.proseHash, after: proseHash(body), words, changes, preview: false };
}

/**
 * Author act: put a scene back exactly as it was before an assistant write (rejecting that
 * revision). Refused if the scene was edited since the write, so no later work is lost.
 */
export function restoreBefore(vault: string, slug: string, scopeId: string, _author: AuthorPresence): { file: string } {
  const book = loadBook(vault, slug);
  const hist = path.join(book.root, "_fw", "history", `${scopeId}.before.md`);
  if (!fs.existsSync(hist)) throw new AuthorityError("RESTORE_NOTHING", `no earlier version is kept for ${scopeId}`);
  const provDir = path.join(book.root, "_fw", "provenance");
  const prov = fs.existsSync(provDir) ? fs.readdirSync(provDir).map((n) => toPlain(parseYaml(decodeStrict(fs.readFileSync(path.join(provDir, n)))) ) as Record<string, string>).find((r) => r["scope"] === scopeId) : undefined;
  if (!prov) throw new AuthorityError("RESTORE_NOTHING", `no provenance for ${scopeId}`);
  const scene = book.scenes.find((s) => s.id === prov["scene"]);
  if (!scene) throw new AuthorityError("RESTORE_NOTHING", `${prov["scene"]} is no longer a listed scene`);
  const abs = path.join(vault, ...scene.file.split("/"));
  const cur = rawSha(fs.readFileSync(abs));
  if (prov["writtenSha"] && cur !== prov["writtenSha"]) throw new AuthorityError("RESTORE_CONFLICT", `${scene.file} changed after the assistant's write; restore refused so that later edits are not lost`);
  safeWrite(vault, scene.file, decodeStrict(fs.readFileSync(hist)), { kind: "sha256", value: cur }, { allowed: [`${book.rel}/scenes/`], op: `restore ${scopeId}`, actor: "author" });
  return { file: scene.file };
}

// ---------------------------------------------------------------------------
// Proposals: anything the assistant or a table read suggests. Never canon until accepted.

/** "perception": presence, speaker or observable records for table reads (canon/perception.yaml). */
export type ProposalKind = "fact" | "state" | "relationship" | "timeline" | "thread" | "preference" | "perception";
const REGISTER_OF: Record<Exclude<ProposalKind, "preference">, string> = { fact: "facts", state: "states", relationship: "relationships", timeline: "timeline", thread: "threads", perception: "perception" };

export interface Proposal {
  readonly id: string;
  readonly kind: ProposalKind;
  readonly origin: "assistant" | "author" | "table-read";
  readonly basedOnScene: string | null;
  readonly basedOnHash: string | null;
  readonly record: { [k: string]: Plain };
  readonly rationale: string;
  readonly authorDecision: "pending" | "accepted" | "rejected";
  readonly file: string;
  readonly rawSha: string;
}

export function listProposals(book: VBook): Proposal[] {
  const dir = path.join(book.root, "proposals");
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).filter((n) => /^PRP-\d{4}.*\.yaml$/.test(n)).sort().map((n) => {
    const bytes = fs.readFileSync(path.join(dir, n));
    const r = toPlain(parseYaml(decodeStrict(bytes))) as Record<string, Plain>;
    return {
      id: String(r["id"]), kind: String(r["kind"]) as ProposalKind, origin: String(r["origin"]) as Proposal["origin"],
      basedOnScene: r["basedOnScene"] ? String(r["basedOnScene"]) : null, basedOnHash: r["basedOnHash"] ? String(r["basedOnHash"]) : null,
      record: (r["record"] ?? {}) as { [k: string]: Plain }, rationale: String(r["rationale"] ?? ""), authorDecision: String(r["authorDecision"]) as Proposal["authorDecision"],
      file: `${book.rel}/proposals/${n}`, rawSha: rawSha(bytes),
    };
  });
}

export function propose(vault: string, slug: string, p: { kind: ProposalKind; origin: Proposal["origin"]; basedOnScene?: string; record: { [k: string]: Plain }; rationale: string }): Proposal {
  const book = loadBook(vault, slug);
  const scene = p.basedOnScene ? book.scenes.find((s) => s.id === p.basedOnScene) : undefined;
  if (p.basedOnScene && !scene) throw new AuthorityError("PROPOSAL_SCENE_UNKNOWN", `${p.basedOnScene} is not a listed scene`);
  const id = nextId(path.join(book.root, "proposals"), "PRP");
  const rel = `${book.rel}/proposals/${id}.yaml`;
  const record = p.kind === "fact" ? { ...p.record, status: "proposed" } : p.record;
  safeWrite(vault, rel, serialiseYaml({
    format: "fw-proposal-1", id, kind: p.kind, origin: p.origin, basedOnScene: scene?.id ?? "", basedOnHash: scene?.proseHash ?? "",
    record, rationale: p.rationale, authorDecision: "pending",
  }), { kind: "absent" }, { allowed: [`${book.rel}/proposals/`], op: "propose", actor: p.origin === "author" ? "author" : "assistant" });
  return listProposals(loadBook(vault, slug)).find((x) => x.id === id)!;
}

/** Author act: accept (append to the register, locked if a fact) or reject a proposal. */
export function decideProposal(vault: string, slug: string, id: string, decision: "accepted" | "rejected", _author: AuthorPresence, clock: () => Date = () => new Date()): void {
  const book = loadBook(vault, slug);
  const p = listProposals(book).find((x) => x.id === id);
  if (!p) throw new AuthorityError("PROPOSAL_UNKNOWN", `${id} not found`);
  if (p.authorDecision !== "pending") throw new AuthorityError("PROPOSAL_DECIDED", `${id} is already ${p.authorDecision}`);
  if (decision === "accepted" && p.kind !== "preference") {
    const reg = REGISTER_OF[p.kind];
    const rel = `${book.rel}/canon/${reg}.yaml`;
    const abs = path.join(vault, ...rel.split("/"));
    const exists = fs.existsSync(abs);
    const prior = exists ? decodeStrict(fs.readFileSync(abs)) : "";
    const record = p.kind === "fact" ? { ...p.record, status: "locked" } : p.record;
    const item = serialiseYaml({ x: [record] }).replace(/^x:\n/, "").replace(/^  /gm, "");
    const sep = prior === "" || prior.endsWith("\n") ? "" : "\n";
    const content = `${prior}${sep}# accepted ${p.id} by the author, ${clock().toISOString().slice(0, 10)}\n${item}`;
    safeWrite(vault, rel, content, exists ? { kind: "sha256", value: rawSha(fs.readFileSync(abs)) } : { kind: "absent" }, { allowed: [`${book.rel}/canon/`], op: `accept ${p.id}`, actor: "author" });
    const check = loadBook(vault, slug);
    const bad = check.findings.find((f) => f.file === rel && (f.code === "YAML_INVALID" || f.code === "FIELD_INVALID" || f.code === "RECORD_ID_DUPLICATE"));
    if (bad) {
      // The register goes back to what it was. Only the text written a moment ago is ever replaced.
      if (exists) safeWrite(vault, rel, prior, { kind: "sha256", value: rawSha(Buffer.from(content, "utf8")) }, { allowed: [`${book.rel}/canon/`], op: `undo ${p.id}`, actor: "engine" });
      else if (rawSha(fs.readFileSync(abs)) === rawSha(Buffer.from(content, "utf8"))) fs.unlinkSync(abs);
      throw new AuthorityError("PROPOSAL_RECORD_INVALID", `the record cannot be used (${bad.detail}). Nothing was changed`);
    }
  }
  const plain = toPlain(parseYaml(decodeStrict(fs.readFileSync(path.join(vault, ...p.file.split("/")))))) as { [k: string]: Plain };
  plain["authorDecision"] = decision;
  plain["decidedAt"] = clock().toISOString();
  safeWrite(vault, p.file, serialiseYaml(plain), { kind: "sha256", value: p.rawSha }, { allowed: [`${book.rel}/proposals/`], op: `decide ${p.id}`, actor: "author" });
}

/** Author act: record an approval of the book's current complete content. */
export function approve(vault: string, slug: string, author: AuthorPresence, clock: () => Date = () => new Date()): string {
  const marker = readMarker(vault);
  const book = loadBook(vault, slug);
  const blocking = book.findings.filter((f) => f.severity === "error" && f.code !== "AUTHOR_REQUIRED_OPEN");
  if (blocking.length) throw new AuthorityError("APPROVAL_REFUSED", `the book has ${blocking.length} error finding(s); fix them before approving`);
  const id = nextId(path.join(book.root, "_fw", "approvals"), "APR");
  const rec = buildApproval(book, id, marker.author, clock().toISOString(), author.method);
  safeWrite(vault, `${book.rel}/_fw/approvals/${id}.yaml`, serialiseYaml(approvalToPlain(rec)), { kind: "absent" }, { allowed: [`${book.rel}/_fw/approvals/`], op: "approve", actor: "author" });
  return id;
}

export { ConcurrentChangeError };
export type { VScene };
