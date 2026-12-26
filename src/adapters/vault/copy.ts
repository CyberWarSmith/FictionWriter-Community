/**
 * An independent, verified copy of a whole project, and restoring one into a new empty folder.
 *
 * This is a plain copy, not an encrypted backup and not an archive. Every file is listed with its checksum in
 * fw-copy.json, which is written last: a copy without it, or with any file missing, changed or added, is
 * refused. Neither direction ever writes over an existing file, follows a link, or writes inside a Git
 * repository or a folder that a sync program is known to manage.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { isReparse } from "./fsguard.js";
import { readMarker } from "./load.js";
import { rawSha, readJournal } from "./write.js";

interface Entry { readonly path: string; readonly size: number; readonly sha: string }
export interface CopyResult { readonly files: number; readonly bytes: number; readonly manifestSha: string }
const MANIFEST = "fw-copy.json";
const SYNCED = /^(onedrive.*|dropbox.*|google ?drive.*|my drive|icloud ?drive|box|nextcloud)$/i;

function walk(root: string): string[] {
  const out: string[] = [];
  const go = (dir: string) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
      const abs = path.join(dir, e.name);
      if (isReparse(abs)) throw new Error(`COPY_REFUSED: ${path.relative(root, abs)} is a link; links are never followed or copied`);
      if (e.isDirectory()) go(abs); else if (e.isFile()) out.push(path.relative(root, abs).split(path.sep).join("/")); else throw new Error(`COPY_REFUSED: ${e.name} is not an ordinary file`);
    }
  };
  go(root);
  return out;
}

/** A private place: absolute, empty or new, not a link, not inside Git, not in a known synchronised folder. */
export function privatePlace(dir: string): string {
  const abs = path.resolve(dir);
  if (abs.split(path.sep).some((s) => SYNCED.test(s))) throw new Error("PLACE_SYNCED: that folder looks as if a sync program copies it online; choose one that stays on this computer");
  for (let d = abs; ; d = path.dirname(d)) {
    if (fs.existsSync(d) && fs.existsSync(path.join(d, ".git"))) throw new Error("PLACE_IN_GIT: that folder is inside a Git repository; private writing never goes there");
    if (fs.existsSync(d) && d !== path.dirname(d) && isReparse(d)) throw new Error("PLACE_IS_LINK: that folder is reached through a link");
    if (d === path.dirname(d)) break;
  }
  if (fs.existsSync(abs) && fs.readdirSync(abs).length) throw new Error("PLACE_NOT_EMPTY: choose a new or empty folder; nothing was written");
  return abs;
}
const inside = (child: string, parent: string) => { const r = path.relative(parent, child); return r === "" || (!r.startsWith("..") && !path.isAbsolute(r)); };

function put(from: string, to: string, files: readonly Entry[]): void {
  for (const f of files) {
    const target = path.join(to, ...f.path.split("/"));
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.copyFileSync(path.join(from, ...f.path.split("/")), target, fs.constants.COPYFILE_EXCL);
    if (rawSha(fs.readFileSync(target)) !== f.sha) throw new Error(`COPY_NOT_COMPLETE: ${f.path} did not arrive intact; do not rely on this folder`);
  }
  const got = walk(to);
  if (got.length !== files.length) throw new Error("COPY_NOT_COMPLETE: the number of files does not match; do not rely on this folder");
}

export function makeCopy(vault: string, dest: string, clock: () => Date): CopyResult {
  readMarker(vault);
  if (readJournal(vault).some((j) => j.status === "started")) throw new Error("JOURNAL_INCOMPLETE: a save was interrupted; run fw recover before making a copy");
  const to = privatePlace(dest);
  if (inside(to, path.resolve(vault)) || inside(path.resolve(vault), to)) throw new Error("PLACE_INSIDE_PROJECT: a copy inside the project it copies protects nothing");
  const files = walk(vault).map((p): Entry => { const b = fs.readFileSync(path.join(vault, ...p.split("/"))); return { path: p, size: b.length, sha: rawSha(b) }; });
  fs.mkdirSync(path.join(to, "files"), { recursive: true });
  put(vault, path.join(to, "files"), files);
  if (walk(vault).length !== files.length || files.some((f) => rawSha(fs.readFileSync(path.join(vault, ...f.path.split("/")))) !== f.sha)) throw new Error("COPY_NOT_COMPLETE: the project changed while it was being copied; make the copy again in a new folder");
  const manifest = `${JSON.stringify({ format: "fw-copy-1", madeAt: clock().toISOString(), files }, null, 1)}\n`;
  fs.writeFileSync(path.join(to, MANIFEST), manifest, { flag: "wx" });
  return { files: files.length, bytes: files.reduce((n, f) => n + f.size, 0), manifestSha: rawSha(manifest) };
}

export function verifyCopy(copy: string): CopyResult & { readonly entries: readonly Entry[] } {
  const m = path.join(copy, MANIFEST);
  if (!fs.existsSync(m)) throw new Error("COPY_UNFINISHED: this folder has no copy record, so it is not a complete copy");
  const text = fs.readFileSync(m, "utf8");
  const rec = JSON.parse(text) as { format: string; files: Entry[] };
  if (rec.format !== "fw-copy-1") throw new Error("COPY_UNFINISHED: the copy record is not one this program writes");
  const have = new Set(walk(path.join(copy, "files")));
  const bad = rec.files.filter((f) => { if (!have.delete(f.path)) return true; return rawSha(fs.readFileSync(path.join(copy, "files", ...f.path.split("/")))) !== f.sha; }).map((f) => f.path);
  bad.push(...have);
  if (bad.length) throw new Error(`COPY_DAMAGED: ${bad.length} file(s) are missing, changed or unexpected (${bad.slice(0, 3).join(", ")}); it is not used`);
  return { files: rec.files.length, bytes: rec.files.reduce((n, f) => n + f.size, 0), manifestSha: rawSha(text), entries: rec.files };
}

export function restoreCopy(copy: string, dest: string): CopyResult {
  const v = verifyCopy(copy);
  const to = privatePlace(dest);
  if (inside(to, path.resolve(copy))) throw new Error("PLACE_INSIDE_COPY: choose a folder outside the copy");
  fs.mkdirSync(to, { recursive: true });
  put(path.join(copy, "files"), to, v.entries);
  readMarker(to);
  return { files: v.files, bytes: v.bytes, manifestSha: v.manifestSha };
}
