/**
 * Whole-book check: the unchanged core validate() on the compiled v1 envelope, plus the
 * adapter's own findings (load, approval, journal, proposals, motifs). Release readiness is
 * a whole-book verdict (author decision 1.4).
 *
 * The compiled envelope always carries `approval: null`, because a vault approval is an
 * fw-approval-1 record, not a v1 snapshot. Core therefore always reports APPROVAL_MISSING;
 * that finding is shown and marked as replaced by the vault approval gate (APPROVAL_NONE,
 * APPROVAL_STALE_SCENE, APPROVAL_STALE_RECORD, APPROVAL_SCENE_SET), which is at least as
 * strict: it covers every scene, record and the reading order. Every other core finding
 * counts exactly as the core reports it.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { validate, type Report } from "../../core/report.js";
import type { Issue } from "../../core/issue.js";
import { compile, loadBook, locate, readMarker, type Compiled, type VBook } from "./load.js";
import { approvalFindings, approvalFromPlain, type ApprovalRecord } from "./approval.js";
import { finding, sortFindings, type AdapterFinding } from "./findings.js";
import { ConcurrentChangeError, currentSha, readJournal } from "./write.js";
import { validateDestination } from "./fsguard.js";
import { listProposals } from "./authoring.js";
import { parseYaml, toPlain } from "./yaml.js";
import { decodeStrict, canonicalProse } from "./text.js";

export interface CoreFindingView {
  readonly code: string;
  readonly severity: string;
  readonly pointer: string;
  readonly file: string | null;
  readonly line: number | null;
  readonly sceneId: string | null;
  readonly replacedByVaultGate: boolean;
  readonly motif: string | null;
}

export interface BookCheck {
  readonly book: VBook;
  readonly compiled: Compiled;
  readonly report: Report;
  readonly core: readonly CoreFindingView[];
  readonly adapter: readonly AdapterFinding[];
  readonly approval: ApprovalRecord | null;
  readonly releaseReady: boolean;
  readonly blockers: readonly string[];
}

export function latestApproval(book: VBook): { record: ApprovalRecord | null; file: string | null; error: string | null } {
  const dir = path.join(book.root, "_fw", "approvals");
  if (!fs.existsSync(dir)) return { record: null, file: null, error: null };
  const names = fs.readdirSync(dir).filter((n) => /^APR-\d{4}\.yaml$/.test(n)).sort();
  const last = names[names.length - 1];
  if (!last) return { record: null, file: null, error: null };
  const file = `${book.rel}/_fw/approvals/${last}`;
  try {
    return { record: approvalFromPlain(toPlain(parseYaml(decodeStrict(fs.readFileSync(path.join(dir, last)))))), file, error: null };
  } catch (e) {
    return { record: null, file, error: e instanceof Error ? e.message : "invalid" };
  }
}

function motifFor(book: VBook, compiled: Compiled, issue: Issue): string | null {
  if (issue.code !== "PHRASE") return null;
  const m = /^\/book\/scenes\/(\d+)/.exec(issue.path);
  const scene = m ? compiled.envelope.book.scenes[Number(m[1])] : undefined;
  const loc = issue.locations[0];
  if (!scene || !loc) return null;
  const line = scene.text.split("\n")[loc.line - 1] ?? "";
  const from = [...line].slice(loc.column - 1).join("").toLowerCase();
  for (const t of book.threads) {
    if (t.kind !== "motif" || !t.phrase) continue;
    const words = t.phrase.toLowerCase().split(/\s+/);
    for (let i = 0; i < words.length; i++) if (from.startsWith(words.slice(i).join(" ").slice(0, 12))) return t.id;
  }
  return null;
}

/** The first profile forbids em dashes. That is one house style, not a rule of fiction, so a "fiction-1" book does not have it. */
export function appliesTo(book: VBook, code: string): boolean { return !(book.profile === "fiction-1" && code === "EM_DASH"); }

