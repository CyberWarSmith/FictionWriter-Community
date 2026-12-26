/**
 * Engine-owned types for schema v1 (specifications/DATA_MODEL.md).
 * These are the public shapes. Zod types never cross the core boundary.
 * A value of these types has passed input validation only: semantic rules
 * (references, duplicates, ordering, canon, prose, release) are later stages.
 */

export interface Character {
  readonly id: string;
  readonly name: string;
  readonly source: string;
  readonly baseline: string;
}

export interface State {
  readonly characterId: string;
  readonly fromScene: string;
  readonly condition: string;
  readonly knows: readonly string[];
}

export interface Relationship {
  readonly id: string;
  readonly members: readonly string[];
  readonly fromScene: string;
  readonly courtship: string;
  readonly trust: string;
}

export type FactStatus = "locked" | "proposed";

export interface Fact {
  readonly id: string;
  readonly subject: string;
  readonly key: string;
  readonly value: string;
  readonly source: string;
  readonly status: FactStatus;
  readonly fromScene: string;
}

export interface Claim {
  readonly factId: string;
  readonly value: string;
}

export type HandoffStatus = "pending" | "supplied" | "reconciled";

export interface Handoff {
  readonly id: string;
  readonly status: HandoffStatus;
  readonly location: string;
  readonly entry: string;
  readonly exit: string;
  readonly boundaries: string;
  readonly payoff: string;
  readonly resume: string;
}

export interface Scene {
  readonly id: string;
  readonly chapter: number;
  readonly sequence: number;
  readonly storyDay: number;
  readonly purpose: string;
  readonly pov: string;
  readonly cast: readonly string[];
  readonly requires: readonly string[];
  readonly claims: readonly Claim[];
  readonly text: string;
  readonly handoff: Handoff | null;
}

/** The approval-free book. An approval snapshot has exactly this shape. */
export interface BookContent {
  readonly schemaVersion: 1;
  readonly profile: "romance-0.1";
  readonly id: string;
  readonly title: string;
  readonly revision: number;
  readonly characters: readonly Character[];
  readonly states: readonly State[];
  readonly relationships: readonly Relationship[];
  readonly facts: readonly Fact[];
  readonly scenes: readonly Scene[];
}

/** Schema v1 accepts only the synthetic fixture identity. */
export interface Approval {
  readonly revision: number;
  readonly by: "fixture-author";
  readonly snapshot: BookContent;
}

export interface Book extends BookContent {
  readonly approval: Approval | null;
}

export interface Envelope {
  readonly contract: 1;
  readonly operation: "validate_scene";
  readonly book: Book;
}
