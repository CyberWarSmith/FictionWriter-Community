// Makes the Windows package: node release/build.mjs [--node <node.exe>] [--licence <Node's LICENSE>]
// Without --node it takes the pinned Node.js from nodejs.org and checks it against the number below.
import * as fs from "node:fs";
import * as path from "node:path";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";

const NODE = "24.24.0";
const root = path.resolve(import.meta.dirname, ".."), out = path.join(root, "out"), pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8")), V = pkg.version;
const arg = (k) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : null; }, sha = (b) => createHash("sha256").update(b).digest("hex");
const name = `FictionWriter-${V}-Windows-x64`;
fs.mkdirSync(out, { recursive: true });
// Everything in the packages comes from committed files, so a private note lying about cannot slip in.
const git = fs.existsSync(path.join(root, ".git"));
if (git && execFileSync("git", ["status", "--porcelain"], { cwd: root, encoding: "utf8" }).trim()) throw new Error("There are changes or files that are not committed. Nothing was built.");
fs.rmSync(path.join(out, `FictionWriter-${V}-Source.zip`), { force: true });

async function get(file) {
  const kept = path.join(out, "download", `node-${NODE}`, file.replaceAll("/", "-"));
  if (!fs.existsSync(kept)) { const r = await fetch(`https://nodejs.org/dist/v${NODE}/${file}`); if (!r.ok) throw new Error(`nodejs.org: ${r.status}`); fs.mkdirSync(path.dirname(kept), { recursive: true }); fs.writeFileSync(kept, Buffer.from(await r.arrayBuffer())); }
  return fs.readFileSync(kept);
}
let node;
if (arg("--node")) node = fs.readFileSync(arg("--node"));
else {
  node = await get("win-x64/node.exe");
  const said = (await get("SHASUMS256.txt")).toString("utf8").split("\n").find((l) => l.endsWith("  win-x64/node.exe"))?.split(" ")[0], pinned = fs.readFileSync(path.join(root, "release", "node.sha256"), "utf8").trim().split(/\s+/)[0];
  if (sha(node) !== said || sha(node) !== pinned) throw new Error("The downloaded Node.js does not have the expected checksum. Nothing was built.");
}
const licence = arg("--licence") ? fs.readFileSync(arg("--licence")) : Buffer.from(await (await fetch(`https://raw.githubusercontent.com/nodejs/node/v${NODE}/LICENSE`)).arrayBuffer());
if (!licence.toString("utf8").startsWith("Node.js is licensed")) throw new Error("Node's licence text could not be read");

fs.rmSync(path.join(root, "dist"), { recursive: true, force: true });
execFileSync(process.execPath, [path.join(root, "node_modules", "typescript", "bin", "tsc"), "-p", path.join(root, "tsconfig.build.json")], { stdio: "inherit" });
const { writeZip } = await import(pathToFileURL(path.join(root, "dist", "formats", "zip.js")).href);

