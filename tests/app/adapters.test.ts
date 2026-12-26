/** Contract tests: every adapter against a mock of its documented protocol. This is evidence of the protocol only, not of the live service. */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { adapterFor } from "../../src/ai/adapters.js";
import { checkBaseUrl, redact } from "../../src/ai/http.js";
import { AiError, type AiErrorKind, type Connection, type GenerateRequest, type ProviderId } from "../../src/ai/types.js";
import { json, mock, nd, sse, type Mock } from "./mock.js";

// Built from pieces, so that no file here ever contains something shaped like a real key.
const KEY = ["sk", "synthetic", "0123456789abcdef"].join("-");
const STORY = "The kettle clicked off.\n\nNobody moved — “not yet”.";
let m: Mock;
beforeEach(async () => { m = await mock(); });
afterEach(async () => { await m.close(); });
const conn = (provider: ProviderId, o: Partial<Connection> = {}): Connection => ({ id: "c1", provider, label: "Test", baseUrl: m.url, model: "synthetic-model", contextTokens: null, maxOutputTokens: null, ...o });
const req = (o: Partial<GenerateRequest> = {}): GenerateRequest => ({ instructions: "SYSTEM", messages: [{ role: "user", text: "Q1" }, { role: "assistant", text: "A1" }, { role: "user", text: "Q2" }], maxOutputTokens: 900, ...o });
const fails = async (p: Promise<unknown>): Promise<AiError> => { try { await p; } catch (e) { if (e instanceof AiError) return e; throw e; } throw new Error("it did not fail"); };

/** One finished answer in each provider's own form, cut into pieces that split words and characters. */
const half = [STORY.slice(0, 30), STORY.slice(30)];
type Finish = "complete" | "length" | "refused";
const answers: Record<ProviderId, (res: Parameters<typeof sse>[0], f: Finish) => void> = {
  anthropic: (res, f) => sse(res, [{ type: "message_start", message: { model: "m-1", usage: { input_tokens: 11 } } }, { type: "ping" }, { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } }, ...half.map((t) => ({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text: t } })), { type: "some_future_event" }, { type: "message_delta", delta: { stop_reason: { complete: "end_turn", length: "max_tokens", refused: "refusal" }[f] }, usage: { output_tokens: 7 } }, { type: "message_stop" }], { named: true }),
  openai: (res, f) => sse(res, [{ type: "response.created", response: {} }, ...half.map((t) => ({ type: "response.output_text.delta", delta: t })), f === "complete" ? { type: "response.completed", response: { model: "m-1", usage: { input_tokens: 11, output_tokens: 7 } } } : { type: "response.incomplete", response: { model: "m-1", incomplete_details: { reason: f === "length" ? "max_output_tokens" : "content_filter" }, usage: { input_tokens: 11, output_tokens: 7 } } }], { named: true }),
  gemini: (res, f) => sse(res, [{ candidates: [{ content: { parts: [{ text: "working notes", thought: true }] } }] }, ...half.map((t) => ({ candidates: [{ content: { role: "model", parts: [{ text: t }] } }] })), { candidates: [{ finishReason: { complete: "STOP", length: "MAX_TOKENS", refused: "SAFETY" }[f] }], usageMetadata: { promptTokenCount: 11, candidatesTokenCount: 7 }, modelVersion: "m-1" }]),
  openrouter: (res, f) => sse(res, [": OPENROUTER PROCESSING", ...half.map((t) => ({ model: "m-1", choices: [{ delta: { content: t }, finish_reason: null }] })), { choices: [{ delta: {}, finish_reason: { complete: "stop", length: "length", refused: "content_filter" }[f] }], usage: { prompt_tokens: 11, completion_tokens: 7, cost: 0.002 } }, "data: [DONE]"]),
  "openai-compatible": (res, f) => sse(res, [...half.map((t) => ({ model: "m-1", choices: [{ delta: { content: t }, finish_reason: null }] })), { choices: [{ delta: {}, finish_reason: { complete: "stop", length: "length", refused: "content_filter" }[f] }], usage: { prompt_tokens: 11, completion_tokens: 7 } }, "data: [DONE]"]),
  ollama: (res, f) => nd(res, [...half.map((t) => ({ model: "m-1", message: { role: "assistant", content: t }, done: false })), { model: "m-1", message: { content: "" }, done: true, done_reason: f === "complete" ? "stop" : "length", prompt_eval_count: 11, eval_count: 7 }]),
  lmstudio: (res, f) => answers["openai-compatible"](res, f),
};
const ALL = Object.keys(answers) as ProviderId[];

