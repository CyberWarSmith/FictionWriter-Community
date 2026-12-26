/**
 * Safe, journalled vault writes.
 *
 * Every write:
 *  1. validates the destination (inside the vault, writable folder, no link, junction or
 *     case clash, allowed file type);
 *  2. checks the expected version: either "must not exist" or the exact SHA-256 of the
 *     current raw bytes the caller based its change on (so a concurrent edit is detected and
 *     never overwritten);
 *  3. records an intent in .fictionwriter/journal before touching the target;
 *  4. writes a new temporary file beside the target, flushes it to disk, re-checks the
 *     expected version, then either hard-links it into place (new files: fails rather than
 *     overwrite) or renames it over the target (replacement is atomic on NTFS);
 *  5. marks the journal entry complete.
 * Failure at any step leaves the original file untouched. An interrupted write is visible as
 * a journal entry with status `started` (JOURNAL_INCOMPLETE) and is resolved by `recover`,
 * which never deletes data: stray temporary files are moved into .fictionwriter/recovered/.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { createHash, randomBytes } from "node:crypto";
import { validateDestination, isReparse } from "./fsguard.js";
import { parseYaml, serialiseYaml, toPlain } from "./yaml.js";
import { decodeStrict } from "./text.js";

export type Expect = { readonly kind: "absent" } | { readonly kind: "sha256"; readonly value: string };

export class ConcurrentChangeError extends Error {
  constructor(readonly rel: string, readonly reason: string) {
    super(`WRITE_REFUSED: ${rel}: ${reason}`);
  }
}

export interface WriteOptions {
  readonly allowed: readonly string[];
  readonly op: string;
  readonly actor: "author" | "assistant" | "engine";
  /** Test hook: stop after this step to simulate an interruption. */
  readonly interruptAfter?: "journal" | "temp" | "claim";
  readonly clock?: () => Date;
  /** Test hook: replaces the file operations so locks and failures can be simulated. */
  readonly fsOps?: Partial<FsOps>;
}

export interface WriteResult {
  readonly journalId: string;
  readonly before: string | null;
  readonly after: string;
  /** True when the file was written and verified but its journal entry could not be closed; `recover` closes it. */
  readonly journalPending?: boolean;
}

export interface FsOps {
  readonly rename: (from: string, to: string) => void;
  /** Creates an empty file under a new name; fails when the name is taken. */
  readonly claim: (file: string) => void;
  readonly sleep: (ms: number) => void;
}
const pause = (ms: number): void => { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); };
const REAL_OPS: FsOps = { rename: (a, b) => fs.renameSync(a, b), claim: (f) => { fs.closeSync(fs.openSync(f, "wx")); }, sleep: pause };

/**
 * Waits between attempts when Windows reports a file as busy. Antivirus and indexers hold a
 * newly written file for a moment. Usually that is milliseconds, but a
 * lock of more than 0.8 s was seen once in verification with no other load. Bounded: about six seconds in
 * total, then the write fails cleanly.
 */
export const RETRY_DELAYS_MS: readonly number[] = [10, 25, 50, 100, 200, 400, 800, 1600, 2800];
const TRANSIENT = new Set(["EPERM", "EBUSY", "EACCES"]);
const codeOf = (e: unknown): string => (e as NodeJS.ErrnoException | null)?.code ?? "";

/** Runs `op`, retrying only transient lock errors. `before` runs ahead of EVERY attempt, so a file changed while waiting is never overwritten. */
function withRetry(op: () => void, before: () => void, sleep: (ms: number) => void): void {
  for (let i = 0; ; i++) {
    try { before(); op(); return; } catch (e) {
      if (!TRANSIENT.has(codeOf(e)) || i >= RETRY_DELAYS_MS.length) throw e;
      sleep(RETRY_DELAYS_MS[i]!);
    }
  }
}

