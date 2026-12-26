/**
 * Starts FictionWriter: the local server, then the browser. If it is already running, only a new window is
 * opened. Options: --no-browser (prints the address instead), --port N, --stop, --version.
 */
import { spawn } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { randomBytes } from "node:crypto";
import { Secrets } from "./secrets.js";
import { serve } from "./server.js";
import { App, VERSION } from "./service.js";
import { appDataDir } from "./settings.js";

interface Lock { pid: number; port: number; secret: string }
const args = process.argv.slice(2);
const quiet = args.includes("--no-browser");
const say = (t: string) => { try { process.stdout.write(`${t}\n`); } catch { /* started without a console */ } };

function openBrowser(url: string): void {
  if (quiet) { say(`Open this address in your browser: ${url}`); return; }
  // The address is handed to Windows as one argument. No command interpreter is involved.
  const [exe, a] = process.platform === "win32" ? [path.join(process.env["SystemRoot"] ?? "C:\\Windows", "System32", "rundll32.exe"), ["url.dll,FileProtocolHandler", url]] : process.platform === "darwin" ? ["open", [url]] : ["xdg-open", [url]];
  const c = spawn(exe as string, a as string[], { detached: true, stdio: "ignore", windowsHide: true });
  c.on("error", () => say(`No browser could be opened. Open this address yourself: ${url}`));
  c.unref();
}
async function alreadyRunning(file: string): Promise<string | null> {
  let l: Lock;
  try { l = JSON.parse(fs.readFileSync(file, "utf8")) as Lock; } catch { return null; }
  if (!Number.isInteger(l.port) || typeof l.secret !== "string") return null;
  try {
    const r = await fetch(`http://127.0.0.1:${l.port}/launch`, { method: "POST", headers: { "x-fw-launch": l.secret }, signal: AbortSignal.timeout(4000), redirect: "error" });
    const j = (await r.json()) as { url?: unknown };
    return r.ok && typeof j.url === "string" && j.url.startsWith(`http://127.0.0.1:${l.port}/start?ticket=`) ? j.url : null;
  } catch { return null; }
}

/** Asks a running copy to close, and waits until it has. */
async function stopOther(file: string): Promise<void> {
  let l: Lock;
  try { l = JSON.parse(fs.readFileSync(file, "utf8")) as Lock; } catch { return; }
  try { await fetch(`http://127.0.0.1:${l.port}/stop`, { method: "POST", headers: { "x-fw-launch": l.secret }, signal: AbortSignal.timeout(4000), redirect: "error" }); } catch { return; }
  for (let i = 0; i < 100 && fs.existsSync(file); i++) await new Promise((ok) => setTimeout(ok, 100));
}

export async function main(): Promise<void> {
  if (args.includes("--version")) { say(VERSION); return; }
  const dir = appDataDir(), lock = path.join(dir, "running.json");
  fs.mkdirSync(dir, { recursive: true });
  if (args.includes("--stop")) { await stopOther(lock); return; }
  const other = await alreadyRunning(lock);
  if (other) { openBrowser(other); return; }
  const wanted = args.includes("--port") ? Number(args[args.indexOf("--port") + 1]) : 0;
  const secret = randomBytes(32).toString("base64url");
  let stop: () => void = () => undefined;
  const run = await serve(new App(dir, new Secrets(dir)), { ...(Number.isInteger(wanted) && wanted > 1023 && wanted < 65536 ? { port: wanted } : {}), launchSecret: secret, idleMs: 30 * 60_000, onQuit: () => stop() });
  const mine = JSON.stringify({ pid: process.pid, port: run.port, secret } satisfies Lock);
  fs.writeFileSync(lock, mine);
  stop = () => { void run.close().then(() => { try { if (fs.readFileSync(lock, "utf8") === mine) fs.rmSync(lock, { force: true }); } catch { /* already gone */ } process.exit(0); }); };
  process.on("SIGINT", stop); process.on("SIGTERM", stop);
  openBrowser(run.ticketUrl());
}
main().catch((e: unknown) => { say(`FictionWriter could not start: ${e instanceof Error ? e.message : "unknown reason"}`); try { fs.writeFileSync(path.join(appDataDir(), "last-problem.txt"), `FictionWriter ${VERSION} could not start.\n${e instanceof Error ? (e as NodeJS.ErrnoException).code ?? e.name : "unknown"}\n`); } catch { /* nothing more can be done */ } process.exit(1); });
