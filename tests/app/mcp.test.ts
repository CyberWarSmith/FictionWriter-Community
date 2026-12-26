/** The MCP server as a program, over standard input and output, in both protocol eras. Synthetic only. */
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { McpServer, tools } from "../../src/mcp/server.js";
import { offerDraft } from "../../src/app/assist.js";
import { tree } from "./helpers.js";
import { withBook } from "./app-helpers.js";

const root = path.resolve(import.meta.dirname, "..", ".."), entry = path.join(root, "dist", "mcp", "main.js");
beforeAll(() => { if (!fs.existsSync(entry)) throw new Error("Build first: npx tsc -p tsconfig.build.json"); });
let clean: (() => Promise<void> | void)[] = [];
afterEach(async () => { for (const f of clean.splice(0).reverse()) await f(); });

const V = "io.modelcontextprotocol/";
const meta = (v = "2026-07-28") => ({ _meta: { [`${V}protocolVersion`]: v, [`${V}clientCapabilities`]: {}, [`${V}clientInfo`]: { name: "test client", version: "1" } } });
interface Peer { ask: (method: string, params?: object) => Promise<any>; line: (t: string) => void; next: () => Promise<any>; child: ChildProcessWithoutNullStreams; err: () => string; out: () => string }
function start(...args: string[]): Peer {
  const child = spawn(process.execPath, [entry, ...args], { env: { SystemRoot: process.env["SystemRoot"] ?? "" } }) as ChildProcessWithoutNullStreams;
  let buf = "", all = "", err = "", n = 0; const waiting: ((v: any) => void)[] = [], got: any[] = [];
  child.stdout.on("data", (d) => { buf += d; all += d; for (let i; (i = buf.indexOf("\n")) >= 0; buf = buf.slice(i + 1)) { const m = JSON.parse(buf.slice(0, i)); const w = waiting.shift(); if (w) w(m); else got.push(m); } });
  child.stderr.on("data", (d) => { err += d; });
  clean.push(() => { child.kill(); });
  const next = () => new Promise<any>((ok) => { const g = got.shift(); if (g) ok(g); else waiting.push(ok); }), line = (t: string) => { child.stdin.write(`${t}\n`); };
  return { child, next, line, err: () => err, out: () => all, ask: async (method, params) => { line(JSON.stringify({ jsonrpc: "2.0", id: ++n, method, ...(params ? { params } : {}) })); const r = await next(); expect(r.id).toBe(n); return r; } };
}
const lib = async () => { const w = await withBook(); clean.push(w.close); return { ...w, vault: fs.realpathSync.native(w.lib) }; };
/** In-process, for the many checks that do not need a program of their own. */
const direct = (vault: string, only: string | null = null) => { const s = new McpServer(vault, only); let n = 0; return (name: string, args: object = {}): any => { const r = s.handle({ jsonrpc: "2.0", id: ++n, method: "tools/call", params: { name, arguments: args, ...meta() } }) as any; return r.error ? r : r.result.isError ? { bad: r.result.content[0].text } : r.result.structuredContent; }; };

describe("the protocol", () => {
  it("the stateless revision: discover, list and call, each on its own", async () => {
    const w = await lib(), p = start("--library", w.vault);
    const d = await p.ask("server/discover", meta());
    expect(d.result).toMatchObject({ resultType: "complete", supportedVersions: ["2026-07-28"], capabilities: { tools: {} }, cacheScope: "private" });
    expect(typeof d.result.ttlMs).toBe("number");
    const l = await p.ask("tools/list", meta());
    expect(l.result.resultType).toBe("complete");
    expect(l.result.tools.every((t: any) => t.inputSchema.type === "object" && t.inputSchema.additionalProperties === false && t.annotations.openWorldHint === false)).toBe(true);
    const c = await p.ask("tools/call", { name: "list_projects", arguments: {}, ...meta() });
    expect(c.result).toMatchObject({ resultType: "complete", isError: false, structuredContent: { books: [{ title: "The Tide Table" }] } });
    expect(JSON.parse(c.result.content[0].text)).toEqual(c.result.structuredContent);
    expect((await p.ask("tools/list", meta("2030-01-01"))).error).toMatchObject({ code: -32022, data: { supported: ["2026-07-28"], requested: "2030-01-01" } });
    expect((await p.ask("tools/list")).error.code).toBe(-32602);
    expect((await p.ask("server/discover")).error.code).toBe(-32602);
  });
  it("the earlier revisions: initialize first, then list, call and ping", async () => {
    const w = await lib(), p = start("--library", w.vault);
    const i = await p.ask("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "old", version: "1" } });
    expect(i.result).toMatchObject({ protocolVersion: "2025-06-18", serverInfo: { name: "fictionwriter" } });
    p.line(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }));
    expect((await p.ask("ping")).result).toEqual({});
    const l = await p.ask("tools/list");
    expect(l.result.resultType).toBeUndefined();
    expect(l.result.tools.length).toBeGreaterThan(15);
    expect((await start("--library", w.vault).ask("initialize", { protocolVersion: "1999-01-01", capabilities: {}, clientInfo: {} })).result.protocolVersion).toBe("2025-11-25");
  });
  it("survives nonsense, answers nothing to notifications and ends when its input ends", async () => {
    const w = await lib(), p = start("--library", w.vault);
    p.line("{ not json"); expect((await p.next()).error.code).toBe(-32700);
    p.line("[]"); expect((await p.next()).error.code).toBe(-32600);
    p.line('{"jsonrpc":"2.0","id":7}'); expect((await p.next()).error.code).toBe(-32600);
    p.line(JSON.stringify({ jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: 1 } }));
    expect((await p.ask("shell/run", meta())).error.code).toBe(-32601);
    const code = new Promise((ok) => p.child.on("exit", ok)); p.child.stdin.end();
    expect(await code).toBe(0);
    expect(p.err()).toBe("");
  });
  it("starts only on a library, and says so on the error channel alone", async () => {
    const w = await lib(), p = start("--library", w.dir);
    expect(await new Promise((ok) => p.child.on("exit", ok))).toBe(1);
    expect(p.err()).toContain("does not hold a FictionWriter library"); expect(p.out()).toBe("");
  });
});

