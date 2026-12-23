// Feature 33: perceived-speed budget with stub providers (isolates this product's own overhead).
// Every sample is appended to work/perf-agent/results.jsonl (see work/perf-agent/summarize.mjs for median/p90).
// Absolute numbers are noisy when other suites run concurrently; compare medians, not single runs.
import { spawnSync } from "node:child_process";
import { appendFileSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test, expect, rssMb, sleep, ROOT, PROVIDER_LABEL, type Ext, type Panel, type ProviderId } from "../fixtures";

const OUT = join(ROOT, "work/perf-agent");
const RESULTS = join(OUT, "results.jsonl");
const N = 5;
function rec(group: string, name: string, value: number, unit = "ms") {
  mkdirSync(dirname(RESULTS), { recursive: true });
  const v = Math.round(value * 10) / 10;
  appendFileSync(RESULTS, JSON.stringify({ group, name, value: v, unit }) + "\n");
  console.log(`[perf:${group}] ${name}: ${v} ${unit}`);
}

// ---- a stub agent that can also stream long markdown answers (copy of e2e/stub-agent.mjs + a #long:<chars>:<charsPerSec> branch) ----
const STREAM_AGENT = join(OUT, "stream-agent.mjs");
function buildStreamAgent() {
  let src = readFileSync(join(ROOT, "e2e/stub-agent.mjs"), "utf8");
  const swap = (from: string, to: string) => { if (!src.includes(from)) throw new Error(`stub-agent.mjs changed: anchor not found: ${from}`); src = src.replace(from, () => to); };
  // The log path is only known inside the test's temp dir: LOCALAPPDATA=<dir>/localappdata, log=<dir>/agent.jsonl.
  swap('const [, , provider = "claude", log, flagArg = ""] = process.argv;',
    'const [, , provider = "claude", logArg, flagArg = ""] = process.argv;\nconst log = logArg === "ENV" ? join(process.env.LOCALAPPDATA, "..", "agent.jsonl") : logArg;');
  swap('  if (body.includes("#md"))', `  if ((m = /#long:(\\d+):(\\d+)(?::(\\d+))?/.exec(body))) {
    const total = Number(m[1]), rate = Number(m[2]), CH = Number(m[3] || 64);
    let text = "", k = 0;
    while (text.length < total) { k++; text += \`## Section \${k}\\n\\nParagraph \${k} with **bold**, *italic*, \\\`code\\\`, a [link](https://example.com/\${k}) and math $a_\${k}^2+b^2=c^2$ that keeps going for a while so the line wraps.\\n\\n- item one\\n- item two with \\\`x\\\`\\n\\n\\\`\\\`\\\`js\\nfunction f\${k}(x) { return x * \${k}; }\\n\\\`\\\`\\\`\\n\\n\`; }
    text = text.slice(0, total) + "\\n\\nEND-OF-STREAM";
    record({ method: "stream-start" });
    const t0 = Date.now();
    for (let i = 0; i * CH < text.length; i++) {
      if (cancelled.has(sessionId)) return "cancelled";
      const wait = t0 + (i * CH / rate) * 1000 - Date.now();
      if (wait > 1) await sleep(wait);
      text_(sessionId, text.slice(i * CH, (i + 1) * CH));
    }
    record({ method: "stream-end" });
    return "end_turn";
  }
  if (body.includes("#md"))`);
  swap("const text = (sessionId, t) =>", "const text_ = (sessionId, t) => text(sessionId, t);\nconst text = (sessionId, t) =>");
  mkdirSync(OUT, { recursive: true });
  writeFileSync(STREAM_AGENT, src);
}
buildStreamAgent();
const streamConfig = (idleSeconds = 0) => ({ idleSeconds, providers: { claude: { command: process.execPath, args: [STREAM_AGENT, "claude", "ENV", ""] } } });

