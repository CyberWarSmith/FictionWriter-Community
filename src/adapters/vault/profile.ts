/**
 * Author profiles, genre profiles and series lore. Synthetic only.
 *
 * One vault belongs to one author (.fictionwriter/vault.yaml `author`). Every preference and
 * example carries its author ID; anything whose author differs from the vault's is refused
 * (cross-contamination guard), never merged. Genre rules live apart from author preferences;
 * character-specific habits are preferences scoped to `character:<id>`, apart from general style.
 *
 * Life cycle: proposed -> approved | rejected; approved -> retired; a revision is a new entry
 * that `supersedes` the old one. Only approved entries reach a writing context. A correction is
 * stored as kind `correction` with its reason and scope; it never becomes a general rule unless
 * the author separately approves a `rule` entry. A latest draft is never an example: examples
 * are explicit files with a tier and an approval status.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { decodeStrict, splitFrontmatter, canonicalProse } from "./text.js";
import { parseYaml } from "./yaml.js";
import { asMap, checkKeys, enumStr, optStr, seqOfMaps, str, strList, FieldError } from "./records.js";
import { isReparse } from "./fsguard.js";
import { readMarker } from "./load.js";

export const PREFERENCE_KINDS = ["voice", "rhythm", "dialogue", "humour", "restraint", "gesture", "overused", "editorial", "rule", "exclusion", "correction"] as const;
export type PreferenceKind = (typeof PREFERENCE_KINDS)[number];
export type LifeStatus = "proposed" | "approved" | "rejected" | "retired";

export interface Preference { readonly id: string; readonly author: string; readonly kind: PreferenceKind; readonly scope: string; readonly text: string; readonly reason: string | null; readonly status: LifeStatus; readonly origin: string; readonly supersedes: string | null }
export interface Example { readonly id: string; readonly author: string; readonly tier: "gold" | "silver" | "bronze" | "negative"; readonly status: LifeStatus; readonly scope: string; readonly note: string | null; readonly text: string; readonly file: string }
export interface GenreRule { readonly id: string; readonly text: string }
export interface Genre { readonly id: string; readonly name: string; readonly rules: readonly GenreRule[] }
export interface LoreItem { readonly id: string; readonly kind: string; readonly summary: string; readonly visibility: "open" | "secret"; readonly knownBy: readonly string[] }
export interface Series { readonly id: string; readonly title: string; readonly lore: readonly LoreItem[] }

export interface AuthorLayer {
  readonly authorId: string;
  readonly name: string;
  readonly preferences: readonly Preference[];
  readonly examples: readonly Example[];
  readonly refused: readonly string[];
}

function readYamlFile(abs: string) {
  if (isReparse(abs)) throw new Error(`PATH_UNSAFE ${abs}`);
  return parseYaml(decodeStrict(fs.readFileSync(abs)).replace(/^\uFEFF/, ""));
}

export function loadAuthor(vault: string): AuthorLayer {
  try {
    return loadAuthorInner(vault);
  } catch (e) {
    if (e instanceof Error && "line" in e) throw new Error(`AUTHOR_PROFILE_INVALID in author/ (line ${(e as { line: number }).line}): ${e.message}`);
    throw e;
  }
}

function loadAuthorInner(vault: string): AuthorLayer {
  const marker = readMarker(vault);
  const dir = path.join(vault, "author");
  const refused: string[] = [];
  let name = marker.author;
  if (fs.existsSync(path.join(dir, "profile.yaml"))) {
    const m = asMap(readYamlFile(path.join(dir, "profile.yaml")), "profile");
    checkKeys(m, ["format", "id", "name", "note"], "profile");
    if (str(m, "id", "profile") !== marker.author) throw new FieldError(m.line, "profile.id", "does not match the vault's author; profiles are never shared");
    name = str(m, "name", "profile");
  }
  const preferences: Preference[] = [];
  const prefFile = path.join(dir, "preferences.yaml");
  if (fs.existsSync(prefFile)) {
    seqOfMaps(readYamlFile(prefFile), "preferences").forEach((m, i) => {
      const w = `preferences[${i}]`;
      checkKeys(m, ["id", "author", "kind", "scope", "text", "reason", "status", "origin", "supersedes"], w);
      const p: Preference = {
        id: str(m, "id", w), author: str(m, "author", w), kind: enumStr(m, "kind", w, PREFERENCE_KINDS), scope: str(m, "scope", w),
        text: str(m, "text", w), reason: optStr(m, "reason", w), status: enumStr(m, "status", w, ["proposed", "approved", "rejected", "retired"] as const),
        origin: str(m, "origin", w), supersedes: optStr(m, "supersedes", w),
      };
      if (p.author !== marker.author) refused.push(`preference ${p.id}: belongs to ${p.author}`);
      else preferences.push(p);
    });
  }
  const examples: Example[] = [];
  const exDir = path.join(dir, "examples");
  if (fs.existsSync(exDir) && !isReparse(exDir)) {
    for (const n of fs.readdirSync(exDir).filter((x) => x.endsWith(".md")).sort()) {
      const abs = path.join(exDir, n);
      if (isReparse(abs)) { refused.push(`example ${n}: link or junction`); continue; }
      const split = splitFrontmatter(decodeStrict(fs.readFileSync(abs)));
      let m;
      try {
        m = asMap(parseYaml(split.frontmatter, 1), "example");
      } catch (e) {
        throw new Error(`AUTHOR_PROFILE_INVALID author/examples/${n}: ${e instanceof Error ? e.message : "invalid"}`);
      }
      checkKeys(m, ["id", "author", "tier", "status", "scope", "note"], "example");
      const e: Example = {
        id: str(m, "id", "example"), author: str(m, "author", "example"), tier: enumStr(m, "tier", "example", ["gold", "silver", "bronze", "negative"] as const),
        status: enumStr(m, "status", "example", ["proposed", "approved", "rejected", "retired"] as const), scope: str(m, "scope", "example"),
        note: optStr(m, "note", "example"), text: canonicalProse(split.body).trim(), file: `author/examples/${n}`,
      };
      if (e.author !== marker.author) refused.push(`example ${e.id}: belongs to ${e.author}`);
      else examples.push(e);
    }
  }
  return { authorId: marker.author, name, preferences, examples, refused };
}

/** Preferences that may shape writing: approved, not superseded by another approved entry. */
export function activePreferences(layer: AuthorLayer, characterIds: readonly string[], contexts: readonly string[]): Preference[] {
  const superseded = new Set(layer.preferences.filter((p) => p.status === "approved" && p.supersedes).map((p) => p.supersedes!));
  return layer.preferences.filter((p) => {
    if (p.status !== "approved" || superseded.has(p.id)) return false;
    if (p.scope === "general") return true;
    if (p.scope.startsWith("character:")) return characterIds.includes(p.scope.slice(10));
    if (p.scope.startsWith("context:")) return contexts.includes(p.scope.slice(8));
    return false;
  });
}

