/**
 * The only place in FictionWriter that contacts an AI service. One request, no automatic retry, no
 * redirect followed, no other address tried. Keys are taken out of every message before it can be shown or logged.
 */
import { AiError, type AiErrorKind, type GenerateResult, type Privacy, type Secret } from "./types.js";

export const CONNECT_TIMEOUT_MS = 30_000;
/** The longest silence allowed while an answer is arriving. Local models can be slow to start. */
export const IDLE_TIMEOUT_MS = 300_000;
const MAX_ANSWER_BYTES = 16 * 1024 * 1024;

/** Checks an address the author typed. Only http and https; plain http only to this computer or a private network. */
export function checkBaseUrl(raw: string): { url: string; privacy: Privacy } {
  let u: URL;
  try { u = new URL(raw.trim()); } catch { throw new AiError("not-configured", "That address is not complete. It should start with https:// or, for a program on this computer, http://"); }
  if (u.protocol !== "https:" && u.protocol !== "http:") throw new AiError("not-configured", "The address must start with http:// or https://");
  if (u.username || u.password) throw new AiError("not-configured", "Do not put a name, password or key in the address. There is a separate place for the key.");
  if (u.search || u.hash) throw new AiError("not-configured", "The address must not contain ? or #");
  const privacy = privacyOf(u.hostname);
  if (u.protocol === "http:" && privacy === "remote") throw new AiError("not-configured", "An address on the internet must start with https://, so that your writing and key are encrypted on the way");
  return { url: `${u.origin}${u.pathname.replace(/\/+$/, "")}`, privacy };
}

export function privacyOf(hostname: string): Privacy {
  const h = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (h === "localhost" || h === "::1" || /^127\.\d+\.\d+\.\d+$/.test(h)) return "this-computer";
  if (/^10\.\d+\.\d+\.\d+$/.test(h) || /^192\.168\.\d+\.\d+$/.test(h) || /^172\.(1[6-9]|2\d|3[01])\.\d+\.\d+$/.test(h) || /^f[cd][0-9a-f]{2}:/.test(h)) return "local-network";
  return "remote";
}

/** Removes the key, and anything that looks like a bearer token, from text that may be shown. */
export function redact(text: string, secret: Secret): string {
  let t = secret && secret.length >= 4 ? text.split(secret).join("[key removed]") : text;
  t = t.replace(/\b(sk|pk|rk|AIza|gsk|xai|or)[-_][A-Za-z0-9_-]{8,}/g, "[key removed]").replace(/\bAIza[A-Za-z0-9_-]{10,}/g, "[key removed]");
  return t.replace(/(bearer\s+)\S+/gi, "$1[key removed]").slice(0, 600);
}

export interface Call { readonly url: string; readonly method: "GET" | "POST"; readonly headers: Readonly<Record<string, string>>; readonly body?: unknown; readonly secret: Secret; readonly signal?: AbortSignal | undefined; readonly who: string; readonly generating: boolean }

export type Classify = (status: number, body: string) => { kind: AiErrorKind; code?: string } | null;

const PLAIN: Record<AiErrorKind, string> = {
  "missing-credentials": "needs an API key, and none is available. Add one in Settings.",
  "invalid-credentials": "did not accept the API key. Check that it was copied completely and is still active.",
  "expired-credentials": "says the API key has expired. Create a new one with the provider and enter it in Settings.",
  unavailable: "is not available at the moment. Nothing was changed. You can try again later.",
  "unsupported-model": "does not offer that model to you. Choose another in Settings.",
  connection: "could not be reached. Check the address and your connection. If it is a program on this computer, check that it is running.",
  timeout: "took too long to answer, so the request was stopped.",
  cancelled: "was stopped because you cancelled.",
  "context-overflow": "says there is too much text for this model. Leave out some optional background, choose a smaller part, or use a model with more room.",
  malformed: "answered in a form this program does not understand.",
  truncated: "stopped before it finished.",
  refused: "declined to write this. You can write it yourself, change what you ask for, or mark the scene as yours to write.",
  "rate-limited": "is asking you to slow down. Wait a little and try again yourself; nothing is repeated automatically.",
  "exhausted-balance": "says there is no credit left, or a spending limit was reached. That is settled in your account with the provider.",
  "account-restricted": "does not allow this for your account or region.",
  "bad-request": "did not accept the request.",
  "not-configured": "is not set up yet.",
};
export const plainError = (who: string, kind: AiErrorKind): string => `${who} ${PLAIN[kind]}`;

