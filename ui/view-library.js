// First run, the library and universes.
import { h, call, act, ask, field, input, area, pick, problem, count, when, lines, read, fileData, go, toast, trouble, plain } from "./core.js";
import { app, again, refresh } from "./app.js";

export function welcome() {
  const st = app.state, at = problem();
  const path = input("path", { value: st.missing ?? st.suggested, spellcheck: "false" }), name = input("author", { placeholder: "The name on your books" });
  const make = async () => { const p = await call("library.look", { path: path.value }); if (p.state === "library") { await call("library.open", { path: p.path }); toast("Opened your library"); } else { if (p.synced && !(await sure())) return; await call("library.create", { path: path.value, author: name.value, name: "My library" }); toast("Your library is ready"); } await again(); };
  const sure = () => new Promise((ok) => { const d = ask("This folder is copied to an online service", h("p", {}, "The folder looks like part of OneDrive, Dropbox or a similar service. Your writing would be copied to that service, and two copies can get mixed up. A folder outside it is safer."), "Use it anyway", () => ok(true), { cancel: "Choose another folder" }); d.addEventListener("close", () => ok(false)); });
  return h("div", { class: "page" },
    h("div", { class: "head" }, h("div", {}, h("h1", {}, "Your story. Your world. Your choice of AI."), h("p", {}, "FictionWriter keeps your books as ordinary files in a folder on this computer. Nothing is sent anywhere unless you connect an assistant and press Send."))),
    st.problem && h("p", { class: "note bad" }, st.problem),
    st.missing && h("p", { class: "note mine" }, `Your library at ${st.missing} cannot be found. If it is on another drive, connect the drive and press Open.`),
    h("div", { class: "card" }, h("h2", {}, "Where should your library live?"), at,
      field("Folder", path, "A new or empty folder starts a library. A folder that already holds one opens it. In File Explorer you can right-click a folder and choose Copy as path."),
      field("Your name", name, "Only for a new library. It stays on this computer."), h("div", { class: "row" }, act("Start", make, "main"))),
    st.libraries.length > 0 && h("div", { class: "card" }, h("h2", {}, "Libraries you have used"), lines(st.libraries.map((l) => h("li", {}, h("div", { class: "row apart" }, h("span", {}, l.path), l.here ? act("Open", async () => { await call("library.open", { path: l.path }); await again(); }) : h("span", { class: "tag" }, "not found")))), "")),
    h("p", { class: "row" }, h("a", { href: "#/help" }, "Help"), h("a", { href: "#/settings" }, "Settings")));
}

export function newBook() {
  ask("A new novel", [field("Title", input("title", { required: true, autofocus: true }), "A working title is fine. You can change it."), field("Kind of story", input("genre", { placeholder: "Optional: mystery, fantasy, literary..." }))], "Create", async (v) => { const r = await call("book.create", v); await refresh(); go(`#/book/${r.book}/home`); });
}
export function importBook() {
  const out = h("div"), title = input("title"), file = h("input", { type: "file", accept: ".docx,.md,.markdown,.txt" });
  let got = null;
  file.addEventListener("change", async () => {
    got = null; out.replaceChildren(h("p", { class: "soft" }, "Reading..."));
    try {
      const f = file.files[0]; if (!f) return;
      const data = await fileData(f), r = await call("book.readFile", { name: f.name, data });
      title.value ||= r.title; got = r.problems.length ? null : { name: f.name, data };
      out.replaceChildren(h("div", { class: "note" }, h("p", {}, `${count(r.words, "word")} in ${count(r.chapters.length, "chapter")}.`), h("ul", {}, r.chapters.slice(0, 40).map((c, i) => h("li", {}, `${c.title ?? `Chapter ${i + 1}`}: ${count(c.scenes, "scene")}, ${count(c.words, "word")}`))), r.notes.map((n) => h("p", {}, n))), r.problems.map((p) => h("p", { class: "note bad" }, p)));
    } catch (e) { trouble(e, out); }
  });
  ask("Bring in a manuscript", [h("p", {}, "Choose a Word, Markdown or text file. Your file is only read, never changed. Its text is copied into your library word for word."), field("File", file), out, field("Title", title)], "Bring it in", async () => { if (!got) throw new Error("Choose a file that can be read first."); const r = await call("book.import", { ...got, title: title.value }); await refresh(); toast(`${count(r.words, "word")} brought in`); go(`#/book/${r.book}/home`); });
}
const newUniverse = () => ask("A new universe", [h("p", {}, "A universe holds what several books share: people, relationships, history and the rules of the world."), field("Name", input("title", { required: true }))], "Create", async (v) => { const r = await call("universe.create", v); await refresh(); go(`#/universe/${r.id}`); });

