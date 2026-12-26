/**
 * Loads one book from a FW-VAULT-1 vault into an adapter model, derives what B-lite says the
 * author should not have to type, and compiles the result into the unchanged v1 engine
 * envelope.
 *
 * Read-only: this module never writes.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { finding, sortFindings, type AdapterFinding } from "./findings.js";
import { inventory, isReparse, type InventoryFile } from "./fsguard.js";
import { decodeStrict, EncodingError, splitFrontmatter, proseHash, proseHash2, recordHash, canonicalProse, forbiddenMarkup } from "./text.js";
import { parseYaml, toPlain, YamlError, type YamlMap } from "./yaml.js";
import { asMap, checkKeys, enumStr, FieldError, int, optInt, optStr, seqOfMaps, str, strList, strMap } from "./records.js";
import type { Envelope, Fact, Handoff, Relationship, Scene, State, Character, Claim } from "../../core/model.js";

export interface VaultMarker {
  readonly format: "fw-vault-1";
  readonly author: string;
  readonly name: string;
  /**
   * Who may record a drafting instruction. "transcribed-allowed" (default): the assistant
   * may record the author's words from conversation (marked assistant-transcribed).
   * "terminal-only": only an instruction typed in the author's own terminal creates a scope.
   */
  readonly scopePolicy: "transcribed-allowed" | "terminal-only";
}

export interface VScene {
  readonly id: string;
  readonly file: string;
  readonly title: string | null;
  readonly pov: string;
  readonly storyDay: number;
  readonly purpose: string;
  readonly cast: readonly string[] | null;
  readonly requires: readonly string[];
  readonly claims: readonly Claim[];
  readonly learns: readonly string[];
  readonly handoff: Handoff | null;
  readonly body: string;
  readonly bodyFirstLine: number;
  /** Current scene version: FWCANON-2 (`fwc2:`). */
  readonly proseHash: string;
  /** The same body under FWCANON-1 (`fwc1:`), for approvals recorded under that rule. */
  readonly proseHashV1: string;
  readonly metaHash: string;
}

export interface VCharacter extends Character {
  readonly file: string;
  readonly aliases: readonly string[];
  readonly voice: string | null;
  /** What anyone who has met the character would know. Optional. */
  readonly public: string | null;
  /** e.g. "she/her". Used only to attribute pronoun-tagged dialogue when unambiguous in a scene. */
  readonly pronouns: string | null;
  readonly hash: string;
}

export interface VFact extends Fact {
  readonly visibility: "open" | "secret";
  readonly disclosedIn: string | null;
  readonly match: string | null;
  readonly line: number;
}

export interface VRelationship extends Relationship {
  readonly views: Readonly<Record<string, string>>;
  readonly line: number;
}

export interface VTimelineEvent { readonly id: string; readonly storyDay: number; readonly scene: string | null; readonly summary: string; readonly knownBy: readonly string[]; readonly line: number }
export interface VThread { readonly id: string; readonly kind: "thread" | "setup" | "motif"; readonly summary: string; readonly setupIn: string | null; readonly payoffIn: string | null; readonly status: "open" | "resolved"; readonly phrase: string | null; readonly line: number }
export interface VLocation { readonly id: string; readonly name: string; readonly summary: string; readonly line: number }

export interface Chapter { readonly number: number; readonly title: string | null; readonly scenes: readonly string[] }

export interface VBook {
  readonly root: string; // absolute book folder
  readonly rel: string; // vault-relative book folder
  readonly id: string;
  readonly title: string;
  readonly series: string | null;
  readonly genre: string | null;
  /** "unspecified" is the author's recorded choice; "missing" means nobody has said. */
  readonly genreState: "set" | "unspecified" | "missing";
  /** A "reference" book is finished and never written to; a "previous-draft" is evidence only, never canon. Null: an ordinary working book. */
  readonly standing: "reference" | "previous-draft" | null;
  /** "fiction-1" carries no house style of its own; "romance-0.1" is the first profile, with its punctuation rule. */
  readonly profile: "romance-0.1" | "fiction-1";
  readonly revision: number;
  readonly chapters: readonly Chapter[];
  readonly retired: readonly string[];
  /** Scenes in reading order (only listed, uniquely identified scenes with a file). */
  readonly scenes: readonly VScene[];
  /** Every scene file found, including unlisted and duplicate ones. */
  readonly allScenes: readonly VScene[];
  readonly characters: readonly VCharacter[];
  readonly facts: readonly VFact[];
  readonly explicitStates: readonly (State & { line: number })[];
  readonly relationships: readonly VRelationship[];
  readonly timeline: readonly VTimelineEvent[];
  readonly threads: readonly VThread[];
  readonly locations: readonly VLocation[];
  readonly registerHashes: Readonly<Record<string, string>>;
  readonly bookHash: string; // hash of book.yaml record
  readonly findings: readonly AdapterFinding[];
}

