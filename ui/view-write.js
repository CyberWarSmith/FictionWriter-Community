// The overview of a book, and the desk where scenes are written.
import { h, call, act, ask, field, input, area, pick, problem, count, when, lines, go, toast, trouble, prose, check, plain } from "./core.js";
import { app, again } from "./app.js";

export async function home(at) {
  const book = at[1], b = await call("book.home", { book }), ro = !!b.standing;
  return h("div", { class: "page" }, problem(),
    h("div", { class: "head" }, h("div", {}, h("h1", {}, b.title), h("p", {}, `${count(b.words, "word")}. ${b.written} of ${count(b.scenes, "scene")} written, in ${count(b.chapters.length, "chapter")}.`)), h("div", { class: "row" },
      b.last && h("a", { href: `#/book/${book}/write/${b.last.id}` }, `Go on with ${b.last.name}`), !ro && act(b.scenes ? "Add a scene" : "Write the first scene", () => newScene(book, b, b.chapters.at(-1)?.number), "main"),
      !ro && act("Title and kind", () => ask("Title and kind of story", [field("Title", input("title", { value: b.title })), field("Kind of story", input("genre", { value: b.genre ? plain(b.genre) : "" }))], "Save", async (v) => { await call("book.edit", { book, ...v }); app.book = null; await again(); }), "quiet"))),
    ro && h("p", { class: "note" }, "This book is kept for reference and cannot be changed."),
    b.waiting > 0 && h("p", { class: "note mine" }, `${count(b.waiting, "suggestion")} waiting for you. Nothing counts until you accept it. `, h("a", { href: `#/book/${book}/story/waiting` }, "Go through them")),
    b.reserved.length > 0 && h("p", { class: "note" }, "You are keeping these to write yourself: ", b.reserved.map((s, i) => [i > 0 && ", ", h("a", { href: `#/book/${book}/write/${s.id}` }, s.name)])),
    h("div", { class: "cards" }, [["Next", b.nextEmpty ? h("a", { href: `#/book/${book}/write/${b.nextEmpty.id}` }, b.nextEmpty.name) : "Every scene has text.", "the first scene with no text"], ["People", h("a", { href: `#/book/${book}/story/people` }, count(b.counts.characters, "character")), `${count(b.counts.facts, "settled fact")}`], ["Reading copy", h("a", { href: `#/book/${book}/finish` }, { absent: "Not made yet", unchanged: "Made", edited: "You have edited it", "earlier-copy": "Made earlier", reconciled: "Made; edits brought back" }[b.readingCopy] ?? "Needs a look"), b.drafts.length ? `${count(b.drafts.length, "earlier draft")} kept` : "one file with the whole book"]].map(([t, v, s]) => h("div", { class: "card" }, h("h2", {}, t), h("p", {}, v), h("p", { class: "small soft" }, s)))),
    b.open.length > 0 && h("div", { class: "card" }, h("h2", {}, "Questions you have left open"), h("ul", {}, b.open.map((x) => h("li", {}, x)))),
    h("div", { class: "card" }, h("h2", {}, "Where the story stands"), h("p", { class: "soft" }, "Put together from your own records. It does not depend on any assistant remembering anything."), b.record.filter((s) => s.lines.length || s.problem).map((s, i) => h("details", { open: i === 0 }, h("summary", {}, s.title), s.problem && h("p", { class: "note bad" }, s.problem), h("ul", {}, s.lines.map((l) => h("li", {}, l)))))));
}

function newScene(book, m, chapter) {
  const povs = [["", "Not decided"], ...m.people.map((p) => [p.id, p.name])];
  ask("A new scene", [field("Name", input("title", { autofocus: true, placeholder: "Optional" })), h("div", { class: "grid2" }, field("Chapter", pick("chapter", m.chapters.map((c) => [String(c.number), c.title || `Chapter ${c.number}`]), String(chapter ?? 1))), field("Whose viewpoint", pick("pov", povs))), field("What it is for", area("purpose", { placeholder: "Optional" }))], "Add", async (v) => { const r = await call("scene.add", { book, ...v, chapter: Number(v.chapter) }); go(`#/book/${book}/write/${r.scene}`); });
}

