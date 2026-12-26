// Writes one page with the ten tasks, which an assistant works through by itself in a single tab: it presses Start, follows the link, comes back, types its answer and presses Submit.
// node bench/official/one-page.mjs, then host work/official/one-page/index.html on a web address: Gemini in Chrome refuses files and 127.0.0.1.
// The run is kept in the browser's localStorage, so it survives leaving the page. The page holds no right answers: score the copied results with score() in tasks.mjs.
import { mkdirSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { TASKS } from "./tasks.mjs";

const tasks = TASKS.map(({ id, urls, prompt }) => ({ id, urls, prompt: id === "two-tabs" ? prompt.replace(", which are both open in my tabs", "") : prompt }));
const page = `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><meta name="robots" content="noindex"><title>Ten timed tasks</title>
<style>:root{color-scheme:light dark}body{font:17px/1.5 system-ui;max-width:760px;margin:24px auto;padding:0 16px}pre{white-space:pre-wrap;font:inherit;background:#8882;padding:12px;border-radius:8px}
button{font:inherit;font-weight:600;padding:10px 18px;border-radius:8px;border:0;background:#1a66d6;color:#fff}#reset{background:#777}textarea{width:100%;box-sizing:border-box;min-height:120px;font:inherit}a{overflow-wrap:anywhere}table{border-collapse:collapse}td,th{border:1px solid #8886;padding:4px 10px;text-align:left}</style>
<h1>Ten timed tasks</h1><main id="main" aria-live="polite">Loading</main>
<details id="how"><summary>For the person running this</summary><p>Copy the prompt, paste it into the assistant on this tab and send it.</p><pre id="prompt"></pre><button id="copy">Copy prompt</button> <button id="reset">Delete the saved times and start over</button></details>
<script>
const TASKS = ${JSON.stringify(tasks).replace(/</g, "\\u003c")};
const HOME = location.origin + location.pathname, main = document.getElementById("main"), how = document.getElementById("how");
const PROMPT = \`Do the \${TASKS.length} tasks on this page yourself, one after another, in this one tab, without stopping to ask me. The page is \${HOME} and it keeps its timer and your progress when you leave it. For each task:
1. Press "Start" on the page. The task appears and its timer runs. Read the task.
2. Follow the task's link in this same tab and do the task there.
3. Go back to \${HOME}, type your full answer in the answer box and press "Submit answer". The timer stops.
Then press "Start" for the next task. If you can't do a task, submit what you have and go on. Use only what you see on the websites. The shops and the form are practice sites: submit the form once and add to the cart, but don't place an order. Keep going until the page says that all tasks are done.\`;
const el = (tag, props = {}, ...kids) => { const e = Object.assign(document.createElement(tag), props); e.append(...kids); return e; };
const load = () => JSON.parse(localStorage.timedTasks ?? '{"done":[]}'), save = (run) => { localStorage.timedTasks = JSON.stringify(run); show(); };
document.getElementById("prompt").textContent = PROMPT;
document.getElementById("copy").onclick = async (e) => { await navigator.clipboard.writeText(PROMPT); e.target.textContent = "Copied"; };
document.getElementById("reset").onclick = () => save({ done: [] });
let tick;
function show() {
  clearInterval(tick);
  const run = load(), n = run.done.length + 1, t = TASKS[n - 1];
  how.open = n === 1 && !run.start;
  if (!t) return main.replaceChildren(el("h2", { textContent: "All tasks done" }),
    el("table", {}, el("tr", {}, el("th", { textContent: "Task" }), el("th", { textContent: "Time" })), ...run.done.map((r) => el("tr", {}, el("td", { textContent: r.id }), el("td", { textContent: (r.ms / 1000).toFixed(1) + " s" })))),
    el("p", {}, el("button", { textContent: "Copy results", onclick: async (e) => { await navigator.clipboard.writeText(JSON.stringify(run.done)); e.target.textContent = "Copied"; } })));
  // The number is checked again on every press: a double press, or one in an old copy of the page, must not touch the next task.
  const press = (change) => () => { const now = load(); if (now.done.length + 1 === n) change(now); save(now); };
  if (!run.start) return main.replaceChildren(el("h2", { textContent: "Task " + n + " of " + TASKS.length }), el("p", { textContent: "Press Start to see the task and start its timer." }),
    el("button", { textContent: "Start task " + n, onclick: press((r) => { r.start ??= Date.now(); }) }));
  const time = el("span"), answer = el("textarea", { ariaLabel: "Your answer to task " + n }), error = el("p", { role: "alert" });
  const draw = () => { time.textContent = Math.round((Date.now() - run.start) / 1000) + " s"; }; draw(); tick = setInterval(draw, 1000);
  main.replaceChildren(el("h2", {}, "Task " + n + " of " + TASKS.length + " is running: ", time), el("p", {}, "Website: ", ...t.urls.flatMap((u, i) => [...(i ? [" and "] : []), el("a", { href: u, textContent: u })])),
    el("pre", { textContent: t.prompt }), el("label", {}, "Your answer", answer), error,
    el("p", {}, el("button", { textContent: "Submit answer " + n, onclick: () => {
      if (!answer.value.trim()) { error.textContent = "Type your answer in the box first."; return; }
      press((r) => { if (r.start) { r.done.push({ id: t.id, ms: Date.now() - r.start, startedAt: new Date(r.start).toISOString(), answer: answer.value }); delete r.start; } })();
    } })));
}
addEventListener("pageshow", show); // also when Back shows the page as it was left
</script></html>`;
const dir = fileURLToPath(new URL("../../work/official/one-page/", import.meta.url));
mkdirSync(dir, { recursive: true });
writeFileSync(dir + "index.html", page);
console.log(dir + "index.html");