/** The value of `genre` in book.yaml when the author has decided not to give one. */
export const GENRE_UNSPECIFIED = "unspecified";

const SCENE_KEYS = ["id", "title", "pov", "cast", "storyDay", "purpose", "requires", "claims", "learns", "handoff", "note", "tags", "aliases"];
const CHARACTER_KEYS = ["id", "name", "baseline", "aliases", "source", "voice", "tags", "public", "pronouns"];

export function readMarker(vaultRoot: string): VaultMarker {
  const file = path.join(vaultRoot, ".fictionwriter", "vault.yaml");
  if (!fs.existsSync(file) || isReparse(file)) throw new Error("VAULT_INVALID: .fictionwriter/vault.yaml not found");
  const map = asMap(parseYaml(decodeStrict(fs.readFileSync(file))), "vault");
  checkKeys(map, ["format", "author", "name", "scopePolicy"], "vault");
  if (str(map, "format", "vault") !== "fw-vault-1") throw new Error("VAULT_INVALID: format must be fw-vault-1");
  const policy = optStr(map, "scopePolicy", "vault") ?? "transcribed-allowed";
  if (policy !== "transcribed-allowed" && policy !== "terminal-only") throw new Error("VAULT_INVALID: scopePolicy must be transcribed-allowed or terminal-only");
  return { format: "fw-vault-1", author: str(map, "author", "vault"), name: str(map, "name", "vault"), scopePolicy: policy };
}

export function listBooks(vaultRoot: string): { slug: string; id: string; title: string }[] {
  const dir = path.join(vaultRoot, "books");
  if (!fs.existsSync(dir)) return [];
  const out: { slug: string; id: string; title: string }[] = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
    if (!e.isDirectory() || isReparse(path.join(dir, e.name))) continue;
    const by = path.join(dir, e.name, "book.yaml");
    if (!fs.existsSync(by)) continue;
    try {
      const m = asMap(parseYaml(decodeStrict(fs.readFileSync(by))), "book");
      out.push({ slug: e.name, id: str(m, "id", "book"), title: str(m, "title", "book") });
    } catch {
      out.push({ slug: e.name, id: "(invalid book.yaml)", title: "(invalid book.yaml)" });
    }
  }
  return out;
}

interface Ctx {
  readonly vaultRoot: string;
  readonly findings: AdapterFinding[];
}

function readText(ctx: Ctx, f: InventoryFile): string | null {
  try {
    return decodeStrict(fs.readFileSync(f.abs));
  } catch (e) {
    if (e instanceof EncodingError) ctx.findings.push(finding("ENCODING_INVALID", f.rel, "not valid UTF-8"));
    else ctx.findings.push(finding("PATH_UNSAFE", f.rel, "could not be read"));
    return null;
  }
}

function report(ctx: Ctx, file: string, e: unknown, sceneId: string | null = null): void {
  if (e instanceof YamlError) ctx.findings.push(finding(e.code, file, e.reason, { line: e.line, sceneId }));
  else if (e instanceof FieldError) ctx.findings.push(finding("FIELD_INVALID", file, `${e.field}: ${e.reason}`, { line: e.line, sceneId }));
  else if (e instanceof Error && e.message === "FRONTMATTER_UNCLOSED") ctx.findings.push(finding("FRONTMATTER_MISSING", file, "frontmatter opened but never closed", { sceneId }));
  else throw e;
}