/** Puts a finished temporary file in place, waiting out short locks. `check` runs before every attempt and throws if the target changed. */
export function replaceFile(from: string, to: string, check: () => void): void {
  withRetry(() => REAL_OPS.rename(from, to), check, REAL_OPS.sleep);
}

/** The target stayed locked for the whole retry period. Nothing was changed. */
export class WriteLockedError extends Error {
  constructor(readonly rel: string, readonly osCode: string) {
    super(`WRITE_LOCKED: ${rel}: another program is using this file (${osCode}); nothing was changed. Close it there, or wait a moment, and try again`);
  }
}

/** Content of a name that has been claimed for a new file but not filled yet. */
const EMPTY = createHash("sha256").update("").digest("hex");

export const rawSha = (bytes: Uint8Array | string) => createHash("sha256").update(bytes).digest("hex");

export function currentSha(abs: string): string | null {
  if (!fs.existsSync(abs)) return null;
  if (isReparse(abs)) throw new ConcurrentChangeError(abs, "target became a link or junction");
  return rawSha(fs.readFileSync(abs));
}

let counter = 0;
function journalId(clock: () => Date): string {
  const t = clock().toISOString().replace(/[-:.]/g, "").replace("T", "-").replace("Z", "");
  counter = (counter + 1) % 1000;
  return `J-${t}-${String(counter).padStart(3, "0")}-${randomBytes(3).toString("hex")}`;
}

