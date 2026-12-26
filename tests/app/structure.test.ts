/** The author's own edits, the shape of a book, and the neutral engine settings. Synthetic only. */
import * as fs from "node:fs";
import * as path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { AuthorPresence, authorise } from "../../src/adapters/vault/authoring.js";
import { checkBook } from "../../src/adapters/vault/check.js";
import { listProposals } from "../../src/adapters/vault/authoring.js";
import { sceneVersions } from "../../src/adapters/vault/drafts.js";
import { loadBook } from "../../src/adapters/vault/load.js";
import * as S from "../../src/adapters/vault/structure.js";
import { rawSha } from "../../src/adapters/vault/write.js";
import { WORKFLOW_IDS, workflows, COMMON_INSTRUCTIONS } from "../../src/workflows/library.js";
import { clean, clock, PIER, tree, written } from "./helpers.js";

afterEach(clean);
const later = (min: number) => () => new Date(Date.now() + min * 60_000);
const sc = (v: string, id = "sc-pier") => loadBook(v, "ferry").scenes.find((s) => s.id === id)!;
const sha = (v: string, id = "sc-pier") => rawSha(fs.readFileSync(path.join(v, sc(v, id).file)));
const order = (v: string) => loadBook(v, "ferry").chapters.map((c) => [c.title, ...c.scenes]);

describe("the author's own edits", () => {
  it("change only that scene's text, and keep its details byte for byte", () => {
    const v = written(), before = tree(v), file = sc(v).file, head = fs.readFileSync(path.join(v, file), "utf8").split("---\n")[1];
    const r = S.saveScene(v, "ferry", "sc-pier", "A new beginning.\n\nAnd more.", sha(v), clock);
    expect(r.changed).toBe(true);
    const after = tree(v), changed = Object.keys(after).filter((k) => after[k] !== before[k]);
    expect(changed.filter((k) => !k.includes("/_fw/history/"))).toEqual([file]);
    expect(fs.readFileSync(path.join(v, file), "utf8").split("---\n")[1]).toBe(head);
    expect(sc(v).body).toBe("A new beginning.\n\nAnd more.\n");
  });
  it("are refused when the file changed somewhere else, and nothing is lost", () => {
    const v = written(), seen = sha(v), abs = path.join(v, sc(v).file);
    fs.appendFileSync(abs, "\nTyped in another editor.\n");
    const there = fs.readFileSync(abs, "utf8");
    expect(() => S.saveScene(v, "ferry", "sc-pier", "Mine.", seen, clock)).toThrow(/SCENE_CHANGED_ELSEWHERE/);
    expect(fs.readFileSync(abs, "utf8")).toBe(there);
  });
  it("keep the earlier text the first time and before a large cut, not on every save", () => {
    const v = written();
    const one = S.saveScene(v, "ferry", "sc-pier", `${PIER}\nOne more line.`, sha(v), later(0));
    expect(one.kept).not.toBeNull();
    expect(S.saveScene(v, "ferry", "sc-pier", `${PIER}\nOne more line, longer.`, sha(v), later(1)).kept).toBeNull();
    const long = `${PIER}\n${"word ".repeat(80)}`;
    expect(S.saveScene(v, "ferry", "sc-pier", long, sha(v), later(2)).kept).toBeNull();
    expect(S.saveScene(v, "ferry", "sc-pier", "Gone.", sha(v), later(3)).kept).not.toBeNull();
    const from = sceneVersions(v, "ferry", "sc-pier").filter((x) => x.from.startsWith("before EDIT")).at(-1)!.from;
    expect(S.keptText(v, "ferry", "sc-pier", from)).toContain("word word");
  });
  it("keep Windows line endings and a byte-order mark", () => {
    const v = written(), abs = path.join(v, sc(v).file);
    fs.writeFileSync(abs, `\uFEFF${fs.readFileSync(abs, "utf8").replace(/\n/g, "\r\n")}`);
    S.saveScene(v, "ferry", "sc-pier", "One.\n\nTwo.", sha(v), clock);
    expect(fs.readFileSync(abs, "utf8")).toMatch(/^\uFEFF---\r\n[\s\S]*---\r\nOne\.\r\n\r\nTwo\.\r\n$/);
  });
  it("are refused in a finished book kept for reference", () => {
    const v = written(), y = path.join(v, "books/ferry/book.yaml");
    fs.appendFileSync(y, "standing: reference\n");
    expect(() => S.saveScene(v, "ferry", "sc-pier", "x", sha(v), clock)).toThrow(/BOOK_NOT_WRITABLE/);
    expect(() => S.setSceneAside(v, "ferry", "sc-pier", clock)).toThrow(/BOOK_NOT_WRITABLE/);
  });
  it("a change to a scene's details never touches its text", () => {
    const v = written(), h = sc(v).proseHash;
    S.editSceneDetails(v, "ferry", "sc-pier", { title: "The pier: early", storyDay: 3, purpose: "Say \"no\"", cast: ["ch-ada"] }, clock);
    expect(sc(v)).toMatchObject({ title: "The pier: early", storyDay: 3, purpose: 'Say "no"', cast: ["ch-ada"], proseHash: h });
    expect(() => S.editSceneDetails(v, "ferry", "sc-pier", { pov: "ch-nobody" }, clock)).toThrow(/UNKNOWN_CHARACTER/);
  });
  it("a character's details change without losing the notes below them", () => {
    const v = written(), c = loadBook(v, "ferry").characters[0]!, abs = path.join(v, c.file);
    fs.appendFileSync(abs, "\nMy own notes.\n");
    S.editCharacter(v, "ferry", c.id, { name: "Ada Q", voice: "Dry." }, clock);
    expect(loadBook(v, "ferry").characters[0]).toMatchObject({ name: "Ada Q", voice: "Dry." });
    expect(fs.readFileSync(abs, "utf8")).toContain("My own notes.");
  });
});

