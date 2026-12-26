/**
 * The local web server behind the window. It listens only on this computer's own loopback address.
 *
 * A page can use it only with a session, and a session starts only from a single-use ticket that the launcher puts
 * in the address it opens. Every request must name this server as its host, come from this server's own page and
 * carry the page's token. There is no permission for other sites, no request that runs a command, and no request
 * that returns a file by its path.
 */
import * as fs from "node:fs";
import * as http from "node:http";
import * as path from "node:path";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { resourceRoot } from "../workflows/library.js";
import { plainError, type App } from "./service.js";

const MAX_BODY = 90 * 1024 * 1024;
const TICKET_LIFE_MS = 2 * 60_000;
const TYPES: Readonly<Record<string, string>> = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".svg": "image/svg+xml", ".ico": "image/x-icon" };
const CSP = "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; form-action 'none'; base-uri 'none'; frame-ancestors 'none'";
const same = (a: string, b: string): boolean => { const x = Buffer.from(a), y = Buffer.from(b); return x.length === y.length && timingSafeEqual(x, y); };

export interface Running { readonly port: number; readonly origin: string; readonly ticketUrl: () => string; readonly close: () => Promise<void>; readonly sessions: () => number }
export interface ServerOptions { readonly port?: number; readonly onQuit?: () => void; readonly launchSecret?: string; readonly idleMs?: number }

