/**
 * Vault adapter findings. This is a SEPARATE, versioned catalogue owned by the
 * adapter. It never adds to, renames or reinterprets the closed core catalogue in
 * src/core/codes.ts. Core findings are reported unchanged next to
 * these, with their original JSON Pointers plus a file location added for display.
 *
 * `blocksRelease` means a whole-book release readiness check cannot pass while the finding
 * stands. Severity `info` never blocks.
 */
/** fw-vault-findings-2 adds three codes to version 1; nothing in version 1 changed. */
export const ADAPTER_CATALOGUE_VERSION = "fw-vault-findings-2";

export type AdapterSeverity = "error" | "warning" | "info";

export const ADAPTER_CODES = {
  VAULT_INVALID: { severity: "error", blocksRelease: true, meaning: "Folder is not a FictionWriter vault, or its marker file is invalid" },
  BOOK_INVALID: { severity: "error", blocksRelease: true, meaning: "book.yaml missing or invalid" },
  PATH_UNSAFE: { severity: "error", blocksRelease: true, meaning: "Symbolic link, junction, reparse point or path escape inside the vault; the entry was not read" },
  PATH_CASE_COLLISION: { severity: "error", blocksRelease: true, meaning: "Two entries differ only by letter case" },
  FILE_TYPE_UNSUPPORTED: { severity: "warning", blocksRelease: false, meaning: "File type not read in a managed folder" },
  ENCODING_INVALID: { severity: "error", blocksRelease: true, meaning: "File is not valid UTF-8" },
  YAML_INVALID: { severity: "error", blocksRelease: true, meaning: "Record is outside the FW-YAML-1 subset" },
  YAML_DUPLICATE_KEY: { severity: "error", blocksRelease: true, meaning: "Duplicate key in a record" },
  FRONTMATTER_MISSING: { severity: "error", blocksRelease: true, meaning: "Scene or character file has no frontmatter" },
  FIELD_INVALID: { severity: "error", blocksRelease: true, meaning: "Required field missing, wrong type, or unknown field" },
  SCENE_ID_DUPLICATE: { severity: "error", blocksRelease: true, meaning: "Two files claim the same scene ID; nothing is chosen or merged" },
  RECORD_ID_DUPLICATE: { severity: "error", blocksRelease: true, meaning: "Two records share an ID" },
  SCENE_UNLISTED: { severity: "warning", blocksRelease: true, meaning: "Scene file is not in the reading order" },
  SCENE_MISSING: { severity: "error", blocksRelease: true, meaning: "Reading order names a scene with no file" },
  ID_RETIRED: { severity: "error", blocksRelease: true, meaning: "A retired ID is in use again" },
  REFERENCE_BROKEN: { severity: "error", blocksRelease: true, meaning: "A record refers to an ID that does not exist" },
  BODY_MARKUP: { severity: "error", blocksRelease: true, meaning: "Heading or code fence inside scene prose (reserved for assembly)" },
  AUTHOR_REQUIRED_OPEN: { severity: "error", blocksRelease: true, meaning: "An author-required passage is still pending" },
  APPROVAL_NONE: { severity: "error", blocksRelease: true, meaning: "No author approval record exists" },
  APPROVAL_STALE_SCENE: { severity: "error", blocksRelease: true, meaning: "Scene prose or metadata changed since approval" },
  APPROVAL_STALE_RECORD: { severity: "error", blocksRelease: true, meaning: "A register, character or book record changed since approval" },
  APPROVAL_SCENE_SET: { severity: "error", blocksRelease: true, meaning: "Scenes added or removed since approval" },
  REVIEW_REQUIRED: { severity: "warning", blocksRelease: true, meaning: "A change elsewhere may affect this approved scene; author review needed" },
  CANON_ANCHOR_LOST: { severity: "warning", blocksRelease: true, meaning: "A locked canon value stated in this scene at approval no longer appears in it" },
  PROPOSAL_PENDING: { severity: "info", blocksRelease: false, meaning: "Proposed record awaiting the author; never treated as canon" },
  MOTIF_INTENTIONAL: { severity: "info", blocksRelease: false, meaning: "A repetition warning matches a declared deliberate motif" },
  JOURNAL_INCOMPLETE: { severity: "error", blocksRelease: true, meaning: "An interrupted write needs recovery" },
  APPROVAL_INVALID: { severity: "error", blocksRelease: true, meaning: "Approval record is malformed or not author-made" },
  // Added in fw-vault-findings-2.
  CANON_OCCURRENCE_CHANGED: { severity: "warning", blocksRelease: true, meaning: "An approved statement of a locked canon value changed or disappeared, even if the value is still stated elsewhere; author review needed" },
  APPROVAL_LEGACY_RULE: { severity: "info", blocksRelease: false, meaning: "Approval recorded under FWCANON-1 is compared under FWCANON-1; re-approval moves it to FWCANON-2" },
  PERCEPTION_RECORD_INVALID: { severity: "warning", blocksRelease: false, meaning: "canon/perception.yaml has an invalid record; it is ignored" },
} as const satisfies Record<string, { severity: AdapterSeverity; blocksRelease: boolean; meaning: string }>;

export type AdapterCode = keyof typeof ADAPTER_CODES;

export interface AdapterFinding {
  readonly code: AdapterCode;
  readonly severity: AdapterSeverity;
  readonly blocksRelease: boolean;
  /** Vault-relative path with forward slashes, or null for book-level findings. */
  readonly file: string | null;
  readonly line: number | null;
  readonly sceneId: string | null;
  /** Short structured detail; never prose excerpts. */
  readonly detail: string;
}

export function finding(code: AdapterCode, file: string | null, detail: string, extra: { line?: number | null; sceneId?: string | null } = {}): AdapterFinding {
  const def = ADAPTER_CODES[code];
  return {
    code,
    severity: def.severity,
    blocksRelease: def.blocksRelease,
    file,
    line: extra.line ?? null,
    sceneId: extra.sceneId ?? null,
    detail,
  };
}

export function sortFindings(list: readonly AdapterFinding[]): AdapterFinding[] {
  const key = (f: AdapterFinding) => `${f.file ?? ""}\u0000${String(f.line ?? 0).padStart(8, "0")}\u0000${f.code}\u0000${f.detail}`;
  return [...list].sort((a, b) => (key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0));
}
