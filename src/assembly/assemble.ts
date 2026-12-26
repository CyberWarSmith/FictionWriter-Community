/**
 * Review and release assembly.
 *
 * Pure and deterministic: no I/O, clock or randomness. Every call rebuilds the
 * output from the source, so assembling twice gives identical bytes and never
 * appends or duplicates anything.
 *
 * - The same validate() result decides every mode (integration contract).
 * - ERROR: no output in any mode.
 * - review: output whenever validation is not ERROR, always labelled
 *   REVIEW ONLY, with the open-work register.
 * - release: output only when the aggregate status is PASS (validation PASS
 *   and release gate PASS). No review label and, by construction, no card.
 * - Nothing here creates, alters or infers an approval, promotes a fact, or
 *   changes a handoff status.
 *
 * Layout: `# title`, a review notice, one
 * `## Chapter n` heading whenever the chapter changes in reading order, then
 * each scene's prose verbatim, separated by blank lines. A scene with a
 * `pending` handoff keeps its preceding prose and is followed, before the next
 * scene, by the author-required card. Supplied and reconciled handoffs render
 * the authored prose with no card.
 */
import { validate, type Report } from "../core/report.js";
import { readingOrder, RESERVED_MARKER_TEXT } from "../core/release.js";
import type { Book, Envelope, Scene } from "../core/model.js";

export type AssemblyMode = "review" | "release";

export interface Assembly {
  readonly mode: AssemblyMode;
  readonly report: Report;
  /** The Markdown document, or null when this mode must not produce output. */
  readonly output: string | null;
}

export const REVIEW_NOTICE = "REVIEW ONLY. Not a release.";

export function assemble(input: unknown, mode: AssemblyMode): Assembly {
  const report = validate(input);
  if (report.status === "ERROR") return Object.freeze({ mode, report, output: null });
  if (mode === "release" && report.status !== "PASS") return Object.freeze({ mode, report, output: null });
  // validate() succeeded without ERROR, so the input is a well-formed envelope.
  const book = (input as Envelope).book;
  return Object.freeze({ mode, report, output: render(book, report, mode) });
}

/** The author-required heading for a handoff ID (INTIMACY_POLICY). */
export function cardHeading(handoffId: string): string {
  return `### [ AUTHOR REQUIRED: Intimate Scene ${escapeText(handoffId)} ]`;
}

function render(book: Book, report: Report, mode: AssemblyMode): string {
  const blocks: string[] = [`# ${escapeText(book.title)}`];
  if (mode === "review") {
    const open = openSummary(book);
    blocks.push(
      [
        `> ${REVIEW_NOTICE} Book ${escapeText(book.id)}, revision ${book.revision}. Status ${report.status}.`,
        `> Open author work: ${open.length > 0 ? open.join("; ") : "none"}.`,
      ].join("\n"),
    );
  }
  const names = new Map(book.characters.map((c) => [c.id, c.name] as const));
  let chapter: number | null = null;
  for (const { scene } of readingOrder(book.scenes)) {
    if (scene.chapter !== chapter) {
      chapter = scene.chapter;
      blocks.push(`## Chapter ${chapter}`);
    }
    if (scene.text.trim().length > 0) blocks.push(mode === "review" ? neutraliseMarkers(scene.text) : scene.text);
    if (scene.handoff?.status === "pending") blocks.push(card(scene, names));
  }
  return blocks.join("\n\n") + "\n";
}

/** Register lines for the review notice, keyed by handoff ID, in reading order. */
function openSummary(book: Book): string[] {
  return readingOrder(book.scenes)
    .filter(({ scene }) => scene.handoff !== null && scene.handoff.status !== "reconciled")
    .map(({ scene }) => {
      const h = scene.handoff as NonNullable<Scene["handoff"]>;
      return `${escapeText(h.id)} (${h.status}, scene ${escapeText(scene.id)})`;
    });
}

function card(scene: Scene, names: ReadonlyMap<string, string>): string {
  const h = scene.handoff as NonNullable<Scene["handoff"]>;
  const person = (id: string) => escapeText(names.get(id) ?? id);
  return [
    cardHeading(h.id),
    "",
    `- Participants: ${scene.cast.map(person).join(", ")}`,
    `- POV: ${person(scene.pov)}`,
    `- Location: ${escapeText(h.location)}`,
    `- Purpose: ${escapeText(scene.purpose)}`,
    `- Entry: ${escapeText(h.entry)}`,
    `- Provisional exit: ${escapeText(h.exit)}`,
    `- Agreed boundaries: ${escapeText(h.boundaries)}`,
    `- Setup and payoff: ${escapeText(h.payoff)}`,
    `- Transition back: ${escapeText(h.resume)}`,
    "",
    "Author to supply explicit prose.",
  ].join("\n");
}

/**
 * Metadata is rendered as text, never as Markdown or HTML: line breaks become
 * spaces and characters that are Markdown- or HTML-significant inside a line
 * are backslash-escaped. Metadata never starts a line (it always follows a
 * fixed prefix), so line-start markers such as "-", "+" and "1." stay literal.
 */
export function escapeText(value: string): string {
  return value.replace(/\r\n|\r|\n/g, " ").replace(/[\\`*_{}[\]<>#|~&]/g, "\\$&");
}

/**
 * In a review, a literal reserved marker in prose (already a RESERVED_MARKER
 * finding) must not become a second author-required heading. A line containing
 * the marker has any leading `#` escaped. All other prose is verbatim.
 */
function neutraliseMarkers(text: string): string {
  if (!text.includes(RESERVED_MARKER_TEXT)) return text;
  return text
    .split("\n")
    .map((line) => (line.includes(RESERVED_MARKER_TEXT) ? line.replace(/^(\s{0,3})#/, "$1\\#") : line))
    .join("\n");
}
