/** The commands for drafts, copies, series, import and long-form continuity. Deterministic; dispatched from cli.ts. */
import * as fs from "node:fs";
import * as path from "node:path";
import { AuthorityError, AuthorPresence } from "./authoring.js";
import type { Io } from "./cli.js";
import { applyRestore, compareDrafts, dialogueOf, draftWords, LINEAGE, listDrafts, newDraft, planRestore, recoverDraft, removedSince, renderDrafts, sceneVersions, viewDraft, workingDraft, type Lineage, type RestoreAsk } from "./drafts.js";
import { countWords, renderHunk, renderSideBySide } from "./align.js";
import { makeCopy, restoreCopy, verifyCopy } from "./copy.js";
import { addSeriesBook, characterAt, conflictsIn, decideSeries, fileSourced, knowledgeAt, linkCharacter, loadUniverse, newSeries, newSeriesCharacter, possibleLinks, proposeSeries, tiesAt, Timeline, truthsAt, unawareOf, type SeriesFile } from "./universe.js";
import { copyBook, importSource, listSources, makeBook, ROLES, sourceReport, sourceText, type Role } from "./importer.js";
import { continuity, dueReviews, renderContinuity, renderResume, resume, settleReview } from "./continuity.js";
import { decodeStrict, paragraphs } from "./text.js";
import { loadBook as loadBookFor } from "./load.js";
import { parseYaml, toPlain, type Plain } from "./yaml.js";

export const LONGFORM_COMMANDS: readonly string[] = ["draft", "copy", "series", "import", "resume", "continuity"];
export const LONGFORM_HELP = `DRAFTS, SERIES AND LONG BOOKS
  fw resume <book>                         where the book stands, read from its files (start any new conversation here)
  fw continuity <book>                     early, middle and recent scenes compared; counts, not judgements
  fw continuity <book> reviewed <10000|25000|50000> --words "<your words>"
  fw draft <book> [list|words|recover]     the drafts of a book; how much is unchanged from the draft before
  fw draft <book> new --name "<name>" [--from-outline] --words "<your words>"   keep this draft untouched and start another
  fw draft <book> show <draft> <scene> [--dialogue]
  fw draft <book> compare <draft> [<draft>|working] [--chapter N] [--scene id] [--dialogue] [--side-by-side] [--summary]
  fw draft <book> removed <draft>          what was taken out, and which later scenes are recorded as relying on it
  fw draft <book> history <scene>          every kept version of a scene
  fw draft <book> restore <draft> <scene> [--take A-B] [--over C-D | --after N] [--expect rst:... --words "<your words>"]
  fw copy make|check|restore               a complete verified copy of the project in another folder, and back
  fw series list|new|add-book|new-character|link|show|at|propose|decide|conflicts|matches ...
  fw import <series> <file> --role <role>  keep a file or saved Notion answer as a source; [list|show|book|record|copy-book]`;

function opt(args: string[], name: string): string | null { const i = args.indexOf(name); if (i < 0) return null; const v = args[i + 1]; if (v === undefined || v.startsWith("--")) throw new AuthorityError("USAGE", `${name} needs a value`); args.splice(i, 2); return v; }
function flag(args: string[], name: string): boolean { const i = args.indexOf(name); if (i < 0) return false; args.splice(i, 1); return true; }
function range(v: string | null, name: string): readonly [number, number] | null { if (v === null) return null; const m = /^(\d+)(?:-(\d+))?$/.exec(v); if (!m) throw new AuthorityError("USAGE", `${name} is a number or a range such as 4-6`); return [Number(m[1]), Number(m[2] ?? m[1])]; }
function noMore(args: readonly string[]): void { const x = args.find((a) => a.startsWith("--")); if (x) throw new AuthorityError("USAGE", `unknown option ${x}`); }

type Decide = (act: string, expected: string) => { kind: "terminal"; who: string } | { kind: "transcribed"; words: string };

