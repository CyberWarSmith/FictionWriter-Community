/**
 * Word files. Reading keeps the words, headings, italics, bold, scene breaks and paragraphs, and says what it
 * leaves out. Writing makes a plain, standard manuscript. Nothing in a file is run, and no link in it is followed.
 */
import { readZip, writeZip } from "./zip.js";

const JOIN = "<fw:join/>";
const unxml = (t: string) => t.replace(/&#x([0-9a-f]+);/gi, (_m, h: string) => String.fromCodePoint(parseInt(h, 16))).replace(/&#(\d+);/g, (_m, d: string) => String.fromCodePoint(Number(d))).replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, "&");
const xml = (t: string) => t.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

export interface FromDocx { readonly markdown: string; readonly notes: readonly string[] }

export function docxToMarkdown(bytes: Uint8Array): FromDocx {
  const files = readZip(bytes);
  const get = (n: string) => { const f = files.find((x) => x.name === n); return f ? new TextDecoder("utf-8", { fatal: true }).decode(f.data) : null; };
  const doc = get("word/document.xml");
  if (doc === null) throw new Error("DOCX_UNREADABLE: this does not look like a Word document");
  // Which paragraph styles are headings, by their own names rather than their ids, which are translated.
  const level = new Map<string, number>();
  for (const m of (get("word/styles.xml") ?? "").matchAll(/<w:style\b[^>]*w:styleId="([^"]+)"[^>]*>([\s\S]*?)<\/w:style>/g)) {
    const name = /<w:name w:val="([^"]+)"/.exec(m[2]!)?.[1] ?? "";
    const h = /^heading (\d)$/i.exec(name);
    if (h) level.set(m[1]!, Number(h[1])); else if (/^title$/i.test(name)) level.set(m[1]!, 0);
    else { const o = /<w:outlineLvl w:val="(\d)"/.exec(m[2]!); if (o && Number(o[1]) < 6) level.set(m[1]!, Number(o[1]) + 1); }
  }
  const notes: string[] = [];
  const count = (re: RegExp) => (doc.match(re) ?? []).length;
  if (count(/<w:footnoteReference\b/g)) notes.push(`${count(/<w:footnoteReference\b/g)} footnote(s) are not brought in`);
  if (count(/<w:endnoteReference\b/g)) notes.push(`${count(/<w:endnoteReference\b/g)} endnote(s) are not brought in`);
  if (count(/<w:commentReference\b/g)) notes.push(`${count(/<w:commentReference\b/g)} comment(s) are not brought in`);
  if (count(/<(?:w:drawing|w:pict)\b/g)) notes.push(`${count(/<(?:w:drawing|w:pict)\b/g)} picture(s) are not brought in`);
  if (count(/<m:oMath>/g)) notes.push(`${count(/<m:oMath>/g)} equation(s) are not brought in`);
  if (count(/<w:tbl>/g)) notes.push(`${count(/<w:tbl>/g)} table(s) are brought in as plain paragraphs`);
  const removed = count(/<w:del\b[^>]*>/g);
  if (removed || count(/<w:ins\b/g)) notes.push("the document has tracked changes; it is read as if they were all accepted");
  // Word marks a deleted paragraph end, an empty paragraph and an empty run with a tag that closes itself. Those are
  // dealt with first: read as an opening tag, one would swallow everything up to the next closing tag of that name.
  // The formatting from before a tracked change is not the present one, so it goes too.
  let body = doc.replace(/<w:(rPrChange|pPrChange)(?:\s[^>]*)?>[\s\S]*?<\/w:\1>/g, "").replace(/<w:pPr>[\s\S]*?<\/w:pPr>/g, (x) => (/<w:(?:del|moveFrom)(?:\s[^>]*)?\/>/.test(x) ? x + JOIN : x)).replace(/<w:(?:del|ins|moveFrom|moveTo|p|r|t)(?:\s[^>]*)?\/>/g, "")
    .replace(/<w:del(?:\s[^>]*)?>[\s\S]*?<\/w:del>/g, "").replace(/<w:moveFrom(?:\s[^>]*)?>[\s\S]*?<\/w:moveFrom>/g, "")
    // The same thing said twice for newer and older versions of Word: the older form counts only when it alone has text.
    .replace(/(<mc:Choice(?:\s[^>]*)?>(?:(?!<mc:Choice)[\s\S])*?<\/mc:Choice>\s*)<mc:Fallback>([\s\S]*?)<\/mc:Fallback>/g, (_m, c: string, f: string) => (!/<w:t[ >]/.test(c) && /<w:t[ >]/.test(f) ? f : c));
  // A text box holds paragraphs inside a paragraph. Taken from the last to the first, each goes after its own paragraph.
  const OPEN = "<w:txbxContent>", CLOSE = "</w:txbxContent>";
  let boxes = 0;
  for (let a = body.lastIndexOf(OPEN); a >= 0; a = body.lastIndexOf(OPEN)) {
    const z = body.indexOf(CLOSE, a), end = body.indexOf("</w:p>", z);
    if (z < 0 || end < 0) throw new Error("DOCX_UNREADABLE: this Word document is damaged");
    boxes++;
    body = body.slice(0, a) + body.slice(z + CLOSE.length, end + 6) + body.slice(a + OPEN.length, z) + body.slice(end + 6);
  }
  if (boxes) notes.push(`the text of ${boxes} text box(es) is brought in after the paragraph where the box stood`);
  const out: string[] = [];
  let open = false, gap = "";
  for (const m of body.matchAll(/<w:p(?:\s[^>]*)?(?:\/>|>([\s\S]*?)<\/w:p>)/g)) {
    const p = m[1] ?? "";
    const style = /<w:pStyle w:val="([^"]+)"/.exec(p)?.[1];
    type Run = { t: string; b: boolean; i: boolean };
    const runs: Run[] = [];
    for (const r of p.matchAll(/<w:r(?:\s[^>]*)?>([\s\S]*?)<\/w:r>/g)) {
      const pr = /<w:rPr>([\s\S]*?)<\/w:rPr>/.exec(r[1]!)?.[1] ?? "";
      const on = (k: string) => { const x = new RegExp(`<w:${k}(?:\\s+w:val="([^"]*)")?\\s*/>`).exec(pr); return !!x && !["0", "false", "none"].includes(x[1] ?? ""); };
      let t = "";
      for (const c of r[1]!.replace(/<w:rPr>[\s\S]*?<\/w:rPr>/, "").matchAll(/<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>|<w:(tab|br|cr|noBreakHyphen)\b[^>]*\/>/g)) t += c[1] !== undefined ? unxml(c[1]) : c[2] === "tab" ? " " : c[2] === "noBreakHyphen" ? "-" : / w:type="page"/.test(c[0]) ? "" : "\n";
      if (!t) continue;
      const b = on("b"), i = on("i") || on("em");
      const last = runs.at(-1);
      if (last && last.b === b && last.i === i) last.t += t; else runs.push({ t, b, i });
    }
    const lv = style !== undefined ? level.get(style) : undefined;
    const mark = (r: Run): string => {
      const q = /^(\s*)([\s\S]*?)(\s*)$/.exec(r.t)!;
      const safe = q[2]!.replace(/([*_])/g, "\\$1");
      if (!q[2] || lv !== undefined || (!r.b && !r.i) || /^[\s*#~•]+$/.test(r.t)) return lv === undefined && /^[\s*#~•]+$/.test(r.t) ? r.t : `${q[1]}${safe}${q[3]}`;
      const s = r.b && r.i ? "***" : r.b ? "**" : "*";
      return `${q[1]}${s}${safe}${s}${q[3]}`;
    };
    // A line that Markdown would read as a heading or a quotation stays ordinary text, unless it is only a divider.
    const raw = runs.map(mark).join("").replace(/\n{2,}/g, "\n");
    const text = raw.trim(), more = p.includes(JOIN);
    if (!text) { if (!more) open = false; continue; }
    // Where the end of the paragraph before was deleted, this text goes on in that paragraph.
    const goOn = open, space = gap || (/^\s/.test(raw) ? " " : ""); open = more; gap = /\s$/.test(raw) ? " " : "";
    if (goOn && out.length) { out[out.length - 1] += space + text; continue; }
    if (lv !== undefined) out.push(`${"#".repeat(Math.max(1, Math.min(6, lv === 0 ? 1 : lv)))} ${text.replace(/\n/g, " ")}`);
    else out.push(/^#+$/.test(text) ? "* * *" : text.replace(/^(#{1,6})(\s)/gm, "\\$1$2").replace(/^(```|~~~)/gm, "\\$1"));
  }
  // Every letter that is not marked as deleted must have arrived. Otherwise nothing is brought in.
  const letters = (t: string) => (t.match(/[\p{L}\p{N}]/gu) ?? []).length;
  if (letters([...body.matchAll(/<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>/g)].map((m) => unxml(m[1]!)).join("")) !== letters(out.join("\n"))) throw new Error("DOCX_UNREADABLE: a part of this document could not be read, so nothing was brought in. In Word, save it as plain text or accept all changes, and try that file");
  if (!out.length) throw new Error("DOCX_EMPTY: no text was found in this document");
  return { markdown: `${out.join("\n\n")}\n`, notes };
}

export interface ManuscriptPart { readonly kind: "title" | "chapter" | "break" | "text" | "notice"; readonly text: string }

/** Splits one paragraph of simple Markdown into runs of plain, italic and bold text. */
export function inline(t: string): { t: string; b: boolean; i: boolean }[] {
  const out: { t: string; b: boolean; i: boolean }[] = [];
  const re = /\\([\\`*_{}[\]()#+\-.!~>])|(\*\*\*|___)(?=\S)([\s\S]*?\S)\2|(\*\*|__)(?=\S)([\s\S]*?\S)\4|(\*|_)(?=\S)([\s\S]*?\S)\6(?![\p{L}\p{N}])/gu;
  let at = 0;
  const push = (s: string, b = false, i = false) => { if (!s) return; const l = out.at(-1); if (l && l.b === b && l.i === i) l.t += s; else out.push({ t: s, b, i }); };
  for (const m of t.matchAll(re)) {
    // An underscore inside a word is a letter, not emphasis.
    if ((m[6] === "_" || m[4] === "__") && m.index > 0 && /[\p{L}\p{N}]/u.test(t[m.index - 1]!)) continue;
    if (m.index < at) continue;
    push(t.slice(at, m.index));
    if (m[1] !== undefined) push(m[1]); else if (m[2]) push(m[3]!, true, true); else if (m[4]) push(m[5]!, true); else push(m[7]!, false, true);
    at = m.index + m[0].length;
  }
  push(t.slice(at));
  return out;
}

export function manuscriptDocx(parts: readonly ManuscriptPart[], title: string, at: Date): Buffer {
  const run = (r: { t: string; b: boolean; i: boolean }) => `<w:r>${r.b || r.i ? `<w:rPr>${r.b ? "<w:b/>" : ""}${r.i ? "<w:i/>" : ""}</w:rPr>` : ""}${r.t.split("\n").map((l, n) => `${n ? "<w:br/>" : ""}<w:t xml:space="preserve">${xml(l)}</w:t>`).join("")}</w:r>`;
  let first = true;
  const body = parts.map((p) => {
    const style = { title: "Title", chapter: "Heading1", break: "SceneBreak", notice: "Notice", text: first ? "FirstParagraph" : "Normal" }[p.kind];
    first = p.kind !== "text";
    return `<w:p><w:pPr><w:pStyle w:val="${style}"/></w:pPr>${p.kind === "text" ? inline(p.text).map(run).join("") : run({ t: p.text, b: false, i: false })}</w:p>`;
  }).join("");
  const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
  const st = (id: string, name: string, ppr: string, rpr = "", based = true) => `<w:style w:type="paragraph" ${id === "Normal" ? 'w:default="1" ' : ""}w:styleId="${id}"><w:name w:val="${name}"/>${based ? '<w:basedOn w:val="Normal"/>' : ""}<w:qFormat/><w:pPr>${ppr}</w:pPr>${rpr ? `<w:rPr>${rpr}</w:rPr>` : ""}</w:style>`;
  const styles = `<w:styles ${W}><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Times New Roman" w:hAnsi="Times New Roman" w:cs="Times New Roman"/><w:sz w:val="24"/></w:rPr></w:rPrDefault></w:docDefaults>`
    + st("Normal", "Normal", '<w:spacing w:line="480" w:lineRule="auto"/><w:ind w:firstLine="720"/>', "", false) + st("FirstParagraph", "First Paragraph", '<w:ind w:firstLine="0"/>')
    + st("Title", "Title", '<w:spacing w:before="2400" w:after="960"/><w:ind w:firstLine="0"/><w:jc w:val="center"/>', '<w:b/><w:sz w:val="36"/>')
    + st("Heading1", "heading 1", '<w:keepNext/><w:pageBreakBefore/><w:spacing w:before="960" w:after="480"/><w:ind w:firstLine="0"/><w:jc w:val="center"/><w:outlineLvl w:val="0"/>', '<w:b/><w:sz w:val="28"/>')
    + st("SceneBreak", "Scene Break", '<w:ind w:firstLine="0"/><w:jc w:val="center"/>') + st("Notice", "Notice", '<w:ind w:firstLine="0"/>', "<w:i/>") + "</w:styles>";
  const head = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
  const f = (name: string, t: string) => ({ name, data: Buffer.from(head + t, "utf8") });
  const O = "http://schemas.openxmlformats.org";
  return writeZip([
    f("[Content_Types].xml", `<Types xmlns="${O}/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/><Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/></Types>`),
    f("_rels/.rels", `<Relationships xmlns="${O}/package/2006/relationships"><Relationship Id="rId1" Type="${O}/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/><Relationship Id="rId2" Type="${O}/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/></Relationships>`),
    f("docProps/core.xml", `<cp:coreProperties xmlns:cp="${O}/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>${xml(title)}</dc:title></cp:coreProperties>`),
    f("word/_rels/document.xml.rels", `<Relationships xmlns="${O}/package/2006/relationships"><Relationship Id="rId1" Type="${O}/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`),
    f("word/styles.xml", styles),
    f("word/document.xml", `<w:document ${W}><w:body>${body}<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="708" w:footer="708" w:gutter="0"/></w:sectPr></w:body></w:document>`),
  ], at);
}
