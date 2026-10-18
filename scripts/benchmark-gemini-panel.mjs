// Real panel page + native frames + real adapter; Chrome's API bridge is simulated, with no registry changes.
// npm.cmd run build; node scripts/benchmark-gemini-panel.mjs [--fresh]
import { chromium } from "@playwright/test";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { mkdtemp, mkdir, readFile, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve, extname } from "node:path";
import { once } from "node:events";
import { fileURLToPath } from "node:url";
import { loadConfig, providerCommand } from "../dist/helper/src/providers.js";

const repo = fileURLToPath(new URL("..", import.meta.url)), assets = join(repo, "extension");
const fresh = process.argv.includes("--fresh"), stage = await mkdtemp(join(tmpdir(), "aisp-panel-bench-"));
const env = { ...process.env };
if (fresh) {
  const command = providerCommand("gemini", await loadConfig());
  if (!command) throw new Error("Configure the Gemini adapter before benchmarking");
  await mkdir(join(stage, "ai-side-panel"));
  await writeFile(join(stage, "ai-side-panel/config.json"), JSON.stringify({ providers: { gemini: command } }));
  env.LOCALAPPDATA = stage;
  const prepare = spawn(process.execPath, [join(repo, "dist/helper/src/index.js"), "--prepare-gemini"], { env, windowsHide: true, stdio: ["ignore", "ignore", "inherit"] });
  if ((await once(prepare, "exit"))[0] !== 0) throw new Error("Preparation failed");
}
const server = createServer(async (req, res) => {
  try {
    const path = resolve(assets, "." + new URL(req.url, "http://localhost").pathname);
    if (!path.startsWith(assets + "\\") && !path.startsWith(assets + "/")) throw new Error("Invalid asset");
    res.setHeader("Content-Type", ({ ".js": "text/javascript", ".css": "text/css", ".html": "text/html" })[extname(path)] ?? "application/octet-stream");
    res.end(await readFile(path));
  } catch { res.writeHead(404).end(); }
});
await new Promise(r => server.listen(0, "127.0.0.1", r));
let browser, host, hostExit;
try {
  browser = await chromium.launch({ channel: "chrome", headless: true });
  const page = await browser.newPage();
  const sent = [];
  let buffer = Buffer.alloc(0), started, finish;
  const done = new Promise(r => { finish = r; });
  page.on("pageerror", error => console.error(error.message));
  await page.exposeFunction("nativeSend", msg => {
    sent.push({ type: msg.type, ms: Math.round(performance.now() - started) });
    if (!host) {
      host = spawn(process.execPath, [join(repo, "dist/helper/src/index.js")], { env, windowsHide: true, stdio: ["pipe", "pipe", "ignore"] });
      hostExit = once(host, "exit");
      host.stdout.on("data", chunk => {
        buffer = Buffer.concat([buffer, chunk]);
        while (buffer.length >= 4 && buffer.length >= 4 + buffer.readUInt32LE(0)) {
          const length = buffer.readUInt32LE(0), reply = JSON.parse(buffer.subarray(4, 4 + length)); buffer = buffer.subarray(4 + length);
          void page.evaluate(m => window.fromNative(m), reply).catch(() => {});
          if (["session_started", "sign_in_required", "error"].includes(reply.type)) finish({ event: reply.type, ms: Math.round(performance.now() - started) });
        }
      });
    }
    const body = Buffer.from(JSON.stringify(msg)), header = Buffer.alloc(4); header.writeUInt32LE(body.length);
    host.stdin.write(Buffer.concat([header, body]));
  });
  await page.addInitScript(() => {
    const listeners = [];
    window.fromNative = m => listeners.forEach(fn => fn(m));
    window.chrome = {
      runtime: { connect: () => ({ postMessage: m => { void window.nativeSend(m); }, onMessage: { addListener: fn => listeners.push(fn) }, onDisconnect: { addListener() {} } }), onMessage: { addListener() {} } },
      tabs: { query: async () => [] },
      storage: { local: { get: async keys => keys.includes("lastProvider") ? { lastProvider: "gemini" } : {}, set: async () => {} } },
    };
  });
  started = performance.now();
  await page.goto(`http://127.0.0.1:${server.address().port}/panel.html`);
  let timer;
  try {
    const result = await Promise.race([done, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error("Panel timed out")), 180_000); })]);
    console.log(JSON.stringify({ fresh, ...result, messages: sent }));
  } finally { clearTimeout(timer); }
} finally {
  await browser?.close();
  if (host) { host.stdin.end(); await hostExit; }
  server.closeAllConnections(); await new Promise(r => server.close(r));
  await rm(stage, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
}