export function longform(cmd: string, vault: string, args: string[], io: Io, slugOf: (v: string | undefined) => string, presence: (act: string, expected: string) => AuthorPresence): number {
  const words = opt(args, "--words");
  const by: Decide = (act, expected) => (io.isTTY && !words ? { kind: "terminal", who: presence(act, expected).confirmed } : { kind: "transcribed", words: words ?? "" });
  const say = (s: string) => io.out(s.endsWith("\n") ? s : `${s}\n`);
  switch (cmd) {
    case "resume": say(renderResume(resume(vault, slugOf(args[0])))); return 0;
    case "continuity": {
      const slug = slugOf(args.shift());
      if (args[0] === "reviewed") { const n = Number(args[1]); settleReview(vault, slug, n, by(`note that you looked back at ${n} words`, `reviewed ${n}`), io.clock); say("Noted. It will not be mentioned again."); return 0; }
      say(renderContinuity(continuity(vault, slug)));
      for (const d of dueReviews(vault, slug)) say(`This book has passed ${d.words} words. Looking back here is optional; say so if you would rather not be reminded.`);
      return 0;
    }
    case "draft": return draftCommand(vault, slugOf(args.shift()), args, io, by, say);
    case "copy": {
      const sub = args.shift(), a = args.shift(), b = args.shift();
      if (sub === "make" && a) { const r = makeCopy(vault, path.resolve(a), io.clock); say(`Copied and checked ${r.files} files (${r.bytes} bytes). The copy is not encrypted. Its record is ${r.manifestSha.slice(0, 16)}.`); return 0; }
      if (sub === "check" && a) { const r = verifyCopy(path.resolve(a)); say(`The copy is complete and unchanged: ${r.files} files.`); return 0; }
      if (sub === "restore" && a && b) { const r = restoreCopy(path.resolve(a), path.resolve(b)); say(`Restored and checked ${r.files} files into a new project folder. The project you copied from was not touched.`); return 0; }
      throw new AuthorityError("USAGE", "fw copy make <new folder> | check <copy> | restore <copy> <new folder>");
    }
    case "series": return seriesCommand(vault, args, io, by, say, slugOf);
    case "import": return importCommand(vault, args, io, say);
  }
  throw new AuthorityError("USAGE", cmd);
}

