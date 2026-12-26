/** Word files, the reply reader and the size check. Synthetic text only. */
import * as zlib from "node:zlib";
import { describe, expect, it } from "vitest";
import { budget, estimateTokens, fingerprint, type Part } from "../../src/ai/budget.js";
import { parseReply, tidyProse } from "../../src/ai/exchange.js";
import { docxToMarkdown, inline, manuscriptDocx } from "../../src/formats/docx.js";
import { readZip, writeZip } from "../../src/formats/zip.js";

const at = new Date("2026-12-26T09:00:00Z");
const enc = (t: string) => new TextEncoder().encode(t);
const P = (inner: string, style = "") => `<w:p><w:pPr>${style ? `<w:pStyle w:val="${style}"/>` : ""}</w:pPr>${inner}</w:p>`;
const R = (t: string, pr = "") => `<w:r>${pr ? `<w:rPr>${pr}</w:rPr>` : ""}<w:t xml:space="preserve">${t}</w:t></w:r>`;
const word = (body: string) => writeZip([
  { name: "word/document.xml", data: enc(`<w:document><w:body>${body}</w:body></w:document>`) },
  { name: "word/styles.xml", data: enc('<w:styles><w:style w:type="paragraph" w:styleId="Titre1"><w:name w:val="heading 1"/></w:style></w:styles>') },
], at);

