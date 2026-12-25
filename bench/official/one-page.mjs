// All ten tasks on one page, which the assistant works through by itself: it presses Start, does the task, types its answer and presses Submit.
// node bench/official/one-page.mjs, then http://127.0.0.1:8792/gemini-in-chrome (any other name after the slash is a separate run).
// The times are the server's. The next task is sent only after Start, and right or wrong is shown only at the end. Saved in work/official/one-page.json.
import { createServer } from "node:http";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { TASKS, score } from "./tasks.mjs";

const DIR = process.env.OUT_DIR ?? join(fileURLToPath(new URL(".", import.meta.url)), "../../work/official"), FILE = join(DIR, "one-page.json"), PORT = Number(process.env.PORT ?? 8792);
const runs = existsSync(FILE) ? JSON.parse(readFileSync(FILE, "utf8")) : {};
const save = () => { mkdirSync(DIR, { recursive: true }); writeFileSync(FILE, JSON.stringify(runs, null, 1)); };
const PROMPT = `Do the ${TASKS.length} tasks on this page yourself, one after another, without stopping to ask me. For each task:
1. Press "Start" on this page. The task appears and its timer runs.
2. Do the task on the website it links to. Open that website in a new tab, so that this page stays open.
3. Come back to this page, type your full answer in the answer box and press "Submit answer". The timer stops.
Then press "Start" for the next task. If you can't do a task, submit what you have and go on. Use only what you see on the websites. The shops and the form are practice sites: submit the form once and add to the cart, but don't place an order. Keep going until this page says "All tasks done".`;
const view = (name) => {
  const r = runs[name] ?? { done: [] }, n = r.done.length, t = TASKS[n];
  if (!t) return { state: "end", results: r.done.map(({ id, pass, ms, answer }) => ({ id, pass, ms, answer })) };
  if (!r.start) return { state: "ready", n: n + 1, of: TASKS.length };
  return { state: "running", n: n + 1, of: TASKS.length, elapsed: Date.now() - r.start, urls: t.urls, prompt: t.id === "two-tabs" ? t.prompt.replace(", which are both open in my tabs", "") : t.prompt };
};
const page = `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Ten timed tasks</title>
<style>:root{color-scheme:light dark}body{font:17px/1.5 system-ui;max-width:760px;margin:24px auto;padding:0 16px}pre{white-space:pre-wrap;font:inherit;background:#8882;padding:12px;border-radius:8px}
button{font:inherit;font-weight:600;padding:10px 18px;border-radius:8px;border:0;background:#1a66d6;color:#fff}textarea{width:100%;box-sizing:border-box;min-height:120px;font:inherit}table{border-collapse:collapse}td,th{border:1px solid #8886;padding:4px 10px;text-align:left}</style>
<h1>Ten timed tasks</h1><main id="main" aria-live="polite">Loading</main><details id="how"><summary>The prompt to give the assistant</summary><pre id="prompt"></pre><button id="copy">Copy prompt</button></details>
<script>
const PROMPT = ${JSON.stringify(PROMPT)}, api = "/api" + location.pathname, main = document.getElementById("main");
const el = (tag, props = {}, ...kids) => { const e = Object.assign(document.createElement(tag), props); e.append(...kids); return e; };
document.getElementById("prompt").textContent = PROMPT;
document.getElementById("copy").onclick = async (e) => { await navigator.clipboard.writeText(PROMPT); e.target.textContent = "Copied"; };
const send = async (body) => { const r = await fetch(api, body && { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }); if (r.ok) show(await r.json()); else alertText(await r.text()); };
const alertText = (text) => { document.getElementById("error")?.remove(); main.append(el("p", { id: "error", role: "alert", textContent: text })); };
let tick;
function show(s) {
  clearInterval(tick);
  document.getElementById("how").open = s.state === "ready" && s.n === 1;
  if (s.state === "ready") return main.replaceChildren(el("h2", { textContent: "Task " + s.n + " of " + s.of }), el("p", { textContent: "Press Start to see the task and start its timer." }), el("button", { textContent: "Start task " + s.n, onclick: () => send({ do: "start", n: s.n }) }));
  if (s.state === "running") {
    const time = el("span"), t0 = Date.now() - s.elapsed, answer = el("textarea", { ariaLabel: "Your answer to task " + s.n });
    const draw = () => { time.textContent = Math.round((Date.now() - t0) / 1000) + " s"; }; draw(); tick = setInterval(draw, 1000);
    return main.replaceChildren(el("h2", {}, "Task " + s.n + " of " + s.of + " is running: ", time), el("p", {}, "Website: ", ...s.urls.flatMap((u, i) => [...(i ? [" and "] : []), el("a", { href: u, target: "_blank", rel: "noreferrer", textContent: u })])),
      el("pre", { textContent: s.prompt }), el("label", {}, "Your answer", answer), el("p", {}, el("button", { textContent: "Submit answer " + s.n, onclick: () => send({ do: "submit", n: s.n, answer: answer.value }) })));
  }
  const text = s.results.map((r) => [r.id, r.pass ? "right" : "wrong", (r.ms / 1000).toFixed(1) + " s"].join("\\t")).join("\\n");
  main.replaceChildren(el("h2", { textContent: "All tasks done" }), el("p", { textContent: "Everything is saved. The timer page can be closed." }),
    el("table", {}, el("tr", {}, ...["Task", "Answer", "Time"].map((x) => el("th", { textContent: x }))), ...s.results.map((r) => el("tr", {}, el("td", { textContent: r.id }), el("td", { textContent: r.pass ? "right" : "wrong" }), el("td", { textContent: (r.ms / 1000).toFixed(1) + " s" })))),
    el("p", {}, el("button", { textContent: "Copy results", onclick: async (e) => { await navigator.clipboard.writeText(text); e.target.textContent = "Copied"; } })));
}
send();
</script></html>`;

