/**
 * Filesystem safety for the vault adapter.
 *
 * Reading: every entry is examined with lstat before use. Symbolic links, junctions and other
 * reparse points are refused (PATH_UNSAFE) and never followed, so nothing outside the vault
 * can be read through a link. Names differing only by case are refused (PATH_CASE_COLLISION).
 * Writing: destinations are validated by validateDestination before any byte is written.
 * Tested on Windows 11 NTFS only; other platforms are not claimed.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { finding, type AdapterFinding } from "./findings.js";

export interface InventoryFile {
  /** Vault-relative path, forward slashes. */
  readonly rel: string;
  readonly abs: string;
  readonly size: number;
}

export interface Inventory {
  readonly files: readonly InventoryFile[];
  readonly findings: readonly AdapterFinding[];
}

/** Folders never read by the adapter: editor state, VCS data and free author notes. */
const SKIP_DIRS = new Set([".obsidian", ".git", ".trash", "notes", "node_modules"]);
const MANAGED_EXT = new Set([".md", ".yaml"]);

export function toRel(root: string, abs: string): string {
  return path.relative(root, abs).split(path.sep).join("/");
}

/** True when the entry is a link, junction or other reparse point. */
export function isReparse(abs: string): boolean {
  const st = fs.lstatSync(abs);
  if (st.isSymbolicLink()) return true;
  // A junction or mount point that lstat does not report as a link still resolves elsewhere.
  try {
    const real = fs.realpathSync.native(abs);
    return path.resolve(real).toLowerCase() !== path.resolve(abs).toLowerCase();
  } catch {
    return true;
  }
}

export function inventory(root: string, sub = ""): Inventory {
  const files: InventoryFile[] = [];
  const findings: AdapterFinding[] = [];
  const walk = (dirAbs: string) => {
    const entries = fs.readdirSync(dirAbs, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    const seen = new Map<string, string>();
    for (const e of entries) {
      const abs = path.join(dirAbs, e.name);
      const rel = toRel(root, abs);
      const lower = e.name.toLowerCase();
      const clash = seen.get(lower);
      if (clash !== undefined) {
        findings.push(finding("PATH_CASE_COLLISION", rel, `differs only by case from ${clash}`));
        continue;
      }
      seen.set(lower, e.name);
      if (isReparse(abs)) {
        findings.push(finding("PATH_UNSAFE", rel, "link, junction or reparse point; not followed"));
        continue;
      }
      if (e.isDirectory()) {
        if (SKIP_DIRS.has(e.name)) continue;
        walk(abs);
      } else if (e.isFile()) {
        const ext = path.extname(e.name).toLowerCase();
        if (!MANAGED_EXT.has(ext)) {
          if (!rel.startsWith("_generated/") && !/(^|\/)_generated\//.test(rel)) findings.push(finding("FILE_TYPE_UNSUPPORTED", rel, `extension ${ext || "(none)"} is not read`));
          continue;
        }
        files.push({ rel, abs, size: fs.statSync(abs).size });
      } else {
        findings.push(finding("PATH_UNSAFE", rel, "not a regular file or folder"));
      }
    }
  };
  const start = sub ? path.join(root, sub) : root;
  if (isReparse(start)) {
    findings.push(finding("PATH_UNSAFE", sub || ".", "vault or book folder is a link or junction"));
    return { files, findings };
  }
  walk(start);
  return { files, findings };
}

const WINDOWS_RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i;

export class UnsafePathError extends Error {
  constructor(readonly reason: string) {
    super(`PATH_UNSAFE: ${reason}`);
  }
}

/**
 * Validates a write destination given as a vault-relative path. It must stay inside the vault,
 * sit under one of `allowedPrefixes`, use an allowed extension, contain no link or junction
 * on any existing component, and not collide by case with an existing different name.
 * Returns the absolute path.
 */
export function validateDestination(root: string, rel: string, allowedPrefixes: readonly string[], allowedExt: readonly string[] = [".md", ".yaml"]): string {
  if (rel.includes("\\")) throw new UnsafePathError("use forward slashes");
  if (path.isAbsolute(rel) || /^[A-Za-z]:/.test(rel) || rel.startsWith("/")) throw new UnsafePathError("absolute path");
  const segments = rel.split("/");
  for (const s of segments) {
    if (s === "" || s === "." || s === "..") throw new UnsafePathError("empty, '.' or '..' segment");
    if (s.includes(":")) throw new UnsafePathError("':' (alternate data stream or drive) in name");
    if (/[<>"|?*\u0000-\u001f]/.test(s)) throw new UnsafePathError("character not allowed in a Windows name");
    if (/[ .]$/.test(s)) throw new UnsafePathError("name ends with a dot or space");
    if (WINDOWS_RESERVED.test(s)) throw new UnsafePathError("reserved Windows device name");
  }
  if (!allowedPrefixes.some((p) => rel.startsWith(p))) throw new UnsafePathError(`destination outside writable folders (${allowedPrefixes.join(", ")})`);
  if (!allowedExt.includes(path.extname(rel).toLowerCase())) throw new UnsafePathError("file type not writable");
  const rootAbs = path.resolve(root);
  const abs = path.resolve(rootAbs, ...segments);
  if (!abs.toLowerCase().startsWith(rootAbs.toLowerCase() + path.sep)) throw new UnsafePathError("path escapes the vault");
  // Check every existing component (including the root) for links, junctions and case clashes.
  let cur = rootAbs;
  if (isReparse(cur)) throw new UnsafePathError("vault root is a link or junction");
  for (const s of segments) {
    let names: string[];
    try {
      names = fs.readdirSync(cur);
    } catch {
      break; // parent does not exist yet; later components cannot exist either
    }
    const exact = names.includes(s);
    const caseClash = names.find((n) => n !== s && n.toLowerCase() === s.toLowerCase());
    if (caseClash !== undefined) throw new UnsafePathError(`'${s}' differs only by case from existing '${caseClash}'`);
    cur = path.join(cur, s);
    if (!exact) break;
    if (isReparse(cur)) throw new UnsafePathError(`'${s}' is a link, junction or reparse point`);
  }
  return abs;
}
