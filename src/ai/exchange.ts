/**
 * The exchange format, version 1: how a model's reply is told apart into conversation, proposed prose,
 * suggested records and editorial notes. The same reading is used for a direct connection, a pasted reply and an
 * imported file.
 *
 * It is plain text, because many models cannot be relied on for JSON. A reply that uses none of it is still
 * useful: it is all conversation, and the author can say "this is the scene". Nothing is ever dropped silently.
 * Whatever a reply contains, it is only text. Nothing in it is run, opened or followed.
 */
export const EXCHANGE_VERSION = 1;
export const SUGGESTION_KINDS = ["character", "relationship", "world", "knowledge", "timeline", "idea", "question", "preference"] as const;
export type SuggestionKind = (typeof SUGGESTION_KINDS)[number];

export interface Prose { readonly text: string; readonly complete: boolean; readonly tidied: readonly string[] }
export interface Suggestion { readonly kind: SuggestionKind; readonly fields: Readonly<Record<string, string>>; readonly complete: boolean }
export interface EdNote { readonly kind: "works" | "problem" | "question"; readonly paragraph: number | null; readonly text: string; readonly quote: string | null }
export interface Reply { readonly version: number; readonly conversation: string; readonly prose: readonly Prose[]; readonly suggestions: readonly Suggestion[]; readonly notes: readonly EdNote[]; readonly problems: readonly string[] }

export const EXCHANGE_PROSE = `When, and only when, you are asked to write or rewrite story text, put the story text between these two lines, each on a line of its own:
[[PROSE]]
the story text, in plain paragraphs separated by blank lines, with no title, heading, notes or word count
[[END PROSE]]
Anything you want to say to the author goes outside those lines.`;
export const EXCHANGE_SUGGESTIONS = `If the author has settled something new, or you want to suggest a fact for the story's records, you may add suggestions like this, one block for each. The author decides on every one; nothing is recorded because you wrote it.
[[SUGGEST character]]
name: the character's name
about: what is suggested, in one or two sentences
[[END SUGGEST]]
The kinds are: character (name, about), relationship (between: two names; about), world (name, about), knowledge (who, about, how), timeline (day, about), idea (topic, about), question (about), preference (about).`;
export const EXCHANGE_NOTES = `Give each observation about the text in this form, and nothing else in that form:
[[NOTE problem, paragraph 3]]
quote: a few exact words from that paragraph
what you noticed and why, in one to three sentences
[[END NOTE]]
The kinds are: works, problem, question.`;

const OPEN = /^\s*(?:[*_`>#\s]*)\[\[\s*(PROSE|SUGGEST(?:ION)?|NOTE)\b([^\]]*)\]\](?:[*_`\s]*)$/i;
const CLOSE = /^\s*(?:[*_`>#\s]*)\[\[\s*END\s*(PROSE|SUGGEST(?:ION)?|NOTE)?\s*\]\](?:[*_`\s]*)$/i;
const MAX_REPLY = 2_000_000;

