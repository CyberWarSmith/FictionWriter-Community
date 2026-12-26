/**
 * Local Windows CLI adapter.
 *
 *   node dist/cli.js validate <input.json>
 *   node dist/cli.js review   <input.json> <new-output.md>
 *   node dist/cli.js release  <input.json> <new-output.md>
 *
 * - stdout: exactly one JSON report (report format 2) and a newline, for every
 *   request that names an input. Nothing else is ever written to stdout.
 * - stderr: short sanitised diagnostics. Never a path, file content, exception
 *   text or stack trace.
 * - Exit codes: 0 PASS, 1 BLOCKED, 2 ERROR (including usage errors).
 * - The CLI calls the same pure functions as every other caller: validate()
 *   and assemble(). It has no way to create or change an approval.
 *
 * Files:
 * - The input is read as bytes and decoded as strict UTF-8 (one leading BOM is
 *   ignored). It is never written to.
 * - review and release write only to a new file: an existing target, or a
 *   missing parent directory, is refused. The text is written to a temporary
 *   file in the target's directory, flushed, and then linked into place, which
 *   fails rather than replacing a file that appeared meanwhile. On any failure
 *   the temporary file is removed and no target is left behind.
 * - A write failure turns the report into ERROR with TRANSPORT_FAILURE, so a
 *   PASS report always means the release file was completely written.
 * - A BLOCKED release writes nothing (exit 1). ERROR writes nothing (exit 2).
 */
import { assemble, type AssemblyMode } from "../../assembly/assemble.js";
import { failureReport, validate, type Report } from "../../core/report.js";

export const USAGE = [
  "usage: node dist/cli.js validate <input.json>",
  "       node dist/cli.js review <input.json> <new-output.md>",
  "       node dist/cli.js release <input.json> <new-output.md>",
].join("\n");

/** The file operations the CLI needs. Real Node fs in production; faults injectable in tests. */
export interface FileSystem {
  readFileSync(path: string): Uint8Array;
  existsSync(path: string): boolean;
  /** Opens a new file for writing; must fail if it exists ("wx"). Returns a descriptor. */
  openNewSync(path: string): number;
  writeSync(fd: number, data: Uint8Array): number;
  fsyncSync(fd: number): void;
  closeSync(fd: number): void;
  /** Creates `target` as a link to `existing`; must fail if `target` exists. */
  linkSync(existing: string, target: string): void;
  unlinkSync(path: string): void;
  dirname(path: string): string;
  basename(path: string): string;
  join(dir: string, name: string): string;
  isDirectory(path: string): boolean;
  pid: number;
}

export interface CliResult {
  readonly exitCode: 0 | 1 | 2;
  readonly stdout: string;
  readonly stderr: string;
}

const EXIT = { PASS: 0, BLOCKED: 1, ERROR: 2 } as const;

/** Runs one CLI invocation. Never throws. */
export function run(args: readonly string[], fs: FileSystem): CliResult {
  try {
    return runUnchecked(args, fs);
  } catch {
    // An unexpected failure is a sanitised RUNTIME_FAILURE, never PASS.
    return result(failureReport("RUNTIME_FAILURE"), ["error: unexpected internal failure; nothing was written"]);
  }
}

function runUnchecked(args: readonly string[], fs: FileSystem): CliResult {
  const [mode, input, output, ...extra] = args;
  const isAssembly = mode === "review" || mode === "release";
  if (mode !== "validate" && !isAssembly) return usage("unknown or missing mode");
  if (input === undefined || input === "") return usage("missing input path");
  if (extra.length > 0) return usage("too many arguments");
  if (mode === "validate" && output !== undefined) return usage("validate takes no output path");
  if (isAssembly && (output === undefined || output === "")) return usage(`${mode} needs a new output path`);

  // Refuse an unusable target before reading anything, so nothing is half done.
  if (isAssembly) {
    const refusal = checkTarget(output as string, input, fs);
    if (refusal !== null) return result(failureReport("TRANSPORT_FAILURE"), [`error: ${refusal}; nothing was written`]);
  }

  const read = readInput(input, fs);
  if (!read.ok) return result(failureReport(read.code), [`error: ${read.message}`]);

  if (!isAssembly) return result(validate(read.value), []);

  const assembly = assemble(read.value, mode as AssemblyMode);
  const report = assembly.report;
  if (assembly.output === null) {
    const why = report.status === "ERROR" ? "input has errors" : `status is ${report.status}`;
    return result(report, [`${mode} not written: ${why}`]);
  }
  const written = writeNew(output as string, assembly.output, fs);
  if (!written.ok) return result(failureReport("TRANSPORT_FAILURE"), [`error: ${written.message}; nothing was written`]);
  return result(report, [mode === "review" ? `review written (REVIEW ONLY, status ${report.status})` : "release written"]);
}

