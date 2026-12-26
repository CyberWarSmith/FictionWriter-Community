/**
 * Public issue shape and the contract sort order.
 */
import { ISSUE_CODES, type IssueCode, type Severity } from "./codes.js";
import { compareOrdinal } from "./order.js";

/**
 * A one-based line and code-point column within scene text.
 * Produced by the prose checks. Structural issues have no locations.
 */
export interface TextLocation {
  readonly line: number;
  readonly column: number;
}

export interface Issue {
  readonly code: IssueCode;
  readonly severity: Severity;
  readonly path: string;
  readonly sceneId: string | null;
  readonly locations: readonly TextLocation[];
  readonly count: number;
}

/** A structural issue: severity from the catalogue, no locations, count 1. */
export function structuralIssue(code: IssueCode, path: string, sceneId: string | null): Issue {
  return Object.freeze({
    code,
    severity: ISSUE_CODES[code].severity,
    path,
    sceneId,
    locations: Object.freeze([]),
    count: 1,
  });
}

/** An issue without locations sorts before one with locations. */
function compareFirstLocation(a: Issue, b: Issue): number {
  const la = a.locations[0];
  const lb = b.locations[0];
  if (la === undefined || lb === undefined) return (la === undefined ? 0 : 1) - (lb === undefined ? 0 : 1);
  return la.line - lb.line || la.column - lb.column;
}

/** Contract order: code, then path, then first location (ordinal identifiers). */
export function compareIssues(a: Issue, b: Issue): number {
  return compareOrdinal(a.code, b.code) || compareOrdinal(a.path, b.path) || compareFirstLocation(a, b);
}

/**
 * Sorts a copy by the contract order. Array.prototype.sort is stable, so ties
 * keep rule discovery order.
 */
export function sortIssues(issues: readonly Issue[]): readonly Issue[] {
  return Object.freeze([...issues].sort(compareIssues));
}
