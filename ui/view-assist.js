// Working with an assistant: choose what to do, see exactly what would be sent, send or copy it, and decide what to use.
import { h, call, stream, act, ask, field, input, area, pick, problem, count, when, lines, go, toast, trouble, prose, copyText, check, plain } from "./core.js";
import { app, again } from "./app.js";

const MODES = [
  ["companion", "Writing Companion", "Talk about the book. Nothing is written into it.", "What would you like to talk about?"],
  ["directed", "Directed Authoring", "You say what happens. The assistant writes this one scene.", "What happens in this scene? What must and must not be in it?"],
  ["collaborative", "Collaborative Authoring", "You give the direction and leave some choices open. One scene.", "What should this scene do, and what may the assistant choose?"],
  ["revision", "Revise a passage", "Only the paragraphs you choose can change.", "What should be different in the chosen paragraphs?"],
  ["review", "Editorial Review", "Notes on a written scene. The text is not changed.", "Anything to look at in particular? You can leave this empty."],
  ["continuity", "Continuity Review", "Looks for contradictions with the records and earlier scenes.", "Anything to check in particular? You can leave this empty."],
  ["voice", "Voice and style review", "Compares a scene with how you like to write.", "Anything to look at in particular? You can leave this empty."],
  ["table-read", "Character Table Read", "Characters read the scene, each knowing only what that person knows.", "Anything they should look at? You can leave this empty."],
];
const TOPICS = [["novel-development", "The book as a whole"], ["plot-development", "The plot"], ["character-development", "A character"], ["relationship-development", "A relationship"], ["worldbuilding", "The world"], ["scene-planning", "Planning a scene"], ["universe-creation", "A universe"], ["timeline-management", "The timeline"]];
const PLACE = { remote: ["over the internet to", "The company that runs it receives this text and handles it under its own terms."], "this-computer": ["to a program on this computer at", "That program decides what happens next. Some local programs can pass text on to an online service."], "local-network": ["to another computer on your network at", "Whoever runs that computer can see it."] };
const WRITES = ["directed", "collaborative", "revision"];

