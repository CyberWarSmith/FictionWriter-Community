/** Starts the real local server on a temporary library and talks to it as the window does. Synthetic only. */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { Secrets, type Protector } from "../../src/app/secrets.js";
import { serve, type Running, type ServerOptions } from "../../src/app/server.js";
import { App } from "../../src/app/service.js";

export const fakeProtector: Protector = { name: "test", available: true, protect: (p) => Buffer.from(p).toString("hex"), unprotect: (b) => Buffer.from(b, "hex").toString("utf8") };
export interface Win { app: App; run: Running; dir: string; lib: string; cookie: string; token: string; call: (op: string, input?: Record<string, unknown>) => Promise<any>; bad: (op: string, input?: Record<string, unknown>) => Promise<{ code: string; message: string }>; raw: (p: string, init?: RequestInit) => Promise<Response>; send: (input: Record<string, unknown>) => Promise<Record<string, any>[]>; close: () => Promise<void> }
export async function win(o: ServerOptions = {}, name = "My Library \u00fc"): Promise<Win> {
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "fw-app-"))), lib = path.join(dir, name);
  const app = new App(path.join(dir, "data"), new Secrets(path.join(dir, "data"), fakeProtector));
  const run = await serve(app, o);
  const r = await fetch(run.ticketUrl(), { redirect: "manual" });
  const cookie = r.headers.get("set-cookie")!.split(";")[0]!;
  const raw = (p: string, init: RequestInit = {}) => fetch(`${run.origin}${p}`, { method: "POST", redirect: "manual", ...init, headers: { origin: run.origin, cookie, "content-type": "application/json", ...(init.headers as Record<string, string>) } });
  const token = ((await (await raw("/api/session", { body: "{}" })).json()) as { data: { token: string } }).data.token;
  const post = (op: string, input: unknown) => raw(`/api/${op}`, { body: JSON.stringify(input), headers: { "x-fw-token": token } });
  return {
    app, run, dir, lib, cookie, token, raw,
    call: async (op, input = {}) => { const j = (await (await post(op, input)).json()) as any; if (j.error) throw new Error(`${op}: ${j.error.code}: ${j.error.message}`); return j.data; },
    bad: async (op, input = {}) => { const j = (await (await post(op, input)).json()) as any; if (!j.error) throw new Error(`${op} was expected to fail`); return j.error; },
    send: async (input) => (await (await post("send", input)).text()).trim().split("\n").map((l) => JSON.parse(l)),
    close: async () => { await run.close(); fs.rmSync(dir, { recursive: true, force: true }); },
  };
}
/** A library with one short book: two people, two scenes, one written. */
export async function withBook(): Promise<Win & { book: string; first: string; second: string; ines: string; tom: string }> {
  const w = await win();
  await w.call("library.create", { path: w.lib, author: "Test Author", name: "Test" });
  const { book } = await w.call("book.create", { title: "The Tide Table" });
  const ines = (await w.call("character.add", { book, name: "Ines Vale", about: "Keeps the harbour's tide book." })).id;
  const tom = (await w.call("character.add", { book, name: "Tom Rudd", about: "Runs the ferry." })).id;
  const first = (await w.call("scene.add", { book, chapter: 1, title: "The ledger", pov: ines })).scene;
  const second = (await w.call("scene.add", { book, chapter: 1, title: "The crossing", pov: ines })).scene;
  const s = await w.call("scene.get", { book, scene: first });
  await w.call("scene.save", { book, scene: first, sha: s.sha, body: "Ines Vale turned the page.\n\n\u201cYou are early,\u201d said Tom Rudd.\n\nShe did not look up." });
  return { ...w, book, first, second, ines, tom };
}
