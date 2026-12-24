// The page for running the tasks by hand in an official assistant: node bench/official/sheet.mjs, then http://127.0.0.1:8790
// Results go to work/official/sheet.json. The page never shows the right answers.
import { createServer } from "node:http";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { PRODUCTS, TASKS } from "./tasks.mjs";

const DIR = join(fileURLToPath(new URL(".", import.meta.url)), "../../work/official"), FILE = join(DIR, "sheet.json"), PORT = Number(process.env.PORT ?? 8790);
const read = () => (existsSync(FILE) ? JSON.parse(readFileSync(FILE, "utf8")) : {});
const page = `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Compare assistants</title>
<style>:root{color-scheme:light dark}body{font:16px/1.5 system-ui;max-width:760px;margin:24px auto;padding:0 16px}section{border:1px solid #8886;border-radius:8px;padding:12px 16px;margin:16px 0}
section.done{border-color:#2a7}pre{white-space:pre-wrap;font:inherit;background:#8882;padding:8px;border-radius:6px}button,select,input{font:inherit;padding:4px 10px}textarea{width:100%;box-sizing:border-box;min-height:80px;font:inherit}</style>
<h1>Compare assistants</h1>
<p><label>Assistant <select id="product">${PRODUCTS.map((p) => `<option>${p}</option>`).join("")}</select></label> <label>Model shown <input id="model" placeholder="e.g. Pro"></label></p>
<ol><li>Open the page and start a new chat in the assistant.</li><li>Press Copy, paste the prompt and send it. The timer starts at Copy.</li><li>Press Finished when the answer is complete, paste the whole answer and Save.</li></ol>
<p>Saved: <b id="count"></b></p><div id="list"></div>
<script>
const TASKS = ${JSON.stringify(TASKS.map(({ id, kind, urls, prompt }) => ({ id, kind, urls, prompt })))};
const $ = (id) => document.getElementById(id), el = (tag, props = {}, ...kids) => { const e = Object.assign(document.createElement(tag), props); e.append(...kids); return e; };
let saved = {};
// What isn't saved yet stays in the browser: an assistant can open a task in this very tab.
const drafts = JSON.parse(localStorage.drafts ?? "{}");
const keep = (key, change) => { drafts[key] = { ...drafts[key], ...change }; localStorage.drafts = JSON.stringify(drafts); };
function render() {
  const p = $("product").value;
  $("count").textContent = TASKS.filter((t) => saved[p + "/" + t.id]).length + " of " + TASKS.length;
  $("list").replaceChildren(...TASKS.map((t, i) => {
    const key = p + "/" + t.id, old = { ...saved[key], ...drafts[key] }; let start = old.start ?? 0, ms = old.ms ?? null;
    const time = el("span", { textContent: ms ? " " + Math.round(ms / 1000) + " s" : start ? " timing…" : "" }), answer = el("textarea", { value: old.answer ?? "", oninput: (e) => keep(key, { answer: e.target.value }), ariaLabel: "Answer to task " + (i + 1) });
    const asks = el("input", { type: "number", min: 0, value: old.asks ?? 0, oninput: (e) => keep(key, { asks: e.target.value }), style: "width:4em" }), failed = el("input", { type: "checkbox", checked: Boolean(old.failed), onchange: (e) => keep(key, { failed: e.target.checked }) });
    const box = el("section", { className: saved[key] ? "done" : "" }, el("h2", { textContent: i + 1 + ". " + t.id }),
      el("p", {}, ...t.urls.flatMap((u, n) => [el("a", { href: u, target: "_blank", rel: "noreferrer", textContent: t.urls.length > 1 ? "Open page " + (n + 1) : "Open the page" }), " "]), t.urls.length > 1 ? "Open both, and add the other tab to the chat." : ""),
      el("pre", { textContent: t.prompt }),
      el("button", { textContent: "Copy", onclick: async () => { await navigator.clipboard.writeText(t.prompt); start = Date.now(); ms = null; keep(key, { start, ms }); time.textContent = " timing…"; } }), " ",
      el("button", { textContent: "Finished", onclick: () => { if (start) { ms = Date.now() - start; start = 0; keep(key, { start, ms }); time.textContent = " " + Math.round(ms / 1000) + " s"; } } }), time, el("br"), answer,
      el("p", {}, el("label", {}, "Times it asked for approval ", asks), " ", el("label", {}, failed, " It gave up or couldn't do it")),
      el("button", { textContent: "Save", onclick: async () => {
        const r = await fetch("/save", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ product: p, id: t.id, answer: answer.value, ms, asks: Number(asks.value), failed: failed.checked, model: $("model").value }) });
        if (r.ok) { saved = await r.json(); delete drafts[key]; localStorage.drafts = JSON.stringify(drafts); box.className = "done"; $("count").textContent = TASKS.filter((x) => saved[p + "/" + x.id]).length + " of " + TASKS.length; } else time.textContent = " Not saved: " + await r.text();
      } }));
    return box;
  }));
}
$("product").onchange = render;
fetch("/results").then((r) => r.json()).then((s) => { saved = s; render(); });
</script></html>`;

createServer((req, res) => {
  const send = (code, type, body) => { res.writeHead(code, { "Content-Type": type }); res.end(body); };
  // Only this page may read or save: other sites open in the same browser can reach 127.0.0.1 too.
  if (req.headers.host !== `127.0.0.1:${PORT}` || (req.headers.origin && req.headers.origin !== `http://127.0.0.1:${PORT}`)) return send(403, "text/plain", "Forbidden");
  if (req.method === "GET" && req.url === "/") return send(200, "text/html; charset=utf-8", page);
  if (req.method === "GET" && req.url === "/results") return send(200, "application/json", JSON.stringify(read()));
  if (req.method !== "POST" || req.url !== "/save" || !/^application\/json/.test(req.headers["content-type"] ?? "")) return send(404, "text/plain", "Not found");
  let body = ""; req.on("data", (d) => { body += d; if (body.length > 1e6) req.destroy(); });
  req.on("end", () => {
    try {
      const { product, id, answer, ms, asks, failed, model } = JSON.parse(body);
      if (!PRODUCTS.includes(product) || !TASKS.some((t) => t.id === id)) throw new Error("unknown task");
      if (typeof answer !== "string" || (!answer.trim() && !failed)) throw new Error("paste the answer first");
      const all = read(); all[`${product}/${id}`] = { answer, ms: Number.isFinite(ms) ? ms : null, asks: Number(asks) || 0, failed: Boolean(failed), model: String(model ?? "").slice(0, 100), at: new Date().toISOString() };
      mkdirSync(DIR, { recursive: true }); writeFileSync(FILE, JSON.stringify(all, null, 1)); send(200, "application/json", JSON.stringify(all));
    } catch (e) { send(400, "text/plain", e.message); }
  });
}).listen(PORT, "127.0.0.1", () => console.log(`http://127.0.0.1:${PORT}`));
