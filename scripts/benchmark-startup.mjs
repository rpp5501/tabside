// Real native helper and installed providers. No browser tabs or user documents.
// Measures session readiness, not live model inference. Existing login/cache state is preserved.
import { spawn } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const runs = Number(process.argv.find(a => a.startsWith("--runs="))?.slice(7) ?? 3);
const reopenOnly = process.argv.includes("--closed-resume"); // one synthetic seed prompt per provider; timed separately
if (!Number.isInteger(runs) || runs < 1 || runs > 10) throw new Error("Runs must be 1–10");
const output = resolve(process.argv.find(a => a.startsWith("--output="))?.slice(9) ?? "work/startup-native.json");
const selected = (process.argv.find(a => a.startsWith("--providers="))?.slice(12) ?? "claude,codex,gemini,nvidia,openrouter").split(",");
if (selected.some(p => !["claude", "codex", "gemini", "nvidia", "openrouter"].includes(p))) throw new Error("Unknown provider");
const median = values => values.length ? +[...values].sort((a, b) => a - b)[Math.floor(values.length / 2)].toFixed(1) : null;
const report = { date: new Date().toISOString(), node: process.version, runs,
  scope: `Real native helper/session startup; ${reopenOnly ? "one synthetic prompt per provider seeds history; inference excluded from measurements" : "no prompts"}. Cold means a new helper/adapter process, with existing disk caches and login. Browser rendering/extension bridge excluded.`,
  samples: [], summary: [] };
await mkdir(dirname(output), { recursive: true });

function launch() {
  const started = performance.now();
  const child = spawn(process.execPath, [resolve(root, "dist/helper/src/index.js")], { windowsHide: true, stdio: "pipe" });
  let buffer = Buffer.alloc(0), failure, exited = false;
  const events = [];
  child.stderr.resume();
  child.on("error", () => { failure = new Error("Helper process failed to launch"); });
  const closed = new Promise(r => child.once("close", () => { exited = true; r(); }));
  child.stdout.on("data", chunk => {
    buffer = Buffer.concat([buffer, chunk]);
    while (buffer.length >= 4 && buffer.length >= 4 + buffer.readUInt32LE(0)) {
      const length = buffer.readUInt32LE(0);
      const message = JSON.parse(buffer.subarray(4, 4 + length).toString("utf8"));
      buffer = buffer.subarray(4 + length);
      events.push({ ...message, at: performance.now() });
      if (message.type === "permission_request") send({ type: "permission_response", requestId: message.requestId, allow: false });
      if (message.type === "tool_call") send({ type: "tool_result", callId: message.callId, ok: false, error: "Startup benchmark does not read browser content." });
    }
  });
  const send = message => {
    const body = Buffer.from(JSON.stringify(message)), frame = Buffer.allocUnsafe(body.length + 4);
    frame.writeUInt32LE(body.length); body.copy(frame, 4); child.stdin.write(frame);
    return performance.now();
  };
  const next = async (test, timeout = 120_000) => {
    const deadline = performance.now() + timeout;
    while (performance.now() < deadline) {
      const index = events.findIndex(test);
      if (index >= 0) return events.splice(index, 1)[0];
      if (failure || exited) throw failure ?? new Error("Helper exited before completing the operation");
      await new Promise(r => setTimeout(r, 5));
    }
    throw new Error("Startup operation timed out");
  };
  let serial = 0;
  const operation = async message => {
    const requestId = `bench-${++serial}`, at = send({ ...message, requestId });
    const done = await next(m => m.type === "operation_done" && m.requestId === requestId);
    const result = events.find(m => m.requestId === requestId && ["session_started", "sign_in_required", "error"].includes(m.type));
    return { at, done, result, ms: +(done.at - at).toFixed(1) };
  };
  return { started, send, next, operation, close: async () => {
    child.stdin.end();
    let timer;
    try {
      await Promise.race([closed, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error("Helper cleanup timed out")), 15_000); })]);
    } finally { clearTimeout(timer); if (!exited) child.kill(); }
  } };
}

