// Feature 14: resource use - resident memory of the helper and adapter processes, and leftovers, through a session's life.
// The adapters here are the stub (a bare Node process); the real Claude adapter is measured separately at the end.
import { spawn } from "node:child_process";
import { readdirSync } from "node:fs";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { test, expect, knownBug, metric, pidAlive, rssMb, type Ext } from "../fixtures";

const sessionDirs = (ext: Ext) => readdirSync(ext.dir).filter(n => n.startsWith("ai-side-panel-")); // helper's per-session cwd, TMPDIR=ext.dir
const mem = (ext: Ext) => ({ helper: rssMb(ext.helperPid() ?? 0) ?? 0, adapters: ext.adapterPids().map(p => rssMb(p) ?? 0).reduce((a, b) => a + b, 0), n: ext.adapterPids().length });
function report(label: string, ext: Ext) {
  const m = mem(ext);
  metric("resources", `${label}: helper`, m.helper, "MB");
  metric("resources", `${label}: adapters (${m.n} process${m.n === 1 ? "" : "es"})`, m.adapters, "MB");
  return m;
}

test.describe("with idle suspend", () => {
  test.use({ setup: { flags: {}, config: { idleSeconds: 3 }, sync: {}, noHost: false, args: [] } });
  test("helper and adapter memory at idle, during a session, after closing chats, and after idle", async ({ ext }) => {
    test.setTimeout(90_000);
    const panel = await ext.openPanel();
    await panel.ready();
    const open = report("panel open, session started, nothing asked", ext);

    await panel.input.fill("stream a while #slow");
    await panel.input.press("Enter");
    await expect(panel.assistant.last()).toContainText("tick10", { timeout: 8_000 });
    const busy = report("mid-turn (streaming)", ext);
    await panel.press(panel.stop);
    await panel.answer();

    // Ten chats on three providers, each closed by starting the next one.
    const ids = ["claude", "codex", "gemini"] as const;
    for (let i = 0; i < 10; i++) {
      await panel.press(panel.page.locator("#new-chat")); // switching alone would keep one chat going
      await panel.ready();
      await panel.press(panel.provider(ids[i % 3]));
      await panel.ready();
      await panel.askTimed(`chat ${i}`);
    }
    expect(sessionDirs(ext)).toHaveLength(1); // only the open chat's working directory is left
    expect(ext.agent("session/close")).toHaveLength(ext.nm("session_started", "out").filter(r => r.msg.requestId).length - 1); // every abandoned session was closed at its agent
    const afterChats = report("after 10 chats opened and closed (adapters of 3 providers up)", ext);
    expect(afterChats.n).toBe(3);

    await panel.press(panel.page.locator("#new-chat"));
    await panel.ready();
    expect(sessionDirs(ext)).toHaveLength(1);

    // Every provider here advertises session resume, so each can release its idle process.
    await ext.until("all resumable adapters exit", () => ext.adapterPids().length === 0, 15_000);
    const idle = report("after idle (all resumable adapters stopped)", ext);
    expect(idle.n).toBe(0);

    expect(busy.helper).toBeLessThan(400);
    expect(idle.helper).toBeLessThan(open.helper + 100);
    expect(sessionDirs(ext)).toHaveLength(1);
  });
});

test("closing the panel for good leaves no processes or working directories behind", async ({ ext }) => {
  test.setTimeout(30_000);
  await ext.sw.evaluate(() => chrome.storage.sync.set({ keepReady: "1m" }));
  const panel = await ext.openPanel();
  await panel.ready();
  await panel.askTimed("hello");
  await panel.press(panel.provider("codex"));
  await panel.ready();
  const pids = [ext.helperPid()!, ...ext.adapterPids()];
  expect(pids.length).toBe(3);
  report("panel closed but helper still within keepReady", ext);
  await panel.page.close();
  await new Promise(r => setTimeout(r, 1000));
  metric("resources", "after the panel page closed (1 s): live helper/adapter processes", pids.filter(pidAlive).length, "procs");
  expect(sessionDirs(ext)).toHaveLength(0); // closing the panel closes its session
  await ext.context.close(); // quitting the browser disconnects the helper, which must take everything with it
  await ext.until("all processes gone", () => pids.every(p => !pidAlive(p)), 10_000);
  // BUG helper.ts:229-231: when an adapter dies during helper shutdown, dead() starts `void rm(session.cwd)` and deletes the session,
  // so close() has nothing left to wait for and process.exit(0) can win the race: an empty ai-side-panel-* temp dir stays behind (~1 run in 4).
  await knownBug("temp-dir-left-behind-on-helper-exit", () => expect(sessionDirs(ext)).toHaveLength(0));
});

test("the real Claude adapter (no session, no sign-in): resident memory right after initialize", async ({ ext }) => {
  test.setTimeout(60_000);
  const bin = new URL("../../node_modules/@agentclientprotocol/claude-agent-acp/package.json", import.meta.url);
  const pkg = JSON.parse((await import("node:fs")).readFileSync(bin, "utf8"));
  const script = fileURLToPath(new URL(`../../node_modules/@agentclientprotocol/claude-agent-acp/${typeof pkg.bin === "string" ? pkg.bin : pkg.bin["claude-agent-acp"]}`, import.meta.url));
  // Same sanitized environment as the helper gives adapters: no credentials from this shell.
  const child = spawn(process.execPath, [script], { env: { PATH: process.env.PATH ?? "", HOME: ext.dir, LANG: "C.UTF-8" }, stdio: ["pipe", "pipe", "ignore"] });
  try {
    const t0 = Date.now();
    const reply = new Promise<string>(resolve => createInterface({ input: child.stdout }).once("line", resolve));
    child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: 1, clientCapabilities: {}, clientInfo: { name: "e2e", version: "0" } } }) + "\n");
    expect(JSON.parse(await reply).result.protocolVersion).toBe(1);
    metric("resources", "real claude adapter: launch + initialize", Date.now() - t0);
    metric("resources", "real claude adapter: resident memory after initialize (the Claude CLI per chat comes on top)", rssMb(child.pid!)!, "MB");
  } finally { child.kill(); }
});