function readHandoff(m: YamlMap, where: string): Handoff {
  checkKeys(m, ["id", "status", "location", "entry", "exit", "boundaries", "payoff", "resume"], where);
  return {
    id: str(m, "id", where),
    status: enumStr(m, "status", where, ["pending", "supplied", "reconciled"] as const),
    location: str(m, "location", where),
    entry: str(m, "entry", where),
    exit: str(m, "exit", where),
    boundaries: str(m, "boundaries", where),
    payoff: str(m, "payoff", where),
    resume: str(m, "resume", where),
  };
}

export function readScene(ctx: Ctx, f: InventoryFile, text: string): VScene | null {
  let split;
  try {
    split = splitFrontmatter(text);
  } catch (e) {
    report(ctx, f.rel, e);
    return null;
  }
  if (!split.hasFrontmatter) {
    ctx.findings.push(finding("FRONTMATTER_MISSING", f.rel, "scene file needs a frontmatter block with at least id, pov, storyDay and purpose"));
    return null;
  }
  try {
    const node = parseYaml(split.frontmatter, 1);
    const m = asMap(node, "scene");
    checkKeys(m, SCENE_KEYS, "scene");
    const where = "scene";
    const claimsNode = m.entries.get("claims");
    const claims: Claim[] = claimsNode && !(claimsNode.kind === "scalar" && claimsNode.empty)
      ? seqOfMaps(claimsNode, "scene.claims").map((c, i) => {
          checkKeys(c, ["factId", "value"], `scene.claims[${i}]`);
          return { factId: str(c, "factId", `scene.claims[${i}]`), value: str(c, "value", `scene.claims[${i}]`) };
        })
      : [];
    const ho = m.entries.get("handoff");
    const plain = toPlain(node) as Record<string, unknown>;
    // Presentation-only and editor keys do not affect the approval metaHash.
    const { title: _t, note: _n, tags: _g, aliases: _a, ...metaForHash } = plain;
    return {
      id: str(m, "id", where),
      file: f.rel,
      title: optStr(m, "title", where),
      pov: str(m, "pov", where),
      storyDay: int(m, "storyDay", where),
      purpose: str(m, "purpose", where),
      cast: strList(m, "cast", where),
      requires: strList(m, "requires", where) ?? [],
      claims,
      learns: strList(m, "learns", where) ?? [],
      handoff: ho ? readHandoff(asMap(ho, "scene.handoff"), "scene.handoff") : null,
      body: split.body,
      bodyFirstLine: split.bodyFirstLine,
      proseHash: proseHash2(split.body),
      proseHashV1: proseHash(split.body),
      metaHash: recordHash(metaForHash),
    };
  } catch (e) {
    report(ctx, f.rel, e);
    return null;
  }
}

function readCharacter(ctx: Ctx, f: InventoryFile, text: string): VCharacter | null {
  try {
    const split = splitFrontmatter(text);
    if (!split.hasFrontmatter) {
      ctx.findings.push(finding("FRONTMATTER_MISSING", f.rel, "character file needs id, name and baseline"));
      return null;
    }
    const node = parseYaml(split.frontmatter, 1);
    const m = asMap(node, "character");
    checkKeys(m, CHARACTER_KEYS, "character");
    const { tags: _g, ...forHash } = toPlain(node) as Record<string, unknown>;
    return {
      id: str(m, "id", "character"),
      name: str(m, "name", "character"),
      baseline: str(m, "baseline", "character"),
      source: optStr(m, "source", "character") ?? f.rel,
      aliases: strList(m, "aliases", "character") ?? [],
      voice: optStr(m, "voice", "character"),
      public: optStr(m, "public", "character"),
      pronouns: optStr(m, "pronouns", "character"),
      file: f.rel,
      hash: recordHash(forHash),
    };
  } catch (e) {
    report(ctx, f.rel, e);
    return null;
  }
}