// ---- helpers ----
type Proc = { pid: number; ppid: number; name: string; cmd: string };
function allProcesses(): Proc[] {
  if (process.platform !== "win32") return [];
  const r = spawnSync("powershell.exe", ["-NoProfile", "-Command", "Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,Name,CommandLine | ConvertTo-Json -Compress"], { encoding: "utf8", windowsHide: true, maxBuffer: 64 << 20 });
  try { return (JSON.parse(r.stdout) as any[]).map(p => ({ pid: p.ProcessId, ppid: p.ParentProcessId, name: p.Name, cmd: p.CommandLine ?? "" })); } catch { return []; }
}
/** Processes that belong to this test: command line mentions its temp dir, or descended from one that does. */
function owned(ext: Ext, known: Set<number>): Proc[] {
  const all = allProcesses();
  const mine = new Set<number>(known);
  for (const p of all) if (p.cmd.includes(ext.dir) && p.name !== "powershell.exe") mine.add(p.pid);
  for (let grew = true; grew;) { grew = false; for (const p of all) if (!mine.has(p.pid) && mine.has(p.ppid)) { mine.add(p.pid); grew = true; } }
  for (const pid of mine) known.add(pid);
  return all.filter(p => mine.has(p.pid));
}
const isBrowser = (p: Proc) => /^(chrome|chromium|headless_shell|msedge)\.exe$/i.test(p.name);
const sessionDirs = (ext: Ext) => readdirSync(ext.dir).filter(n => n.startsWith("ai-side-panel-"));

/** In-page: click a provider button and resolve with ms until the new session is usable (attach button enabled). */
function switchTo(panel: Panel, id: ProviderId) {
  return panel.page.evaluate((label: string) => new Promise<number>((resolve, reject) => {
    const attach = document.getElementById("attach-btn") as HTMLButtonElement;
    const btn = [...document.querySelectorAll("#providers button")].find(b => b.textContent!.includes(label)) as HTMLButtonElement;
    const t0 = Date.now();
    btn.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    if (!attach.disabled) return reject(new Error("attach button was not disabled after the switch"));
    const mo = new MutationObserver(() => { if (!attach.disabled) { mo.disconnect(); resolve(Date.now() - t0); } });
    mo.observe(attach, { attributes: true });
    setTimeout(() => { mo.disconnect(); reject(new Error("switch timed out")); }, 30_000);
  }), PROVIDER_LABEL[id]);
}
async function newChat(panel: Panel) { await panel.press(panel.page.locator("#new-chat")); await panel.ready(); }

/** Splits "type Enter -> first token" into panel->helper, helper internal, helper->panel using NM frame stamps. */
async function askBreakdown(ext: Ext, panel: Panel, text: string) {
  const before = ext.nm("prompt", "in").length;
  await panel.input.fill(text);
  await panel.arm();
  const t0 = Date.now();
  await panel.input.press("Enter");
  const m = await panel.turnMarks();
  const prompt = await ext.until("prompt frame", () => ext.nm("prompt", "in")[before]);
  const delta = ext.nm("text_delta", "out").find(r => r.t >= prompt.t);
  return { total: m.firstText - t0, done: m.done - t0, toHelper: prompt.t - t0, helper: delta ? delta.t - prompt.t : NaN, back: delta ? m.firstText - delta.t : NaN };
}

