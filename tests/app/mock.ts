/** A mock AI service on this computer. Every answer is synthetic; no test ever contacts a real service. */
import * as http from "node:http";
import type { AddressInfo } from "node:net";

export interface Seen { method: string; url: string; headers: http.IncomingHttpHeaders; body: Record<string, unknown> | null }
export interface Mock { url: string; seen: Seen[]; close: () => Promise<void>; answer: (f: (r: Seen, res: http.ServerResponse) => void) => void }

export async function mock(): Promise<Mock> {
  const seen: Seen[] = [];
  let f: (r: Seen, res: http.ServerResponse) => void = (_r, res) => { res.statusCode = 500; res.end(); };
  const s = http.createServer((req, res) => {
    const b: Buffer[] = [];
    req.on("data", (d: Buffer) => b.push(d));
    req.on("end", () => {
      const t = Buffer.concat(b).toString("utf8");
      const r: Seen = { method: req.method!, url: req.url!, headers: req.headers, body: t ? (JSON.parse(t) as Record<string, unknown>) : null };
      seen.push(r); f(r, res);
    });
  });
  await new Promise<void>((ok) => s.listen(0, "127.0.0.1", ok));
  return { url: `http://127.0.0.1:${(s.address() as AddressInfo).port}`, seen, answer: (g) => { f = g; }, close: () => new Promise((ok) => { s.closeAllConnections(); s.close(() => ok()); }) };
}
export const json = (res: http.ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}) => { res.writeHead(status, { "content-type": "application/json", ...headers }); res.end(JSON.stringify(body)); };
export const sse = (res: http.ServerResponse, events: unknown[], o: { end?: boolean; named?: boolean } = {}) => {
  res.writeHead(200, { "content-type": "text/event-stream" });
  for (const e of events) res.write(typeof e === "string" ? `${e}\n\n` : `${o.named ? `event: ${(e as { type: string }).type}\n` : ""}data: ${JSON.stringify(e)}\n\n`);
  if (o.end !== false) res.end();
};
export const nd = (res: http.ServerResponse, lines: unknown[]) => { res.writeHead(200, { "content-type": "application/x-ndjson" }); for (const l of lines) res.write(`${JSON.stringify(l)}\n`); res.end(); };
