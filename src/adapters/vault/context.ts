/**
 * Deterministic context assembly. No embeddings, no network, no model.
 *
 * Five layers: 1 author profile, 2 genre profile, 3 series lore, 4 book lore, 5 scene context.
 * Knowledge is modelled per viewer at a story point (a scene):
 *   author    - everything, including future and secret records and proposals (labelled);
 *   narrator  - close third person: what the POV character knows at the scene;
 *   reader    - facts disclosed in an earlier scene (open facts at fromScene, secret facts at
 *               disclosedIn), plus open series lore;
 *   character - only that character's knowledge (states and learns up to the scene, lore
 *               they are listed as knowing, open world lore). Never the whole bible.
 * "True but not known": facts in force at the scene that a participant does not know.
 * Proposed records are never presented as canon. Future records (fromScene after the target)
 * are excluded from every view except the author view.
 *
 * Every item carries provenance (file and record ID), its status and why it was selected.
 * A budget caps items per section; omissions are counted, never silent.
 */
import { derive, loadBook, type VBook, type VFact, type VScene } from "./load.js";
import { activePreferences, loadAuthor, loadGenre, loadSeries, usableExamples, type AuthorLayer } from "./profile.js";
import { listProposals, listScopes } from "./authoring.js";
import { resolveGuidance, referencesFor, styleVersusCanon, PRECEDENCE } from "./preferences.js";
import { loadStyle } from "./style.js";
import { canonicalProse, sha256 } from "./text.js";
import { loadStory, bibleView, knowledgeAt as storyKnowledgeAt, relationshipHistory, worldAt } from "./story.js";
import { loadPlan } from "./planning.js";
import { seriesView } from "./universe.js";

export type Task = "draft" | "revise" | "review" | "table-read";
export type Viewer = { kind: "author" } | { kind: "narrator" } | { kind: "reader" } | { kind: "character"; id: string };

export interface ContextItem {
  readonly layer: 1 | 2 | 3 | 4 | 5;
  readonly section: string;
  readonly id: string;
  readonly text: string;
  readonly status: "approved" | "locked" | "accepted" | "proposed" | "derived" | "plan" | "author-note";
  readonly source: string;
  readonly why: string;
}

export interface ContextPack {
  readonly book: string;
  readonly scene: string;
  readonly task: Task;
  readonly viewer: string;
  readonly items: readonly ContextItem[];
  readonly omitted: Readonly<Record<string, number>>;
  readonly excluded: Readonly<Record<string, number>>;
  readonly conflicts: readonly string[];
  readonly missing: readonly string[];
  readonly hiddenTruths: Readonly<Record<string, readonly string[]>>;
  readonly refused: readonly string[];
  /** Author and narrator views: each thing deliberately not included, by id, with the reason. */
  readonly leftOut?: readonly { readonly section: string; readonly id: string; readonly reason: string }[];
}

export interface ContextOptions {
  readonly task: Task;
  readonly viewer: Viewer;
  /** Maximum items per section (default 12). */
  readonly budget?: number;
  /** Contexts for context-scoped preferences, e.g. "dialogue-heavy". */
  readonly contexts?: readonly string[];
  /** Author view only: include records effective after the scene. */
  readonly includeFuture?: boolean;
  /** Today's date, for temporary style rules. Without it a temporary rule is left out, and said to be. */
  readonly today?: Date;
}

function knowledgeAt(book: VBook, characterId: string, sceneIdx: number): Set<string> {
  const d = derive(book);
  const order = new Map(book.scenes.map((s, i) => [s.id, i]));
  let best: { idx: number; knows: readonly string[] } | null = null;
  for (const st of d.states) {
    const i = order.get(st.fromScene);
    if (st.characterId !== characterId || i === undefined || i > sceneIdx) continue;
    if (!best || i >= best.idx) best = { idx: i, knows: st.knows };
  }
  return new Set(best?.knows ?? []);
}

/** Facts in force at the scene: effective at or before it in reading order. */
function inForce(book: VBook, sceneIdx: number): VFact[] {
  const order = new Map(book.scenes.map((s, i) => [s.id, i]));
  return book.facts.filter((f) => (order.get(f.fromScene) ?? Infinity) <= sceneIdx);
}

