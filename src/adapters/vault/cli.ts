/**
 * `fw`: author-facing commands for a FictionWriter vault.
 *
 * This program is deterministic. It never generates or rewrites prose and never calls a model.
 * Four kinds of action are kept apart:
 *   READ      books, status, plan, character, relationship, knows, context, proposals, scopes,
 *             issues, changes, check: change nothing.
 *   RECORD    authorise (records the author's drafting instruction), propose, reading-copy,
 *             new-book, tableread record: write only new or disposable files.
 *   WRITE     write: puts prose that a model produced into one scene,
 *             only under an active single-use scope.
 *   AUTHOR    approve, accept, reject, withdraw: refused unless run interactively in the
 *             author's own terminal with a typed confirmation.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { listBooks, loadBook, readMarker, derive, type VBook } from "./load.js";
import { appliesTo, checkBook, latestApproval } from "./check.js";
import { applyReadingEdits, compareReadingCopy, explainStop, makeReadingCopy, readingStatus, ReadingCopyStop, renderComparison } from "./reading.js";
import { assembleContext, contextBasis, renderPack, type Viewer, type Task } from "./context.js";
import { whyReport, renderWhy } from "./why.js";
import { addLesson, compareRevision, LESSON_SOURCES, loadLessons, previewAnnotations, proposeFromLessons, renderAnnotationPreview, saveAnnotations, updateLesson, type LessonSource } from "./learning.js";
import { addReference, amendRule, orphanedExceptions, reattachException, compareVersions, decideReference, historyOf, profileByLayer, proposePreference, resolveGuidance } from "./preferences.js";
import { reconcile, acceptBatch, renderReconciliation } from "./reconcile.js";
import { authorise, writeProse, listScopes, listProposals, propose, decideProposal, approve, withdrawScope, restoreBefore, AuthorPresence, AuthorityError, type ProposalKind } from "./authoring.js";
import { sceneView, renderView, selectPassage, renderDiff, SelectionError } from "./passage.js";
import { perceive, presenceOf, renderPerceived, auditInput } from "./perception.js";
import { safeWrite, recover, replaceFile, ConcurrentChangeError, rawSha } from "./write.js";
import { parseYaml, toPlain, serialiseYaml, type Plain } from "./yaml.js";
import { decodeStrict } from "./text.js";
import { ADAPTER_CODES } from "./findings.js";
import { reviewProse, renderReview } from "./prose-review.js";
import { initVault, newBlankBook, addScene, setGenre } from "./setup.js";
import { runEditorial, saveEditorial, renderEditorial, respondEditorial, reassessEditorial, loadEditorial, RESPONSES, type Response as EdResponse } from "./editorial.js";
import { planReport, proposePlan, decidePlan, impactOf, renderImpact, DEV_TOPICS } from "./planning.js";
import { loadStyle, measureProfile, addEvidence, proposeRule, decideRule, listVersions, rollback, QUALITY, PROVENANCE, RULE_KINDS, RULE_TYPES, RULE_LAYERS, ORIGINS, type Field, type Origin, type RuleLayer, type RuleType } from "./style.js";
import { loadStory, storyFindings, knowledgeAt, renderKnowledge, worldAt, relationshipHistory, bibleView, proposeStory, decideStory, newCharacter, adoptCharacter, loadReviewExceptions, addReviewException, type StoryFile } from "./story.js";
import { explainAll, explainIssue, renderDiagnostic, applyPatches } from "../../explain/explain.js";
import { validate } from "../../core/report.js";
import { explainStoryFinding, explainVaultFinding, renderPlainFinding } from "./explain-findings.js";
import { longform, LONGFORM_COMMANDS, LONGFORM_HELP } from "./longform-cli.js";
import { runTableRead, renderTableRead, saveTableRead, recordResponse, participantInputUnchecked, type Note as TrNote, type ResponseKind } from "./tableread.js";

export interface Io {
  readonly out: (s: string) => void;
  readonly err: (s: string) => void;
  readonly isTTY: boolean;
  readonly readLine: () => string;
  readonly clock: () => Date;
}

const HELP = `fw: FictionWriter vault commands (deterministic; no AI inside)

READ (change nothing)
  fw books                                 show my books
  fw status <book>                         project status at a glance
  fw plan <book>                           the scene plan in reading order
  fw character <book> <character-id>       a character: identity, states, relationships
  fw relationship <book> <relationship-id> a relationship's full history
  fw knows <book> <character-id> <scene>   what a character knows at a scene
  fw context <book> <scene> [--task draft|revise|review] [--as author|narrator|reader|<character-id>] [--budget N]
  fw why <book> <scene> ["<word or id>"]     why something is or is not in the drafting context, who knows what, what is left to you
  fw proposals <book>                      proposed lore changes awaiting you
  fw scopes <book>                         drafting instructions and whether they are used
  fw issues <book>                         unresolved findings and editorial issues
  fw changes <book>                        what changed since your last approval
  fw check <book> [--json]                 validate the book (engine plus vault checks)
  fw scene <book> <scene>                  one scene at a glance: plan, status, approval, lore waiting, issues
  fw view <book> <scene> [--full]          the scene with paragraph numbers and anchors (not written into the file)
  fw select <book> <scene> <4|4-6|p:anchor> [--expect <version>]   preview a passage before asking for a revision
  fw presence <book> <scene>               who is taken to be present in each paragraph, and how sure that is
  fw reconcile <book> <scene> [--json]     after a draft or revision: what changed, sorted into automatic, routine, material and uncertain (experimental)

RECORD (new or disposable files only)
  fw authorise <book> <scene> [<scene>...] --instruction "<your words>" [--mode collaborative|directed] [--paragraphs A-B|p:anchor] [--expect <version>] [--expires-in <hours>] [--replace]
  fw propose <book> --kind fact|state|relationship|timeline|thread|perception --record <file.yaml> --rationale "<why>" [--scene <id>] [--origin assistant|author|table-read]
  fw reading-copy <book>                   write _generated/reading-copy.md (labelled, not a release); stops if you have edited it
  fw reading-copy <book> status | compare [--side-by-side]   whether you edited it, and your edits next to their scenes
  fw reading-copy <book> apply --expect <cmp:...> [--scenes a,b] --words ".."   put your edits back into the scenes you saw
  fw reading-copy <book> --set-aside       keep the edited copy under another name and make a fresh one
  fw new-book <slug> --title "<title>" --id <bk-id> [--genre <genre>]
  fw tableread <book> <scene> [--characters a,b] [--participants scripted]   deterministic table read (test doubles)
  fw tableread-export <book> --scene <id> [--paragraphs a-b] | --chapter <n> [--characters a,b]   exact packs + MANIFEST
  fw tableread-input <book> <scene> <character> [--out <file>]   exactly what one participant may receive, audited
  fw tableread-import <book> <scene> --from <notes.json>   notes from external participants, each given only its own input pack
  fw tableread-respond <book> <TR-id> <note-key> agree|disagree|will-revise|intended|later [--comment "<words>"]
  fw recover [--apply]                     diagnose or resolve interrupted writes

WRITE (assistant prose, one scene, one scope)
  fw write <book> <scene> --scope <SCOPE-id> --from <file.md> [--model <name>] [--preview] [--context <ctx:...>]
         --context refuses the write if the records changed since that context was read
         --preview shows the paragraph-by-paragraph difference and writes nothing (the scope stays unused)

AUTHOR ONLY (your own terminal; asks you to type a confirmation)
  fw approve <book>
  fw accept <book> <PRP-id>
  fw reject <book> <PRP-id>
  fw editorial <book> <scene> [--save] [--json]   located, version-bound editorial findings; positives kept; never rewrites
  fw editorial-respond <book> <ER-id> <E-id> <response> [--text ".."]   discussion is kept
  fw better <book> <ER-id>              reassess after revision: resolved, still there, stale, new
  fw init-vault <new empty folder> --author au-.. --author-name ".." --name ".."
  fw new-book <slug> --title ".." --id bk-.. --blank [--genre mystery] [--chapters "One|Two"] [--profile fiction-1]   a book with nothing assumed; fiction-1 has no house style
  fw genre <book> [<genre>|unspecified]   show or record the genre; "unspecified" records that you chose not to give one
  fw new-scene <book> --id sc-.. --title ".." --pov ch-.. --day N --purpose ".." --chapter N   a planned scene, no prose
  fw develop <book> [show]               premise, tone, characters, open questions, promises, scene cards
  fw develop <book> propose --type development|arc|setup|card|alternative [--topic t] --text ".." [--alternatives '<json>'] [--open]
  fw develop <book> decide <id> accept|reject|open [--choose <label>] [--words ".."]
  fw impact <book> move <scene> --after <scene|start> | remove <scene> | insert <new-id> --after <scene|start>
  fw style show [--book <slug>] [--characters a,b] [--contexts x]   approved rules that apply, and pending proposals
  fw style measure                      countable fields from author-written gold/silver evidence; everything else UNKNOWN
  fw style evidence --quality <q> --provenance <p> [--file <path>] [--reason ".."] [--scope s]
  fw style propose --text ".." [--kind k] [--scope s] [--supports EV-1] [--exception-to SR-n] [--supersedes SR-n]
  fw style decide <SR-id> approve|reject|retire [--words "<author's words>"]
  fw style versions | fw style rollback <n> [--words ".."]
  fw style propose ... --type REQUIRE|AVOID_BY_DEFAULT|PREFER|CONSIDER|REVIEW_WARNING|CONTEXTUAL_EXCEPTION [--layer l] [--overrides SR-n] [--until YYYY-MM-DD] [--conflicts-with SR-n] [--fields f,g]
  fw style amend <SR-id> --text "<new wording>" [--scope s] [--type t] [--words ".."]   the earlier wording is kept
  fw style orphans | fw style reattach <SR-id> --to <SR-id> [--words ".."]   exceptions that have lost their rule, and putting one back
  fw style layers                       what is approved, by layer; preferences kept apart from measured voice
  fw style history <SR-id|EV-id> | fw style compare <version> <version>
  fw style reference --origin <o> --quality <q> [--file <path>] [--reason ".."] [--scope s]   propose a reference (origin is never guessed)
  fw style reference-decide <EV-id> approve|reject|retire [--quality <q>] [--words ".."]
  fw learn preview <annotated file> | save <annotated file> [--confirm A001,A002]   || comments ||; your file is never changed
  fw learn compare <original> <revised>   what changed, as questions, not conclusions
  fw learn note --source AUTHOR_ANNOTATION|AUTHOR_REVISION|AUTHOR_STATEMENT|EDITORIAL_SUGGESTION|MODEL_OUTPUT --ref ".." --text ".." [--recurring] [--revised <file>]
  fw learn list | mark <LS-id> local|recurring|withdrawn | propose <LS-id,LS-id> --text ".." --type <t> [--scope s] [--exception-to SR-n]
  fw story check <book>                 story-record findings (stale proposals, missing evidence, speaker knowledge)
  fw story knows <book> <character> <scene>   what a character knows, believes or suspects at that point
  fw story world <book> <scene> [--as <character>]   world facts in force at that point
  fw story rel <book> <a> <b> [scene]   relationship history by dimension and perspective
  fw story bible <book> <character> [--proposed]
  fw story propose <book> knowledge|world|relationships|characters/<id> --entry '<json>'
  fw story decide <book> <id> accept|reject [--words "<author's words>"]
  fw story new-character <book> --id ch-x --name ".." --summary ".."   start a character as a proposal
  fw story adopt <book> <ch-id> [--pronouns she/her] [--public ".."] [--words ".."]
  fw review <book> <scene> [--json] | --dismiss <CODE> --reason ".." [--match ".."] [--book-wide] [--false-positive]    habitual-pattern review (counts and locates; never rewrites; not authorship detection)
  fw explain <book> [scene] [--json]   plain-English explanation of each engine finding, with correction options
  fw explain-json <file.json>          the same for an engine JSON file
  fw fix-json <file.json> <D-n> <option> --expect <version> [--preview]  apply one metadata correction option
  fw accept-batch <book> <scene> <RB-id>  EXPERIMENTAL: not part of the ordinary workflow; not recommended
  fw withdraw <book> <SCOPE-id>
  fw restore <book> <SCOPE-id>             put a scene back as it was before that assistant write

Options: --vault <folder> (default: the current folder if it is a vault).`;

function opt(args: string[], name: string): string | null {
  const i = args.indexOf(name);
  if (i === -1) return null;
  const v = args[i + 1];
  if (v === undefined || v.startsWith("--")) throw new AuthorityError("USAGE", `${name} needs a value`);
  args.splice(i, 2);
  return v;
}
function flag(args: string[], name: string): boolean {
  const i = args.indexOf(name);
  if (i === -1) return false;
  args.splice(i, 1);
  return true;
}

function resolveSlug(vault: string, key: string | undefined): string {
  if (!key) throw new AuthorityError("USAGE", "name a book (see `fw books`)");
  const books = listBooks(vault);
  const hit = books.find((b) => b.slug === key || b.id === key);
  if (!hit) throw new AuthorityError("BOOK_UNKNOWN", `no book '${key}' (known: ${books.map((b) => b.slug).join(", ") || "none"})`);
  return hit.slug;
}

function parseRange(v: string | null | undefined): number[] | undefined {
  if (!v) return undefined;
  const m = /^(\d+)(?:-(\d+))?$/.exec(v.trim());
  if (!m) throw new AuthorityError("USAGE", "--paragraphs takes N or A-B");
  const a = Number(m[1]), b = Number(m[2] ?? m[1]);
  if (b < a) throw new AuthorityError("USAGE", "--paragraphs A-B needs A <= B");
  return Array.from({ length: b - a + 1 }, (_, i) => a + i);
}

function authorPresence(io: Io, act: string, expected: string): AuthorPresence {
  if (!io.isTTY) return AuthorPresence.fromInteractiveConfirmation(false, "", expected);
  io.out(`AUTHOR ACT: ${act}\nType ${expected} to confirm, or anything else to cancel: `);
  return AuthorPresence.fromInteractiveConfirmation(true, io.readLine(), expected);
}

function sceneStatus(check: ReturnType<typeof checkBook>, id: string): string {
  const s = check.book.scenes.find((x) => x.id === id)!;
  const f = check.adapter.filter((a) => a.sceneId === id);
  const parts: string[] = [];
  if (s.handoff) parts.push(`author-required ${s.handoff.id} ${s.handoff.status}`);
  else parts.push(s.body.trim() === "" ? "no prose yet" : `${(s.body.match(/[\p{L}\p{N}][\p{L}\p{N}'’-]*/gu) ?? []).length} words`);
  if (!check.approval) parts.push("not approved");
  else if (f.some((x) => x.code === "APPROVAL_STALE_SCENE")) parts.push("CHANGED since approval");
  else if (check.approval.scenes.some((x) => x.id === id)) parts.push(f.some((x) => x.code === "REVIEW_REQUIRED") ? "approved, review required" : "approved");
  else parts.push("new since approval");
  return parts.join("; ");
}

export function runFw(argv: readonly string[], io: Io, cwd: string): number {
  const args = [...argv];
  try {
    let vault = opt(args, "--vault") ?? cwd;
    vault = path.resolve(vault);
    const cmd = args.shift();
    if (!cmd || cmd === "help" || cmd === "--help") { io.out(`${HELP}\n\n${LONGFORM_HELP}\n`); return 0; }
    if (cmd === "new-book") return newBook(vault, args, io);
    if (cmd === "init-vault") {
      const dir = path.resolve(cwd, args[0] ?? "");
      if (!args[0]) throw new AuthorityError("USAGE", 'fw init-vault <new empty folder> --author au-... --author-name "..." --name "..."');
      const files = initVault(dir, { authorId: opt(args, "--author") ?? "", authorName: opt(args, "--author-name") ?? "", vaultName: opt(args, "--name") ?? "FictionWriter vault" });
      io.out(`Vault created with ${files.length} files. Next: fw new-book <slug> --title ".." --id bk-.. --blank --vault <folder>\n`);
      return 0;
    }
    if (cmd === "explain-json") return explainJson(args, io);
    if (cmd === "fix-json") return fixJson(args, io);
    const marker = readMarker(vault);
    if (LONGFORM_COMMANDS.includes(cmd)) return longform(cmd, vault, args, io, (v) => resolveSlug(vault, v), (act, expected) => authorPresence(io, act, expected));
    switch (cmd) {
      case "books": {
        const books = listBooks(vault);
        io.out(`Vault: ${marker.name} (author profile ${marker.author})\n`);
        for (const b of books) io.out(`- ${b.title}  [${b.slug}, ${b.id}]\n`);
        if (!books.length) io.out("No books yet. Create one with: fw new-book <slug> --title \"...\" --id bk-...\n");
        return 0;
      }
      case "status": {
        const c = checkBook(vault, resolveSlug(vault, args[0]));
        const b = c.book;
        io.out(`${b.title} (${b.id})\n${b.scenes.length} scenes in ${b.chapters.length} chapter(s).\n`);
        io.out(`Release readiness: ${c.releaseReady ? "READY (release is still your decision)" : `NOT READY, ${c.blockers.length} blocking item(s)`}\n`);
        io.out(`Approval: ${c.approval ? `${c.approval.id} (${c.approval.createdAt.slice(0, 10)})` : "none"}\n`);
        for (const ch of b.chapters) { io.out(`Chapter ${ch.number}${ch.title ? `: ${ch.title}` : ""}\n`); for (const id of ch.scenes) io.out(`  ${id}  ${b.scenes.find((s) => s.id === id) ? sceneStatus(c, id) : "MISSING FILE"}\n`); }
        const pend = listProposals(b).filter((p) => p.authorDecision === "pending").length;
        const scopes = listScopes(b).filter((s) => s.status === "active").length;
        io.out(`Proposals awaiting you: ${pend}. Active drafting instructions: ${scopes}.\n`);
        const counts = new Map<string, number>();
        for (const a of c.adapter) counts.set(a.severity, (counts.get(a.severity) ?? 0) + 1);
        for (const x of c.core) if (!x.replacedByVaultGate) counts.set(`engine ${x.severity}`, (counts.get(`engine ${x.severity}`) ?? 0) + 1);
        io.out(`Findings: ${[...counts].map(([k, v]) => `${v} ${k}`).join(", ") || "none"}. Run \`fw issues ${b.id}\` for detail.\n`);
        return 0;
      }
      case "plan": {
        const b = loadBook(vault, resolveSlug(vault, args[0]));
        const d = derive(b);
        for (const ch of b.chapters) {
          io.out(`\nChapter ${ch.number}${ch.title ? `: ${ch.title}` : ""}\n`);
          for (const id of ch.scenes) {
            const s = b.scenes.find((x) => x.id === id);
            if (!s) { io.out(`  ${id}: MISSING FILE\n`); continue; }
            io.out(`  ${s.id}${s.title ? ` "${s.title}"` : ""}  day ${s.storyDay}, POV ${s.pov}, cast ${d.cast.get(s.id)?.cast.join(", ")}${d.cast.get(s.id)?.derived ? " (derived)" : ""}\n    ${s.purpose}\n`);
            if (s.handoff) io.out(`    AUTHOR-REQUIRED ${s.handoff.id} (${s.handoff.status}): ${s.handoff.entry} -> ${s.handoff.exit}\n`);
          }
        }
        io.out("\nA plan is not permission to draft. Each scene needs its own instruction (fw authorise).\n");
        return 0;
      }
      case "character": {
        const b = loadBook(vault, resolveSlug(vault, args[0]));
        const c = b.characters.find((x) => x.id === args[1]);
        if (!c) throw new AuthorityError("CHARACTER_UNKNOWN", `${args[1]} (known: ${b.characters.map((x) => x.id).join(", ")})`);
        io.out(`${c.name} (${c.id})\nEnduring identity: ${c.baseline}\n${c.voice ? `Voice: ${c.voice}\n` : ""}${c.aliases.length ? `Also called: ${c.aliases.join(", ")}\n` : ""}Record: ${c.file}\n\nState over the book (derived; history kept):\n`);
        for (const st of derive(b).states.filter((x) => x.characterId === c.id)) io.out(`  from ${st.fromScene}: ${st.condition}; knows ${st.knows.join(", ") || "nothing recorded"}\n`);
        io.out("\nRelationships:\n");
        for (const r of b.relationships.filter((x) => x.members.includes(c.id))) io.out(`  ${r.id} from ${r.fromScene}: courtship ${r.courtship}; trust ${r.trust}${r.views[c.id] ? `; as ${c.name} sees it: ${r.views[c.id]}` : ""}\n`);
        return 0;
      }
      case "relationship": {
        const b = loadBook(vault, resolveSlug(vault, args[0]));
        const key = args[1] ?? "";
        const rows = b.relationships.filter((r) => r.id === key || r.id.startsWith(key) || r.members.join("+") === key);
        if (!rows.length) throw new AuthorityError("RELATIONSHIP_UNKNOWN", `${key} (known: ${b.relationships.map((r) => r.id).join(", ")})`);
        io.out(`History (each change is a new row; earlier rows are never edited):\n`);
        for (const r of rows) {
          io.out(`  ${r.id} from ${r.fromScene}: ${r.members.join(" & ")}; courtship ${r.courtship}; trust ${r.trust}\n`);
          for (const [w, v] of Object.entries(r.views)) io.out(`    ${w}'s view: ${v}\n`);
        }
        return 0;
      }
      case "knows": {
        const slug = resolveSlug(vault, args[0]);
        const p = assembleContext(vault, slug, args[2] ?? "", { task: "table-read", viewer: { kind: "character", id: args[1] ?? "" } });
        io.out(`What ${args[1]} knows at ${args[2]} (facts and lore only; future and other characters' private records excluded):\n`);
        for (const it of p.items.filter((i) => i.section === "Facts" || i.section === "Series lore" || i.section === "Current character states")) io.out(`  - ${it.text}  (${it.why})\n`);
        const author = assembleContext(vault, slug, args[2] ?? "", { task: "review", viewer: { kind: "author" } });
        const hidden = author.hiddenTruths[args[1] ?? ""];
        io.out(`True at this point but NOT known to ${args[1]}: ${hidden === undefined ? "(not in this scene's cast)" : hidden.join(", ") || "none"}\n`);
        return 0;
      }
      case "context": {
        const task = (opt(args, "--task") ?? "draft") as Task;
        const as = opt(args, "--as") ?? "author";
        const budget = opt(args, "--budget");
        const json = flag(args, "--json");
        const viewer: Viewer = as === "author" || as === "narrator" || as === "reader" ? { kind: as } : { kind: "character", id: as };
        const contexts = (opt(args, "--contexts") ?? "").split(",").filter(Boolean);
        const slug = resolveSlug(vault, args[0]);
        const extra = { task, viewer, today: io.clock(), ...(contexts.length ? { contexts } : {}) };
        const p = assembleContext(vault, slug, args[1] ?? "", { ...extra, ...(budget ? { budget: Number(budget) } : {}) });
        io.out(json ? `${JSON.stringify(p, null, 2)}\n` : renderPack(p));
        if (!json && (as === "author" || as === "narrator")) io.out(`Context fingerprint: ${currentBasis(vault, slug, args[1] ?? "", task, as, io.clock())} (give this to fw write --context to make sure nothing changed in between)\n`);
        return 0;
      }
      case "why": {
        const slug = resolveSlug(vault, args[0]);
        const json = flag(args, "--json");
        const r = whyReport(vault, slug, args[1] ?? "", io.clock());
        io.out(json ? `${JSON.stringify(r, null, 2)}\n` : renderWhy(r, args.slice(2).join(" ") || null));
        return 0;
      }
      case "learn":
        return learn(vault, args, io, cwd);
      case "proposals": {
        const b = loadBook(vault, resolveSlug(vault, args[0]));
        const list = listProposals(b);
        if (!list.length) io.out("No proposals.\n");
        for (const p of list) io.out(`${p.id} [${p.authorDecision}] ${p.kind} from ${p.origin}${p.basedOnScene ? ` (scene ${p.basedOnScene})` : ""}\n  ${p.rationale}\n  record: ${JSON.stringify(p.record)}\n`);
        io.out("Proposals are never canon until you accept them: fw accept <book> <PRP-id> in your own terminal.\n");
        return 0;
      }
      case "scopes": {
        const b = loadBook(vault, resolveSlug(vault, args[0]));
        for (const s of listScopes(b)) io.out(`${s.id} [${s.status}] ${s.kind} ${s.scene}${s.paragraphs ? ` paragraphs ${s.paragraphs.join("-")}` : ""} (${s.mode}; recorded by ${s.recordedBy})\n  "${s.instruction}"\n`);
        return 0;
      }
      case "issues": {
        const c = checkBook(vault, resolveSlug(vault, args[0]));
        io.out("Engine findings (core catalogue, unchanged):\n");
        for (const x of c.core) io.out(`  ${x.severity.toUpperCase()} ${x.code} ${x.file ?? x.pointer}${x.line ? `:${x.line}` : ""}${x.replacedByVaultGate ? " (replaced by the vault approval check)" : ""}${x.motif ? ` (deliberate motif ${x.motif})` : ""}\n`);
        io.out("Vault findings (adapter catalogue):\n");
        for (const a of c.adapter) io.out(`  ${a.severity.toUpperCase()} ${a.code} ${a.file ?? ""}${a.line ? `:${a.line}` : ""}: ${a.detail}\n`);
        const dir = path.join(c.book.root, "_fw", "issues");
        if (fs.existsSync(dir)) {
          io.out("Editorial issues:\n");
          for (const n of fs.readdirSync(dir).filter((x) => x.endsWith(".md")).sort()) {
            const t = decodeStrict(fs.readFileSync(path.join(dir, n)));
            const status = /\nstatus:\s*(\S+)/.exec(t)?.[1] ?? "?";
            if (status !== "resolved" && status !== "rejected") io.out(`  ${n.replace(/\.md$/, "")} [${status}] ${/\nscene:\s*(\S+)/.exec(t)?.[1] ?? ""}\n`);
          }
        }
        return 0;
      }
      case "editorial": {
        const slug = resolveSlug(vault, args[0]);
        const r = runEditorial(vault, slug, args[1] ?? "", io.clock);
        const id = flag(args, "--save") ? saveEditorial(vault, slug, r, io.clock) : "";
        const shown = id ? loadEditorial(vault, slug, id) : r;
        io.out(flag(args, "--json") ? `${JSON.stringify(shown, null, 2)}\n` : `${renderEditorial(shown)}\n${id ? `\nSaved as ${id}. Respond with: fw editorial-respond ${slug} ${id} <E-id> accept|reject|modify|own-correction|disagree|alternatives|better|exception|reopen|note --text ".."\n` : "\n(Not saved. Add --save to keep it and discuss findings.)\n"}`);
        return 0;
      }
      case "editorial-respond": {
        const slug = resolveSlug(vault, args[0]);
        const resp = args[3] as EdResponse;
        if (!(RESPONSES as readonly string[]).includes(resp)) throw new AuthorityError("USAGE", `response must be one of ${RESPONSES.join(", ")}`);
        const f = respondEditorial(vault, slug, args[1] ?? "", args[2] ?? "", resp, opt(args, "--text") ?? "", io.isTTY ? "author-terminal" : "author-transcribed", io.clock);
        io.out(`${f.id}: ${resp} recorded (${f.status}). The manuscript is unchanged.\n`);
        return 0;
      }
      case "better": {
        const slug = resolveSlug(vault, args[0]);
        const r = reassessEditorial(vault, slug, args[1] ?? "", io.clock);
        if (flag(args, "--json")) { io.out(`${JSON.stringify(r, null, 2)}\n`); return 0; }
        const L = [r.changed ? `Better? ${r.scene} has changed since the review.` : `${r.scene} has not changed since the review; nothing to reassess.`];
        for (const i of r.items.filter((x) => x.now !== "unchanged-scene")) L.push(`  ${i.id} ${i.now === "resolved" ? "RESOLVED" : i.now === "persists" ? "still there" : "STALE (its paragraph changed; check whether it still applies, then reopen or close it)"}: ${i.title}`);
        if (r.newFindings.length) L.push("New since the review:", ...r.newFindings.map((f) => `  ${f.module}: ${f.title}`));
        io.out(`${L.join("\n")}\n`);
        return 0;
      }
      case "genre": {
        const slug = resolveSlug(vault, args[0]);
        if (args[1]) setGenre(vault, slug, args[1], io.clock);
        const b = loadBook(vault, slug);
        io.out(b.genreState === "set" ? `${b.title}: genre ${b.genre}.\n` : b.genreState === "unspecified" ? `${b.title}: genre deliberately unspecified; genre rules do not apply.\n` : `${b.title}: no genre is recorded.\n`);
        return 0;
      }
      case "new-scene": {
        const slug = resolveSlug(vault, args[0]);
        const rel = addScene(vault, slug, { id: opt(args, "--id") ?? "", title: opt(args, "--title") ?? "", pov: opt(args, "--pov") ?? "", storyDay: Number(opt(args, "--day") ?? "1"), purpose: opt(args, "--purpose") ?? "", chapter: Number(opt(args, "--chapter") ?? "1") }, io.clock);
        io.out(`Planned scene added: ${rel}. It has no prose. A plan is not permission to draft: drafting needs its own instruction (fw authorise).\n`);
        return 0;
      }
      case "develop": {
        const slug = resolveSlug(vault, args[0]);
        const book = loadBook(vault, slug);
        const sub = args[1] ?? "show";
        if (sub === "show") {
          const r = planReport(book);
          if (flag(args, "--json")) { io.out(`${JSON.stringify(r, null, 2)}\n`); return 0; }
          const lines: string[] = [`Development of ${book.title}. A plan is guidance, not permission to draft.`];
          if (!r.development.length) lines.push("Nothing recorded yet. Start anywhere: a premise, a character, a scene you can picture.");
          for (const d of r.development) {
            lines.push(`${d.topic}:`);
            for (const x of d.accepted) lines.push(`  decided: ${x}`);
            for (const x of d.proposed) lines.push(`  proposed: ${x}`);
            for (const x of d.open) lines.push(`  OPEN (kept unresolved): ${x}`);
          }
          if (r.outstandingPromises.length) lines.push("Outstanding promises (set up, not yet paid off):", ...r.outstandingPromises.map((p) => `  ${p.id} in ${p.scene}: ${p.text}`));
          if (r.cards.length) lines.push("Scene cards:", ...r.cards.map((c) => `  ${c.scene}: ${c.entry ? `enters ${c.entry}; ` : ""}${c.exit ? `leaves ${c.exit}; ` : ""}${c.wordBudget ? `${c.actualWords}/${c.wordBudget} words; ` : ""}${c.pacing ?? ""}`));
          if (r.problems.length) lines.push("Problems:", ...r.problems.map((x) => `  ${x}`));
          io.out(`${lines.join("\n")}\n`);
          return 0;
        }
        if (sub === "propose") {
          const type = opt(args, "--type") ?? "development";
          const entry: Record<string, Plain> & { type: string } = { type, text: opt(args, "--text") ?? "" };
          const set = (flagName: string, key: string) => { const v = opt(args, flagName); if (v) entry[key] = v; };
          set("--topic", "topic"); set("--scene", "scene"); set("--payoff", "payoffScene"); set("--kind", "kind"); set("--subject", "subject");
          set("--entry", "entry"); set("--exit", "exit"); set("--budget", "wordBudget"); set("--pacing", "pacing"); set("--after", "afterScene");
          const alts = opt(args, "--alternatives");
          if (alts) entry["alternatives"] = (JSON.parse(alts) as { label: string; text: string; consequences: string }[]).map((a) => ({ label: a.label, text: a.text, consequences: a.consequences }));
          if (type === "development" && !(DEV_TOPICS as readonly string[]).includes(String(entry["topic"] ?? ""))) throw new AuthorityError("USAGE", `--topic ${DEV_TOPICS.join("|")}`);
          const id = proposePlan(vault, book, entry, io.clock, { open: flag(args, "--open") });
          io.out(`${id} recorded as ${flag(args, "--open") ? "an OPEN question (kept unresolved until you decide)" : "PROPOSED"}. Nothing is decided until you say so.\n`);
          return 0;
        }
        if (sub === "decide") {
          const id = args[2] ?? "";
          const d = ({ accept: "accepted", reject: "rejected", open: "open" } as const)[args[3] as "accept" | "reject" | "open"];
          if (!d) throw new AuthorityError("USAGE", 'fw develop <book> decide <id> accept|reject|open [--choose <alternative label>] [--words ".."]');
          const words = opt(args, "--words");
          const src = io.isTTY && !words ? { kind: "terminal" as const, who: authorPresence(io, `${args[3]} plan entry ${id}`, `${args[3]} ${id}`).confirmed } : { kind: "transcribed" as const, words: words ?? "" };
          const choose = opt(args, "--choose");
          decidePlan(vault, book, id, d, src, readMarker(vault).scopePolicy, io.clock, choose ?? undefined);
          io.out(`${id} ${d}${choose ? ` (alternative ${choose})` : ""}.\n`);
          return 0;
        }
        throw new AuthorityError("USAGE", "fw develop <book> show|propose|decide");
      }
      case "impact": {
        const slug = resolveSlug(vault, args[0]);
        const book = loadBook(vault, slug);
        const op = args[1];
        const where = opt(args, "--after");
        const afterId = where === undefined || where === null || where === "start" ? null : where;
        const change = op === "remove" ? { op: "remove" as const, scene: args[2] ?? "" } : op === "move" ? { op: "move" as const, scene: args[2] ?? "", after: afterId } : op === "insert" ? { op: "insert" as const, id: args[2] ?? "", after: afterId } : null;
        if (!change) throw new AuthorityError("USAGE", "fw impact <book> move <scene> --after <scene|start> | remove <scene> | insert <new-id> --after <scene|start>");
        const i = impactOf(book, change);
        io.out(flag(args, "--json") ? `${JSON.stringify(i, null, 2)}\n` : `${renderImpact(i)}\n`);
        return 0;
      }
      case "style": {
        const sub = args.shift() ?? "";
        const json = flag(args, "--json");
        const emit = (v: unknown, text: string) => io.out(json ? `${JSON.stringify(v, null, 2)}\n` : `${text}\n`);
        const decisionSrc = (act: string, expected: string) => {
          const words = opt(args, "--words");
          return io.isTTY && !words ? { kind: "terminal" as const, who: authorPresence(io, act, expected).confirmed } : { kind: "transcribed" as const, words: words ?? "" };
        };
        switch (sub) {
          case "show": {
            const st = loadStyle(vault);
            const book = opt(args, "--book") ?? null;
            const sceneAt = opt(args, "--scene");
            const g = resolveGuidance(st, { book, characters: (opt(args, "--characters") ?? "").split(",").filter(Boolean), genre: opt(args, "--genre") ?? (book !== null && listBooks(vault).some((b) => b.slug === book) ? loadBook(vault, book).genre : null), contexts: (opt(args, "--contexts") ?? "").split(",").filter(Boolean), narrator: true, ...(sceneAt ? { scene: sceneAt } : {}) }, io.clock());
            const rules = g.applied.map((a) => ({ rule: a.rule, exceptions: a.exceptions, type: a.type, layer: a.layer }));
            const pending = st.rules.filter((r) => r.status === "proposed");
            emit({ version: st.version, rules, pending, problems: st.problems, conflicts: g.conflicts, leftOut: g.leftOut }, [
              `Style profile, version ${st.version}.${st.problems.length ? ` PROBLEMS: ${st.problems.join("; ")}` : ""}`,
              rules.length ? "Approved rules that apply here:" : "No approved rules apply here yet.",
              ...rules.map((r) => `  - [${r.rule.id}, ${r.rule.kind}, ${r.rule.scope}${r.rule.type ? `, ${r.rule.type}` : ""}] ${r.rule.text}${r.exceptions.map((e) => `\n      except (${e.scope}): ${e.text}`).join("")}`),
              ...(g.conflicts.length ? ["Rules that disagree here:", ...g.conflicts.map((c) => `  - ${c.a} and ${c.b} (${c.about}): ${c.explanation}`)] : []),
              ...(g.leftOut.some((x) => x.reason.startsWith("overridden")) ? ["Set aside here:", ...g.leftOut.filter((x) => x.reason.startsWith("overridden")).map((x) => `  - ${x.id}: ${x.reason}`)] : []),
              ...(pending.length ? ["Proposed, waiting for your decision (not used anywhere until approved):", ...pending.map((r) => `  - [${r.id}, ${r.scope}] ${r.text}`)] : []),
            ].join("\n"));
            return 0;
          }
          case "measure": {
            const m = measureProfile(vault, loadStyle(vault));
            emit(m, [
              m.measured.length ? `Measured from ${m.basis.length} author-written gold/silver example(s) (${m.basis.join(", ")}):` : "Nothing measured: there is no author-written gold or silver evidence yet.",
              ...m.measured.map((x) => `  - ${x.field}: ${x.value}`),
              `UNKNOWN (${m.unknown.length} fields): ${m.unknown.map((u) => u.field).join(", ")}`,
              ...(m.refused.length ? ["Not measured:", ...m.refused.map((r) => `  - ${r.id}: ${r.reason}`)] : []),
            ].join("\n"));
            return 0;
          }
          case "evidence": {
            const quality = opt(args, "--quality") ?? "";
            const provenance = opt(args, "--provenance") ?? "";
            if (!(QUALITY as readonly string[]).includes(quality) || !(PROVENANCE as readonly string[]).includes(provenance)) throw new AuthorityError("USAGE", `fw style evidence --quality ${QUALITY.join("|")} --provenance ${PROVENANCE.join("|")} [--file <vault path>] [--reason "..."] [--scope general]`);
            const id = addEvidence(vault, { quality: quality as (typeof QUALITY)[number], provenance: provenance as (typeof PROVENANCE)[number], file: opt(args, "--file") ?? null, reason: opt(args, "--reason") ?? null, scope: opt(args, "--scope") ?? "general" }, io.clock);
            io.out(`${id} recorded as ${quality} evidence, provenance ${provenance}.\n`);
            return 0;
          }
          case "propose": {
            const kind = opt(args, "--kind") ?? "explicit-preference";
            if (!(RULE_KINDS as readonly string[]).includes(kind)) throw new AuthorityError("USAGE", `--kind ${RULE_KINDS.join("|")}`);
            const text = opt(args, "--text");
            if (!text) throw new AuthorityError("USAGE", 'fw style propose --text "..." [--kind ...] [--scope general] [--supports EV-1,EV-2] [--exception-to SR-n] [--supersedes SR-n]');
            const list = (k: string) => (opt(args, k) ?? "").split(",").filter(Boolean);
            const type = opt(args, "--type");
            if (type) {
              if (!(RULE_TYPES as readonly string[]).includes(type)) throw new AuthorityError("USAGE", `--type ${RULE_TYPES.join("|")}`);
              const layer = opt(args, "--layer");
              if (layer && !(RULE_LAYERS as readonly string[]).includes(layer)) throw new AuthorityError("USAGE", `--layer ${RULE_LAYERS.join("|")} (measured voice and references are not rules)`);
              const one = (k: string, key: string) => { const v = opt(args, k); return v ? { [key]: v } : {}; };
              const pid = proposePreference(vault, {
                text, type: type as RuleType, scope: opt(args, "--scope") ?? "general", ...(kind !== "explicit-preference" ? { kind: kind as (typeof RULE_KINDS)[number] } : {}), ...(layer ? { layer: layer as RuleLayer } : {}),
                fields: list("--fields") as Field[], supports: list("--supports"), contradicts: list("--contradicts"), conflictsWith: list("--conflicts-with"),
                ...one("--exception-to", "exceptionTo"), ...one("--supersedes", "supersedes"), ...one("--overrides", "overrides"), ...one("--until", "until"),
              }, io.clock);
              io.out(`${pid} proposed as ${type}. It is not used anywhere until you approve it (fw style decide ${pid} approve).\n`);
              return 0;
            }
            const id = proposeRule(vault, { kind: kind as (typeof RULE_KINDS)[number], scope: opt(args, "--scope") ?? "general", text, supports: list("--supports"), contradicts: list("--contradicts"), ...(opt(args, "--exception-to") ? { exceptionTo: opt(args, "--exception-to")! } : {}), ...(opt(args, "--supersedes") ? { supersedes: opt(args, "--supersedes")! } : {}) }, io.clock);
            io.out(`${id} proposed. It is not used anywhere until you approve it (fw style decide ${id} approve).\n`);
            return 0;
          }
          case "decide": {
            const id = args[0] ?? "";
            const d = ({ approve: "approved", reject: "rejected", retire: "retired" } as const)[args[1] as "approve" | "reject" | "retire"];
            if (!d) throw new AuthorityError("USAGE", 'fw style decide <SR-id> approve|reject|retire [--words "<author\'s words>"]');
            decideRule(vault, id, d, decisionSrc(`${args[1]} style rule ${id}`, `${args[1]} ${id}`), io.clock);
            io.out(`${id} ${d}.\n${d === "approved" ? carriedNote(vault, id) : ""}`);
            return 0;
          }
          case "amend": {
            const id = args[0] ?? "";
            const text = opt(args, "--text");
            const scope = opt(args, "--scope"), type = opt(args, "--type");
            if (!text) throw new AuthorityError("USAGE", 'fw style amend <SR-id> --text "<new wording>" [--words "<author\'s words>"]');
            if (type && !(RULE_TYPES as readonly string[]).includes(type)) throw new AuthorityError("USAGE", `--type ${RULE_TYPES.join("|")}`);
            const next = amendRule(vault, id, { text, ...(scope ? { scope } : {}), ...(type ? { type: type as RuleType } : {}) }, decisionSrc(`replace the wording of ${id}`, `amend ${id}`), io.clock);
            io.out(`${next} approved in your amended wording. ${id} is kept in the history and no longer applies.\n${carriedNote(vault, next)}`);
            return 0;
          }
          case "orphans": {
            const list = orphanedExceptions(loadStyle(vault));
            emit({ orphans: list }, (list.length ? list.map((o) => `${o.id}: ${o.text}\n  ${o.reason}${o.suggestion ? `\n  It can be put back on ${o.suggestion}: fw style reattach ${o.id} --to ${o.suggestion}` : ""}`) : ["Every exception still belongs to a rule that applies."]).join("\n"));
            return 0;
          }
          case "reattach": {
            const id = args[0] ?? "", to = opt(args, "--to") ?? "";
            reattachException(vault, id, to, decisionSrc(`attach exception ${id} to ${to}`, `reattach ${id}`), io.clock);
            io.out(`${id} is now an exception to ${to}. The earlier version is kept in the history.\n`);
            return 0;
          }
          case "layers": {
            const g = profileByLayer(vault);
            const m = measureProfile(vault, loadStyle(vault));
            emit({ rules: g, measured: m.measured, unknown: m.unknown }, [
              "Your approved preferences, by layer:",
              ...Object.entries(g).map(([k, rs]) => `  ${k}: ${rs.length ? rs.map((r) => `${r.id} ${r.text}`).join("; ") : "none"}`),
              `Measured from your own writing (never from preferences): ${m.measured.length ? m.measured.map((x) => `${x.field} ${x.value}`).join("; ") : "nothing yet; every field is UNKNOWN"}`,
            ].join("\n"));
            return 0;
          }
          case "history": {
            const h = historyOf(vault, args[0] ?? "");
            emit(h, h.map((x) => `  v${x.version} ${x.at.slice(0, 10)} ${x.status}: ${x.text}${x.words ? `\n      your words: "${x.words}"` : ""}`).join("\n"));
            return 0;
          }
          case "compare": {
            const d = compareVersions(vault, Number(args[0]), Number(args[1]));
            emit(d, [`Added: ${d.added.join(", ") || "none"}`, `Removed: ${d.removed.join(", ") || "none"}`, ...(d.changed.length ? d.changed.flatMap((c) => [`Changed ${c.id}:`, ...c.fields.map((f) => `    ${f.field}: ${f.before} -> ${f.after}`)]) : ["Changed: none"])].join("\n"));
            return 0;
          }
          case "reference": {
            const origin = opt(args, "--origin") ?? "", quality = opt(args, "--quality") ?? "unclassified";
            if (!(ORIGINS as readonly string[]).includes(origin) || !(QUALITY as readonly string[]).includes(quality)) throw new AuthorityError("USAGE", `fw style reference --origin ${ORIGINS.join("|")} --quality ${QUALITY.join("|")}. If you do not know who wrote it, use UNKNOWN`);
            const id = addReference(vault, { origin: origin as Origin, quality: quality as (typeof QUALITY)[number], file: opt(args, "--file"), reason: opt(args, "--reason"), scope: opt(args, "--scope") ?? "general" }, io.clock);
            io.out(`${id} proposed as a reference (${origin}, ${quality}). It is not used until you approve it.\n`);
            return 0;
          }
          case "reference-decide": {
            const id = args[0] ?? "";
            const d = ({ approve: "approved", reject: "rejected", retire: "retired" } as const)[args[1] as "approve" | "reject" | "retire"];
            if (!d) throw new AuthorityError("USAGE", "fw style reference-decide <EV-id> approve|reject|retire [--quality <q>]");
            const q = opt(args, "--quality");
            decideReference(vault, id, d, decisionSrc(`${args[1]} reference ${id}`, `${args[1]} ${id}`), io.clock, (q ?? undefined) as (typeof QUALITY)[number] | undefined);
            io.out(`${id} ${d}.\n`);
            return 0;
          }
          case "versions": {
            const v = listVersions(vault);
            emit(v, v.length ? v.map((x) => `  v${x.version} ${x.at} ${x.reason}`).join("\n") : "No versions yet.");
            return 0;
          }
          case "rollback": {
            const to = Number(args[0]);
            const n = rollback(vault, to, decisionSrc(`roll the style profile back to version ${to}`, `rollback ${to}`), io.clock);
            io.out(`Restored version ${to} as new version ${n}. Nothing was deleted; every earlier version is kept.\n`);
            return 0;
          }
          default:
            throw new AuthorityError("USAGE", "fw style show|layers|measure|evidence|reference|reference-decide|propose|decide|amend|history|compare|versions|rollback");
        }
      }
      case "story": {
        const sub = args.shift() ?? "";
        const slug = resolveSlug(vault, args[0]);
        const book = loadBook(vault, slug);
        const charId = (k: string | undefined): string => {
          const c = book.characters.find((x) => x.id === k || x.name.toLowerCase() === (k ?? "").toLowerCase() || x.aliases.some((a) => a.toLowerCase() === (k ?? "").toLowerCase()) || x.name.split(" ")[0]!.toLowerCase() === (k ?? "").toLowerCase());
          if (!c) throw new AuthorityError("UNKNOWN_CHARACTER", `no character '${k ?? ""}' in ${slug}`);
          return c.id;
        };
        const story = loadStory(book);
        const json = flag(args, "--json");
        const emit = (v: unknown, text: string) => io.out(json ? `${JSON.stringify(v, null, 2)}\n` : `${text}\n`);
        switch (sub) {
          case "check": {
            const f = storyFindings(book, story);
            emit(f, f.length ? [`Story record findings (${f.length}). Inference findings are questions for you, not errors:`, ...f.map((x) => `  - ${x.code} [${x.layer}]${x.scene ? ` ${x.scene}` : ""} ${x.record}: ${x.detail}`)].join("\n") : "No story record findings.");
            return 0;
          }
          case "knows": {
            const c = charId(args[1]);
            const rows = knowledgeAt(book, story, c, args[2] ?? "");
            emit(rows, renderKnowledge(book, c, args[2] ?? "", rows));
            return 0;
          }
          case "world": {
            const as = opt(args, "--as");
            const w = worldAt(book, story, args[1] ?? "", as ? charId(as) : null);
            emit(w, w.length ? w.map((e) => [`${e.entity.name} (${e.entity.kind})`, ...e.attributes.map((a) => `  - ${a.key}: ${a.value} [${a.kind}${a.holder ? `, ${a.holder}'s belief` : ""}; from ${a.from}${a.until ? ` until ${a.until}` : ""}]`)].join("\n")).join("\n") : "No accepted world records at that point.");
            return 0;
          }
          case "rel": {
            const a = charId(args[1]), b = charId(args[2]);
            const h = relationshipHistory(book, story, a, b, args[3] ?? null);
            emit(h, h.length ? h.map((r) => `  ${r.scene} ${r.dimension} (${r.perspective === "shared" ? "shared" : `as ${r.perspective} sees it`}): ${r.change}`).join("\n") : "No accepted relationship history yet.");
            return 0;
          }
          case "bible": {
            const c = charId(args[1]);
            const v = bibleView(story, c, { includeProposed: flag(args, "--proposed") });
            emit(v, v.length ? v.map((e) => `  ${e.field}${e.status === "proposed" ? " (PROPOSED)" : ""}: ${e.text} [${e.id}]`).join("\n") : "No bible entries yet.");
            return 0;
          }
          case "propose": {
            const file = (args[1] ?? "") as StoryFile;
            if (!["knowledge", "world", "relationships"].includes(file) && !file.startsWith("characters/")) throw new AuthorityError("USAGE", "file must be knowledge, world, relationships or characters/<id>");
            const raw = opt(args, "--entry");
            if (!raw) throw new AuthorityError("USAGE", "give the entry as --entry '<json>'");
            const entry = JSON.parse(raw) as Record<string, never>;
            const id = proposeStory(vault, book, file, entry, io.clock);
            io.out(`${id} proposed (not yet part of the story records; decide with: fw story decide ${slug} ${id} accept|reject).\n`);
            return 0;
          }
          case "decide": {
            const id = args[1] ?? "";
            const d = args[2];
            if (d !== "accept" && d !== "reject") throw new AuthorityError("USAGE", "fw story decide <book> <id> accept|reject [--words \"<the author's own words>\"]");
            const words = opt(args, "--words");
            const policy = readMarker(vault).scopePolicy;
            const src = io.isTTY && !words
              ? { kind: "terminal" as const, who: authorPresence(io, `${d} story record ${id}`, `${d} ${id}`).confirmed }
              : { kind: "transcribed" as const, words: words ?? "" };
            const f = decideStory(vault, book, id, d === "accept" ? "accepted" : "rejected", src, policy, io.clock);
            io.out(`${id} ${d}ed (${src.kind === "terminal" ? "confirmed at the author's terminal" : "transcribed from the author's words"}; story/${f}.yaml).\n`);
            return 0;
          }
          case "new-character": {
            const id = newCharacter(vault, book, { id: opt(args, "--id") ?? "", name: opt(args, "--name") ?? "", summary: opt(args, "--summary") ?? "" }, io.clock);
            io.out(`New character proposed (identity entry ${id}). Nothing in the book changes until you accept the identity and adopt the character.\n`);
            return 0;
          }
          case "adopt": {
            const c = args[1] ?? "";
            const words = opt(args, "--words");
            const src = io.isTTY && !words ? { kind: "terminal" as const, who: authorPresence(io, `add ${c} to the book's characters`, `adopt ${c}`).confirmed } : { kind: "transcribed" as const, words: words ?? "" };
            const pr = opt(args, "--pronouns"), pub = opt(args, "--public"), al = opt(args, "--aliases");
            const rel = adoptCharacter(vault, book, c, src, readMarker(vault).scopePolicy, { ...(pr ? { pronouns: pr } : {}), ...(pub ? { publicLine: pub } : {}), ...(al ? { aliases: al.split(",").map((x) => x.trim()).filter(Boolean) } : {}) }, io.clock);
            io.out(`${c} added to the book: ${rel}.\n`);
            return 0;
          }
          default:
            throw new AuthorityError("USAGE", "fw story check|knows|world|rel|bible|propose|decide|new-character|adopt <book> ...");
        }
      }
      case "review": {
        const slug = resolveSlug(vault, args[0]);
        const book = loadBook(vault, slug);
        const sc = book.scenes.find((x) => x.id === args[1]);
        if (!sc) { io.err(`UNKNOWN_SCENE: ${args[1] ?? "(none)"}\n`); return 4; }
        const paragraphs = sc.body.replace(/\r\n?/g, "\n").split(/\n[ \t]*\n/).filter((p) => p.trim() !== "");
        const names = book.characters.flatMap((c) => [c.name.split(" ")[0] ?? c.name, ...c.aliases]);
        const dismiss = opt(args, "--dismiss");
        if (dismiss) {
          const reason = opt(args, "--reason");
          if (!reason) throw new AuthorityError("USAGE", 'fw review <book> <scene> --dismiss <CODE> --reason "..." [--match "text"] [--book-wide] [--false-positive]');
          const m = opt(args, "--match");
          const id = addReviewException(vault, book, { code: dismiss, reason, scene: flag(args, "--book-wide") ? null : sc.id, falsePositive: flag(args, "--false-positive"), ...(m ? { match: m } : {}) }, io.clock);
          io.out(`${id} recorded: ${dismiss} will not be shown ${flag(args, "--book-wide") ? "anywhere in this book" : `in ${sc.id}`}${m ? ` where it contains "${m}"` : ""}. It stays listed in the review as an exception you made.\n`);
          return 0;
        }
        const exceptions = loadReviewExceptions(book).filter((e) => e.scene === null || e.scene === sc.id).map((e) => ({ code: e.code, reason: `${e.falsePositive ? "false positive: " : ""}${e.reason} (${e.id})`, scope: (e.scene ? "scene" : "book") as "scene" | "book", ...(e.match ? { match: e.match } : {}) }));
        const r = reviewProse({ paragraphs, sceneId: sc.id, options: { names, exceptions } });
        io.out(flag(args, "--json") ? `${JSON.stringify(r, null, 2)}\n` : `${renderReview(r)}\n`);
        return 0;
      }
      case "explain": {
        const c = checkBook(vault, resolveSlug(vault, args[0]));
        const only = args[1];
        const issues = c.report.issues.filter((i) => i.code !== "APPROVAL_MISSING" && appliesTo(c.book, i.code) && (!only || i.sceneId === only));
        const ds = explainAll(c.compiled.envelope, issues);
        if (flag(args, "--json")) { io.out(`${JSON.stringify(ds, null, 2)}\n`); return 0; }
        if (!ds.length) io.out("No engine findings to explain. (Vault findings such as approvals are listed by fw status.)\n");
        for (const d of ds) io.out(`${renderDiagnostic(d)}\n\n`);
        // The project's own checks and the story records, in the same plain form.
        const plain = [
          ...c.adapter.filter((f) => !only || f.sceneId === only).map((f) => explainVaultFinding(c.book, f)),
          ...((st) => storyFindings(c.book, st).filter((f) => !only || f.scene === only).map((f) => explainStoryFinding(c.book, st, f)))(loadStory(c.book)),
        ];
        if (plain.length) io.out(`Project and story-record findings:\n\n${plain.map((d, i) => renderPlainFinding(d, i + 1)).join("\n\n")}\n\n`);
        io.out("Scene records in a vault are corrected in the scene card, or by asking the assistant; nothing here changes prose.\n");
        return 0;
      }
      case "changes": {
        const c = checkBook(vault, resolveSlug(vault, args[0]));
        if (!c.approval) { io.out("No approval yet, so everything is new. Approve with fw approve in your own terminal.\n"); return 0; }
        const rel = c.adapter.filter((a) => a.code.startsWith("APPROVAL_STALE") || a.code === "APPROVAL_SCENE_SET" || a.code === "REVIEW_REQUIRED" || a.code === "CANON_ANCHOR_LOST" || a.code === "CANON_OCCURRENCE_CHANGED" || a.code === "APPROVAL_LEGACY_RULE");
        io.out(`Since approval ${c.approval.id} (${c.approval.createdAt}):\n`);
        if (!rel.length) io.out("  nothing has changed.\n");
        for (const a of rel) io.out(`  ${a.code} ${a.file ?? ""}: ${a.detail}\n`);
        return 0;
      }
      case "check": {
        const json = flag(args, "--json");
        const c = checkBook(vault, resolveSlug(vault, args[0]));
        if (json) io.out(`${JSON.stringify({ releaseReady: c.releaseReady, engineStatus: c.report.status, blockers: c.blockers, core: c.core, adapter: c.adapter }, null, 2)}\n`);
        else {
          io.out(`Engine status: ${c.report.status} (validation ${c.report.validation.status}, release gate ${c.report.releaseGate.status}; APPROVAL_MISSING is replaced by the vault approval check)\n`);
          io.out(`Release readiness: ${c.releaseReady ? "READY" : "NOT READY"}\n`);
          for (const bl of c.blockers) io.out(`  blocks: ${bl}\n`);
        }
        return c.releaseReady ? 0 : 3;
      }
      case "authorise": {
        const slug = resolveSlug(vault, args.shift());
        const instruction = opt(args, "--instruction");
        const mode = (opt(args, "--mode") ?? "collaborative") as "collaborative" | "directed";
        const paras = opt(args, "--paragraphs");
        const expect = opt(args, "--expect");
        const expires = opt(args, "--expires-in");
        const replace = flag(args, "--replace");
        if (!instruction) throw new AuthorityError("SCOPE_INSTRUCTION_REQUIRED", "--instruction \"<the author's words>\" is required");
        if (mode !== "collaborative" && mode !== "directed") throw new AuthorityError("USAGE", "--mode is collaborative or directed (autonomous progression does not exist)");
        let range: [number, number] | undefined;
        if (paras) {
          if (args.length !== 1) throw new AuthorityError("SCOPE_TARGET_REQUIRED", "a passage revision names exactly one scene");
          const b = loadBook(vault, slug);
          const sc = b.scenes.find((x) => x.id === args[0]);
          if (!sc) throw new AuthorityError("SCOPE_TARGET_UNKNOWN", `${args[0]} is not a listed scene`);
          range = [...selectPassage(sceneView(b, sc), paras, expect).range] as [number, number];
        }
        const made = authorise(vault, slug, { scenes: args, mode, instruction, ...(range ? { paragraphs: range } : {}), ...(expect ? { expectVersion: expect } : {}), ...(expires !== null ? { expiresInHours: Number(expires) } : {}), replaceExisting: replace, recordedBy: io.isTTY ? "author-terminal" : "assistant-transcribed", clock: io.clock });
        for (const s of made) io.out(`${s.id} active: ${s.kind} of ${s.scene}${s.paragraphs ? ` paragraphs ${s.paragraphs.join("-")}` : ""} (single use${s.expiresAt ? `; expires ${s.expiresAt}` : ""}; recorded by ${s.recordedBy})\n`);
        return 0;
      }
      case "write": {
        const slug = resolveSlug(vault, args.shift());
        const scene = args.shift() ?? "";
        const scope = opt(args, "--scope");
        const from = opt(args, "--from");
        const model = opt(args, "--model") ?? "unnamed assistant (conversation)";
        const preview = flag(args, "--preview");
        const basis = opt(args, "--context");
        if (!scope || !from) throw new AuthorityError("USAGE", "fw write <book> <scene> --scope <id> --from <file>");
        const prose = decodeStrict(fs.readFileSync(path.resolve(cwd, from)));
        if (basis && !(["draft", "revise"] as const).some((t) => (["author", "narrator"] as const).some((v) => currentBasis(vault, slug, scene, t, v, io.clock()) === basis))) {
          throw new AuthorityError("CONTEXT_STALE", "the story records changed after this draft's context was read; nothing was written and the instruction is still unused. Read the context again and check the draft against it");
        }
        const r = writeProse(vault, slug, scope, scene, prose, model, { preview, clock: io.clock });
        io.out(renderDiff(r.changes));
        if (r.preview) io.out(`PREVIEW ONLY: nothing was written; ${r.scope} is still unused.\n`);
        else io.out(`Wrote ${r.words} words to ${r.file} under ${r.scope} (now consumed). The previous version is kept; the author can restore it with fw restore. Any approval of this scene is now stale. Nothing else was written.\n`);
        return 0;
      }
      case "propose": {
        const slug = resolveSlug(vault, args.shift());
        const kind = opt(args, "--kind") as ProposalKind | null;
        const recordFile = opt(args, "--record");
        const rationale = opt(args, "--rationale");
        const scene = opt(args, "--scene");
        const origin = (opt(args, "--origin") ?? "assistant") as "assistant" | "author" | "table-read";
        if (!kind || !recordFile || !rationale) throw new AuthorityError("USAGE", "fw propose <book> --kind <k> --record <file.yaml> --rationale \"...\"");
        const record = toPlain(parseYaml(decodeStrict(fs.readFileSync(path.resolve(cwd, recordFile))))) as { [k: string]: Plain };
        const p = propose(vault, slug, { kind, origin, record, rationale, ...(scene ? { basedOnScene: scene } : {}) });
        io.out(`${p.id} recorded as PROPOSED. It is not canon until the author accepts it.\n`);
        return 0;
      }
      case "reading-copy":
        return readingCopyCommand(vault, resolveSlug(vault, args.shift()), args, io);
      case "tableread": {
        const slug = resolveSlug(vault, args.shift());
        const scene = args.shift() ?? "";
        const chars = opt(args, "--characters");
        const tr = runTableRead(vault, slug, scene, { characters: chars ? chars.split(",") : null, participants: "scripted" });
        const rel = saveTableRead(vault, slug, tr);
        io.out(renderTableRead(tr));
        io.out(`\nSaved ${rel}. These are SCRIPTED test participants, not model readers.\n`);
        return 0;
      }
      case "tableread-import": {
        // Notes from external (for example model) participants, each given ONLY its own
        // tableread-input pack. Same orchestration: presence limits, evidence checks, grouping.
        const slug = resolveSlug(vault, args.shift());
        const scene = args.shift() ?? "";
        const from = opt(args, "--from");
        if (!from) throw new AuthorityError("USAGE", "fw tableread-import <book> <scene> --from <notes.json>");
        const data = JSON.parse(fs.readFileSync(path.resolve(from), "utf8")) as { participants?: Record<string, unknown> };
        if (!data.participants || typeof data.participants !== "object") throw new AuthorityError("IMPORT_INVALID", "expected { participants: { <character-id>: [notes] } }");
        const kinds = ["works", "problem", "question"];
        const parts: Record<string, () => Omit<TrNote, "participant" | "paragraphHash">[]> = {};
        for (const [cid, list] of Object.entries(data.participants)) {
          if (!Array.isArray(list)) throw new AuthorityError("IMPORT_INVALID", `${cid}: notes must be a list`);
          const notes = list.map((n: Record<string, unknown>, i) => {
            if (!kinds.includes(String(n["kind"])) || !Number.isInteger(n["paragraph"]) || typeof n["text"] !== "string") throw new AuthorityError("IMPORT_INVALID", `${cid} note ${i + 1}: needs kind, integer paragraph and text`);
            return { kind: n["kind"] as TrNote["kind"], paragraph: n["paragraph"] as number, text: n["text"] as string,
              ...(typeof n["topic"] === "string" ? { topic: n["topic"] } : {}), ...(typeof n["evidence"] === "string" ? { evidence: n["evidence"] } : {}),
              ...(n["certainty"] === "sure" || n["certainty"] === "unsure" ? { certainty: n["certainty"] as "sure" | "unsure" } : {}) };
          });
          parts[cid] = () => notes;
        }
        // Exact-transfer check: when the notes say which pack they were written from, it must be the pack the
        // engine would give that participant now. A mismatch means an altered, condensed or stale pack.
        const packs = (data as { packs?: Record<string, unknown> }).packs;
        const transfer: string[] = [];
        for (const cid of Object.keys(parts)) {
          const claimed = packs && typeof packs[cid] === "string" ? (packs[cid] as string).toLowerCase() : null;
          if (!claimed) { transfer.push(`${cid}: no pack checksum reported; exact transfer NOT demonstrated`); continue; }
          const want = auditedInput(vault, slug, scene, cid, parseRange(opt(args, "--paragraphs"))).sha256;
          if (claimed !== want) throw new AuthorityError("PACK_MISMATCH", `${cid}: notes were written from a different pack (reported ${claimed.slice(0, 12)}, current ${want.slice(0, 12)}); nothing imported`);
          transfer.push(`${cid}: exact pack verified (${want.slice(0, 12)})`);
        }
        const tr = runTableRead(vault, slug, scene, { characters: Object.keys(parts), participants: parts, ...(parseRange(opt(args, "--paragraphs")) ? { onlyParagraphs: parseRange(opt(args, "--paragraphs"))! } : {}) });
        const rel = saveTableRead(vault, slug, tr);
        io.out(renderTableRead(tr));
        io.out(`\nPack transfer:\n${transfer.map((x) => `  ${x}`).join("\n")}\n`);
        io.out(`\nSaved ${rel}. Participants: external (imported); notes are observations for the author only.\n`);
        return 0;
      }
      case "tableread-respond": {
        const slug = resolveSlug(vault, args.shift());
        const tr = args.shift() ?? "";
        const key = args.shift() ?? "";
        const resp = args.shift() ?? "";
        const allowed: ResponseKind[] = ["agree", "disagree", "will-revise", "intended", "later"];
        if (!allowed.includes(resp as ResponseKind)) throw new AuthorityError("USAGE", `response must be one of ${allowed.join(", ")}`);
        const rel = recordResponse(vault, slug, tr, { note: key, response: resp as ResponseKind, comment: opt(args, "--comment") ?? "", recordedBy: io.isTTY ? "author-terminal" : "author-transcribed" });
        io.out(`Recorded ${rel}.\n`);
        return 0;
      }
      case "scene": {
        const c = checkBook(vault, resolveSlug(vault, args[0]));
        const b = c.book;
        const s = b.scenes.find((x) => x.id === args[1]);
        if (!s) throw new AuthorityError("SCENE_UNKNOWN", `${args[1] ?? "(none)"} (scenes: ${b.scenes.map((x) => x.id).join(", ")})`);
        const d = derive(b);
        const ch = b.chapters.find((x) => x.scenes.includes(s.id));
        io.out(`${s.id}${s.title ? ` "${s.title}"` : ""}: chapter ${ch?.number ?? "?"}, story day ${s.storyDay}, point of view ${b.characters.find((x) => x.id === s.pov)?.name ?? s.pov}\n`);
        io.out(`Plan: ${s.purpose}\nCast: ${(d.cast.get(s.id)?.cast ?? []).map((x) => b.characters.find((y) => y.id === x)?.name ?? x).join(", ") || "none yet"}\n`);
        io.out(`Status: ${sceneStatus(c, s.id)}\nScene approval: ${c.approval ? (c.adapter.some((a) => a.sceneId === s.id && a.code === "APPROVAL_STALE_SCENE") ? "changed since the book was approved" : c.approval.scenes.some((x) => x.id === s.id) ? `covered by ${c.approval.id}` : "not covered") : "the book has no approval yet"}. Book release: ${c.releaseReady ? "ready" : "not ready"} (a separate, whole-book check).\n`);
        if (s.handoff) io.out(`Reserved for you: ${s.handoff.id} (${s.handoff.status}). The assistant does not write it.\n`);
        const pend = listProposals(b).filter((p) => p.authorDecision === "pending" && p.basedOnScene === s.id);
        io.out(`Lore waiting for your decision from this scene: ${pend.length ? pend.map((p) => `${p.id} (${p.kind}): ${p.rationale}`).join("; ") : "none"}\n`);
        const issues = c.adapter.filter((a) => a.sceneId === s.id && a.severity !== "info");
        io.out(`Open findings for this scene: ${issues.length ? "" : "none"}\n`);
        for (const a of issues) io.out(`  ${a.code}: ${a.detail}\n`);
        const active = listScopes(b).filter((x) => x.scene === s.id && x.status === "active");
        io.out(`Active drafting instructions: ${active.length ? active.map((x) => x.id).join(", ") : "none (the assistant cannot write this scene now)"}\n`);
        return 0;
      }
      case "reconcile": {
        const slug = resolveSlug(vault, args[0]);
        const r = reconcile(vault, slug, args[1] ?? "");
        io.out(flag(args, "--json") ? JSON.stringify(r, null, 1) + "\n" : renderReconciliation(r));
        return 0;
      }
      case "view": {
        const full = flag(args, "--full");
        const b = loadBook(vault, resolveSlug(vault, args[0]));
        const s = b.scenes.find((x) => x.id === args[1]);
        if (!s) throw new AuthorityError("SCENE_UNKNOWN", `${args[1] ?? "(none)"}`);
        io.out(renderView(sceneView(b, s), { full }));
        return 0;
      }
      case "select": {
        const expect = opt(args, "--expect");
        const b = loadBook(vault, resolveSlug(vault, args[0]));
        const s = b.scenes.find((x) => x.id === args[1]);
        if (!s) throw new AuthorityError("SCENE_UNKNOWN", `${args[1] ?? "(none)"}`);
        const sel = selectPassage(sceneView(b, s), args[2] ?? "", expect);
        io.out(`Selected paragraphs ${sel.range[0]}-${sel.range[1]} of ${sel.scene} at version ${sel.version}\nanchors: ${sel.anchors.join(", ")}\n\n${sel.preview}\n\nTo revise exactly this: fw authorise ${args[0]} ${sel.scene} --paragraphs ${sel.range[0]}-${sel.range[1]} --expect ${sel.version} --instruction "<the author's words>"\n`);
        return 0;
      }
      case "presence": {
        const b = loadBook(vault, resolveSlug(vault, args[0]));
        const s = b.scenes.find((x) => x.id === args[1]);
        if (!s) throw new AuthorityError("SCENE_UNKNOWN", `${args[1] ?? "(none)"}`);
        for (const c of b.characters) {
          const p = presenceOf(b, s, c.id);
          if (!p.rows.some((r) => r.evidence !== "none")) continue;
          io.out(`${c.name} (${c.id}): ${p.confirmed ? "confirmed by the author" : "UNCONFIRMED (derived)"}\n  ${p.rows.map((r) => `${r.paragraph}:${r.evidence}`).join("  ")}\n`);
          for (const dg of p.diagnostics) io.out(`  ${dg}\n`);
        }
        return 0;
      }
      case "tableread-input": {
        const out = opt(args, "--out");
        const slug = resolveSlug(vault, args[0]);
        const b = loadBook(vault, slug);
        const s = b.scenes.find((x) => x.id === args[1]);
        const cid = args[2] ?? "";
        if (!s) throw new AuthorityError("SCENE_UNKNOWN", `${args[1] ?? "(none)"}`);
        if (!b.characters.some((c) => c.id === cid)) throw new AuthorityError("CHARACTER_UNKNOWN", cid);
        const only = parseRange(opt(args, "--paragraphs"));
        const pi = auditedInput(vault, slug, s.id, cid, only);
        const text = pi.text;
        const sentinels = { length: pi.sentinelsChecked };
        if (out) {
          const rel = `${b.rel}/_generated/tableread-input/${s.id}-${cid}.md`;
          const abs = path.join(vault, ...rel.split("/"));
          safeWrite(vault, rel, text, fs.existsSync(abs) ? { kind: "sha256", value: rawSha(fs.readFileSync(abs)) } : { kind: "absent" }, { allowed: [`${b.rel}/_generated/`], op: "tableread-input", actor: "engine", clock: io.clock });
          io.out(`Wrote ${rel} (audit passed: ${sentinels.length} secret value(s) checked).\n`);
        } else io.out(`${text}\n(audit passed: ${sentinels.length} secret value(s) checked)\n`);
        return 0;
      }
      case "tableread-export": {
        // Exact participant packs for a passage, scene or chapter, with a checksum manifest, so a
        // model participant can prove it read the pack unaltered (report the sha256 back on import).
        const slug = resolveSlug(vault, args[0]);
        const b = loadBook(vault, slug);
        const chapter = opt(args, "--chapter");
        const sceneArg = opt(args, "--scene");
        const scenes = chapter ? (b.chapters.find((c) => String(c.number) === chapter)?.scenes ?? []) : sceneArg ? [sceneArg] : [];
        if (!scenes.length) throw new AuthorityError("USAGE", "fw tableread-export <book> --scene <id> [--paragraphs a-b] | --chapter <n>  [--characters a,b]");
        const only = parseRange(opt(args, "--paragraphs"));
        const chosen = (opt(args, "--characters") ?? "").split(",").filter(Boolean);
        const d = derive(b);
        const manifest: string[] = [];
        for (const sid of scenes) {
          const cast = d.cast.get(sid)?.cast ?? [];
          for (const cid of cast.filter((c) => !chosen.length || chosen.includes(c))) {
            const pi = auditedInput(vault, slug, sid, cid, only);
            const rel = `${b.rel}/_generated/tableread-input/${sid}-${cid}.md`;
            const abs = path.join(vault, ...rel.split("/"));
            safeWrite(vault, rel, pi.text, fs.existsSync(abs) ? { kind: "sha256", value: rawSha(fs.readFileSync(abs)) } : { kind: "absent" }, { allowed: [`${b.rel}/_generated/`], op: "tableread-input", actor: "engine", clock: io.clock });
            manifest.push(`${pi.sha256}  ${sid}-${cid}.md`);
          }
        }
        const mrel = `${b.rel}/_generated/tableread-input/MANIFEST.sha256.md`;
        const mabs = path.join(vault, ...mrel.split("/"));
        safeWrite(vault, mrel, `${manifest.join("\n")}\n`, fs.existsSync(mabs) ? { kind: "sha256", value: rawSha(fs.readFileSync(mabs)) } : { kind: "absent" }, { allowed: [`${b.rel}/_generated/`], op: "tableread-input", actor: "engine", clock: io.clock });
        io.out(`${manifest.length} participant pack(s) written to ${b.rel}/_generated/tableread-input/ with ${mrel}. Give each participant only its own file, unaltered; ask it to report the file's sha256 with its notes.\n`);
        return 0;
      }
      case "restore": {
        const slug = resolveSlug(vault, args[0]);
        const id = args[1] ?? "";
        const r = restoreBefore(vault, slug, id, authorPresence(io, `restore the scene written under ${id} to its earlier version`, `restore ${id}`));
        io.out(`${r.file} restored to its version before ${id}.\n`);
        return 0;
      }
      case "recover": {
        const acts = recover(vault, flag(args, "--apply"));
        if (!acts.length) io.out("No interrupted writes.\n");
        for (const a of acts) io.out(`${a.id} ${a.target}: ${a.finding}. Action: ${a.action}\n`);
        return 0;
      }
      case "approve": {
        const slug = resolveSlug(vault, args[0]);
        const who = authorPresence(io, `approve the complete current content of ${slug}`, `approve ${slug}`);
        const id = approve(vault, slug, who, io.clock);
        io.out(`Recorded ${id}. Any later edit makes it stale.\n`);
        return 0;
      }
      case "accept-batch": {
        const slug = resolveSlug(vault, args[0]);
        const scene = args[1] ?? "";
        const id = args[2] ?? "";
        io.err("EXPERIMENTAL: batch acceptance failed its independent evaluation and is not part of the ordinary workflow. Prefer deciding each proposal.\n");
        const who = authorPresence(io, `accept routine batch ${id} for ${scene}`, `accept ${id}`);
        const done = acceptBatch(vault, slug, scene, id, who, io.clock);
        io.out(`Accepted ${done.join(", ")}.\n`);
        return 0;
      }
      case "accept":
      case "reject": {
        const slug = resolveSlug(vault, args[0]);
        const id = args[1] ?? "";
        const who = authorPresence(io, `${cmd} proposal ${id}`, `${cmd} ${id}`);
        decideProposal(vault, slug, id, cmd === "accept" ? "accepted" : "rejected", who, io.clock);
        io.out(`${id} ${cmd}ed.\n`);
        return 0;
      }
      case "withdraw": {
        const slug = resolveSlug(vault, args[0]);
        const id = args[1] ?? "";
        withdrawScope(vault, slug, id, authorPresence(io, `withdraw drafting instruction ${id}`, `withdraw ${id}`));
        io.out(`${id} withdrawn.\n`);
        return 0;
      }
      default:
        io.err(`Unknown command '${cmd}'.\n${HELP}\n`);
        return 2;
    }
  } catch (e) {
    if (e instanceof AuthorityError || e instanceof ConcurrentChangeError || e instanceof SelectionError) { io.err(`${e.message}\n`); return 4; }
    if (e instanceof Error && ["EBUSY", "EPERM", "EACCES"].includes((e as NodeJS.ErrnoException).code ?? "")) { io.err(`FILE_IN_USE: another program is using ${path.basename((e as NodeJS.ErrnoException).path ?? "a file")}. Close it there, or wait a moment, and try again\n`); return 4; }
    if (e instanceof Error) { io.err(`${e.message}\n`); return 1; }
    throw e;
  }
}

function readingCopyCommand(vault: string, slug: string, args: string[], io: Io): number {
  const sub = args[0] && !args[0].startsWith("--") ? args.shift() : "make";
  if (sub === "status") {
    const st = readingStatus(vault, slug);
    const words: Record<string, string> = { absent: "There is no reading copy yet.", unchanged: "The reading copy is exactly as it was made.", "earlier-copy": "The reading copy is an earlier one, not edited.", reconciled: "Every edit made in the reading copy is already in your scenes." };
    io.out(`${words[st.state] ?? explainStop(st).replace(/^READING_COPY_KEPT: /, "")}\n${st.sources.length ? `Since it was made:\n${st.sources.map((s) => `  - ${s.detail}\n`).join("")}` : ""}${st.problems.map((p) => `Record problem: ${p}\n`).join("")}`);
    return 0;
  }
  if (sub === "compare") { io.out(renderComparison(compareReadingCopy(vault, slug), { sideBySide: flag(args, "--side-by-side") })); return 0; }
  if (sub === "apply") {
    const expect = opt(args, "--expect");
    if (!expect) throw new AuthorityError("USAGE", 'fw reading-copy <book> apply --expect <cmp:...> [--scenes a,b] --words "<your words>" (fw reading-copy <book> compare shows the code)');
    const only = opt(args, "--scenes");
    const r = applyReadingEdits(vault, slug, { expect, src: decisionFrom(args, io, `put reading-copy edits back into ${slug}`, `apply ${expect}`), clock: io.clock, ...(only ? { scenes: only.split(",").filter(Boolean) } : {}) });
    io.out(`Your edits are now in ${r.written.join(", ")}. The earlier versions are kept (${r.record}).\n${r.left.length ? `Still waiting for you: ${r.left.join("; ")}.\n` : "Nothing is left over; the reading copy can be made again.\n"}`);
    return 0;
  }
  if (sub !== "make") throw new AuthorityError("USAGE", "fw reading-copy <book> [status|compare|apply] [--set-aside]");
  try {
    const r = makeReadingCopy(vault, slug, io.clock, { setAside: flag(args, "--set-aside") });
    io.out(`Wrote ${r.rel} (reading copy; not a release; not an approval).\n`);
    if (r.kept) io.out(`The earlier reading copy had been edited by hand. Any edits you did not move are NOT in your scenes. That version is kept as ${r.kept}.\n`);
    return 0;
  } catch (e) {
    if (!(e instanceof ReadingCopyStop)) throw e;
    io.err(`${e.message}\n`);
    return 4;
  }
}

/** The author's decision for one act: typed at their own terminal, or their words as recorded in conversation. */
function decisionFrom(args: string[], io: Io, act: string, expected: string): { kind: "terminal"; who: string } | { kind: "transcribed"; words: string } {
  const words = opt(args, "--words");
  return io.isTTY && !words ? { kind: "terminal", who: authorPresence(io, act, expected).confirmed } : { kind: "transcribed", words: words ?? "" };
}

/** Names the exceptions that moved to a replacement rule, so the author can check they still fit. */
function carriedNote(vault: string, id: string): string {
  const rules = loadStyle(vault).rules;
  if (!rules.find((r) => r.id === id)?.supersedes) return "";
  const ex = rules.filter((r) => r.exceptionTo === id && r.status === "approved");
  return ex.length ? `Its exceptions still apply. Check that they fit the new wording:\n${ex.map((r) => `  - ${r.id}: ${r.text}\n`).join("")}` : "";
}

function newBook(vault: string, args: string[], io: Io): number {
  const slug = args.shift();
  const title = opt(args, "--title");
  const id = opt(args, "--id");
  if (!slug || !title || !id || !/^[a-z0-9-]+$/.test(slug)) throw new AuthorityError("USAGE", "fw new-book <slug (a-z, 0-9, -)> --title \"...\" --id bk-...");
  readMarker(vault);
  const genre = opt(args, "--genre");
  if (genre && !/^[a-z0-9-]+$/.test(genre)) throw new AuthorityError("USAGE", "--genre takes one word in lower case, such as romance");
  const genreNote = genre ? "" : `No genre is recorded, so style rules you approved for one genre will not apply. To set one: fw genre ${slug} romance. If that is deliberate: fw genre ${slug} unspecified.\n`;
  if (flag(args, "--blank")) {
    const chapters = (opt(args, "--chapters") ?? "").split("|").map((x) => x.trim()).filter(Boolean);
    const rel = newBlankBook(vault, { slug, title, id, ...(genre ? { genre } : {}), ...(chapters.length ? { chapters } : {}), ...(opt(args, "--profile") === "fiction-1" ? { profile: "fiction-1" as const } : {}) }, io.clock);
    io.out(`Created ${rel}: no scenes, characters or plot assumed. Start with "Let's develop a new book."\n${genreNote}`);
    return 0;
  }
  const base = `books/${slug}`;
  const w = (rel: string, content: string) => safeWrite(vault, `${base}/${rel}`, content, { kind: "absent" }, { allowed: [`${base}/`], op: "new-book", actor: "author", clock: io.clock });
  w("book.yaml", serialiseYaml({ format: "fw-book-1", id, title, ...(genre ? { genre } : {}), profile: "romance-0.1", order: [{ title: "Chapter one", scenes: ["sc-001"] }], retired: [] }));
  w("scenes/001-opening.md", `---\nid: sc-001\npov: ch-lead\nstoryDay: 1\npurpose: Replace with what this scene must achieve.\n---\n`);
  w("bible/characters/lead.md", `---\nid: ch-lead\nname: Lead Character\nbaseline: Replace with who this person is at heart.\n---\nFree notes. Never parsed.\n`);
  w("canon/facts.yaml", "# Locked canon facts. Add only what must never drift.\n[]\n".replace("[]\n", ""));
  io.out(`Created ${base}. Next: fill in the character and the first scene's purpose, then ask your assistant to discuss or draft it.\n${genreNote}`);
  return 0;
}

/**
 * Every CLI path that hands a pack to a participant goes through this one audit
 * audit). The enforcing line keeps its original text and indentation: a test changes exactly
 * this line on purpose, to show that the safeguard is tested.
 */
function auditedInput(vault: string, slug: string, sceneId: string, cid: string, only?: readonly number[]): { text: string; sha256: string; sentinelsChecked: number } {
  const pi = participantInputUnchecked(vault, slug, sceneId, cid, only);
  const hits = pi.hits;
        if (hits.length) throw new AuthorityError("INPUT_AUDIT_FAILED", `${hits.length} secret value(s) unknown to ${cid} would reach the participant; nothing exported`);
  return { text: pi.text, sha256: pi.sha256, sentinelsChecked: pi.sentinelsChecked };
}

export function nodeIo(): Io {
  return {
    out: (s) => process.stdout.write(s),
    err: (s) => process.stderr.write(s),
    isTTY: process.stdin.isTTY === true,
    readLine: () => {
      const buf = Buffer.alloc(1024);
      let s = "";
      for (;;) {
        let n = 0;
        try { n = fs.readSync(0, buf, 0, buf.length, null); } catch { break; }
        if (n <= 0) break;
        s += buf.subarray(0, n).toString("utf8");
        if (s.includes("\n")) break;
      }
      return s.split(/\r?\n/)[0] ?? "";
    },
    clock: () => new Date(),
  };
}

export { ADAPTER_CODES, latestApproval };
export type { VBook };

/** Author-facing explanation of an engine JSON envelope. Reads only. */
function explainJson(args: string[], io: Io): number {
  const file = args[0];
  if (!file) { io.err("USAGE: fw explain-json <book.json> [--json]\n"); return 2; }
  const raw = fs.readFileSync(file);
  const env: unknown = JSON.parse(decodeStrict(raw));
  const report = validate(env);
  const ds = explainAll(env, report.issues.filter((i) => i.code !== "APPROVAL_MISSING"));
  if (flag(args, "--json")) { io.out(`${JSON.stringify(ds, null, 2)}\n`); return 0; }
  io.out(`${path.basename(file)}: version ${rawSha(raw).slice(0, 12)}; ${ds.length} finding(s) explained.\n\n`);
  for (const d of ds) io.out(`${renderDiagnostic(d)}\n\n`);
  io.out(`To apply a correction choice: fw fix-json ${path.basename(file)} <D-number> <option> --expect ${rawSha(raw).slice(0, 12)} (add --preview first to see the change).\n`);
  return 0;
}

/** The fingerprint of the current default-size context for one scene, task and view. */
function currentBasis(vault: string, slug: string, scene: string, task: Task, view: "author" | "narrator", today: Date): string {
  return contextBasis(assembleContext(vault, slug, scene, { task, viewer: { kind: view }, today }));
}

/** Editorial learning commands. Annotated files are read, never changed. */
function learn(vault: string, args: string[], io: Io, cwd: string): number {
  const sub = args.shift() ?? "";
  const file = (p: string | undefined): string => { if (!p) throw new AuthorityError("USAGE", `fw learn ${sub}: name the file`); return path.resolve(cwd, p); };
  switch (sub) {
    case "preview": {
      const f = file(args[0]);
      io.out(renderAnnotationPreview(previewAnnotations(f, fs.readFileSync(f))));
      return 0;
    }
    case "save": {
      const confirm = (opt(args, "--confirm") ?? "").split(",").filter(Boolean);
      const r = saveAnnotations(vault, file(args[0]), confirm, io.clock);
      io.out(`${r.id} saved: your comments are in ${r.record} and a clean copy of the text is in ${r.clean}. Your annotated file is unchanged.\n`);
      return 0;
    }
    case "compare": {
      const c = compareRevision(decodeStrict(fs.readFileSync(file(args[0]))), decodeStrict(fs.readFileSync(file(args[1]))));
      if (flag(args, "--json")) { io.out(`${JSON.stringify(c, null, 2)}\n`); return 0; }
      io.out(renderDiff(c.changes));
      io.out(`${c.wordsBefore} words before, ${c.wordsAfter} after.\n${c.observations.length ? `Countable differences (questions, not conclusions):\n${c.observations.map((o) => `  - ${o.text}`).join("\n")}` : "No countable differences in the patterns checked."}\nNothing has been learned or saved.\n`);
      return 0;
    }
    case "note": {
      const source = opt(args, "--source") ?? "";
      if (!(LESSON_SOURCES as readonly string[]).includes(source)) throw new AuthorityError("USAGE", `--source ${LESSON_SOURCES.join("|")}`);
      const revised = opt(args, "--revised");
      const id = addLesson(vault, { source: source as LessonSource, ref: opt(args, "--ref") ?? "", text: opt(args, "--text") ?? "", reach: flag(args, "--recurring") ? "recurring" : "local", ...(revised ? { revisedText: decodeStrict(fs.readFileSync(file(revised))) } : {}) }, io.clock);
      io.out(`${id} noted. It is a note about one passage; it does not affect drafting.\n`);
      return 0;
    }
    case "list": {
      const l = loadLessons(vault);
      io.out(l.length ? `${l.map((x) => `${x.id} [${x.reach}, ${x.status}${x.rule ? ` as ${x.rule}` : ""}] ${x.text} (${x.source}, ${x.ref})`).join("\n")}\n` : "No lessons noted yet.\n");
      return 0;
    }
    case "mark": {
      const to = args[1];
      if (to !== "local" && to !== "recurring" && to !== "withdrawn") throw new AuthorityError("USAGE", "fw learn mark <LS-id> local|recurring|withdrawn");
      updateLesson(vault, args[0] ?? "", to, io.clock);
      io.out(`${args[0]} is now ${to}.\n`);
      return 0;
    }
    case "propose": {
      const type = opt(args, "--type") ?? "PREFER";
      const text = opt(args, "--text");
      if (!text || !(RULE_TYPES as readonly string[]).includes(type)) throw new AuthorityError("USAGE", `fw learn propose <LS-id,...> --text ".." --type ${RULE_TYPES.join("|")}`);
      const ex = opt(args, "--exception-to");
      const id = proposeFromLessons(vault, (args[0] ?? "").split(",").filter(Boolean), { text, type: type as RuleType, scope: opt(args, "--scope") ?? "general", ...(ex ? { exceptionTo: ex } : {}) }, io.clock);
      io.out(`${id} proposed. It is not used anywhere until you approve it.\n`);
      return 0;
    }
    default:
      throw new AuthorityError("USAGE", "fw learn preview|save|compare|note|list|mark|propose");
  }
}

/** Applies one metadata correction choice to a JSON envelope: preview, version check, backup, revalidation. */
function fixJson(args: string[], io: Io): number {
  const preview = flag(args, "--preview");
  const expect = opt(args, "--expect");
  const [file, did, choiceId] = args;
  if (!file || !did || !choiceId) { io.err("USAGE: fw fix-json <book.json> <D-number> <option> --expect <version> [--preview]\n"); return 2; }
  const raw = fs.readFileSync(file);
  const version = rawSha(raw).slice(0, 12);
  if (!preview && expect !== version) { io.err(`VERSION_MISMATCH: the file is at version ${version}${expect ? `, not ${expect}` : ""}; run fw explain-json again and use the version it shows\n`); return 4; }
  const env: unknown = JSON.parse(decodeStrict(raw));
  const report = validate(env);
  const issues = report.issues.filter((i) => i.code !== "APPROVAL_MISSING");
  const k = Number(did.replace(/^D/, "")) - 1;
  const issue = issues[k];
  if (!issue) { io.err(`UNKNOWN_DIAGNOSTIC: ${did}\n`); return 4; }
  const d = explainIssue(env, issue, k);
  const choice = d.choices.find((c) => c.id === choiceId);
  if (!choice) { io.err(`UNKNOWN_OPTION: ${choiceId}; options are ${d.choices.map((c) => c.id).join(", ") || "none"}\n`); return 4; }
  if (!choice.patches || choice.patches.length === 0) { io.err(`NOT_AUTOMATIC: "${choice.label}" changes ${choice.changes}; it needs your edit or a scoped revision\n`); return 4; }
  const next = applyPatches(env, choice.patches);
  for (const p of choice.patches) io.out(`${preview ? "Would change" : "Changing"} ${p.path}: ${JSON.stringify(p.op === "remove" ? "(remove)" : p.value)}\n`);
  if (choice.creativeDecision) io.out("This option is a creative decision: apply it only if it is what you intend for the story.\n");
  const after = validate(next);
  const remaining = after.issues.filter((i) => i.code !== "APPROVAL_MISSING").length;
  io.out(`After the change: ${remaining} finding(s) remain (was ${issues.length}).\n`);
  if (preview) { io.out("PREVIEW ONLY: nothing was written.\n"); return 0; }
  const backup = `${file}.before-${version}.json`;
  if (!fs.existsSync(backup)) fs.writeFileSync(backup, raw, { flag: "wx" });
  const tmp = `${file}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, `${JSON.stringify(next, null, 2)}\n`, { flag: "wx" });
  try {
    replaceFile(tmp, file, () => { if (rawSha(fs.readFileSync(file)).slice(0, 12) !== version) throw new Error("CONCURRENT_CHANGE"); });
  } catch (e) {
    fs.rmSync(tmp, { force: true });
    if (e instanceof Error && e.message === "CONCURRENT_CHANGE") { io.err("CONCURRENT_CHANGE: the file changed while applying; nothing written\n"); return 4; }
    io.err(`WRITE_LOCKED: another program is using ${path.basename(file)}; nothing was changed. Close it there and try again\n`);
    return 4;
  }
  io.out(`Written. The previous version is kept as ${path.basename(backup)}. New version ${rawSha(fs.readFileSync(file)).slice(0, 12)}.\n`);
  return 0;
}