const files = [], base = `FictionWriter/versions/${V}`, when = new Date(process.env.SOURCE_DATE_EPOCH ? Number(process.env.SOURCE_DATE_EPOCH) * 1000 : Date.now());
const add = (to, data) => files.push({ name: to, data: Buffer.isBuffer(data) ? data : Buffer.from(data) });
const tree = (from, to, which) => { for (const e of fs.readdirSync(from, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) { const p = path.join(from, e.name); if (e.isDirectory()) tree(p, `${to}/${e.name}`, which); else if (which.test(e.name)) add(`${to}/${e.name}`, fs.readFileSync(p)); } };
add(`${base}/runtime/node.exe`, node); add(`${base}/runtime/LICENSE-node.txt`, licence);
tree(path.join(root, "dist"), `${base}/app/dist`, /\.js$/);
for (const d of ["ui", "workflows", "assistants", "docs"]) tree(path.join(root, d), `${base}/app/${d}`, /\.(js|css|html|svg|md|png)$/);
for (const dep of Object.keys(pkg.dependencies)) tree(path.join(root, "node_modules", dep), `${base}/app/node_modules/${dep}`, /^(LICENSE.*|package\.json|.*(?<!\.test)\.js)$/);
add(`${base}/app/package.json`, `${JSON.stringify({ name: pkg.name, version: V, private: true, license: pkg.license, type: "module", dependencies: pkg.dependencies }, null, 2)}\n`);
add("FictionWriter/LICENSE.txt", fs.readFileSync(path.join(root, "LICENSE")));
add("FictionWriter/NOTICE.txt", fs.readFileSync(path.join(root, "NOTICE")));
for (const f of ["LICENSE", "NOTICE", "THIRD-PARTY-NOTICES.md", "SECURITY.md", "SUPPORT.md", "CHANGELOG.md"]) add(`${base}/app/${f}`, fs.readFileSync(path.join(root, f)));
add("FictionWriter/current.txt", V);
add("FictionWriter/README.txt", `FictionWriter ${V}\r\n\r\nOpen FictionWriter.cmd to start. If you used the installer, FictionWriter is also in the Start menu. It opens in your browser and works without internet.\r\nThe guides are in versions\\${V}\\app\\docs.\r\nYour books are not in this folder. You choose their folder when you first start.\r\n\r\nIn plain words: The software is my design. Please don't change it without forking the repo. Anything you write using it is yours to do with as you please.\r\nThe licence itself is the Apache License 2.0, in LICENSE.txt. If the two ever differ, the licence counts.\r\nCopyright 2026 The FictionWriter Project - A Project under Brain Itch Studios\r\n`);

const csc = path.join(process.env.SystemRoot ?? "C:\\Windows", "Microsoft.NET", "Framework64", "v4.0.30319", "csc.exe"), win = path.join(root, "release", "windows");
const compile = (src, exe, more = []) => execFileSync(csc, ["/nologo", "/target:winexe", "/platform:x64", "/optimize+", "/warn:4", `/win32icon:${path.join(win, "icon.ico")}`, `/out:${exe}`, "/r:System.Windows.Forms.dll", "/r:System.Drawing.dll", "/r:System.Core.dll", "/r:System.IO.Compression.dll", "/r:System.IO.Compression.FileSystem.dll", ...more, path.join(win, src), path.join(win, "Shortcut.cs")], { stdio: "inherit" });
// The program has no launcher of its own: the signed Node.js runs start.mjs, and Windows PowerShell runs uninstall.ps1.
for (const f of ["start.mjs", "uninstall.ps1"]) add(`FictionWriter/${f}`, fs.readFileSync(path.join(win, f)));
add("FictionWriter/FictionWriter.ico", fs.readFileSync(path.join(win, "icon.ico")));
const run = `"%~dp0versions\\${V}\\runtime\\node.exe" "%~dp0start.mjs"`;
add("FictionWriter/FictionWriter.cmd", `@echo off\r\nif "%~1"=="" (start "FictionWriter" /min ${run}) else (${run} %*)\r\n`);
const zip = path.join(out, `${name}.zip`); fs.writeFileSync(zip, writeZip(files, when));
compile("Setup.cs", path.join(out, `${name}-Setup.exe`), [`/resource:${zip},payload.zip`]);

// The source package holds exactly the files that Git tracks here, so that nothing private lying about can slip in.
const tracked = git ? execFileSync("git", ["ls-files", "-z"], { cwd: root, encoding: "utf8" }).split("\0").filter(Boolean).sort() : [];
if (tracked.length) { fs.writeFileSync(path.join(out, `FictionWriter-${V}-Source.zip`), writeZip(tracked.map((f) => ({ name: `FictionWriter-${V}/${f}`, data: fs.readFileSync(path.join(root, f)) })), when)); }
else console.log("No Git repository here, so no source package was made.");
if (fs.existsSync(path.join(root, "RELEASE-NOTES.md"))) fs.copyFileSync(path.join(root, "RELEASE-NOTES.md"), path.join(out, "RELEASE-NOTES.md"));
const art = [`${name}-Setup.exe`, `${name}.zip`, `FictionWriter-${V}-Source.zip`, "RELEASE-NOTES.md"].filter((f) => fs.existsSync(path.join(out, f)));
fs.writeFileSync(path.join(out, "SHA256SUMS.txt"), art.map((f) => `${sha(fs.readFileSync(path.join(out, f)))}  ${f}\n`).join(""));
for (const f of art) console.log(`${(fs.statSync(path.join(out, f)).size / 1048576).toFixed(1).padStart(6)} MB  ${f}`);