function readerKnows(book: VBook, f: VFact, sceneIdx: number): boolean {
  const order = new Map(book.scenes.map((s, i) => [s.id, i]));
  const at = f.visibility === "secret" ? (f.disclosedIn ? order.get(f.disclosedIn) : undefined) : order.get(f.disclosedIn ?? f.fromScene);
  return at !== undefined && at < sceneIdx;
}

function factLine(f: VFact): string {
  return `${f.subject} / ${f.key}: ${f.value}`;
}

export function assembleContext(vault: string, slug: string, sceneId: string, opts: ContextOptions): ContextPack {
  const book = loadBook(vault, slug);
  const budget = opts.budget ?? 12;
  const idx = book.scenes.findIndex((s) => s.id === sceneId);
  if (idx === -1) throw new Error(`CONTEXT_SCENE_UNKNOWN: ${sceneId} is not a listed scene`);
  const scene: VScene = book.scenes[idx]!;
  const d = derive(book);
  // An unwritten scene has no prose to derive a cast from: characters named in its purpose are planned
  // cast. This affects the context only, never validation.
  const unwritten = canonicalProse(scene.body).trim() === "";
  const plannedNames = (c: (typeof book.characters)[number]) => [c.name, c.name.split(/\s+/)[0]!, ...c.aliases].filter((n) => n.length >= 2);
  const planned = unwritten ? book.characters.filter((c) => plannedNames(c).some((n) => new RegExp(`\\b${n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`).test(scene.purpose))).map((c) => c.id) : [];
  const cast = [...new Set([...(d.cast.get(scene.id)?.cast ?? [scene.pov]), ...planned])];
  const viewer = opts.viewer;
  const viewerName = viewer.kind === "character" ? `character:${viewer.id}` : viewer.kind;
  if (viewer.kind === "character" && !book.characters.some((c) => c.id === viewer.id)) throw new Error(`CONTEXT_VIEWER_UNKNOWN: ${viewer.id}`);
  const items: ContextItem[] = [];
  const omitted: Record<string, number> = {};
  const excluded: Record<string, number> = {};
  const conflicts: string[] = [];
  const missing: string[] = [];
  const leftOut: { section: string; id: string; reason: string }[] = [];
  const bump = (m: Record<string, number>, k: string, n = 1) => { m[k] = (m[k] ?? 0) + n; };
  const add = (section: string, list: ContextItem[]) => {
    const keep = list.slice(0, budget);
    if (list.length > keep.length) bump(omitted, section, list.length - keep.length);
    for (const x of list.slice(budget)) leftOut.push({ section, id: x.id, reason: "over the size limit for this section" });
    items.push(...keep);
  };
  const isAuthor = viewer.kind === "author";
  // The author's active instruction for this scene, and only this scene.
  const instructions = viewer.kind === "author" || viewer.kind === "narrator" ? listScopes(book).filter((x) => x.status === "active" && x.scene === scene.id) : [];
  // Relevance: when some named things are mentioned by the scene, its card or the instruction, only those are
  // loaded and the rest are listed as left out. When none is mentioned, relevance is unknown, so all are kept.
  const cards = loadPlan(book).entries.filter((e) => e.type === "card" && e.scene === scene.id && e.status === "accepted").flatMap((e) => [e.entry ?? "", e.exit ?? ""]);
  const hay = [scene.title ?? "", scene.purpose, canonicalProse(scene.body), ...cards, ...instructions.map((x) => x.instruction)].join("\n").toLowerCase();
  const mentioned = (name: string) => name.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((w) => w.length >= 4 && w !== "the").some((w) => new RegExp(`(?<![\\p{L}])${w}(?:s|es)?(?![\\p{L}])`, "u").test(hay)) || hay.includes(name.toLowerCase());
  const relevant = <T>(section: string, list: readonly T[], nameOf: (x: T) => string, idsOf: (x: T) => readonly string[]): readonly T[] => {
    const hit = list.filter((x) => mentioned(nameOf(x)));
    if (!hit.length || hit.length === list.length) return list;
    for (const x of list) if (!hit.includes(x)) for (const id of idsOf(x)) leftOut.push({ section, id, reason: `${nameOf(x)} is not mentioned by this scene, its card or your instruction` });
    bump(excluded, `${section.toLowerCase()} this scene does not mention`, list.length - hit.length);
    return hit;
  };
  const knows = (cid: string) => knowledgeAt(book, cid, idx);
  const viewerKnows: Set<string> | null = viewer.kind === "character" ? knows(viewer.id) : viewer.kind === "narrator" ? knows(scene.pov) : null;

  // Layer 1: author profile (writing tasks and the author view only; never inside a character's mind).
  let author: AuthorLayer | null = null;
  let refused: string[] = [];
  if (viewer.kind !== "character") {
    author = loadAuthor(vault);
    refused = [...author.refused];
    const prefs = activePreferences(author, cast, opts.contexts ?? []);
    bump(excluded, "author preferences not approved, retired or out of scope", author.preferences.length - prefs.length);
    add("Author preferences", prefs.map((p) => ({ layer: 1, section: "Author preferences", id: p.id, text: `[${p.kind}${p.scope === "general" ? "" : `, ${p.scope}`}] ${p.text}`, status: "approved", source: "author/preferences.yaml", why: p.scope === "general" ? "approved general preference" : `approved preference scoped to ${p.scope}` })));
    const ex = usableExamples(author);
    bump(excluded, "examples not approved or bronze tier", author.examples.length - ex.length);
    add("Style examples", ex.filter((e) => e.tier !== "negative").map((e) => ({ layer: 1, section: "Style examples", id: e.id, text: `(${e.tier}) ${e.text}`, status: "approved", source: e.file, why: `approved ${e.tier} example` })));
    add("Approaches to avoid", [
      ...ex.filter((e) => e.tier === "negative").map((e): ContextItem => ({ layer: 1, section: "Approaches to avoid", id: e.id, text: `(negative example) ${e.text}${e.note ? ` (${e.note})` : ""}`, status: "approved", source: e.file, why: "approved negative example" })),
      ...listProposals(book).filter((p) => p.authorDecision === "rejected" && (p.basedOnScene === null || p.basedOnScene === scene.id || p.basedOnScene === "")).map((p): ContextItem => ({ layer: 1, section: "Approaches to avoid", id: p.id, text: `Rejected ${p.kind} proposal: ${p.rationale}`, status: "author-note", source: p.file, why: "the author rejected this before" })),
    ]);
    // Approved fw-style-1 guidance for exactly this place in the book. Proposed rules never appear here.
    const style = loadStyle(vault);
    for (const p of style.problems) (/belongs to .* not this vault's author/.test(p) ? refused : missing).push(`author style records: ${p}`);
    const where = { book: slug, characters: cast, genre: book.genre, contexts: opts.contexts ?? [], narrator: true, scene: scene.id };
    const g = resolveGuidance(style, where, opts.today ?? null);
    add("Your style guidance", g.applied.map((a) => ({ layer: 1, section: "Your style guidance", id: a.rule.id, text: `[${a.type}] ${a.rule.text}${a.exceptions.map((x) => ` (except: ${x.text})`).join("")}`, status: "approved", source: "author/style/rules.yaml", why: a.why })));
    // A genre nobody recorded must not quietly remove approved genre guidance. A recorded "unspecified" is a choice.
    const unusedGenre = book.genreState === "missing" ? style.rules.filter((r) => r.status === "approved" && r.scope.startsWith("genre:")).length : 0;
    if (unusedGenre) missing.push(`this book has no genre recorded, so ${unusedGenre} approved genre rule(s) are not being used; set one with fw genre, or record that it is unspecified`);
    for (const x of g.leftOut) leftOut.push({ section: "Your style guidance", id: x.id, reason: x.reason });
    if (g.leftOut.length) bump(excluded, "style rules not approved or not for this place", g.leftOut.length);
    for (const c of g.conflicts) conflicts.push(`style: ${c.a} and ${c.b} (${c.about}): ${c.explanation}`);
    conflicts.push(...styleVersusCanon(g.applied, book.facts));
    const refs = referencesFor(style, where);
    add("Approved references", refs.positive.map((e) => ({ layer: 1, section: "Approved references", id: e.id, text: `(${e.quality}, ${e.origin ?? e.provenance}) ${e.file ?? e.reason ?? ""}${e.file && e.reason ? `: ${e.reason}` : ""}`, status: "approved", source: "author/style/evidence.yaml", why: "you approved it as a reference" })));
    add("Approved counterexamples", refs.counter.map((e) => ({ layer: 1, section: "Approved counterexamples", id: e.id, text: `DO NOT IMITATE: ${e.file ?? ""}${e.file ? ": " : ""}${e.reason ?? ""}`, status: "approved", source: "author/style/evidence.yaml", why: "you approved it as an example of what to avoid" })));
    for (const x of refs.leftOut) leftOut.push({ section: "References", id: x.id, reason: x.reason });
  } else bump(excluded, "author profile (not part of a character's knowledge)", 1);

  // Layer 2: genre profile.
  const genre = loadGenre(vault, book.genre);
  if (genre && viewer.kind !== "character") add("Genre rules", genre.rules.map((r) => ({ layer: 2, section: "Genre rules", id: r.id, text: r.text, status: "approved", source: `genre/${genre.id}.yaml`, why: `book genre ${genre.id}` })));

  // Layer 3: series lore.
  const series = loadSeries(vault, book.series);
  if (series) {
    const visible = series.lore.filter((l) => {
      if (isAuthor) return true;
      if (viewer.kind === "reader") return l.visibility === "open";
      const who = viewer.kind === "character" ? viewer.id : scene.pov;
      return l.visibility === "open" || l.knownBy.includes(who);
    });
    bump(excluded, "series lore not known to this viewer", series.lore.length - visible.length);
    add("Series lore", visible.map((l) => ({ layer: 3, section: "Series lore", id: l.id, text: `[${l.kind}${l.visibility === "secret" ? ", secret" : ""}] ${l.summary}`, status: "approved", source: `series/${series.id}/lore.yaml`, why: l.visibility === "open" ? "open world lore" : isAuthor ? "author view" : "viewer is listed as knowing it" })));
  }

  // Series history up to this scene: only for a book the author has placed in a series, and only what this viewer may have.
  const sv = seriesView(vault, book, slug, scene.id, cast, scene.pov, viewer);
  if (sv) {
    for (const section of new Set(sv.items.map((x) => x.section))) add(section, sv.items.filter((x) => x.section === section).map((x) => ({ layer: 3 as const, section, id: x.id, text: x.text, status: "accepted" as const, source: x.source, why: x.why })));
    for (const [k, n] of Object.entries(sv.withheld)) bump(excluded, k, n);
    conflicts.push(...sv.conflicts);
    if (viewer.kind !== "character") missing.push(...sv.problems.map((p) => `series records: ${p}`));
  }

  // Layer 4: book lore.
  const order = new Map(book.scenes.map((s, i) => [s.id, i]));
  const castChars = book.characters.filter((c) => cast.includes(c.id));
  // A character sees only their own bible entry; others in the room are just names to them.
  // What is publicly known of the others present: the bible's `public` line and
  // accepted story-bible entries of field "public" that are in force at this scene.
  const story = viewer.kind === "character" ? loadStory(book) : null;
  const publicOf = (c: (typeof castChars)[number]): string => {
    const parts = [c.public ?? "", ...(story ? bibleView(story, c.id).filter((e) => e.field === "public").map((e) => e.text) : [])].filter((x) => x.trim() !== "");
    return parts.length ? `. Publicly known: ${parts.join(" ")}` : "";
  };
  const describe = (c: (typeof castChars)[number]) => viewer.kind === "character" && c.id !== viewer.id ? `${c.name} (present in the scene)${publicOf(c)}` : `${c.name}: ${c.baseline}${c.voice && viewer.kind !== "reader" ? ` Voice: ${c.voice}` : ""}`;
  add("Characters in this scene", castChars.map((c) => ({ layer: 4, section: "Characters in this scene", id: c.id, text: describe(c), status: "approved", source: c.file, why: c.id === scene.pov ? "point-of-view character" : planned.includes(c.id) && !(d.cast.get(scene.id)?.cast ?? []).includes(c.id) ? "named in the scene's purpose (planned cast; scene not yet written)" : d.cast.get(scene.id)?.derived ? "named in the prose (derived cast)" : "in the scene cast" })));
  bump(excluded, "characters not in this scene", book.characters.length - castChars.length);

  const facts = isAuthor && opts.includeFuture ? book.facts : inForce(book, idx);
  if (!(isAuthor && opts.includeFuture)) bump(excluded, "future facts (effective after this scene)", book.facts.length - facts.length);
  const shown: ContextItem[] = [];
  for (const f of facts) {
    if (f.status === "proposed") { if (isAuthor) shown.push({ layer: 4, section: "Facts", id: f.id, text: `PROPOSED, not canon: ${factLine(f)}`, status: "proposed", source: `${book.rel}/canon/facts.yaml`, why: "author view shows proposals, labelled" }); else bump(excluded, "proposed facts (not canon)"); continue; }
    let visible: boolean;
    let why: string;
    if (isAuthor) { visible = true; why = (order.get(f.fromScene) ?? 0) > idx ? "FUTURE (author view)" : "in force at this scene"; }
    else if (viewer.kind === "reader") { visible = readerKnows(book, f, idx); why = "disclosed to the reader earlier"; }
    else { visible = viewerKnows!.has(f.id); why = viewer.kind === "narrator" ? `known to the POV character ${scene.pov}` : `known to ${viewerName.slice(10)}`; }
    if (visible) shown.push({ layer: 4, section: "Facts", id: f.id, text: `${factLine(f)}${f.visibility === "secret" ? " (secret)" : ""}`, status: "locked", source: `${book.rel}/canon/facts.yaml`, why });
    else bump(excluded, "facts not known to this viewer");
  }
  add("Facts", shown);
  if (viewer.kind === "character" && story) {
    // Personally acquired knowledge: accepted knowledge events naming this character as a recipient.
    const rows = storyKnowledgeAt(book, story, viewer.id, scene.id).filter((r) => r.event !== null);
    add("What you have learned", rows.map((r) => ({ layer: 4, section: "What you have learned", id: r.event!, text: `${r.state === "knows" ? "" : `(${r.state}) `}${r.content}${r.truth === "claimed" ? " (someone told you; unconfirmed)" : ""}`, status: "accepted", source: `${book.rel}/story/knowledge.yaml`, why: `accepted knowledge event, ${r.via}, ${r.scene}` })));
    // Relationship history as this character experiences it: accepted changes, their own perspective or shared.
    const others = book.characters.filter((c) => c.id !== viewer.id).map((c) => c.id);
    const hist = others.flatMap((o) => relationshipHistory(book, story, viewer.id, o, scene.id)).filter((r) => r.perspective === "shared" || r.perspective === viewer.id);
    add("Your relationships (history)", hist.map((r) => ({ layer: 4, section: "Your relationships (history)", id: r.id, text: `${r.members.filter((m) => m !== viewer.id).map((m) => book.characters.find((c) => c.id === m)?.name ?? m).join(", ")}, ${r.scene}, ${r.dimension}: ${r.change}`, status: "accepted", source: `${book.rel}/story/relationships.yaml`, why: r.perspective === "shared" ? "shared history" : "your own view" })));
  }
  for (const p of listProposals(book).filter((x) => x.authorDecision === "pending")) {
    if (isAuthor) items.push({ layer: 4, section: "Pending proposals", id: p.id, text: `PROPOSED (${p.kind}, ${p.origin}): ${p.rationale}`, status: "proposed", source: p.file, why: "awaiting the author; not canon" });
    else bump(excluded, "pending proposals (not canon)");
  }
  // Conflicts: two locked facts in force with the same subject and key but different values.
  const seen = new Map<string, VFact>();
  for (const f of inForce(book, idx).filter((x) => x.status === "locked")) {
    const k = `${f.subject}\u0000${f.key}`;
    const prev = seen.get(k);
    if (prev && prev.value !== f.value) conflicts.push(`${prev.id} and ${f.id} disagree on ${f.subject} / ${f.key}`);
    seen.set(k, f);
  }

  // Relationships: latest row at or before the scene for pairs in the cast; history kept, never overwritten.
  const rels: ContextItem[] = [];
  const pairs = new Map<string, typeof book.relationships[number]>();
  for (const r of book.relationships) {
    const at = order.get(r.fromScene);
    if (at === undefined || at > idx || !r.members.every((m) => cast.includes(m))) continue;
    // A character knows only relationships they are part of; others' states are narrator truth.
    if (viewer.kind === "character" && !r.members.includes(viewer.id)) { bump(excluded, "relationship records the character is not part of", 1); continue; }
    const key = [...r.members].sort().join("+");
    const cur = pairs.get(key);
    if (!cur || (order.get(cur.fromScene) ?? -1) <= at) pairs.set(key, r);
  }
  for (const r of pairs.values()) {
    const views = Object.entries(r.views).filter(([who]) => isAuthor || (viewer.kind === "character" ? who === viewer.id : viewer.kind === "narrator" ? who === scene.pov : false));
    rels.push({ layer: 4, section: "Relationships now", id: r.id, text: `${r.members.join(" & ")}: courtship ${r.courtship}; trust ${r.trust}${views.map(([w, v]) => `; ${w} sees it as: ${v}`).join("")}`, status: "locked", source: `${book.rel}/canon/relationships.yaml`, why: `latest state at or before ${scene.id}` });
  }
  add("Relationships now", viewer.kind === "reader" ? [] : rels);
  // Writing context: accepted story records and the plan, for author and narrator (drafting) views.
  // Sections appear only when there is something in them. A plan is guidance, never permission to draft.
  if (viewer.kind === "author" || viewer.kind === "narrator") {
    const st = loadStory(book);
    const srel = `${book.rel}/story`;
    add("Character development", castChars.flatMap((c) => bibleView(st, c.id).filter((e) => e.field !== "identity").map((e) => ({ layer: 4 as const, section: "Character development", id: e.id, text: `${c.name}, ${e.field}: ${e.text}`, status: "accepted" as const, source: `${srel}/characters/${c.id}.yaml`, why: "accepted bible entry" }))));
    const pairs = castChars.flatMap((a, i) => castChars.slice(i + 1).map((b) => [a.id, b.id] as const));
    add("Relationship history", pairs.flatMap(([a, b]) => relationshipHistory(book, st, a, b, scene.id)).map((r) => ({ layer: 4 as const, section: "Relationship history", id: r.id, text: `${r.members.map((m) => book.characters.find((c) => c.id === m)?.name ?? m).join(" and ")}, ${r.scene}, ${r.dimension} (${r.perspective === "shared" ? "shared" : `as ${book.characters.find((c) => c.id === r.perspective)?.name ?? r.perspective} sees it`}): ${r.change}`, status: "accepted" as const, source: `${srel}/relationships.yaml`, why: "accepted relationship change" })));
    const world = worldAt(book, st, scene.id, null);
    add("World facts in force", relevant("World facts in force", world, (w) => w.entity.name, (w) => w.attributes.map((a) => a.id)).flatMap((w) => w.attributes.filter((a) => a.kind !== "belief" || isAuthor || a.holder === scene.pov).map((a) => ({ layer: 4 as const, section: "World facts in force", id: a.id, text: `${w.entity.name}, ${a.key}: ${a.value} [${a.kind}${a.holder ? `, ${book.characters.find((c) => c.id === a.holder)?.name ?? a.holder}'s belief, not fact` : ""}${a.at ? `, at ${a.at}` : ""}]`, status: "accepted" as const, source: `${srel}/world.yaml`, why: a.kind === "estimate" ? "an estimate, not a measurement" : "accepted world record" }))));
    const plan = loadPlan(book).entries;
    add("Scene card", plan.filter((e) => e.type === "card" && e.scene === scene.id && e.status === "accepted").map((e) => ({ layer: 5 as const, section: "Scene card", id: e.id, text: [e.entry ? `enters ${e.entry}` : "", e.exit ? `leaves ${e.exit}` : "", e.wordBudget ? `about ${e.wordBudget} words` : "", e.pacing ?? ""].filter(Boolean).join("; "), status: "plan" as const, source: `${srel}/plan.yaml`, why: "accepted scene card (guidance, not permission)" })));
    add("Book development", plan.filter((e) => e.type === "development" && (e.status === "accepted" || e.status === "open")).map((e) => ({ layer: 4 as const, section: "Book development", id: e.id, text: `${e.topic}${e.status === "open" ? " (OPEN: undecided; do not resolve it in the draft)" : ""}: ${e.text}`, status: (e.status === "open" ? "proposed" : "accepted") as "proposed" | "accepted", source: `${srel}/plan.yaml`, why: e.status === "open" ? "an open question the author has kept open" : "decided by the author" })));
    const order = new Map(book.scenes.map((s, i) => [s.id, i]));
    add("Promises in play", plan.filter((e) => e.type === "setup" && e.status === "accepted" && e.scene && (order.get(e.scene) ?? 99) <= idx && (!e.payoffScene || (order.get(e.payoffScene) ?? -1) >= idx)).map((e) => ({ layer: 5 as const, section: "Promises in play", id: e.id, text: `${e.text} (set up in ${e.scene}${e.payoffScene ? `; pays off in ${e.payoffScene}` : "; no payoff planned yet"})`, status: "plan" as const, source: `${srel}/plan.yaml`, why: "accepted setup" })));
  }

  // Threads, setups and motifs.
  if (viewer.kind !== "character") {
    add("Open threads and setups", book.threads.filter((t) => t.kind !== "motif" && t.status === "open" && (t.setupIn === null || (order.get(t.setupIn) ?? Infinity) <= idx || isAuthor)).map((t) => ({ layer: 4, section: "Open threads and setups", id: t.id, text: `${t.summary}${t.payoffIn ? ` (pays off in ${t.payoffIn})` : ""}`, status: "locked", source: `${book.rel}/canon/threads.yaml`, why: "open thread already set up" })));
    add("Deliberate motifs", book.threads.filter((t) => t.kind === "motif").map((t) => ({ layer: 4, section: "Deliberate motifs", id: t.id, text: `${t.summary}${t.phrase ? ` (phrase: "${t.phrase}")` : ""}`, status: "locked", source: `${book.rel}/canon/threads.yaml`, why: "intentional repetition; keep it" })));
  }
  add("Locations", (viewer.kind === "character" || viewer.kind === "reader" ? book.locations : relevant("Locations", book.locations, (l) => l.name, (l) => [l.id])).map((l) => ({ layer: 4, section: "Locations", id: l.id, text: `${l.name}: ${l.summary}`, status: "locked", source: `${book.rel}/canon/locations.yaml`, why: "book location" })));
  const tlVisible = (e: (typeof book.timeline)[number]) => isAuthor || viewer.kind === "reader" ? e.knownBy.length === 0 || isAuthor : e.knownBy.length === 0 || e.knownBy.includes(viewer.kind === "character" ? viewer.id : scene.pov);
  bump(excluded, "timeline events not known to this viewer", book.timeline.filter((e) => e.storyDay <= scene.storyDay && !tlVisible(e)).length);
  add("Timeline so far", book.timeline.filter((e) => e.storyDay <= scene.storyDay && tlVisible(e)).map((e) => ({ layer: 4, section: "Timeline so far", id: e.id, text: `Day ${e.storyDay}: ${e.summary}`, status: "locked", source: `${book.rel}/canon/timeline.yaml`, why: "on or before this story day" })));

  // Layer 5: scene context.
  // A character's story so far is only the scenes they were in: the plans of other scenes can carry
  // what they do not know.
  const allPrev = book.scenes.slice(0, idx);
  const prev = viewer.kind === "character" ? allPrev.filter((s) => (d.cast.get(s.id)?.cast ?? [s.pov]).includes(viewer.id)) : allPrev;
  if (allPrev.length > prev.length) bump(excluded, "earlier scenes the character was not in", allPrev.length - prev.length);
  // A scene's purpose is the author's plan. It can say what one person hides from another, so no character receives it.
  const plan = (s: { purpose: string }): string => (viewer.kind === "character" ? "" : s.purpose);
  if (viewer.kind === "character") bump(excluded, "scene plans (the author's, not part of a character's knowledge)", prev.length + 1);
  add("Story so far", prev.slice(-Math.max(1, budget)).map((s) => ({ layer: 5, section: "Story so far", id: s.id, text: `${s.id} (POV ${s.pov}, day ${s.storyDay})${plan(s) ? `: ${plan(s)}` : ""}`, status: "plan", source: s.file, why: "earlier scene in reading order (its plan, not its approval)" })));
  if (prev.length > budget) bump(omitted, "Story so far", prev.length - budget);
  const st = derive(book).states.filter((x) => cast.includes(x.characterId) && (order.get(x.fromScene) ?? Infinity) <= idx);
  const latest = new Map<string, typeof st[number]>();
  for (const x of st) latest.set(x.characterId, x);
  add("Current character states", [...latest.values()].filter((x) => viewer.kind !== "character" || x.characterId === viewer.id).filter(() => viewer.kind !== "reader").map((x) => ({ layer: 5, section: "Current character states", id: `${x.characterId}@${x.fromScene}`, text: `${x.characterId}: ${x.condition}`, status: "derived", source: `${book.rel}/canon/states.yaml`, why: "latest state at or before this scene" })));
  for (const x of instructions) items.push({ layer: 5, section: "Your instruction", id: x.id, text: `${x.instruction}${x.paragraphs ? ` (paragraphs ${x.paragraphs.join("-")} only)` : ""}`, status: "author-note", source: x.file, why: "your active, single-use instruction for this scene" });
  items.push({ layer: 5, section: "This scene", id: scene.id, text: `POV ${scene.pov}; story day ${scene.storyDay}; cast ${cast.join(", ")}${plan(scene) ? `. Purpose: ${plan(scene)}` : ""}${scene.handoff ? `. AUTHOR-REQUIRED passage ${scene.handoff.id} (${scene.handoff.status}): the assistant does not write it.` : ""}`, status: "plan", source: scene.file, why: "target scene" });
  // A character never gets the whole scene: in a table read each participant receives only the
  // paragraphs they are present for, separately (tableread.ts).
  if ((opts.task === "revise" || opts.task === "review" || opts.task === "table-read") && viewer.kind !== "character") {
    const text = canonicalProse(scene.body).trim();
    items.push({ layer: 5, section: "Current prose", id: scene.proseHash, text: text === "" ? "(no prose yet)" : text, status: "author-note", source: scene.file, why: "the text under revision or review" });
  }

  // Missing required material.
  for (const r of d.requires.get(scene.id) ?? []) if (!order.has(r)) missing.push(`required scene ${r} is not in the reading order`);
  for (const l of scene.learns) if (!book.facts.some((f) => f.id === l)) missing.push(`learns ${l}: no such fact`);
  for (const c of scene.claims) if (!book.facts.some((f) => f.id === c.factId)) missing.push(`claims ${c.factId}: no such fact`);
  if (!book.characters.some((c) => c.id === scene.pov)) missing.push(`POV character ${scene.pov} has no bible record`);

  // True but not known to each participant (author and narrator views only).
  const hiddenTruths: Record<string, string[]> = {};
  if (viewer.kind === "author" || viewer.kind === "narrator") {
    for (const cid of cast) {
      const k = knows(cid);
      hiddenTruths[cid] = inForce(book, idx).filter((f) => f.status === "locked" && !k.has(f.id)).map((f) => f.id);
    }
  }
  return { book: book.id, scene: scene.id, task: opts.task, viewer: viewerName, items, omitted, excluded, conflicts, missing, hiddenTruths, refused, ...(viewer.kind === "author" || viewer.kind === "narrator" ? { leftOut } : {}) };
}

/**
 * A short fingerprint of everything a drafting pack was built from. If records change after the pack
 * was read, the fingerprint changes, and a write made from the old pack can be refused. The instruction itself
 * is left out, because it is normally recorded after the context has been read.
 */
export function contextBasis(p: ContextPack): string {
  return `ctx:${sha256(JSON.stringify({ ...p, items: p.items.filter((i) => i.section !== "Your instruction") })).slice(0, 16)}`;
}

export function renderPack(p: ContextPack): string {
  const out: string[] = [];
  out.push(`# Context pack: ${p.book} / ${p.scene}`);
  out.push(`Task: ${p.task}. Viewer: ${p.viewer}. Deterministic selection; no model involved.`);
  const layers = ["", "1 Author profile", "2 Genre", "3 Series lore", "4 Book lore", "5 Scene"];
  let lastSection = "";
  for (const it of p.items) {
    if (it.section !== lastSection) {
      out.push("", `## ${it.section} (layer ${layers[it.layer]})`);
      lastSection = it.section;
    }
    out.push(`- ${it.text}  \n  _${it.status}; ${it.id}; ${it.source}; ${it.why}_`);
  }
  if (Object.keys(p.hiddenTruths).length) {
    out.push("", "## True but not known (do not let these characters know or say them)");
    for (const [c, f] of Object.entries(p.hiddenTruths)) out.push(`- ${c}: ${f.length ? f.join(", ") : "none"}`);
  }
  if (p.items.some((i) => i.section === "Your style guidance")) out.push("", `Order of authority: ${PRECEDENCE}`);
  if (p.conflicts.length) out.push("", "## Conflicts", ...p.conflicts.map((c) => `- ${c}`));
  if (p.missing.length) out.push("", "## Missing", ...p.missing.map((c) => `- ${c}`));
  out.push("", "## Omitted by budget", ...(Object.keys(p.omitted).length ? Object.entries(p.omitted).map(([k, v]) => `- ${k}: ${v}`) : ["- none"]));
  out.push("", "## Excluded by rule", ...(Object.keys(p.excluded).length ? Object.entries(p.excluded).filter(([, v]) => v > 0).map(([k, v]) => `- ${k}: ${v}`) : ["- none"]));
  if (p.refused.length) out.push("", "## Refused (belongs to another author)", ...p.refused.map((r) => `- ${r}`));
  out.push("");
  return out.join("\n");
}