describe("every adapter, against a mock of its protocol", () => {
  for (const id of ALL) {
    const a = adapterFor(id);
    it(`${id}: gives back the whole text, piece by piece, with the reason it stopped and the usage`, async () => {
      m.answer((_r, res) => answers[id](res, "complete"));
      const pieces: string[] = [];
      const r = await a.generate(conn(id), KEY, req({ onText: (t) => pieces.push(t) }));
      expect(r.text).toBe(STORY);
      expect(pieces.join("")).toBe(STORY);
      expect(pieces.length).toBeGreaterThan(1);
      expect(r).toMatchObject({ finish: "complete", model: "m-1", usage: { inputTokens: 11, outputTokens: 7 } });
      expect(m.seen).toHaveLength(1);
      expect(JSON.stringify(m.seen[0]!.body)).toContain("SYSTEM");
      expect(JSON.stringify(m.seen[0]!.body)).toContain("900");
      expect(JSON.stringify(m.seen[0]!.body)).not.toMatch(/temperature|top_p|top_k/);
    });
    it(`${id}: an answer that ran out of room is not called complete`, async () => {
      m.answer((_r, res) => answers[id](res, "length"));
      expect((await a.generate(conn(id), KEY, req())).finish).toBe("length");
    });
    if (id !== "ollama") it(`${id}: a refusal is reported as a refusal`, async () => {
      m.answer((_r, res) => answers[id](res, "refused"));
      expect((await a.generate(conn(id), KEY, req())).finish).toBe("refused");
    });
    it(`${id}: an answer that breaks off is not called complete`, async () => {
      m.answer((_r, res) => { if (id === "ollama") nd(res, [{ message: { content: "Half a" }, done: false }]); else if (id === "anthropic") sse(res, [{ type: "content_block_delta", delta: { type: "text_delta", text: "Half a" } }]); else if (id === "openai") sse(res, [{ type: "response.output_text.delta", delta: "Half a" }]); else if (id === "gemini") sse(res, [{ candidates: [{ content: { parts: [{ text: "Half a" }] } }] }]); else sse(res, [{ choices: [{ delta: { content: "Half a" } }] }]); });
      expect(await a.generate(conn(id), KEY, req())).toMatchObject({ text: "Half a", finish: "interrupted" });
    });
    it(`${id}: nonsense is reported as nonsense, and the request is not sent again`, async () => {
      m.answer((_r, res) => { res.writeHead(200); res.end(id === "ollama" ? "<html>\n" : "data: <html>\n\n"); });
      expect((await fails(a.generate(conn(id), KEY, req()))).kind).toBe("malformed");
      expect(m.seen).toHaveLength(1);
    });
    it(`${id}: a redirect is not followed, so text and key go only where the author chose`, async () => {
      const other = await mock();
      m.answer((_r, res) => { res.writeHead(307, { location: `${other.url}/elsewhere` }); res.end(); });
      expect((await fails(a.generate(conn(id), KEY, req()))).kind).toBe("connection");
      expect(other.seen).toHaveLength(0);
      await other.close();
    });
    it(`${id}: cancelling stops the request and keeps what had arrived`, async () => {
      const first: Record<string, unknown> = id === "anthropic" ? { type: "content_block_delta", delta: { type: "text_delta", text: "One" } } : id === "openai" ? { type: "response.output_text.delta", delta: "One" } : id === "gemini" ? { candidates: [{ content: { parts: [{ text: "One" }] } }] } : { choices: [{ delta: { content: "One" } }] };
      m.answer((_r, res) => { if (id === "ollama") { res.writeHead(200); res.write(`${JSON.stringify({ message: { content: "One" }, done: false })}\n`); } else sse(res, [first], { end: false }); });
      const ctl = new AbortController();
      const e = await fails(a.generate(conn(id), KEY, req({ signal: ctl.signal, onText: () => ctl.abort() })));
      expect(e.kind).toBe("cancelled");
      expect(e.detail).toMatchObject({ partial: "One", mayHaveCost: true });
    });
    const cases: [string, number, unknown, AiErrorKind][] = [
      ["a wrong key", 401, { error: { message: `bad key ${KEY}`, code: "invalid_api_key" } }, "invalid-credentials"],
      ["an expired key", 401, { error: { message: "This API key has expired" } }, "expired-credentials"],
      ["an account that is not allowed", 403, { error: { message: "not available in your region" } }, "account-restricted"],
      ["an unknown model", 404, { error: { message: "model not found" } }, "unsupported-model"],
      ["too much text", 400, { error: { message: "maximum context length is 8192 tokens" } }, "context-overflow"],
      ["too many requests", 429, { error: { message: "slow down" } }, "rate-limited"],
      ["no credit left", 402, { error: { message: "insufficient credits" } }, "exhausted-balance"],
      ["a spending limit", 429, { error: { message: "quota", code: "insufficient_quota" } }, "exhausted-balance"],
      ["a busy service", 503, { error: { message: "overloaded" } }, "unavailable"],
    ];
    it(`${id}: explains ${cases.length} kinds of failure, sends nothing twice and never shows the key`, async () => {
      for (const [what, status, body, kind] of cases) {
        m.seen.length = 0;
        m.answer((_r, res) => json(res, status, body, { "retry-after": "7" }));
        const e = await fails(a.generate(conn(id), KEY, req()));
        expect(e.kind, what).toBe(kind);
        expect(m.seen, what).toHaveLength(1);
        expect(`${e.message}${JSON.stringify(e.detail)}`, what).not.toContain(KEY);
        expect(e.detail.retryAfterSeconds).toBe(7);
      }
    });
    if (a.auth === "required") it(`${id}: without a key nothing is sent`, async () => {
      expect((await fails(a.generate(conn(id), null, req()))).kind).toBe("missing-credentials");
      expect(m.seen).toHaveLength(0);
    });
    it(`${id}: without a model nothing is sent, and none is chosen for the author`, async () => {
      expect((await fails(a.generate(conn(id, { model: null }), KEY, req()))).kind).toBe("not-configured");
      expect(m.seen).toHaveLength(0);
    });
    it(`${id}: a program that is not running is reported plainly`, async () => {
      const gone = m.url; await m.close(); m = await mock();
      expect((await fails(a.generate(conn(id, { baseUrl: gone }), KEY, req()))).kind).toBe("connection");
    });
  }
});

