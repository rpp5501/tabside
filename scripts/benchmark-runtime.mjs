// Local IPC/adapter timings. Stub answers exclude network and model inference.
import { spawn } from "node:child_process";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve, join, dirname } from "node:path";
import { pathToFileURL } from "node:url";
import { once } from "node:events";

const entry = resolve(process.argv[2] || "dist/helper/src/index.js");
const runs = Number(process.argv[3] || 5);
if (!Number.isInteger(runs) || runs < 1 || runs > 30) throw new Error("Runs must be 1–30");
const median = values => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];
const samples = [];
for (let run = 0; run < runs; run++) {
  const dir = await mkdtemp(join(tmpdir(), "aisp-benchmark-"));
  await mkdir(join(dir, "ai-side-panel"));
  const command = { command: process.execPath, args: [resolve(dirname(entry), "../test/stub-agent.js"), "normal"] };
  await writeFile(join(dir, "ai-side-panel/config.json"), JSON.stringify({ idleSeconds: 0, providers: { codex: command } }));
  const started = performance.now();
  const child = spawn(process.execPath, [entry], { windowsHide: true, env: { ...process.env, LOCALAPPDATA: dir } });
  const closed = once(child, "close");
  const messages = [];
  let incoming = Buffer.alloc(0);
  let failure;
  child.on("error", error => { failure = error; });
  child.on("exit", code => { failure ??= new Error(`Helper exited (${code})`); });
  child.stderr.resume();
  child.stdout.on("data", chunk => {
    incoming = Buffer.concat([incoming, chunk]);
    while (incoming.length >= 4 && incoming.length >= incoming.readUInt32LE(0) + 4) {
      const length = incoming.readUInt32LE(0);
      messages.push({ message: JSON.parse(incoming.subarray(4, length + 4).toString()), time: performance.now() });
      incoming = incoming.subarray(length + 4);
    }
  });
  const send = message => {
    const body = Buffer.from(JSON.stringify(message));
    const header = Buffer.alloc(4);
    header.writeUInt32LE(body.length);
    child.stdin.write(Buffer.concat([header, body]));
  };
  const next = async type => {
    const deadline = performance.now() + 20_000;
    while (performance.now() < deadline) {
      const index = messages.findIndex(item => item.message.type === type);
      if (index !== -1) return messages.splice(index, 1)[0];
      const error = messages.find(item => item.message.type === "error");
      if (error) throw new Error(error.message.message);
      if (failure) throw failure;
      await new Promise(resolve => setTimeout(resolve, 1));
    }
    throw new Error(`Timed out waiting for ${type}`);
  };
  try {
    send({ type: "hello", version: 1 });
    const helloMs = (await next("hello_ack")).time - started;
    const beginSession = performance.now();
    send({ type: "new_session", provider: "codex" });
    const session = await next("session_started");
    const sessionMs = session.time - beginSession;
    const promptMs = [];
    for (let turn = 0; turn < 3; turn++) {
      const beginPrompt = performance.now();
      send({ type: "prompt", sessionId: session.message.sessionId, text: "benchmark" });
      promptMs.push((await next("text_delta")).time - beginPrompt);
      await next("turn_done");
      // The stub emits several deltas per turn; don't time a previous turn's tail.
      messages.splice(0, messages.length);
    }
    const beginReopen = performance.now();
    send({ type: "resume_session", provider: "codex", remoteSessionId: session.message.remoteSessionId });
    const reopened = await next("session_started");
    samples.push({ helloMs, sessionMs, readyToChatMs: session.time - started, warmFirstDeltaMs: median(promptMs), reopenMs: reopened.time - beginReopen });
  } finally {
    child.stdin.end();
    const timeout = setTimeout(() => child.kill(), 5000);
    await closed;
    clearTimeout(timeout);
    await rm(dir, { recursive: true, force: true });
  }
}
// Fresh process import: process RSS, distinct from Windows working-set measurements.
const moduleUrl = pathToFileURL(resolve(dirname(entry), "helper.js")).href;
const memory = [];
for (let run = 0; run < runs; run++) {
  const child = spawn(process.execPath, ["--input-type=module", "-e", `const start=performance.now(); await import(${JSON.stringify(moduleUrl)}); console.log(JSON.stringify({importMs:performance.now()-start,rssMiB:process.memoryUsage().rss/1048576}));`], { windowsHide: true });
  let output = "";
  child.stdout.on("data", chunk => { output += chunk; });
  child.stderr.resume();
  const [code] = await once(child, "close");
  if (code !== 0) throw new Error(`Import probe failed (${code})`);
  memory.push(JSON.parse(output.trim()));
}
console.log(JSON.stringify({ entry, runs, note: "Local stub only; excludes browser UI, network and model inference. Fresh processes, warm OS disk cache. RSS is not Windows working set.", median: Object.fromEntries(Object.keys(samples[0]).map(key => [key, +median(samples.map(s => s[key])).toFixed(2)])), import: { ms: +median(memory.map(s => s.importMs)).toFixed(2), rssMiB: +median(memory.map(s => s.rssMiB)).toFixed(2) }, samples }, null, 2));