/** What a status usually means, for services that do not say more. */
export function byStatus(status: number, body: string): { kind: AiErrorKind; code?: string } {
  const b = body.toLowerCase();
  if (/context[_ ]length|context window|too many tokens|prompt is too long|maximum context|exceeds the (?:available )?context|input token count.*exceeds/.test(b)) return { kind: "context-overflow" };
  if (/insufficient_quota|credit_balance|spend_limit|billing|insufficient credits|payment/.test(b) && (status === 402 || status === 429 || status === 400 || status === 403)) return { kind: "exhausted-balance" };
  if (/expired/.test(b) && (status === 401 || status === 400 || status === 403) && /key|token|credential/.test(b)) return { kind: "expired-credentials" };
  if (/api key not valid|invalid api key|invalid_api_key|api_key_invalid|incorrect api key/.test(b)) return { kind: "invalid-credentials" };
  if (status === 401) return { kind: "invalid-credentials" };
  if (status === 402) return { kind: "exhausted-balance" };
  if (status === 403) return { kind: "account-restricted" };
  if (status === 404) return { kind: "unsupported-model" };
  if (status === 408 || status === 504 || status === 524) return { kind: "timeout" };
  if (status === 413) return { kind: "context-overflow" };
  if (status === 429) return { kind: "rate-limited" };
  if (status >= 500) return { kind: "unavailable" };
  return { kind: "bad-request" };
}

const messageIn = (body: string): string => {
  try {
    const j = JSON.parse(body) as { error?: unknown; message?: unknown };
    const e = Array.isArray(j) ? (j[0] as { error?: unknown })?.error : j.error;
    if (typeof e === "string") return e;
    if (e && typeof e === "object" && typeof (e as { message?: unknown }).message === "string") return (e as { message: string }).message;
    if (typeof j.message === "string") return j.message;
  } catch { /* not JSON */ }
  return "";
};

function guard(call: Call): { signal: AbortSignal; why: () => AiErrorKind | null; touch: () => void; done: () => void } {
  const ctl = new AbortController();
  let reason: AiErrorKind | null = null;
  const stop = (k: AiErrorKind) => { if (!reason) { reason = k; ctl.abort(); } };
  const onAbort = () => stop("cancelled");
  if (call.signal?.aborted) onAbort(); else call.signal?.addEventListener("abort", onAbort, { once: true });
  let timer = setTimeout(() => stop("timeout"), call.generating ? IDLE_TIMEOUT_MS : CONNECT_TIMEOUT_MS);
  return { signal: ctl.signal, why: () => reason, touch: () => { clearTimeout(timer); timer = setTimeout(() => stop("timeout"), IDLE_TIMEOUT_MS); }, done: () => { clearTimeout(timer); call.signal?.removeEventListener("abort", onAbort); } };
}

async function send(call: Call, classify: Classify | undefined, g: ReturnType<typeof guard>): Promise<Response> {
  let r: Response;
  try {
    r = await fetch(call.url, { method: call.method, headers: { accept: "application/json", ...call.headers, ...(call.body === undefined ? {} : { "content-type": "application/json" }) }, ...(call.body === undefined ? {} : { body: JSON.stringify(call.body) }), signal: g.signal, redirect: "manual" });
  } catch {
    const k = g.why() ?? "connection";
    throw new AiError(k, plainError(call.who, k), { mayHaveCost: call.generating && k !== "connection" });
  }
  if (r.status >= 300 && r.status < 400) { await r.body?.cancel().catch(() => undefined); throw new AiError("connection", `${call.who} tried to send the request on to a different address. That is not followed, so that your writing goes only where you chose.`, { status: r.status }); }
  if (!r.ok) {
    const body = (await r.text().catch(() => "")).slice(0, 20_000);
    const c = classify?.(r.status, body) ?? byStatus(r.status, body);
    const said = redact(messageIn(body), call.secret);
    const wait = Number(r.headers.get("retry-after"));
    throw new AiError(c.kind, `${plainError(call.who, c.kind)}${said ? ` It said: "${said}"` : ""}`, { status: r.status, ...(c.code ? { providerCode: c.code } : {}), ...(Number.isFinite(wait) && wait > 0 ? { retryAfterSeconds: wait } : {}) });
  }
  return r;
}

