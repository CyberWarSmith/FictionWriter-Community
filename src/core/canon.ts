/**
 * Canon and state validation.
 *
 * Pure: never mutates, promotes, downgrades or rewrites a record.
 *
 * Temporal rules (v1 linear chronology):
 * - A position is a scene's sequence. `fromScene` is inclusive: a fact or
 *   state is effective at its own scene and every later one. Facts never expire.
 * - Two positions compare definitely when their sequences differ or they are
 *   the same scene. Two different scenes sharing a sequence are
 *   incomparable, and checks needing that comparison are suppressed.
 * - A reference to an unknown or duplicated scene or fact ID has no reliable
 *   position or record, so the checks depending on it are suppressed. The
 *   unknown reference itself is still reported.
 *
 * Knowledge is per state record and explicit only: it is never inherited from
 * other characters, relationships, shared scenes or earlier states.
 */
import type { Book, Fact, State } from "./model.js";
import { structuralIssue, type Issue } from "./issue.js";
import { toPointer } from "./pointer.js";

export interface CanonFindings {
  /** Validation-layer issues, in discovery order. */
  readonly validation: readonly Issue[];
  /** Release-gate findings (FACT_NOT_APPROVED), in discovery order. */
  readonly gate: readonly Issue[];
}

interface Position {
  readonly sequence: number;
  readonly sceneIndex: number;
}

type Resolved<T> = { readonly kind: "unknown" } | { readonly kind: "ambiguous" } | { readonly kind: "found"; readonly value: T };

/** Index of scenes and facts by ID, recording duplicates rather than choosing one. */
export interface CanonIndex {
  scene(id: string): Resolved<Position>;
  fact(id: string): Resolved<Fact>;
}

export function buildIndex(book: Book): CanonIndex {
  const scenes = groupBy(book.scenes.map((s, i) => [s.id, { sequence: s.sequence, sceneIndex: i }] as const));
  const facts = groupBy(book.facts.map((f) => [f.id, f] as const));
  return {
    scene: (id) => resolve(scenes, id),
    fact: (id) => resolve(facts, id),
  };
}

/** -1, 0 or 1 when the order is definite; null for two different scenes sharing a sequence. */
export function comparePositions(a: Position, b: Position): -1 | 0 | 1 | null {
  if (a.sceneIndex === b.sceneIndex) return 0;
  if (a.sequence === b.sequence) return null;
  return a.sequence < b.sequence ? -1 : 1;
}

export function checkCanon(book: Book): CanonFindings {
  const validation: Issue[] = [];
  const gate: Issue[] = [];
  const index = buildIndex(book);
  const characters = new Set(book.characters.map((c) => c.id));

  // Facts: references, then incompatible locked records.
  book.facts.forEach((fact, i) => {
    if (!characters.has(fact.subject)) {
      validation.push(structuralIssue("UNKNOWN_CHARACTER", toPointer(["book", "facts", i, "subject"]), null));
    }
    if (index.scene(fact.fromScene).kind === "unknown") {
      validation.push(structuralIssue("UNKNOWN_SCENE", toPointer(["book", "facts", i, "fromScene"]), null));
    }
  });
  validation.push(...lockedConflicts(book, index));

  // Relationships: members and effective scene.
  book.relationships.forEach((relationship, i) => {
    firstOccurrences(relationship.members).forEach((first, m) => {
      const path = toPointer(["book", "relationships", i, "members", m]);
      if (!first) validation.push(structuralIssue("LIST_DUPLICATE", path, null));
      else if (!characters.has(relationship.members[m] ?? "")) validation.push(structuralIssue("UNKNOWN_CHARACTER", path, null));
    });
    if (index.scene(relationship.fromScene).kind === "unknown") {
      validation.push(structuralIssue("UNKNOWN_SCENE", toPointer(["book", "relationships", i, "fromScene"]), null));
    }
  });

  // States: references, duplicate effective points, knowledge.
  const statePoints = countValues(book.states.map(statePointKey));
  book.states.forEach((state, k) => {
    const statePath = (...rest: (string | number)[]) => toPointer(["book", "states", k, ...rest]);
    const registered = characters.has(state.characterId);
    if (!registered) validation.push(structuralIssue("UNKNOWN_CHARACTER", statePath("characterId"), null));
    const stateScene = index.scene(state.fromScene);
    if (stateScene.kind === "unknown") validation.push(structuralIssue("UNKNOWN_SCENE", statePath("fromScene"), null));
    if ((statePoints.get(statePointKey(state)) ?? 0) > 1) {
      validation.push(structuralIssue("STATE_DUPLICATE", statePath("fromScene"), null));
    }

    firstOccurrences(state.knows).forEach((first, m) => {
      const path = statePath("knows", m);
      if (!first) {
        validation.push(structuralIssue("LIST_DUPLICATE", path, null));
        return;
      }
      const fact = index.fact(state.knows[m] ?? "");
      if (fact.kind === "unknown") {
        validation.push(structuralIssue("UNKNOWN_FACT", path, null));
        return;
      }
      if (fact.kind !== "found" || stateScene.kind !== "found") return;
      const factScene = index.scene(fact.value.fromScene);
      if (factScene.kind !== "found") return;
      const order = comparePositions(factScene.value, stateScene.value);
      if (order === null) return;
      if (order > 0) {
        validation.push(structuralIssue("KNOWLEDGE_EARLY", path, null));
      } else if (fact.value.status === "proposed" && registered) {
        // Registered character knowledge of an effective proposed fact.
        gate.push(structuralIssue("FACT_NOT_APPROVED", path, null));
      }
    });
  });

  // Claims: each is checked only against the fact it names.
  book.scenes.forEach((scene, i) => {
    const here: Position = { sequence: scene.sequence, sceneIndex: i };
    scene.claims.forEach((claim, j) => {
      const claimPath = (...rest: string[]) => toPointer(["book", "scenes", i, "claims", j, ...rest]);
      const fact = index.fact(claim.factId);
      if (fact.kind === "unknown") {
        validation.push(structuralIssue("UNKNOWN_FACT", claimPath("factId"), scene.id));
        return;
      }
      if (fact.kind !== "found") return;
      const factScene = index.scene(fact.value.fromScene);
      if (factScene.kind !== "found") return;
      const order = comparePositions(factScene.value, here);
      if (order === null) return;
      if (order > 0) {
        validation.push(structuralIssue("CLAIM_EARLY", claimPath(), scene.id));
      } else if (fact.value.status === "locked") {
        if (claim.value !== fact.value.value) validation.push(structuralIssue("CANON_CONFLICT", claimPath("value"), scene.id));
      } else {
        // A proposed fact is not canon, so a differing value is not a conflict.
        gate.push(structuralIssue("FACT_NOT_APPROVED", claimPath(), scene.id));
      }
    });
  });

  return { validation, gate };
}