export async function assist(at) {
  const book = at[1], scene0 = at[3] === "c" ? null : at[3] ?? null, conv = at[3] === "c" ? await call("assist.conversation", { book, id: at[4] }) : null;
  const m = await call("book.manuscript", { book }), scenes = m.chapters.flatMap((c) => c.scenes).filter((s) => !s.missing), past = await call("assist.conversations", { book });
  const con = app.state.connection, out = h("div"), extra = h("div"), at0 = problem();
  let mode = conv?.task ?? "companion", range = null, people = null;
  if (scene0 && !conv) mode = scenes.find((s) => s.id === scene0)?.words ? "review" : "directed";
  const modeSel = pick("task", MODES.map(([k, t]) => [k, t]), mode), about = h("p", { class: "soft" }), topic = pick("topic", TOPICS, conv?.topic ?? TOPICS[0][0]), text = area("text", { rows: 5 });
  const sceneSel = pick("scene", [["", "No scene in particular"], ...scenes.map((s) => [s.id, `${s.name}${s.words ? "" : " (empty)"}`])], conv?.scene ?? scene0 ?? "");
  const topicF = field("About", topic), textF = field("", text);
  const sync = async () => {
    mode = modeSel.value; const d = MODES.find((x) => x[0] === mode); about.textContent = d[2]; textF.firstChild.textContent = d[3]; topicF.hidden = mode !== "companion"; range = null; people = null; extra.replaceChildren(); out.replaceChildren(); at0.replaceChildren();
    if (mode === "revision" && sceneSel.value) {
      const s = await call("scene.get", { book, scene: sceneSel.value }), ps = s.body.split(/\n{2,}/).filter((p) => p.trim()), bs = ps.map((p, i) => h("button", { type: "button", "aria-pressed": "false", onclick: () => { range = !range || range[0] !== range[1] ? [i + 1, i + 1] : [Math.min(range[0], i + 1), Math.max(range[0], i + 1)]; bs.forEach((b, k) => b.setAttribute("aria-pressed", String(k + 1 >= range[0] && k + 1 <= range[1]))); } }, p));
      extra.replaceChildren(ps.length ? h("div", {}, h("p", { class: "small soft" }, "Choose a paragraph. Choose a second one to take everything between them."), h("div", { class: "paras" }, bs)) : h("p", { class: "note" }, "This scene has no text yet."));
    }
    if (mode === "table-read" && sceneSel.value) { const c = await call("assist.cast", { book, scene: sceneSel.value }); extra.replaceChildren(c.length ? h("fieldset", {}, h("legend", {}, "Who reads"), c.map((x) => check("people", x.name, true, x.id))) : h("p", { class: "note" }, "Nobody is recorded as being in this scene. Add them in the scene's details first.")); }
  };
  modeSel.addEventListener("change", () => sync().catch((e) => trouble(e, at0))); sceneSel.addEventListener("change", () => sync().catch((e) => trouble(e, at0)));
  await sync();
  const q = () => ({ book, task: mode, text: text.value, scene: sceneSel.value, topic: topic.value, paragraphs: range, conversation: conv?.id ?? "", ...(mode === "table-read" ? { people: [...extra.querySelectorAll("input:checked")].map((x) => x.value) } : {}) });

  const showSend = async (manual, leaveOut = []) => {
    const ask0 = { ...q(), leaveOut, manual };
    if (mode === "table-read") return tableRead(ask0, manual);
    const p = await call("assist.prepare", ask0), tooLong = !manual && p.budget.fit === "too-long";
    const leave = (id) => showSend(manual, leaveOut.includes(id) ? leaveOut.filter((x) => x !== id) : [...leaveOut, id]).catch((e) => trouble(e, at0));
    out.replaceChildren(h("div", { class: "card", id: "sending" }, h("h2", {}, manual ? "What will be copied" : "What will be sent"), problem(), p.notes.map((n) => h("p", { class: "note" }, n)),
      lines(p.parts.map((x) => h("li", {}, h("div", { class: "row apart" }, h("label", { class: "check" }, h("input", { type: "checkbox", checked: x.included, disabled: x.essential, onchange: () => leave(x.id) }), h("span", {}, x.title, x.essential && h("span", { class: "small soft" }, " (always included)"))), h("span", { class: "small soft" }, count(x.text.split(/\s+/).length, "word"))), h("details", {}, h("summary", { class: "small" }, "Read it"), h("pre", { class: "sent" }, x.text)))), "Only your question."),
      h("details", {}, h("summary", {}, "The complete text, word for word"), h("pre", { class: "sent" }, p.complete)),
      !manual && h("p", { class: tooLong ? "note bad" : "small soft" }, p.budget.explanation, tooLong && p.budget.canFit && " Untick some optional parts above."),
      manual ? h("p", {}, "Paste it into any assistant you like, in your own account. Then bring the answer back here.") : where(p.connection),
      h("div", { class: "row" }, manual ? act("Copy the prompt", async () => { const r = await call("assist.copy", { ...ask0, ticket: p.ticket }); await copyText(r.prompt); pasteBox(r); }, "main") : act("Send", () => send(ask0, p), "main", tooLong ? { disabled: true, title: "It is too long for this model" } : {}), act("Do not", () => out.replaceChildren()))));
    out.scrollIntoView({ block: "start" });
  };
  const where = (c) => h("p", { class: "note" }, `This goes ${PLACE[c.privacy][0]} ${new URL(c.baseUrl).host}, to the model ${c.model ?? "(none chosen)"}. ${PLACE[c.privacy][1]}${c.privacy === "remote" ? " The company may charge you." : ""}`);
  // Agreement is given once for each address and model, and asked for again if either changes.
  const agreed = (c) => new Promise((ok) => { if (c.agreed) { ok(true); return; } const d = ask("Send story text there?", [where(c), h("p", {}, "You are asked this once for each service and model. You always see what is sent.")], "Yes, send it there", async () => { await call("connection.agree", { id: c.id, address: c.baseUrl }); ok(true); }); d.addEventListener("close", () => ok(false)); });
  const pasteBox = (r) => { const t = area("reply", { rows: 10, placeholder: "Paste the whole answer here" }), name = input("model", { placeholder: "Optional" }), f = h("input", { type: "file", accept: ".txt,.md" }); f.addEventListener("change", async () => { if (f.files[0]) t.value = await f.files[0].text(); });
    out.replaceChildren(h("div", { class: "card" }, h("h2", {}, "Bring the answer back"), problem(), h("details", {}, h("summary", {}, "The prompt again"), h("pre", { class: "sent" }, r.prompt), act("Copy it again", () => copyText(r.prompt))), field("The answer", t), field("Or choose a saved text file", f), field("Which assistant was it?", name), act("Read the answer", async () => { await call("assist.paste", { book, conversation: r.conversation, turn: r.turn, reply: t.value, model: name.value }); go(`#/book/${book}/assist/c/${r.conversation}`); }, "main"))); };

  const run = async (ask1, ticket, c, onDone) => {
    if (!(await agreed(c))) return "again";
    const live = prose(""), say = h("p", { class: "soft", role: "status" }, "Waiting for the first words..."), box = h("div", { class: "card" }, h("div", { class: "row apart" }, h("h2", {}, c.label)), say, live);
    let job = null, all = "", id = null, last = 0;
    box.firstChild.append(act("Stop", async () => { if (job) await call("assist.cancel", { job }); }));
    out.replaceChildren(box);
    await stream({ ...ask1, ticket }, (e) => {
      if (e.type === "started") job = e.job; else if (e.type === "conversation") id = e.id;
      else if (e.type === "text") { all += e.text; if (Date.now() - last > 150) { last = Date.now(); live.replaceChildren(...prose(all).childNodes); say.textContent = `${count(all.split(/\s+/).length, "word")} so far`; } }
      else if (e.type === "person") say.textContent = `Reader ${e.number} of ${e.of}...`;
      else if (e.type === "error") { box.replaceChildren(h("p", { class: "note bad", role: "alert" }, e.message), e.mayHaveCost && h("p", { class: "small" }, "The service may still have charged for this."), h("p", { class: "small soft" }, "It was not tried again. Nothing in your book has changed."), h("div", { class: "row" }, id && h("a", { href: `#/book/${book}/assist/c/${id}` }, "See this conversation"), h("a", { href: "#/settings" }, "Settings"))); }
      else if (e.type === "done") onDone(e);
    });
  };
  const send = async (a, p) => { if ((await run(a, p.ticket, p.connection, (e) => go(`#/book/${book}/assist/c/${e.conversation}`))) === "again") return; };
  const tableRead = async (a, manual) => {
    const r = await call("assist.prepareTableRead", a), name = (id) => extra.querySelector(`input[value="${id}"]`).parentElement.textContent.trim();
    const packs = r.packages.map((p) => { const t = area("reply", { rows: 5, placeholder: `Paste the answer for ${name(p.who)}` }); return { who: p.who, t, node: h("details", { open: manual }, h("summary", {}, name(p.who)), p.notes.map((n) => h("p", { class: "note" }, n)), h("pre", { class: "sent" }, p.prompt), manual && [act("Copy this one", () => copyText(p.prompt)), field("Answer", t)]) }; });
    out.replaceChildren(h("div", { class: "card" }, h("h2", {}, "One separate request for each reader"), problem(), h("p", {}, "Each holds only what that person can see, hear and know. Nobody sees another reader's notes."), manual && h("p", { class: "note" }, "Use a new, empty conversation for each reader. Otherwise the assistant remembers what the others know."), packs.map((p) => p.node), !manual && where(r.connection),
      manual ? act("Read the answers", async () => { const x = await call("assist.pasteTableRead", { book, scene: a.scene, answers: packs.map((p) => ({ who: p.who, reply: p.t.value })) }); go(`#/book/${book}/review/${x.tableRead}`); }, "main") : act(`Send ${count(packs.length, "request")}`, () => run(a, r.ticket, r.connection, (e) => go(`#/book/${book}/review/${e.tableRead}`)), "main")));
  };
  const waiting = conv?.turns.findLast((t) => t.role === "author"), unanswered = waiting && !waiting.error && conv.turns.at(-1) === waiting;
  return h("div", { class: "page" }, h("div", { class: "head" }, h("div", {}, h("h1", {}, conv ? conv.title : "Writing assistant"), h("p", {}, "The assistant can only answer. You decide what goes into the book.")), conv && h("div", { class: "row" }, h("a", { href: `#/book/${book}/assist` }, "New conversation"), act("Delete this conversation", () => ask("Delete this conversation?", h("p", {}, "Your book does not depend on it. It cannot be brought back."), "Delete", async () => { await call("assist.deleteConversation", { book, id: conv.id }); go(`#/book/${book}/assist`); }, { danger: true }), "danger"))),
    conv && h("div", { class: "card" }, conv.turns.map((t) => turn(book, conv, t))), unanswered && h("p", { class: "note" }, "This request has no answer yet. ", act("Paste the answer", () => pasteBox({ conversation: conv.id, turn: waiting.id, prompt: "The prompt was copied earlier. Make a new request to see it again." }))),
    m.standing && h("p", { class: "note" }, "This book is kept for reference, so no text can be written into it."),
    h("div", { class: "card" }, at0, h("div", { class: "grid2" }, field("What to do", modeSel), field("Scene", sceneSel), topicF), about, extra, textF,
      h("div", { class: "row" }, con ? act("See what will be sent", () => { at0.replaceChildren(); return showSend(false); }, "main") : h("span", { class: "soft" }, "No connection is switched on. ", h("a", { href: "#/settings" }, "Set one up"), " or use copy and paste."), act("Use copy and paste instead", () => { at0.replaceChildren(); return showSend(true); }, con ? "" : "main"))),
    out, !conv && h("section", {}, h("h2", {}, "Earlier conversations"), lines(past.map((c) => h("li", {}, h("a", { href: `#/book/${book}/assist/c/${c.id}` }, c.title), h("span", { class: "small soft" }, `${MODES.find((x) => x[0] === c.task)?.[1] ?? ""}, ${when(c.at)}`))), "None yet.")));
}

