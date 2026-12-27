// Times the read-only tasks with the real helper and the real AI, without the panel's own page: the pages stay open in one
// browser and the helper stays warm, so a round takes seconds and several rounds are cheap.
//   npm run build
//   node bench/official/read-only.mjs gemini 5 [task,task]      ("long" for the tasks on long texts)
// ASK='a question||another one' are asked about the first task's pages instead, and not scored. HELPER=<path> runs another build of the helper.
// CONFIG='{"contextChars":{"gemini":40000}}' is merged into the helper's config; THINKING=high picks another reasoning level.
import { spawn, spawnSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { chromium } from "playwright";
import { LONG_TASKS, TASKS, score } from "./tasks.mjs";

const ROOT = fileURLToPath(new URL("../..", import.meta.url));
const [provider = "gemini", rounds = "3", only] = process.argv.slice(2);
const tasks = only === "long" ? LONG_TASKS : only ? [...TASKS, ...LONG_TASKS].filter((t) => only.split(",").includes(t.id)) : TASKS.filter((t) => t.kind === "read");
const asks = process.env.ASK?.split("||");
if (asks) tasks.splice(0, tasks.length, ...asks.map((prompt, i) => ({ ...tasks[0], id: `ask-${i + 1}`, prompt })));
const PAGE_NOTE = "Attached: a screenshot of what the user currently sees on the page, including video frames, images and drawings that the page text does not contain."; // panel.js
const dir = mkdtempSync(join(tmpdir(), "aisp-read-")), app = join(dir, "ai-side-panel"), real = join(process.env.LOCALAPPDATA ?? "", "ai-side-panel");
mkdirSync(app, { recursive: true });
if (existsSync(join(real, "pyi-cache"))) spawnSync("cmd", ["/c", "mklink", "/J", join(app, "pyi-cache"), join(real, "pyi-cache")], { windowsHide: true });
const gemini = join(real, "agy-acp", "agy_acp_server.exe");
writeFileSync(join(app, "config.json"), JSON.stringify({ idleSeconds: 0, pcAccess: false, ...(existsSync(gemini) ? { geminiAcpPath: gemini } : {}), ...JSON.parse(process.env.CONFIG ?? "{}") }));

const browser = await chromium.launch({ channel: "chromium" }), context = await browser.newContext({ viewport: { width: 1000, height: 700 } });
const tabs = new Map(); // id -> { page, tab, pdf }
for (const t of tasks) {
  t.tabs = [];
  for (const url of t.urls) {
    const id = tabs.size + 1;
    t.tabs.push(id);
    if (url.includes("/pdf/")) { const pdf = join(dir, `${id}.pdf`); writeFileSync(pdf, Buffer.from(await (await fetch(url)).arrayBuffer())); tabs.set(id, { pdf, tab: { id, url, title: url.split("/").pop(), status: "complete", windowId: 1, active: true } }); continue; }
    const page = await context.newPage();
    await page.goto(url, { waitUntil: "load" });
    tabs.set(id, { page, tab: { id, url: page.url(), title: await page.title(), status: "complete", windowId: 1, active: true } });
  }
}
globalThis.chrome = {
  tabs: { get: async (id) => tabs.get(id)?.tab, query: async () => [...tabs.values()].map((t) => t.tab), onUpdated: { addListener() {} }, onRemoved: { addListener() {} } },
  scripting: { executeScript: async ({ target, func, args = [] }) => [{ frameId: 0, result: await tabs.get(target.tabId).page.evaluate(`(${func})(...${JSON.stringify(args)})`) }] },
  runtime: {}, storage: {},
};
const { executeTool } = await import(pathToFileURL(join(ROOT, "extension/tools.js")).href);

const helper = spawn(process.execPath, [process.env.HELPER ?? join(ROOT, "dist/helper/src/index.js")], { env: { ...process.env, LOCALAPPDATA: dir }, stdio: ["pipe", "pipe", "ignore"], windowsHide: true });
const send = (m) => { const b = Buffer.from(JSON.stringify(m)), n = Buffer.alloc(4); n.writeUInt32LE(b.length); helper.stdin.write(Buffer.concat([n, b])); };
let buf = Buffer.alloc(0), log = [], waiting = [];
helper.stdout.on("data", (d) => {
  for (buf = Buffer.concat([buf, d]); buf.length >= 4 && buf.length >= 4 + buf.readUInt32LE(0);) {
    const n = buf.readUInt32LE(0), m = JSON.parse(buf.subarray(4, 4 + n).toString());
    buf = buf.subarray(4 + n);
    log.push([Date.now(), m]);
    if (m.type === "tool_call") void answer(m);
    if (m.type === "permission_request") send({ type: "permission_response", requestId: m.requestId, allow: true });
    waiting = waiting.filter((w) => !(w.type === m.type && (w.done(m), true)));
  }
});
const next = (type) => new Promise((done, fail) => { waiting.push({ type, done }); setTimeout(() => fail(new Error(`no ${type}`)), 180_000).unref(); });
async function answer({ callId, tool, args }) {
  try {
    const { pdf, tab } = tabs.get(args.tabId) ?? {};
    send({ type: "tool_result", callId, ok: true, result: tool === "fetch_document" && pdf ? { filePath: pdf, title: tab.title } : await executeTool(tool, args) });
  } catch (error) { send({ type: "tool_result", callId, ok: false, error: error.message }); }
}

const all = {};
send({ type: "hello", version: 1 });
for (let round = 1; round <= Number(rounds); round++) for (const t of tasks) {
  const config = next("session_config"), started = next("session_started");
  send({ type: "new_session", provider });
  const { sessionId } = await started, { options } = await config;
  const level = process.env.THINKING ?? "low", think = options.find((o) => o.options.some((v) => v.value === level));
  if (think && think.currentValue !== level) { const set = next("session_config"); send({ type: "set_config", sessionId, optionId: think.id, value: level }); await set; }
  if (round === 1 && t === tasks[0]) console.log(options.map((o) => `${o.id}=${o.currentValue} of ${o.options.map((v) => v.value)}`).join("\n"));
  if (process.env.WAIT) await new Promise((r) => setTimeout(r, Number(process.env.WAIT))); // the person types meanwhile
  const view = t.id === "book-cover" ? { attachments: [{ kind: "image", name: "page.png", mimeType: "image/png", data: (await tabs.get(t.tabs[0]).page.screenshot()).toString("base64") }] } : {};
  log = [];
  const done = next("turn_done"), start = Date.now();
  send({ type: "prompt", sessionId, text: view.attachments ? `${t.prompt}\n\n${PAGE_NOTE}` : t.prompt, contextTabIds: t.tabs, ...view });
  await done;
  const ms = Date.now() - start, text = log.filter(([, m]) => m.type === "text_delta").map(([, m]) => m.text).join("");
  const first = log.find(([, m]) => m.type === "text_delta")?.[0] - start, thought = log.filter(([, m]) => m.type === "thought_delta").reduce((n, [, m]) => n + m.text.length, 0);
  const calls = log.filter(([at, m]) => m.type === "tool_call" && at - start > 1500).map(([at, m]) => `${m.tool} ${at - start}`);
  const { pass, missing } = asks ? { pass: true } : score(t.id, text);
  const rec = { id: t.id, round, pass, missing, ms, first, thought, calls, length: text.length, text, config: process.env.CONFIG, thinking: level, provider, at: new Date().toISOString() };
  (all[t.id] ??= []).push(rec);
  mkdirSync(join(ROOT, "work/official"), { recursive: true });
  appendFileSync(join(ROOT, "work/official/read-only.jsonl"), JSON.stringify(rec) + "\n");
  console.log(`${t.id} ${pass ? "pass" : `FAIL ${missing}`} ${(ms / 1000).toFixed(1)} s, first words ${(first / 1000).toFixed(1)}, thought ${thought}, answer ${text.length}`, calls.join("; "));
  if (process.env.FOLLOW) { // a second question in the same chat
    const again = next("turn_done"), asked = Date.now();
    log = [];
    send({ type: "prompt", sessionId, text: "Answer with one word: is that right?", contextTabIds: t.tabs });
    await again;
    console.log(`  second question: ${((Date.now() - asked) / 1000).toFixed(1)} s, first words ${((log.find(([, m]) => m.type === "text_delta")?.[0] - asked) / 1000).toFixed(1)}`);
  }
  send({ type: "close_session", sessionId });
}
const median = (a) => a.sort((x, y) => x - y)[Math.floor(a.length / 2)] / 1000;
const mid = Object.entries(all).map(([id, r]) => [id, median(r.map((x) => x.ms))]);
console.log(`median: ${mid.map(([id, s]) => `${id} ${s.toFixed(1)}`).join(", ")}, together ${mid.reduce((n, [, s]) => n + s, 0).toFixed(1)} s`);
helper.stdin.end();
await browser.close();
await new Promise((r) => { helper.once("exit", r); setTimeout(r, 10_000).unref(); });
if (existsSync(join(app, "pyi-cache"))) spawnSync("cmd", ["/c", "rmdir", join(app, "pyi-cache")], { windowsHide: true }); // the link only, before the folder goes
rmSync(dir, { recursive: true, force: true });
process.exit(0);