async function coldOpenSteps(ext: Ext, panel: Panel) {
  const { start, ready } = await panel.marks();
  const at = (type: string, dir: "in" | "out") => ext.nm(type, dir).filter(r => r.t >= start).at(0)?.t;
  const nav = await panel.page.evaluate(() => { const n = performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming; return { dcl: n.domContentLoadedEventEnd, load: n.loadEventEnd }; });
  return { ready: ready - start, dcl: nav.dcl, load: nav.load,
    helperLaunch: (ext.nm("helper_launch").filter(r => r.t >= start - 50).at(0)?.t ?? NaN) - start, hello: (at("hello", "in") ?? NaN) - start,
    providers: (at("providers", "out") ?? NaN) - start, newSession: (at("new_session", "in") ?? NaN) - start, started: (at("session_started", "out") ?? NaN) - start };
}
function recordOpen(group: string, label: string, s: Awaited<ReturnType<typeof coldOpenSteps>>) {
  rec(group, `${label}: tab create -> composer interactive (DOMContentLoaded end)`, s.dcl);
  rec(group, `${label}: panel load -> session ready`, s.ready);
  if (Number.isFinite(s.helperLaunch)) rec(group, `${label}: step helper process started`, s.helperLaunch);
  if (Number.isFinite(s.hello)) rec(group, `${label}: step hello received by helper`, s.hello);
  if (Number.isFinite(s.providers)) rec(group, `${label}: step providers listed`, s.providers);
  if (Number.isFinite(s.newSession)) rec(group, `${label}: step new_session received by helper`, s.newSession);
  if (Number.isFinite(s.started)) rec(group, `${label}: step session_started sent`, s.started);
}
async function helperTiming(ext: Ext, group: string, label: string) {
  await ext.until("timing log", () => ext.timing(/claude session\/new/).length > 0, 5000).catch(() => {});
  for (const [name, re] of [["helper process boot -> hello", /helper ready (\d+)ms/], ["adapter spawn + initialize", /claude adapter launch\+initialize (\d+)ms/], ["session/new at the agent", /claude session\/new (\d+)ms/]] as const) {
    const v = ext.timingMs(re); if (v !== undefined) rec(group, `${label}: helper ${name}`, v);
  }
}

// ======================================================================= open: cold
for (let i = 1; i <= N; i++) test(`cold open #${i}: panel -> composer -> session ready -> first prompt`, async ({ ext }) => {
  const panel = await ext.openPanel();
  await panel.ready();
  const s = await coldOpenSteps(ext, panel);
  recordOpen("open", "cold", s);
  await helperTiming(ext, "open", "cold");
  const a = await askBreakdown(ext, panel, "hello there");
  rec("prompt", "first prompt of a cold session: Enter -> first token", a.total);
  rec("prompt", "first prompt of a cold session: Enter -> turn done", a.done);
  await ext.until("first words logged", () => ext.timingMs(/claude first words (\d+)ms/) !== undefined, 3000).catch(() => {});
  const prepared = ext.timingMs(/claude prompt prepared (\d+)ms/), first = ext.timingMs(/claude first words (\d+)ms/);
  if (prepared !== undefined) rec("prompt", "first prompt of a cold session: helper prompt prepared (page context etc.)", prepared);
  if (first !== undefined) rec("prompt", "first prompt of a cold session: helper first words (incl. stub)", first);
  expect(panel.errors).toEqual([]);
});

// Type-ahead: the user starts typing the moment the panel appears; the question is queued until the session exists.
for (let i = 1; i <= N; i++) test(`cold open #${i}: type immediately -> first token`, async ({ ext }) => {
  const panel = await ext.openPanel();
  await panel.arm();
  await panel.input.fill("typed at once");
  await panel.input.press("Enter");
  const m = await panel.turnMarks(30_000);
  const { start } = await panel.marks();
  rec("open", "cold: panel load -> first token when the question is typed at once", m.firstText - start);
  rec("open", "cold: panel load -> turn done when the question is typed at once", m.done - start);
});

