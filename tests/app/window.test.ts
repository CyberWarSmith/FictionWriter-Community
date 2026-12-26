/**
 * The real window in a real browser (the installed Edge), against the real local service and a mock AI service.
 * Every page error, failed request and content-policy report counts as a failure. Synthetic content only.
 * Set FW_SHOTS to a folder to keep pictures.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { chromium, type Browser, type BrowserContext, type Page } from "playwright-core";
import { Secrets } from "../../src/app/secrets.js";
import { serve, type Running } from "../../src/app/server.js";
import { App } from "../../src/app/service.js";
import { fakeProtector } from "./app-helpers.js";
import { mock, sse, type Mock } from "./mock.js";
import * as os from "node:os";

const EDGE = ["C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe", "C:/Program Files/Microsoft/Edge/Application/msedge.exe"].find((p) => fs.existsSync(p));
const shots = process.env["FW_SHOTS"];
let browser: Browser;
beforeAll(async () => { if (EDGE) browser = await chromium.launch({ executablePath: EDGE, headless: true }); }, 60_000);
afterAll(async () => { await browser?.close(); });

const sceneFile = (lib: string) => { const d = path.join(lib, "books", "the-tide-table", "scenes"); return path.join(d, (fs.readdirSync(d, { recursive: true }) as string[]).find((f) => f.endsWith(".md"))!); };
interface W { page: Page; app: App; run: Running; dir: string; lib: string; wrong: string[]; ctx: BrowserContext; shot: (name: string) => Promise<void>; dialog: () => ReturnType<Page["locator"]> }
const open: (() => Promise<void>)[] = [];
afterEach(async () => { for (const f of open.splice(0)) await f(); });
async function start(o: { width?: number; dark?: boolean } = {}): Promise<W> {
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "fw-win-"))), lib = path.join(dir, "Library");
  const app = new App(path.join(dir, "data"), new Secrets(path.join(dir, "data"), fakeProtector)), run = await serve(app);
  const ctx = await browser.newContext({ viewport: { width: o.width ?? 1360, height: 860 }, colorScheme: o.dark ? "dark" : "light", acceptDownloads: true, permissions: ["clipboard-read", "clipboard-write"] });
  const page = await ctx.newPage(), wrong: string[] = [];
  page.setDefaultTimeout(8000);
  page.on("pageerror", (e) => wrong.push(`page error: ${e.message}`));
  page.on("console", (m) => { if (m.type() === "error" && !/status of 400/.test(m.text())) wrong.push(`console: ${m.text()}`); });
  page.on("request", (r) => { if (!r.url().startsWith(run.origin) && !/^(data|blob):/.test(r.url())) wrong.push(`left the computer: ${r.url()}`); });
  open.push(async () => { await ctx.close(); await run.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  // Pictures for the guides must not show whose computer they were made on. Only the folder names shown are replaced.
  if (shots) await page.route("**/api/state", async (r) => { const a = await r.fetch(); await r.fulfill({ response: a, body: (await a.text()).split(JSON.stringify(dir).slice(1, -1)).join("C:\\\\Users\\\\Author").split(JSON.stringify(os.homedir()).slice(1, -1)).join("C:\\\\Users\\\\Author") }); });
  await page.goto(run.ticketUrl());
  return { page, app, run, dir, lib, wrong, ctx, dialog: () => page.locator("dialog[open]").last(), shot: async (name) => { if (shots) { fs.mkdirSync(shots, { recursive: true }); await page.waitForTimeout(150); await page.screenshot({ path: path.join(shots, `${name}.png`) }); } } };
}
const begin = async (w: W) => { await w.page.getByLabel("Folder").fill(w.lib); await w.page.getByLabel("Your name").fill("Test Author"); await w.page.getByRole("button", { name: "Start" }).click(); await w.page.getByRole("heading", { name: "How would you like to begin?" }).waitFor(); };
const novel = async (w: W, title = "The Tide Table") => { await w.page.getByRole("button", { name: /new novel/i }).first().click(); await w.dialog().getByLabel("Title").fill(title); await w.dialog().getByRole("button", { name: "Create" }).click(); await w.page.getByRole("heading", { name: title }).waitFor(); };
const scene = async (w: W, name: string) => { await w.page.getByRole("button", { name: /Write the first scene|Add a scene/ }).first().click(); await w.dialog().getByLabel("Name").fill(name); await w.dialog().getByRole("button", { name: "Add" }).click(); await w.page.getByRole("heading", { name, level: 1 }).waitFor(); };

