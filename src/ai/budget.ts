/**
 * How much will be sent, and whether it fits. Nothing is ever shortened quietly: when the whole does not
 * fit, the author is told, and is offered the optional parts that could be left out.
 */
import { createHash } from "node:crypto";

export interface Part {
  readonly id: string;
  readonly title: string;
  readonly text: string;
  /** 1 is the author's own instruction; 10 is optional history. Lower numbers matter more. */
  readonly rank: number;
  /** An essential part cannot be left out: without it the answer could break the story or the author's limits. */
  readonly essential: boolean;
  readonly included: boolean;
}

/** A deliberately high guess. Real counts depend on the model and are known only to the provider. */
export function estimateTokens(text: string): number {
  let ascii = 0, other = 0;
  for (const ch of text) if (ch.codePointAt(0)! < 128) ascii++; else other++;
  return Math.ceil(ascii / 3.3 + other * 1.1);
}

export type Fit = "fits" | "too-long" | "unknown-limit";
export interface Budget {
  readonly fit: Fit; readonly estimated: number; readonly counted: number | null; readonly limit: number | null; readonly reserved: number;
  /** Optional parts, least important first, that would make it fit; empty when it fits or cannot be made to fit. */
  readonly leaveOut: readonly string[]; readonly canFit: boolean; readonly explanation: string;
}

export function budget(instructions: string, conversation: string, parts: readonly Part[], limit: number | null, reserved: number): Budget {
  const fixed = estimateTokens(instructions) + estimateTokens(conversation) + 200;
  const cost = new Map(parts.map((p) => [p.id, estimateTokens(p.text) + estimateTokens(p.title) + 8]));
  const estimated = fixed + parts.filter((p) => p.included).reduce((n, p) => n + cost.get(p.id)!, 0);
  const base = { estimated, counted: null, limit, reserved };
  if (limit === null) return { ...base, fit: "unknown-limit", leaveOut: [], canFit: true, explanation: `About ${estimated.toLocaleString("en-GB")} tokens (an estimate). How much this model can take is not known, so this cannot be checked. You can enter the limit in Settings.` };
  const room = limit - reserved;
  if (estimated <= room) return { ...base, fit: "fits", leaveOut: [], canFit: true, explanation: `About ${estimated.toLocaleString("en-GB")} of ${room.toLocaleString("en-GB")} tokens (an estimate), with ${reserved.toLocaleString("en-GB")} kept for the answer.` };
  let total = estimated;
  const out: string[] = [];
  for (const p of parts.filter((x) => x.included && !x.essential).sort((a, b) => b.rank - a.rank || cost.get(b.id)! - cost.get(a.id)!)) { if (total <= room) break; total -= cost.get(p.id)!; out.push(p.id); }
  const can = total <= room;
  return { ...base, fit: "too-long", leaveOut: can ? out : [], canFit: can, explanation: `This is too long for the model: about ${estimated.toLocaleString("en-GB")} tokens, and there is room for ${Math.max(0, room).toLocaleString("en-GB")} once space is kept for the answer. ${can ? "Leaving out some optional background would make it fit." : "Even without the optional background it does not fit. Choose a smaller part of the scene, a shorter answer, or a model with more room."}` };
}

/** Identifies exactly what would be sent and where, so that only what the author looked at can be sent. */
export function fingerprint(x: unknown): string { return createHash("sha256").update(JSON.stringify(x)).digest("hex").slice(0, 32); }

export function renderParts(parts: readonly Part[]): string {
  return parts.filter((p) => p.included && p.text.trim()).sort((a, b) => a.rank - b.rank).map((p) => `## ${p.title}\n${p.text.trim()}`).join("\n\n");
}
