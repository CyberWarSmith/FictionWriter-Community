/**
 * The provider adapters. Each turns the common request into one provider's documented request, and the
 * provider's answer back into the common form. None of them is needed by the engine, and any of them can be
 * removed without touching the others. No provider library is used: only the platform's own `fetch`.
 *
 * No model name is built in. The author chooses one from the provider's own list, or types it.
 */
import { arr, byStatus, checkBaseUrl, getJson, num, obj, plainError, redact, stream, text, type Call, type Classify, type StreamState } from "./http.js";
import { estimateTokens } from "./budget.js";
import { AiError, type Adapter, type Capabilities, type Connection, type FinishReason, type GenerateRequest, type ModelInfo, type ProviderId, type Secret } from "./types.js";

const BASE: Capabilities = { textGeneration: "yes", streaming: "yes", structuredOutput: "unknown", toolCalling: "unknown", modelDiscovery: "yes", cancellation: "yes", usageReporting: "yes", costReporting: "no", tokenCounting: "no", independentRequests: "yes" };

const modelOf = (c: Connection): string => { if (!c.model) throw new AiError("not-configured", "Choose a model for this connection in Settings first."); return c.model; };
const needKey = (who: string, secret: Secret): string => { if (!secret) throw new AiError("missing-credentials", plainError(who, "missing-credentials")); return secret; };
const base = (c: Connection): string => checkBaseUrl(c.baseUrl).url;
const model = (id: string, o: Partial<ModelInfo> = {}): ModelInfo => ({ id, name: id, contextTokens: null, maxOutputTokens: null, runsRemotely: false, note: null, ...o });
const byName = (a: ModelInfo, b: ModelInfo) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

/** An error that arrives inside an answer that had already begun. */
function midStream(who: string, secret: Secret, e: unknown, s: StreamState): never {
  const o = obj(e), code = String(o["type"] ?? o["code"] ?? o["status"] ?? "");
  const said = text(e) ?? text(o["message"]) ?? "";
  const status = typeof o["code"] === "number" ? o["code"] : /overloaded|unavailable|server_error|api_error/.test(code) ? 503 : /rate/.test(code) ? 429 : 500;
  const kind = byStatus(status, `${code} ${said}`).kind;
  throw new AiError(kind, `${plainError(who, kind)}${said ? ` It said: "${redact(said, secret)}"` : ""}`, { providerCode: code, mayHaveCost: true, partial: s.text });
}

// ---------- Anthropic Messages API ----------

const ANTHROPIC = "Anthropic";
const anthropicHeaders = (secret: Secret) => ({ "x-api-key": needKey(ANTHROPIC, secret), "anthropic-version": "2026-10-21" });
const anthropicFinish = (r: string | null): FinishReason | null => (r === null ? null : r === "end_turn" || r === "stop_sequence" ? "complete" : r === "max_tokens" ? "length" : r === "refusal" ? "refused" : r === "model_context_window_exceeded" ? "context-full" : "other");

