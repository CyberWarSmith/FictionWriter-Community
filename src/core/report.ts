/**
 * validate(): the single public entry point, producing report format 2
 *. Pure, deterministic, never throws.
 */
import { parseEnvelope } from "./input.js";
import { sortIssues, structuralIssue, type Issue } from "./issue.js";
import { checkStructure } from "./structure.js";
import { checkCanon } from "./canon.js";
import { analyseScene, type SceneMetrics } from "./prose.js";
import { toPointer } from "./pointer.js";
import type { Book } from "./model.js";
import { checkRelease, checkSceneText, openRegister, readingOrder } from "./release.js";

export type { SceneMetrics } from "./prose.js";

export const ENGINE_VERSION = "0.1.0";
export const PROFILE = "romance-0.1";

/**
 * Check groups this build does not implement yet, sorted ordinally.
 * Each entry is removed when it is implemented.
 */
export const UNFINISHED: readonly string[] = Object.freeze([]);

export type ValidationStatus = "PASS" | "BLOCKED" | "ERROR";
export type GateStatus = "PASS" | "BLOCKED" | "NOT_EVALUATED";

export interface Report {
  readonly contract: 1;
  readonly report: 2;
  readonly engine: string;
  readonly profile: string;
  readonly status: ValidationStatus;
  readonly validation: { readonly status: ValidationStatus; readonly issues: readonly Issue[] };
  readonly releaseGate: { readonly status: GateStatus; readonly issues: readonly Issue[] };
  readonly issues: readonly Issue[];
  readonly metrics: readonly SceneMetrics[];
  readonly open: readonly string[];
  readonly unfinished: readonly string[];
}

export function validate(input: unknown): Report {
  try {
    return evaluate(input);
  } catch {
    // No exception text, stack or input content leaves the engine.
    return assemble("ERROR", [structuralIssue("RUNTIME_FAILURE", "", null)], "NOT_EVALUATED", [], [], []);
  }
}

function evaluate(input: unknown): Report {
  const parsed = parseEnvelope(input);
  if (!parsed.ok) return assemble("ERROR", parsed.issues, "NOT_EVALUATED", [], [], []);

  const book = parsed.envelope.book;
  const canon = checkCanon(book);
  const prose = analyseBook(book);
  const found = [...checkStructure(book), ...canon.validation, ...prose.issues, ...checkSceneText(book)];
  const status: ValidationStatus = found.some((i) => i.severity === "error") ? "BLOCKED" : "PASS";
  // The release gate is evaluated independently of validation: approval
  // and open author work are reported even when validation is BLOCKED.
  const gate = [...canon.gate, ...checkRelease(book)];
  return assemble(status, found, gateStatus(gate), gate, prose.metrics, openRegister(book));
}

/**
 * Prose analysis for every scene. Metrics are ordered by scene sequence, then
 * scene ID ordinally, then input position, so the order never depends on the
 * input array alone.
 */
function analyseBook(book: Book): { metrics: SceneMetrics[]; issues: Issue[] } {
  const order = readingOrder(book.scenes);
  const metrics: SceneMetrics[] = [];
  const issues: Issue[] = [];
  for (const { scene, index } of order) {
    const result = analyseScene(scene.text, scene.id, toPointer(["book", "scenes", index, "text"]));
    metrics.push(result.metrics);
    issues.push(...result.issues);
  }
  return { metrics, issues };
}

/**
 * Release gate status: any finding, whatever its severity, blocks.
 * While a group is still listed in UNFINISHED the gate can never be PASS
 *: it is NOT_EVALUATED without findings.
 */
export function gateStatus(findings: readonly Issue[], unfinished: readonly string[] = UNFINISHED): GateStatus {
  if (findings.length > 0) return "BLOCKED";
  return unfinished.length > 0 ? "NOT_EVALUATED" : "PASS";
}

/**
 * A standard ERROR report with one failure-envelope issue, for callers
 * that fail before or after validate(): malformed request text, I/O and
 * unexpected failures. No metrics, nothing open, gate NOT_EVALUATED.
 */
export function failureReport(code: "INPUT_INVALID" | "RUNTIME_FAILURE" | "TRANSPORT_FAILURE"): Report {
  return assemble("ERROR", [structuralIssue(code, "", null)], "NOT_EVALUATED", [], [], []);
}

/** Aggregate status: PASS only when validation and the gate both pass. */
export function aggregateStatus(validation: ValidationStatus, gate: GateStatus): ValidationStatus {
  if (validation === "ERROR") return "ERROR";
  return validation === "PASS" && gate === "PASS" ? "PASS" : "BLOCKED";
}

function assemble(
  validationStatus: ValidationStatus,
  validationIssues: readonly Issue[],
  gateStatus: GateStatus,
  gateIssues: readonly Issue[],
  metrics: readonly SceneMetrics[],
  open: readonly string[],
): Report {
  const validation = sortIssues(validationIssues);
  const gate = sortIssues(gateIssues);
  return Object.freeze({
    contract: 1,
    report: 2,
    engine: ENGINE_VERSION,
    profile: PROFILE,
    status: aggregateStatus(validationStatus, gateStatus),
    validation: Object.freeze({ status: validationStatus, issues: validation }),
    releaseGate: Object.freeze({ status: gateStatus, issues: gate }),
    issues: sortIssues([...validation, ...gate]),
    metrics: Object.freeze([...metrics]),
    open: Object.freeze([...open]),
    unfinished: UNFINISHED,
  });
}
