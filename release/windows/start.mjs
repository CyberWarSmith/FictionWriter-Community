// Starts the current version of FictionWriter, or goes back to the one before. The shortcut runs this file with the
// Node.js program that belongs to FictionWriter. Options: --previous, --stop, --no-browser, /S (no message window).
import { spawn, spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

const home = import.meta.dirname, args = process.argv.slice(2), silent = args.includes("/S");
const line = (file) => { try { return fs.readFileSync(path.join(home, file), "utf8").trim(); } catch { return ""; } };
const node = (v) => path.join(home, "versions", v, "runtime", "node.exe"), program = (v) => path.join(home, "versions", v, "app", "dist", "app", "main.js");
const version = (file) => { const v = line(file); return /^[0-9A-Za-z][0-9A-Za-z.-]*$/.test(v) && !v.includes("..") && fs.existsSync(node(v)) && fs.existsSync(program(v)) ? v : ""; };
const put = (file, text) => { const p = path.join(home, file); fs.writeFileSync(`${p}.new`, text); fs.renameSync(`${p}.new`, p); };

/** Tells the author something. The shortcut has no visible window, so a problem is shown as a small text file. */
function say(text, code) {
  (code ? process.stderr : process.stdout).write(`${text}\n`);
  if (code && !silent && process.platform === "win32") {
    const file = path.join(os.tmpdir(), "FictionWriter message.txt"); fs.writeFileSync(file, `${text.replaceAll(". ", ".\r\n")}\r\n`);
    spawn(path.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "notepad.exe"), [file], { detached: true, stdio: "ignore" }).on("error", () => undefined).unref();
  }
  process.exitCode = code;
}
function stop(v) { return v ? spawnSync(node(v), [program(v), "--stop"], { windowsHide: true, timeout: 20_000, stdio: "ignore" }).status ?? 1 : 0; }

function start() {
  const v = version("current.txt") || version("previous.txt");
  if (!v) return say("A part of FictionWriter is missing. Install it again. Your library is a separate folder and is not affected.", 2);
  if (args.includes("--stop")) { process.exitCode = stop(v); return; }
  const failed = () => say("FictionWriter could not start. Restart the computer and try again. If it still fails, install FictionWriter again. Your library is a separate folder and is not affected.", 3);
  const p = spawn(node(v), [program(v), ...(args.includes("--no-browser") ? ["--no-browser"] : [])], { cwd: path.join(home, "versions", v), detached: true, windowsHide: true, stdio: "ignore" });
  // A second start ends at once with 0. An early end with another code is a failed start.
  const enough = setTimeout(() => { p.removeAllListeners(); p.unref(); }, 4000);
  p.on("error", () => { clearTimeout(enough); failed(); });
  p.on("exit", (code) => { clearTimeout(enough); if (code !== 0) failed(); });
}
function previous() {
  const now = line("current.txt"), before = version("previous.txt");
  if (!before || before === now) return say("There is no earlier version to go back to.", 4);
  stop(version("current.txt")); put("current.txt", before); put("previous.txt", now);
  say(`FictionWriter ${before} will be used from now on. Your library was not changed.`, 0);
}
if (args.includes("--previous")) previous(); else start();