function draftCommand(vault: string, slug: string, args: string[], io: Io, by: Decide, say: (s: string) => void): number {
  const sub = args.shift() ?? "list";
  const dialogue = flag(args, "--dialogue");
  switch (sub) {
    case "list": {
      const b = loadBookFor(vault, slug), w = workingDraft(b);
      say(`Working draft: "${w.name}"${w.parent ? ` (${w.lineage === "continues" ? "continued from" : "rebuilt from the outline after"} ${w.parent})` : ""}`);
      for (const d of listDrafts(b)) say(`${d.id} "${d.name}", kept ${d.at.slice(0, 10)}${d.damaged.length ? "  DAMAGED: it is not used" : ""}`);
      return 0;
    }
    case "new": {
      const name = opt(args, "--name") ?? "", lineage: Lineage = flag(args, "--from-outline") ? LINEAGE[1] : LINEAGE[0];
      noMore(args);
      const r = newDraft(vault, slug, { name, lineage, src: by(`keep the present draft of ${slug} and start "${name}"`, `start ${name}`), clock: io.clock });
      say(`"${r.kept.name}" is kept untouched as ${r.kept.id}. You are now working on "${r.working.name}".`);
      if (lineage === "rebuild-from-outline") say(`${r.emptied} scene(s) start empty. What happened in the earlier prose is not carried into this draft.${r.carried.length ? ` Carried over for you to check: ${r.carried.join("; ")}.` : ""}`);
      return 0;
    }
    case "recover": say(recoverDraft(vault, slug, io.clock)); return 0;
    case "words": { const n = draftWords(vault, slug); say(n.parent ? `${n.total} words: ${n.inherited} unchanged from ${n.parent}, ${n.changedOrNew} in paragraphs that are new or changed.` : `${n.total} words. This draft has no earlier draft to compare with.`); return 0; }
    case "history": { for (const v of sceneVersions(vault, slug, args[0] ?? "")) say(`${v.at ? v.at.slice(0, 16).replace("T", " ") : "now             "}  ${v.from}  ${v.words} words`); return 0; }
    case "show": {
      const s = viewDraft(vault, slug, args[0] ?? "").scenes.find((x) => x.id === args[1]);
      if (!s) throw new Error(`SCENE_UNKNOWN: ${args[1] ?? ""} is not in that draft`);
      say((dialogue ? dialogueOf(s.body) : paragraphs(s.body)).map((p, i) => `${i + 1}. ${p}`).join("\n\n") || "(no text)");
      return 0;
    }
    case "compare": {
      const ch = opt(args, "--chapter"), scene = opt(args, "--scene"), side = flag(args, "--side-by-side"), summary = flag(args, "--summary");
      noMore(args);
      if (!args[0]) throw new AuthorityError("USAGE", "fw draft <book> compare <draft> [<draft>]");
      say(renderDrafts(compareDrafts(vault, slug, args[0], args[1] ?? "working", { dialogue, ...(ch ? { chapter: Number(ch) } : {}), ...(scene ? { scene } : {}) }), { sideBySide: side, summary }));
      return 0;
    }
    case "removed": {
      const r = removedSince(vault, slug, args[0] ?? "");
      if (!r.length) { say("Nothing from that draft is missing from the present one."); return 0; }
      for (const x of r) { say(`${x.scene}: ${x.wholeScene ? "the whole scene" : `${x.passages.length} passage(s)`}, ${countWords(x.passages.join(" "))} words. Kept in the earlier draft.`); for (const d of x.dependents) say(`  - ${d.scene ? `${d.scene} ` : ""}${d.why}`); }
      say("This comes from your records. A scene can rely on removed material without a record saying so.");
      return 0;
    }
    case "restore": {
      const take = range(opt(args, "--take"), "--take"), over = range(opt(args, "--over"), "--over"), after = opt(args, "--after"), expect = opt(args, "--expect"), side = flag(args, "--side-by-side");
      noMore(args);
      const ask: RestoreAsk = { draft: args[0] ?? "", scene: args[1] ?? "", ...(take ? { paragraphs: take } : {}), ...(over ? { replace: over } : {}), ...(after !== null ? { after: Number(after) } : {}) };
      if (!expect) { const p = planRestore(vault, slug, ask); say(`${side ? renderSideBySide(p.before, p.after) : renderHunk(p.before, p.after)}\nOnly this would change in ${p.scene}. Nothing has been written. To do it: add --expect ${p.id} --words "<your words>"`); return 0; }
      const r = applyRestore(vault, slug, ask, { expect, src: by(`restore earlier text in ${ask.scene}`, `restore ${expect}`), clock: io.clock });
      say(`Restored in ${r.file}. The version it replaced is kept as ${r.kept}.`);
      return 0;
    }
  }
  throw new AuthorityError("USAGE", "fw draft <book> list|new|show|compare|removed|history|restore|words|recover");
}