describe("what each service is asked for", () => {
  const sent = async (id: ProviderId, o: Partial<Connection> = {}) => { m.answer((_r, res) => answers[id](res, "complete")); await adapterFor(id).generate(conn(id, o), KEY, req()); return m.seen[0]!; };
  it("Anthropic", async () => {
    const s = await sent("anthropic");
    expect(s.url).toBe("/v1/messages");
    expect(s.headers).toMatchObject({ "x-api-key": KEY, "anthropic-version": "2026-10-21" });
    expect(s.body).toEqual({ model: "synthetic-model", max_tokens: 900, stream: true, system: "SYSTEM", messages: [{ role: "user", content: "Q1" }, { role: "assistant", content: "A1" }, { role: "user", content: "Q2" }] });
  });
  it("OpenAI, asking it not to keep the answer", async () => {
    const s = await sent("openai");
    expect(s.url).toBe("/responses");
    expect(s.headers.authorization).toBe(`Bearer ${KEY}`);
    expect(s.body).toMatchObject({ store: false, stream: true, instructions: "SYSTEM", max_output_tokens: 900 });
  });
  it("Gemini, with the key in a header and never in the address", async () => {
    const s = await sent("gemini");
    expect(s.url).toBe("/models/synthetic-model:streamGenerateContent?alt=sse");
    expect(s.headers["x-goog-api-key"]).toBe(KEY);
    expect(s.body).toMatchObject({ systemInstruction: { parts: [{ text: "SYSTEM" }] }, contents: [{ role: "user" }, { role: "model" }, { role: "user" }], generationConfig: { maxOutputTokens: 900 } });
  });
  it("OpenRouter, refusing data collection and a silent change of company", async () => {
    expect((await sent("openrouter")).body).toMatchObject({ provider: { data_collection: "deny", allow_fallbacks: false }, max_completion_tokens: 900 });
  });
  it("Ollama, always stating the room it needs when that is known", async () => {
    const s = await sent("ollama", { contextTokens: 16384 });
    expect(s.url).toBe("/api/chat");
    expect(s.body).toMatchObject({ options: { num_ctx: 16384, num_predict: 900 } });
  });
  it("Ollama is told how much room a request needs when nobody has set a limit", async () => {
    const room = ((await sent("ollama")).body as any).options.num_ctx as number;
    expect(room).toBeGreaterThanOrEqual(900 + 200); expect(room % 2048).toBe(0);
  });
  it("a local program needs no key and is sent none", async () => {
    m.answer((_r, res) => answers.lmstudio(res, "complete"));
    await adapterFor("lmstudio").generate(conn("lmstudio"), null, req());
    expect(m.seen[0]!.headers.authorization).toBeUndefined();
  });
  it("an answer sent in one piece is still read", async () => {
    m.answer((_r, res) => sse(res, [{ choices: [{ message: { content: STORY }, finish_reason: "stop" }] }]));
    expect(await adapterFor("openai-compatible").generate(conn("openai-compatible"), null, req())).toMatchObject({ text: STORY, finish: "complete" });
  });
  it("an error in the middle of an answer is an error, with the part that arrived", async () => {
    m.answer((_r, res) => sse(res, [{ choices: [{ delta: { content: "Half" } }] }, { error: { code: 429, message: "rate limited" } }]));
    const e = await fails(adapterFor("openrouter").generate(conn("openrouter"), KEY, req()));
    expect(e).toMatchObject({ kind: "rate-limited", detail: { partial: "Half", mayHaveCost: true } });
  });
});