export async function write(at) {
  const book = at[1], m = await call("book.manuscript", { book }), all = m.chapters.flatMap((c) => c.scenes);
  const id = all.some((s) => s.id === at[3]) ? at[3] : all.find((s) => !s.missing)?.id, s = id ? await call("scene.get", { book, scene: id }) : null, ro = !!m.standing;
  const cur = m.chapters.find((c) => c.scenes.some((x) => x.id === id));
  const tree = h("section", { class: "tree", "aria-label": "Chapters and scenes" }, h("div", { class: "row apart" }, h("strong", {}, m.title), h("small", { class: "soft" }, count(m.words, "word"))),
    m.chapters.map((c) => [h("h3", {}, c.title || `Chapter ${c.number}`, !ro && h("button", { class: "quiet small", type: "button", "aria-label": `Change ${c.title || `chapter ${c.number}`}`, onclick: () => chapterMenu(book, m, c) }, "Change")), h("ol", {}, c.scenes.map((x) => h("li", {}, h("a", { href: `#/book/${book}/write/${x.id}`, ...(x.id === id ? { "aria-current": "true" } : {}) }, x.name, h("small", {}, x.reserved ? "yours" : x.words ? x.words.toLocaleString() : "empty")))))]),
    !ro && h("div", { class: "row" }, act("Add a scene", () => newScene(book, m, cur?.number ?? m.chapters.at(-1)?.number)), act("Add a chapter", () => ask("A new chapter", field("Title", input("title", { placeholder: "Optional" })), "Add", async (v) => { await call("chapter.add", { book, ...v, after: cur?.number ?? null }); await again(); }))),
    m.aside.length > 0 && h("details", {}, h("summary", {}, `Set aside (${m.aside.length})`), lines(m.aside.map((a) => h("li", {}, h("strong", {}, a.title ?? "Untitled scene"), h("span", { class: "small soft" }, `${count(a.words, "word")}. ${a.opening}`), act("Bring back", async () => { const r = await call("scene.bringBack", { book, key: a.key, chapter: cur?.number ?? 1 }); go(`#/book/${book}/write/${r.scene}`); }))), "")));
  if (!s) return h("div", { class: "desk" }, tree, h("section", { class: "sheet" }, h("header", {}, h("h1", {}, "Nothing here yet")), h("div", { class: "read" }, problem(), h("p", {}, "A book is made of scenes. Add the first one to start writing."), !ro && act("Write the first scene", () => newScene(book, m, 1), "main"))), h("section", { class: "about" }));

  // The editor. It saves after a pause, when it loses the focus and before anything else happens to the scene.
  let sha = s.sha, saved = s.body, timer = null, busy = null, blocked = false;
  const status = h("span", { class: "small soft", role: "status" }, "Saved"), words = h("span", { class: "small soft" }, count(s.words, "word")), at2 = problem();
  const ed = h("textarea", { class: "editor", "aria-label": `Text of ${s.name}`, spellcheck: "true", placeholder: ro ? "" : "Write here. A blank line starts a new paragraph. *One star on each side* makes italics.", value: s.body });
  if (ro) ed.readOnly = true;
  const keep = async () => {
    clearTimeout(timer); timer = null;
    if (busy) { await busy; }
    if (blocked || ro || ed.value.trim() === saved.trim()) return;
    const now = ed.value;
    status.textContent = "Saving...";
    busy = call("scene.save", { book, scene: s.id, body: now, sha }).then((r) => { sha = r.sha ?? r; saved = now; status.textContent = ed.value === now ? "Saved" : "Not saved yet"; at2.replaceChildren(); }, (e) => {
      status.textContent = "Not saved"; if (e.code === "SCENE_CHANGED_ELSEWHERE") blocked = true;
      at2.replaceChildren(h("div", { class: "note bad", role: "alert" }, h("p", {}, e.message), h("div", { class: "row" }, blocked && act("Compare and choose", () => clash()), act("Copy my text", async () => { await navigator.clipboard.writeText(now); toast("Copied"); }))));
      throw e;
    }).finally(() => { busy = null; });
    await busy;
  };
  const clash = async () => { const n = await call("scene.get", { book, scene: s.id }); ask("This scene was changed somewhere else", [h("p", {}, "Both versions are shown. The one you do not choose is not lost: your own text can be copied first, and the saved one stays among the earlier versions."), h("div", { class: "grid2" }, h("div", {}, h("h3", {}, "In this window"), prose(ed.value)), h("div", {}, h("h3", {}, "Saved on disk"), prose(n.body)))], "Keep the text in this window", async () => { sha = n.sha; saved = n.body; blocked = false; await keep(); at2.replaceChildren(); }, { cancel: "Decide later" }); };
  ed.addEventListener("input", () => { words.textContent = count(ed.value.split(/\s+/).filter(Boolean).length, "word"); if (blocked) return; status.textContent = "Not saved yet"; clearTimeout(timer); timer = setTimeout(() => keep().catch(() => undefined), 2500); });
  ed.addEventListener("blur", () => keep().catch(() => undefined));
  ed.addEventListener("keydown", (e) => { if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") { e.preventDefault(); keep().catch(() => undefined); } });
  const warn = (e) => { if (ed.isConnected && ed.value.trim() !== saved.trim()) { keep().catch(() => undefined); e.preventDefault(); } };
  addEventListener("beforeunload", warn);
  app.leave = async () => { try { await keep(); } catch (e) { if (ed.value.trim() !== saved.trim() && !confirm("The last changes to this scene could not be saved. Leave anyway and lose them?")) { app.leave = null; history.back(); throw e; } } removeEventListener("beforeunload", warn); };
  const after = async (fn) => { await keep(); await fn(); };

  const read = h("div", { class: "read" }), view = act("Read", () => { const on = view.textContent === "Read"; view.textContent = on ? "Edit" : "Read"; if (on) read.replaceChildren(prose(ed.value)); (on ? ed : read).replaceWith(on ? read : ed); });
  const sheet = h("section", { class: "sheet" }, h("header", {}, h("h1", {}, s.name), h("div", { class: "row" }, words, status, view, h("a", { href: `#/book/${book}/assist/${s.id}` }, "Ask the assistant"))), at2,
    s.reserved?.status === "pending" && h("p", { class: "note mine" }, "You are keeping this scene to write yourself. No assistant can write it."), ed);

  const pov = pick("pov", [["", "Not decided"], ...m.people.map((p) => [p.id, p.name])], s.pov ?? ""), i = cur.scenes.findIndex((x) => x.id === id), f = h("div", { class: "card" }, problem(), h("h2", {}, "About this scene"), field("Name", input("title", { value: s.title === "Untitled scene" ? "" : s.title ?? "" })), field("Viewpoint", pov), field("Story day", input("day", { type: "number", value: s.day }), "Day 1 is where the story starts"), field("What it is for", area("purpose", { value: s.purpose })),
    m.people.length > 0 && h("details", {}, h("summary", {}, `Who is here (${s.present.length})`), m.people.map((p) => check("cast", p.name, s.present.includes(p.id), p.id))),
    act("Save details", () => after(async () => { const v = {}; for (const e of f.querySelectorAll("[name]")) if (e.name === "cast") { v.cast ??= []; if (e.checked) v.cast.push(e.value); } else v[e.name] = e.value; const now = [...s.present].sort().join(), want = [...(v.cast ?? [])].sort().join(); if (now === want) delete v.cast; if (!v.title) v.title = "Untitled scene"; if (v.pov === (s.pov ?? "")) delete v.pov; await call("scene.details", { book, scene: id, ...v }); toast("Saved"); await again(); }), "", ro ? { disabled: true } : {}));
  const about = h("section", { class: "about" }, f,
    h("div", { class: "card" }, h("h2", {}, "Earlier versions"), h("p", { class: "small soft" }, "Kept each time you begin a new round of changes, and before anything else changes the scene."), act("Look at them", () => after(() => versions(book, s, () => again())))),
    !ro && h("div", { class: "card" }, h("h2", {}, "Keep it for yourself"), s.reserved?.status === "pending" ? [h("p", { class: "small soft" }, "Other scenes can still be planned around it."), act("Release it", () => after(async () => { await call("scene.reserve", { book, scene: id, on: false }); await again(); }))] : [h("p", { class: "small soft" }, "Mark a scene that only you will write."), act("I will write this one", () => ask("Keep this scene for yourself", [h("p", {}, "All of this is optional. It helps the scenes around yours to fit."), field("How it starts", area("entry", { rows: 2 })), field("How it ends", area("exit", { rows: 2 })), field("Limits", area("limits", { rows: 2, placeholder: "Anything the scenes around it must not do" }))], "Keep it", (v) => after(async () => { await call("scene.reserve", { book, scene: id, on: true, ...v }); await again(); })))]),
    !ro && h("div", { class: "card" }, h("h2", {}, "Move or set aside"), h("div", { class: "row" }, act("Up", () => after(async () => { await call("scene.move", { book, scene: id, chapter: cur.number, position: i }); await again(); }), "", i ? {} : { disabled: true, title: "Already first in its chapter" }), act("Down", () => after(async () => { await call("scene.move", { book, scene: id, chapter: cur.number, position: i + 2 }); await again(); }), "", i < cur.scenes.length - 1 ? {} : { disabled: true, title: "Already last in its chapter" }), act("To another chapter", () => after(() => ask("Move this scene", field("Chapter", pick("chapter", m.chapters.map((c) => [String(c.number), c.title || `Chapter ${c.number}`]), String(cur.number))), "Move to its end", async (v) => { const c = m.chapters.find((x) => x.number === Number(v.chapter)); await call("scene.move", { book, scene: id, chapter: c.number, position: c.scenes.filter((x) => x.id !== id).length + 1 }); await again(); })))),
      act("Set aside", () => after(async () => { const r = await call("scene.impact", { book, scene: id, op: "remove" }); ask("Set this scene aside?", [h("p", {}, "It leaves the book but is not deleted. You can bring it back from the list of scenes."), r.problems.length + r.warnings.length > 0 && h("div", { class: "note mine" }, h("strong", {}, "This would be affected"), h("ul", {}, [...r.problems, ...r.warnings].map((x) => h("li", {}, x))))], "Set aside", async () => { app.leave = null; await call("scene.setAside", { book, scene: id }); go(`#/book/${book}/write`); }); }), "danger")));
  return h("div", { class: "desk" }, tree, sheet, about);
}

function chapterMenu(book, m, c) {
  ask("Change this chapter", [field("Title", input("title", { value: c.title ?? "" })), field("Position", pick("to", m.chapters.map((x) => [String(x.number), String(x.number)]), String(c.number))), c.scenes.length ? h("p", { class: "small soft" }, "A chapter can be removed once it holds no scenes.") : check("remove", "Remove this empty chapter", false)], "Save", async (v) => {
    if (v.remove) await call("chapter.remove", { book, chapter: c.number }); else { if (v.title !== (c.title ?? "")) await call("chapter.rename", { book, chapter: c.number, title: v.title }); if (Number(v.to) !== c.number) await call("chapter.move", { book, chapter: c.number, to: Number(v.to) }); }
    await again();
  });
}
async function versions(book, s, done) {
  const v = await call("scene.versions", { book, scene: s.id }), out = h("div");
  const look = async (x) => { const t = (await call("scene.version", { book, scene: s.id, from: x.from })).text; out.replaceChildren(h("div", { class: "card" }, h("div", { class: "row apart" }, h("h3", {}, `${x.label}, ${when(x.at)}`), x.from !== "now" && act("Put this version back", async (b) => { const now = await call("scene.get", { book, scene: s.id }); await call("scene.save", { book, scene: s.id, sha: now.sha, body: t, keep: true }); toast("Put back. The version it replaced is kept."); b.closest("dialog").close(); app.leave = null; await done(); })), prose(t))); };
  ask(`Versions of ${s.name}`, [lines(v.map((x) => h("li", {}, h("div", { class: "row apart" }, h("span", {}, `${x.label}${x.from === "now" ? "" : `, ${when(x.at)}`}: ${count(x.words, "word")}`), act("Show", () => look(x))))), "No earlier versions yet."), out], null, null, { cancel: "Close" });
}
