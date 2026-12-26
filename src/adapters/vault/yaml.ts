/**
 * FW-YAML-1: a strict, deliberately small YAML subset for vault records.
 *
 * Why a subset and not a YAML library: the vault needs only mappings, sequences and string
 * scalars. A full YAML 1.1/1.2 parser brings implicit typing (`no` becoming false, `3.10`
 * becoming 3.1), anchors, tags and last-wins duplicate keys, each a silent data change.
 * This parser never converts types: every scalar is a string, and the record schemas decide
 * which strings must be integers. Anything outside the subset is an error, never a guess.
 *
 * Supported: block mappings (`key: value`), block sequences (`- item`, `- key: value`),
 * flow sequences of scalars (`[a, "b c"]`, `[]`), `{}` for an empty mapping, plain,
 * single-quoted and double-quoted scalars, `|` and `>` block scalars (clip chomping),
 * full-line comments and ` #` trailing comments.
 * Rejected: tabs in indentation, duplicate keys, anchors, aliases, tags, flow mappings,
 * nested flow sequences, multiple documents and directives.
 */

export type YamlNode = YamlMap | YamlSeq | YamlScalar;

export interface YamlMap {
  readonly kind: "map";
  readonly line: number;
  readonly entries: ReadonlyMap<string, YamlNode>;
  readonly keyLines: ReadonlyMap<string, number>;
}

export interface YamlSeq {
  readonly kind: "seq";
  readonly line: number;
  readonly items: readonly YamlNode[];
}

export interface YamlScalar {
  readonly kind: "scalar";
  readonly line: number;
  readonly value: string;
  readonly quoted: boolean;
  /** True for `key:` with nothing after it and no nested block. */
  readonly empty: boolean;
}

export class YamlError extends Error {
  constructor(
    readonly code: "YAML_INVALID" | "YAML_DUPLICATE_KEY",
    readonly line: number,
    readonly reason: string,
  ) {
    super(`${code} at line ${line}: ${reason}`);
  }
}

interface Line {
  readonly no: number; // 1-based
  readonly indent: number;
  readonly text: string; // content after indentation, comments not yet stripped
}

const KEY = /^([A-Za-z0-9_][A-Za-z0-9_.-]*)\s*:(?:\s+|$)(.*)$/;

/** Parses a whole YAML text (LF or CRLF). An empty document yields an empty mapping. */
export function parseYaml(source: string, lineOffset = 0): YamlNode {
  const raw = source.replace(/\r\n?/g, "\n").split("\n");
  const lines: Line[] = [];
  raw.forEach((text, i) => {
    const no = i + 1 + lineOffset;
    const indentMatch = /^[ \t]*/.exec(text);
    const lead = indentMatch ? indentMatch[0] : "";
    if (lead.includes("\t") && text.trim() !== "") throw new YamlError("YAML_INVALID", no, "tab in indentation");
    const body = text.slice(lead.length);
    if (body === "" || body.startsWith("#")) return;
    if (lead.length === 0 && (body === "---" || body === "..." || body.startsWith("%"))) {
      throw new YamlError("YAML_INVALID", no, "document markers and directives are not supported");
    }
    lines.push({ no, indent: lead.length, text: body });
  });
  const state = { lines, pos: 0, raw, lineOffset };
  if (lines.length === 0) return { kind: "map", line: 1 + lineOffset, entries: new Map(), keyLines: new Map() };
  const first = lines[0]!;
  const node = parseBlock(state, first.indent);
  if (state.pos < lines.length) {
    const extra = lines[state.pos]!;
    throw new YamlError("YAML_INVALID", extra.no, "unexpected indentation");
  }
  return node;
}

interface State {
  readonly lines: readonly Line[];
  pos: number;
  readonly raw: readonly string[];
  readonly lineOffset: number;
}

function parseBlock(state: State, indent: number): YamlNode {
  const line = state.lines[state.pos]!;
  if (line.indent !== indent) throw new YamlError("YAML_INVALID", line.no, "unexpected indentation");
  if (line.text === "-" || line.text.startsWith("- ")) return parseSeq(state, indent);
  return parseMap(state, indent);
}