export const anthropic: Adapter = {
  id: "anthropic", name: ANTHROPIC, defaultBaseUrl: "https://api.anthropic.com", auth: "required",
  capabilities: { ...BASE, tokenCounting: "yes", toolCalling: "yes" },
  async listModels(c, secret, signal) {
    const out: ModelInfo[] = [];
    for (let after: string | null = null, page = 0; page < 10; page++) {
      const j = obj(await getJson({ url: `${base(c)}/v1/models?limit=1000${after ? `&after_id=${encodeURIComponent(after)}` : ""}`, method: "GET", headers: anthropicHeaders(secret), secret, signal, who: ANTHROPIC, generating: false }));
      for (const m of arr(j["data"]).map(obj)) if (text(m["id"])) out.push(model(text(m["id"])!, { name: text(m["display_name"]) ?? text(m["id"])!, contextTokens: num(m["max_input_tokens"]), maxOutputTokens: num(m["max_tokens"]) }));
      after = text(j["last_id"]);
      if (j["has_more"] !== true || !after) break;
    }
    return out;
  },
  async generate(c, secret, req) {
    const call: Call = { url: `${base(c)}/v1/messages`, method: "POST", headers: anthropicHeaders(secret), secret, signal: req.signal, who: ANTHROPIC, generating: true,
      body: { model: modelOf(c), max_tokens: req.maxOutputTokens, stream: true, system: req.instructions, messages: req.messages.map((m) => ({ role: m.role, content: m.text })) } };
    return stream(call, "sse", (e, s) => {
      switch (e["type"]) {
        case "message_start": { const m = obj(e["message"]), u = obj(m["usage"]); s.model = text(m["model"]); s.input = (num(u["input_tokens"]) ?? 0) + (num(u["cache_creation_input_tokens"]) ?? 0) + (num(u["cache_read_input_tokens"]) ?? 0); break; }
        case "content_block_delta": { const d = obj(e["delta"]); if (d["type"] === "text_delta") s.text += text(d["text"]) ?? ""; break; }
        case "message_delta": { s.providerReason = text(obj(e["delta"])["stop_reason"]) ?? s.providerReason; s.finish = anthropicFinish(s.providerReason); s.output = num(obj(e["usage"])["output_tokens"]) ?? s.output; break; }
        case "error": midStream(ANTHROPIC, secret, e["error"], s);
      }
    }, req.onText);
  },
};

// ---------- OpenAI Responses API ----------

const OPENAI = "OpenAI";
const bearer = (secret: Secret): Record<string, string> => (secret ? { authorization: `Bearer ${secret}` } : {});
export const openai: Adapter = {
  id: "openai", name: OPENAI, defaultBaseUrl: "https://api.openai.com/v1", auth: "required",
  capabilities: { ...BASE, structuredOutput: "yes", toolCalling: "yes" },
  async listModels(c, secret, signal) {
    const j = obj(await getJson({ url: `${base(c)}/models`, method: "GET", headers: bearer(needKey(OPENAI, secret)), secret, signal, who: OPENAI, generating: false }));
    return arr(j["data"]).map(obj).filter((m) => text(m["id"])).map((m) => model(text(m["id"])!)).sort(byName);
  },
  async generate(c, secret, req) {
    // store: false asks for the response not to be kept for later retrieval. This program never relies on it being kept.
    const call: Call = { url: `${base(c)}/responses`, method: "POST", headers: bearer(needKey(OPENAI, secret)), secret, signal: req.signal, who: OPENAI, generating: true,
      body: { model: modelOf(c), instructions: req.instructions, input: req.messages.map((m) => ({ role: m.role, content: m.text })), max_output_tokens: req.maxOutputTokens, store: false, stream: true } };
    let refusal = "";
    const end = (e: Record<string, unknown>, s: StreamState) => {
      const r = obj(e["response"]), u = obj(r["usage"]);
      s.model = text(r["model"]) ?? s.model; s.input = num(u["input_tokens"]); s.output = num(u["output_tokens"]);
      // The finished response holds the whole text. It is used only if nothing arrived piece by piece.
      if (!s.text) s.text = arr(r["output"]).map(obj).filter((o) => o["type"] === "message").flatMap((o) => arr(o["content"]).map(obj)).filter((p) => p["type"] === "output_text").map((p) => text(p["text"]) ?? "").join("");
      return r;
    };
    return stream(call, "sse", (e, s) => {
      switch (e["type"]) {
        case "response.output_text.delta": s.text += text(e["delta"]) ?? ""; break;
        case "response.refusal.delta": refusal += text(e["delta"]) ?? ""; s.finish = "refused"; break;
        case "response.completed": end(e, s); s.providerReason = refusal ? "refusal" : "completed"; s.finish = refusal ? "refused" : "complete"; break;
        case "response.incomplete": { const why = text(obj(end(e, s)["incomplete_details"])["reason"]); s.providerReason = why; s.finish = why === "max_output_tokens" ? "length" : why === "content_filter" ? "refused" : "other"; break; }
        case "response.failed": midStream(OPENAI, secret, obj(e["response"])["error"], s); break;
        case "error": midStream(OPENAI, secret, e["error"] ?? e, s);
      }
    }, req.onText);
  },
};

// ---------- Google Gemini API ----------