// ======================================================================= open: warm helper + adapter, and first-token latency
test("warm reopen (helper + adapter alive) and per-prompt overhead", async ({ ext }) => {
  test.setTimeout(180_000);
  const first = await ext.openPanel();
  await first.ready();
  await askBreakdown(ext, first, "warm up");
  let over = first.over;
  await first.page.close();
  for (let i = 1; i <= N * 2; i++) {
    await sleep(400); // let close_session settle
    const panel = await ext.openPanel({ over });
    if (i <= N) {
      await panel.ready();
      recordOpen("open", "warm", await coldOpenSteps(ext, panel));
      const a = await askBreakdown(ext, panel, `warm ask ${i}`);
      rec("prompt", "first prompt after a warm reopen: Enter -> first token", a.total);
    } else {
      await panel.arm();
      await panel.input.fill("typed at once");
      await panel.input.press("Enter");
      const m = await panel.turnMarks(15_000);
      rec("open", "warm: panel load -> first token when the question is typed at once", m.firstText - (await panel.marks()).start);
    }
    over = panel.over;
    await panel.page.close();
  }
  expect(ext.nm("helper_launch")).toHaveLength(1);
});

test("send -> first token overhead, with and without page context", async ({ ext }) => {
  test.setTimeout(120_000);
  const panel = await ext.openPanel();
  await panel.ready();
  await expect(panel.chips).toHaveCount(1); // the auto-attached active tab
  await askBreakdown(ext, panel, "warm up");
  for (let i = 1; i <= N; i++) {
    const a = await askBreakdown(ext, panel, `with context ${i}`);
    rec("prompt", "with the active-tab chip (default): Enter -> first token", a.total);
    rec("prompt", "with the active-tab chip (default): Enter -> turn done", a.done);
    rec("prompt", "with the active-tab chip: split panel+worker+native pipe -> helper", a.toHelper);
    rec("prompt", "with the active-tab chip: split helper internal (page text, resume, agent, first delta)", a.helper);
    rec("prompt", "with the active-tab chip: split helper -> rendered in panel", a.back);
  }
  await panel.press(panel.chips.first().locator("button"));
  await expect(panel.chips).toHaveCount(0);
  await askBreakdown(ext, panel, "warm up 2");
  for (let i = 1; i <= N; i++) {
    const a = await askBreakdown(ext, panel, `no context ${i}`);
    rec("prompt", "no page context: Enter -> first token", a.total);
    rec("prompt", "no page context: Enter -> turn done", a.done);
    rec("prompt", "no page context: split panel+worker+native pipe -> helper", a.toHelper);
    rec("prompt", "no page context: split helper internal", a.helper);
    rec("prompt", "no page context: split helper -> rendered in panel", a.back);
  }
});

