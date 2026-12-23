import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Helper } from "../src/helper.js";
import type { Adapter } from "../src/acp.js";
import type { HelperToPanel, ProviderId } from "../../shared/protocol.js";

// A controlled adapter and mocked timers: the choices are minutes long.
function harness(t: TestContext, provider: ProviderId = "claude", idleSeconds = 60, idleFixed = false) {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const messages: HelperToPanel[] = [];
  const helper = new Helper(message => messages.push(message));
  let closed = 0;
  const adapter = {
    provider, idleMs: idleSeconds * 1000, idleFixed, capabilities: { sessionCapabilities: { resume: {} } },
    connection: { signal: new AbortController().signal }, close() { closed++; }, stopped: Promise.resolve(),
  } as unknown as Adapter;
  const runtime = helper as unknown as { adapters: Map<ProviderId, Promise<Adapter>>; scheduleIdle(a: Adapter): void; retire(a: Adapter): void };
  runtime.adapters.set(provider, Promise.resolve(adapter));
  t.after(() => helper.close());
  const choose = async (keepReady?: string) => {
    await helper.handle({ type: "settings", pcAccess: false, autoAllowReadTools: true, ...(keepReady ? { keepReady } : {}) });
  };
  /** The idle adapter is stopped exactly this long after now. */
  const stopsAfter = (seconds: number) => {
    const before = closed;
    t.mock.timers.tick(seconds * 1000 - 1); assert.equal(closed, before, `stopped before ${seconds}s`);
    t.mock.timers.tick(1); assert.equal(closed, before + 1, `still running after ${seconds}s`);
  };
  const stays = () => { const before = closed; t.mock.timers.tick(86_400_000); assert.equal(closed, before); };
  return { helper, adapter, runtime, messages, choose, stopsAfter, stays, closed: () => closed };
}

for (const [provider, base, keepReady, seconds] of [
  ["claude", 60, undefined, 60], ["claude", 60, "1m", 60], ["claude", 60, "15m", 900],
  ["gemini", 600, undefined, 600], ["gemini", 600, "1m", 600], ["gemini", 600, "15m", 900],
] as const) test(`${provider} with keep ready ${keepReady ?? "not sent"} stops after ${seconds}s idle`, async t => {
  const h = harness(t, provider, base);
  await h.choose(keepReady);
  h.runtime.scheduleIdle(h.adapter);
  h.stopsAfter(seconds);
});

test("keep ready always never stops an idle adapter", async t => {
  const h = harness(t);
  await h.choose("always");
  h.runtime.scheduleIdle(h.adapter);
  h.stays();
});

test("a changed choice re-times a running adapter in both directions", async t => {
  const h = harness(t);
  h.runtime.scheduleIdle(h.adapter); // a 60s timer is already set
  await h.choose("always");
  h.stays();
  await h.choose("15m");
  h.stopsAfter(900);
  h.runtime.adapters.set("claude", Promise.resolve(h.adapter));
  await h.choose("1m");
  h.stopsAfter(60);
});

test("config idleSeconds wins over keep ready", async t => {
  const h = harness(t, "claude", 5, true);
  await h.choose("always");
  h.runtime.scheduleIdle(h.adapter);
  h.stopsAfter(5);
});

test("a replaced adapter stops at once even when the choice is always", async t => {
  const h = harness(t);
  await h.choose("always");
  h.runtime.retire(h.adapter);
  t.mock.timers.tick(1);
  assert.equal(h.closed(), 1);
});

test("an unknown keep ready value is refused", async t => {
  const h = harness(t);
  await h.choose("forever");
  assert.match((h.messages[0] as { message: string }).message, /Invalid panel message/);
});

test("a full timing log is kept as timing.log.old", async t => {
  const dir = await mkdtemp(join(tmpdir(), "aisp-rotate-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const log = join(dir, "ai-side-panel", "timing.log");
  await mkdir(join(dir, "ai-side-panel"));
  await writeFile(`${log}.old`, "oldest");
  await writeFile(log, "kept line\n" + "x".repeat(1_000_001));
  // A fresh process: the size is checked once, when it first logs.
  const child = spawnSync(process.execPath, ["--input-type=module", "-e",
    `(await import(${JSON.stringify(new URL("../src/timing.js", import.meta.url).href)})).timing("new line")`],
  { env: { ...process.env, LOCALAPPDATA: dir }, encoding: "utf8" });
  assert.equal(child.status, 0, child.stderr);
  assert.match(await readFile(`${log}.old`, "utf8"), /^kept line\n/);
  assert.match(await readFile(log, "utf8"), /^\S+ new line\n$/);
});
