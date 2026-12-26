/**
 * Structural validation.
 *
 * Input: a book that has passed input validation. Output: issues in rule
 * discovery order (the caller sorts). Pure: never mutates the book.
 *
 * Scope: entity IDs and scene structure only. References from states,
 * facts, relationships, knows and claims are checked in canon.ts.
 *
 * No cascading guesses:
 * - A scene sharing its sequence with another is excluded from every
 *   order-dependent check.
 * - A prerequisite that is unknown or names a duplicated scene ID is not
 *   order-checked: the scene it means cannot be identified.
 * - An unknown POV is not also reported as POV_NOT_IN_CAST.
 * - A repeated list entry is checked once, at its first occurrence.
 */
import type { Book, Scene } from "./model.js";
import { structuralIssue, type Issue } from "./issue.js";
import { toPointer } from "./pointer.js";

interface Located {
  readonly value: string;
  readonly path: string;
  readonly sceneId: string | null;
}

export function checkStructure(book: Book): Issue[] {
  const issues: Issue[] = [];
  const scenes = book.scenes;
  const scenePath = (i: number, ...rest: (string | number)[]) => toPointer(["book", "scenes", i, ...rest]);

  // ID_DUPLICATE: every occurrence of an ID shared within one entity kind.
  const kinds: readonly (readonly Located[])[] = [
    book.characters.map((c, i) => ({ value: c.id, path: toPointer(["book", "characters", i, "id"]), sceneId: null })),
    book.relationships.map((r, i) => ({ value: r.id, path: toPointer(["book", "relationships", i, "id"]), sceneId: null })),
    book.facts.map((f, i) => ({ value: f.id, path: toPointer(["book", "facts", i, "id"]), sceneId: null })),
    scenes.map((s, i) => ({ value: s.id, path: scenePath(i, "id"), sceneId: s.id })),
    scenes.flatMap((s, i) => (s.handoff === null ? [] : [{ value: s.handoff.id, path: scenePath(i, "handoff", "id"), sceneId: s.id }])),
  ];
  for (const entries of kinds) {
    const counts = countValues(entries.map((e) => e.value));
    for (const e of entries) {
      if ((counts.get(e.value) ?? 0) > 1) issues.push(structuralIssue("ID_DUPLICATE", e.path, e.sceneId));
    }
  }

  // SEQUENCE_DUPLICATE: every scene sharing a sequence value.
  const sequenceCounts = countValues(scenes.map((s) => s.sequence));
  const ambiguous = new Set<number>();
  scenes.forEach((s, i) => {
    if ((sequenceCounts.get(s.sequence) ?? 0) > 1) {
      ambiguous.add(i);
      issues.push(structuralIssue("SEQUENCE_DUPLICATE", scenePath(i, "sequence"), s.id));
    }
  });

  const characterIds = new Set(book.characters.map((c) => c.id));
  const sceneIdCounts = countValues(scenes.map((s) => s.id));
  const sceneIndexById = new Map<string, number>();
  scenes.forEach((s, i) => {
    if (sceneIdCounts.get(s.id) === 1) sceneIndexById.set(s.id, i);
  });

  scenes.forEach((scene, i) => {
    // POV and cast references.
    const povKnown = characterIds.has(scene.pov);
    if (!povKnown) issues.push(structuralIssue("UNKNOWN_CHARACTER", scenePath(i, "pov"), scene.id));
    firstOccurrences(scene.cast).forEach((first, j) => {
      const member = scene.cast[j] ?? "";
      if (!first) issues.push(structuralIssue("LIST_DUPLICATE", scenePath(i, "cast", j), scene.id));
      else if (!characterIds.has(member)) issues.push(structuralIssue("UNKNOWN_CHARACTER", scenePath(i, "cast", j), scene.id));
    });
    if (povKnown && !scene.cast.includes(scene.pov)) {
      issues.push(structuralIssue("POV_NOT_IN_CAST", scenePath(i, "pov"), scene.id));
    }

    // Prerequisites.
    firstOccurrences(scene.requires).forEach((first, j) => {
      const required = scene.requires[j] ?? "";
      const path = scenePath(i, "requires", j);
      if (!first) {
        issues.push(structuralIssue("LIST_DUPLICATE", path, scene.id));
        return;
      }
      if (!sceneIdCounts.has(required)) {
        issues.push(structuralIssue("UNKNOWN_SCENE", path, scene.id));
        return;
      }
      const k = sceneIndexById.get(required);
      if (k === undefined || ambiguous.has(i) || ambiguous.has(k)) return;
      const prerequisite = scenes[k] as Scene;
      if (prerequisite.sequence >= scene.sequence) {
        issues.push(structuralIssue("DEPENDENCY_ORDER", path, scene.id));
      }
    });
  });

  // CHAPTER_ORDER and TIME_ORDER: compare each scene with its predecessor by
  // sequence, excluding scenes with an ambiguous sequence.
  const ordered = scenes
    .map((scene, index) => ({ scene, index }))
    .filter((e) => !ambiguous.has(e.index))
    .sort((a, b) => a.scene.sequence - b.scene.sequence);
  for (let n = 1; n < ordered.length; n++) {
    const prev = ordered[n - 1];
    const cur = ordered[n];
    if (prev === undefined || cur === undefined) continue;
    if (cur.scene.chapter < prev.scene.chapter) {
      issues.push(structuralIssue("CHAPTER_ORDER", scenePath(cur.index, "chapter"), cur.scene.id));
    }
    if (cur.scene.storyDay < prev.scene.storyDay) {
      issues.push(structuralIssue("TIME_ORDER", scenePath(cur.index, "storyDay"), cur.scene.id));
    }
  }

  return issues;
}

function countValues<T>(values: readonly T[]): Map<T, number> {
  const counts = new Map<T, number>();
  for (const v of values) counts.set(v, (counts.get(v) ?? 0) + 1);
  return counts;
}

/** For each list position: true if this is the value's first occurrence. */
function firstOccurrences(values: readonly string[]): boolean[] {
  const seen = new Set<string>();
  return values.map((v) => {
    if (seen.has(v)) return false;
    seen.add(v);
    return true;
  });
}