/** Examples usable in a writing context: approved gold and silver, and approved negatives (labelled). */
export function usableExamples(layer: AuthorLayer): Example[] {
  return layer.examples.filter((e) => e.status === "approved" && e.tier !== "bronze");
}

export function loadGenre(vault: string, id: string | null): Genre | null {
  if (!id) return null;
  const abs = path.join(vault, "genre", `${id}.yaml`);
  if (!fs.existsSync(abs)) return null;
  const m = asMap(readYamlFile(abs), "genre");
  checkKeys(m, ["format", "id", "name", "rules"], "genre");
  const rules = m.entries.get("rules");
  return {
    id: str(m, "id", "genre"), name: str(m, "name", "genre"),
    rules: rules ? seqOfMaps(rules, "genre.rules").map((r, i) => { checkKeys(r, ["id", "text"], `genre.rules[${i}]`); return { id: str(r, "id", "rule"), text: str(r, "text", "rule") }; }) : [],
  };
}

export function loadSeries(vault: string, id: string | null): Series | null {
  if (!id) return null;
  const dir = path.join(vault, "series", id);
  if (!fs.existsSync(path.join(dir, "series.yaml"))) return null;
  const m = asMap(readYamlFile(path.join(dir, "series.yaml")), "series");
  checkKeys(m, ["format", "id", "title", "note"], "series");
  const lore: LoreItem[] = fs.existsSync(path.join(dir, "lore.yaml"))
    ? seqOfMaps(readYamlFile(path.join(dir, "lore.yaml")), "lore").map((x, i) => {
        const w = `lore[${i}]`;
        checkKeys(x, ["id", "kind", "summary", "visibility", "knownBy"], w);
        return { id: str(x, "id", w), kind: str(x, "kind", w), summary: str(x, "summary", w), visibility: x.entries.has("visibility") ? enumStr(x, "visibility", w, ["open", "secret"] as const) : "open", knownBy: strList(x, "knownBy", w) ?? [] };
      })
    : [];
  return { id: str(m, "id", "series"), title: str(m, "title", "series"), lore };
}