export async function serve(app: App, o: ServerOptions = {}): Promise<Running> {
  const root = path.join(resourceRoot(), "ui");
  // The files the window is made of are read once, by name. Nothing else can be asked for.
  const files = new Map(fs.readdirSync(root).filter((f) => TYPES[path.extname(f)]).map((f) => [`/${f}`, { body: fs.readFileSync(path.join(root, f)), type: TYPES[path.extname(f)]! }]));
  const tickets = new Map<string, number>(), sessions = new Map<string, { csrf: string; seen: number }>();
  let port = 0, quitting = false, working = 0;
  const hosts = () => [`127.0.0.1:${port}`, `localhost:${port}`];
  const ticketUrl = () => { const t = randomBytes(24).toString("base64url"); tickets.set(t, Date.now() + TICKET_LIFE_MS); return `http://127.0.0.1:${port}/start?ticket=${t}`; };
  const sessionOf = (req: http.IncomingMessage) => { const id = /(?:^|;\s*)fw_session=([A-Za-z0-9_-]+)/.exec(req.headers.cookie ?? "")?.[1]; return id ? sessions.get(id) ?? null : null; };
  const head = (res: http.ServerResponse, status: number, type: string, extra: http.OutgoingHttpHeaders = {}) => res.writeHead(status, { "content-type": type, "content-security-policy": CSP, "x-content-type-options": "nosniff", "referrer-policy": "no-referrer", "x-frame-options": "DENY", "cross-origin-opener-policy": "same-origin", "cross-origin-resource-policy": "same-origin", "permissions-policy": "camera=(), microphone=(), geolocation=()", "cache-control": "no-store", ...extra });
  const json = (res: http.ServerResponse, status: number, body: unknown) => { head(res, status, "application/json; charset=utf-8"); res.end(JSON.stringify(body)); };
  const page = (res: http.ServerResponse, status: number, title: string, text: string) => { head(res, status, "text/html; charset=utf-8"); res.end(`<!doctype html><html lang="en"><meta charset="utf-8"><title>${title}</title><link rel="stylesheet" href="/style.css"><main class="plain"><h1>${title}</h1><p>${text}</p></main></html>`); };
  const body = (req: http.IncomingMessage): Promise<Record<string, unknown>> => new Promise((ok, no) => {
    const chunks: Buffer[] = []; let size = 0;
    req.on("data", (c: Buffer) => { size += c.length; if (size > MAX_BODY) { no(new Error("TOO_LARGE: that is larger than this program accepts")); req.destroy(); } else chunks.push(c); });
    req.on("error", no);
    req.on("end", () => { try { const j: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}"); if (typeof j !== "object" || j === null || Array.isArray(j)) throw new Error(); ok(j as Record<string, unknown>); } catch { no(new Error("REQUEST_UNREADABLE: the request could not be read")); } });
  });

  const server = http.createServer((req, res) => { void handle(req, res).catch((e: unknown) => { if (!res.headersSent) json(res, 400, { error: plainError(e) }); else res.end(); }); });
  async function handle(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    // A page on another site can be made to point its own name at this computer. The host name gives that away.
    if (!hosts().includes(req.headers.host ?? "")) { head(res, 421, "text/plain"); res.end("Not this program"); return; }
    const url = new URL(req.url ?? "/", `http://${req.headers.host}`);
    if (req.method === "GET") {
      if (url.pathname === "/start") {
        const t = url.searchParams.get("ticket") ?? "", until = tickets.get(t);
        tickets.delete(t);
        if (!until || until < Date.now()) { if (sessionOf(req)) { head(res, 303, "text/plain", { location: "/" }); res.end(); return; } page(res, 403, "Open FictionWriter from its shortcut", "This link has already been used or has expired. Close this tab and open FictionWriter from its shortcut."); return; }
        const id = randomBytes(32).toString("base64url");
        sessions.set(id, { csrf: randomBytes(24).toString("base64url"), seen: Date.now() });
        head(res, 303, "text/plain", { location: "/", "set-cookie": `fw_session=${id}; HttpOnly; SameSite=Strict; Path=/` });
        res.end();
        return;
      }
      if (url.pathname === "/") { if (!sessionOf(req)) { page(res, 403, "Open FictionWriter from its shortcut", "For your protection, this page works only when FictionWriter opens it."); return; } const f = files.get("/index.html")!; head(res, 200, f.type); res.end(f.body); return; }
      const f = files.get(url.pathname);
      if (f) { head(res, 200, f.type); res.end(f.body); return; }
      head(res, 404, "text/plain"); res.end("Not found"); return;
    }
    if (req.method !== "POST") { head(res, 405, "text/plain", { allow: "GET, POST" }); res.end("Not allowed"); return; }
    // A second start of the program asks the first one for a fresh ticket. It proves itself with the secret in the app-data folder.
    if (url.pathname === "/launch") { const g = String(req.headers["x-fw-launch"] ?? ""); if (!o.launchSecret || !same(g, o.launchSecret) || req.headers.origin) { json(res, 403, { error: { code: "REFUSED", message: "Not allowed." } }); return; } json(res, 200, { url: ticketUrl() }); return; }
    // The installer closes a running copy before an update, in the same way.
    if (url.pathname === "/stop") { const g = String(req.headers["x-fw-launch"] ?? ""); if (!o.launchSecret || !same(g, o.launchSecret) || req.headers.origin) { json(res, 403, { error: { code: "REFUSED", message: "Not allowed." } }); return; } json(res, 200, { ok: true }); quitting = true; setTimeout(() => o.onQuit?.(), 150); return; }
    const from = req.headers.origin, ses = sessionOf(req);
    if (!from || !hosts().some((h) => from === `http://${h}`) || (req.headers["sec-fetch-site"] !== undefined && req.headers["sec-fetch-site"] !== "same-origin")) { json(res, 403, { error: { code: "REFUSED", message: "That request did not come from the FictionWriter window." } }); return; }
    if (!ses) { json(res, 401, { error: { code: "SESSION_ENDED", message: "FictionWriter was restarted. Open it again from its shortcut." } }); return; }
    if (!/^application\/json\b/.test(req.headers["content-type"] ?? "")) { json(res, 415, { error: { code: "REFUSED", message: "Not allowed." } }); return; }
    ses.seen = Date.now();
    if (url.pathname === "/api/session") { json(res, 200, { data: { token: ses.csrf } }); return; }
    if (!same(String(req.headers["x-fw-token"] ?? ""), ses.csrf)) { json(res, 403, { error: { code: "REFUSED", message: "That request did not come from the FictionWriter window. Reload the page." } }); return; }
    const input = await body(req);
    if (url.pathname === "/api/alive") { json(res, 200, { data: {} }); return; }
    if (url.pathname === "/api/quit") { json(res, 200, { data: {} }); quitting = true; setTimeout(() => o.onQuit?.(), 150); return; }
    working++;
    try {
      if (url.pathname === "/api/send") {
        head(res, 200, "application/x-ndjson; charset=utf-8");
        const emit = (e: Record<string, unknown>) => { if (!res.destroyed) res.write(`${JSON.stringify(e)}\n`); };
        try { await app.send(input, emit); } catch (e) { emit({ type: "error", ...plainError(e) }); }
        res.end();
        return;
      }
      const name = url.pathname.startsWith("/api/") ? url.pathname.slice(5) : "";
      const op = Object.hasOwn(app.ops, name) ? app.ops[name] : undefined;
      if (!op) { json(res, 404, { error: { code: "UNKNOWN", message: "This window asked for something this version does not have. Reload the page." } }); return; }
      let out: unknown;
      try { out = await op(input); } catch (e) { json(res, 400, { error: plainError(e) }); return; }
      json(res, 200, { data: out ?? {} });
    } finally { working--; ses.seen = Date.now(); }
  }
  server.headersTimeout = 20_000;
  const listen = (p: number) => new Promise<void>((ok, no) => { const bad = (e: Error) => no(e); server.once("error", bad); server.listen(p, "127.0.0.1", () => { server.off("error", bad); ok(); }); });
  try { await listen(o.port ?? 0); } catch (e) { if (o.port && (e as NodeJS.ErrnoException).code === "EADDRINUSE") await listen(0); else throw e; }
  port = (server.address() as { port: number }).port;
  // With no window open for a long time the program closes by itself. A sleeping computer does not count: the
  // clock is compared between ticks, and a long gap starts the wait again.
  let last = Date.now(), quiet = 0;
  const idle = o.idleMs ? setInterval(() => {
    const now = Date.now(), gap = now - last; last = now;
    if (gap > 60_000) { quiet = 0; for (const x of sessions.values()) x.seen = now; return; }
    const alive = working > 0 || [...sessions.values()].some((x) => now - x.seen < 45_000);
    quiet = alive ? 0 : quiet + gap;
    if (quiet >= o.idleMs! && !quitting) { quitting = true; o.onQuit?.(); }
  }, 5_000) : null;
  idle?.unref();
  return { port, origin: `http://127.0.0.1:${port}`, ticketUrl, sessions: () => sessions.size, close: () => new Promise((ok) => { if (idle) clearInterval(idle); server.close(() => ok()); server.closeAllConnections(); }) };
}
