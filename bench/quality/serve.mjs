// Serves the benchmark pages and the Gemini-in-Chrome capture page.
//   node bench/quality/serve.mjs            -> http://127.0.0.1:8787/capture  (capture Gemini in Chrome answers)
// Test pages are at /f/<file>; answers are saved to bench/results/gemini-in-chrome.json.
import { createServer } from "node:http";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { extname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { CASES, buildFixtures } from "./cases.mjs";

const HERE = fileURLToPath(new URL(".", import.meta.url));
export const FIXTURES = join(HERE, "../../work/bench-fixtures"), RESULTS = join(HERE, "../results");
export const PORT = 8787, BASE = `http://127.0.0.1:${PORT}`;
const TYPES = { ".html": "text/html; charset=utf-8", ".pdf": "application/pdf", ".json": "application/json" };
const geminiFile = join(RESULTS, "gemini-in-chrome.json");
const readGemini = () => (existsSync(geminiFile) ? JSON.parse(readFileSync(geminiFile, "utf8")) : {});

const capturePage = () => `<!doctype html><meta charset="utf-8"><title>Gemini in Chrome capture</title>
<style>body{font:15px/1.45 system-ui;max-width:900px;margin:20px auto;padding:0 16px}.case{border:1px solid #ccc;border-radius:8px;padding:12px;margin:12px 0}
.case.done{border-color:#2a7;background:#f3fbf6}textarea{width:100%;min-height:90px;font:14px/1.4 ui-monospace,Consolas,monospace}code{background:#eee;padding:1px 4px}
.prompt{background:#f5f5f5;padding:8px;border-radius:6px;white-space:pre-wrap}button{margin:4px 4px 4px 0}.t{color:#555;font-size:13px}</style>
<h1>Gemini in Chrome: capture answers</h1>
<ol><li>For each case, open its test tab(s). With several tabs, add the others to Gemini with @.</li>
<li>Open Gemini in Chrome, start a <b>new chat</b>, paste the prompt and press <b>Start</b> as you send it, <b>First words</b> when text appears, <b>Done</b> when it finishes.</li>
<li>Copy Gemini's whole answer into the box and press <b>Save</b>. Saved cases turn green; you can redo any.</li></ol>
<p class="t">Saved: <span id="count"></span> / ${CASES.length}</p>
<div id="list"></div>
<script>
const CASES = ${JSON.stringify(CASES.map(({ id, category, tabs, fullPrompt, select }) => ({ id, category, tabs, prompt: fullPrompt, select })))};
let saved = {};
const fmt = (ms) => ms == null ? "–" : (ms / 1000).toFixed(1) + " s";
async function load() { saved = await (await fetch("/api/gemini")).json(); render(); }
function render() {
  document.getElementById("count").textContent = Object.keys(saved).length;
  document.getElementById("list").replaceChildren(...CASES.map((c, i) => {
    const d = document.createElement("div"); d.className = "case" + (saved[c.id] ? " done" : ""); const s = saved[c.id] || {};
    d.innerHTML = '<b>' + (i + 1) + '. ' + c.id + '</b> <span class="t">(' + c.category + ')</span><br>Tabs: ' + c.tabs.map(t => '<a href="/f/' + t + '" target="_blank">' + t + '</a>').join(", ") +
      (c.select ? '<p class="t">First select this text on the page: <code>' + c.select + '…</code> (to the end of its paragraph)</p>' : '') + '<div class="prompt"></div><button data-a="copy">Copy prompt</button> <button data-a="start">Start</button><button data-a="first">First words</button><button data-a="done">Done</button>' +
      ' <span class="t timing"></span><textarea placeholder="Paste Gemini\\'s answer here"></textarea><button data-a="save">Save</button>';
    d.querySelector(".prompt").textContent = c.prompt; const ta = d.querySelector("textarea"); ta.value = s.answer || "";
    const t = { start: s.start, first: s.firstMs, done: s.doneMs };
    const show = () => d.querySelector(".timing").textContent = "first words " + fmt(t.first) + ", done " + fmt(t.done);
    show();
    d.onclick = async (e) => {
      const a = e.target.dataset?.a; if (!a) return;
      if (a === "copy") await navigator.clipboard.writeText(c.prompt);
      if (a === "start") { t.start = Date.now(); t.first = t.done = null; }
      if (a === "first" && t.start) t.first = Date.now() - t.start;
      if (a === "done" && t.start) t.done = Date.now() - t.start;
      if (a === "save") { await fetch("/api/gemini", { method: "POST", body: JSON.stringify({ id: c.id, answer: ta.value, firstMs: t.first ?? null, doneMs: t.done ?? null }) }); return load(); }
      show();
    };
    return d;
  }));
}
load();
</script>`;

export async function startServer(port = PORT) {
  await buildFixtures(FIXTURES);
  mkdirSync(RESULTS, { recursive: true });
  const server = createServer((req, res) => {
    const url = new URL(req.url, BASE);
    if (url.pathname === "/capture") { res.writeHead(200, { "Content-Type": TYPES[".html"] }); return res.end(capturePage()); }
    if (url.pathname === "/api/gemini" && req.method === "GET") { res.writeHead(200, { "Content-Type": TYPES[".json"] }); return res.end(JSON.stringify(readGemini())); }
    if (url.pathname === "/api/gemini" && req.method === "POST") {
      let body = ""; req.on("data", (d) => { body += d; if (body.length > 2e6) req.destroy(); });
      return req.on("end", () => {
        try {
          const { id, answer, firstMs, doneMs } = JSON.parse(body);
          if (!CASES.some((c) => c.id === id) || typeof answer !== "string") throw new Error("bad case");
          const all = readGemini(); all[id] = { answer, firstMs, doneMs, savedAt: new Date().toISOString() };
          writeFileSync(geminiFile, JSON.stringify(all, null, 2)); res.writeHead(204); res.end();
        } catch (e) { res.writeHead(400); res.end(String(e.message)); }
      });
    }
    const name = url.pathname.startsWith("/f/") ? url.pathname.slice(3) : null;
    if (name && /^[\w.-]+$/.test(name) && existsSync(join(FIXTURES, name))) { res.writeHead(200, { "Content-Type": TYPES[extname(name)] ?? "application/octet-stream" }); return res.end(readFileSync(join(FIXTURES, name))); }
    res.writeHead(404); res.end("not found");
  });
  // The capture server may already be running for Gemini in Chrome: then reuse it (same files, same URLs).
  const ok = await new Promise((r) => { server.once("error", (e) => r(e.code === "EADDRINUSE" ? false : Promise.reject(e))); server.listen(port, "127.0.0.1", () => r(true)); });
  return ok ? server : null;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  await startServer();
  console.log(`Gemini capture page: ${BASE}/capture   (Ctrl-C to stop)`);
}
