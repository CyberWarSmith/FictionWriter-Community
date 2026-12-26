// The window's frame: which view is shown, the side list and the state shared by all views.
import { h, call, toast, trouble, act, ask, problem } from "./core.js";
import * as library from "./view-library.js";
import * as write from "./view-write.js";
import * as story from "./view-story.js";
import * as assist from "./view-assist.js";
import * as review from "./view-review.js";
import * as more from "./view-more.js";

export const app = { state: null, book: null, title: null, leave: null };
export async function refresh() { app.state = await call("state"); const r = document.documentElement, t = app.state.settings.theme; r.dataset.theme = t === "auto" ? (matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light") : t; r.style.setProperty("--text", `${app.state.settings.textSize}px`); return app.state; }
matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => { if (app.state?.settings.theme === "auto") void refresh(); });

const PRIVACY = { remote: "goes over the internet", "this-computer": "a program on this computer", "local-network": "another computer on your network" };
function side(at) {
  const st = app.state, b = app.book, link = (href, text, on) => h("a", { href, ...(on ? { "aria-current": "page" } : {}) }, text);
  const c = st.connection;
  return h("nav", { class: "side", "aria-label": "Main" },
    link("#/library", "Library", at[0] === "library"),
    b && [h("p", { class: "group" }, app.title), ...[["home", "Overview"], ["write", "Write"], ["story", "Story"], ["assist", "Writing assistant"], ["review", "Review"], ["finish", "Read and export"]].map(([k, t]) => link(`#/book/${b}/${k}`, t, at[0] === "book" && at[2] === k))],
    h("p", { class: "group" }, "Everything"),
    link("#/profile", "How I write", at[0] === "profile"), link("#/backup", "Backup and recovery", at[0] === "backup"), link("#/settings", "Settings", at[0] === "settings"), link("#/help", "Help", at[0] === "help"),
    h("div", { class: "foot" }, c ? h("span", {}, `Assistant: ${c.label}${c.model ? `, ${c.model}` : ""} (${PRIVACY[c.privacy]})`) : h("span", {}, "No AI connected. Everything except asking an assistant works."),
      act("Close FictionWriter", () => ask("Close FictionWriter?", h("p", {}, "Your writing is already saved in your library."), "Close", async () => { await app.leave?.(); await call("quit"); document.getElementById("app").replaceChildren(h("div", { class: "plain" }, h("h1", {}, "FictionWriter is closed"), h("p", {}, "You can close this tab. Open FictionWriter again from its shortcut."))); }))));
}

let turn = 0;
async function show() {
  const mine = ++turn, root = document.getElementById("app");
  try {
    if (app.leave) { const f = app.leave; app.leave = null; await f(); }
    if (!app.state) await refresh();
    const at = location.hash.replace(/^#\//, "").split("/").map(decodeURIComponent).filter(Boolean);
    if (!app.state.library) { const v = at[0] === "settings" || at[0] === "help" ? more[at[0]](at) : library.welcome(); const page = await v; if (mine === turn) root.replaceChildren(h("main", { id: "main", tabindex: "-1" }, page)); return; }
    if (!at.length) at.push("library");
    if (at[0] === "book" && at[1] !== app.book) { const b = app.state.library.books.find((x) => x.slug === at[1]) ?? (await refresh()).library?.books.find((x) => x.slug === at[1]); if (!b) { location.hash = "#/library"; return; } app.book = b.slug; app.title = b.title; }
    const views = { library: library.library, universe: library.universe, profile: more.profile, backup: more.backup, settings: more.settings, help: more.help };
    const books = { home: write.home, write: write.write, story: story.story, assist: assist.assist, review: review.review, finish: more.finish };
    const v = at[0] === "book" ? books[at[2] ?? "home"] : views[at[0]];
    if (!v) { location.hash = "#/library"; return; }
    if (at[0] === "book") at[2] ??= "home";
    const page = await v(at);
    if (mine !== turn) return;
    root.replaceChildren(h("div", { class: "frame" }, side(at), h("main", { id: "main", tabindex: "-1" }, page)));
    document.title = `${document.querySelector("main h1")?.textContent ?? "FictionWriter"} | FictionWriter`;
  } catch (e) {
    if (mine !== turn) return;
    const at = problem();
    root.replaceChildren(h("div", { class: "plain" }, h("h1", {}, "This cannot be shown"), at, h("p", { class: "row" }, h("a", { href: "#/library" }, "Back to the library"), " ", act("Try again", async () => { await refresh(); await show(); }))));
    trouble(e, at);
  }
}
addEventListener("hashchange", () => void show());
export const again = async () => { await refresh(); await show(); };
setInterval(() => { call("alive").catch(() => undefined); }, 20000);
addEventListener("unhandledrejection", (e) => { toast(e.reason?.message ?? "Something went wrong."); });
void show();