function usage(reason: string): CliResult {
  return { exitCode: 2, stdout: "", stderr: `error: ${reason}\n${USAGE}\n` };
}

function result(report: Report, diagnostics: readonly string[]): CliResult {
  return {
    exitCode: EXIT[report.status],
    stdout: `${JSON.stringify(report)}\n`,
    stderr: diagnostics.map((d) => `${d}\n`).join(""),
  };
}

type Read = { ok: true; value: unknown } | { ok: false; code: "INPUT_INVALID" | "TRANSPORT_FAILURE"; message: string };

function readInput(path: string, fs: FileSystem): Read {
  let bytes: Uint8Array;
  try {
    if (fs.isDirectory(path)) return { ok: false, code: "TRANSPORT_FAILURE", message: "input is a directory" };
    bytes = fs.readFileSync(path);
  } catch (e) {
    return { ok: false, code: "TRANSPORT_FAILURE", message: describe(e, "input") };
  }
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(bytes);
  } catch {
    return { ok: false, code: "INPUT_INVALID", message: "input is not valid UTF-8" };
  }
  try {
    return { ok: true, value: JSON.parse(text) as unknown };
  } catch {
    return { ok: false, code: "INPUT_INVALID", message: text.trim() === "" ? "input is empty" : "input is not valid JSON" };
  }
}

function checkTarget(output: string, input: string, fs: FileSystem): string | null {
  if (output === input) return "output must differ from input";
  if (fs.existsSync(output)) return "output already exists";
  const dir = fs.dirname(output);
  if (!fs.existsSync(dir) || !fs.isDirectory(dir)) return "output directory does not exist";
  return null;
}

type Written = { ok: true } | { ok: false; message: string };

/** Writes a new file without ever replacing one, leaving nothing behind on failure. */
function writeNew(target: string, text: string, fs: FileSystem): Written {
  const temp = fs.join(fs.dirname(target), `.${fs.basename(target)}.${fs.pid}.partial`);
  const bytes = new TextEncoder().encode(text);
  let fd: number | null = null;
  try {
    fd = fs.openNewSync(temp);
    let offset = 0;
    while (offset < bytes.length) {
      const n = fs.writeSync(fd, bytes.subarray(offset));
      if (n <= 0) throw new Error("short write");
      offset += n;
    }
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = null;
    fs.linkSync(temp, target);
  } catch (e) {
    if (fd !== null) {
      try { fs.closeSync(fd); } catch { /* already failing */ }
    }
    removeQuietly(temp, fs);
    return { ok: false, message: describe(e, "output") };
  }
  removeQuietly(temp, fs);
  return { ok: true };
}

function removeQuietly(path: string, fs: FileSystem): void {
  try {
    if (fs.existsSync(path)) fs.unlinkSync(path);
  } catch {
    /* best effort: the target was never created from a partial file */
  }
}

/** Maps a Node error to fixed wording. Never includes the path or message. */
function describe(e: unknown, what: "input" | "output"): string {
  const code = typeof e === "object" && e !== null && "code" in e ? String((e as { code: unknown }).code) : "";
  switch (code) {
    case "ENOENT": return what === "input" ? "input not found" : "output directory does not exist";
    case "EEXIST": return "output already exists";
    case "EACCES":
    case "EPERM": return `${what} not accessible`;
    case "EISDIR": return `${what} is a directory`;
    case "ENOSPC": return "no space left for output";
    default: return what === "input" ? "input could not be read" : "output could not be written";
  }
}