const GEMINI = "Google Gemini";
const GEMINI_REFUSED = new Set(["SAFETY", "PROHIBITED_CONTENT", "BLOCKLIST", "SPII", "RECITATION"]);
const geminiHeaders = (secret: Secret) => ({ "x-goog-api-key": needKey(GEMINI, secret) });
export const gemini: Adapter = {
  id: "gemini", name: GEMINI, defaultBaseUrl: "https://generativelanguage.googleapis.com/v1beta", auth: "required",
  capabilities: { ...BASE, structuredOutput: "yes", toolCalling: "yes", tokenCounting: "yes" },
  async listModels(c, secret, signal) {
    const out: ModelInfo[] = [];
    for (let token: string | null = null, page = 0; page < 10; page++) {
      const j = obj(await getJson({ url: `${base(c)}/models?pageSize=1000${token ? `&pageToken=${encodeURIComponent(token)}` : ""}`, method: "GET", headers: geminiHeaders(secret), secret, signal, who: GEMINI, generating: false }));
      for (const m of arr(j["models"]).map(obj)) {
        const id = text(m["name"])?.replace(/^models\//, "");
        const how = arr(m["supportedGenerationMethods"]);
        if (id && (!how.length || how.includes("generateContent"))) out.push(model(id, { name: text(m["displayName"]) ?? id, contextTokens: num(m["inputTokenLimit"]), maxOutputTokens: num(m["outputTokenLimit"]) }));
      }
      token = text(j["nextPageToken"]);
      if (!token) break;
    }
    return out;
  },
  async generate(c, secret, req) {
    const id = modelOf(c).replace(/^models\//, "");
    if (!/^[\w.:-]+$/.test(id)) throw new AiError("unsupported-model", "That is not a model name Google uses.");
    const call: Call = { url: `${base(c)}/models/${id}:streamGenerateContent?alt=sse`, method: "POST", headers: geminiHeaders(secret), secret, signal: req.signal, who: GEMINI, generating: true,
      body: { systemInstruction: { parts: [{ text: req.instructions }] }, contents: req.messages.map((m) => ({ role: m.role === "assistant" ? "model" : "user", parts: [{ text: m.text }] })), generationConfig: { maxOutputTokens: req.maxOutputTokens } } };
    return stream(call, "sse", (e, s) => {
      if (e["error"]) midStream(GEMINI, secret, e["error"], s);
      const blocked = text(obj(e["promptFeedback"])["blockReason"]);
      if (blocked) { s.finish = "refused"; s.providerReason = blocked; }
      const cand = obj(arr(e["candidates"])[0]);
      // Parts marked as thought are the model's working notes, not its answer.
      for (const p of arr(obj(cand["content"])["parts"]).map(obj)) if (p["thought"] !== true) s.text += text(p["text"]) ?? "";
      const why = text(cand["finishReason"]);
      if (why) { s.providerReason = why; s.finish = why === "STOP" ? "complete" : why === "MAX_TOKENS" ? "length" : GEMINI_REFUSED.has(why) ? "refused" : "other"; }
      const u = obj(e["usageMetadata"]);
      s.input = num(u["promptTokenCount"]) ?? s.input;
      const out = num(u["candidatesTokenCount"]);
      if (out !== null) s.output = out + (num(u["thoughtsTokenCount"]) ?? 0);
      s.model = text(e["modelVersion"]) ?? s.model;
    }, req.onText);
  },
};

// ---------- Chat Completions, as several services and local programs speak it ----------

async function chat(who: string, c: Connection, headers: Record<string, string>, secret: Secret, req: GenerateRequest, extra: Record<string, unknown>, classify?: Classify) {
  const call: Call = { url: `${base(c)}/chat/completions`, method: "POST", headers, secret, signal: req.signal, who, generating: true,
    body: { model: modelOf(c), messages: [{ role: "system", content: req.instructions }, ...req.messages.map((m) => ({ role: m.role, content: m.text }))], stream: true, ...extra } };
  return stream(call, "sse", (e, s) => {
    if (e["error"]) midStream(who, secret, e["error"], s);
    const ch = obj(arr(e["choices"])[0]);
    // Some programs ignore the request to stream and answer in one piece.
    s.text += text(obj(ch["delta"])["content"]) ?? text(obj(ch["message"])["content"]) ?? "";
    if (text(obj(ch["delta"])["refusal"]) || text(obj(ch["message"])["refusal"])) s.finish = "refused";
    if (ch["error"]) midStream(who, secret, ch["error"], s);
    const why = text(ch["finish_reason"]);
    if (why) { s.providerReason = why; if (s.finish !== "refused") s.finish = why === "stop" || why === "eos" ? "complete" : why === "length" ? "length" : why === "content_filter" ? "refused" : "other"; }
    const u = obj(e["usage"]);
    s.input = num(u["prompt_tokens"]) ?? s.input; s.output = num(u["completion_tokens"]) ?? s.output; s.cost = num(u["cost"]) ?? s.cost;
    s.model = text(e["model"]) ?? s.model;
  }, req.onText, classify);
}

const OPENROUTER = "OpenRouter";
export const openrouter: Adapter = {
  id: "openrouter", name: OPENROUTER, defaultBaseUrl: "https://openrouter.ai/api/v1", auth: "required",
  capabilities: { ...BASE, costReporting: "yes" },
  async listModels(c, secret, signal) {
    const j = obj(await getJson({ url: `${base(c)}/models`, method: "GET", headers: bearer(secret), secret, signal, who: OPENROUTER, generating: false }));
    return arr(j["data"]).map(obj).filter((m) => text(m["id"])).map((m) => model(text(m["id"])!, { name: text(m["name"]) ?? text(m["id"])!, contextTokens: num(m["context_length"]), maxOutputTokens: num(obj(m["top_provider"])["max_completion_tokens"]) })).sort(byName);
  },
  // OpenRouter passes requests on to other companies. It is asked to use only those that do not collect the text,
  // and never to move to a different company if the first one fails.
  generate: async (c, secret, req) => chat(OPENROUTER, c, bearer(needKey(OPENROUTER, secret)), secret, req, { max_completion_tokens: req.maxOutputTokens, provider: { data_collection: "deny", allow_fallbacks: false } }),
};

const COMPATIBLE = "The AI service";
export const openaiCompatible: Adapter = {
  id: "openai-compatible", name: "Another compatible service", defaultBaseUrl: "", auth: "optional",
  capabilities: { ...BASE, modelDiscovery: "unknown", usageReporting: "unknown", cancellation: "unknown", streaming: "unknown" },
  async listModels(c, secret, signal) {
    const j = obj(await getJson({ url: `${base(c)}/models`, method: "GET", headers: bearer(secret), secret, signal, who: COMPATIBLE, generating: false }));
    return arr(j["data"]).map(obj).filter((m) => text(m["id"])).map((m) => model(text(m["id"])!, { contextTokens: num(m["context_length"]) ?? num(m["max_model_len"]) })).sort(byName);
  },
  // Only the parameters that nearly every compatible service accepts. Nothing optional is assumed.
  generate: async (c, secret, req) => chat(COMPATIBLE, c, bearer(secret), secret, req, { max_tokens: req.maxOutputTokens }),
};

// ---------- programs on the author's own computer ----------

const OLLAMA = "Ollama";
export const ollama: Adapter = {
  id: "ollama", name: OLLAMA, defaultBaseUrl: "http://127.0.0.1:11434", auth: "optional",
  capabilities: { ...BASE },
  async listModels(c, secret, signal) {
    const at = (p: string, body?: unknown): Call => ({ url: `${base(c)}${p}`, method: body ? "POST" : "GET", headers: bearer(secret), ...(body ? { body } : {}), secret, signal, who: OLLAMA, generating: false });
    const list = arr(obj(await getJson(at("/api/tags")))["models"]).map(obj).filter((m) => text(m["name"]));
    const out: ModelInfo[] = [];
    for (const m of list) {
      const id = text(m["name"])!;
      const remote = !!text(m["remote_host"]) || !!text(m["remote_model"]) || /[:-]cloud$/.test(id);
      let ctx: number | null = null;
      try { const info = obj(obj(await getJson(at("/api/show", { model: id })))["model_info"]); ctx = num(info[Object.keys(info).find((k) => k.endsWith(".context_length")) ?? ""]); } catch (e) { if (signal?.aborted) throw e; /* an older version; the limit stays unknown */ }
      out.push(model(id, { contextTokens: ctx, runsRemotely: remote, note: remote ? "Ollama passes this model's requests to its own online service" : text(obj(m["details"])["parameter_size"]) }));
    }
    return out;
  },
  async generate(c, secret, req) {
    // Ollama may quietly drop the beginning of a long request, so the room the request needs is always stated.
    const call: Call = { url: `${base(c)}/api/chat`, method: "POST", headers: bearer(secret), secret, signal: req.signal, who: OLLAMA, generating: true,
      body: { model: modelOf(c), stream: true, messages: [{ role: "system", content: req.instructions }, ...req.messages.map((m) => ({ role: m.role, content: m.text }))], options: { num_predict: req.maxOutputTokens, num_ctx: c.contextTokens ?? roomFor(req) } } };
    return stream(call, "ndjson", (e, s) => {
      if (e["error"]) midStream(OLLAMA, secret, e["error"], s);
      s.text += text(obj(e["message"])["content"]) ?? "";
      s.model = text(e["model"]) ?? s.model;
      if (e["done"] === true) { s.providerReason = text(e["done_reason"]) ?? "stop"; s.finish = s.providerReason === "stop" ? "complete" : s.providerReason === "length" ? "length" : "other"; s.input = num(e["prompt_eval_count"]); s.output = num(e["eval_count"]); }
    }, req.onText);
  },
};

/** Room for the whole request and the answer, estimated high and rounded up. */
function roomFor(req: GenerateRequest): number { return Math.ceil((estimateTokens(req.instructions) + req.messages.reduce((n, m) => n + estimateTokens(m.text) + 8, 0) + 200 + req.maxOutputTokens) / 2048) * 2048; }

const LMSTUDIO = "LM Studio";
export const lmstudio: Adapter = {
  id: "lmstudio", name: LMSTUDIO, defaultBaseUrl: "http://127.0.0.1:1234/v1", auth: "optional",
  capabilities: { ...BASE, usageReporting: "unknown" },
  async listModels(c, secret, signal) {
    const call = (url: string): Call => ({ url, method: "GET", headers: bearer(secret), secret, signal, who: LMSTUDIO, generating: false });
    try {
      // The program's own list says how much room each loaded model really has.
      const j = obj(await getJson(call(`${base(c).replace(/\/v1$/, "")}/api/v1/models`)));
      if (Array.isArray(j["models"])) return arr(j["models"]).map(obj).filter((m) => text(m["key"]) && (m["type"] === undefined || m["type"] === "llm")).map((m) => {
        const loaded = arr(m["loaded_instances"]).map((x) => num(obj(obj(x)["config"])["context_length"])).find((x) => x !== null) ?? null;
        return model(text(m["key"])!, { name: text(m["display_name"]) ?? text(m["key"])!, contextTokens: loaded ?? num(m["max_context_length"]), note: loaded ? "loaded now" : "not loaded; LM Studio may give it less room than this" });
      });
    } catch (e) { if (!(e instanceof AiError) || !["unsupported-model", "malformed", "bad-request"].includes(e.kind)) throw e; /* an older version */ }
    const j = obj(await getJson(call(`${base(c)}/models`)));
    return arr(j["data"]).map(obj).filter((m) => text(m["id"])).map((m) => model(text(m["id"])!));
  },
  generate: async (c, secret, req) => chat(LMSTUDIO, c, bearer(secret), secret, req, { max_tokens: req.maxOutputTokens }),
};

const ALL: Readonly<Record<ProviderId, Adapter>> = { anthropic, openai, gemini, openrouter, "openai-compatible": openaiCompatible, ollama, lmstudio };
export const adapterFor = (id: ProviderId): Adapter => { const a = ALL[id]; if (!a) throw new AiError("not-configured", "That kind of connection is not known to this version."); return a; };
export const adapters = (): Adapter[] => Object.values(ALL);