function writeNewFileDurable(abs: string, data: string | Uint8Array): void {
  const fd = fs.openSync(abs, "wx");
  try {
    fs.writeSync(fd, typeof data === "string" ? Buffer.from(data, "utf8") : data);
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
}

function journalPath(vault: string, id: string): string {
  return path.join(vault, ".fictionwriter", "journal", `${id}.yaml`);
}

function setJournalStatus(vault: string, id: string, status: string, note?: string, ops: FsOps = REAL_OPS): void {
  const abs = journalPath(vault, id);
  const rec = toPlain(parseYaml(decodeStrict(fs.readFileSync(abs)))) as Record<string, string>;
  rec["status"] = status;
  if (note) rec["note"] = note;
  const tmp = `${abs}.tmp-${randomBytes(3).toString("hex")}`;
  writeNewFileDurable(tmp, serialiseYaml(rec));
  try {
    withRetry(() => ops.rename(tmp, abs), () => undefined, ops.sleep);
  } catch (e) {
    try { fs.unlinkSync(tmp); } catch { /* left beside the journal entry; harmless */ }
    throw e;
  }
}

/** Writes `content` to vault-relative `rel` under the rules above. */
export function safeWrite(vault: string, rel: string, content: string, expect: Expect, opts: WriteOptions): WriteResult {
  const clock = opts.clock ?? (() => new Date());
  const ops: FsOps = { ...REAL_OPS, ...opts.fsOps };
  const abs = validateDestination(vault, rel, opts.allowed);
  const check = () => {
    const cur = currentSha(abs);
    if (expect.kind === "absent" && cur !== null) throw new ConcurrentChangeError(rel, "file already exists; refusing to overwrite");
    if (expect.kind === "sha256" && cur === null) throw new ConcurrentChangeError(rel, "file no longer exists");
    if (expect.kind === "sha256" && cur !== expect.value) throw new ConcurrentChangeError(rel, "file changed since it was read (concurrent edit); nothing written");
    return cur;
  };
  let before: string | null = null;
  try {
    withRetry(() => undefined, () => { before = check(); }, ops.sleep);
  } catch (e) {
    if (TRANSIENT.has(codeOf(e))) throw new WriteLockedError(rel, codeOf(e)); // not even readable: nothing has been started
    throw e;
  }
  const after = rawSha(content);
  const id = journalId(clock);
  const tempRel = `${rel}.fw-tmp-${id}`;
  const tempAbs = `${abs}.fw-tmp-${id}`;
  fs.mkdirSync(path.join(vault, ".fictionwriter", "journal"), { recursive: true });
  writeNewFileDurable(journalPath(vault, id), serialiseYaml({
    format: "fw-journal-1", id, status: "started", op: opts.op, actor: opts.actor, target: rel, temp: tempRel,
    before: before ?? "absent", after, at: clock().toISOString(),
  }));
  if (opts.interruptAfter === "journal") throw new Error("SIMULATED_INTERRUPTION");
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  validateDestination(vault, rel, opts.allowed); // re-check: created folders must not be links
  writeNewFileDurable(tempAbs, content);
  if (opts.interruptAfter === "temp") throw new Error("SIMULATED_INTERRUPTION");
  let claimed = false;
  try {
    if (expect.kind === "absent") {
      // The name is claimed first (EEXIST instead of overwriting), then the finished file replaces the empty one.
      // Hard-linking the temporary file into place did both at once, but Windows then refused to replace about
      // 1 in 50 of those files for seconds afterwards, with no program holding them.
      withRetry(() => ops.claim(abs), check, ops.sleep);
      claimed = true;
      if (opts.interruptAfter === "claim") throw new Error("SIMULATED_INTERRUPTION");
      withRetry(() => ops.rename(tempAbs, abs), () => { if (currentSha(abs) !== EMPTY) throw new ConcurrentChangeError(rel, "file changed during the write; refusing to overwrite"); }, ops.sleep);
    } else {
      withRetry(() => ops.rename(tempAbs, abs), check, ops.sleep);
    }
  } catch (e) {
    if (opts.interruptAfter === "claim") throw e;
    // Cleaning up must never hide the original failure: an entry that cannot be closed stays `started` for recover.
    try {
      if (claimed && currentSha(abs) === EMPTY) fs.unlinkSync(abs); // our own empty placeholder, still empty
      if (fs.existsSync(tempAbs)) fs.unlinkSync(tempAbs);
      setJournalStatus(vault, id, "aborted", e instanceof Error ? e.message : "error", ops);
    } catch { /* see above */ }
    if (TRANSIENT.has(codeOf(e))) throw new WriteLockedError(rel, codeOf(e));
    if (e instanceof ConcurrentChangeError) throw e;
    if ((e as NodeJS.ErrnoException).code === "EEXIST") throw new ConcurrentChangeError(rel, "file appeared during the write; refusing to overwrite");
    throw e;
  }
  let written: string | null = null;
  try {
    withRetry(() => undefined, () => { written = currentSha(abs); }, ops.sleep);
  } catch (e) {
    // The log entry stays open, so `recover` settles it once the file can be read again.
    throw new Error(`WRITE_UNCONFIRMED: ${rel}: the file could not be read back (${codeOf(e) || "error"}), so the save is not confirmed. Run recover to find out what happened`);
  }
  if (written !== after) {
    try { setJournalStatus(vault, id, "verify-failed", undefined, ops); } catch { /* the failure below is what matters */ }
    throw new ConcurrentChangeError(rel, "content after write does not match; investigate");
  }
  try {
    setJournalStatus(vault, id, "completed", undefined, ops);
  } catch {
    // The file is written and verified, so this is a success; only the log entry is still open.
    return { journalId: id, before, after, journalPending: true };
  }
  return { journalId: id, before, after };
}

export interface JournalEntry { readonly id: string; readonly status: string; readonly target: string; readonly temp: string; readonly before: string; readonly after: string; readonly op: string; readonly actor: string }

export function readJournal(vault: string): JournalEntry[] {
  const dir = path.join(vault, ".fictionwriter", "journal");
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).filter((n) => n.endsWith(".yaml")).sort().map((n) => {
    let r: Record<string, string>;
    try {
      r = toPlain(parseYaml(decodeStrict(fs.readFileSync(path.join(dir, n))))) as Record<string, string>;
      if (typeof r !== "object" || r === null || !r["status"] || !r["target"] || !r["temp"]) throw new Error("incomplete");
    } catch {
      // A damaged log entry must not hide the others, or block recovery of them.
      return { id: n.replace(/\.yaml$/, ""), status: "unreadable", target: "", temp: "", before: "", after: "", op: "", actor: "" };
    }
    return { id: r["id"] ?? n, status: r["status"] ?? "?", target: r["target"] ?? "", temp: r["temp"] ?? "", before: r["before"] ?? "", after: r["after"] ?? "", op: r["op"] ?? "", actor: r["actor"] ?? "" };
  });
}