export async function library() {
  const l = (await refresh()).library, first = !l.books.length;
  const example = act("Explore an example", async () => { const r = await call("demo.create"); await refresh(); toast("The example is in your library"); go(`#/book/${r.book}/home`); });
  return h("div", { class: "page" }, problem(),
    h("div", { class: "head" }, h("div", {}, h("h1", {}, first ? "How would you like to begin?" : l.name), first ? h("p", {}, "You can do any of these later as well. None of them needs AI.") : h("p", {}, l.path)), !first && h("div", { class: "row" }, act("New novel", newBook, "main"), act("Bring in a manuscript", importBook), act("New universe", newUniverse))),
    l.interrupted > 0 && h("p", { class: "note bad" }, `${count(l.interrupted, "save")} did not finish. `, h("a", { href: "#/backup" }, "Look at it in Backup and recovery")),
    first && h("div", { class: "cards" }, [["Start a new novel", "A title is enough.", newBook, "main"], ["Bring in a manuscript", "Word, Markdown or text. Also the way to have a finished draft reviewed.", importBook], ["Create a world or universe", "People, places and rules that one or more books share.", newUniverse]].map(([t, d, f, c]) => h("div", { class: "card" }, h("h2", {}, t), h("p", { class: "soft" }, d), act(t, f, c ?? ""))), h("div", { class: "card" }, h("h2", {}, "Look around first"), h("p", { class: "soft" }, "A short invented mystery with everything filled in. Change it as much as you like."), example)),
    first && h("p", { class: "soft" }, "To talk an idea through with an assistant, create the novel first, then open Writing assistant."),
    !first && h("div", { class: "cards" }, l.books.map((b) => h("div", { class: "card" }, h("h2", {}, h("a", { href: `#/book/${b.slug}/home` }, b.title)), b.problem ? h("p", { class: "note bad" }, b.problem) : h("p", { class: "soft" }, `${count(b.words, "word")}, ${b.written} of ${count(b.scenes, "scene")} written`), h("div", { class: "row" }, b.standing && h("span", { class: "tag" }, plain(b.standing)), b.genre && h("span", { class: "tag" }, plain(b.genre)), b.universe && h("span", { class: "tag" }, l.universes.find((u) => u.id === b.universe)?.title ?? b.universe)), b.changed && h("p", { class: "small soft" }, `Last changed ${when(b.changed)}`)))),
    !first && h("section", {}, h("h2", {}, "Universes"), lines(l.universes.map((u) => h("li", {}, h("a", { href: `#/universe/${u.id}` }, u.title), h("span", { class: "soft" }, `${count(u.books.length, "book")}, ${count(u.characters, "shared person", "shared people")}`), u.problem && h("p", { class: "note bad" }, u.problem))), "None yet. Create one when two books share people or a world.")),
    !first && !l.books.some((b) => b.slug.startsWith("the-lamp-at-gull-point")) && h("p", { class: "row" }, h("span", { class: "soft" }, "Want to see everything filled in?"), example));
}

export function decideList(items, book, done) {
  return lines(items.map((w) => h("li", {}, h("div", { class: "row" }, h("span", { class: "tag mine" }, w.kind), h("span", { class: "small soft" }, `from ${w.from}${w.detail ? `; ${w.detail}` : ""}`)), h("p", {}, w.text), w.stale && h("p", { class: "small note mine" }, "The scene this came from has changed since."), h("div", { class: "row" }, ...[["Accept", true, "main"], ["Decline", false, ""]].map(([t, yes, c]) => act(t, async () => { await call("decide", { ...(book ? { book } : {}), key: w.key, token: w.token, yes }); toast(yes ? "Accepted" : "Declined"); await done(); }, c))))), "Nothing is waiting for you.");
}