describe("what an outside assistant can and cannot do", () => {
  it("no tool decides, applies, runs or reveals anything", async () => {
    const w = await lib(), all = tools(w.vault, null, () => new Date(), () => "x");
    expect(all.map((t) => t.name).filter((x) => /(^|_)(accept|approve|decide|settle|apply|authorise|exec|run|shell|file|path|key|settings?|config|delete|remove)(_|$)/.test(x))).toEqual([]);
    expect(all.filter((t) => t.writes).map((t) => t.name)).toEqual(["submit_draft", "suggest_lore", "add_editorial_notes", "save_table_read", "prepare_reading_copy"]);
    const c = direct(w.vault);
    expect(c("accept_suggestion").error.code).toBe(-32602);
  });
  it("reading tools change no file at all", async () => {
    const w = await lib(), before = tree(w.vault, /$^/), c = direct(w.vault), b = { book: w.book };
    const calls: [string, object][] = [["list_projects", {}], ["project_status", b], ["read_scene", { ...b, scene: w.first }], ["scene_context", { ...b, scene: w.first, task: "review" }], ["scene_context", { ...b, scene: w.second, task: "draft" }], ["character_profile", { ...b, character: "Tom Rudd" }], ["relationship_state", { ...b, first: w.ines, second: w.tom }], ["knowledge_state", { ...b, character: "ines vale", scene: w.first }], ["approved_outline", b], ["author_preferences", {}], ["continuity_check", b], ["preview_revision", { ...b, scene: w.first, text: "New.", firstParagraph: 2 }], ["table_read_package", { ...b, scene: w.first, character: w.tom }]];
    for (const [n, a] of calls) { const r = c(n, a); expect(r.bad ?? r.error, n).toBeUndefined(); expect(JSON.stringify(r), n).not.toContain(w.vault.replaceAll("\\", "\\\\")); }
    expect(c("preview_revision", { ...b, scene: w.first, text: "New.", firstParagraph: 2 }).changes).toHaveLength(1);
    expect(tree(w.vault, /$^/)).toEqual(before);
  });
  it("an offered text changes the scene only after the author compares and confirms it", async () => {
    const w = await lib(), c = direct(w.vault), scenes = () => tree(path.join(w.vault, "books", w.book, "scenes")), before = scenes();
    expect(c("submit_draft", { book: w.book, scene: w.second, text: "The rope came free.", note: "One line." })).toMatchObject({ kept: true, words: 4 });
    expect(scenes()).toEqual(before);
    const [conv] = await w.call("assist.conversations", { book: w.book }), t = (await w.call("assist.conversation", { book: w.book, id: conv.id })).turns[0];
    expect(t.model).toBe("test client (outside assistant)");
    const q = { book: w.book, conversation: conv.id, turn: t.id }, v = await w.call("assist.previewDraft", q);
    expect((await w.bad("assist.applyDraft", q)).code).toBe("CONFIRMATION_NEEDED");
    await w.call("assist.applyDraft", { ...q, token: v.token });
    expect((await w.call("scene.get", { book: w.book, scene: w.second })).body).toBe("The rope came free.");
    expect((await w.call("assist.previewDraft", q)).token).toBeNull();
    // Offered for a text that has changed since: it stays an offer.
    c("submit_draft", { book: w.book, scene: w.second, text: "Late." });
    const s = await w.call("scene.get", { book: w.book, scene: w.second }); await w.call("scene.save", { book: w.book, scene: w.second, sha: s.sha, body: "Mine." });
    const [c2] = await w.call("assist.conversations", { book: w.book }), t2 = (await w.call("assist.conversation", { book: w.book, id: c2.id })).turns[0];
    expect((await w.call("assist.previewDraft", { book: w.book, conversation: c2.id, turn: t2.id })).problem).toMatch(/changed since/);
  });
  it("lists conversations newest first, also when several began in the same second", async () => {
    const w = await lib(); let ms = 0; const at = () => new Date(Date.UTC(2026, 11, 26, 9, 0, 0, ms));
    for (; ms < 12; ms++) offerDraft(w.vault, w.book, { scene: w.second, paragraphs: null, text: `Offer ${ms}.`, note: "", from: "test" }, at);
    const seen = (await w.call("assist.conversations", { book: w.book })) as { at: string }[];
    expect(seen.map((x) => new Date(x.at).getUTCMilliseconds())).toEqual([11, 10, 9, 8, 7, 6, 5, 4, 3, 2, 1, 0]);
  });
  it("suggestions wait, notes are checked, and a kept scene is refused", async () => {
    const w = await lib(), c = direct(w.vault), b = { book: w.book };
    expect(c("suggest_lore", { ...b, kind: "relationship", between: "Ines and Tom", about: "They were at school together." }).waiting).toBe(true);
    expect((await w.call("story.get", b)).relationships).toEqual([]);
    expect(await w.call("waiting", b)).toMatchObject([{ kind: "Relationship", from: "an assistant" }]);
    const n = c("add_editorial_notes", { ...b, scene: w.first, notes: [{ kind: "problem", quote: "words nobody wrote", text: "Hm." }] });
    expect((await w.call("review.get", { ...b, id: n.saved })).findings[0]).toMatchObject({ origin: "assistant", why: expect.stringMatching(/not in the scene/) });
    await w.call("scene.reserve", { ...b, scene: w.second, on: true });
    expect(c("submit_draft", { ...b, scene: w.second, text: "I wrote it anyway." }).bad).toMatch(/keeping this scene/);
    expect(c("scene_context", { ...b, scene: w.second, task: "draft" }).bad).toMatch(/kept this scene/);
  });
  it("keeps a secret out of the packages of people who do not know it", async () => {
    const w = await lib(), c = direct(w.vault), f = { book: w.book, subject: w.ines, key: "missing page", value: "Ines burned it", scene: w.first, secret: true, knownBy: [w.ines] };
    await w.call("story.fact.settle", { ...f, token: (await w.call("story.fact", f)).token });
    const q = { book: w.book, scene: w.first };
    expect(JSON.stringify(c("table_read_package", { ...q, character: w.tom }))).not.toContain("burned it");
    expect(JSON.stringify(c("knowledge_state", { ...q, character: w.tom }))).not.toContain("burned it");
    expect(JSON.stringify(c("knowledge_state", { ...q, character: w.ines }))).toContain("burned it");
  });
  it("refuses other books, paths, unknown fields and wrong types, without echoing a path", async () => {
    const w = await lib(); const two = (await w.call("book.create", { title: "Private" })).book;
    const c = direct(w.vault, w.book);
    expect(c("list_projects").books.map((x: any) => x.book)).toEqual([w.book]);
    for (const x of [two, "..", "../..", "C:\\Windows", "the-tide-table/../private", "__proto__", ""]) expect(c("project_status", { book: x }).bad, x).toMatch(/no such book/);
    expect(c("universe_summary", { universe: "x" }).bad).toMatch(/one book only/);
    // What several books share is not part of "one book only".
    const { id } = await w.call("universe.create", { title: "The Harbour" }); await w.call("universe.addBook", { id, book: w.book }); await w.call("universe.addBook", { id, book: two }); await w.call("universe.addCharacter", { id, name: "Ines Vale" });
    expect(JSON.stringify(direct(w.vault)("project_status", { book: w.book }).record)).toContain("The series up to this point");
    expect(JSON.stringify(c("project_status", { book: w.book }).record)).not.toContain("The series up to this point");
    for (const [a, m] of [[{}, /required/], [{ book: 4 }, /must be text/], [{ book: w.book, path: "x" }, /unknown field/], [{ book: "x".repeat(300) }, /too long/], [[], /must be an object/]] as const) expect(c("project_status", a).bad).toMatch(m);
    expect(c("read_scene", { book: w.book, scene: "../../../author/x" }).bad).toMatch(/not in the book/);
    expect(c("preview_revision", { book: w.book, scene: w.first, text: "x", firstParagraph: 99 }).bad).toMatch(/3 paragraph/);
  });
});
