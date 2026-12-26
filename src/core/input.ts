/**
 * Input validation stage.
 *
 * parseEnvelope never throws for any JSON value and never mutates its input.
 * On success it returns a deep-frozen copy of the envelope. On failure it
 * returns only sorted INPUT_INVALID issues and no partial book.
 */
import type { core } from "zod";
import type { Envelope } from "./model.js";
import { envelopeSchema } from "./schema.js";
import { toPointer } from "./pointer.js";
import { compareOrdinal } from "./order.js";

/** An input fault. Structural findings carry no scene or text location. */
export interface InputInvalidIssue {
  readonly code: "INPUT_INVALID";
  readonly severity: "error";
  readonly path: string;
  readonly sceneId: null;
  readonly locations: readonly [];
  readonly count: 1;
}

export type InputResult =
  | { readonly ok: true; readonly envelope: Envelope }
  | { readonly ok: false; readonly issues: readonly InputInvalidIssue[] };

export function parseEnvelope(input: unknown): InputResult {
  const result = envelopeSchema.safeParse(input);
  if (result.success) {
    return Object.freeze({ ok: true, envelope: deepFreeze(result.data) });
  }
  return Object.freeze({ ok: false, issues: normaliseIssues(result.error.issues) });
}

/**
 * Converts Zod issues into engine issues: one INPUT_INVALID issue per
 * offending path, de-duplicated and sorted ordinally by path. Zod messages,
 * codes and ordering are discarded.
 */
export function normaliseIssues(issues: readonly core.$ZodIssue[]): readonly InputInvalidIssue[] {
  const paths = new Set<string>();
  for (const issue of issues) {
    const base = issue.path.map(toSegment);
    if (issue.code === "unrecognized_keys") {
      for (const key of issue.keys) paths.add(toPointer([...base, key]));
    } else {
      paths.add(toPointer(base));
    }
  }
  return Object.freeze(
    [...paths].sort(compareOrdinal).map((path) => Object.freeze(inputInvalid(path))),
  );
}

function inputInvalid(path: string): InputInvalidIssue {
  return {
    code: "INPUT_INVALID",
    severity: "error",
    path,
    sceneId: null,
    locations: Object.freeze([]) as readonly [],
    count: 1,
  };
}

function toSegment(segment: PropertyKey): string | number {
  return typeof segment === "symbol" ? String(segment.description) : segment;
}

/** Freezes a freshly parsed value. Never call this on caller-owned input. */
function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) deepFreeze(child);
    Object.freeze(value);
  }
  return value;
}