function seriesCommand(vault: string, args: string[], io: Io, by: Decide, say: (s: string) => void, slugOf: (v: string | undefined) => string): number {
  const sub = args.shift() ?? "list";
  if (sub === "list") { const d = path.join(vault, "series"); const all = fs.existsSync(d) ? fs.readdirSync(d).filter((n) => fs.existsSync(path.join(d, n, "series.yaml"))) : []; say(all.map((s) => { const u = loadUniverse(vault, s); return `${s}: ${u.title}, ${u.books.length} book(s), ${u.characters.length} continuing character(s)`; }).join("\n") || "No series yet."); return 0; }
  const s = args.shift();
  if (!s) throw new AuthorityError("USAGE", "fw series <command> <series> ...");
  const file = (v: string | null): SeriesFile => { if (!v || !/^(relationships|truths|knowledge|decisions|characters\/ch-[a-z0-9-]+)$/.test(v)) throw new AuthorityError("USAGE", "--file is relationships, truths, knowledge, decisions or characters/<ch-id>"); return v as SeriesFile; };
  switch (sub) {
    case "new": newSeries(vault, s, opt(args, "--title") ?? "", io.clock); say(`Series "${s}" started.`); return 0;
    case "add-book": addSeriesBook(vault, s, slugOf(args[0]), opt(args, "--after"), io.clock); say("Added to the series, in story order."); return 0;
    case "new-character": newSeriesCharacter(vault, s, opt(args, "--id") ?? "", opt(args, "--name") ?? "", io.clock); say("Added. Nothing is assumed about them."); return 0;
    case "link": { const [id, target] = args; const [bk, ch] = (target ?? "").split("/"); if (!id || !bk || !ch) throw new AuthorityError("USAGE", "fw series link <series> <ch-id> <book>/<ch-id>"); linkCharacter(vault, s, id, slugOf(bk), ch, by(`${ch} in ${bk} is ${id}`, `link ${id}`), io.clock); say(`Linked: ${target} is ${id}.`); return 0; }
    case "show": {
      const u = loadUniverse(vault, s);
      say(`${u.title}\nBooks in story order: ${u.books.map((b) => b.book).join(", ") || "none"}`);
      const all = [...u.characters.flatMap((c) => [...c.names, ...c.entries]), ...u.ties, ...u.truths, ...u.knowledge, ...u.decisions];
      for (const c of u.characters) say(`- ${c.name} [${c.id}] appears in ${c.appearsAs.join(", ") || "no linked book"}`);
      say(`Records: ${all.filter((r) => r.status === "accepted").length} established, ${all.filter((r) => r.status === "proposed").length} waiting for you.`);
      for (const r of all.filter((x) => x.status === "proposed")) say(`  ${r.id} (${r.class}): ${r.text}${r.note ? ` [${r.note}]` : ""}`);
      for (const p of u.problems) say(`Record problem: ${p}`);
      return 0;
    }
    case "at": {
      const [who, point] = args; if (!who || !point) throw new AuthorityError("USAGE", "fw series at <series> <ch-id> <point>");
      const u = loadUniverse(vault, s), t = new Timeline(vault, u.books), c = characterAt(u, t, who, point);
      say(`${c.character.name}, ${point}`);
      for (const n of c.names) say(`  ${n.form}: "${n.text}"${n.by ? ` (used by ${n.by})` : ""} [${n.id}]`);
      for (const e of c.lasting) say(`  ${e.aspect}${e.historical ? " (earlier in life)" : ""}: ${e.text} [${e.id}]`);
      for (const e of c.now) say(`  NOW ${e.aspect}: ${e.text} [${e.id}]`);
      for (const k of knowledgeAt(u, t, who, point)) say(`  ${k.state}${k.basis === "inferred" ? " (worked out)" : ""}: ${k.text} [${k.id}]`);
      for (const x of truthsAt(u, t, point)) if (unawareOf(u, t, x.about, [who], point).length) say(`  DOES NOT KNOW: ${x.about} [${x.id}]`);
      for (const r of tiesAt(u, t, [who], point)) say(`  with ${r.members.filter((m) => m !== who).join(", ")}, ${r.dimension} (${r.perspective === "shared" ? "shared" : `${r.perspective}'s side`}): ${r.text} [${r.id}]`);
      return 0;
    }
    case "propose": { const f = file(opt(args, "--file")), from = opt(args, "--record"); const m = from ? toPlain(parseYaml(decodeStrict(fs.readFileSync(path.resolve(from))))) : null; if (typeof m !== "object" || m === null || Array.isArray(m)) throw new AuthorityError("USAGE", "--record is a YAML file with one record"); say(`Suggested as ${proposeSeries(vault, s, f, m as Record<string, Plain>, io.clock)}. It has no effect until you accept it.`); return 0; }
    case "decide": { const [id, d] = args; if (!id || (d !== "accept" && d !== "reject")) throw new AuthorityError("USAGE", "fw series decide <series> <id> accept|reject"); decideSeries(vault, s, id, d === "accept" ? "accepted" : "rejected", by(`${d} ${id}`, `${d} ${id}`), io.clock); say(`${id} ${d}ed.`); return 0; }
    case "conflicts": { const u = loadUniverse(vault, s); const c = conflictsIn(u, new Timeline(vault, u.books)); say(c.map((x) => `${x.about}: ${x.a} "${x.texts[0]}" / ${x.b} "${x.texts[1]}"`).join("\n") || "No recorded disagreements."); return 0; }
    case "matches": { const m = possibleLinks(vault, loadUniverse(vault, s)); say(m.map((x) => `Is ${x.name} (${x.book}/${x.character}) the same person as ${x.candidates.join(" or ")}? To say yes: fw series link ${s} ${x.candidates[0]} ${x.book}/${x.character}`).join("\n") || "No unlinked characters share a name with a series character."); return 0; }
  }
  throw new AuthorityError("USAGE", "fw series list|new|add-book|new-character|link|show|at|propose|decide|conflicts|matches");
}

function importCommand(vault: string, args: string[], io: Io, say: (s: string) => void): number {
  const s = args.shift(), what = args.shift();
  if (!s || !what) throw new AuthorityError("USAGE", "fw import <series> <file>|list|show|book|record|copy-book ...");
  switch (what) {
    case "list": {
      const r = sourceReport(vault, s);
      for (const x of r.sources) { say(`${x.id} "${x.title}" (${x.role}, version ${x.version}${x.replaces ? `, replaces ${x.replaces}` : ""}): ${x.completeness}, ${x.words} words${x.damaged ? ". DAMAGED: not used" : ""}`); for (const p of x.problems) say(`    missing or doubtful: ${p}`); for (const n of x.notes) say(`    ${n}`); if (r.derived[x.id]) say(`    used by: ${r.derived[x.id]!.join(", ")}`); }
      for (const m of r.missing) say(`Not imported: ${m.type} "${m.title}", named in ${m.from}`);
      for (const u of r.unfinished) say(`${u} was interrupted. It is ignored; import the file again.`);
      if (!r.sources.length) say("No sources yet.");
      return 0;
    }
    case "show": say(sourceText(vault, s, args[0] ?? "")); return 0;
    case "book": {
      const slug = opt(args, "--slug") ?? "", title = opt(args, "--title") ?? "", prev = flag(args, "--previous-draft"); noMore(args);
      const r = makeBook(vault, s, args[0] ?? "", { slug, title, standing: prev ? "previous-draft" : "reference", clock: io.clock });
      say(`"${title}": ${r.chapters} chapter(s), ${r.scenes} scene(s), ${r.words} words, read back and checked against the source. ${prev ? "It is an earlier draft and is not canon." : "It is kept for reference and is not written in."}`);
      for (const n of r.notes) say(`  ${n}`);
      return 0;
    }
    case "record": {
      const src = listSources(vault, s).find((x) => x.id === args[0]); if (!src) throw new Error(`SOURCE_UNKNOWN: ${args[0] ?? ""}`);
      const f = opt(args, "--file") ?? "", from = opt(args, "--record"); if (!from || !/^(relationships|truths|knowledge|decisions|characters\/ch-[a-z0-9-]+)$/.test(f)) throw new AuthorityError("USAGE", "fw import <series> record <SRC-id> --file <register> --record <file.yaml>");
      const m = toPlain(parseYaml(decodeStrict(fs.readFileSync(path.resolve(from))))) as Record<string, Plain>;
      const r = fileSourced(vault, s, f as SeriesFile, m, { id: src.id, role: src.completeness === "COMPLETE" ? src.role : "incomplete", text: sourceText(vault, s, src.id) }, io.clock);
      say(`${r.id}: ${r.accepted ? "established" : "waiting for you"}, because ${r.reason}.`);
      return 0;
    }
    case "copy-book": { const r = copyBook(vault, args[0] ?? "", opt(args, "--slug") ?? "", io.clock); say(`Copied and checked ${r.files} files, with their scene IDs and records.`); return 0; }
  }
  const role = opt(args, "--role") ?? ""; noMore(args);
  if (!(ROLES as readonly string[]).includes(role)) throw new AuthorityError("USAGE", `--role is one of ${ROLES.join(", ")}`);
  const r = importSource(vault, s, what, { role: role as Role, clock: io.clock });
  say(`${r.source.id} "${r.source.title}": ${{ new: "kept", unchanged: "already kept; nothing changed", "new-version": `kept as version ${r.source.version}; ${r.source.replaces} is still there and anything made from it is unchanged` }[r.result]}. ${r.source.completeness}, ${r.source.words} words.`);
  for (const p of r.source.problems) say(`  missing or doubtful: ${p}`);
  if (r.sameTextAs.length) say(`  Its text is the same as ${r.sameTextAs.join(", ")}. Both are kept; say which one is the master.`);
  return 0;
}