createServer((req, res) => {
  const send = (code, type, body) => { res.writeHead(code, { "Content-Type": type, "Cache-Control": "no-store" }); res.end(body); };
  // Only this page may read or save: other sites open in the same browser can reach 127.0.0.1 too.
  if (req.headers.host !== `127.0.0.1:${PORT}` || (req.headers.origin && req.headers.origin !== `http://127.0.0.1:${PORT}`)) return send(403, "text/plain", "Forbidden");
  const [, api, name] = /^(\/api)?\/([a-z0-9-]{1,40})$/.exec(req.url) ?? [];
  if (!name) return send(404, "text/plain", "Add a name for the run to the address, such as /gemini-in-chrome");
  if (req.method === "GET") return api ? send(200, "application/json", JSON.stringify(view(name))) : send(200, "text/html; charset=utf-8", page);
  if (req.method !== "POST" || !api || !/^application\/json/.test(req.headers["content-type"] ?? "")) return send(404, "text/plain", "Not found");
  const at = Date.now();
  let body = ""; req.on("data", (d) => { body += d; if (body.length > 1e6) req.destroy(); });
  req.on("end", () => {
    try {
      const b = JSON.parse(body), r = (runs[name] ??= { done: [] }), t = TASKS[r.done.length];
      // A second press, or a press in an old copy of the page, must not touch the next task: it just shows where the run is.
      if (t && b.n === r.done.length + 1) {
        if (b.do === "start") r.start ??= at;
        else if (b.do === "submit" && r.start) {
          if (typeof b.answer !== "string" || !b.answer.trim()) throw new Error("Type your answer in the box first.");
          r.done.push({ id: t.id, ...score(t.id, b.answer), ms: at - r.start, answer: b.answer, startedAt: new Date(r.start).toISOString() }); delete r.start;
        }
        save();
      }
      send(200, "application/json", JSON.stringify(view(name)));
    } catch (e) { send(400, "text/plain", e.message); }
  });
}).listen(PORT, "127.0.0.1", () => console.log(`http://127.0.0.1:${PORT}/gemini-in-chrome`));
