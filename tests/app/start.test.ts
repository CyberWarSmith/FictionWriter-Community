/** The program as the shortcut starts it, with its own temporary app-data folder; and key storage with the real Windows protection. */
import { spawn, type ChildProcess } from "node:child_process";
import * as fs from "node:fs";
import * as net from "node:net";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, expect, it } from "vitest";
import { Secrets, windowsProtector } from "../../src/app/secrets.js";

const entry = path.resolve(import.meta.dirname, "..", "..", "dist", "app", "main.js");
const clean: (() => void | Promise<void>)[] = [];
afterEach(async () => { for (const f of clean.splice(0).reverse()) await f(); });
const temp = () => { const d = fs.mkdtempSync(path.join(os.tmpdir(), "fw start \u00e9 ")); clean.push(() => fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })); return d; };
// Almost nothing of the environment is passed on, as on a computer without developer tools.
const start = (data: string, ...args: string[]): { child: ChildProcess; line: Promise<string>; exit: Promise<number | null> } => { const child = spawn(process.execPath, [entry, "--no-browser", ...args], { env: { SystemRoot: process.env["SystemRoot"] ?? "", FICTIONWRITER_DATA: data }, stdio: ["ignore", "pipe", "pipe"] }); clean.push(() => { child.kill(); }); let t = ""; const line = new Promise<string>((ok) => { child.stdout!.on("data", (d) => { t += d; if (t.includes("\n")) ok(t.trim()); }); }); return { child, line, exit: new Promise((ok) => child.on("exit", ok)) }; };
const url = (l: string) => /http:\S+/.exec(l)![0];

it("starts, lets a second start open the same session, and closes cleanly from the window", async () => {
  const data = temp(), a = start(data), first = url(await a.line), b = start(data), second = url(await b.line);
  expect(new URL(second).origin).toBe(new URL(first).origin);
  expect(second).not.toBe(first);
  expect(await b.exit).toBe(0);
  const r = await fetch(second, { redirect: "manual" }), cookie = r.headers.get("set-cookie")!.split(";")[0]!, origin = new URL(first).origin, H = { cookie, origin, "content-type": "application/json" };
  const { data: { token } } = (await (await fetch(`${origin}/api/session`, { method: "POST", headers: H, body: "{}" })).json()) as { data: { token: string } };
  await fetch(`${origin}/api/quit`, { method: "POST", headers: { ...H, "x-fw-token": token }, body: "{}" });
  expect(await a.exit).toBe(0);
  expect(fs.existsSync(path.join(data, "running.json"))).toBe(false);
}, 30_000);
it("the installer can ask it to close, and nobody without the secret can", async () => {
  const data = temp(), a = start(data), origin = new URL(url(await a.line)).origin, secret = (JSON.parse(fs.readFileSync(path.join(data, "running.json"), "utf8")) as { secret: string }).secret;
  expect((await fetch(`${origin}/stop`, { method: "POST" })).status).toBe(403);
  expect((await fetch(`${origin}/stop`, { method: "POST", headers: { "x-fw-launch": secret, origin: "https://example.com" } })).status).toBe(403);
  expect((await fetch(`${origin}/stop`, { method: "GET", headers: { "x-fw-launch": secret } })).status).toBe(404);
  const b = start(data, "--stop"); expect(await b.exit).toBe(0);
  expect(await a.exit).toBe(0); expect(fs.existsSync(path.join(data, "running.json"))).toBe(false);
  expect(await start(data, "--stop").exit).toBe(0);
}, 30_000);
it("a leftover note of a crashed start, and a busy port, do not stop it", async () => {
  const data = temp(), busy = net.createServer().listen(0, "127.0.0.1"); await new Promise((ok) => busy.once("listening", ok)); clean.push(() => { busy.close(); });
  const port = (busy.address() as net.AddressInfo).port;
  fs.writeFileSync(path.join(data, "running.json"), JSON.stringify({ pid: 1, port: 9, secret: "old" }));
  const a = start(data, "--port", String(port)), u = new URL(url(await a.line));
  expect(Number(u.port)).not.toBe(port);
  expect((await fetch(u, { redirect: "manual" })).status).toBe(303);
}, 30_000);
it("settings that cannot be read are set aside, not lost, and the program still starts", async () => {
  const data = temp(); fs.writeFileSync(path.join(data, "settings.json"), "{ broken");
  const a = start(data); expect(await a.line).toContain("http://127.0.0.1:");
  expect(fs.readdirSync(data).some((f) => f !== "settings.json" && f.startsWith("settings") && fs.readFileSync(path.join(data, f), "utf8") === "{ broken") || fs.readFileSync(path.join(data, "settings.json"), "utf8") === "{ broken").toBe(true);
}, 30_000);
it.skipIf(process.platform !== "win32")("a kept key is locked with the real Windows protection and comes back whole", () => {
  const dir = temp(), key = ["made", "up", "\u00fc", "1234567890"].join("-"), s = new Secrets(dir, windowsProtector);
  s.set("con-a", key, true);
  const f = fs.readdirSync(path.join(dir, "keys")).map((x) => fs.readFileSync(path.join(dir, "keys", x)));
  expect(f).toHaveLength(1);
  for (const enc of ["utf8", "utf16le"] as const) expect(f[0]!.toString("latin1")).not.toContain(Buffer.from(key, enc).toString("latin1"));
  expect(new Secrets(dir, windowsProtector).get("con-a")).toBe(key);
  s.forget("con-a"); expect(new Secrets(dir, windowsProtector).get("con-a")).toBeNull();
}, 30_000);
