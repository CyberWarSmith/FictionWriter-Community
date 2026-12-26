/**
 * Strict Zod schemas for request contract 1 and book schema v1.
 *
 * - Every object is strict: unknown keys are rejected at every level.
 * - No coercion, no defaults, no transforms: numbers must be JSON numbers and
 *   strings must be JSON strings. Absent data is never invented.
 * - Every string is required to be nonblank (not empty and not whitespace
 *   only), except scene `text`, whose emptiness is a semantic rule
 *.
 * - The approval snapshot is the approval-free book shape. It has no
 *   `approval` key, so a recursive approval is an unknown key.
 *
 * This module is internal to src/core. Its types never cross the boundary.
 */
import { z } from "zod";
import type { Envelope } from "./model.js";

const isNonBlank = (value: string): boolean => value.trim().length > 0;

/** Identifier or required text: a JSON string that is not blank. */
const required = z.string().refine(isNonBlank);
const positiveInt = z.int().positive();
const signedInt = z.int();
const idList = z.array(required);

const character = z.strictObject({
  id: required,
  name: required,
  source: required,
  baseline: required,
});

const state = z.strictObject({
  characterId: required,
  fromScene: required,
  condition: required,
  knows: idList,
});

const relationship = z.strictObject({
  id: required,
  members: idList.length(2),
  fromScene: required,
  courtship: required,
  trust: required,
});

const fact = z.strictObject({
  id: required,
  subject: required,
  key: required,
  value: required,
  source: required,
  status: z.enum(["locked", "proposed"]),
  fromScene: required,
});

const claim = z.strictObject({
  factId: required,
  value: required,
});

const handoff = z.strictObject({
  id: required,
  status: z.enum(["pending", "supplied", "reconciled"]),
  location: required,
  entry: required,
  exit: required,
  boundaries: required,
  payoff: required,
  resume: required,
});

const scene = z.strictObject({
  id: required,
  chapter: positiveInt,
  sequence: positiveInt,
  storyDay: signedInt,
  purpose: required,
  pov: required,
  cast: idList,
  requires: idList,
  claims: z.array(claim),
  text: z.string(),
  handoff: z.nullable(handoff),
});

const bookContentShape = {
  schemaVersion: z.literal(1),
  profile: z.literal("romance-0.1"),
  id: required,
  title: required,
  revision: positiveInt,
  characters: z.array(character),
  states: z.array(state),
  relationships: z.array(relationship),
  facts: z.array(fact),
  scenes: z.array(scene).min(1),
};

const approval = z.strictObject({
  revision: positiveInt,
  by: z.literal("fixture-author"),
  snapshot: z.strictObject(bookContentShape),
});

const book = z.strictObject({
  ...bookContentShape,
  approval: z.nullable(approval),
});

export const envelopeSchema = z.strictObject({
  contract: z.literal(1),
  operation: z.literal("validate_scene"),
  book,
});

// Compile-time check: every schema output is a valid engine Envelope.
const outputIsEnvelope = (value: z.output<typeof envelopeSchema>): Envelope => value;
void outputIsEnvelope;
