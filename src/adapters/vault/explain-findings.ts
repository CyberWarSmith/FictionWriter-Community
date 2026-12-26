/**
 * Plain-English explanations of vault and story-record findings.
 *
 * The engine's own findings are explained in src/explain. This covers the rest: every explanation says what
 * the system believes, what the text or record says, where each comes from, why they disagree, what the author
 * can do, and what each choice would change. It reads only, and never recommends rewriting a story to satisfy
 * a record.
 */
import type { VBook } from "./load.js";
import { ADAPTER_CODES, type AdapterCode, type AdapterFinding } from "./findings.js";
import type { Story, StoryFinding } from "./story.js";

export interface PlainOption { readonly label: string; readonly effect: string }
export interface PlainFinding {
  readonly title: string;
  readonly code: string;
  readonly certainty: "definite" | "question";
  readonly systemBelieves: string;
  readonly systemSource: string;
  readonly textSays: string;
  readonly textSource: string;
  readonly whyTheyDisagree: string;
  readonly options: readonly PlainOption[];
}

interface Entry { readonly title: string; readonly believes: string; readonly why: string; readonly options: readonly (readonly [string, string])[] }
const REAPPROVE: readonly [string, string] = ["Read the change and approve the book again in your own terminal", "records your approval of the book as it is now; the earlier approval is kept"];
const UNDO: readonly [string, string] = ["Put the earlier version back", "the changed scene or record returns to what you approved; the newer version is kept in the history if the assistant wrote it"];
const REPAIR: readonly [string, string] = ["Ask the assistant to show the damaged lines and suggest a repair", "nothing changes until you agree to the repair; story text is not touched"];
const LEAVE: readonly [string, string] = ["Leave it for now", "nothing changes; the book cannot be marked ready for release until it is settled"];
const LEAVE_OK: readonly [string, string] = ["Leave it", "nothing changes and nothing is blocked"];