// ======================================================================= long streamed answers: render time + main-thread long tasks
test.describe("long streamed answer", () => {
  test.use({ setup: { flags: {}, config: streamConfig(), sync: {}, noHost: false, args: [] } });
  test("render lag and main-thread jank while streaming", async ({ ext }) => {
    test.setTimeout(240_000);
    await ext.context.addInitScript(() => {
      if (!location.pathname.endsWith("/panel.html")) return;
      const w = window as any;
      w.__lt = []; w.__gaps = [];
      try { new PerformanceObserver(l => { for (const e of l.getEntries()) w.__lt.push({ s: performance.timeOrigin + e.startTime, d: e.duration }); }).observe({ type: "longtask", buffered: true }); } catch { /* unsupported */ }
      let last = performance.now();
      setInterval(() => { const n = performance.now(); w.__gaps.push({ s: performance.timeOrigin + n, g: n - last - 10 }); last = n; }, 10);
    });
    const panel = await ext.openPanel();
    await panel.page.bringToFront(); // a visible panel, as in real use
    await panel.ready();
    for (const [label, chars, rate, chunk] of [["realistic 10 KB at 2 KB/s", 10_000, 2_000, 64], ["stress 40 KB at 40 KB/s in 1 KB chunks", 40_000, 40_000, 1024], ["stress 40 KB at 40 KB/s in 64-char chunks", 40_000, 40_000, 64]] as const) {
      for (let i = 1; i <= N; i++) {
        await newChat(panel);
        await panel.arm();
        await panel.page.evaluate(() => { const w = window as any; w.__lt.length = 0; w.__gaps.length = 0; });
        const t0 = Date.now();
        await panel.input.fill(`#long:${chars}:${rate}:${chunk} stream`);
        await panel.input.press("Enter");
        const m = await panel.turnMarks(120_000);
        const streamStart = ext.agent("stream-start").at(-1)!.t, streamEnd = ext.agent("stream-end").at(-1)!.t;
        const { lt, gaps } = await panel.page.evaluate(() => { const w = window as any; return { lt: w.__lt as { s: number; d: number }[], gaps: w.__gaps as { s: number; g: number }[] }; });
        const inStream = (x: { s: number }) => x.s >= streamStart && x.s <= m.done;
        const tasks = lt.filter(inStream), g = gaps.filter(inStream).map(x => x.g);
        rec("stream", `${label}: stream duration at the agent`, streamEnd - streamStart);
        rec("stream", `${label}: Enter -> first token`, m.firstText - t0);
        rec("stream", `${label}: render lag after the last chunk was written (agent end -> turn done rendered)`, m.done - streamEnd);
        rec("stream", `${label}: long tasks >50 ms (count)`, tasks.length, "count");
        rec("stream", `${label}: long tasks >50 ms (total)`, tasks.reduce((a, b) => a + b.d, 0));
        rec("stream", `${label}: longest main-thread task`, Math.max(0, ...tasks.map(x => x.d)));
        rec("stream", `${label}: worst timer-loop stall (10 ms heartbeat)`, Math.max(0, ...g));
        rec("stream", `${label}: heartbeat stalls >30 ms (count)`, g.filter(x => x > 30).length, "count");
        expect(await panel.assistant.last().innerText()).toContain("END-OF-STREAM");
      }
    }
    // Typing while a stream is running: how late does the composer react?
    await newChat(panel);
    await panel.page.evaluate(() => { const w = window as any; w.__gaps.length = 0; });
    await panel.input.fill("#long:40000:20000:1024 stream");
    await panel.input.press("Enter");
    await ext.until("stream started", () => ext.agent("stream-start").length >= 2 * N + 1, 5000);
    const typed = await panel.page.evaluate(async () => {
      const el = document.getElementById("input") as HTMLTextAreaElement;
      const lat: number[] = [];
      for (let i = 0; i < 20; i++) {
        const t0 = performance.now();
        el.value += "x"; el.dispatchEvent(new Event("input", { bubbles: true }));
        await new Promise<void>(r => requestAnimationFrame(() => r())); // next frame after the input handler
        lat.push(performance.now() - t0);
        await new Promise(r => setTimeout(r, 40));
      }
      return lat;
    });
    rec("stream", "typing during a 20 KB/s stream: input event -> next frame (max of 20 keystrokes)", Math.max(...typed));
    rec("stream", "typing during a 20 KB/s stream: input event -> next frame (median of 20)", typed.sort((a, b) => a - b)[10]);
    await panel.answer(60_000);
  });
});

