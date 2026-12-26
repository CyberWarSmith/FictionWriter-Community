/**
 * The complete public issue-code catalogue (specifications/ERROR_CODES.md,
 * v1 final). No other code may be emitted. A new code needs
 * a new decision. The order here is the catalogue order, not the sort order.
 */

export type Severity = "error" | "warning";
export type Layer = "input" | "runtime" | "adapter" | "validation" | "releaseGate";

export interface CodeDefinition {
  readonly severity: Severity;
  readonly layer: Layer;
}

export const ISSUE_CODES = {
  INPUT_INVALID: { severity: "error", layer: "input" },
  RUNTIME_FAILURE: { severity: "error", layer: "runtime" },
  TRANSPORT_FAILURE: { severity: "error", layer: "adapter" },
  ID_DUPLICATE: { severity: "error", layer: "validation" },
  SEQUENCE_DUPLICATE: { severity: "error", layer: "validation" },
  UNKNOWN_CHARACTER: { severity: "error", layer: "validation" },
  UNKNOWN_SCENE: { severity: "error", layer: "validation" },
  UNKNOWN_FACT: { severity: "error", layer: "validation" },
  LIST_DUPLICATE: { severity: "error", layer: "validation" },
  POV_NOT_IN_CAST: { severity: "error", layer: "validation" },
  DEPENDENCY_ORDER: { severity: "error", layer: "validation" },
  CHAPTER_ORDER: { severity: "error", layer: "validation" },
  TIME_ORDER: { severity: "error", layer: "validation" },
  STATE_DUPLICATE: { severity: "error", layer: "validation" },
  KNOWLEDGE_EARLY: { severity: "error", layer: "validation" },
  CLAIM_EARLY: { severity: "error", layer: "validation" },
  CANON_CONFLICT: { severity: "error", layer: "validation" },
  TEXT_EMPTY: { severity: "error", layer: "validation" },
  RESERVED_MARKER: { severity: "error", layer: "validation" },
  EM_DASH: { severity: "error", layer: "validation" },
  PHRASE: { severity: "warning", layer: "validation" },
  OPENING: { severity: "warning", layer: "validation" },
  GESTURE: { severity: "warning", layer: "validation" },
  FACT_NOT_APPROVED: { severity: "warning", layer: "releaseGate" },
  HANDOFF_OPEN: { severity: "error", layer: "releaseGate" },
  APPROVAL_MISSING: { severity: "error", layer: "releaseGate" },
  APPROVAL_STALE: { severity: "error", layer: "releaseGate" },
} as const satisfies Record<string, CodeDefinition>;

export type IssueCode = keyof typeof ISSUE_CODES;