function parseMap(state: State, indent: number, firstInline?: { text: string; no: number }): YamlMap {
  const entries = new Map<string, YamlNode>();
  const keyLines = new Map<string, number>();
  const startLine = firstInline ? firstInline.no : state.lines[state.pos]!.no;
  let pending = firstInline;
  for (;;) {
    let text: string;
    let no: number;
    if (pending) {
      text = pending.text;
      no = pending.no;
      pending = undefined;
    } else {
      const line = state.lines[state.pos];
      if (!line || line.indent < indent) break;
      if (line.indent > indent) throw new YamlError("YAML_INVALID", line.no, "unexpected indentation");
      if (line.text === "-" || line.text.startsWith("- ")) break;
      text = line.text;
      no = line.no;
      state.pos++;
    }
    const m = KEY.exec(text);
    if (!m) throw new YamlError("YAML_INVALID", no, "expected `key: value`");
    const key = m[1]!;
    if (entries.has(key)) throw new YamlError("YAML_DUPLICATE_KEY", no, `duplicate key '${key}'`);
    const rest = stripComment(m[2]!, no);
    keyLines.set(key, no);
    if (rest === "") {
      const next = state.lines[state.pos];
      if (next && next.indent > indent) {
        entries.set(key, parseBlock(state, next.indent));
      } else if (next && next.indent === indent && (next.text === "-" || next.text.startsWith("- "))) {
        entries.set(key, parseSeq(state, indent));
      } else {
        entries.set(key, { kind: "scalar", line: no, value: "", quoted: false, empty: true });
      }
    } else if (rest === "|" || rest === ">") {
      entries.set(key, parseBlockScalar(state, indent, rest, no));
    } else {
      entries.set(key, parseInline(rest, no));
    }
  }
  return { kind: "map", line: startLine, entries, keyLines };
}

