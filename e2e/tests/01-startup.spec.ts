// Feature 1: panel open -> helper connects -> providers listed -> session started -> first answer; cold / warm / after-exit timings.
import { test, expect, metric, startBreakdown, pidAlive } from "../fixtures";

test("cold start: helper connects, providers are listed, a session starts, the first question is answered", async ({ ext }) => {
  expect(ext.helperPid()).toBeUndefined(); // the helper is not running before the first panel connects
  await ext.sw.evaluate(() => chrome.storage.local.set({ nvidiaKey: "test", openrouterKey: "test" })); // these two have a tab only with a key
  const panel = await ext.openPanel();
  await panel.ready();

  await expect(panel.banner).toBeHidden();
  for (const p of ["claude", "codex", "gemini", "nvidia", "openrouter"] as const) await expect(panel.provider(p)).toBeEnabled();
  await expect(panel.provider("claude")).toHaveAttribute("aria-pressed", "true");
  await expect(panel.messages).toContainText("Ask about this page");
  expect(ext.nm("providers", "out")[0].msg.providers.map((p: any) => [p.id, p.installed])).toEqual([["claude", true], ["codex", true], ["gemini", true], ["nvidia", true], ["openrouter", true]]); // API providers are stubbed in tests
  expect(ext.nm("hello_ack", "out")[0].msg.version).toBe(1);
  expect(ext.nm("new_session", "in")).toHaveLength(1); // exactly one session for one panel open
  expect(ext.agent("initialize")).toHaveLength(1); // adapter launched lazily, once
  expect(ext.nm("helper_launch")).toHaveLength(1);
  const total = await startBreakdown("cold start", ext, panel);
  metric("startup", "cold open: panel load -> input usable", total);
  expect(total).toBeLessThan(5_000);

  const a = await panel.askTimed("hello there");
  expect(a.text).toMatch(/echo\(claude claude-small low\): [\s\S]*hello there/);
  metric("startup", "cold open: first question -> first words", a.first);
  metric("startup", "cold open: first question -> answer complete", a.done);
  expect(panel.errors).toEqual([]);
});

test.describe("slow adapter", () => {
  test.use({ setup: { flags: { claude: "delay-init=1200,delay-new=800" }, config: {}, sync: {}, noHost: false, args: [] } });
  test("shows 'Starting session...', gates attach until session_started but lets the user type and send", async ({ ext }) => {
    const panel = await ext.openPanel();
    await expect(panel.messages).toContainText("Starting session");
    await expect(panel.attach).toBeDisabled();
    await expect(panel.attach).toHaveAttribute("title", "Starting session…");
    await expect(panel.share).toBeDisabled();
    await expect(panel.send).toBeDisabled(); // nothing typed yet
    await panel.input.fill("typed while starting");
    await expect(panel.send).toBeEnabled(); // new: Send is enabled before the session is ready
    await panel.ready();
    expect(ext.agent("session/prompt")).toHaveLength(0);
    const total = await startBreakdown("slow adapter (init 1200 ms + session/new 800 ms)", ext, panel);
    expect(total).toBeGreaterThan(2_000); // the stub delays are visible end to end, the panel does not hide them
    await expect(panel.input).toHaveValue("typed while starting");
  });
});

test("warm reopen: closing and reopening the panel reuses the running helper and adapter", async ({ ext }) => {
  const first = await ext.openPanel();
  await first.ready();
  await startBreakdown("cold", ext, first);
  await first.askTimed("first");
  const helper = ext.helperPid();
  const t0 = Date.now();
  await first.page.close();
  metric("startup", "close panel (page.close)", Date.now() - t0);

  const second = await ext.openPanel({ over: first.over });
  await second.ready();
  const warm = await startBreakdown("warm reopen", ext, second);
  metric("startup", "warm reopen (helper+adapter alive): panel load -> input usable", warm);
  expect(ext.helperPid()).toBe(helper);
  expect(ext.nm("helper_launch")).toHaveLength(1);
  expect(ext.agent("initialize")).toHaveLength(1);
  expect(ext.agent("session/new")).toHaveLength(1); // the reopened panel resumes the open chat instead of starting a new one
  expect(ext.agent("session/resume")).toHaveLength(1);
  expect(warm).toBeLessThan(2_000);
  const a = await second.askTimed("again");
  metric("startup", "warm reopen: first question -> first words", a.first);
  metric("startup", "warm reopen: first question -> answer complete", a.done);
});

test.describe("keepReady 1m", () => {
  test.use({ setup: { flags: {}, config: {}, sync: { keepReady: "1m" }, noHost: false, args: [] } });
  test("the helper and its adapters exit about a minute after the last panel closed; reopening then starts a new helper", async ({ ext }) => {
    test.setTimeout(150_000);
    const first = await ext.openPanel();
    await first.ready();
    await first.askTimed("before close");
    const helper = ext.helperPid()!;
    const adapters = ext.adapterPids();
    expect(adapters).toHaveLength(1);
    const closedAt = Date.now();
    await first.page.close();
    await ext.until("helper exit", () => !pidAlive(helper), 90_000);
    const exitAfter = Date.now() - closedAt;
    metric("startup", "helper exit after last panel closed (keepReady=1m)", exitAfter);
    expect(exitAfter).toBeGreaterThan(55_000);
    expect(exitAfter).toBeLessThan(75_000);
    await ext.until("adapter exit", () => ext.adapterPids().length === 0, 5_000); // adapters die with the helper

    const second = await ext.openPanel({ over: first.over });
    await second.ready();
    const after = await startBreakdown("reopen after helper exit", ext, second);
    metric("startup", "reopen after helper exited: panel load -> input usable", after);
    expect(ext.nm("helper_launch")).toHaveLength(2);
    expect(ext.agent("initialize")).toHaveLength(2);
    const a = await second.askTimed("after restart");
    metric("startup", "reopen after helper exited: first question -> answer complete", a.done);
    expect(a.text).toContain("after restart");
  });
});