// ======================================================================= provider switch
test.describe("provider switch", () => {
  test.use({ setup: { flags: {}, config: { idleSeconds: 3 }, sync: {}, noHost: false, args: [] } });
  test("switch time: adapter not running vs alive vs prewarmed by hover", async ({ ext }) => {
    test.setTimeout(240_000);
    const panel = await ext.openPanel();
    await panel.ready();
    const dead = (p: ProviderId) => ext.adapterPids(p).length === 0;
    for (let i = 1; i <= N; i++) {
      await ext.until("codex and gemini adapters idle out", () => dead("codex") && dead("gemini"), 15_000);
      // cold: target adapter is not running
      rec("switch", "switch to a provider whose adapter is not running (spawn + initialize + session/new)", await switchTo(panel, "codex"));
      // warm: codex adapter is alive (idle timer 3 s), switch away and back
      await switchTo(panel, "claude");
      const aliveBefore = !dead("codex");
      const warm = await switchTo(panel, "codex");
      if (aliveBefore) rec("switch", "switch to a provider whose adapter is alive (session/new only)", warm);
      // prewarmed: hover the Gemini button, wait for its adapter to be initialized, then click
      await ext.until("gemini adapter idle", () => dead("gemini"), 15_000);
      const launches = ext.agent("initialize").filter(r => r.provider === "gemini").length;
      await panel.page.locator("#providers button", { hasText: "Gemini" }).dispatchEvent("pointerenter");
      await ext.until("gemini prewarm initialize", () => ext.agent("initialize").filter(r => r.provider === "gemini").length > launches, 10_000);
      rec("switch", "switch after hover prewarm finished (session/new only)", await switchTo(panel, "gemini"));
      // sending the click straight after the hover (no wait): prewarm overlaps the click
      await switchTo(panel, "claude");
      await ext.until("gemini adapter idle", () => dead("gemini"), 15_000);
      await panel.page.locator("#providers button", { hasText: "Gemini" }).dispatchEvent("pointerenter");
      rec("switch", "switch right after hover (150 ms later, prewarm still in flight)", await (async () => { await sleep(150); return switchTo(panel, "gemini"); })());
      await switchTo(panel, "claude");
    }
    expect(panel.errors).toEqual([]);
  });
});

// ======================================================================= reopen after idle suspend
test.describe("idle suspend", () => {
  test.use({ setup: { flags: {}, config: { idleSeconds: 2 }, sync: {}, noHost: false, args: [] } });
  test("wake costs: send without typing, typing first, and reopening the panel", async ({ ext }) => {
    test.setTimeout(240_000);
    let panel = await ext.openPanel();
    await panel.ready();
    const adapterDead = () => ext.adapterPids("claude").length === 0;
    const idleCycle = async () => { const t = Date.now(); await ext.until("adapter idle exit", adapterDead, 15_000); return Date.now() - t; };
    await askBreakdown(ext, panel, "warm up");
    for (let i = 1; i <= N; i++) {
      // A: adapter suspended, user sends without any typing event: the wake is on the critical path
      rec("idle", "adapter exit after last activity (idleSeconds=2, expect ~2000)", await idleCycle());
      await panel.input.evaluate((el: HTMLTextAreaElement) => { el.value = "straight away"; });
      await panel.arm();
      const tA = Date.now();
      await panel.input.press("Enter");
      const a = await panel.turnMarks();
      rec("idle", "suspended adapter, send without typing: Enter -> first token (spawn + session/resume)", a.firstText - tA);
      // B: user types, the prewarm wakes the adapter in the background, then sends (new chat resets the panel's 15 s prewarm throttle)
      await newChat(panel);
      // An empty chat would get a fresh session instead of a resume. No typing event: that would use up the prewarm throttle.
      await panel.input.evaluate((el: HTMLTextAreaElement) => { el.value = "first question"; });
      await panel.arm();
      await panel.input.press("Enter");
      await panel.turnMarks();
      await idleCycle();
      const resumes = ext.agent("session/resume").length;
      await panel.input.pressSequentially("typed first", { delay: 20 });
      const tTyped = Date.now();
      await ext.until("prewarm resume", () => ext.agent("session/resume").length > resumes, 5000);
      rec("idle", "suspended adapter, typing: end of typing (11 chars, 220 ms) -> prewarm session/resume received (small = wake started during typing)", Date.now() - tTyped);
      await sleep(500);
      await panel.arm();
      const tB = Date.now();
      await panel.input.press("Enter");
      const b = await panel.turnMarks();
      rec("idle", "suspended adapter, after typing prewarm: Enter -> first token", b.firstText - tB);
    }
    // C: close the panel, let the adapter idle out (helper stays: keepReady), reopen
    for (let i = 1; i <= N; i++) {
      const over = panel.over;
      await panel.page.close();
      await idleCycle();
      panel = await ext.openPanel({ over });
      await panel.ready();
      const s = await coldOpenSteps(ext, panel);
      rec("idle", "reopen with helper alive but adapter idled out: panel load -> session ready", s.ready);
      const a = await askBreakdown(ext, panel, `after reopen ${i}`);
      rec("idle", "reopen with helper alive but adapter idled out: first prompt Enter -> first token", a.total);
    }
    expect(ext.nm("helper_launch")).toHaveLength(1);
  });
});

