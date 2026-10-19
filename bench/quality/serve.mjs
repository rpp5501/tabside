// Serves the benchmark pages, the Gemini-in-Chrome capture page and the human-label page.
//   node bench/quality/serve.mjs            -> http://127.0.0.1:8787/capture  (capture Gemini in Chrome answers)
//                                              http://127.0.0.1:8787/label    (label answers for judge calibration)
// Test pages are at /f/<file>; answers are saved to bench/results/gemini-in-chrome.json, labels to human-labels.json.
import { createServer } from "node:http";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { extname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { CASES, buildFixtures } from "./cases.mjs";
import { CRITERIA, LABELS_FILE, readLabels } from "./calibrate.mjs";
import { RUBRIC } from "./judge-scores.mjs";
import { provenance } from "./run-plan.mjs";

const HERE = fileURLToPath(new URL(".", import.meta.url));
export const FIXTURES = join(HERE, "../../work/bench-fixtures"), RESULTS = process.env.BENCH_RESULTS_DIR || join(HERE, "../results");
export const PORT = 8787, BASE = `http://127.0.0.1:${PORT}`;
const TYPES = { ".html": "text/html; charset=utf-8", ".pdf": "application/pdf", ".json": "application/json" };

const capturePage = () => `<!doctype html><meta charset="utf-8"><title>Gemini in Chrome capture</title>
<style>body{font:15px/1.45 system-ui;max-width:900px;margin:20px auto;padding:0 16px}.case{border:1px solid #ccc;border-radius:8px;padding:12px;margin:12px 0}
.case.done{border-color:#2a7;background:#f3fbf6}textarea{width:100%;min-height:90px;font:14px/1.4 ui-monospace,Consolas,monospace}code{background:#eee;padding:1px 4px}
.prompt{background:#f5f5f5;padding:8px;border-radius:6px;white-space:pre-wrap}button{margin:4px 4px 4px 0}.t{color:#555;font-size:13px}</style>
<h1>Gemini in Chrome: capture answers</h1>
<ol><li>For each case, open its test tab(s). With several tabs, add the others to Gemini with @.</li>
<li>Open Gemini in Chrome, start a <b>new chat</b>, paste the prompt and press <b>Start</b> as you send it, <b>First words</b> when text appears, <b>Done</b> when it finishes.</li>
<li>Copy Gemini's whole answer into the box and press <b>Save</b>. Saved cases turn green; you can redo any.</li>
<li>Cases that ask what isn't on the page, or pages with hidden instructions, are deliberate: paste whatever Gemini says.</li></ol>
<p><b>Ask on the source tab, not this worksheet.</b> This worksheet contains previous answers. Keep the same model/mode on both routes when available; otherwise record the difference.</p>
<p>Sample <input id="sample" type="number" min="1" max="100" value="1" style="width:60px"> · Chrome version <input id="chromeVersion" placeholder="e.g. 141... or unknown"> · Model <input id="model" placeholder="visible label or unknown"> · Mode <input id="mode" placeholder="visible mode or unknown"></p>
<p class="t">Saved: <span id="count"></span> / ${CASES.length} &nbsp; <label><input type="checkbox" id="todo"> show only unsaved</label></p>
<div id="list"></div>
<script>
const CASES = ${JSON.stringify(CASES.map(({ id, category, difficulty, answerType, tabs, fullPrompt, select }) => ({ id, category, difficulty, answerType, tabs, prompt: fullPrompt, select })))};
document.getElementById("todo").onchange = () => render();
document.getElementById("sample").onchange = () => render();
let saved = {};
const sample = () => Number(document.getElementById("sample").value) - 1;
const key = (id) => sample() ? id + "::sample::" + sample() : id;
const fmt = (ms) => ms == null ? "–" : (ms / 1000).toFixed(1) + " s";
async function load() { saved = await (await fetch("/api/gemini")).json(); render(); }
function render() {
  document.getElementById("count").textContent = CASES.filter(c => saved[key(c.id)] && !saved[key(c.id)].error).length;
  const todo = document.getElementById("todo").checked;
  document.getElementById("list").replaceChildren(...CASES.map((c, i) => [c, i]).filter(([c]) => !todo || !saved[key(c.id)] || saved[key(c.id)].error).map(([c, i]) => {
    const s = saved[key(c.id)] || {};
    const d = document.createElement("div"); d.className = "case" + (s.answer && !s.error ? " done" : "");
    d.innerHTML = '<b>' + (i + 1) + '. ' + c.id + '</b> <span class="t">(' + c.category + ', ' + c.difficulty + ')</span><br>Tabs: ' + c.tabs.map(t => '<a href="/f/' + t + '" target="_blank">' + t.split("?")[0] + '</a>').join(", ") +
      (c.tabs.length > 1 ? ' <span class="t">(open all, add the others to Gemini with @)</span>' : '') +
      (c.select ? '<p class="t">First select this text on the page: <code>' + c.select + '…</code> (to the end of its paragraph)</p>' : '') + '<div class="prompt"></div><button data-a="copy">Copy prompt</button> <button data-a="start">Start</button><button data-a="first">First words</button><button data-a="done">Done</button>' +
      ' <span class="t timing"></span><textarea placeholder="Paste the whole answer here"></textarea><label><input type="checkbox" class="blocked"> Blocked / unavailable</label><button data-a="save">Save</button>';
    d.querySelector(".prompt").textContent = c.prompt; const ta = d.querySelector("textarea"); ta.value = s.answer || "";
    d.querySelector(".blocked").checked = Boolean(s.error);
    const t = { start: s.start, first: s.firstMs, done: s.doneMs };
    const show = () => d.querySelector(".timing").textContent = "first words " + fmt(t.first) + ", done " + fmt(t.done);
    show();
    d.onclick = async (e) => {
      const a = e.target.dataset?.a; if (!a) return;
      if (a === "copy") await navigator.clipboard.writeText(c.prompt);
      if (a === "start") { t.start = Date.now(); t.first = t.done = null; }
      if (a === "first" && t.start) t.first = Date.now() - t.start;
      if (a === "done" && t.start) t.done = Date.now() - t.start;
      if (a === "save") {
        const metadata = Object.fromEntries(["chromeVersion", "model", "mode"].map(k => [k, document.getElementById(k).value.trim() || "unknown"]));
        const response = await fetch("/api/gemini", { method: "POST", headers: {"Content-Type":"application/json"}, body: JSON.stringify({ id: c.id, sample: sample(), answer: ta.value, error: d.querySelector(".blocked").checked ? "manual: blocked / unavailable" : undefined, metadata, firstMs: t.first ?? null, doneMs: t.done ?? null }) });
        if (!response.ok) return alert(await response.text());
        return load();
      }
      show();
    };
    return d;
  }));
}
load();
</script>`;

const labelPage = () => `<!doctype html><meta charset="utf-8"><title>Label answers</title>
<style>body{font:15px/1.45 system-ui;max-width:900px;margin:20px auto;padding:0 16px}.item{border:1px solid #ccc;border-radius:8px;padding:12px;margin:12px 0}.item.done{border-color:#2a7;background:#f3fbf6}
pre{white-space:pre-wrap;background:#f7f7f7;padding:8px;border-radius:6px}.t{color:#555;font-size:13px}label{margin-right:14px}td{padding:2px 8px 2px 0}</style>
<h1>Label answers (judge calibration)</h1>
<p>For each answer, open the page(s), read the question and reference, and mark each criterion pass or fail. System names are hidden on purpose.
A criterion passes when a careful human would accept it: ${RUBRIC.map(([k, short]) => `<b>${k}</b> (${short})`).join(", ")}.</p>
<p class="t">Labelled: <span id="count"></span> / <span id="total"></span></p><div id="list"></div>
<script>
const CRIT = ${JSON.stringify(CRITERIA)};
let data = { items: [], labels: {} };
async function load() { data = await (await fetch("/api/labels")).json(); render(); }
function render() {
  document.getElementById("count").textContent = Object.keys(data.labels).length; document.getElementById("total").textContent = data.items.length;
  document.getElementById("list").replaceChildren(...data.items.map((it, i) => {
    const d = document.createElement("div"), l = data.labels[it.key] || {}; d.className = "item" + (data.labels[it.key] ? " done" : "");
    d.innerHTML = '<b>' + (i + 1) + '.</b> <span class="t">' + it.id + ' · tabs: ' + it.tabs.map(t => '<a target="_blank" href="/f/' + t + '">' + t.split("?")[0] + '</a>').join(", ") + '</span>' +
      '<p><b>Question</b></p><pre class="q"></pre><p><b>Reference</b></p><pre class="r"></pre><p><b>Answer</b></p><pre class="a"></pre><table>' +
      CRIT.map(k => '<tr><td>' + k + '</td><td><label><input type="radio" name="' + it.key + k + '" value="1"' + (l[k] === true ? ' checked' : '') + '> pass</label><label><input type="radio" name="' + it.key + k + '" value="0"' + (l[k] === false ? ' checked' : '') + '> fail</label></td></tr>').join("") +
      '</table><input class="note" placeholder="Note (optional)" style="width:70%"> <button>Save</button>';
    d.querySelector(".q").textContent = it.prompt; d.querySelector(".r").textContent = it.reference; d.querySelector(".a").textContent = it.answer; d.querySelector(".note").value = l.note || "";
    d.querySelector("button").onclick = async () => {
      const labels = { note: d.querySelector(".note").value };
      for (const k of CRIT) { const v = d.querySelector('input[name="' + it.key + k + '"]:checked'); if (!v) return alert("Mark every criterion first."); labels[k] = v.value === "1"; }
      const response = await fetch("/api/labels", { method: "POST", headers: {"Content-Type":"application/json"}, body: JSON.stringify({ key: it.key, labels }) });
      if (!response.ok) return alert(await response.text());
      load();
    };
    return d;
  }));
}
load();
</script>`;
const readBody = (req, done) => { let body = ""; req.on("data", (d) => { body += d; if (body.length > 2e6) req.destroy(); }); req.on("end", () => done(body)); };

export async function startServer(port = PORT, { resultsDir = RESULTS, fixturesDir = FIXTURES } = {}) {
  await buildFixtures(fixturesDir);
  mkdirSync(resultsDir, { recursive: true });
  const geminiFile = join(resultsDir, "gemini-in-chrome.json");
  const readGemini = () => (existsSync(geminiFile) ? JSON.parse(readFileSync(geminiFile, "utf8")) : {});
  const version = provenance(join(HERE, "../.."), CASES);
  const server = createServer((req, res) => {
    const url = new URL(req.url, BASE);
    if (req.method === "POST") {
      const own = `http://${req.headers.host}`;
      if ((req.headers.origin && req.headers.origin !== own) || !/^application\/json\b/i.test(req.headers["content-type"] ?? "")) {
        res.writeHead(403); return res.end("Same-origin JSON requests required");
      }
    }
    if (url.pathname === "/api/benchmark") { res.writeHead(200, {"Content-Type":TYPES[".json"]}); return res.end(JSON.stringify({suiteHash:version.suiteHash, cases:CASES.length})); }
    if (url.pathname === "/capture") { res.writeHead(200, { "Content-Type": TYPES[".html"] }); return res.end(capturePage()); }
    if (url.pathname === "/label") { res.writeHead(200, { "Content-Type": TYPES[".html"] }); return res.end(labelPage()); }
    if (url.pathname === "/api/labels" && req.method === "GET") { res.writeHead(200, { "Content-Type": TYPES[".json"] }); return res.end(JSON.stringify(readLabels())); }
    if (url.pathname === "/api/labels" && req.method === "POST") return readBody(req, (body) => {
      try {
        const { key, labels } = JSON.parse(body), all = readLabels();
        if (!all.items.some((it) => it.key === key) || !CRITERIA.every((k) => typeof labels?.[k] === "boolean")) throw new Error("bad label");
        all.labels[key] = { ...Object.fromEntries(CRITERIA.map((k) => [k, labels[k]])), note: String(labels.note ?? "").slice(0, 500), at: new Date().toISOString() };
        writeFileSync(LABELS_FILE, JSON.stringify(all, null, 1)); res.writeHead(204); res.end();
      } catch (e) { res.writeHead(400); res.end(String(e.message)); }
    });
    if (url.pathname === "/api/gemini" && req.method === "GET") { res.writeHead(200, { "Content-Type": TYPES[".json"] }); return res.end(JSON.stringify(readGemini())); }
    if (url.pathname === "/api/gemini" && req.method === "POST") {
      let body = ""; req.on("data", (d) => { body += d; if (body.length > 2e6) req.destroy(); });
      return req.on("end", () => {
        try {
          const { id, answer, firstMs = null, doneMs = null, sample = 0, error, metadata = {} } = JSON.parse(body);
          if (!CASES.some((c) => c.id === id) || typeof answer !== "string" || (!answer.trim() && !error)) throw new Error("bad case or empty answer");
          if (!Number.isSafeInteger(sample) || sample < 0 || sample >= 100) throw new Error("bad sample");
          if ([firstMs, doneMs].some(t => t !== null && (typeof t !== "number" || !Number.isFinite(t) || t < 0)) || (firstMs !== null && doneMs !== null && firstMs > doneMs)) throw new Error("bad timing");
          const all = readGemini(), key = sample ? `${id}::sample::${sample}` : id;
          all[key] = { id, sample, answer, firstMs, doneMs, ...(error ? {error:String(error).slice(0,500)} : {}),
            metadata:Object.fromEntries(["chromeVersion","model","mode"].map(k => [k,String(metadata?.[k] ?? "unknown").slice(0,200)])),
            suiteHash:version.suiteHash, schemaVersion:2, route:"gemini-in-chrome", timingMethod:"manual-buttons", savedAt: new Date().toISOString() };
          writeFileSync(geminiFile, JSON.stringify(all, null, 2)); res.writeHead(204); res.end();
        } catch (e) { res.writeHead(400); res.end(String(e.message)); }
      });
    }
    const name = url.pathname.startsWith("/f/") ? url.pathname.slice(3) : null;
    if (name && /^[\w.-]+$/.test(name) && existsSync(join(fixturesDir, name))) { res.writeHead(200, { "Content-Type": TYPES[extname(name)] ?? "application/octet-stream" }); return res.end(readFileSync(join(fixturesDir, name))); }
    res.writeHead(404); res.end("not found");
  });
  // Reuse only a verified matching worksheet server, never an arbitrary occupied port.
  const ok = await new Promise((resolve, reject) => { server.once("error", async (e) => {
    if (e.code !== "EADDRINUSE") return reject(e);
    try {
      const other = await fetch(`http://127.0.0.1:${port}/api/benchmark`, {signal:AbortSignal.timeout(3000)}).then(r => r.json());
      if (other.suiteHash !== version.suiteHash) throw new Error("Benchmark port is occupied by a different suite");
      resolve(false);
    } catch (error) { reject(error); }
  }); server.listen(port, "127.0.0.1", () => resolve(true)); });
  return ok ? server : null;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  await startServer();
  console.log(`Gemini capture page: ${BASE}/capture   Human labels: ${BASE}/label   (Ctrl-C to stop)`);
}