const VAULT: Readonly<Record<AdapterCode, Entry>> = {
  VAULT_INVALID: { title: "This folder is not set up as a writing project", believes: "a writing project has a small marker file", why: "the marker is missing or damaged, so the book cannot be read safely", options: [["Open the correct folder", "nothing changes"], REPAIR] },
  BOOK_INVALID: { title: "The book's main record cannot be read", believes: "every book has a record holding its title and reading order", why: "that record is missing or damaged", options: [REPAIR, ["Restore the record from your backup", "the title and reading order return to the backed-up version; scenes are not touched"]] },
  PATH_UNSAFE: { title: "Something in the project points outside it", believes: "everything in the project is stored inside its own folder", why: "a link or shortcut leads elsewhere, so it was not opened", options: [["Replace the shortcut with a real copy", "the material becomes part of the project"], ["Remove the shortcut", "the material it points to is not affected"]] },
  PATH_CASE_COLLISION: { title: "Two files have the same name apart from capital letters", believes: "each file has its own name", why: "Windows treats the two names as one, so one could replace the other", options: [["Rename one of them", "both are kept"], LEAVE] },
  FILE_TYPE_UNSUPPORTED: { title: "A file here is not read", believes: "scenes are plain text (Markdown) files", why: "this file is another type, so it was left alone", options: [["Move it somewhere else", "the book is not affected"], LEAVE_OK] },
  ENCODING_INVALID: { title: "A file contains characters that cannot be read", believes: "every file is ordinary UTF-8 text", why: "part of this file is stored another way, often after copying from a word processor", options: [["Open it in your editor and save it as UTF-8", "the words stay the same; damaged characters may need retyping"], LEAVE] },
  YAML_INVALID: { title: "A record has a layout mistake", believes: "each record line has a name, a colon and a value", why: "a line does not follow that layout, so the record was not used", options: [REPAIR, LEAVE] },
  YAML_DUPLICATE_KEY: { title: "A record gives the same detail twice", believes: "each detail appears once", why: "there are two values and the system will not choose between them", options: [["Say which value is right", "the other one is removed from the record; story text is not touched"], LEAVE] },
  FRONTMATTER_MISSING: { title: "A scene or character has no details at the top", believes: "each scene and character begins with a few details, such as who it is about", why: "they are missing, so the system cannot tell where this belongs", options: [["Tell the assistant whose scene it is and when it happens", "the details are added above the text; the text is not changed"], LEAVE] },
  FIELD_INVALID: { title: "A detail in a record is missing or not recognised", believes: "the record has all the details it needs", why: "one is missing, misspelled or of the wrong kind", options: [REPAIR, LEAVE] },
  SCENE_ID_DUPLICATE: { title: "Two files claim to be the same scene", believes: "each scene exists once", why: "the system will not guess which is the real one", options: [["Say which one belongs in the book", "the other is given a new name and kept out of the reading order"], LEAVE] },
  RECORD_ID_DUPLICATE: { title: "Two records have the same name", believes: "each record is separate", why: "a reference to that name could mean either", options: [["Say which one is meant", "the other is given a new name; both are kept"], LEAVE] },
  SCENE_UNLISTED: { title: "A scene is not in the reading order", believes: "the reading order lists every scene in the book", why: "the scene's file exists but no chapter includes it", options: [["Say where it goes", "it is added to that place in the reading order"], ["Say it is not part of the book", "move it out of the scenes folder; its text is kept"], LEAVE] },
  SCENE_MISSING: { title: "The reading order names a scene that is not there", believes: "every listed scene has a file", why: "the file is missing, renamed or moved", options: [["Restore or rename the file", "the scene returns to its place"], ["Take it out of the reading order", "the list changes; no text is deleted"]] },
  ID_RETIRED: { title: "A retired scene name is in use again", believes: "that name was retired and would not come back", why: "earlier notes and approvals could be confused with the new scene", options: [["Give the new scene a different name", "its text stays the same"], LEAVE] },
  REFERENCE_BROKEN: { title: "A record refers to something that does not exist", believes: "everything a record mentions is also recorded", why: "the thing mentioned was never recorded, or its name changed", options: [["Say what it should refer to", "the record is corrected; story text is not touched"], ["Add the missing record", "it starts as a proposal for you to accept"], LEAVE] },
  BODY_MARKUP: { title: "There is a heading or code marker inside a scene", believes: "scenes contain only story text", why: "headings are added when the book is put together, so one inside a scene would appear twice or break the layout", options: [["Remove the marker from the scene", "only that marker changes"], LEAVE] },
  AUTHOR_REQUIRED_OPEN: { title: "A passage is waiting for you to write it", believes: "you kept this passage for yourself", why: "it has not been written yet; this is not a mistake", options: [["Write it when you are ready", "the scene becomes complete"], ["Tell the assistant it no longer needs to be yours", "you can then give an instruction for a draft"]] },
  APPROVAL_NONE: { title: "You have not approved this book yet", believes: "a finished book has your approval on record", why: "there is none; this is normal while you are writing", options: [["Keep writing", "nothing changes"], ["Approve the whole book in your own terminal when it is finished", "records your approval of exactly this text"]] },
  APPROVAL_STALE_SCENE: { title: "A scene changed after you approved it", believes: "you approved an earlier version of this scene", why: "the scene is no longer the one you approved", options: [REAPPROVE, UNDO, LEAVE] },
  APPROVAL_STALE_RECORD: { title: "A story record changed after you approved the book", believes: "you approved the book with an earlier version of this record", why: "characters, facts or the reading order are not as they were when you approved", options: [REAPPROVE, UNDO, LEAVE] },
  APPROVAL_SCENE_SET: { title: "Scenes were added or removed after you approved the book", believes: "you approved a different set of scenes", why: "the book does not contain the same scenes now", options: [REAPPROVE, UNDO, LEAVE] },
  REVIEW_REQUIRED: { title: "A change somewhere else may affect this scene", believes: "this scene is as you approved it", why: "something it depends on has changed since, so it may no longer fit", options: [["Read the scene again with the change in mind", "nothing changes until you decide"], REAPPROVE, LEAVE] },
  CANON_ANCHOR_LOST: { title: "A settled fact is no longer stated in this scene", believes: "this scene stated the fact when you approved it", why: "the words that stated it are gone; that may be fine, or the detail may now be wrong or missing", options: [["Check the scene and keep it as it is", "approve again when you are ready"], ["Ask for that passage to be corrected", "only the passage you name changes"], ["Change the fact itself", "a lore change is proposed for you to accept; other scenes may then need checking"]] },
  PROPOSAL_PENDING: { title: "A suggested lore change is waiting for you", believes: "nothing yet; a suggestion is never treated as true", why: "it is not a conflict, only a decision waiting for you", options: [["Accept it in your own terminal", "it becomes settled lore"], ["Reject it in your own terminal", "it is kept as rejected and not suggested again"], LEAVE_OK] },
  MOTIF_INTENTIONAL: { title: "A repeated phrase that you marked as deliberate", believes: "you want this repetition", why: "it would otherwise look like an accident", options: [LEAVE_OK, ["Say it is no longer deliberate", "the repetition is then reported like any other"]] },
  JOURNAL_INCOMPLETE: { title: "A save was interrupted", believes: "a file was being saved when something stopped it", why: "the save was not confirmed as finished", options: [["Ask the assistant to check the interrupted save", "it shows what happened first; your current file is kept, and any unfinished copy is set aside, not deleted"], LEAVE] },
  APPROVAL_INVALID: { title: "An approval record cannot be used", believes: "approvals are made by you, for this book", why: "this one is damaged or belongs to another book or author", options: [["Approve the book again in your own terminal", "a new approval is recorded; the unusable one is kept"], LEAVE] },
  CANON_OCCURRENCE_CHANGED: { title: "A passage stating a settled fact has changed", believes: "the passage stated the fact in particular words when you approved it", why: "those words changed or went, even though the fact may still appear elsewhere", options: [["Check that the new wording is still right, then keep it", "approve again when you are ready"], ["Ask for that passage to be corrected", "only the passage you name changes"], ["Change the fact itself", "a lore change is proposed for you to accept"]] },
  APPROVAL_LEGACY_RULE: { title: "Your approval uses an older way of comparing text", believes: "the approval is still valid", why: "the older comparison also counts a blank last line as a change", options: [LEAVE_OK, REAPPROVE] },
  PERCEPTION_RECORD_INVALID: { title: "A note about who saw or heard something cannot be used", believes: "each such note names a scene, a character and a passage", why: "one of those is missing, so the note is ignored", options: [REPAIR, LEAVE_OK] },
};