for (let run = 1; run <= (reopenOnly ? 1 : runs); run++) for (const provider of selected) {
  const h = launch(), sample = { run, provider };
  try {
    h.send({ type: "hello", version: 1 });
    const hello = await h.next(m => m.type === "hello_ack", 15_000);
    sample.helperHelloMs = +(hello.at - h.started).toFixed(1);
    h.send({ type: "settings", pcAccess: false, autoAllowReadTools: false });
    const listAt = h.send({ type: "list_providers" });
    const providers = await h.next(m => m.type === "providers", 15_000);
    sample.providerListMs = +(providers.at - listAt).toFixed(1);
    if (!providers.providers.find(p => p.id === provider)?.installed) { sample.status = "not_installed"; continue; }
    const warmAt = performance.now();
    const [adapter, cold] = await Promise.all([
      h.operation({ type: "prewarm", provider }), h.operation({ type: "new_session", provider }),
    ]);
    sample.adapterReadyMs = adapter.ms;
    sample.coldActivationMs = cold.ms;
    sample.openProtocolMs = +(cold.done.at - h.started).toFixed(1);
    sample.sessionAfterAdapterMs = +Math.max(0, cold.done.at - Math.max(warmAt + adapter.ms, cold.at)).toFixed(1);
    sample.status = cold.result?.type ?? "no_session_result";
    if (sample.status !== "session_started") continue;
    let session = cold.result;
    if (reopenOnly) {
      h.send({ type: "prompt", sessionId: session.sessionId, text: "Reply with exactly STARTUP_READY. Do not use tools." });
      const seeded = await h.next(m => m.type === "turn_done" && m.sessionId === session.sessionId);
      if (seeded.stopReason !== "end_turn") throw new Error("Synthetic history seed did not complete");
      sample.closedSessionResume = [];
      for (let n = 0; n < runs; n++) {
        await h.operation({ type: "close_session", sessionId: session.sessionId });
        const resumed = await h.operation({ type: "resume_session", provider, remoteSessionId: session.remoteSessionId });
        sample.closedSessionResume.push({ ms: resumed.ms, status: resumed.result?.type ?? "no_session_result" });
        if (resumed.result?.type !== "session_started") { sample.status = "resume_failed"; break; }
        session = resumed.result;
      }
      continue;
    }
    const reopen = [], warmNew = [], close = [];
    for (let n = 0; n < 3; n++) {
      const resumed = await h.operation({ type: "resume_session", provider, remoteSessionId: session.remoteSessionId });
      if (resumed.result?.type !== "session_started") throw new Error("Resume did not return a ready session");
      reopen.push(resumed.ms);
    }
    for (let n = 0; n < 3; n++) {
      const [closing, fresh] = await Promise.all([
        h.operation({ type: "close_session", sessionId: session.sessionId }), h.operation({ type: "new_session", provider }),
      ]);
      close.push(closing.ms);
      if (fresh.result?.type !== "session_started") throw new Error("Warm session did not become ready");
      warmNew.push(fresh.ms); session = fresh.result;
    }
    sample.liveSessionReattachMs = reopen; sample.warmNewSessionMs = warmNew; sample.closeSessionMs = close;
  } catch (error) { sample.status = "failed"; sample.failure = error.message; }
  finally {
    try { await h.close(); } catch { sample.cleanup = "helper_close_timeout"; }
    report.samples.push(sample);
    console.log(JSON.stringify(sample));
    await writeFile(output, JSON.stringify(report, null, 2));
  }
}
for (const provider of selected) {
  const rows = report.samples.filter(s => s.provider === provider), ready = rows.filter(s => s.status === "session_started");
  report.summary.push({ provider, attempted: rows.length, ready: ready.length, statuses: rows.map(s => s.status),
    successfulClosedResumeSamples: ready.flatMap(s => (s.closedSessionResume ?? []).filter(r => r.status === "session_started")).length,
    medianColdActivationMs: median(ready.map(s => s.coldActivationMs)),
    medianOpenProtocolMs: median(ready.map(s => s.openProtocolMs)),
    medianAdapterReadyMs: median(ready.map(s => s.adapterReadyMs)),
    medianSessionAfterAdapterMs: median(ready.map(s => s.sessionAfterAdapterMs)),
    medianLiveSessionReattachMs: median(ready.flatMap(s => s.liveSessionReattachMs ?? [])),
    medianWarmNewSessionMs: median(ready.flatMap(s => s.warmNewSessionMs ?? [])),
    medianClosedSessionResumeMs: median(ready.flatMap(s => (s.closedSessionResume ?? []).filter(r => r.status === "session_started").map(r => r.ms))),
  });
}
await writeFile(output, JSON.stringify(report, null, 2));
console.log(JSON.stringify({ summary: report.summary, output }, null, 2));
if (report.samples.some(s => ["failed", "resume_failed", "error", "no_session_result"].includes(s.status))) process.exitCode = 1;
