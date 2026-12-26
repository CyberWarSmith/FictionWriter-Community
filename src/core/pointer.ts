/**
 * JSON Pointer (RFC 6901) construction for issue paths.
 * Paths are relative to the complete request envelope; "" is the root.
 */

/** Escapes one reference token: "~" becomes "~0", then "/" becomes "~1". */
export function escapeToken(token: string): string {
  return token.replaceAll("~", "~0").replaceAll("/", "~1");
}

/** Builds a pointer from path segments. Array indices are decimal strings. */
export function toPointer(segments: readonly (string | number)[]): string {
  let pointer = "";
  for (const segment of segments) {
    pointer += "/" + escapeToken(typeof segment === "number" ? String(segment) : segment);
  }
  return pointer;
}