const STORY: Readonly<Record<string, Entry & { question?: boolean }>> = {
  STORY_RECORD_INVALID: { title: "A story record cannot be used", believes: "each record is complete", why: "part of it is missing or not recognised", options: [REPAIR, LEAVE_OK] },
  STORY_SCENE_UNKNOWN: { title: "A story record belongs to a scene that is not in the book", believes: "the scene is in the reading order", why: "it was removed, renamed or not added yet", options: [["Say which scene it belongs to", "the record is moved; story text is not touched"], ["Withdraw the record", "it no longer counts; it is kept in the history"]] },
  PROPOSAL_STALE: { title: "A suggestion was made from an earlier version of the scene", believes: "the suggestion matched the scene at the time", why: "you or the assistant changed the scene afterwards", options: [["Read it against the scene as it is now, then accept or reject it", "your decision is recorded"], ["Ask for a fresh suggestion", "the old one stays on record as rejected"]] },
  EVIDENCE_MISSING: { title: "A record has no quotation behind it", believes: "you accepted this record", why: "nothing in the text was quoted to support it; that is allowed", options: [LEAVE_OK, ["Add the line that shows it", "the quotation is stored with the record; the text is not touched"]] },
  EVIDENCE_NOT_IN_TEXT: { title: "The line behind a record is no longer in the scene", believes: "this record rests on a line quoted from the scene", why: "the line was changed or removed, so the record may no longer be true", options: [["Keep the record and quote the new line", "the record stays; the text is not touched"], ["Withdraw the record", "it no longer counts in later scenes"], ["Put the line back", "only that passage changes"]] },
  KNOWLEDGE_BEFORE_EVENT: { title: "Someone knows something before it happens", believes: "the character learned this in a later scene", why: "the record makes it take effect earlier than the scene where it is learned", options: [["Correct when it takes effect", "the record changes; the text is not touched"], ["Say it was learned earlier, off the page", "a separate record is proposed for that"]] },
  RECIPIENT_NOT_PRESENT: { title: "Was this character there to learn it?", believes: "they learned it in this scene", why: "nothing in the scene shows them present; the system works this out from names and speech and can be wrong", options: [["Confirm that they were there", "their presence is recorded; the text is not touched"], ["Say they learned it another way", "the record is corrected"], ["Make their presence clear in the scene", "only the passage you name changes"]], question: true },
  SPEAKER_KNOWLEDGE: { title: "Could this character know what they just said?", believes: "no record shows them learning it", why: "they say it aloud in this scene; it may be a guess, a lie, a slip, or something not recorded yet", options: [["Record how they learned it", "a knowledge record is proposed; the text is not touched"], ["Say it is a guess, a lie or a slip", "the line stays and the intention is noted"], ["Ask for the line to be changed", "only that line changes"]], question: true },
};