function readRegister<T>(ctx: Ctx, bookAbs: string, rel: string, name: string, each: (m: YamlMap, where: string) => T, hashes: Record<string, string>): T[] {
  const abs = path.join(bookAbs, "canon", `${name}.yaml`);
  if (!fs.existsSync(abs)) {
    hashes[name] = recordHash([]);
    return [];
  }
  const fileRel = `${rel}/canon/${name}.yaml`;
  if (isReparse(abs)) {
    ctx.findings.push(finding("PATH_UNSAFE", fileRel, "register is a link or junction"));
    return [];
  }
  let text: string;
  try {
    text = decodeStrict(fs.readFileSync(abs));
  } catch {
    ctx.findings.push(finding("ENCODING_INVALID", fileRel, "not valid UTF-8"));
    return [];
  }
  try {
    const node = parseYaml(text.replace(/^\uFEFF/, ""));
    hashes[name] = recordHash(toPlain(node));
    return seqOfMaps(node, name).map((m, i) => each(m, `${name}[${i}]`));
  } catch (e) {
    report(ctx, fileRel, e);
    return [];
  }
}

export function loadBook(vaultRoot: string, slug: string): VBook {
  const ctx: Ctx = { vaultRoot, findings: [] };
  const rel = `books/${slug}`;
  const bookAbs = path.join(vaultRoot, "books", slug);
  const inv = inventory(vaultRoot, `books/${slug}`);
  ctx.findings.push(...inv.findings);

  // book.yaml
  let id = slug, title = slug, series: string | null = null, genre: string | null = null, revision = 1;
  let standing: VBook["standing"] = null;
  let profile: VBook["profile"] = "romance-0.1";
  let genreState: VBook["genreState"] = "missing";
  let chapters: Chapter[] = [];
  let retired: string[] = [];
  let bookHash = "";
  const bookFile = inv.files.find((f) => f.rel === `${rel}/book.yaml`);
  if (!bookFile) ctx.findings.push(finding("BOOK_INVALID", `${rel}/book.yaml`, "missing"));
  else {
    const t = readText(ctx, bookFile);
    if (t !== null) {
      try {
        const node = parseYaml(t.replace(/^\uFEFF/, ""));
        const m = asMap(node, "book");
        checkKeys(m, ["format", "id", "title", "series", "profile", "revision", "order", "retired", "genre", "standing"], "book");
        standing = m.entries.has("standing") ? enumStr(m, "standing", "book", ["reference", "previous-draft"] as const) : null;
        if (str(m, "format", "book") !== "fw-book-1") throw new FieldError(m.line, "book.format", "must be fw-book-1");
        profile = enumStr(m, "profile", "book", ["romance-0.1", "fiction-1"] as const);
        id = str(m, "id", "book");
        title = str(m, "title", "book");
        series = optStr(m, "series", "book");
        genre = optStr(m, "genre", "book");
        genreState = genre === null ? "missing" : genre === GENRE_UNSPECIFIED ? "unspecified" : "set";
        if (genreState === "unspecified") genre = null;
        revision = optInt(m, "revision", "book") ?? 1;
        const orderNode = m.entries.get("order");
        if (!orderNode) throw new FieldError(m.line, "book.order", "required");
        chapters = seqOfMaps(orderNode, "book.order").map((c, i) => {
          checkKeys(c, ["title", "scenes"], `book.order[${i}]`);
          return { number: i + 1, title: optStr(c, "title", `book.order[${i}]`), scenes: strList(c, "scenes", `book.order[${i}]`) ?? [] };
        });
        retired = strList(m, "retired", "book") ?? [];
        bookHash = recordHash(toPlain(node));
      } catch (e) {
        report(ctx, bookFile.rel, e);
      }
    }
  }

  // scenes
  const allScenes: VScene[] = [];
  for (const f of inv.files.filter((x) => x.rel.startsWith(`${rel}/scenes/`) && x.rel.endsWith(".md"))) {
    const t = readText(ctx, f);
    if (t === null) continue;
    const s = readScene(ctx, f, t);
    if (s) allScenes.push(s);
  }
  for (const f of inv.files.filter((x) => x.rel.startsWith(`${rel}/scenes/`) && x.rel.endsWith(".yaml"))) {
    ctx.findings.push(finding("FILE_TYPE_UNSUPPORTED", f.rel, "scenes are Markdown files"));
  }
  const byId = new Map<string, VScene[]>();
  for (const s of allScenes) byId.set(s.id, [...(byId.get(s.id) ?? []), s]);
  for (const [sid, list] of byId) {
    if (list.length > 1) for (const s of list) ctx.findings.push(finding("SCENE_ID_DUPLICATE", s.file, `scene ID ${sid} is also used by ${list.filter((o) => o !== s).map((o) => o.file).join(", ")}`, { sceneId: sid }));
    if (retired.includes(sid)) for (const s of list) ctx.findings.push(finding("ID_RETIRED", s.file, `scene ID ${sid} is retired`, { sceneId: sid }));
  }
  const listed = chapters.flatMap((c) => c.scenes);
  const listedCount = new Map<string, number>();
  for (const sid of listed) listedCount.set(sid, (listedCount.get(sid) ?? 0) + 1);
  for (const [sid, n] of listedCount) if (n > 1) ctx.findings.push(finding("SCENE_ID_DUPLICATE", `${rel}/book.yaml`, `reading order lists ${sid} ${n} times`, { sceneId: sid }));
  const scenes: VScene[] = [];
  for (const sid of listed) {
    const list = byId.get(sid);
    if (!list) ctx.findings.push(finding("SCENE_MISSING", `${rel}/book.yaml`, `reading order lists ${sid} but no scene file has that ID`, { sceneId: sid }));
    else if (list.length === 1 && listedCount.get(sid) === 1) scenes.push(list[0]!);
  }
  for (const s of allScenes) if (!listedCount.has(s.id)) ctx.findings.push(finding("SCENE_UNLISTED", s.file, `scene ${s.id} is not in book.yaml order`, { sceneId: s.id }));
  for (const s of scenes) {
    for (const m of forbiddenMarkup(s.body)) ctx.findings.push(finding("BODY_MARKUP", s.file, `${m.kind} in prose`, { line: s.bodyFirstLine + m.line - 1, sceneId: s.id }));
    if (s.handoff?.status === "pending") ctx.findings.push(finding("AUTHOR_REQUIRED_OPEN", s.file, `handoff ${s.handoff.id} is pending`, { sceneId: s.id }));
  }

  // characters
  const characters: VCharacter[] = [];
  for (const f of inv.files.filter((x) => x.rel.startsWith(`${rel}/bible/characters/`) && x.rel.endsWith(".md"))) {
    const t = readText(ctx, f);
    if (t === null) continue;
    const c = readCharacter(ctx, f, t);
    if (c) characters.push(c);
  }
  characters.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

  // registers
  const hashes: Record<string, string> = {};
  const facts = readRegister(ctx, bookAbs, rel, "facts", (m, w): VFact => {
    checkKeys(m, ["id", "subject", "key", "value", "source", "status", "fromScene", "visibility", "disclosedIn", "match", "note"], w);
    return {
      id: str(m, "id", w), subject: str(m, "subject", w), key: str(m, "key", w), value: str(m, "value", w),
      source: str(m, "source", w), status: enumStr(m, "status", w, ["locked", "proposed"] as const), fromScene: str(m, "fromScene", w),
      visibility: m.entries.has("visibility") ? enumStr(m, "visibility", w, ["open", "secret"] as const) : "open",
      disclosedIn: optStr(m, "disclosedIn", w), match: optStr(m, "match", w), line: m.line,
    };
  }, hashes);
  const explicitStates = readRegister(ctx, bookAbs, rel, "states", (m, w) => {
    checkKeys(m, ["characterId", "fromScene", "condition", "knows", "note"], w);
    return { characterId: str(m, "characterId", w), fromScene: str(m, "fromScene", w), condition: str(m, "condition", w), knows: strList(m, "knows", w) ?? [], line: m.line };
  }, hashes);
  const relationships = readRegister(ctx, bookAbs, rel, "relationships", (m, w): VRelationship => {
    checkKeys(m, ["id", "members", "fromScene", "courtship", "trust", "views", "note"], w);
    const members = strList(m, "members", w) ?? [];
    if (members.length !== 2) throw new FieldError(m.line, `${w}.members`, "must list exactly two characters");
    return { id: str(m, "id", w), members, fromScene: str(m, "fromScene", w), courtship: str(m, "courtship", w), trust: str(m, "trust", w), views: strMap(m, "views", w) ?? {}, line: m.line };
  }, hashes);
  const timeline = readRegister(ctx, bookAbs, rel, "timeline", (m, w): VTimelineEvent => {
    checkKeys(m, ["id", "storyDay", "scene", "summary", "knownBy"], w);
    return { id: str(m, "id", w), storyDay: int(m, "storyDay", w), scene: optStr(m, "scene", w), summary: str(m, "summary", w), knownBy: strList(m, "knownBy", w) ?? [], line: m.line };
  }, hashes);
  const threads = readRegister(ctx, bookAbs, rel, "threads", (m, w): VThread => {
    checkKeys(m, ["id", "kind", "summary", "setupIn", "payoffIn", "status", "phrase"], w);
    return { id: str(m, "id", w), kind: enumStr(m, "kind", w, ["thread", "setup", "motif"] as const), summary: str(m, "summary", w), setupIn: optStr(m, "setupIn", w), payoffIn: optStr(m, "payoffIn", w), status: m.entries.has("status") ? enumStr(m, "status", w, ["open", "resolved"] as const) : "open", phrase: optStr(m, "phrase", w), line: m.line };
  }, hashes);
  const locations = readRegister(ctx, bookAbs, rel, "locations", (m, w): VLocation => {
    checkKeys(m, ["id", "name", "summary"], w);
    return { id: str(m, "id", w), name: str(m, "name", w), summary: str(m, "summary", w), line: m.line };
  }, hashes);

  // record-level duplicate IDs and references
  const regFile = (n: string) => `${rel}/canon/${n}.yaml`;
  const dupCheck = (items: readonly { id: string; line?: number }[], file: string) => {
    const seen = new Set<string>();
    for (const it of items) {
      if (seen.has(it.id)) ctx.findings.push(finding("RECORD_ID_DUPLICATE", file, `ID ${it.id} used twice`, { line: it.line ?? null }));
      seen.add(it.id);
    }
  };
  dupCheck(facts, regFile("facts"));
  dupCheck(timeline, regFile("timeline"));
  dupCheck(threads, regFile("threads"));
  dupCheck(locations, regFile("locations"));
  const charIds = new Set(characters.map((c) => c.id));
  const charSeen = new Map<string, string>();
  for (const c of characters) {
    const prior = charSeen.get(c.id);
    if (prior !== undefined) ctx.findings.push(finding("RECORD_ID_DUPLICATE", c.file, `character ID ${c.id} also used by ${prior}`));
    charSeen.set(c.id, c.file);
  }
  const sceneIds = new Set(allScenes.map((s) => s.id));
  const factIds = new Set(facts.map((f) => f.id));
  const ref = (ok: boolean, file: string, what: string, line: number | null = null, sceneId: string | null = null) => {
    if (!ok) ctx.findings.push(finding("REFERENCE_BROKEN", file, what, { line, sceneId }));
  };
  for (const s of allScenes) {
    ref(charIds.has(s.pov), s.file, `pov ${s.pov} is not a known character`, null, s.id);
    for (const c of s.cast ?? []) ref(charIds.has(c), s.file, `cast ${c} is not a known character`, null, s.id);
    for (const r of s.requires) ref(sceneIds.has(r), s.file, `requires ${r}: no such scene`, null, s.id);
    for (const l of s.learns) ref(factIds.has(l), s.file, `learns ${l}: no such fact`, null, s.id);
    for (const c of s.claims) ref(factIds.has(c.factId), s.file, `claims ${c.factId}: no such fact`, null, s.id);
  }
  for (const f of facts) {
    ref(sceneIds.has(f.fromScene), regFile("facts"), `${f.id}.fromScene ${f.fromScene}: no such scene`, f.line);
    if (f.disclosedIn) ref(sceneIds.has(f.disclosedIn), regFile("facts"), `${f.id}.disclosedIn ${f.disclosedIn}: no such scene`, f.line);
  }
  for (const r of relationships) for (const v of Object.keys(r.views)) ref(r.members.includes(v), regFile("relationships"), `${r.id}.views ${v} is not a member`, r.line);
  for (const t of threads) {
    if (t.setupIn) ref(sceneIds.has(t.setupIn), regFile("threads"), `${t.id}.setupIn ${t.setupIn}: no such scene`, t.line);
    if (t.payoffIn) ref(sceneIds.has(t.payoffIn), regFile("threads"), `${t.id}.payoffIn ${t.payoffIn}: no such scene`, t.line);
  }
  for (const e of timeline) {
    if (e.scene) ref(sceneIds.has(e.scene), regFile("timeline"), `${e.id}.scene ${e.scene}: no such scene`, e.line);
    for (const k of e.knownBy) ref(charIds.has(k), regFile("timeline"), `${e.id}.knownBy ${k}: not a character`, e.line);
  }

  return {
    root: bookAbs, rel, id, title, series, genre, genreState, standing, profile, revision, chapters, retired, scenes, allScenes, characters, facts,
    explicitStates, relationships, timeline, threads, locations, registerHashes: hashes, bookHash, findings: sortFindings(ctx.findings),
  };
}