describe("the shape of a book", () => {
  it("chapters and scenes can be added, renamed and moved without touching any text", () => {
    const v = written(), h = [sc(v).proseHash, sc(v, "sc-cafe").proseHash];
    expect(S.addChapter(v, "ferry", "Two: \"later\"", null, clock)).toBe(2);
    S.moveScene(v, "ferry", "sc-pier", 2, 1, clock);
    S.renameChapter(v, "ferry", 1, "Morning", clock);
    expect(order(v)).toEqual([["Morning", "sc-cafe"], ['Two: "later"', "sc-pier"]]);
    S.moveChapter(v, "ferry", 2, 1, clock);
    expect(order(v)).toEqual([['Two: "later"', "sc-pier"], ["Morning", "sc-cafe"]]);
    S.moveScene(v, "ferry", "sc-cafe", 1, 1, clock);
    expect(order(v)).toEqual([['Two: "later"', "sc-cafe", "sc-pier"], ["Morning"]]);
    S.removeEmptyChapter(v, "ferry", 2, clock);
    expect([sc(v).proseHash, sc(v, "sc-cafe").proseHash]).toEqual(h);
    expect(() => S.removeEmptyChapter(v, "ferry", 1, clock)).toThrow(/NOT_EMPTY/);
  });
  it("a scene that is set aside is kept and can come back exactly", () => {
    const v = written(), bytes = fs.readFileSync(path.join(v, sc(v).file));
    const rel = S.setSceneAside(v, "ferry", "sc-pier", clock);
    expect(fs.readFileSync(path.join(v, rel))).toEqual(bytes);
    expect(loadBook(v, "ferry").allScenes.map((s) => s.id)).toEqual(["sc-cafe"]);
    expect(S.listAside(v, "ferry")).toMatchObject([{ id: "sc-pier", title: "Pier" }]);
    S.bringSceneBack(v, "ferry", "sc-pier", 1, clock);
    expect(fs.readFileSync(path.join(v, sc(v).file))).toEqual(bytes);
    expect(order(v)).toEqual([["One", "sc-cafe", "sc-pier"]]);
  });
});

describe("the engine without anyone's personal settings", () => {
  const dash = (v: string) => { const c = checkBook(v, "ferry"); return [...c.core, ...c.adapter].filter((f) => f.code === "EM_DASH").length; };
  it("does not forbid a dash unless the book uses the profile that does", () => {
    const v = written(), y = path.join(v, "books/ferry/book.yaml");
    S.saveScene(v, "ferry", "sc-pier", "She paused \u2014 then went.", sha(v), clock);
    expect(dash(v)).toBeGreaterThan(0);
    fs.writeFileSync(y, fs.readFileSync(y, "utf8").replace("profile: romance-0.1", "profile: fiction-1"));
    expect(dash(v)).toBe(0);
  });
  it("records a confirmation in the window as that, and only with the token that was issued", () => {
    expect(AuthorPresence.fromAppConfirmation("a".repeat(24), "a".repeat(24)).method).toBe("author-app");
    expect(() => AuthorPresence.fromAppConfirmation("b".repeat(24), "a".repeat(24))).toThrow(/MISMATCH/);
    expect(() => AuthorPresence.fromAppConfirmation("", "")).toThrow(/MISMATCH/);
  });
  it("a library that takes instructions only from the author still refuses an assistant's account of them", () => {
    const v = written();
    fs.appendFileSync(path.join(v, ".fictionwriter/vault.yaml"), "scopePolicy: terminal-only\n");
    const ask = (recordedBy: "author-app" | "assistant-transcribed") => authorise(v, "ferry", { scenes: ["sc-pier"], mode: "directed", instruction: "Rewrite this scene, please.", replaceExisting: true, recordedBy });
    expect(() => ask("assistant-transcribed")).toThrow(/SCOPE_TERMINAL_ONLY/);
    expect(ask("author-app")[0]!.recordedBy).toBe("author-app");
    expect(listProposals(loadBook(v, "ferry"))).toEqual([]);
  });
});

describe("the workflow library", () => {
  it("has every workflow, complete, and names no provider, person or story", () => {
    const all = workflows();
    expect([...all.keys()]).toEqual([...WORKFLOW_IDS]);
    const text = [...all.values()].map((w) => JSON.stringify(w)).join("\n") + COMMON_INSTRUCTIONS;
    expect(text).not.toMatch(/claude|anthropic|openai|chatgpt|gemini|ollama|obsidian|notion\b|\u2014/i);
  });
  it("offers no way to write scene after scene without the author", () => {
    expect(workflows().get("directed-drafting")!.sections.Permission).toMatch(/one scene and one saving/);
    expect(COMMON_INSTRUCTIONS).toMatch(/Do not go on to another scene/);
  });
});