// ======================================================================= memory
for (let i = 1; i <= N; i++) test.describe(`memory #${i}`, () => {
  test.use({ setup: { flags: {}, config: streamConfig(3), sync: {}, noHost: false, args: [] } });
  test(`helper and adapter RSS through a session (run ${i})`, async ({ ext }) => {
    test.setTimeout(90_000);
    const snap = (label: string) => {
      const h = rssMb(ext.helperPid() ?? 0) ?? NaN, ad = ext.adapterPids();
      rec("memory", `${label}: helper RSS`, h, "MB");
      rec("memory", `${label}: adapters RSS (sum)`, ad.map(p => rssMb(p) ?? 0).reduce((a, b) => a + b, 0), "MB");
      rec("memory", `${label}: adapter processes`, ad.length, "procs");
    };
    const panel = await ext.openPanel();
    await panel.page.bringToFront();
    await panel.ready();
    snap("1 session started, nothing asked");
    await panel.askTimed("hello");
    snap("2 after first answer");
    await panel.arm();
    await panel.input.fill("#long:30000:15000 stream");
    await panel.input.press("Enter");
    await ext.until("streaming", () => ext.agent("stream-start").length > 0, 5000);
    await sleep(800);
    snap("3 mid-stream (30 KB at 15 KB/s)");
    await panel.turnMarks(30_000);
    rec("memory", "panel JS heap after a 30 KB answer", await panel.page.evaluate(() => (performance as any).memory.usedJSHeapSize / 1048576), "MB");
    for (const p of ["codex", "gemini"] as const) { await switchTo(panel, p); await panel.askTimed(`hi ${p}`); }
    snap("4 three providers used");
    await ext.until("all adapters idle out", () => ext.adapterPids().length === 0, 20_000);
    snap("5 after idle (adapters gone, helper stays)");
  });
});