describe("zip and Word files", () => {
  it("reads back exactly what it wrote, including names that are not English", () => {
    const files = [{ name: "a.txt", data: enc("x".repeat(5000)) }, { name: "Ünï/ß.md", data: enc("é") }, { name: "empty", data: enc("") }];
    expect(readZip(writeZip(files, at)).map((f) => [f.name, Buffer.from(f.data).toString("utf8")])).toEqual(files.map((f) => [f.name, Buffer.from(f.data).toString("utf8")]));
  });
  it("refuses a damaged file instead of giving back wrong text", () => {
    const z = writeZip([{ name: "a.txt", data: enc("kettle and cup") }], at);
    const bad = Buffer.from(z); bad[z.indexOf("kettle") >= 0 ? z.indexOf("kettle") : 36]! ^= 1;
    expect(() => readZip(bad)).toThrow();
    expect(() => readZip(enc("not a zip"))).toThrow(/ZIP_UNREADABLE/);
  });
  it("refuses contents that claim to be small and are not", () => {
    const z = writeZip([{ name: "a", data: enc("y".repeat(100000)) }], at);
    const lie = Buffer.from(z); const c = lie.indexOf(Buffer.from("PK\x01\x02", "latin1")); lie.writeUInt32LE(10, c + 24);
    expect(() => readZip(lie)).toThrow();
    void zlib;
  });
  it("keeps headings, emphasis, breaks and paragraphs, and names what it leaves out", () => {
    const r = docxToMarkdown(word(P(R("Chapter One"), "Titre1") + P(R("She said ") + R("no", "<w:i/>") + R(". ") + R("Never", "<w:b/>") + R("!")) + P(R("* * *")) + P(R("Tom &amp; Jerry &lt;b&gt;")) + P('<w:r><w:footnoteReference w:id="1"/></w:r>' + R("Last.")) + P("") + P(R("1 # 2"))));
    expect(r.markdown).toBe("# Chapter One\n\nShe said *no*. **Never**!\n\n* * *\n\nTom & Jerry <b>\n\nLast.\n\n1 # 2\n");
    expect(r.notes.join()).toMatch(/footnote/);
  });
  it("reads tracked changes as accepted and says so", () => {
    const r = docxToMarkdown(word(P(R("Old ").replace("<w:r>", "<w:r>") + '<w:del w:id="1"><w:r><w:delText>gone</w:delText></w:r></w:del>' + `<w:ins w:id="2">${R("new")}</w:ins>`)));
    expect(r.markdown).toBe("Old new\n");
    expect(r.notes.join()).toMatch(/tracked changes/);
  });
  it("a deleted paragraph end joins two paragraphs and swallows nothing", () => {
    const P = (t: string, mark = "") => `<w:p w:rsidR="1"><w:pPr><w:rPr>${mark}</w:rPr></w:pPr><w:r><w:t xml:space="preserve">${t}</w:t></w:r></w:p>`, del = '<w:del w:id="1" w:author="x"/>';
    const r = docxToMarkdown(word(`${P("One, ", del)}${P("still one.")}<w:p w:rsidR="2"/>${P("A whole page kept.")}<w:p><w:r><w:t xml:space="preserve"/></w:r><w:del w:id="2"><w:r><w:delText>gone</w:delText></w:r></w:del><w:r><w:t>The end.</w:t></w:r></w:p>`));
    expect(r.markdown).toBe("One, still one.\n\nA whole page kept.\n\nThe end.\n");
  });
  it("keeps the text of text boxes and of the paragraph around them", () => {
    const box = (t: string) => `<w:r><mc:AlternateContent><mc:Choice><w:drawing><w:txbxContent><w:p><w:r><w:t>${t}</w:t></w:r></w:p></w:txbxContent></w:drawing></mc:Choice><mc:Fallback><w:pict><w:txbxContent><w:p><w:r><w:t>${t}</w:t></w:r></w:p></w:txbxContent></w:pict></mc:Fallback></mc:AlternateContent></w:r>`;
    const r = docxToMarkdown(word(`<w:p><w:r><w:t>Before</w:t></w:r>${box("First box")}${box("Second box")}<w:r><w:t> and after.</w:t></w:r></w:p><w:p><w:r><w:t>Next.</w:t></w:r></w:p>`));
    expect(r.markdown).toBe("Before and after.\n\nFirst box\n\nSecond box\n\nNext.\n");
    expect(r.notes.join()).toMatch(/2 text box/);
  });
  it("uses the present formatting, not the one from before a tracked change", () => {
    const r = docxToMarkdown(word('<w:p><w:pPr><w:pPrChange w:id="1"><w:pPr><w:pStyle w:val="Titre1"/></w:pPr></w:pPrChange></w:pPr><w:r><w:rPr><w:rPrChange w:id="2"><w:rPr><w:i/></w:rPr></w:rPrChange></w:rPr><w:t>Plain now.</w:t></w:r></w:p>'));
    expect(r.markdown).toBe("Plain now.\n");
  });
  it("keeps a sign that only the older form holds, and names endnotes and equations", () => {
    const r = docxToMarkdown(word('<w:p><w:r><w:t>Hi </w:t></w:r><w:r><mc:AlternateContent><mc:Choice Requires="w16se"><w16se:symEx w16se:char="1F600"/></mc:Choice><mc:Fallback><w:t>\u{1F600}</w:t></mc:Fallback></mc:AlternateContent></w:r><w:r><w:endnoteReference w:id="1"/></w:r><m:oMath><m:r><m:t>x</m:t></m:r></m:oMath></w:p>'));
    expect(r.markdown).toBe("Hi \u{1F600}\n");
    expect(r.notes.join()).toMatch(/1 endnote.*1 equation/s);
  });
  it("refuses a file rather than lose a part of it", () => {
    expect(() => docxToMarkdown(word("<w:p><w:r><w:t>Kept.</w:t></w:r></w:p><w:r><w:t>Outside any paragraph.</w:t></w:r>"))).toThrow(/DOCX_UNREADABLE/);
  });
  it("a made Word file reads back with the same words and emphasis", () => {
    const b = manuscriptDocx([{ kind: "title", text: "The Tide Table" }, { kind: "chapter", text: "One" }, { kind: "text", text: "“Go,” she said, *quietly*." }, { kind: "break", text: "* * *" }, { kind: "text", text: "Snake_case & <tags> stay." }], "The Tide Table", at);
    expect(docxToMarkdown(b).markdown).toBe("# The Tide Table\n\n# One\n\n“Go,” she said, *quietly*.\n\n* * *\n\nSnake\\_case & <tags> stay.\n");
  });
  it("tells emphasis from ordinary marks", () => {
    expect(inline("a *b* c**d** e_f_g 2 * 3 \\*x\\*")).toEqual([{ t: "a ", b: false, i: false }, { t: "b", b: false, i: true }, { t: " c", b: false, i: false }, { t: "d", b: true, i: false }, { t: " e_f_g 2 * 3 *x*", b: false, i: false }]);
  });
});

