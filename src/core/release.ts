/**
 * Handoff register, text conditions and release gate
 * ).
 *
 * Validation (semantic, BLOCKED):
 * - TEXT_EMPTY: scene text is blank (JS trim) and the scene has no `pending`
 *   handoff. A `supplied` or `reconciled` handoff therefore needs nonblank text.
 * - RESERVED_MARKER: scene text contains the literal reserved heading
 *   `[ AUTHOR REQUIRED:`. One issue per scene with every location, like EM_DASH.
 *
 * Release gate (any finding makes the gate BLOCKED):
 * - HANDOFF_OPEN: a handoff with status `pending` or `supplied`, at the
 *   scene's `handoff` pointer. Only `reconciled` closes an item.
 * - APPROVAL_MISSING: `approval` is null, at `/book/approval`.
 * - APPROVAL_STALE: the approval does not match the current approval-free
 *   book by value (key order ignored, array order significant), or its
 *   `revision` differs from the book's. At `/book/approval/snapshot`.
 *
 * The open register is keyed by handoff ID, never by scanning text, and is
 * ordered by scene sequence, then scene ID, then input position. Nothing here
 * creates, alters or infers an approval.
 */
import { structuralIssue, type Issue } from "./issue.js";
import { locator } from "./prose.js";
import { toPointer } from "./pointer.js";
import { compareOrdinal } from "./order.js";
import type { Book, BookContent, Scene } from "./model.js";

/** The literal reserved marker that prose may never contain. */
export const RESERVED_MARKER_TEXT = "[ AUTHOR REQUIRED:";

/** Scenes in reading order: sequence, then ID ordinally, then input position. */
export function readingOrder(scenes: readonly Scene[]): { scene: Scene; index: number }[] {
  return scenes
    .map((scene, index) => ({ scene, index }))
    .sort((a, b) => a.scene.sequence - b.scene.sequence || compareOrdinal(a.scene.id, b.scene.id) || a.index - b.index);
}

/** TEXT_EMPTY and RESERVED_MARKER validation findings. */
export function checkSceneText(book: Book): Issue[] {
  const issues: Issue[] = [];
  book.scenes.forEach((scene, index) => {
    const path = toPointer(["book", "scenes", index, "text"]);
    if (scene.text.trim().length === 0 && scene.handoff?.status !== "pending") {
      issues.push(structuralIssue("TEXT_EMPTY", path, scene.id));
    }
    const locate = locator(scene.text);
    const at = [];
    for (let i = scene.text.indexOf(RESERVED_MARKER_TEXT); i !== -1; i = scene.text.indexOf(RESERVED_MARKER_TEXT, i + 1)) {
      at.push(locate(i));
    }
    if (at.length > 0) {
      const base = structuralIssue("RESERVED_MARKER", path, scene.id);
      issues.push(Object.freeze({ ...base, locations: Object.freeze(at), count: at.length }));
    }
  });
  return issues;
}

/** Open handoff IDs (pending or supplied), in reading order. */
export function openRegister(book: Book): string[] {
  return readingOrder(book.scenes)
    .map(({ scene }) => scene.handoff)
    .filter((h) => h !== null && h.status !== "reconciled")
    .map((h) => (h as NonNullable<typeof h>).id);
}

/** HANDOFF_OPEN, APPROVAL_MISSING and APPROVAL_STALE release-gate findings. */
export function checkRelease(book: Book): Issue[] {
  const issues: Issue[] = [];
  book.scenes.forEach((scene, index) => {
    if (scene.handoff !== null && scene.handoff.status !== "reconciled") {
      issues.push(structuralIssue("HANDOFF_OPEN", toPointer(["book", "scenes", index, "handoff"]), scene.id));
    }
  });
  if (book.approval === null) {
    issues.push(structuralIssue("APPROVAL_MISSING", "/book/approval", null));
  } else if (book.approval.revision !== book.revision || !equalByValue(book.approval.snapshot, approvalFree(book))) {
    issues.push(structuralIssue("APPROVAL_STALE", "/book/approval/snapshot", null));
  }
  return issues;
}

/** The book without its `approval` key: what an approval snapshot must equal. */
export function approvalFree(book: Book): BookContent {
  const { approval: _approval, ...content } = book;
  return content;
}

/**
 * Deep equality of JSON values: objects compare by key set and values,
 * regardless of key order; arrays compare element by element, in order.
 */
export function equalByValue(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    return a.every((value, i) => equalByValue(value, b[i]));
  }
  const ak = Object.keys(a);
  const bk = Object.keys(b);
  if (ak.length !== bk.length) return false;
  const bo = b as Record<string, unknown>;
  const ao = a as Record<string, unknown>;
  return ak.every((k) => Object.hasOwn(bo, k) && equalByValue(ao[k], bo[k]));
}
