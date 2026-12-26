/**
 * Bringing existing material into a series. Deterministic; no model; no network.
 *
 * The program never contacts anything. It reads files the author has, or responses that were saved from a
 * read-only connection. Everything read is data: links are not followed and nothing in it is an instruction.
 *
 * Each source gets its own folder, series/<id>/sources/SRC-nnnn/:
 *   original.<ext>   the exact bytes that were read, compared byte for byte after writing. Never changed again.
 *   working.md       a plain Markdown copy made from it for reading and checking.
 *   source.yaml      where it came from, checksums, counts, what was not kept, and how complete it is. Written
 *                    last: a folder without it is unfinished and is ignored.
 *
 * Two different claims are kept apart:
 *   exact bytes      true of original.<ext> and the file or saved response it was made from. For Notion that is
 *                    the response, NOT Notion's own stored form, which is never seen.
 *   reconciled       the visible characters of the working copy are the same, in the same order, as those of the
 *                    original once markup is taken away. A difference is reported and counts as incomplete.
 *
 * COMPLETE   everything the source says it holds was retrieved, and the copy reconciles.
 * PARTIAL    something is known to be missing or doubtful; the reasons are listed. Not used to make a book.
 * UNAVAILABLE  the source could not be read (for example, no permission). Never reported as empty.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { inventory, isReparse } from "./fsguard.js";
import { canonicalProse, decodeStrict, paragraphs, splitFrontmatter } from "./text.js";
import { rawSha, safeWrite } from "./write.js";
import { parseYaml, serialiseYaml, toPlain, type Plain } from "./yaml.js";
import { countWords } from "./align.js";
import { listBooks, loadBook } from "./load.js";
import { loadUniverse, seriesDir } from "./universe.js";

export const SOURCE_FORMAT = "fw-source-1";
export const ROLES = ["manuscript", "previous-draft", "outline", "canon", "character", "relationship", "timeline", "editorial", "planning", "other"] as const;
export type Role = (typeof ROLES)[number];
export const KINDS = ["notion-page", "notion-blocks", "notion-export", "markdown", "text", "fictionwriter"] as const;
export type Kind = (typeof KINDS)[number];
export type Completeness = "COMPLETE" | "PARTIAL" | "UNAVAILABLE";

export interface Converted {
  readonly kind: Kind; readonly identity: string; readonly title: string; readonly working: string; readonly completeness: Completeness;
  readonly problems: readonly string[]; readonly notes: readonly string[]; readonly children: readonly { readonly id: string; readonly title: string; readonly type: string }[]; readonly parent: string | null;
  readonly modified: string | null; readonly properties: Readonly<Record<string, string>>; readonly method: string;
}

// ---------- converting ----------

const pageId = (s: string): string | null => /([0-9a-f]{32})(?![0-9a-f])/i.exec(s.replace(/-(?=[0-9a-f]{4})/gi, ""))?.[1]?.toLowerCase() ?? null;
const attr = (tag: string, name: string): string | null => new RegExp(`\\b${name}="([^"]*)"`).exec(tag)?.[1] ?? null;
const unentity = (t: string) => t.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, "&");
const TAG = /<\/?[a-zA-Z][a-zA-Z0-9_-]*(?:\s[^<>]*)?\/?>/g;
/** Containers whose own look is not kept, but whose text and children are. */
const UNWRAP = new Set(["callout", "columns", "column", "tabs", "tab", "synced-block", "synced-block-reference", "toggle", "quote", "p", "ul", "ol", "li", "h1", "h2", "h3", "h4", "span", "todo", "colgroup", "col", "table", "tr", "td", "th", "br", "b", "i", "s", "u", "content", "equation"]);
const MEDIA = new Set(["image", "file", "pdf", "audio", "video", "embed", "bookmark", "external_object_instance", "link-preview"]);

const CODE = /^(`{3,})[^\n]*\n[\s\S]*?\n\1[ \t]*$/gm;
/** Notion Markdown with its tags taken away and its entities read, except inside code, where both are ordinary text. */
function untagged(src: string): string {
  let out = "", at = 0;
  for (const m of src.matchAll(CODE)) { out += unentity(src.slice(at, m.index).replace(TAG, "")) + m[0]; at = m.index + m[0].length; }
  return out + unentity(src.slice(at).replace(TAG, ""));
}
/** Letters, digits and punctuation only, in order, with Markdown marks, escapes and spacing taken away. */
export function visible(text: string): string {
  return text.replace(/\\([\\`*_{}[\]()#+\-.!|<>$~"'^=:&])/g, "$1").replace(/[\s*_#>`~|\\-]+/g, "");
}

