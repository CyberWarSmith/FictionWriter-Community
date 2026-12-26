/**
 * The program's own settings, kept apart from the author's writing in the Windows app-data folder.
 * No key, no story text and no conversation is ever kept here.
 */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { randomBytes } from "node:crypto";
import { PROVIDER_IDS, type Connection } from "../ai/types.js";

export interface Settings {
  readonly format: 1;
  readonly theme: "auto" | "light" | "dark";
  readonly textSize: number;
  readonly libraries: readonly string[];
  readonly current: string | null;
  readonly connections: readonly Connection[];
  readonly active: string | null;
  /** Connections whose destination the author has agreed to send story text to: id -> the exact address. */
  readonly agreed: Readonly<Record<string, string>>;
  /** What the service said about the chosen model, so that the limits still hold after a restart. */
  readonly known: Readonly<Record<string, Known>>;
}
export interface Known { readonly model: string; readonly contextTokens: number | null; readonly maxOutputTokens: number | null; readonly runsRemotely: boolean }
export const EMPTY: Settings = { format: 1, theme: "auto", textSize: 18, libraries: [], current: null, connections: [], active: null, agreed: {}, known: {} };

export function appDataDir(env: NodeJS.ProcessEnv = process.env): string {
  return env["FICTIONWRITER_DATA"] ? path.resolve(env["FICTIONWRITER_DATA"]) : path.join(env["LOCALAPPDATA"] ?? path.join(os.homedir(), ".local", "share"), "FictionWriter");
}

const str = (x: unknown, d: string | null = null) => (typeof x === "string" ? x : d);
const num = (x: unknown) => (typeof x === "number" && x > 0 ? x : null);
export function readSettings(dir: string): { settings: Settings; problem: string | null } {
  const f = path.join(dir, "settings.json");
  if (!fs.existsSync(f)) return { settings: EMPTY, problem: null };
  try {
    const j = JSON.parse(fs.readFileSync(f, "utf8")) as Record<string, unknown>;
    if (j["format"] !== 1) return { settings: EMPTY, problem: "The settings were saved by a newer version of FictionWriter. They have been left alone, and default settings are in use." };
    const conns = (Array.isArray(j["connections"]) ? j["connections"] : []).filter((c: Record<string, unknown>) => c && (PROVIDER_IDS as readonly unknown[]).includes(c["provider"]) && typeof c["id"] === "string" && typeof c["baseUrl"] === "string")
      .map((c: Record<string, unknown>): Connection => ({ id: c["id"] as string, provider: c["provider"] as Connection["provider"], label: str(c["label"], "Connection")!, baseUrl: c["baseUrl"] as string, model: str(c["model"]), contextTokens: typeof c["contextTokens"] === "number" ? c["contextTokens"] : null, maxOutputTokens: typeof c["maxOutputTokens"] === "number" ? c["maxOutputTokens"] : null }));
    const active = str(j["active"]);
    return { settings: {
      format: 1, theme: j["theme"] === "light" || j["theme"] === "dark" ? j["theme"] : "auto", textSize: typeof j["textSize"] === "number" ? Math.min(28, Math.max(14, j["textSize"])) : 18,
      libraries: (Array.isArray(j["libraries"]) ? j["libraries"] : []).filter((x): x is string => typeof x === "string"), current: str(j["current"]),
      connections: conns, active: conns.some((c) => c.id === active) ? active : null,
      agreed: Object.fromEntries(Object.entries((j["agreed"] ?? {}) as object).filter((e): e is [string, string] => typeof e[1] === "string")),
      known: Object.fromEntries(Object.entries((j["known"] ?? {}) as Record<string, Record<string, unknown>>).filter(([, k]) => k && typeof k["model"] === "string").map(([id, k]): [string, Known] => [id, { model: k["model"] as string, contextTokens: num(k["contextTokens"]), maxOutputTokens: num(k["maxOutputTokens"]), runsRemotely: k["runsRemotely"] === true }])),
    }, problem: null };
  } catch { return { settings: EMPTY, problem: "The settings file could not be read, so default settings are in use. Your writing is not affected." }; }
}
export function writeSettings(dir: string, s: Settings): void {
  fs.mkdirSync(dir, { recursive: true });
  const f = path.join(dir, "settings.json");
  if (fs.existsSync(f)) { const old = readSettings(dir); if (old.problem) fs.renameSync(f, `${f}.kept-${Date.now()}`); }
  const tmp = `${f}.${randomBytes(4).toString("hex")}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(s, null, 1)}\n`, { flag: "wx" });
  fs.renameSync(tmp, f);
}
