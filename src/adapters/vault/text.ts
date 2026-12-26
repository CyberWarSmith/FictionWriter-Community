/**
 * Text handling for vault files: strict UTF-8 decoding, the FWCANON-1 canonical approval
 * representation, content hashes and frontmatter splitting.
 *
 * FWCANON-1 (prose):
 *   1. The file bytes must be valid UTF-8; invalid bytes are an error, never replaced.
 *   2. One leading U+FEFF (byte order mark) is removed.
 *   3. CRLF becomes LF, then any remaining lone CR becomes LF.
 *   Nothing else changes: no Unicode normalisation, no whitespace trimming, no change to
 *   trailing newlines, quotes, dashes or any other character. So a line-ending-only edit
 *   keeps the same hash, and every other edit, however small, changes it.
 * The stored file is never rewritten into canonical form; canonicalisation is for hashing
 * and comparison only.
 */
import { createHash } from "node:crypto";

export const CANON_RULE = "FWCANON-1";

export class EncodingError extends Error {
  constructor() {
    super("ENCODING_INVALID");
  }
}

const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

/** Decodes bytes strictly. The result keeps any BOM and original line endings. */
export function decodeStrict(bytes: Uint8Array): string {
  try {
    return decoder.decode(bytes);
  } catch {
    throw new EncodingError();
  }
}

export function canonicalProse(text: string): string {
  const noBom = text.startsWith("\uFEFF") ? text.slice(1) : text;
  return noBom.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
}

export function sha256(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

export function proseHash(body: string): string {
  return `fwc1:${sha256(canonicalProse(body))}`;
}

/**
 * FWCANON-2: FWCANON-1, then ONE final LF is removed
 * if present. So a conventional single final newline is optional: "text" and "text\n" (or
 * "text\r\n") are the same. Nothing else changes: two or more trailing newlines differ from one,
 * leading and internal blank lines are kept, no whitespace is trimmed. An empty file, a file
 * with only a BOM and a file with only one newline are all the empty canonical text.
 * Current approvals and scene versions use FWCANON-2 (`fwc2:`). FWCANON-1 (`fwc1:`) stays
 * defined, unchanged, so approvals recorded under it keep their original meaning.
 */
export const CANON_RULE_2 = "FWCANON-2";

export function canonicalProse2(text: string): string {
  const c = canonicalProse(text);
  return c.endsWith("\n") ? c.slice(0, -1) : c;
}

export function proseHash2(body: string): string {
  return `fwc2:${sha256(canonicalProse2(body))}`;
}

/** Canonical JSON: object keys sorted by UTF-16 code unit order, arrays in order. */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  const keys = Object.keys(value as object).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson((value as Record<string, unknown>)[k])}`).join(",")}}`;
}

export function recordHash(value: unknown): string {
  return `fwj1:${sha256(canonicalJson(value))}`;
}

export interface SplitFile {
  /** Whether the file starts with a `---` frontmatter block. */
  readonly hasFrontmatter: boolean;
  /** The YAML between the delimiters (original line endings). */
  readonly frontmatter: string;
  /** Everything after the closing delimiter line, byte for byte (BOM excluded). */
  readonly body: string;
  /** Exact original prefix up to and including the closing delimiter line terminator. */
  readonly head: string;
  /** 1-based file line number of the first body line. */
  readonly bodyFirstLine: number;
  readonly hadBom: boolean;
}

/** Splits `---` frontmatter from the body. Throws when an opening `---` is never closed. */
export function splitFrontmatter(decoded: string): SplitFile {
  const hadBom = decoded.startsWith("\uFEFF");
  const text = hadBom ? decoded.slice(1) : decoded;
  const open = /^---(\r\n|\n|\r)/.exec(text);
  if (!open) return { hasFrontmatter: false, frontmatter: "", body: text, head: "", bodyFirstLine: 1, hadBom };
  let pos = open[0].length;
  let line = 2;
  for (;;) {
    const m = /\r\n|\n|\r/g;
    m.lastIndex = pos;
    const nl = m.exec(text);
    const end = nl ? nl.index : text.length;
    const content = text.slice(pos, end);
    if (content === "---") {
      const after = nl ? end + nl[0].length : end;
      return {
        hasFrontmatter: true,
        frontmatter: text.slice(open[0].length, pos),
        body: text.slice(after),
        head: text.slice(0, after),
        bodyFirstLine: line + 1,
        hadBom,
      };
    }
    if (!nl) throw new Error("FRONTMATTER_UNCLOSED");
    pos = end + nl[0].length;
    line++;
  }
}

/** Splits canonical prose into paragraphs (blank-line separated), keeping their text exactly. */
export function paragraphs(body: string): string[] {
  const canon = canonicalProse(body).replace(/^\n+/, "").replace(/\n+$/, "");
  if (canon === "") return [];
  return canon.split(/\n[ \t]*\n+/);
}

/** Lines in a scene body that use Markdown the vault format reserves for the assembler. */
export function forbiddenMarkup(body: string): { line: number; kind: "heading" | "fence" }[] {
  const out: { line: number; kind: "heading" | "fence" }[] = [];
  canonicalProse(body)
    .split("\n")
    .forEach((l, i) => {
      if (/^ {0,3}#{1,6}(\s|$)/.test(l)) out.push({ line: i + 1, kind: "heading" });
      else if (/^ {0,3}(```|~~~)/.test(l)) out.push({ line: i + 1, kind: "fence" });
    });
  return out;
}