// ======================================================================= leaks / orphans
for (let i = 1; i <= 4; i++) test.describe(`leaks #${i}`, () => {
  test.use({ setup: { flags: { codex: "stdio" }, config: streamConfig(2), sync: { keepReady: "1m" }, noHost: false, args: [] } });
  test(`process count after closing everything (run ${i})`, async ({ ext }) => {
    test.setTimeout(120_000);
    const known = new Set<number>();
    const count = (label: string, procs: Proc[]) => {
      const nonBrowser = procs.filter(p => !isBrowser(p));
      console.log(`[perf:leaks] ${label}: ${nonBrowser.map(p => `${p.name}#${p.pid}`).join(", ")}`);
      rec("leaks", `${label}: node processes owned by the test (helper+adapters+children)`, nonBrowser.length, "procs");
      rec("leaks", `${label}: browser processes`, procs.length - nonBrowser.length, "procs");
      rec("leaks", `${label}: session working dirs`, sessionDirs(ext).length, "dirs");
      return nonBrowser;
    };
    const a = await ext.openPanel();
    await a.ready(); await a.askTimed("one");
    await switchTo(a, "codex"); await a.askTimed("#mcp:list_tabs:{}"); // stdio MCP child under the codex adapter
    await switchTo(a, "gemini"); await a.askTimed("three");
    const b = await ext.openPanel({ over: a.over });
    await b.ready(); await b.askTimed("two panels");
    count("2 panels, 3 providers used", owned(ext, known));
    await b.page.close(); await a.page.close();
    await sleep(1500);
    count("both panels closed (1.5 s)", owned(ext, known));
    await ext.until("adapters idle out", () => ext.adapterPids().length === 0, 15_000);
    await sleep(1000);
    const idle = count("adapters idled out, helper in keepReady grace", owned(ext, known));
    rec("leaks", "helper-only state: processes besides helper", idle.filter(p => p.pid !== ext.helperPid()).length, "procs");
    // Quit the browser mid-stream.
    const c = await ext.openPanel();
    await c.ready();
    await c.ask("quit during stream #slow");
    await expect(c.assistant.last()).toContainText("tick2");
    count("streaming, about to quit the browser", owned(ext, known));
    const t0 = Date.now();
    await ext.context.close();
    let left: Proc[] = [];
    for (const wait of [500, 1500, 3000, 6000]) {
      await sleep(wait);
      const alive = new Set(allProcesses().map(p => p.pid));
      left = allProcesses().filter(p => known.has(p.pid) && alive.has(p.pid));
      rec("leaks", `after browser quit +${Date.now() - t0} ms: owned processes still alive`, left.length, "procs");
      if (!left.length) break;
    }
    for (const p of left) console.log(`[perf:leaks] LEFTOVER pid=${p.pid} ${p.name} ${p.cmd.slice(0, 160)}`);
    rec("leaks", "after browser quit: leftover session working dirs", sessionDirs(ext).length, "dirs");
    rec("leaks", "after browser quit: all pids gone (1=yes)", left.length === 0 ? 1 : 0, "bool");
  });
});

// ======================================================================= where does a fast stream queue up?
// helper stdout (nm-tap stamp) -> Chrome native-messaging -> service worker -> runtime port -> panel; 64-char chunks, so rate/64 messages per second.
test.describe("pipeline throughput", () => {
  test.use({ setup: { flags: {}, config: streamConfig(), sync: {}, noHost: false, args: [] } });
  test("stream backlog by message rate", async ({ ext }) => {
    test.setTimeout(600_000);
    await ext.context.addInitScript(() => {
      if (!location.pathname.endsWith("/panel.html")) return;
      const w = window as any; w.__rx = [];
      const connect = chrome.runtime.connect.bind(chrome.runtime);
      (chrome.runtime as any).connect = (...a: any[]) => { const p = (connect as any)(...a); p.onMessage.addListener((m: any) => { if (m.type === "text_delta") w.__rx.push(Date.now()); }); return p; };
    });
    const panel = await ext.openPanel();
    await panel.page.bringToFront();
    await panel.ready();
    for (const [rate, chunk] of [[2_000, 64], [5_000, 64], [10_000, 64], [20_000, 64], [40_000, 64], [40_000, 256], [40_000, 1024], [40_000, 4096]] as const) for (let i = 1; i <= 3; i++) {
      await newChat(panel);
      await panel.arm();
      await panel.page.evaluate(() => { (window as any).__rx.length = 0; });
      const sent = ext.nm("text_delta", "out").length;
      await panel.input.fill(`#long:20000:${rate}:${chunk} x`);
      await panel.input.press("Enter");
      const m = await panel.turnMarks(120_000);
      const end = ext.agent("stream-end").at(-1)!.t, start = ext.agent("stream-start").at(-1)!.t;
      const out = ext.nm("text_delta", "out").slice(sent).map(r => r.t);
      const rx: number[] = await panel.page.evaluate(() => (window as any).__rx);
      const label = `${Math.round(rate / chunk)} msg/s (${rate / 1000} KB/s, ${chunk}-char chunks)`;
      rec("pipeline", `${label}: agent stream duration (target ${Math.round(20_000 / rate * 1000)} ms)`, end - start);
      rec("pipeline", `${label}: last helper write after agent end`, out.at(-1)! - end);
      rec("pipeline", `${label}: last delta received by panel after last helper write (Chrome NM + worker + port)`, rx.at(-1)! - out.at(-1)!);
      rec("pipeline", `${label}: turn done rendered after last delta received (panel render)`, m.done - rx.at(-1)!);
      rec("pipeline", `${label}: messages received / sent`, rx.length / out.length, "ratio");
    }
  });
});

