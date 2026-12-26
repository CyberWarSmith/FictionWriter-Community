/** Helpers for the application's tests. Everything is synthetic and temporary. */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { addScene, initVault, newBlankBook } from "../../src/adapters/vault/setup.js";
import { loadBook } from "../../src/adapters/vault/load.js";
import { saveScene } from "../../src/adapters/vault/structure.js";
import { rawSha, safeWrite } from "../../src/adapters/vault/write.js";
import { serialiseYaml } from "../../src/adapters/vault/yaml.js";

const made: string[] = [];
export const clock = () => new Date("2026-12-25T09:00:00Z");
export function clean(): void { for (const d of made.splice(0)) fs.rmSync(d, { recursive: true, force: true }); }
export const PIER = "Ada counted the planks.\n\nBram said nothing.\n\nThe ferry was late.\n";
export const CAFE = "The cafe smelled of toast.\n\nAda ordered for both of them.\n\nBram let her.\n";
/** Two characters and two scenes with text, made with the engine's first book profile. */
export function written(): string {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "fw-app-")); made.push(d);
  const v = path.join(d, "vault");
  initVault(v, { authorId: "au-synth", authorName: "Synthetic Author", vaultName: "Synthetic" });
  newBlankBook(v, { slug: "ferry", title: "The Ferry", id: "bk-ferry", chapters: ["One"] }, clock);
  for (const [id, name, pronouns] of [["ada", "Ada Quill", "she/her"], ["bram", "Bram Holt", "he/him"]] as const) safeWrite(v, `books/ferry/bible/characters/${id}.md`, `---\n${serialiseYaml({ id: `ch-${id}`, name, baseline: `${name}, synthetic test character.`, pronouns })}---\n`, { kind: "absent" }, { allowed: ["books/ferry/"], op: "test", actor: "author", clock });
  for (const [id, title, day, text] of [["sc-pier", "Pier", 1, PIER], ["sc-cafe", "Cafe", 2, CAFE]] as const) {
    addScene(v, "ferry", { id, title, pov: "ch-ada", storyDay: day, purpose: "Ada and Bram argue about the ferry timetable.", chapter: 1 }, clock);
    const s = loadBook(v, "ferry").scenes.find((x) => x.id === id)!;
    saveScene(v, "ferry", id, text, rawSha(fs.readFileSync(path.join(v, s.file))), clock);
  }
  return v;
}
/** Every file of a folder with its exact bytes, so a test can show that nothing else changed. */
export function tree(dir: string, skip: RegExp = /(^|\/)\.fictionwriter\//): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (d: string) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name), r = path.relative(dir, p).split(path.sep).join("/"); if (e.isDirectory()) walk(p); else if (!skip.test(r)) out[r] = fs.readFileSync(p).toString("base64"); } };
  walk(dir);
  return out;
}
