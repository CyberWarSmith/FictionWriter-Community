// Small tools the views share. Text from a book, a file or an assistant is only ever placed on the page as text.
export function h(tag, attrs, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs ?? {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith("on")) e.addEventListener(k.slice(2), v);
    else if (k === "value") e.value = v;
    else if (k === "checked" || k === "disabled" || k === "selected" || k === "open") e[k] = !!v;
    else e.setAttribute(k, v === true ? "" : String(v));
  }
  e.append(...kids.flat(5).filter((x) => x !== null && x !== undefined && x !== false));
  return e;
}
let token = null;
export class Failure extends Error { constructor(e) { super(e.message); this.code = e.code; } }
async function post(path, input, signal) {
  const headers = { "content-type": "application/json" };
  if (token) headers["x-fw-token"] = token;
  let r;
  try { r = await fetch(path, { method: "POST", headers, body: JSON.stringify(input ?? {}), signal }); }
  catch { throw new Failure({ code: "CLOSED", message: "FictionWriter is not running. Open it again from its shortcut. Text that is already saved is safe." }); }
  return r;
}
export async function call(op, input) {
  if (!token && op !== "session") token = (await call("session")).token;
  const j = await (await post(`/api/${op}`, input)).json();
  if (j.error) throw new Failure(j.error);
  return j.data;
}
export async function stream(input, on) {
  if (!token) await call("state");
  const r = await post("/api/send", input), rd = r.body.getReader(), dec = new TextDecoder();
  let buf = "", ended = false;
  for (;;) {
    let c;
    try { c = await rd.read(); } catch { break; }
    if (c.done) break;
    buf += dec.decode(c.value, { stream: true });
    for (let i; (i = buf.indexOf("\n")) >= 0; buf = buf.slice(i + 1)) if (i > 0) { const e = JSON.parse(buf.slice(0, i)); if (e.type === "done" || e.type === "error") ended = true; on(e); }
  }
  if (!ended) on({ type: "error", code: "CLOSED", message: "The connection to FictionWriter was lost before the answer was complete." });
}
let hush;
export function toast(t) { const e = document.getElementById("toast"); e.textContent = t; e.classList.add("on"); clearTimeout(hush); hush = setTimeout(() => e.classList.remove("on"), 3500); }
// Shows a problem beside what caused it, or in a short message when there is no better place.
export function trouble(e, where) { if (!(e instanceof Failure)) console.error(e); const t = e.message || "Something went wrong."; if (where?.isConnected) { where.replaceChildren(h("p", { class: "note bad", role: "alert" }, t)); where.scrollIntoView({ block: "nearest" }); } else toast(t); }
// A button that cannot be pressed twice while it works.
export function act(label, fn, cls = "", more = {}) {
  const b = h("button", { type: "button", class: cls, ...more, onclick: async () => { if (b.disabled) return; b.disabled = true; try { await fn(b); } catch (e) { trouble(e, b.closest("dialog,.card,.about,.page")?.querySelector(".problem")); } finally { if (!more.disabled) b.disabled = false; } } }, label);
  return b;
}
let ids = 0;
// The hint is announced as a description, so that the name of the field stays short.
export function field(label, input, hint) {
  const small = hint && h("small", { id: `hint-${++ids}` }, hint);
  if (small) { input.setAttribute("aria-label", label); input.setAttribute("aria-describedby", small.id); }
  return h("label", { class: "f" }, label, small, input);
}
export const input = (name, a = {}) => h("input", { name, type: "text", autocomplete: "off", ...a });
export const area = (name, a = {}) => h("textarea", { name, rows: 3, ...a });
export const pick = (name, options, value, a = {}) => h("select", { name, ...a }, options.map((o) => { const [v, t] = Array.isArray(o) ? o : [o, plain(o)]; return h("option", { value: v, selected: v === value }, t); }));
export const check = (name, label, on, value) => h("label", { class: "check" }, h("input", { type: "checkbox", name, checked: on, ...(value ? { value } : {}) }), h("span", {}, label));
export const plain = (t) => { const x = String(t).replace(/[-_]/g, " ").toLowerCase(); return x.charAt(0).toUpperCase() + x.slice(1); };
export const count = (n, one, many = `${one}s`) => `${Number(n).toLocaleString()} ${n === 1 ? one : many}`;
export const when = (iso) => { const d = new Date(iso); return Number.isNaN(+d) ? "" : d.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" }); };
export const problem = () => h("div", { class: "problem" });
export function read(form) {
  const o = {};
  for (const e of form.querySelectorAll("input[name],select[name],textarea[name]")) {
    if (e.type === "checkbox") { if (e.hasAttribute("value")) (o[e.name] ??= []).push(...(e.checked ? [e.value] : [])); else o[e.name] = e.checked; }
    else if (e.type === "radio") { if (e.checked) o[e.name] = e.value; } else o[e.name] = e.value;
  }
  return o;
}
// A form in a window of its own. `go` receives what was entered; an error keeps the window open.
export function ask(title, body, label, go, { cancel = "Cancel", danger = false } = {}) {
  const at = problem(), d = h("dialog", { "aria-label": title });
  const ok = label && h("button", { class: danger ? "danger" : "main", type: "submit" }, label);
  const f = h("form", { method: "dialog", onsubmit: async (e) => { e.preventDefault(); if (!ok || ok.disabled) return; ok.disabled = true; try { const keep = await go(read(f), f); if (keep !== "stay") d.close(); } catch (x) { trouble(x, at); } finally { ok.disabled = false; } } }, h("div", {}, h("h2", {}, title), body, at, h("div", { class: "row" }, ok, h("button", { type: "button", onclick: () => d.close() }, cancel))));
  f.firstChild.style.display = "grid"; f.firstChild.style.gap = "14px";
  d.append(f); document.body.append(d); d.addEventListener("close", () => d.remove()); d.showModal();
  return d;
}
const inline = (t) => t.split(/(\*\*[^*\n]+\*\*|\*[^*\n]+\*|_[^_\n]+_)/).map((x) => (/^\*\*.+\*\*$/.test(x) ? h("strong", {}, x.slice(2, -2)) : /^(\*.+\*|_.+_)$/.test(x) ? h("em", {}, x.slice(1, -1)) : x.replace(/\\([*_\\])/g, "$1")));
// Story text and answers: paragraphs, emphasis, scene breaks, simple lists and headings. Anything else stays as typed.
export function prose(text, cls = "prose") {
  return h("div", { class: cls }, String(text ?? "").trim().split(/\n{2,}/).map((p) => {
    if (/^\s*(?:\*\s*){3}$/.test(p)) return h("hr");
    if (/^#{1,6} /.test(p) && !p.includes("\n")) return h("h3", {}, inline(p.replace(/^#+ /, "")));
    const ls = p.split("\n");
    if (ls.every((l) => /^\s*[-*] /.test(l))) return h("ul", {}, ls.map((l) => h("li", {}, inline(l.replace(/^\s*[-*] /, "")))));
    return h("p", {}, ls.flatMap((l, i) => (i ? [h("br"), ...inline(l)] : inline(l))));
  }));
}
export const lines = (xs, empty) => (xs.length ? h("ul", { class: "list" }, xs) : h("p", { class: "soft" }, empty));
export function tabs(all, at, go) { return h("div", { class: "tabs", role: "tablist" }, all.map(([id, t]) => h("button", { type: "button", role: "tab", "aria-selected": id === at ? "true" : "false", onclick: () => go(id) }, t))); }
export function save({ name, type, data }) { const b = Uint8Array.from(atob(data), (c) => c.charCodeAt(0)), a = h("a", { href: URL.createObjectURL(new Blob([b], { type })), download: name }); document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 20000); }
export const fileData = (f) => new Promise((ok, no) => { const r = new FileReader(); r.onload = () => ok(String(r.result).split(",")[1] ?? ""); r.onerror = () => no(new Failure({ code: "FILE", message: "That file could not be read." })); r.readAsDataURL(f); });
export const go = (to) => { if (location.hash === to) dispatchEvent(new HashChangeEvent("hashchange")); else location.hash = to; };
export async function copyText(t) { try { await navigator.clipboard.writeText(t); toast("Copied"); } catch { toast("Copying was not allowed. Select the text and press Ctrl+C."); } }
