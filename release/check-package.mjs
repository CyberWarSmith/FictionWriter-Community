// Tries the finished Windows package as a person would: install, start, write, update, go back, remove, install again.
//   node release/check-package.mjs <folder with the package> [--next <a later Setup.exe>] [--register]
// Everything happens in new temporary folders with separate settings. Only --register also tries the Start menu
// entry and the list of installed programs; it refuses to run when FictionWriter is already installed.
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

const dir = path.resolve(process.argv[2] ?? "out"), arg = (k) => { const i = process.argv.indexOf(k); return i > 0 ? path.resolve(process.argv[i + 1]) : null; };
const setup = path.join(dir, fs.readdirSync(dir).find((f) => f.endsWith("-Setup.exe"))), zip = path.join(dir, fs.readdirSync(dir).find((f) => f.endsWith("-x64.zip"))), next = arg("--next"), register = process.argv.includes("--register");
const top = fs.mkdtempSync(path.join(os.tmpdir(), "fw package \u00e9\u0142 ")), prog = path.join(top, "My Programs \u00fc", "FictionWriter"), data = path.join(top, "settings"), lib = path.join(top, "My Library \u00f1");
const win = process.env.SystemRoot, sys = path.join(win, "System32");
// No developer tool can be found through this environment.
const env = { SystemRoot: win, windir: win, PATH: sys, TEMP: os.tmpdir(), TMP: os.tmpdir(), FICTIONWRITER_DATA: data, USERPROFILE: process.env.USERPROFILE, LOCALAPPDATA: process.env.LOCALAPPDATA, APPDATA: process.env.APPDATA };
const run = (exe, args, o = {}) => { const r = spawnSync(exe, args, { env, encoding: "utf8", timeout: 90_000, ...o }); return { code: r.status, err: `${r.stderr ?? ""}` }; };
const wait = (ms) => new Promise((ok) => setTimeout(ok, ms)), until = async (f, ms = 20_000) => { for (const end = Date.now() + ms; Date.now() < end; await wait(100)) if (f()) return true; return false; };
const hash = (d) => { const h = createHash("sha256"), walk = (x) => { for (const e of fs.readdirSync(x).sort()) { const p = path.join(x, e); if (fs.statSync(p).isDirectory()) walk(p); else h.update(path.relative(d, p)).update(fs.readFileSync(p)); } }; walk(d); return h.digest("hex"); };
let bad = 0; const check = (name, ok, more = "") => { if (!ok) bad++; console.log(`${ok ? "ok  " : "FAIL"}  ${name}${!ok && more ? `: ${more}` : ""}`); };
const quiet = ["/S", "/NoShortcuts", "/NoRegister"], lock = path.join(data, "running.json"), cmd = path.join(prog, "FictionWriter.cmd");
// Runs a copy of the program as its shortcut does: its own Node.js with start.mjs.
const parts = (home) => [path.join(home, "versions", fs.readFileSync(path.join(home, "current.txt"), "utf8").trim(), "runtime", "node.exe"), path.join(home, "start.mjs")];
const fw = (home, args) => { const [n, s] = parts(home); return run(n, [s, ...args]); };
const shell = path.join(sys, "WindowsPowerShell", "v1.0", "powershell.exe"), remove = (home) => run(shell, ["-NoProfile", "-ExecutionPolicy", "RemoteSigned", "-File", path.join(home, "uninstall.ps1"), "-Silent"]);
// Asks Windows Defender about a file or folder. It only reports; nothing is deleted or changed.
const defender = () => { const d = path.join(process.env.ProgramData ?? "C:\\ProgramData", "Microsoft", "Windows Defender", "Platform"); const v = fs.existsSync(d) ? fs.readdirSync(d).sort((a, b) => a.localeCompare(b, "en", { numeric: true })).pop() : null; return [v && path.join(d, v, "MpCmdRun.exe"), path.join(process.env.ProgramFiles ?? "C:\\Program Files", "Windows Defender", "MpCmdRun.exe")].find((f) => f && fs.existsSync(f)); };
const scan = (what, file) => { const m = defender(); if (!m) { console.log(`skip  Windows Defender is not here, so ${what} was not scanned`); return; } const r = spawnSync(m, ["-Scan", "-ScanType", "3", "-File", file, "-DisableRemediation"], { encoding: "utf8", timeout: 120_000 }); check(`Windows Defender finds nothing in ${what}`, r.status === 0 && /found no threats/.test(r.stdout), `${r.status} ${r.stdout}`); };
const install = (s, d = prog) => run(s, [...quiet, `/D=${d}`]);