function parseSeq(state: State, indent: number): YamlSeq {
  const items: YamlNode[] = [];
  const startLine = state.lines[state.pos]!.no;
  for (;;) {
    const line = state.lines[state.pos];
    if (!line || line.indent < indent) break;
    if (line.indent > indent) throw new YamlError("YAML_INVALID", line.no, "unexpected indentation");
    if (!(line.text === "-" || line.text.startsWith("- "))) break;
    state.pos++;
    const rest = line.text === "-" ? "" : line.text.slice(2);
    const restTrim = rest.trimStart();
    const innerIndent = indent + 2 + (rest.length - restTrim.length);
    const content = stripComment(restTrim, line.no);
    if (content === "") {
      const next = state.lines[state.pos];
      if (next && next.indent > indent) items.push(parseBlock(state, next.indent));
      else items.push({ kind: "scalar", line: line.no, value: "", quoted: false, empty: true });
    } else if (KEY.test(restTrim) && !/^["'[]/.test(restTrim)) {
      items.push(parseMap(state, innerIndent, { text: restTrim, no: line.no }));
    } else {
      items.push(parseInline(content, line.no));
    }
  }
  return { kind: "seq", line: startLine, items };
}

function parseBlockScalar(state: State, indent: number, style: "|" | ">", no: number): YamlScalar {
  const collected: string[] = [];
  // Block scalars read raw lines (blank lines and `#` are content here).
  let rawIndex = no - state.lineOffset; // raw index of the line after the key
  let blockIndent = -1;
  while (rawIndex < state.raw.length) {
    const text = state.raw[rawIndex]!;
    if (text.trim() === "") {
      collected.push("");
      rawIndex++;
      continue;
    }
    const lead = /^ */.exec(text)![0].length;
    if (blockIndent === -1) {
      if (lead <= indent) break;
      blockIndent = lead;
    }
    if (lead < blockIndent) break;
    collected.push(text.slice(blockIndent));
    rawIndex++;
  }
  while (collected.length > 0 && collected[collected.length - 1] === "") collected.pop();
  // Advance the token stream past the consumed raw lines.
  const lastNo = rawIndex + state.lineOffset; // 1-based number of the last consumed raw line
  while (state.pos < state.lines.length && state.lines[state.pos]!.no <= lastNo) state.pos++;
  let value: string;
  if (style === "|") value = collected.join("\n");
  else {
    value = "";
    for (const part of collected) {
      if (part === "") value += "\n";
      else value += value === "" || value.endsWith("\n") ? part : ` ${part}`;
    }
  }
  return { kind: "scalar", line: no, value: value === "" ? "" : `${value}\n`, quoted: true, empty: false };
}

function parseInline(text: string, no: number): YamlNode {
  if (text.startsWith("[")) return parseFlowSeq(text, no);
  if (text === "{}") return { kind: "map", line: no, entries: new Map(), keyLines: new Map() };
  if (text.startsWith("{")) throw new YamlError("YAML_INVALID", no, "flow mappings are not supported");
  return parseScalar(text, no);
}

function parseFlowSeq(text: string, no: number): YamlSeq {
  if (!text.endsWith("]")) throw new YamlError("YAML_INVALID", no, "unterminated flow sequence");
  const inner = text.slice(1, -1);
  const items: YamlNode[] = [];
  if (inner.trim() === "") return { kind: "seq", line: no, items };
  let i = 0;
  while (i <= inner.length) {
    while (inner[i] === " ") i++;
    let token: string;
    if (inner[i] === '"' || inner[i] === "'") {
      const end = findQuoteEnd(inner, i, no);
      token = inner.slice(i, end + 1);
      i = end + 1;
      while (inner[i] === " ") i++;
    } else {
      const comma = inner.indexOf(",", i);
      const end = comma === -1 ? inner.length : comma;
      token = inner.slice(i, end).trim();
      i = end;
    }
    if (token === "") throw new YamlError("YAML_INVALID", no, "empty flow sequence item");
    if (token.startsWith("[") || token.startsWith("{")) throw new YamlError("YAML_INVALID", no, "nested flow collections are not supported");
    items.push(parseScalar(token, no));
    if (i >= inner.length) break;
    if (inner[i] !== ",") throw new YamlError("YAML_INVALID", no, "expected ',' in flow sequence");
    i++;
  }
  return { kind: "seq", line: no, items };
}

function findQuoteEnd(text: string, start: number, no: number): number {
  const q = text[start];
  for (let i = start + 1; i < text.length; i++) {
    if (q === '"' && text[i] === "\\") {
      i++;
      continue;
    }
    if (text[i] === q) {
      if (q === "'" && text[i + 1] === "'") {
        i++;
        continue;
      }
      return i;
    }
  }
  throw new YamlError("YAML_INVALID", no, "unterminated quoted scalar");
}

function parseScalar(text: string, no: number): YamlScalar {
  if (text.startsWith('"')) {
    const end = findQuoteEnd(text, 0, no);
    if (end !== text.length - 1) throw new YamlError("YAML_INVALID", no, "text after closing quote");
    return { kind: "scalar", line: no, value: unescapeDouble(text.slice(1, -1), no), quoted: true, empty: false };
  }
  if (text.startsWith("'")) {
    const end = findQuoteEnd(text, 0, no);
    if (end !== text.length - 1) throw new YamlError("YAML_INVALID", no, "text after closing quote");
    return { kind: "scalar", line: no, value: text.slice(1, -1).replace(/''/g, "'"), quoted: true, empty: false };
  }
  if (/^[&*!|>%@`]/.test(text)) throw new YamlError("YAML_INVALID", no, "anchors, aliases, tags and reserved indicators are not supported");
  if (/:\s/.test(text) || text.endsWith(":")) throw new YamlError("YAML_INVALID", no, "unquoted ': ' inside a value; quote the value");
  return { kind: "scalar", line: no, value: text, quoted: false, empty: false };
}

function unescapeDouble(body: string, no: number): string {
  let out = "";
  for (let i = 0; i < body.length; i++) {
    const c = body[i]!;
    if (c !== "\\") {
      out += c;
      continue;
    }
    const n = body[++i];
    switch (n) {
      case "\\": out += "\\"; break;
      case '"': out += '"'; break;
      case "n": out += "\n"; break;
      case "t": out += "\t"; break;
      case "/": out += "/"; break;
      case "u": {
        const hex = body.slice(i + 1, i + 5);
        if (!/^[0-9A-Fa-f]{4}$/.test(hex)) throw new YamlError("YAML_INVALID", no, "bad \\u escape");
        out += String.fromCharCode(parseInt(hex, 16));
        i += 4;
        break;
      }
      default:
        throw new YamlError("YAML_INVALID", no, "unsupported escape");
    }
  }
  return out;
}

/** Removes a trailing ` #` comment outside quotes, and trims. */
function stripComment(text: string, no: number): string {
  let quote: string | null = null;
  let depth = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quote) {
      if (quote === '"' && c === "\\") i++;
      else if (c === quote) {
        if (quote === "'" && text[i + 1] === "'") i++;
        else quote = null;
      }
      continue;
    }
    if ((c === '"' || c === "'") && (i === 0 || text[i - 1] === " " || text[i - 1] === "[" || text[i - 1] === ",")) quote = c;
    else if (c === "[") depth++;
    else if (c === "]") depth--;
    else if (c === "#" && (i === 0 || text[i - 1] === " ")) return text.slice(0, i).trim();
  }
  if (quote) throw new YamlError("YAML_INVALID", no, "unterminated quoted scalar");
  void depth;
  return text.trim();
}

// ---------------------------------------------------------------------------
// Serialiser: writes the same subset, always quoting strings that would be
// ambiguous, so that parse(serialise(x)) == x for every record the vault writes.

export type Plain = string | readonly Plain[] | { readonly [k: string]: Plain };

export function serialiseYaml(value: { readonly [k: string]: Plain }): string {
  return `${writeMap(value, 0)}`;
}

function writeMap(value: { readonly [k: string]: Plain }, indent: number): string {
  const pad = " ".repeat(indent);
  let out = "";
  for (const [k, v] of Object.entries(value)) {
    if (!/^[A-Za-z0-9_][A-Za-z0-9_.-]*$/.test(k)) throw new Error(`unserialisable key ${k}`);
    if (typeof v === "string") out += `${pad}${k}: ${quoteIfNeeded(v)}\n`;
    else if (Array.isArray(v)) {
      if (v.length === 0) out += `${pad}${k}: []\n`;
      else if (v.every((x) => typeof x === "string")) out += `${pad}${k}: [${(v as string[]).map(quoteFlow).join(", ")}]\n`;
      else out += `${pad}${k}:\n${writeSeq(v, indent + 2)}`;
    } else {
      const obj = v as { readonly [k: string]: Plain };
      if (Object.keys(obj).length === 0) out += `${pad}${k}: {}\n`;
      else out += `${pad}${k}:\n${writeMap(obj, indent + 2)}`;
    }
  }
  return out;
}

function writeSeq(items: readonly Plain[], indent: number): string {
  const pad = " ".repeat(indent);
  let out = "";
  for (const item of items) {
    if (typeof item === "string") out += `${pad}- ${quoteIfNeeded(item)}\n`;
    else if (Array.isArray(item)) throw new Error("nested sequences are not serialisable in FW-YAML-1");
    else {
      const body = writeMap(item as { readonly [k: string]: Plain }, indent + 2);
      out += `${pad}- ${body.slice(indent + 2)}`;
    }
  }
  return out;
}

function quoteIfNeeded(v: string): string {
  if (v.includes("\n")) return JSON.stringify(v);
  if (/^-\d{1,9}$/.test(v)) return v; // a day before the story starts; it reads back as the same text
  if (v === "" || /^[\s&*!|>%@`"'[\]{}#,?:-]/.test(v) || /\s$/.test(v) || /:\s|\s#|:$|[\s[,]["']/.test(v)) return JSON.stringify(v);
  return v;
}

function quoteFlow(v: string): string {
  if (v === "" || /[,[\]{}"'#:]/.test(v) || /^[\s&*!|>%@`-]/.test(v) || /\s$/.test(v)) return JSON.stringify(v);
  return v;
}

// ---------------------------------------------------------------------------
// Typed accessors used by the record schemas.

export function toPlain(node: YamlNode): Plain {
  if (node.kind === "scalar") return node.value;
  if (node.kind === "seq") return node.items.map(toPlain);
  const o: Record<string, Plain> = {};
  for (const [k, v] of node.entries) o[k] = toPlain(v);
  return o;
}