function fromNotionMarkdown(src: string): { working: string; problems: string[]; notes: string[]; children: { id: string; title: string; type: string }[] } {
  const problems: string[] = [], children: { id: string; title: string; type: string }[] = [];
  const count = new Map<string, number>();
  const seen = (k: string) => count.set(k, (count.get(k) ?? 0) + 1);
  const code: string[] = [];
  // Code is literal: it is set aside, so that nothing inside it is taken for markup.
  let t = src.replace(CODE, (m) => { seen("code block kept as written"); code.push(m); return `\u0000${code.length - 1}\u0000`; });
  t = t.replace(/<(page|database|folder)\b([^>]*)>([\s\S]*?)<\/\1>/g, (_m, type: string, a: string, title: string) => {
    children.push({ id: pageId(attr(a, "url") ?? "") ?? "", title: unentity(title.replace(TAG, "")).trim(), type });
    return `[Subpage kept separately: ${title.trim()}]`;
  });
  t = t.replace(/<mention\b([^>]*?)\/>/g, (_m, a: string) => { seen("mention without a name"); return `[mention: ${attr(a, "url") ?? "unknown"}]`; });
  t = t.replace(/<mention\b[^>]*>([\s\S]*?)<\/mention>/g, (_m, l: string) => { seen("mention kept as its name"); return l; });
  t = t.replace(/<date\b([^>]*?)\/>/g, (_m, a: string) => { seen("date kept as plain text"); return [attr(a, "start"), attr(a, "start-time"), attr(a, "end") ? `to ${attr(a, "end")}` : null].filter(Boolean).join(" "); });
  if (/discussion-urls="/.test(t)) { seen("passage with a comment (comments are not in this copy)"); }
  t = t.replace(TAG, (tag) => {
    const name = /^<\/?([a-zA-Z][\w-]*)/.exec(tag)![1]!.toLowerCase();
    const closing = tag.startsWith("</");
    if (name === "b") return "**"; if (name === "i") return "*"; if (name === "s") return "~~";
    if (name === "br") return "\n";
    if (name === "p" && tag.endsWith("/>")) { seen("empty paragraph"); return ""; }
    if (MEDIA.has(name)) { if (!closing) { seen(`${name} not retrieved`); } return closing ? "]" : tag.endsWith("/>") ? `[${name}]` : `[${name}: `; }
    if (UNWRAP.has(name)) {
      if (!closing && ["callout", "columns", "toggle", "synced-block", "synced-block-reference", "table", "tabs", "equation", "u"].includes(name)) seen(`${name === "u" ? "underlining" : name} kept as plain text`);
      if (/^h[1-4]$/.test(name)) return closing ? "\n" : `\n${"#".repeat(Number(name[1]))} `;
      if (name === "td" || name === "th") return closing ? " | " : "";
      if (name === "li") return closing ? "\n" : "- ";
      return "";
    }
    if (!closing) { seen(`unsupported ${name}`); problems.push(`it holds a "${name}" that cannot be read; its place is marked`); }
    return closing ? "" : `[unsupported: ${name}]`;
  });
  // A trailing backslash is a line break; other escapes only protect characters that mean nothing here.
  t = t.replace(/\\$/gm, "").replace(/\\([<>|$"'\[\]()!.:&^=~{}+-])/g, "$1").replace(/^[ \t]+(?=\S)(?![-*+] |\d+\. )/gm, "");
  t = unentity(t).replace(/\u0000(\d+)\u0000/g, (_m, i: string) => code[Number(i)]!);
  return { working: `${canonicalProse(t).replace(/\n{3,}/g, "\n\n").trim()}\n`, problems, notes: [...count].map(([k, n]) => `${k}: ${n}`), children };
}

type Json = null | boolean | number | string | Json[] | { [k: string]: Json };
const obj = (x: Json | undefined): x is { [k: string]: Json } => typeof x === "object" && x !== null && !Array.isArray(x);
const get = (x: Json | undefined, ...k: string[]): Json | undefined => k.reduce<Json | undefined>((v, n) => (obj(v) ? v[n] : undefined), x);
const text = (x: Json | undefined): string => (typeof x === "string" ? x : "");

const REFUSED = /object_not_found|restricted_resource|unauthorized|forbidden|could not be found|no access|permission/i;
function unavailable(kind: Kind, identity: string, why: string): Converted {
  return { kind, identity, title: "(could not be read)", working: "", completeness: "UNAVAILABLE", problems: [`the source refused or did not answer: ${why}. This does not mean it is empty`], notes: [], children: [], parent: null, modified: null, properties: {}, method: "none" };
}

/** A saved answer from the read-only Notion connection: one page as Notion's own Markdown, with its properties. */
function notionPage(j: { [k: string]: Json }, hint: string): Converted {
  const raw = text(j["text"]);
  const id = pageId(text(j["url"])) ?? pageId(/<page url="([^"]*)"/.exec(raw)?.[1] ?? "") ?? pageId(hint);
  const identity = `notion:${id ?? hint}`;
  const open = raw.indexOf("<content>"), close = raw.lastIndexOf("</content>");
  const blank = /<blank-page>|<empty-page/.test(raw);
  if (!raw || (open < 0 && !blank)) return unavailable("notion-page", identity, text(j["message"]) || "no page content in the answer");
  const problems: string[] = [];
  if (open >= 0 && close < open) problems.push("the answer stops before the end of the page");
  if (j["truncated"] === true || /<truncated|content truncated/i.test(raw.slice(close < 0 ? 0 : close))) problems.push("Notion says that the page was cut short");
  const missing = Number(j["unknown_block_count"] ?? 0);
  if (missing > 0) problems.push(`Notion left out ${missing} block(s) that this connection cannot read`);
  const c = fromNotionMarkdown(open < 0 ? "" : raw.slice(open + 9, close < open ? undefined : close).replace(/^\n|\n$/g, ""));
  const props: Record<string, string> = {};
  const pj = /<properties>\s*([\s\S]*?)\s*<\/properties>/.exec(raw)?.[1];
  if (pj) try { const p = JSON.parse(pj) as Json; if (obj(p)) for (const [k, v] of Object.entries(p)) props[k] = typeof v === "string" ? v : JSON.stringify(v); } catch { problems.push("its properties could not be read"); }
  return { kind: "notion-page", identity, title: text(j["title"]) || props["title"] || "Untitled", working: c.working, completeness: problems.length + c.problems.length ? "PARTIAL" : "COMPLETE", problems: [...problems, ...c.problems], notes: [...c.notes, ...(c.working.trim() ? [] : ["the page was read and has no text"])], children: c.children, parent: pageId(/<parent-[a-z-]+ url="([^"]*)"/.exec(raw)?.[1] ?? ""), modified: text(j["page_last_edited_at"]) || null, properties: props, method: "notion-markdown-1" };
}

/** Saved answers from Notion's block interface: { page, lists: { "<block id>": [answer, answer, ...] } }, or one answer. */
function notionBlocks(j: { [k: string]: Json }, hint: string): Converted {
  const lists = new Map<string, Json[]>();
  const page = get(j, "page");
  const top = (text(get(page, "id")) || text(j["id"]) || hint).replace(/-/g, "");
  if (obj(j["lists"])) for (const [k, v] of Object.entries(j["lists"])) lists.set(k.replace(/-/g, ""), Array.isArray(v) ? v : [v]);
  else lists.set(top, [j]);
  const identity = `notion:${pageId(top) ?? top}`;
  const problems: string[] = [], seenIds = new Set<string>(), children: { id: string; title: string; type: string }[] = [], notes = new Map<string, number>();
  const note = (k: string) => notes.set(k, (notes.get(k) ?? 0) + 1);
  const rich = (x: Json | undefined): string => (Array.isArray(x) ? x : []).map((r) => {
    const s = text(get(r, "plain_text")), a = get(r, "annotations");
    if (get(r, "type") === "mention") note("mention kept as its name");
    if (!s.trim()) return s;
    const [, l, m, z] = /^(\s*)([\s\S]*?)(\s*)$/.exec(s)!;
    const w = `${get(a, "bold") === true ? "**" : ""}${get(a, "italic") === true ? "*" : ""}${get(a, "strikethrough") === true ? "~~" : ""}`;
    if (get(a, "underline") === true) note("underlining kept as plain text");
    return `${l}${w}${m}${[...w].reverse().join("")}${z}`;
  }).join("");
  const walk = (id: string, depth: number): string[] => {
    const answers = lists.get(id.replace(/-/g, ""));
    if (!answers) { problems.push("a block says it has contents, but they were not retrieved"); return [`[missing contents]`]; }
    const out: string[] = [];
    answers.forEach((a, i) => {
      if (get(a, "object") === "error") { problems.push(`part of the page was refused (${text(get(a, "code")) || "error"})`); out.push("[missing contents]"); return; }
      if (get(a, "has_more") === true && i === answers.length - 1) problems.push("the page has more blocks than were retrieved");
      const res = get(a, "results");
      for (const b of Array.isArray(res) ? res : []) {
        const bid = text(get(b, "id")).replace(/-/g, "");
        if (bid && seenIds.has(bid)) { problems.push("the same block was delivered twice; the second copy was left out"); continue; }
        seenIds.add(bid);
        const type = text(get(b, "type")), v = get(b, type), t = rich(get(v, "rich_text")), pad = "  ".repeat(depth);
        const known: Record<string, () => string> = {
          paragraph: () => t, heading_1: () => `# ${t}`, heading_2: () => `## ${t}`, heading_3: () => `### ${t}`, heading_4: () => `#### ${t}`, quote: () => `> ${t.replace(/\n/g, "\n> ")}`,
          bulleted_list_item: () => `${pad}- ${t}`, numbered_list_item: () => `${pad}1. ${t}`, to_do: () => `${pad}- [${get(v, "checked") === true ? "x" : " "}] ${t}`, divider: () => "---",
          callout: () => { note("callout kept as plain text"); return t; }, toggle: () => { note("toggle kept as plain text"); return t; }, code: () => `\`\`\`\n${t}\n\`\`\``,
          table: () => "", column_list: () => "", column: () => "", synced_block: () => "", table_row: () => `| ${(Array.isArray(get(v, "cells")) ? (get(v, "cells") as Json[]) : []).map(rich).join(" | ")} |`,
          child_page: () => { children.push({ id: bid, title: text(get(v, "title")), type: "page" }); return `[Subpage kept separately: ${text(get(v, "title"))}]`; },
          child_database: () => { children.push({ id: bid, title: text(get(v, "title")), type: "database" }); return `[Subpage kept separately: ${text(get(v, "title"))}]`; },
        };
        const isChild = type === "child_page" || type === "child_database";
        if (["image", "file", "pdf", "video", "audio", "embed", "bookmark"].includes(type)) { note(`${type} not retrieved`); out.push(`[${type}${rich(get(v, "caption")) ? `: ${rich(get(v, "caption"))}` : ""}]`); } else if (known[type]) { const s = known[type]!(); if (s) out.push(s); } else { problems.push(`it holds a "${type || "nameless"}" block that cannot be read; its place is marked`); out.push(`[unsupported: ${type || "block"}]`); }
        if (get(b, "has_children") === true && !isChild) out.push(...walk(bid, type.endsWith("_item") || type === "to_do" ? depth + 1 : depth));
      }
    });
    return out;
  };
  const err = get(j, "object") === "error" ? j : obj(page) && get(page, "object") === "error" ? page : null;
  if (err) return unavailable("notion-blocks", identity, text(get(err, "code")) || text(get(err, "message")) || "error");
  const body = walk(top, 0);
  const props: Record<string, string> = {};
  let title = "";
  const pp = get(page, "properties");
  if (obj(pp)) for (const [k, v] of Object.entries(pp)) { const ty = text(get(v, "type")); const val = get(v, ty); props[k] = ty === "title" || ty === "rich_text" ? rich(val) : obj(val) && typeof val["name"] === "string" ? val["name"] : JSON.stringify(val ?? null); if (ty === "title") title = props[k]!; if (get(v, "has_more") === true) problems.push(`the property "${k}" was not retrieved in full`); }
  return { kind: "notion-blocks", identity, title: title || "Untitled", working: `${body.join("\n\n").trim()}\n`, completeness: problems.length ? "PARTIAL" : "COMPLETE", problems: [...new Set(problems)], notes: [...[...notes].map(([k, n]) => `${k}: ${n}`), ...(body.length ? [] : ["the page was read and has no text"])], children, parent: pageId(JSON.stringify(get(page, "parent") ?? "")), modified: text(get(page, "last_edited_time")) || null, properties: props, method: "notion-blocks-1" };
}

function decodeFile(bytes: Uint8Array): { text: string; note: string | null } {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return { text: new TextDecoder("utf-16le", { fatal: true }).decode(bytes), note: "stored as UTF-16; the working copy is UTF-8" };
  return { text: decodeStrict(bytes), note: null };
}

/** Turns one file into a working copy and an honest account of it. `name` is the file's name, never a path. */
export function convert(name: string, bytes: Uint8Array): Converted {
  const ext = path.extname(name).toLowerCase();
  const d = decodeFile(bytes);
  const base = name.slice(0, name.length - ext.length);
  if (ext === ".json") {
    let j: Json;
    try { j = JSON.parse(d.text) as Json; } catch { throw new Error(`IMPORT_UNREADABLE: ${name} is not complete JSON; it may have been cut short while it was saved`); }
    if (Array.isArray(j) && j.length && obj(j[0]) && typeof j[0]["text"] === "string") { try { j = JSON.parse(j[0]["text"]) as Json; } catch { /* an ordinary list; refused below */ } }
    if (!obj(j)) throw new Error(`IMPORT_UNREADABLE: ${name} is not a saved Notion answer`);
    if (obj(j["lists"]) || Array.isArray(j["results"]) || j["object"] === "error") return reconcileText(d.text, notionBlocks(j, base), true);
    if (typeof j["text"] === "string") return reconcileText(j["text"], notionPage(j, base));
    if (REFUSED.test(d.text)) return unavailable("notion-page", `notion:${pageId(base) ?? base}`, text(j["message"]) || text(j["error"]) || "refused");
    throw new Error(`IMPORT_UNREADABLE: ${name} is not a saved Notion answer`);
  }
  if (ext !== ".md" && ext !== ".markdown" && ext !== ".txt") throw new Error(`IMPORT_UNSUPPORTED: ${name}. Supported: .md, .txt, and saved Notion answers (.json). Unzip an export first`);
  const src = canonicalProse(d.text);
  const nl = [...(d.note ? [d.note] : []), ...(d.text.includes("\r") ? ["line endings changed to the usual form in the working copy"] : [])];
  const common = { problems: [] as string[], children: [] as Converted["children"], parent: null, modified: null, completeness: "COMPLETE" as const };
  if (ext === ".txt") {
    const lines = src.split("\n");
    const spaced = lines.some((l, i) => !l.trim() && i > 0 && i < lines.length - 1);
    const body = spaced ? src : lines.filter((l) => l.trim()).join("\n\n");
    return reconcileText(src, { ...common, kind: "text", identity: `file:${name}`, title: base, working: `${body.trim()}\n`, notes: [...nl, ...(spaced ? [] : ["each line was taken as a paragraph, because there are no blank lines"])], properties: {}, method: "plain-text-1" });
  }
  let split: ReturnType<typeof splitFrontmatter> | null = null;
  try { split = splitFrontmatter(src); } catch { /* an opening rule that is not frontmatter: ordinary text */ }
  // Text that merely starts and later continues with a rule is not details at the top.
  if (split?.hasFrontmatter && !/^[\w -]+:/m.test(split.frontmatter)) split = null;
  if (split?.hasFrontmatter) {
    let m: Record<string, Plain> | null = null;
    try { const p = toPlain(parseYaml(split.frontmatter)); if (typeof p === "object" && !Array.isArray(p)) m = p as Record<string, Plain>; } catch { /* another program's frontmatter; kept in the original and reported */ }
    const props = Object.fromEntries(Object.entries(m ?? {}).map(([k, v]) => [k, typeof v === "string" ? v : JSON.stringify(v)]));
    if (m && typeof m["id"] === "string" && /^sc-/.test(m["id"])) return reconcileText(split.body, { ...common, kind: "fictionwriter", identity: `scene:${m["id"]}`, title: props["title"] ?? m["id"], working: `${split.body.trim()}\n`, notes: nl, properties: props, method: "fictionwriter-1" });
    return reconcileText(split.body, { ...common, kind: "markdown", identity: `file:${name}`, title: props["title"] ?? base, working: `${split.body.trim()}\n`, notes: [...nl, m ? "details at the top of the file kept as properties" : "details at the top of the file could not be read; they are only in the original"], properties: props, method: "markdown-1" });
  }
  const nid = /\s([0-9a-f]{32})$/i.exec(base)?.[1]?.toLowerCase();
  if (nid) {
    const c = fromNotionMarkdown(src);
    const links = [...src.matchAll(/\[([^\]]+)\]\(([^)]+?([0-9a-f]{32})\.(?:md|csv))\)/gi)].map((m) => ({ id: m[3]!.toLowerCase(), title: m[1]!, type: m[2]!.endsWith("csv") ? "database" : "page" }));
    const title = /^# (.+)$/m.exec(src)?.[1] ?? base.replace(/\s[0-9a-f]{32}$/i, "");
    return reconcileText(src, { ...common, kind: "notion-export", identity: `notion:${nid}`, title, working: c.working, completeness: c.problems.length ? "PARTIAL" : "COMPLETE", problems: c.problems, notes: [...nl, ...c.notes, "an export does not say whether comments or unsupported blocks were left out"], children: links, properties: {}, method: "notion-export-1" });
  }
  return reconcileText(src, { ...common, kind: "markdown", identity: `file:${name}`, title: /^# (.+)$/m.exec(src)?.[1] ?? base, working: `${src.trim()}\n`, notes: nl, properties: {}, method: "markdown-1" });
}

/** Compares what can be read in the original with what can be read in the working copy. */
export function reconcileText(original: string, c: Converted, blocks = false): Converted {
  if (c.completeness === "UNAVAILABLE") return c;
  const strip = (t: string) => t.replace(/\[(?:Subpage kept separately: |unsupported: [\w-]*|missing contents|mention: [^\]]*|(?:image|file|pdf|audio|video|embed|bookmark|external_object_instance|link-preview)(?:: )?)/g, "").replace(/[\[\]]/g, "");
  let want: string;
  if (blocks) {
    // Every piece of text anywhere in the answer, in order, found without using the converter's own reading.
    const parts: string[] = [];
    const dig = (x: Json): void => { if (Array.isArray(x)) x.forEach(dig); else if (obj(x)) for (const [k, v] of Object.entries(x)) { if (k === "properties") continue; if (k === "plain_text" && typeof v === "string") parts.push(v); else dig(v); } };
    dig(JSON.parse(original) as Json);
    const have = visible(strip(c.working));
    const lost = parts.filter((p) => !have.includes(visible(p.replace(/[\[\]]/g, "")))).length;
    return lost && !c.problems.length ? { ...c, completeness: "PARTIAL", problems: [`${lost} piece(s) of text in the answer are not in the working copy`] } : c;
  }
  const open = original.indexOf("<content>"), close = original.lastIndexOf("</content>");
  want = c.kind === "notion-page" ? original.slice(open + 9, close < open ? undefined : close) : original;
  want = want.replace(/<mention\b[^>]*?\/>/g, "").replace(/<date\b([^>]*?)\/>/g, (_m, a: string) => [attr(a, "start"), attr(a, "start-time"), attr(a, "end") ? `to ${attr(a, "end")}` : null].filter(Boolean).join(" "));
  if (c.kind.startsWith("notion")) want = untagged(want);
  const a = visible(want.replace(/[\[\]]/g, "")), b = visible(strip(c.working));
  if (a === b) return c;
  let i = 0; while (i < a.length && a[i] === b[i]) i++;
  return { ...c, completeness: "PARTIAL", problems: [...c.problems, `the working copy differs from the original after ${i} of ${a.length} visible characters`] };
}

// ---------- keeping ----------

export interface Source {
  readonly id: string; readonly kind: Kind; readonly role: Role; readonly identity: string; readonly title: string; readonly version: number; readonly replaces: string | null;
  readonly location: string; readonly retrievedAt: string; readonly modifiedAt: string | null; readonly original: string; readonly originalSha: string; readonly workingSha: string;
  readonly bytes: number; readonly words: number; readonly method: string; readonly completeness: Completeness; readonly problems: readonly string[]; readonly notes: readonly string[];
  readonly parent: string | null; readonly children: readonly { readonly id: string; readonly title: string; readonly type: string }[]; readonly properties: Readonly<Record<string, string>>; readonly damaged: boolean;
}
const sourcesDir = (vault: string, series: string) => path.join(seriesDir(vault, series), "sources");
const str = (r: Record<string, Plain>, k: string) => (typeof r[k] === "string" ? (r[k] as string) : "");
const list = (r: Record<string, Plain>, k: string) => (Array.isArray(r[k]) ? (r[k] as Plain[]) : []);

export function listSources(vault: string, series: string): Source[] {
  const dir = sourcesDir(vault, series);
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).filter((n) => /^SRC-\d{4}$/.test(n) && fs.existsSync(path.join(dir, n, "source.yaml"))).sort().map((id) => {
    const r = toPlain(parseYaml(decodeStrict(fs.readFileSync(path.join(dir, id, "source.yaml"))))) as Record<string, Plain>;
    const sha = (f: string) => { const p = path.join(dir, id, f); return fs.existsSync(p) && !isReparse(p) ? rawSha(fs.readFileSync(p)) : ""; };
    return {
      id, kind: str(r, "kind") as Kind, role: str(r, "role") as Role, identity: str(r, "identity"), title: str(r, "title"), version: Number(str(r, "version")), replaces: str(r, "replaces") || null, location: str(r, "location"),
      retrievedAt: str(r, "retrievedAt"), modifiedAt: str(r, "modifiedAt") || null, original: str(r, "original"), originalSha: str(r, "originalSha"), workingSha: str(r, "workingSha"), bytes: Number(str(r, "bytes")), words: Number(str(r, "words")), method: str(r, "method"),
      completeness: str(r, "completeness") as Completeness, problems: list(r, "problems").map(String), notes: list(r, "notes").map(String), parent: str(r, "parent") || null,
      children: list(r, "children").map((c) => { const m = c as Record<string, string>; return { id: m["id"] ?? "", title: m["title"] ?? "", type: m["type"] ?? "" }; }),
      properties: Object.fromEntries(list(r, "properties").map((c) => { const m = c as Record<string, string>; return [m["name"] ?? "", m["value"] ?? ""]; })),
      damaged: sha(str(r, "original")) !== str(r, "originalSha") || sha("working.md") !== str(r, "workingSha"),
    };
  });
}
export function sourceText(vault: string, series: string, id: string): string {
  const s = listSources(vault, series).find((x) => x.id === id);
  if (!s) throw new Error(`SOURCE_UNKNOWN: ${id}`);
  if (s.damaged) throw new Error(`SOURCE_DAMAGED: ${id} no longer matches its record; it is not used`);
  return decodeStrict(fs.readFileSync(path.join(sourcesDir(vault, series), id, "working.md")));
}

export interface Imported { readonly source: Source; readonly result: "new" | "unchanged" | "new-version"; readonly sameTextAs: readonly string[] }

/** Keeps one file as a source. Importing the same thing again changes nothing; a changed one becomes a new version beside the old. */
export function importSource(vault: string, series: string, file: string, o: { role: Role; clock: () => Date; location?: string; interruptAfter?: "original" }): Imported {
  loadUniverse(vault, series);
  if (!ROLES.includes(o.role)) throw new Error(`USAGE: --role is one of ${ROLES.join(", ")}`);
  const abs = path.resolve(file);
  if (!fs.existsSync(abs) || !fs.statSync(abs).isFile() || isReparse(abs)) throw new Error("IMPORT_NOT_A_FILE: name one ordinary file");
  const bytes = fs.readFileSync(abs);
  const sha = rawSha(bytes);
  const c = convert(path.basename(abs), bytes);
  const have = listSources(vault, series);
  const same = have.filter((s) => s.identity === c.identity).sort((a, b) => a.version - b.version);
  const last = same.at(-1);
  const details = (p: Readonly<Record<string, string>>, title: string) => JSON.stringify([title, ...Object.entries(p).sort(([a], [b]) => (a < b ? -1 : 1))]);
  const match = [last].find((s): s is Source => !!s && s.workingSha === rawSha(c.working) && s.role === o.role && s.completeness === c.completeness && !s.damaged && details(s.properties, s.title) === details(c.properties, c.title) && (s.originalSha === sha || c.kind.startsWith("notion")));
  if (match) return { source: match, result: "unchanged", sameTextAs: [] };
  const dir = sourcesDir(vault, series);
  const used = fs.existsSync(dir) ? fs.readdirSync(dir).map((n) => /^SRC-(\d{4})$/.exec(n)?.[1]).filter(Boolean).map(Number) : [];
  const id = `SRC-${String((used.length ? Math.max(...used) : 0) + 1).padStart(4, "0")}`;
  const own = path.join(dir, id);
  for (let p = own; p !== path.resolve(vault) && p !== path.dirname(p); p = path.dirname(p)) if (fs.existsSync(p) && isReparse(p)) throw new Error("PATH_UNSAFE: the sources folder is reached through a link");
  fs.mkdirSync(own, { recursive: true });
  const name = `original${path.extname(abs).toLowerCase()}`;
  fs.writeFileSync(path.join(own, name), bytes, { flag: "wx" });
  if (!fs.readFileSync(path.join(own, name)).equals(bytes)) throw new Error("IMPORT_NOT_KEPT: the copy did not arrive intact; nothing was recorded");
  if (o.interruptAfter === "original") throw new Error("SIMULATED_INTERRUPTION");
  const w = { allowed: [`series/${series}/sources/${id}/`], op: `import ${id}`, actor: "engine" as const, clock: o.clock };
  safeWrite(vault, `series/${series}/sources/${id}/working.md`, c.working, { kind: "absent" }, w);
  safeWrite(vault, `series/${series}/sources/${id}/source.yaml`, serialiseYaml({
    format: SOURCE_FORMAT, id, kind: c.kind, role: o.role, identity: c.identity, title: c.title, version: String((last?.version ?? 0) + 1), ...(last ? { replaces: last.id } : {}),
    location: o.location ?? abs, retrievedAt: o.clock().toISOString(), ...(c.modified ? { modifiedAt: c.modified } : {}), original: name, originalSha: sha, workingSha: rawSha(c.working), bytes: String(bytes.length), words: String(countWords(c.working)), method: c.method,
    completeness: c.completeness, problems: [...c.problems], notes: [...c.notes], ...(c.parent ? { parent: c.parent } : {}), children: c.children.map((x) => ({ ...x })), properties: Object.entries(c.properties).map(([k, v]) => ({ name: k, value: v })),
  }), { kind: "absent" }, w);
  const source = listSources(vault, series).find((s) => s.id === id)!;
  return { source, result: last ? "new-version" : "new", sameTextAs: c.working.trim() ? have.filter((s) => s.identity !== c.identity && s.workingSha === source.workingSha).map((s) => s.id) : [] };
}

/** Every source, what is missing, and pages named by a source that nobody has imported. */
export function sourceReport(vault: string, series: string): { sources: Source[]; missing: { from: string; id: string; title: string; type: string }[]; unfinished: string[]; derived: Record<string, string[]> } {
  const sources = listSources(vault, series);
  const have = new Set(sources.map((s) => s.identity));
  const latest = sources.filter((s) => !sources.some((x) => x.replaces === s.id));
  const dir = sourcesDir(vault, series);
  const unfinished = fs.existsSync(dir) ? fs.readdirSync(dir).filter((n) => /^SRC-/.test(n) && !sources.some((s) => s.id === n)) : [];
  const u = loadUniverse(vault, series);
  const derived: Record<string, string[]> = {};
  for (const r of [...u.characters.flatMap((c) => [...c.names, ...c.entries]), ...u.ties, ...u.truths, ...u.knowledge, ...u.decisions]) if (r.source) (derived[r.source] ??= []).push(r.id);
  for (const b of listBooks(vault)) { const m = /^# Made from (SRC-\d{4}) of ([a-z0-9-]+)\./m.exec(decodeStrict(fs.readFileSync(path.join(vault, "books", b.slug, "book.yaml")))); if (m && m[2] === series) (derived[m[1]!] ??= []).push(`book ${b.slug}`); }
  return { sources, missing: latest.flatMap((s) => s.children.filter((c) => !have.has(`notion:${c.id}`)).map((c) => ({ from: s.id, ...c }))), unfinished, derived };
}

// ---------- a manuscript becomes a book ----------

export interface PlannedScene { readonly id: string; readonly body: string; readonly words: number }
export interface Split { readonly chapters: readonly { readonly title: string | null; readonly scenes: readonly PlannedScene[] }[]; readonly notes: readonly string[]; readonly problems: readonly string[] }
const DIVIDER = /^\s*(?:(?:\*\s*){3,}|(?:-\s*){3,}|(?:_\s*){3,}|(?:~\s*){3,}|#{1,3}|\u2042|\u2766|(?:\u2022\s*){3,}|(?:\\\*\s*){1,}|\*)\s*$/;
const CHAPTERISH = /^(?:chapter|prologue|epilogue|interlude|part|book|coda|afterword|foreword)\b|^\d+\.?(?:\s|$)|^[IVXLC]+\.?$/i;

/** Finds the chapters and scenes. Every paragraph goes to exactly one place, and that is checked rather than assumed. */
export function splitManuscript(working: string, prefix: string): Split {
  const blocks = paragraphs(working);
  const heading = (b: string) => /^(#{1,6})\s+(\S[^\n]*)$/.exec(b);
  const levels = blocks.map(heading).filter(Boolean).map((m) => ({ level: m![1]!.length, text: m![2]!.replace(/[*_]/g, "").trim() }));
  const notes: string[] = [], problems: string[] = [];
  const named = [1, 2, 3, 4, 5, 6].map((l) => ({ l, n: levels.filter((x) => x.level === l && CHAPTERISH.test(x.text)).length })).filter((x) => x.n).sort((a, b) => b.n - a.n)[0];
  const level = named?.l ?? [1, 2, 3, 4, 5, 6].find((l) => levels.filter((x) => x.level === l).length > 1) ?? null;
  const plain = level === null && blocks.some((b) => /^chapter\s+\S+[^\n]{0,60}$/i.test(b));
  const chapters: { title: string | null; scenes: string[][] }[] = [];
  const place: ("c" | "d" | "s")[] = [];
  let cur: { title: string | null; scenes: string[][] } | null = null;
  const open = (title: string | null) => { cur = { title, scenes: [[]] }; chapters.push(cur); };
  let subs = 0;
  for (const b of blocks) {
    const h = heading(b);
    if ((h && h[1]!.length === level) || (plain && /^chapter\s+\S+[^\n]{0,60}$/i.test(b))) { open(h ? h[2]!.trim() : b.trim()); place.push("c"); continue; }
    if (DIVIDER.test(b)) { if (!cur) open(null); cur!.scenes.push([]); place.push("d"); continue; }
    if (!cur) open(null);
    if (/^ {0,3}(```|~~~)/m.test(b)) problems.push("it holds a code block, which a scene cannot; take it out of a copy, or import it as notes");
    // A lesser heading cannot stand inside a scene file; its words are kept, in bold.
    if (/^ {0,3}#{1,6}(\s|$)/m.test(b)) subs++;
    cur!.scenes.at(-1)!.push(b.replace(/^ {0,3}#{1,6}\s+(.+)$/gm, "**$1**"));
    place.push("s");
  }
  if (subs) notes.push(`${subs} lesser heading(s) kept as bold text inside a scene`);
  if (chapters[0] && chapters[0].title === null && chapters.length > 1) notes.push("there is text before the first chapter; it is kept as an untitled first chapter");
  if (level === null && !plain) notes.push("no chapter headings were found; everything is in one chapter");
  let n = 0;
  const out = chapters.map((c) => ({ title: c.title, scenes: c.scenes.filter((s) => s.length).map((s): PlannedScene => { n++; const body = `${s.join("\n\n")}\n`; return { id: `sc-${prefix}-${String(n).padStart(3, "0")}`, body, words: countWords(body) }; }) }));
  const placed = place.filter((p) => p === "s").length;
  const kept = out.flatMap((c) => c.scenes.flatMap((s) => paragraphs(s.body)));
  const expect = blocks.filter((_b, i) => place[i] === "s").map(visible);
  if (kept.length !== placed || place.length !== blocks.length || kept.map(visible).join("\n") !== expect.join("\n")) problems.push("not every paragraph could be accounted for; no book was made");
  if (!n) problems.push("there is no text to make scenes from");
  return { chapters: out, notes, problems };
}

/**
 * Makes a book from an imported manuscript. It is marked as a finished reference or as an earlier draft, never as
 * the working book. Viewpoint, day and purpose are recorded as unspecified: they are not guessed. book.yaml is
 * written last, so an interruption leaves no book; running it again carries on.
 */
export function makeBook(vault: string, series: string, sourceId: string, o: { slug: string; title: string; standing: "reference" | "previous-draft"; clock: () => Date; interruptAfter?: number; profile?: "romance-0.1" | "fiction-1" }): { scenes: number; chapters: number; words: number; notes: readonly string[] } {
  const src = listSources(vault, series).find((s) => s.id === sourceId);
  if (!src) throw new Error(`SOURCE_UNKNOWN: ${sourceId}`);
  if (src.role !== "manuscript" && src.role !== "previous-draft") throw new Error(`SOURCE_NOT_A_MANUSCRIPT: ${sourceId} is recorded as ${src.role}`);
  if (src.role === "previous-draft" && o.standing !== "previous-draft") throw new Error(`SOURCE_IS_PREVIOUS_DRAFT: ${sourceId} was recorded as an earlier draft, so its book is one too`);
  if (src.completeness !== "COMPLETE") throw new Error(`SOURCE_INCOMPLETE: ${sourceId} is ${src.completeness} (${src.problems[0] ?? ""}); a book made from it would be missing something`);
  if (src.children.length) throw new Error(`SOURCE_HAS_SUBPAGES: ${sourceId} names ${src.children.length} subpage(s) whose text is not in it; import the page that holds the text`);
  if (!/^[a-z0-9][a-z0-9-]{1,40}$/.test(o.slug)) throw new Error("BOOK_SLUG_INVALID: lower-case letters, digits and hyphens");
  if (!o.title.trim()) throw new Error("USAGE: a book needs a title");
  if (listBooks(vault).some((b) => b.slug === o.slug)) throw new Error(`BOOK_EXISTS: ${o.slug}`);
  const split = splitManuscript(sourceText(vault, series, sourceId), o.slug);
  if (split.problems.length) throw new Error(`IMPORT_REFUSED: ${split.problems.join("; ")}`);
  const files: [string, string][] = [["bible/characters/unspecified.md", `---\n${serialiseYaml({ id: "ch-unspecified", name: "Unspecified viewpoint (import)", baseline: "Stands in for a viewpoint nobody has recorded yet. Not a person in the story." })}---\n`]];
  let k = 0;
  for (const [i, c] of split.chapters.entries()) for (const s of c.scenes) files.push([`scenes/${String(i + 1).padStart(2, "0")}/${String(++k * 10).padStart(4, "0")}-${s.id.slice(3)}.md`, `---\n${serialiseYaml({ id: s.id, pov: "ch-unspecified", storyDay: "1", purpose: "Unspecified (imported)", note: `From ${src.id}. Viewpoint, day and purpose were not recorded.` })}---\n${s.body}`]);
  const base = `books/${o.slug}/`;
  const w = { allowed: [base], op: `make-book ${sourceId}`, actor: "engine" as const, clock: o.clock };
  const there = fs.existsSync(path.join(vault, "books", o.slug)) ? inventory(vault, `books/${o.slug}`).files.map((f) => f.rel.slice(base.length)) : [];
  const strange = there.filter((f) => { const want = files.find((x) => x[0] === f); return !want || rawSha(fs.readFileSync(path.join(vault, base, f))) !== rawSha(want[1]); });
  if (strange.length) throw new Error(`BOOK_FOLDER_IN_USE: ${base} already holds ${strange[0]}, which this import did not write; nothing was changed`);
  files.forEach(([rel, body], i) => { if (o.interruptAfter === i) throw new Error("SIMULATED_INTERRUPTION"); if (!there.includes(rel)) safeWrite(vault, `${base}${rel}`, body, { kind: "absent" }, w); });
  safeWrite(vault, `${base}book.yaml`, `# Made from ${src.id} of ${series}. ${o.standing === "reference" ? "A finished book, kept for reference." : "An earlier draft, kept for reference. It is not canon."}\n${serialiseYaml({ format: "fw-book-1", id: `bk-${o.slug}`, title: o.title, series, genre: "unspecified", standing: o.standing, profile: o.profile ?? "romance-0.1", order: split.chapters.map((c) => ({ ...(c.title ? { title: c.title } : {}), scenes: c.scenes.map((s) => s.id) })), retired: [] })}`, { kind: "absent" }, w);
  const b = loadBook(vault, o.slug);
  const got = b.scenes.map((s) => visible(s.body)).join("");
  const want = split.chapters.flatMap((c) => c.scenes).map((s) => visible(s.body)).join("");
  if (got !== want) throw new Error("IMPORT_NOT_VERIFIED: the book does not read back as the source; do not use it");
  return { scenes: b.scenes.length, chapters: b.chapters.length, words: split.chapters.flatMap((c) => c.scenes).reduce((x, s) => x + s.words, 0), notes: split.notes };
}

/** Copies a book from another FictionWriter project, file by file and byte for byte, with its scene IDs and records. book.yaml goes last. */
export function copyBook(vault: string, from: string, slug: string, clock: () => Date): { files: number } {
  const src = path.resolve(from);
  if (!fs.existsSync(path.join(src, "book.yaml")) || isReparse(src)) throw new Error("IMPORT_NOT_A_BOOK: name a book folder of another FictionWriter project");
  if (!/^[a-z0-9][a-z0-9-]{1,40}$/.test(slug)) throw new Error("BOOK_SLUG_INVALID: lower-case letters, digits and hyphens");
  if (fs.existsSync(path.join(vault, "books", slug))) throw new Error(`BOOK_EXISTS: ${slug}`);
  const inv = inventory(src);
  if (inv.findings.some((f) => f.code.startsWith("PATH_"))) throw new Error("IMPORT_REFUSED: that book holds links or unsafe names");
  const files = inv.files.filter((f) => !f.rel.startsWith("_generated/")).sort((a, b) => Number(a.rel === "book.yaml") - Number(b.rel === "book.yaml"));
  for (const f of files) {
    const bytes = fs.readFileSync(f.abs);
    safeWrite(vault, `books/${slug}/${f.rel}`, decodeStrict(bytes), { kind: "absent" }, { allowed: [`books/${slug}/`], op: "copy-book", actor: "engine", clock });
    if (rawSha(fs.readFileSync(path.join(vault, "books", slug, ...f.rel.split("/")))) !== rawSha(bytes)) throw new Error(`IMPORT_NOT_VERIFIED: ${f.rel}`);
  }
  return { files: files.length };
}