export function checkBook(vault: string, slug: string): BookCheck {
  const marker = readMarker(vault);
  const book = loadBook(vault, slug);
  const compiled = compile(book);
  const report = validate(compiled.envelope);
  const core: CoreFindingView[] = report.issues.filter((i) => appliesTo(book, i.code)).map((i) => {
    const src = locate(compiled, i.path);
    const loc = i.locations[0];
    return {
      code: i.code, severity: i.severity, pointer: i.path, file: src?.file ?? null,
      line: src && loc ? src.lineOffset + loc.line : null, sceneId: i.sceneId, replacedByVaultGate: i.code === "APPROVAL_MISSING",
      motif: motifFor(book, compiled, i),
    };
  });
  const adapter: AdapterFinding[] = [...book.findings];
  const appr = latestApproval(book);
  if (appr.error) adapter.push(finding("APPROVAL_INVALID", appr.file, appr.error));
  else adapter.push(...approvalFindings(book, appr.record, marker.author, appr.file));
  for (const j of readJournal(vault).filter((x) => x.status === "started")) adapter.push(finding("JOURNAL_INCOMPLETE", j.target, `interrupted write ${j.id}; run recover`));
  for (const p of listProposals(book).filter((x) => x.authorDecision === "pending")) adapter.push(finding("PROPOSAL_PENDING", p.file, `${p.kind} proposal from ${p.origin}`, { sceneId: p.basedOnScene }));
  for (const c of core.filter((x) => x.motif)) adapter.push(finding("MOTIF_INTENTIONAL", c.file, `PHRASE warning matches declared motif ${c.motif}`, { line: c.line, sceneId: c.sceneId }));
  const sorted = sortFindings(adapter);
  const blockers = [
    ...core.filter((c) => c.severity === "error" && !c.replacedByVaultGate).map((c) => `core ${c.code} ${c.file ?? c.pointer}`),
    ...sorted.filter((a) => a.blocksRelease).map((a) => `${a.code} ${a.file ?? ""}`),
  ];
  // Core warnings that are release-gate findings (FACT_NOT_APPROVED) also block a release here.
  for (const c of core) if (c.code === "FACT_NOT_APPROVED") blockers.push(`core FACT_NOT_APPROVED ${c.file ?? c.pointer}`);
  return { book, compiled, report, core, adapter: sorted, approval: appr.record, releaseReady: blockers.length === 0 && report.status !== "ERROR", blockers };
}

/** A reading copy: labelled, never a release, never claims approval (L25). */
/**
 * Keeps a reading copy that was edited by hand before it is rebuilt. The journal holds the
 * checksum of every copy the engine wrote; anything else is treated as edited and copied, byte for byte,
 * beside it. Returns the kept file, or null when there was nothing to keep. Throws, before anything is
 * rebuilt, if the edited text could not be kept.
 */
export function keepEditedCopy(vault: string, rel: string, allowed: readonly string[]): string | null {
  const abs = validateDestination(vault, rel, allowed);
  const cur = currentSha(abs);
  if (cur === null || readJournal(vault).some((j) => j.op === "reading-copy" && j.target === rel && j.after === cur)) return null;
  for (let n = 1; ; n++) {
    const keptRel = rel.replace(/\.md$/, `-edited-${cur.slice(0, 8)}${n > 1 ? `-${n}` : ""}.md`);
    const keptAbs = validateDestination(vault, keptRel, allowed);
    const there = currentSha(keptAbs);
    if (there === cur) return keptRel;
    if (there !== null) continue;
    fs.copyFileSync(abs, keptAbs, fs.constants.COPYFILE_EXCL);
    if (currentSha(keptAbs) !== cur) throw new ConcurrentChangeError(rel, "the copy was being edited; nothing was rebuilt");
    return keptRel;
  }
}

export function readingCopy(check: BookCheck, generatedAt: string): string {
  const b = check.book;
  const lines: string[] = [];
  lines.push("<!-- GENERATED by FictionWriter. Do not edit; edit the scene files instead. -->");
  lines.push(`# ${b.title}`);
  lines.push("");
  lines.push(`> READING COPY. Not a release and not an approval. Generated ${generatedAt}.`);
  lines.push(`> Release readiness: ${check.releaseReady ? "READY (still requires the author's release decision)" : `NOT READY (${check.blockers.length} blocking item(s))`}.`);
  lines.push("> This copy is rebuilt from your scenes. To change the story, edit the scene files; changes made here do not reach them.");
  const stale = check.adapter.filter((a) => a.code === "APPROVAL_STALE_SCENE" || a.code === "APPROVAL_NONE");
  if (stale.length) lines.push(`> Approval: ${check.adapter.some((a) => a.code === "APPROVAL_NONE") ? "none recorded" : `stale for ${new Set(stale.map((s) => s.sceneId)).size} scene(s)`}.`);
  for (const ch of b.chapters) {
    lines.push("");
    lines.push(`## Chapter ${ch.number}${ch.title ? `: ${ch.title}` : ""}`);
    ch.scenes.forEach((sid, i) => {
      const s = b.scenes.find((x) => x.id === sid);
      lines.push("");
      if (i > 0) { lines.push("* * *"); lines.push(""); }
      if (!s) { lines.push(`> [MISSING SCENE ${sid}]`); return; }
      const body = canonicalProse(s.body).trim();
      if (s.handoff && s.handoff.status === "pending") {
        lines.push(`> **[ AUTHOR REQUIRED: ${s.handoff.id} ]** This scene is reserved for the author.`);
        lines.push(`> Location: ${s.handoff.location}`);
        lines.push(`> Entry: ${s.handoff.entry}`);
        lines.push(`> Exit: ${s.handoff.exit}`);
        lines.push(`> Boundaries: ${s.handoff.boundaries}`);
        if (body) { lines.push(""); lines.push(body); }
      } else lines.push(body);
    });
  }
  lines.push("");
  return lines.join("\n");
}