export interface RecoveryAction { readonly id: string; readonly target: string; readonly finding: string; readonly action: string }

/**
 * Diagnoses (and with apply=true resolves) interrupted writes. Never deletes anything:
 * a leftover temporary file is moved to .fictionwriter/recovered/.
 */
export function recover(vault: string, apply: boolean, fsOps: Partial<FsOps> = {}): RecoveryAction[] {
  const ops: FsOps = { ...REAL_OPS, ...fsOps };
  const out: RecoveryAction[] = [];
  const entries = readJournal(vault);
  for (const j of entries.filter((x) => x.status === "unreadable")) {
    out.push({ id: j.id, target: "(unknown)", finding: "this log entry is damaged and cannot be read", action: "no automatic action; compare the files changed around that time with your backup (the entry is kept)" });
  }
  for (const j of entries.filter((x) => x.status === "started")) {
    const abs = path.join(vault, ...j.target.split("/"));
    const tempAbs = path.join(vault, ...j.temp.split("/"));
    let cur: string | null;
    try { cur = currentSha(abs); } catch (e) {
      out.push({ id: j.id, target: j.target, finding: `the file cannot be read at the moment (${codeOf(e) || "error"})`, action: "nothing done; close other programs using the file and run recover again" });
      continue;
    }
    let findingText: string;
    let action: string;
    let status: string | null = null;
    let reserved = false;
    if (cur === j.after) {
      findingText = "the write completed before the interruption";
      action = "mark completed";
      status = "completed";
    } else if (j.before === "absent" && cur === EMPTY) {
      findingText = "the name of a new file was reserved, but its text was not put in; the write did not happen";
      action = "move the empty file and any unused temporary file to .fictionwriter/recovered/; mark rolled-back";
      status = "rolled-back";
      reserved = true;
    } else if ((cur ?? "absent") === j.before) {
      findingText = "the target is unchanged; the write did not happen";
      action = fs.existsSync(tempAbs) ? "keep target; move the unused temporary file to .fictionwriter/recovered/; mark rolled-back" : "keep target; mark rolled-back";
      status = "rolled-back";
    } else {
      findingText = "the target was changed by something else after the interruption";
      action = "no automatic action; the author decides (temporary file kept)";
    }
    if (apply && status) {
      try {
        const dest = path.join(vault, ".fictionwriter", "recovered");
        if (reserved) {
          fs.mkdirSync(dest, { recursive: true });
          withRetry(() => ops.rename(abs, path.join(dest, `${j.id}.empty${path.extname(j.target)}`)), () => { if (currentSha(abs) !== EMPTY) throw new Error("CHANGED"); }, ops.sleep);
        }
        if (status === "rolled-back" && fs.existsSync(tempAbs)) {
          fs.mkdirSync(dest, { recursive: true });
          withRetry(() => ops.rename(tempAbs, path.join(dest, `${j.id}${path.extname(j.target)}`)), () => undefined, ops.sleep);
        }
        setJournalStatus(vault, j.id, status, "resolved by recover", ops);
      } catch (e) {
        // Recovery of one entry failed: say so, keep everything, carry on with the rest.
        action = `RECOVERY FAILED (${codeOf(e) || "error"}); nothing was lost and the entry is still open. Close other programs using the file and run recover again`;
      }
    }
    out.push({ id: j.id, target: j.target, finding: findingText, action });
  }
  return out;
}