// The program goes on running, so nothing may wait for its output.
const start = (home) => { const [n, s] = parts(home); return spawn(n, [s, "/S", "--no-browser"], { env, stdio: "ignore" }); };
async function open(home = prog) {
  start(home);
  if (!(await until(() => fs.existsSync(lock)))) throw new Error("did not start");
  const l = JSON.parse(fs.readFileSync(lock, "utf8")), origin = `http://127.0.0.1:${l.port}`;
  const { url } = await (await fetch(`${origin}/launch`, { method: "POST", headers: { "x-fw-launch": l.secret } })).json();
  const c = (await fetch(url, { redirect: "manual" })).headers.get("set-cookie").split(";")[0], H = { origin, cookie: c, "content-type": "application/json" };
  const { data: { token } } = await (await fetch(`${origin}/api/session`, { method: "POST", headers: H, body: "{}" })).json();
  const call = async (op, input = {}) => { const j = await (await fetch(`${origin}/api/${op}`, { method: "POST", headers: { ...H, "x-fw-token": token }, body: JSON.stringify(input) })).json(); if (j.error) throw new Error(`${op}: ${j.error.message}`); return j.data; };
  return { pid: l.pid, origin, call, H, close: async () => { fw(home, ["--stop", "/S"]); return until(() => !fs.existsSync(lock)); } };
}
try {
  for (const l of fs.readFileSync(path.join(dir, "SHA256SUMS.txt"), "utf8").trim().split("\n")) { const [h, f] = l.trim().split(/\s+/); check(`checksum of ${f}`, createHash("sha256").update(fs.readFileSync(path.join(dir, f))).digest("hex") === h); }
  scan("the installer", setup); scan("the portable package", zip);
  const full = path.join(top, "has files"); fs.mkdirSync(full); fs.writeFileSync(path.join(full, "chapter.txt"), "mine");
  check("refuses a folder that holds other files", install(setup, full).code === 1 && fs.readdirSync(full).length === 1);
  let r = install(setup); check("installs into a folder with spaces and accents, without administrator rights", r.code === 0 && fs.existsSync(cmd), r.err);
  scan("the installed program", prog);
  const programs = fs.readdirSync(prog, { recursive: true }).map(String).filter((f) => /\.(exe|dll|com|scr)$/i.test(f)); check("the only program file is Node.js, with a valid signature", programs.length === 1 && path.basename(programs[0]) === "node.exe" && run(shell, ["-NoProfile", "-Command", `if ((Get-AuthenticodeSignature -LiteralPath '${path.join(prog, programs[0]).replaceAll("'", "''")}').Status -ne 'Valid') { exit 1 }`]).code === 0, programs.join());
  const version = fs.readFileSync(path.join(prog, "current.txt"), "utf8").trim();
  let w = await open(); check(`starts version ${version} without developer tools`, true);
  const first = w.pid, again = start(prog); await new Promise((ok) => again.once("exit", ok)); check("a second start uses the running program", JSON.parse(fs.readFileSync(lock, "utf8")).pid === first);
  check("the window, its guides and the notices are there", (await fetch(`${w.origin}/`, { headers: { cookie: w.H.cookie } })).status === 200 && fs.existsSync(path.join(prog, "versions", version, "app", "docs", "GETTING-STARTED.md")));
  await w.call("library.create", { path: lib, author: "Test Author", name: "Test" });
  const { book } = await w.call("book.create", { title: "The Tide Table" }), { scene } = await w.call("scene.add", { book, chapter: 1, title: "One" }), s = await w.call("scene.get", { book, scene });
  await w.call("scene.save", { book, scene, sha: s.sha, body: "She turned the page.\n\nIt was late." });
  const sockets = execFileSync(path.join(sys, "netstat.exe"), ["-ano"], { encoding: "utf8" }).split("\n").filter((l) => l.trim().endsWith(` ${w.pid}`));
  check("listens and talks only on this computer", sockets.length > 0 && sockets.every((l) => /^\s*TCP\s+127\.0\.0\.1:\d+\s+(127\.0\.0\.1|0\.0\.0\.0):\d+/.test(l)), sockets.join(" | "));
  if (next) {
    // The first part of an update is cut off while it unpacks, with the program still in use afterwards.
    const p = spawn(next, [...quiet, `/D=${prog}`], { env }), vs = path.join(prog, "versions"); await until(() => fs.readdirSync(vs).some((x) => x.endsWith(".unfinished")), 30_000); p.kill(); await wait(500);
    check("an interrupted update leaves the earlier version in use", fs.readFileSync(path.join(prog, "current.txt"), "utf8").trim() === version);
    w = await open(); check("and it still starts and opens the library", (await w.call("scene.get", { book, scene })).body.includes("She turned the page.")); await w.close();
    const vault = hash(lib);
    // A file that another program holds open cannot be replaced; nothing may be half changed.
    const held = path.join(prog, "start.mjs"), ps = spawn(shell, ["-NoProfile", "-Command", `$f=[IO.File]::Open('${held.replaceAll("'", "''")}','Open','Read','Read'); 'held'; Start-Sleep 60`], { env }); await new Promise((ok) => ps.stdout.once("data", ok));
    r = install(next); check("a locked program file stops the update with a message, and the earlier version stays", r.code === 1 && r.err.length > 5 && fs.readFileSync(path.join(prog, "current.txt"), "utf8").trim() === version, `${r.code} ${r.err}`); ps.kill(); await wait(500);
    w = await open(); r = install(next); const later = fs.readFileSync(path.join(prog, "current.txt"), "utf8").trim();
    check("the update closes the running program and switches over", r.code === 0 && later !== version && !fs.existsSync(lock), r.err);
    check("no unfinished parts stay", !fs.readdirSync(vs).some((x) => /unfinished|\.old$/.test(x)));
    w = await open(); check(`version ${later} opens the same library`, (await w.call("scene.get", { book, scene })).body.includes("It was late.")); await w.close();
    r = fw(prog, ["--previous", "/S"]); check("goes back to the version before", fs.readFileSync(path.join(prog, "current.txt"), "utf8").trim() === version, r.err);
    w = await open(); check("which opens the library too", (await w.call("scene.get", { book, scene })).body.includes("It was late.")); await w.close();
    check("updating and going back changed no file of the library", hash(lib) === vault);
  } else await w.close();
  const vault = hash(lib), extra = path.join(prog, "my own note.txt"); fs.writeFileSync(extra, "mine");
  r = remove(prog); await until(() => fs.readdirSync(prog).length === 1);
  check("removing takes away the program and only the program", fs.readdirSync(prog).join() === "my own note.txt" && fs.readFileSync(extra, "utf8") === "mine", fs.readdirSync(prog).join());
  check("the library and the settings stay", hash(lib) === vault && fs.existsSync(path.join(data, "settings.json")));
  fs.rmSync(extra); r = install(setup); w = await open(); check("installing again finds the library as before", r.code === 0 && (await w.call("scene.get", { book, scene })).body.includes("It was late.")); await w.close();
  const part = path.join(prog, "versions", version, "app", "dist", "app", "main.js"); fs.renameSync(part, `${part}.gone`);
  r = fw(prog, ["/S", "--no-browser"]); check("a missing part is explained, not ignored", r.code === 2 && /missing/.test(r.err), `${r.code} ${r.err}`);
  r = install(setup); w = await open(); check("installing over it repairs it", r.code === 0); await w.close();
  const loose = path.join(top, "Unpacked \u00f6 zip"); fs.mkdirSync(loose); execFileSync(path.join(sys, "tar.exe"), ["-xf", zip], { cwd: loose });
  r = run(path.join(sys, "cmd.exe"), ["/d", "/s", "/c", `""${path.join(loose, "FictionWriter", "FictionWriter.cmd")}" /S --no-browser"`], { windowsVerbatimArguments: true, stdio: "ignore" }); check("FictionWriter.cmd starts the portable package", r.code === 0 && await until(() => fs.existsSync(lock)), `${r.code}`);
  w = await open(path.join(loose, "FictionWriter")); check("the portable package starts and opens the library", (await w.call("scene.get", { book, scene })).title === "One"); await w.close();
  if (register) {
    const reg = (...a) => spawnSync(path.join(sys, "reg.exe"), a, { encoding: "utf8" }), key = "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\FictionWriter", link = path.join(process.env.APPDATA, "Microsoft", "Windows", "Start Menu", "Programs", "FictionWriter.lnk");
    if (reg("query", key).status === 0 || fs.existsSync(link)) console.log("skip  FictionWriter is installed here, so the Start menu and the list of programs were not touched");
    else {
      const p2 = path.join(top, "Registered", "FictionWriter"); r = run(setup, ["/S", `/D=${p2}`]);
      check("adds a Start menu entry and an entry in the list of installed programs", r.code === 0 && fs.existsSync(link) && reg("query", key, "/v", "UninstallString").stdout.includes("uninstall.ps1"), r.err);
      const l2 = fs.readFileSync(link); check("the Start menu entry leads to Node.js and start.mjs of this copy", [l2, l2.subarray(1)].some((b) => b.toString("utf16le").includes(path.join(p2, "start.mjs"))) && [l2, l2.subarray(1)].some((b) => b.toString("utf16le").includes(path.join(p2, "FictionWriter.ico"))));
      remove(p2); await until(() => !fs.existsSync(p2));
      check("and removes both, with the whole folder", !fs.existsSync(link) && reg("query", key).status !== 0 && !fs.existsSync(p2));
    }
  }
} catch (e) { check("the check ran to its end", false, e.stack); }
finally { if (fs.existsSync(lock)) try { fw(prog, ["--stop", "/S"]); } catch { /* the program is already gone */ } await wait(800); try { fs.rmSync(top, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 }); } catch { console.log(`note  the temporary folder could not be removed: ${top}`); } }
console.log(bad ? `${bad} FAILED` : "All package checks passed."); process.exit(bad ? 1 : 0);