// ---------------------------------------------------------------------------
// Derivations (B-lite): what the author does not type.

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Characters named (by full name, first name or alias, whole word) in a scene's prose. */
export function namedIn(book: VBook, body: string): string[] {
  const out: string[] = [];
  for (const c of book.characters) {
    const names = new Set([c.name, c.name.split(/\s+/)[0]!, ...c.aliases].filter((n) => n.length >= 2));
    if ([...names].some((n) => new RegExp(`(?<![\\p{L}\\p{N}])${escapeRe(n)}(?![\\p{L}\\p{N}])`, "u").test(body))) out.push(c.id);
  }
  return out;
}

export interface Derived {
  readonly cast: ReadonlyMap<string, { cast: readonly string[]; derived: boolean }>;
  readonly states: readonly State[];
  readonly claims: ReadonlyMap<string, readonly Claim[]>;
  readonly requires: ReadonlyMap<string, readonly string[]>;
}

export function derive(book: VBook): Derived {
  const cast = new Map<string, { cast: readonly string[]; derived: boolean }>();
  const claims = new Map<string, Claim[]>();
  const requires = new Map<string, string[]>();
  const sceneIndex = new Map(book.scenes.map((s, i) => [s.id, i]));
  for (const s of book.scenes) {
    if (s.cast) cast.set(s.id, { cast: s.cast.includes(s.pov) ? s.cast : [s.pov, ...s.cast], derived: false });
    else {
      const named = namedIn(book, s.body).filter((c) => c !== s.pov);
      cast.set(s.id, { cast: [s.pov, ...named], derived: true });
    }
    // Derived claims: a locked fact with a declared `match` text that appears in the prose.
    const cl = [...s.claims];
    for (const f of book.facts) {
      if (f.status !== "locked" || !f.match || cl.some((c) => c.factId === f.id)) continue;
      if (canonicalProse(s.body).toLowerCase().includes(f.match.toLowerCase())) cl.push({ factId: f.id, value: f.value });
    }
    claims.set(s.id, cl);
    // Derived dependencies: a scene that states a fact relies on the scene that establishes it.
    const req = [...s.requires];
    for (const c of cl) {
      const f = book.facts.find((x) => x.id === c.factId);
      if (f && f.source !== s.id && sceneIndex.has(f.source) && !req.includes(f.source)) req.push(f.source);
    }
    requires.set(s.id, req);
  }
  // Derived knowledge: cumulative per character in reading order; explicit rows win on condition.
  const states: State[] = [];
  const known = new Map<string, Set<string>>();
  const condition = new Map<string, string>();
  for (const s of book.scenes) {
    const touched = new Set<string>();
    for (const st of book.explicitStates.filter((x) => x.fromScene === s.id)) {
      const k = known.get(st.characterId) ?? new Set<string>();
      for (const f of st.knows) k.add(f);
      known.set(st.characterId, k);
      condition.set(st.characterId, st.condition);
      touched.add(st.characterId);
    }
    if (s.learns.length > 0) {
      const k = known.get(s.pov) ?? new Set<string>();
      for (const f of s.learns) k.add(f);
      known.set(s.pov, k);
      touched.add(s.pov);
    }
    for (const c of [...touched].sort()) {
      states.push({ characterId: c, fromScene: s.id, condition: condition.get(c) ?? "not recorded (derived from learns)", knows: [...(known.get(c) ?? [])].sort() });
    }
  }
  // Explicit rows for scenes not in the reading order still reach the engine so it can report them.
  for (const st of book.explicitStates) if (!sceneIndex.has(st.fromScene)) states.push({ characterId: st.characterId, fromScene: st.fromScene, condition: st.condition, knows: st.knows });
  return { cast, states, claims, requires };
}