export async function universe(at) {
  const id = at[1], u = await call("universe.get", { id });
  const ppl = u.characters.map((c) => [c.id, c.name]);
  const add = (title, kind, body) => ask(title, body, "Save", async (v) => { await call("universe.record", { id, kind, ...v }); await again(); });
  const what = (hint) => field("What should be recorded", area("text", { required: true }), hint), person = (n, l = "Person") => field(l, pick(n, ppl));
  const needBook = u.books.length ? {} : { disabled: true, title: "Put a book in this universe first" }, needPeople = ppl.length && u.books.length ? {} : { disabled: true, title: "Add a book and a person first" };
  return h("div", { class: "page" }, problem(),
    h("div", { class: "head" }, h("div", {}, h("h1", {}, u.title), h("p", {}, "What these books share. A book can use it, and still disagree with it if you want."))),
    u.problems.map((p) => h("p", { class: "note bad" }, p)), u.conflicts.length > 0 && h("div", { class: "note mine" }, h("strong", {}, "These records disagree"), h("ul", {}, u.conflicts.map((c) => h("li", {}, c)))),
    u.waiting.length > 0 && h("div", { class: "card" }, h("h2", {}, "Waiting for you"), decideList(u.waiting, null, again)),
    h("div", { class: "card" }, h("div", { class: "row apart" }, h("h2", {}, "Books, in reading order"), act("Add a book", () => ask("Add a book to this universe", [field("Book", pick("book", u.others.map((b) => [b.slug, b.title]))), field("It comes after", pick("after", u.books.map((b) => [b.slug, b.title]), u.books.at(-1)?.slug))], "Add", async (v) => { await call("universe.addBook", { id, ...v }); await again(); }), "", u.others.length ? {} : { disabled: true, title: "Every book is already in a universe" })), lines(u.books.map((b) => h("li", {}, h("a", { href: `#/book/${b.slug}/home` }, b.title))), "No books yet.")),
    u.links.length > 0 && h("div", { class: "card" }, h("h2", {}, "Are these the same person?"), h("p", { class: "soft" }, "A name that matches is only a hint. You decide."), lines(u.links.map((l) => h("li", {}, `${l.name} in ${l.title}`, h("div", { class: "row" }, l.candidates.map((c) => act(`Yes, this is ${c.name}`, async () => { await call("universe.link", { id, character: c.id, book: l.book, person: l.person }); await again(); }))))), "")),
    h("div", { class: "card" }, h("div", { class: "row apart" }, h("h2", {}, "People"), h("div", { class: "row" }, act("Add a person", () => ask("Add a shared person", field("Name", input("name", { required: true })), "Add", async (v) => { await call("universe.addCharacter", { id, ...v }); await again(); })), act("Record something about a person", () => add("About a person", "character", [person("who"), field("Kind", pick("aspect", ["history", "personality", "physical", "competence", "limitation", "motivation", "value", "speech", "habit", "occupation"])), what()]), "", needPeople))),
      lines(u.characters.map((c) => h("li", {}, h("strong", {}, c.name), h("span", { class: "small soft" }, c.in.length ? `In ${c.in.join(", ")}` : "Not linked to a book yet"), c.entries.map((e) => h("p", {}, `${plain(e.what)}: ${e.text}`)))), "Nobody yet.")),
    h("div", { class: "card" }, h("div", { class: "row apart" }, h("h2", {}, "Relationships"), act("Add", () => add("A shared relationship", "relationship", [h("div", { class: "grid2" }, person("a", "One person"), person("b", "The other"), field("Kind", pick("tie", ["family", "friendship", "romantic", "professional", "community", "rivalry", "other"], "friendship"))), what()]), "", ppl.length > 1 && u.books.length ? {} : { disabled: true, title: "Add a book and two people first" })), lines(u.relationships.map((r) => h("li", {}, h("strong", {}, r.between), h("p", {}, `${plain(r.what)}: ${r.text}`))), "None recorded.")),
    h("div", { class: "card" }, h("div", { class: "row apart" }, h("h2", {}, "The world"), act("Add", () => add("Something true in every book", "truth", [field("About", input("about", { required: true, placeholder: "A place, a rule, an event" })), what()]), "", needBook)), lines(u.truths.map((t) => h("li", {}, h("strong", {}, t.about), h("p", {}, t.text))), "Nothing recorded.")),
    h("div", { class: "card" }, h("div", { class: "row apart" }, h("h2", {}, "Who knows what, across books"), act("Add", () => add("Who knows what", "knowledge", [person("who"), field("State", pick("state", ["knows", "believes", "believes-wrongly", "suspects", "unaware"])), field("About", input("about", { required: true })), what()]), "", needPeople)), lines(u.knowledge.map((k) => h("li", {}, `${k.who} ${plain(k.state).toLowerCase()}: ${k.text}`)), "Nothing recorded.")),
    h("div", { class: "card" }, h("div", { class: "row apart" }, h("h2", {}, "Decisions for the series"), act("Add", () => add("A decision for the series", "decision", [field("About", input("about", { required: true })), what()]), "", needBook)), lines(u.decisions.map((d) => h("li", {}, h("strong", {}, d.subject), h("p", {}, d.text))), "None recorded.")));
}
