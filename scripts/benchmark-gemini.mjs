// Real adapter, no prompts. Run after build: node scripts/benchmark-gemini.mjs [normal|cached|profile|panel|panel-warm]
import { spawn, execFile } from "node:child_process";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig, providerCommand, resolveCommand, adapterEnvironment } from "../dist/helper/src/providers.js";
import { cacheKey, cachedHome, pyiCacheRoot, pyiEnv, harvest } from "../dist/helper/src/pyi.js";

const mode = process.argv[2] ?? "cached";
const config = await loadConfig(), command = providerCommand("gemini", config);
const exe = await resolveCommand(command?.command ?? join(process.env.LOCALAPPDATA, "ai-side-panel/agy-acp/agy_acp_server.exe"));
if (!exe) throw new Error("Gemini executable missing");
const root = pyiCacheRoot(), key = cacheKey(exe), home = cachedHome(key, root);
const stage = await mkdtemp(join(tmpdir(), "aisp-gemini-bench-"));
let started = performance.now();
const elapsed = () => Math.round(performance.now() - started);
if (mode === "panel" || mode === "panel-warm") {
  const { Helper } = await import("../dist/helper/src/helper.js");
  const messages = [];
  const helper = new Helper(m => messages.push(m));
  try {
    if (mode === "panel-warm") { await helper.handle({ type: "prewarm", provider: "gemini" }); started = performance.now(); }
    // Panel's actual ordering: prewarm before list_providers, new_session upon the list reply.
    let adapterReadyMs;
    const prewarm = helper.handle({ type: "prewarm", provider: "gemini" }).then(() => { adapterReadyMs = elapsed(); });
    await helper.handle({ type: "list_providers" });
    await helper.handle({ type: "new_session", provider: "gemini" });
    await prewarm;
    console.log(JSON.stringify({ mode, adapterReadyMs, sessionAttemptMs: elapsed(), sessionReady: messages.some(m => m.type === "session_started"), signInRequired: messages.some(m => m.type === "sign_in_required"), errors: messages.filter(m => m.type === "error").map(m => m.message) }));
  } finally { await helper.close(); await rm(stage, { recursive: true, force: true }); }
} else {
  if (mode !== "normal" && !home) throw new Error("Cache missing");
  const stderr = [];
  const child = spawn(exe, command?.args ?? [], { windowsHide: true, env: {
    ...adapterEnvironment(false, "gemini"), TEMP: stage, TMP: stage,
    ...(mode === "normal" ? {} : pyiEnv(exe, home)),
    ...(mode === "profile" ? { PYTHONPROFILEIMPORTTIME: "1", PYTHONUNBUFFERED: "1" } : {}),
  }, ...(process.argv.includes("--cwd-home") ? { cwd: home } : {}), stdio: "pipe" });
  let buffer = "", id = 0;
  const pending = new Map();
  child.stdout.on("data", chunk => {
    buffer += chunk;
    let pos;
    while ((pos = buffer.indexOf("\n")) >= 0) {
      const line = buffer.slice(0, pos); buffer = buffer.slice(pos + 1);
      try { const m = JSON.parse(line); if (pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); } } catch {}
    }
  });
  child.stderr.on("data", chunk => stderr.push({ ms: elapsed(), text: chunk.toString() }));
  const request = (method, params) => new Promise((resolve, reject) => {
    const n = String(++id);
    const timer = setTimeout(() => { pending.delete(n); reject(new Error(`${method} timed out`)); }, 180_000);
    pending.set(n, m => { clearTimeout(timer); m.error ? reject(new Error(JSON.stringify(m.error))) : resolve(m.result); });
    child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: n, method, params }) + "\n");
  });
  try {
    await request("initialize", { protocolVersion: 1, clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false }, clientInfo: { name: "aisp-startup-benchmark", version: "1" } });
    const initMs = elapsed();
    let sessionError;
    try { await request("session/new", { cwd: stage, mcpServers: [] }); } catch (e) { sessionError = e.message; }
    console.log(JSON.stringify({ mode, initializeMs: initMs, sessionReadyMs: sessionError ? null : elapsed(), sessionError, firstStderrMs: stderr[0]?.ms, importTimeLines: stderr.reduce((n, s) => n + (s.text.match(/import time:/g)?.length ?? 0), 0) }));
  } finally {
    const closed = new Promise(resolve => child.once("close", resolve));
    child.stdin.end(); // give the adapter a chance to exit before terminating its process tree
    let timer;
    const exited = await Promise.race([closed.then(() => true), new Promise(resolve => { timer = setTimeout(() => resolve(false), 10_000); })]);
    clearTimeout(timer);
    if (!exited) {
      const error = await new Promise(resolve => execFile("taskkill.exe", ["/PID", String(child.pid), "/T", "/F"], { windowsHide: true }, error => resolve(error)));
      if (error) console.error(`Process-tree cleanup failed for benchmark PID ${child.pid}: ${error.message}`);
      child.kill();
      child.stdout.destroy(); child.stderr.destroy(); child.unref(); // denied tree cleanup must not hang the benchmark
    }
    if (mode === "normal") await harvest(stage, key, root);
    await writeFile(join(root, `benchmark-${mode}.json`), JSON.stringify(stderr, null, 2));
    try { await rm(stage, { recursive: true, force: true, maxRetries: 20, retryDelay: 300 }); }
    catch (error) { console.error(`Benchmark staging retained at ${stage}: ${error.message}`); process.exitCode = 1; }
  }
}