/** Makes proposed prose fit for a scene file, and says what was changed. The words are never altered. */
export function tidyProse(raw: string): { text: string; tidied: string[] } {
  const tidied: string[] = [];
  let t = raw.replace(/\r\n?/g, "\n").replace(/[\u200b\ufeff]/g, "").replace(/^\n+|\s+$/g, "");
  const fence = /^\s*(`{3,}|~{3,})[^\n]*\n([\s\S]*?)\n\s*\1\s*$/.exec(t);
  if (fence) { t = fence[2]!.trim(); tidied.push("a code-style frame around the text was taken off"); }
  if (/^ {0,3}(```|~~~)/m.test(t)) { t = t.replace(/^ {0,3}(```|~~~)[^\n]*$/gm, "").replace(/\n{3,}/g, "\n\n").trim(); tidied.push("code-style marks were taken out"); }
  if (/^ {0,3}#{1,6}(\s|$)/m.test(t)) { t = t.replace(/^ {0,3}#{1,6}[ \t]*(.*?)[ \t]*#*$/gm, (_m, h: string) => (h ? `**${h}**` : "* * *")); tidied.push("headings became bold text, because a scene cannot contain headings"); }
  return { text: t, tidied };
}

const field = (t: string): Record<string, string> => {
  const out: Record<string, string> = {};
  let key = "";
  for (const l of t.split("\n")) {
    const m = /^\s*(?:[-*]\s*)?\**([a-z][a-z ]{1,20})\**\s*:\**\s*(.*)$/i.exec(l);
    if (m && ["name", "about", "between", "who", "how", "day", "topic", "why", "when", "text"].includes(m[1]!.toLowerCase().trim())) { key = m[1]!.toLowerCase().trim(); if (key === "text") key = "about"; out[key] = m[2]!.trim(); }
    else if (l.trim()) { key ||= "about"; out[key] = `${out[key] ? `${out[key]} ` : ""}${l.trim()}`; }
  }
  return out;
};

export function parseReply(raw: string): Reply {
  if (raw.length > MAX_REPLY) throw new Error("REPLY_TOO_LONG: this is far longer than one reply; paste one answer at a time");
  const problems: string[] = [], talk: string[] = [], prose: Prose[] = [], suggestions: Suggestion[] = [], notes: EdNote[] = [];
  const lines = raw.replace(/\r\n?/g, "\n").split("\n");
  let cur: { kind: "PROSE" | "SUGGEST" | "NOTE"; about: string; body: string[] } | null = null;
  const finish = (complete: boolean) => {
    if (!cur) return;
    const body = cur.body.join("\n").trim(), c = cur;
    cur = null;
    if (!body) { problems.push(`an empty ${c.kind.toLowerCase()} block was ignored`); return; }
    if (c.kind === "PROSE") { const t = tidyProse(body); prose.push({ text: t.text, complete, tidied: t.tidied }); if (!complete) problems.push("the story text has no end mark, so it may have been cut off"); return; }
    if (c.kind === "SUGGEST") {
      const kind = c.about.toLowerCase().match(/[a-z]+/g)?.find((w): w is SuggestionKind => (SUGGESTION_KINDS as readonly string[]).includes(w));
      const f = field(body);
      if (!kind || !f["about"]) { problems.push("a suggestion could not be read; it is shown as ordinary text"); talk.push(body); return; }
      suggestions.push({ kind, fields: f, complete });
      return;
    }
    const kind = /works/i.test(c.about) ? "works" : /question/i.test(c.about) ? "question" : "problem";
    const q = /^\s*quote\s*:\s*(.+)$/im.exec(body);
    const p = /paragraph\s*(\d+)/i.exec(c.about) ?? /\b(\d+)\b/.exec(c.about);
    notes.push({ kind, paragraph: p ? Number(p[1]) : null, quote: q ? q[1]!.trim().replace(/^["“”']+|["“”']+$/g, "") : null, text: body.replace(/^\s*quote\s*:.*$/im, "").trim() });
  };
  for (const l of lines) {
    const o = OPEN.exec(l);
    if (o) { if (cur) finish(false); cur = { kind: /^prose/i.test(o[1]!) ? "PROSE" : /^note/i.test(o[1]!) ? "NOTE" : "SUGGEST", about: o[2] ?? "", body: [] }; continue; }
    if (CLOSE.test(l)) { if (cur) finish(true); else problems.push("an end mark without a beginning was ignored"); continue; }
    if (cur) (cur as { body: string[] }).body.push(l); else talk.push(l);
  }
  finish(false);
  if (prose.length > 1) problems.push(`the reply holds ${prose.length} separate pieces of story text; choose one`);
  return { version: EXCHANGE_VERSION, conversation: talk.join("\n").replace(/\n{3,}/g, "\n\n").trim(), prose, suggestions, notes, problems };
}