describe("lists of models", () => {
  it("reads every page Anthropic and Google give", async () => {
    m.answer((r, res) => json(res, 200, r.url.includes("after_id=a") ? { data: [{ id: "b", max_input_tokens: 5 }], has_more: false } : { data: [{ id: "a", display_name: "A", max_input_tokens: 9, max_tokens: 3 }], has_more: true, last_id: "a" }));
    expect((await adapterFor("anthropic").listModels(conn("anthropic"), KEY)).map((x) => [x.id, x.contextTokens])).toEqual([["a", 9], ["b", 5]]);
    m.answer((r, res) => json(res, 200, r.url.includes("pageToken=t") ? { models: [{ name: "models/g2" }] } : { models: [{ name: "models/g1", inputTokenLimit: 7, supportedGenerationMethods: ["generateContent"] }, { name: "models/embed", supportedGenerationMethods: ["embedContent"] }], nextPageToken: "t" }));
    expect((await adapterFor("gemini").listModels(conn("gemini"), KEY)).map((x) => x.id)).toEqual(["g1", "g2"]);
  });
  it("a missing limit stays unknown and is not guessed", async () => {
    m.answer((_r, res) => json(res, 200, { data: [{ id: "x" }] }));
    for (const id of ["openai", "openrouter", "openai-compatible"] as const) expect((await adapterFor(id).listModels(conn(id), KEY))[0]).toMatchObject({ id: "x", contextTokens: null });
  });
  it("says when a model listed by Ollama really runs somewhere else", async () => {
    m.answer((r, res) => r.url === "/api/tags" ? json(res, 200, { models: [{ name: "small:7b" }, { name: "big:cloud" }, { name: "far", remote_host: "https://elsewhere.example" }] }) : json(res, 200, { model_info: { "arch.context_length": 32768 } }));
    expect((await adapterFor("ollama").listModels(conn("ollama"), null)).map((x) => [x.id, x.runsRemotely, x.contextTokens])).toEqual([["small:7b", false, 32768], ["big:cloud", true, 32768], ["far", true, 32768]]);
  });
  it("LM Studio: the room of the loaded model comes first, and older versions still work", async () => {
    m.answer((_r, res) => json(res, 200, { models: [{ type: "llm", key: "q", max_context_length: 100000, loaded_instances: [{ config: { context_length: 8192 } }] }, { type: "embedding", key: "e" }] }));
    expect(await adapterFor("lmstudio").listModels(conn("lmstudio", { baseUrl: `${m.url}/v1` }), null)).toMatchObject([{ id: "q", contextTokens: 8192 }]);
    m.answer((r, res) => r.url.startsWith("/api") ? json(res, 404, { error: "no" }) : json(res, 200, { data: [{ id: "old" }] }));
    expect(await adapterFor("lmstudio").listModels(conn("lmstudio", { baseUrl: `${m.url}/v1` }), null)).toMatchObject([{ id: "old", contextTokens: null }]);
  });
});

describe("addresses and keys", () => {
  it("allows an unencrypted address only on this computer or a private network", () => {
    expect(checkBaseUrl("http://localhost:11434/").privacy).toBe("this-computer");
    expect(checkBaseUrl("http://192.168.1.20:1234/v1").privacy).toBe("local-network");
    expect(checkBaseUrl("https://api.example.com/v1/")).toEqual({ url: "https://api.example.com/v1", privacy: "remote" });
    for (const bad of ["http://api.example.com", "ftp://x", "file:///c:/x", "javascript:1", "https://user:pass@x.example", "https://x.example/?key=1", "http://127.0.0.1.evil.example", "nonsense"]) expect(() => checkBaseUrl(bad), bad).toThrow(AiError);
  });
  it("takes keys out of anything shown", () => {
    expect(redact(`x ${KEY} y Bearer abc.def`, KEY)).toBe("x [key removed] y Bearer [key removed]");
    expect(redact(`${["AI", "zaSyA1234567890abcdef"].join("")} and ${["sk", "ant", "abcdefgh12345"].join("-")}`, null)).toBe("[key removed] and [key removed]");
  });
});