/**
 * Two or more locked facts with the same subject and key but different values
 * are incompatible: with no expiry, they are all effective from the latest
 * `fromScene` onwards. Every locked fact in such a group is reported.
 * A fact whose `fromScene` is unknown never becomes effective and is excluded.
 */
function lockedConflicts(book: Book, index: CanonIndex): Issue[] {
  const groups = new Map<string, number[]>();
  book.facts.forEach((fact, i) => {
    if (fact.status !== "locked" || index.scene(fact.fromScene).kind === "unknown") return;
    const key = JSON.stringify([fact.subject, fact.key]);
    groups.set(key, [...(groups.get(key) ?? []), i]);
  });
  const issues: Issue[] = [];
  for (const members of groups.values()) {
    const values = new Set(members.map((i) => book.facts[i]?.value));
    if (values.size < 2) continue;
    for (const i of members) issues.push(structuralIssue("CANON_CONFLICT", toPointer(["book", "facts", i, "value"]), null));
  }
  return issues;
}

export type EffectiveState =
  | { readonly kind: "none" }
  | { readonly kind: "undetermined" }
  | { readonly kind: "state"; readonly condition: string; readonly knows: readonly string[]; readonly path: string };

/**
 * The state record in effect for a character at a scene: the one with the
 * latest `fromScene` at or before that scene. It replaces earlier states
 * entirely, so knowledge is only what that record lists. Array order never
 * matters. "none" means the character is at baseline. "undetermined" means a
 * relevant position or record is unknown, duplicated or tied, so no state is
 * guessed.
 */
export function stateAt(book: Book, characterId: string, sceneId: string): EffectiveState {
  const index = buildIndex(book);
  const target = index.scene(sceneId);
  if (target.kind !== "found") return UNDETERMINED;
  let best: { position: Position; indices: number[] } | null = null;
  for (const [k, state] of book.states.entries()) {
    if (state.characterId !== characterId) continue;
    const from = index.scene(state.fromScene);
    if (from.kind !== "found") return UNDETERMINED;
    const order = comparePositions(from.value, target.value);
    if (order === null) return UNDETERMINED;
    if (order > 0) continue;
    if (best === null || from.value.sequence > best.position.sequence) {
      best = { position: from.value, indices: [k] };
    } else if (from.value.sequence === best.position.sequence) {
      best.indices.push(k);
    }
  }
  if (best === null) return Object.freeze({ kind: "none" });
  const [k, ...others] = best.indices;
  const state = k === undefined ? undefined : book.states[k];
  if (state === undefined || others.length > 0) return UNDETERMINED;
  return Object.freeze({
    kind: "state",
    condition: state.condition,
    knows: Object.freeze([...state.knows]),
    path: toPointer(["book", "states", k as number]),
  });
}

const UNDETERMINED: EffectiveState = Object.freeze({ kind: "undetermined" });

function statePointKey(state: State): string {
  return JSON.stringify([state.characterId, state.fromScene]);
}

function groupBy<V>(entries: readonly (readonly [string, V])[]): Map<string, V[]> {
  const map = new Map<string, V[]>();
  for (const [key, value] of entries) map.set(key, [...(map.get(key) ?? []), value]);
  return map;
}

function resolve<V>(map: Map<string, V[]>, id: string): Resolved<V> {
  const found = map.get(id);
  if (found === undefined) return { kind: "unknown" };
  const [only, ...rest] = found;
  if (only === undefined || rest.length > 0) return { kind: "ambiguous" };
  return { kind: "found", value: only };
}

function countValues(values: readonly string[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const v of values) counts.set(v, (counts.get(v) ?? 0) + 1);
  return counts;
}

function firstOccurrences(values: readonly string[]): boolean[] {
  const seen = new Set<string>();
  return values.map((v) => {
    if (seen.has(v)) return false;
    seen.add(v);
    return true;
  });
}
