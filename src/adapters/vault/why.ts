/**
 * Plain answers about a drafting context. Reads only; changes nothing; no model.
 *
 *   Why was this included?   What does each character know?   Why does this rule apply?
 *   Which references are used?   What was left out, and why?   Which decisions are still the author's?
 *
 * Built from the same pack the assistant drafts from, so the answers cannot drift from what was used.
 */
import { assembleContext, contextBasis, type ContextPack } from "./context.js";
import { loadBook } from "./load.js";
import { listProposals } from "./authoring.js";
import { loadStyle } from "./style.js";
import { loadStory } from "./story.js";
import { loadPlan } from "./planning.js";

export interface WhyReport {
  readonly scene: string;
  readonly basis: string;
  readonly included: readonly { id: string; section: string; text: string; why: string; source: string }[];
  readonly knowledge: readonly { character: string; name: string; knows: readonly string[]; doesNotKnow: readonly string[] }[];
  readonly rules: readonly { id: string; text: string; why: string }[];
  readonly references: readonly { id: string; text: string }[];
  readonly leftOut: readonly { id: string; section: string; reason: string }[];
  readonly disagreements: readonly string[];
  readonly yours: readonly string[];
}

const STYLE = "Your style guidance";
const REFS = ["Approved references", "Approved counterexamples"];

export function whyReport(vault: string, slug: string, sceneId: string, today: Date | null = null): WhyReport {
  const opts = { task: "draft" as const, viewer: { kind: "author" as const }, ...(today ? { today } : {}) };
  const p: ContextPack = assembleContext(vault, slug, sceneId, opts);
  const book = loadBook(vault, slug);
  const scene = book.scenes.find((s) => s.id === sceneId)!;
  const cast = p.items.filter((i) => i.section === "Characters in this scene").map((i) => i.id);
  const factText = (id: string) => { const f = book.facts.find((x) => x.id === id); return f ? `${f.subject}, ${f.key}: ${f.value}` : id; };
  const knowledge = cast.map((c) => {
    const mine = assembleContext(vault, slug, sceneId, { task: "table-read", viewer: { kind: "character", id: c } });
    return {
      character: c, name: book.characters.find((x) => x.id === c)?.name ?? c,
      knows: mine.items.filter((i) => i.section === "Facts" || i.section === "What you have learned").map((i) => i.text),
      doesNotKnow: (p.hiddenTruths[c] ?? []).map(factText),
    };
  });
  const yours: string[] = [];
  if (scene.handoff && scene.handoff.status === "pending") yours.push(`A passage reserved for you to write: ${scene.handoff.entry} to ${scene.handoff.exit}`);
  for (const e of loadPlan(book).entries) {
    if (e.type === "development" && e.status === "open") yours.push(`Open question (${e.topic}): ${e.text}`);
    else if (e.status === "proposed") yours.push(`Plan idea waiting for you: ${e.text || e.type}`);
  }
  for (const x of listProposals(book).filter((q) => q.authorDecision === "pending")) yours.push(`Proposed lore change waiting for you: ${x.rationale}`);
  const st = loadStory(book) as unknown as Record<string, unknown>;
  const waiting = Object.values(st).flatMap((v) => (Array.isArray(v) ? v : v instanceof Map ? [...v.values()].flat() : [])).filter((x): x is { status: string } => typeof x === "object" && x !== null && (x as { status?: unknown }).status === "proposed").length;
  if (waiting) yours.push(`${waiting} proposed story record(s) about characters, relationships, knowledge or the world`);
  for (const r of loadStyle(vault).rules.filter((x) => x.status === "proposed")) yours.push(`Proposed style preference: ${r.text}`);
  for (const c of p.conflicts) if (c.includes("you decide which leads")) yours.push(`Two style rules disagree: ${c.replace(/^style: /, "")}`);
  if (!p.items.some((i) => i.section === "Your instruction")) yours.push("Whether this scene should be drafted at all: there is no active instruction from you for it");
  return {
    scene: sceneId, basis: contextBasis(p),
    included: p.items.filter((i) => i.section !== STYLE && !REFS.includes(i.section)).map((i) => ({ id: i.id, section: i.section, text: i.text, why: i.why, source: i.source })),
    knowledge,
    rules: p.items.filter((i) => i.section === STYLE).map((i) => ({ id: i.id, text: i.text, why: i.why })),
    references: p.items.filter((i) => REFS.includes(i.section)).map((i) => ({ id: i.id, text: i.text })),
    leftOut: p.leftOut ?? [], disagreements: p.conflicts, yours,
  };
}

/** With `about`, only what matches those words: included with its reason, or left out with its reason. */
export function renderWhy(r: WhyReport, about: string | null = null): string {
  const L: string[] = [];
  const short = (t: string) => (t.length > 180 ? `${t.slice(0, 177)}...` : t);
  if (about) {
    const q = about.toLowerCase();
    const hit = (...xs: string[]) => xs.some((x) => x.toLowerCase().includes(q));
    const inc = [...r.included.map((x) => ({ ...x })), ...r.rules.map((x) => ({ ...x, section: STYLE, source: "your approved style rules" }))].filter((x) => hit(x.id, x.text));
    const out = r.leftOut.filter((x) => hit(x.id, x.reason));
    if (!inc.length && !out.length) return `Nothing in the context for ${r.scene} matches "${about}", and nothing matching it was knowingly left out. It may not be recorded yet.\n`;
    for (const x of inc) L.push(`INCLUDED (${x.section}): ${short(x.text)}`, `    because: ${x.why}`, `    recorded in: ${x.source}`);
    for (const x of out) L.push(`LEFT OUT (${x.section}): ${x.id}`, `    because: ${x.reason}`);
    return `${L.join("\n")}\n`;
  }
  L.push(`How the drafting context for ${r.scene} was chosen`, "", "What was included, and why:");
  let last = "";
  for (const x of r.included) { if (x.section !== last) { L.push(`  ${x.section}`); last = x.section; } L.push(`    - ${short(x.text)}`, `      because: ${x.why}`); }
  L.push("", "What each character knows here:");
  for (const k of r.knowledge) L.push(`  ${k.name} knows: ${k.knows.length ? k.knows.map(short).join("; ") : "nothing recorded"}`, `  ${k.name} does NOT know: ${k.doesNotKnow.length ? k.doesNotKnow.map(short).join("; ") : "nothing recorded as hidden"}`);
  L.push("", "Your style rules in use, and why:", ...(r.rules.length ? r.rules.map((x) => `  - ${x.text} (${x.why})`) : ["  none approved for this place yet"]));
  L.push("", "References in use:", ...(r.references.length ? r.references.map((x) => `  - ${x.text}`) : ["  none approved yet"]));
  L.push("", "What was left out, and why:", ...(r.leftOut.length ? r.leftOut.map((x) => `  - ${x.section}, ${x.id}: ${x.reason}`) : ["  nothing"]));
  if (r.disagreements.length) L.push("", "Disagreements found:", ...r.disagreements.map((x) => `  - ${x}`));
  L.push("", "Decisions that remain yours:", ...(r.yours.length ? r.yours.map((x) => `  - ${x}`) : ["  none outstanding"]));
  return `${L.join("\n")}\n`;
}