const show = (f: string | null): string => (f === null ? "the book's records" : /\/scenes\//.test(f) ? "the scene's own file" : /book\.yaml$/.test(f) ? "the book's reading order and title record" : /\/characters\//.test(f) ? "a character record" : /approvals\//.test(f) ? "your approval record" : /canon\//.test(f) ? "the settled lore records" : "a project file");
const sceneName = (book: VBook, id: string | null): string => { const s = book.scenes.find((x) => x.id === id); return s ? (s.title ? `"${s.title}"` : s.id) : id ?? "the book"; };

export function explainVaultFinding(book: VBook, f: AdapterFinding): PlainFinding {
  const e = VAULT[f.code];
  return {
    title: e.title, code: f.code, certainty: f.code === "REVIEW_REQUIRED" || f.code === "CANON_ANCHOR_LOST" ? "question" : "definite",
    systemBelieves: e.believes, systemSource: f.code.startsWith("APPROVAL") || f.code === "REVIEW_REQUIRED" || f.code.startsWith("CANON") ? "your last approval" : "the project's rules",
    textSays: f.detail, textSource: f.sceneId ? `scene ${sceneName(book, f.sceneId)}${f.line ? `, line ${f.line}` : ""}` : `${show(f.file)}${f.line ? `, line ${f.line}` : ""}`,
    whyTheyDisagree: e.why, options: e.options.map(([label, effect]) => ({ label, effect })),
  };
}

export function explainStoryFinding(book: VBook, story: Story, f: StoryFinding): PlainFinding {
  const e = STORY[f.code] ?? { title: f.code.toLowerCase().replace(/_/g, " "), believes: "the record is right", why: f.detail, options: [LEAVE_OK] };
  const k = story.knowledge.find((x) => x.id === f.record);
  const r = story.relationships.find((x) => x.id === f.record);
  const fact = book.facts.find((x) => x.id === f.record);
  const w = story.world.flatMap((x) => x.attributes.map((a) => ({ id: `${x.id}/${a.id}`, evidence: a.evidence, text: `${x.name}, ${a.key}: ${a.value}` }))).find((x) => x.id === f.record);
  const quoted = f.code === "EVIDENCE_NOT_IN_TEXT" ? (k ?? r ?? w)?.evidence ?? null : null;
  const held = k ? k.content : r ? r.change : w ? w.text : fact ? `${fact.subject}, ${fact.key}: ${fact.value}` : null;
  return {
    title: e.title, code: f.code, certainty: "question" in e && e.question ? "question" : "definite",
    systemBelieves: `${held ? `${e.believes}: "${held}"` : e.believes}${quoted ? `; the line quoted was "${quoted}"` : ""}`, systemSource: k ? "a knowledge record you accepted or were offered" : r ? "a relationship record" : w ? "a world record" : fact ? "the settled lore records" : "the story records",
    textSays: f.detail, textSource: f.scene ? `scene ${sceneName(book, f.scene)}` : "the story records",
    whyTheyDisagree: e.why, options: e.options.map(([label, effect]) => ({ label, effect })),
  };
}

export function renderPlainFinding(d: PlainFinding, n: number): string {
  return [
    `${n}. ${d.title}`,
    `   ${d.certainty === "definite" ? "This is certain." : "This is a question for you, not an error."}`,
    `   The system believes: ${d.systemBelieves} (from ${d.systemSource})`,
    `   What it found: ${d.textSays} (in ${d.textSource})`,
    `   Why they differ: ${d.whyTheyDisagree}`,
    ...d.options.map((o, i) => `   You could (${i + 1}): ${o.label}. Effect: ${o.effect}.`),
    `   (reference ${d.code})`,
  ].join("\n");
}

export const EXPLAINED_CODES: readonly string[] = [...Object.keys(ADAPTER_CODES), ...Object.keys(STORY)];