export async function getJson(call: Call, classify?: Classify): Promise<unknown> {
  const g = guard(call);
  try {
    const r = await send(call, classify, g);
    const t = await r.text();
    if (t.length > MAX_ANSWER_BYTES) throw new AiError("malformed", plainError(call.who, "malformed"));
    try { return JSON.parse(t); } catch { throw new AiError("malformed", plainError(call.who, "malformed")); }
  } catch (e) {
    if (e instanceof AiError) throw e;
    const k = g.why() ?? "connection";
    throw new AiError(k, plainError(call.who, k), { mayHaveCost: call.generating });
  } finally { g.done(); }
}

export interface StreamState { text: string; finish: GenerateResult["finish"] | null; providerReason: string | null; model: string | null; input: number | null; output: number | null; cost: number | null; id: string | null; ended: boolean }
export const newState = (): StreamState => ({ text: "", finish: null, providerReason: null, model: null, input: null, output: null, cost: null, id: null, ended: false });

/** Reads an answer as it arrives. `lines` is "sse" for `data:` events or "ndjson" for one JSON object per line. */
export async function stream(call: Call, lines: "sse" | "ndjson", take: (event: Record<string, unknown>, s: StreamState) => void, onText?: (piece: string) => void, classify?: Classify): Promise<GenerateResult> {
  const g = guard(call);
  const s = newState();
  try {
    const r = await send(call, classify, g);
    s.id = r.headers.get("request-id") ?? r.headers.get("x-request-id") ?? r.headers.get("x-generation-id");
    if (!r.body) throw new AiError("malformed", plainError(call.who, "malformed"), { mayHaveCost: true });
    const dec = new TextDecoder("utf-8");
    let buf = "", bytes = 0, data: string[] = [], events = 0;
    const event = (raw: string) => {
      if (raw === "[DONE]") { s.ended = true; return; }
      let j: unknown;
      try { j = JSON.parse(raw); } catch { throw new AiError("malformed", `${plainError(call.who, "malformed")}`, { mayHaveCost: true, partial: s.text }); }
      if (typeof j !== "object" || j === null) return;
      events++;
      const before = s.text.length;
      take(j as Record<string, unknown>, s);
      if (s.text.length > before) onText?.(s.text.slice(before));
    };
    const line = (l: string) => {
      if (lines === "ndjson") { if (l.trim()) event(l); return; }
      if (l === "") { if (data.length) { const d = data.join("\n"); data = []; event(d); } return; }
      if (l.startsWith("data:")) data.push(l.slice(5).replace(/^ /, ""));
    };
    for await (const chunk of r.body as unknown as AsyncIterable<Uint8Array>) {
      g.touch();
      bytes += chunk.length;
      if (bytes > MAX_ANSWER_BYTES) throw new AiError("malformed", `${call.who} sent far more than expected, so the request was stopped.`, { mayHaveCost: true, partial: s.text });
      buf += dec.decode(chunk, { stream: true });
      let i: number;
      while ((i = buf.search(/\r\n|\n|\r(?!$)/)) >= 0) { const l = buf.slice(0, i); buf = buf.slice(i + (buf.startsWith("\r\n", i) ? 2 : 1)); line(l); }
    }
    buf += dec.decode();
    if (buf.trim()) line(buf.replace(/\r$/, ""));
    if (lines === "sse") line("");
    if (!events) throw new AiError("malformed", plainError(call.who, "malformed"), { mayHaveCost: true });
    // An answer that stops without saying why was cut off, however complete it looks.
    return { text: s.text, finish: s.finish ?? "interrupted", providerReason: s.providerReason, model: s.model, usage: { inputTokens: s.input, outputTokens: s.output, cost: s.cost }, requestId: s.id };
  } catch (e) {
    if (e instanceof AiError) throw e.detail.partial === undefined && s.text ? new AiError(e.kind, e.message, { ...e.detail, partial: s.text }) : e;
    const k = g.why() ?? "connection";
    throw new AiError(k, k === "connection" ? `The connection to ${call.who} broke while the answer was arriving.` : plainError(call.who, k), { mayHaveCost: true, partial: s.text });
  } finally { g.done(); }
}

export const obj = (x: unknown): Record<string, unknown> => (typeof x === "object" && x !== null && !Array.isArray(x) ? (x as Record<string, unknown>) : {});
export const arr = (x: unknown): unknown[] => (Array.isArray(x) ? x : []);
export const num = (x: unknown): number | null => (typeof x === "number" && Number.isFinite(x) ? x : null);
export const text = (x: unknown): string | null => (typeof x === "string" ? x : null);