const END = { length: "The answer stopped because it reached its length limit. The last part is missing.", refused: "The service declined to go on.", "context-full": "The model ran out of room.", interrupted: "This answer is incomplete.", cancelled: "You stopped this answer.", other: "The answer ended in an unusual way. Check that it is complete." };
function turn(book, conv, t) {
  if (t.role === "author") return h("div", { class: "turn author" }, h("strong", {}, "You"), prose(t.text || MODES.find((x) => x[0] === t.task)[1]), t.error && h("p", { class: "note bad" }, t.error));
  const at = problem(), r = t.reply, show = h("div");
  const preview = async (edited, pickNo = 0) => {
    const q = { book, conversation: conv.id, turn: t.id, ...(edited === null ? {} : { edited }), pick: pickNo }, p = await call("assist.previewDraft", q), box = area("edited", { rows: 14, value: p.text });
    show.replaceChildren(h("div", { class: "card" }, h("h2", {}, `Changes to ${p.name}`), problem(), p.problem && h("p", { class: "note bad" }, p.problem), !p.complete && h("p", { class: "note mine" }, "This text may be incomplete."), p.replaces && h("p", { class: "note mine" }, "This replaces the text of the whole scene. The text it replaces is kept among the earlier versions."), p.tidied.map((x) => h("p", { class: "small soft" }, x)),
      h("div", { class: "prose diff" }, p.changes.map((c) => (c.kind === "unchanged" ? h("p", {}, c.afterText) : [c.beforeText && h("p", { class: "removed" }, c.beforeText), c.afterText && h("p", { class: "added" }, c.afterText)]))),
      h("details", {}, h("summary", {}, "Change the text first"), box, act("Show the changes again", () => preview(box.value))),
      h("div", { class: "row" }, act("Put it into the scene", async () => { if (box.value !== p.text) { await preview(box.value); toast("These are your changes. Look at them, then press the button once more"); return; } await call("assist.applyDraft", { ...q, token: p.token }); toast("It is in the scene"); go(`#/book/${book}/write/${p.scene}`); }, "main", p.token ? {} : { disabled: true, title: p.problem }), act("Copy the text", () => copyText(p.text)), act("Set it aside", async () => { await call("assist.setAside", { book, conversation: conv.id, turn: t.id }); await again(); }), act("Close", () => show.replaceChildren()))));
  };
  const u = t.usage;
  return h("div", { class: "turn" }, h("strong", {}, t.via === "pasted" ? `Pasted: ${t.model}` : t.model ?? "Assistant"), t.finish && t.finish !== "complete" && h("p", { class: "note mine" }, END[t.finish] ?? t.error), at,
    r ? [r.conversation && prose(r.conversation, ""), r.problems.map((p) => h("p", { class: "note mine" }, p)),
      r.prose.map((p, i) => h("div", { class: "card" }, h("div", { class: "row" }, h("span", { class: "tag mine" }, t.draft?.state === "used" ? "in the scene" : t.draft?.state === "set-aside" ? "set aside" : "proposed text"), h("span", { class: "small soft" }, count(p.text.split(/\s+/).length, "word"))), prose(p.text), t.draft && act("Compare with the scene", () => preview(null, i), "main", t.draft.state === "ready" ? {} : { disabled: true }), !t.draft && act("Copy", () => copyText(p.text)))),
      t.draft && !r.prose.length && h("div", { class: "note mine" }, h("p", {}, "The answer does not mark which part is story text."), act("Choose the part to use", () => preview(t.text))),
      r.suggestions.length > 0 && h("div", {}, h("h3", {}, "Suggestions"), lines(r.suggestions.map((s, i) => h("li", {}, h("div", { class: "row" }, h("span", { class: "tag mine" }, plain(s.kind))), Object.entries(s.fields).map(([k, v]) => h("p", {}, k === "about" ? v : `${plain(k)}: ${v}`)), act(t.filed?.includes(i) ? "Kept" : "Keep it to decide later", async () => { await call("assist.keepSuggestion", { book, conversation: conv.id, turn: t.id, number: i }); toast("It is in Story, under Waiting"); await again(); }, "", t.filed?.includes(i) ? { disabled: true } : {}))), "")),
      r.notes.length > 0 && h("div", {}, h("h3", {}, "Notes"), lines(r.notes.map((n) => h("li", {}, h("div", { class: "row" }, h("span", { class: "tag" }, plain(n.kind)), n.paragraph && h("span", { class: "small soft" }, `paragraph ${n.paragraph}`)), n.quote && h("p", { class: "soft" }, `"${n.quote}"`), h("p", {}, n.text))), ""), t.saved && h("a", { href: `#/book/${book}/review/${t.saved}` }, "Answer these notes in Review"))] : prose(t.text, ""), show,
    u && (u.inputTokens || u.outputTokens) && h("p", { class: "small soft" }, `${(u.inputTokens ?? 0).toLocaleString()} tokens sent, ${(u.outputTokens ?? 0).toLocaleString()} received${u.cost ? `; the service reports a cost of ${u.cost}` : ""}.`));
}