// ---------------------------------------------------------------------------
// Compilation to the unchanged v1 envelope.

export interface SourceEntry { readonly file: string; readonly lineOffset: number; readonly sceneId: string | null }

export interface Compiled {
  readonly envelope: Envelope;
  /** JSON Pointer prefix (e.g. /book/scenes/2) to source file. */
  readonly sourceMap: ReadonlyMap<string, SourceEntry>;
  readonly derived: Derived;
}

/** Text given to the engine: FWCANON-1 prose without leading or trailing blank lines. */
export function engineText(body: string): { text: string; leadingLines: number } {
  const canon = canonicalProse(body);
  const lead = /^(?:[ \t]*\n)*/.exec(canon)![0];
  const leadingLines = (lead.match(/\n/g) ?? []).length;
  return { text: canon.slice(lead.length).replace(/\s+$/, ""), leadingLines };
}

export function compile(book: VBook): Compiled {
  const d = derive(book);
  const sourceMap = new Map<string, SourceEntry>();
  const chapterOf = new Map<string, number>();
  for (const c of book.chapters) for (const s of c.scenes) chapterOf.set(s, c.number);
  const scenes: Scene[] = book.scenes.map((s, i) => {
    const { text, leadingLines } = engineText(s.body);
    sourceMap.set(`/book/scenes/${i}`, { file: s.file, lineOffset: s.bodyFirstLine - 1 + leadingLines, sceneId: s.id });
    return {
      id: s.id, chapter: chapterOf.get(s.id) ?? 1, sequence: i + 1, storyDay: s.storyDay, purpose: s.purpose, pov: s.pov,
      cast: d.cast.get(s.id)?.cast ?? [s.pov], requires: d.requires.get(s.id) ?? [], claims: d.claims.get(s.id) ?? [],
      text, handoff: s.handoff,
    };
  });
  book.characters.forEach((c, i) => sourceMap.set(`/book/characters/${i}`, { file: c.file, lineOffset: 0, sceneId: null }));
  book.facts.forEach((_, i) => sourceMap.set(`/book/facts/${i}`, { file: `${book.rel}/canon/facts.yaml`, lineOffset: 0, sceneId: null }));
  book.relationships.forEach((_, i) => sourceMap.set(`/book/relationships/${i}`, { file: `${book.rel}/canon/relationships.yaml`, lineOffset: 0, sceneId: null }));
  d.states.forEach((st, i) => sourceMap.set(`/book/states/${i}`, { file: `${book.rel}/canon/states.yaml (or scene learns)`, lineOffset: 0, sceneId: st.fromScene }));
  const envelope: Envelope = {
    contract: 1,
    operation: "validate_scene",
    book: {
      schemaVersion: 1, profile: "romance-0.1", id: book.id, title: book.title, revision: book.revision,
      characters: book.characters.map((c) => ({ id: c.id, name: c.name, source: c.source, baseline: c.baseline })),
      states: d.states,
      relationships: book.relationships.map((r) => ({ id: r.id, members: r.members, fromScene: r.fromScene, courtship: r.courtship, trust: r.trust })),
      facts: book.facts.map((f) => ({ id: f.id, subject: f.subject, key: f.key, value: f.value, source: f.source, status: f.status, fromScene: f.fromScene })),
      scenes,
      approval: null,
    },
  };
  return { envelope, sourceMap, derived: d };
}

export function locate(compiled: Compiled, pointer: string): SourceEntry | null {
  const m = /^(\/book\/[a-z]+\/\d+)/.exec(pointer);
  return m ? compiled.sourceMap.get(m[1]!) ?? null : null;
}