describe.skipIf(!EDGE)("the window", () => {
  it("first run to a written, exported scene without AI", async () => {
    const w = await start(), p = w.page;
    await p.getByRole("heading", { name: "Your story. Your world. Your choice of AI." }).waitFor();
    await w.shot("01-welcome");
    await begin(w); await w.shot("02-first-run");
    await novel(w);
    await scene(w, "The ledger");
    const ed = p.getByLabel("Text of The ledger");
    await ed.fill("She turned the page.\n\n*Nobody* had signed it.");
    await p.keyboard.press("Control+s");
    await p.getByRole("status").filter({ hasText: /^Saved$/ }).waitFor();
    await p.getByRole("button", { name: "Read", exact: true }).click();
    expect(await p.locator(".read em").textContent()).toBe("Nobody");
    await p.getByRole("link", { name: "Read and export" }).click();
    const [d] = await Promise.all([p.waitForEvent("download"), p.getByRole("button", { name: "Word document" }).click()]);
    expect(d.suggestedFilename()).toBe("the-tide-table.docx");
    await p.getByRole("button", { name: "Make it", exact: true }).click();
    await w.dialog().getByText("reading-copy.md").waitFor();
    expect(fs.readFileSync(path.join(w.lib, "books", "the-tide-table", "_generated", "reading-copy.md"), "utf8")).toContain("*Nobody* had signed it.");
    expect(w.wrong).toEqual([]);
  }, 60_000);

  it("typing is saved after a pause and when leaving, and earlier text can be put back", async () => {
    const w = await start(), p = w.page;
    await begin(w); await novel(w); await scene(w, "One");
    await p.getByLabel("Text of One").fill("First version.");
    await p.getByRole("link", { name: "Story", exact: true }).click();
    await p.getByRole("heading", { name: "Story", level: 1 }).waitFor();
    await p.getByRole("link", { name: "Write", exact: true }).click();
    const ed = p.getByLabel("Text of One");
    expect(await ed.inputValue()).toBe("First version.");
    const file = sceneFile(w.lib);
    // Another program changes the file while the window is open.
    await ed.fill("Second version.");
    fs.writeFileSync(file, fs.readFileSync(file, "utf8").replace("First version.", "Changed outside."));
    await p.keyboard.press("Control+s");
    await p.getByRole("alert").waitFor();
    expect(fs.readFileSync(file, "utf8")).toContain("Changed outside.");
    await p.getByRole("button", { name: "Compare and choose" }).click();
    await w.dialog().getByText("Changed outside.").waitFor();
    await w.dialog().getByRole("button", { name: "Keep the text in this window" }).click();
    await p.getByRole("status").filter({ hasText: /^Saved$/ }).waitFor();
    expect(fs.readFileSync(file, "utf8")).toContain("Second version.");
    await p.getByRole("button", { name: "Look at them" }).click();
    await w.dialog().getByText("Kept before a change").first().waitFor();
    expect(w.wrong).toEqual([]);
  }, 60_000);

  it("a direct assistant: consent, sending, comparing, and only then the scene changes", async () => {
    const m: Mock = await mock(); open.push(() => m.close());
    m.answer((r, res) => { if (r.method === "GET") { res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify({ data: [{ id: "story-1" }, { id: "story-2" }] })); } else sse(res, [{ model: "story-1", choices: [{ delta: { content: "Here it is.\n\n[[PROSE]]\nThe rope came free.\n\n<img src=x onerror=alert(1)> was painted on the hull.\n[[END PROSE]]\n\n[[SUGGEST world]]\nname: The rope\nabout: It is older than the boat.\n[[END SUGGEST]]" } }] }, { choices: [{ delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 812, completion_tokens: 64 } }, "data: [DONE]"]); });
    const w = await start(), p = w.page;
    await begin(w); await novel(w); await scene(w, "The crossing");
    await p.getByRole("link", { name: "Settings" }).click();
    await p.getByRole("button", { name: "Add a connection" }).click();
    await w.dialog().getByLabel("Kind").selectOption("openai-compatible");
    await w.dialog().getByLabel("Name for it").fill("Test service");
    await w.dialog().getByLabel("Address").fill(m.url);
    await w.dialog().getByRole("button", { name: "Save" }).click();
    await p.getByRole("button", { name: "Choose a model" }).click();
    await w.dialog().getByRole("button", { name: "Choose" }).first().click();
    await p.getByText("Model: story-1").waitFor();
    m.seen.length = 0;
    await p.getByRole("link", { name: "Writing assistant" }).click();
    await p.getByLabel("What to do").selectOption("directed");
    await p.locator("select[name=scene]").selectOption({ label: "The crossing (empty)" });
    await p.locator("textarea[name=text]").fill("Tom casts off without saying goodbye.");
    await p.getByRole("button", { name: "See what will be sent" }).click();
    await p.getByRole("heading", { name: "What will be sent" }).waitFor();
    await w.shot("06-what-will-be-sent");
    await p.getByRole("button", { name: "Send", exact: true }).click();
    await w.dialog().getByText("Send story text there?").waitFor();
    expect(m.seen).toHaveLength(0);
    await w.dialog().getByRole("button", { name: "Yes, send it there" }).click();
    await p.getByRole("button", { name: "Compare with the scene" }).click();
    await p.getByRole("heading", { name: "Changes to The crossing" }).waitFor();
    expect(await p.locator("img").count()).toBe(0);
    const body = () => fs.readFileSync(sceneFile(w.lib), "utf8");
    expect(body()).not.toContain("The rope came free.");
    // A change typed into the box is shown again first, and never silently dropped.
    const text = await p.locator("textarea[name=edited]").inputValue();
    await p.getByText("Change the text first").click();
    await p.locator("textarea[name=edited]").fill(`${text}\n\nNobody waved.`);
    await p.getByRole("button", { name: "Put it into the scene" }).click();
    await p.locator("p.added", { hasText: "Nobody waved." }).waitFor();
    expect(body()).not.toContain("Nobody waved.");
    await p.getByRole("button", { name: "Put it into the scene" }).click();
    await p.getByLabel("Text of The crossing").waitFor();
    expect(body()).toContain("The rope came free.");
    expect(body()).toContain("Nobody waved.");
    expect(m.seen).toHaveLength(1);
    expect(w.wrong).toEqual([]);
  }, 60_000);

  it("copy and paste, with no connection at all", async () => {
    const w = await start(), p = w.page;
    await begin(w); await novel(w); await scene(w, "The crossing");
    await p.getByRole("link", { name: "Ask the assistant" }).click();
    await p.locator("textarea[name=text]").fill("Tom casts off without saying goodbye.");
    await p.getByRole("button", { name: "Use copy and paste instead" }).click();
    await p.getByRole("button", { name: "Copy the prompt" }).click();
    await p.getByRole("heading", { name: "Bring the answer back" }).waitFor();
    expect(await p.evaluate(() => (globalThis as any).navigator.clipboard.readText())).toContain("Tom casts off without saying goodbye.");
    await p.getByLabel("The answer", { exact: true }).fill("[[PROSE]]\nHe did not wave.\n[[END PROSE]]");
    await p.getByRole("button", { name: "Read the answer" }).click();
    await p.getByRole("button", { name: "Compare with the scene" }).click();
    await p.getByRole("button", { name: "Put it into the scene" }).click();
    expect(await p.getByLabel("Text of The crossing").inputValue()).toBe("He did not wave.");
    expect(w.wrong).toEqual([]);
  }, 60_000);

  it("every page of the example opens, in both colours, and shows no internal names", async () => {
    const w = await start(), p = w.page;
    await begin(w);
    // Making the example writes many files. It takes a few seconds, and longer on a busy computer.
    await p.getByRole("button", { name: "Explore an example" }).click({ timeout: 40_000 });
    await p.getByRole("heading", { name: "The Lamp at Gull Point" }).waitFor({ timeout: 40_000 });
    const b = "#/book/the-lamp-at-gull-point";
    const pages: [string, string][] = [["#/library", "03-library"], [`${b}/home`, "04-overview"], [`${b}/write`, "05-write"], [`${b}/story/people`, "07-people"], [`${b}/story/people/ch-edda-marsh`, "08-person"], [`${b}/story/relationships`, "09-relationships"], [`${b}/story/world`, "10-world"], [`${b}/story/facts`, "11-facts"], [`${b}/story/timeline`, "12-timeline"], [`${b}/story/plan`, "13-plan"], [`${b}/story/waiting`, "14-waiting"], [`${b}/assist`, "15-assistant"], [`${b}/review`, "16-review"], [`${b}/review/ER-0001`, "17-one-review"], [`${b}/finish`, "18-finish"], ["#/universe/the-gull-coast", "19-universe"], ["#/profile", "20-profile"], ["#/backup", "21-backup"], ["#/settings", "22-settings"], ["#/help", "23-help"]];
    for (const theme of ["light", "dark"]) {
      await p.emulateMedia({ colorScheme: theme as "light" });
      for (const [to, name] of pages) {
        await p.evaluate(() => { (globalThis as any).document.getElementById("main")?.setAttribute("data-old", "1"); });
        await p.evaluate((h) => { if ((globalThis as any).location.hash === h) (globalThis as any).dispatchEvent(new (globalThis as any).HashChangeEvent("hashchange")); else (globalThis as any).location.hash = h; }, to);
        await p.locator("#main:not([data-old])").waitFor();
        const text = await p.locator("#main").innerText();
        expect(text, to).not.toMatch(/This cannot be shown/);
        expect(text, to).not.toMatch(/\b(?:ch|sc|ft|tl|we|au|bk|pp|kn|rl)-[a-z0-9]{2,}/);
        expect(text, to).not.toMatch(/\bundefined\b|\[object|\bNaN\b|\u2014/);
        expect(await p.evaluate(() => { const m = (globalThis as any).document.getElementById("main")!; return m.scrollWidth - m.clientWidth; }), `${to} is wider than the window`).toBeLessThanOrEqual(1);
        // Every field and button has a name that a screen reader can say.
        expect(await p.evaluate(() => [...(globalThis as any).document.querySelectorAll("#main button, #main input, #main select, #main textarea")].filter((e: any) => !(e.textContent?.trim() || e.getAttribute("aria-label") || e.labels?.length)).map((e: any) => e.outerHTML.slice(0, 90))), to).toEqual([]);
        if (theme === "light" || ["03-library", "05-write", "15-assistant"].includes(name)) await w.shot(theme === "light" ? name : `${name}-dark`);
      }
    }
    expect(w.wrong).toEqual([]);
  }, 90_000);

  it("fits a narrow window", async () => {
    const w = await start({ width: 480 }), p = w.page;
    await begin(w); await novel(w); await scene(w, "One");
    expect(await p.evaluate(() => (globalThis as any).document.documentElement.scrollWidth - (globalThis as any).document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
    await w.shot("24-narrow");
    expect(w.wrong).toEqual([]);
  }, 60_000);

  it("a tab without the ticket gets nothing", async () => {
    const w = await start(), other = await browser.newContext(), p = await other.newPage();
    await p.goto(`${w.run.origin}/`);
    expect(await p.locator("h1").textContent()).toBe("Open FictionWriter from its shortcut");
    await other.close();
  }, 30_000);
});
