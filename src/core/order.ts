/**
 * Deterministic ordering primitives for the core.
 *
 * The integration contract requires identifiers to be compared ordinally,
 * never with locale-aware collation, so results do not depend on the host.
 * JavaScript's relational string operators compare UTF-16 code units, which
 * is ordinal for the ASCII identifiers used by schema v1.
 */

/** Ordinal, locale-independent comparison. Returns -1, 0 or 1. */
export function compareOrdinal(a: string, b: string): -1 | 0 | 1 {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

/**
 * Returns a sorted copy. The input array is never mutated
 * (architecture: "copy before sorting").
 */
export function sortedCopy<T>(
  items: readonly T[],
  compare: (a: T, b: T) => number,
): T[] {
  return [...items].sort(compare);
}