describe("reading a reply", () => {
  it("separates story text, conversation, suggestions and notes", () => {
    const r = parseReply("Here it is.\n\n[[PROSE]]\nThe tide turned.\n\nNo one saw.\n[[END PROSE]]\n\n[[SUGGEST character]]\nname: Ines\nabout: She keeps the tide book.\n[[END SUGGEST]]\n[[NOTE works, paragraph 2]]\nquote: \"No one saw\"\nShort and clear.\n[[END NOTE]]\nTell me what you think.");
    expect(r.prose).toEqual([{ text: "The tide turned.\n\nNo one saw.", complete: true, tidied: [] }]);
    expect(r.suggestions).toEqual([{ kind: "character", fields: { name: "Ines", about: "She keeps the tide book." }, complete: true }]);
    expect(r.notes).toEqual([{ kind: "works", paragraph: 2, quote: "No one saw", text: "Short and clear." }]);
    expect(r.conversation).toBe("Here it is.\n\nTell me what you think.");
    expect(r.problems).toEqual([]);
  });
  it("a plain reply is all conversation, and nothing is lost", () => {
    const t = "The tide turned.\n\n# Not a heading we keep\n\nDone.";
    expect(parseReply(t)).toMatchObject({ conversation: t, prose: [], suggestions: [], problems: [] });
  });
  it("a reply cut off inside the story text keeps the text and says so", () => {
    const r = parseReply("[[PROSE]]\nThe tide tur");
    expect(r.prose[0]).toMatchObject({ text: "The tide tur", complete: false });
    expect(r.problems.join()).toMatch(/cut off/);
  });
  it("copes with marks a model decorated", () => {
    expect(parseReply("**[[PROSE]]**\nText.\n**[[END PROSE]]**").prose[0]!.text).toBe("Text.");
    expect(parseReply("[[prose]]\r\nText.\r\n[[end prose]]").prose[0]!.text).toBe("Text.");
  });
  it("keeps a suggestion it cannot read as ordinary text", () => {
    const r = parseReply("[[SUGGEST spaceship]]\nname: X\n[[END SUGGEST]]");
    expect(r.suggestions).toEqual([]);
    expect(r.conversation).toContain("name: X");
    expect(r.problems).toHaveLength(1);
  });
  it("makes text fit for a scene without changing its words, and says what it did", () => {
    expect(tidyProse("```markdown\n# One\n\nThe tide.\n```")).toEqual({ text: "**One**\n\nThe tide.", tidied: [expect.stringMatching(/frame/), expect.stringMatching(/headings/)] });
    expect(tidyProse("The tide.\n\n* * *\n\nLater.")).toEqual({ text: "The tide.\n\n* * *\n\nLater.", tidied: [] });
  });
});

describe("what fits", () => {
  const part = (id: string, rank: number, words: number, essential = false): Part => ({ id, title: id, rank, essential, included: true, text: "word ".repeat(words) });
  const parts = [part("instruction", 1, 50, true), part("canon", 4, 300, true), part("references", 9, 800), part("history", 10, 400)];
  it("fits, and says how much", () => expect(budget("i", "", parts, 32000, 2000)).toMatchObject({ fit: "fits", leaveOut: [] }));
  it("too long: names the least important optional parts first, and never an essential one", () => {
    const b = budget("i", "", parts, 2700, 1000);
    expect(b).toMatchObject({ fit: "too-long", canFit: true, leaveOut: ["history", "references"] });
    const no = budget("i", "", parts, 1200, 1000);
    expect(no).toMatchObject({ fit: "too-long", canFit: false, leaveOut: [] });
  });
  it("an unknown limit stays unknown", () => expect(budget("i", "", parts, null, 1000)).toMatchObject({ fit: "unknown-limit", limit: null }));
  it("guesses high rather than low", () => { expect(estimateTokens("The tide turned before the bell.")).toBeGreaterThanOrEqual(8); expect(estimateTokens("潮が変わった")).toBeGreaterThanOrEqual(6); });
  it("a fingerprint changes with any detail", () => expect(fingerprint({ a: 1 })).not.toBe(fingerprint({ a: 2 })));
});
