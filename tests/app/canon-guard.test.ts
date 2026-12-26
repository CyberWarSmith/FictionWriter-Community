/** Settled records with days before the story, and a refused record that must leave nothing behind. */
import * as fs from "node:fs";
import * as path from "node:path";
import { afterEach, expect, it } from "vitest";
import { AuthorPresence, decideProposal, propose } from "../../src/adapters/vault/authoring.js";
import { parseYaml, serialiseYaml, toPlain } from "../../src/adapters/vault/yaml.js";
import { withBook } from "./app-helpers.js";

let done: (() => Promise<void>) | null = null;
afterEach(async () => { await done?.(); done = null; });
it("a day before the story starts is kept and read back", async () => {
  const w = await withBook(); done = w.close;
  const ev = { book: w.book, day: -40, text: "The storm" };
  await w.call("story.event.settle", { ...ev, token: (await w.call("story.event", ev)).token });
  expect((await w.call("story.get", { book: w.book })).timeline).toMatchObject([{ day: -40, text: "The storm" }]);
  for (const v of ["-40", "-", "- 4", "-4a", "-0.5"]) expect(toPlain(parseYaml(serialiseYaml({ x: v })))).toEqual({ x: v });
});
it("a record that proves invalid leaves the register as it was", async () => {
  const w = await withBook(); done = w.close;
  const vault = fs.realpathSync.native(w.lib), file = path.join(vault, "books", w.book, "canon", "timeline.yaml"), was = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : null;
  const p = propose(vault, w.book, { kind: "timeline", origin: "author", record: { id: "tl-bad", storyDay: "soon", summary: "x" }, rationale: "x" });
  const who = AuthorPresence.forSyntheticTest();
  expect(() => decideProposal(vault, w.book, p.id, "accepted", who, () => new Date())).toThrow(/Nothing was changed/);
  expect(fs.existsSync(file) ? fs.readFileSync(file, "utf8") : null).toBe(was);
  const good = { book: w.book, day: 2, text: "Fine" };
  await w.call("story.event.settle", { ...good, token: (await w.call("story.event", good)).token });
  const now = fs.readFileSync(file, "utf8");
  const q = propose(vault, w.book, { kind: "timeline", origin: "author", record: { id: "tl-worse", storyDay: "later", summary: "x" }, rationale: "x" });
  expect(() => decideProposal(vault, w.book, q.id, "accepted", who, () => new Date())).toThrow();
  expect(fs.readFileSync(file, "utf8")).toBe(now);
});
