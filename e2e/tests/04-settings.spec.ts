// Feature 4: settings bar (model / reasoning): change, persisted per provider, applied to the next session, timing of a switch.
import { test, expect, metric } from "../fixtures";

const stored = (ext: any, key: string) => ext.sw.evaluate((k: string) => chrome.storage.local.get(k).then(r => r[k]), key);

test("the settings bar lists the agent's options, a change reaches the agent and is saved for this provider only", async ({ ext }) => {
  const panel = await ext.openPanel();
  await panel.ready();
  const bar = panel.page.locator("#settings");
  await expect(bar).toBeVisible();
  await expect(bar.locator("label")).toHaveText(["Model", "Reasoning"]); // ranked: model first, thought_level second
  const model = panel.page.locator("#config-opt-model"), effort = panel.page.locator("#config-opt-effort");
  await expect(model).toHaveValue("claude-small");
  await expect(model.locator("option")).toHaveText(["claude small", "claude large"]);

  const t0 = Date.now();
  await model.evaluate((el: HTMLSelectElement) => { el.value = "claude-large"; el.dispatchEvent(new Event("change")); });
  // The panel re-renders the bar on the agent's confirmation: wait for the confirmed value in a fresh, enabled select.
  await panel.page.waitForFunction(() => { const s = document.getElementById("config-opt-model") as HTMLSelectElement; return !s.disabled && s.value === "claude-large"; }, undefined, { polling: 5 });
  metric("settings", "model change: select -> confirmed (select enabled again)", Date.now() - t0);
  await expect(panel.page.locator("#config-opt-model")).toHaveValue("claude-large");
  expect(ext.agent("session/set_config_option").map(r => [r.params.configId, r.params.value])).toEqual([["model", "claude-large"]]);
  expect(ext.timingMs(/claude set model=claude-large (\d+)ms/)).toBeDefined(); // helper-side figure for the same switch
  metric("settings", "model change: helper timing.log (set_config_option round trip)", ext.timingMs(/claude set model=claude-large (\d+)ms/)!);
  expect(await stored(ext, "config:claude:model")).toBe("claude-large");

  await panel.page.locator("#config-opt-effort").evaluate((el: HTMLSelectElement) => { el.value = "high"; el.dispatchEvent(new Event("change")); });
  await expect(effort).toBeEnabled();
  expect(await stored(ext, "config:claude:effort")).toBe("high");
  expect(await stored(ext, "config:codex:model")).toBeUndefined();
  const a = await panel.askTimed("which model?");
  expect(a.text).toContain("echo(claude claude-large high)");
});

test("an On/Off option (Claude's Fast mode) is a toggle button beside the model, and a press reaches the agent", async ({ ext }) => {
  const panel = await ext.openPanel();
  await panel.ready();
  await expect(panel.page.locator("#controls-dot")).toHaveClass(/signed_in/); // a started session means signed in
  const fast = panel.page.getByRole("button", { name: "Fast mode" });
  await expect(fast).toHaveAttribute("aria-pressed", "false");
  await panel.press(fast);
  await expect(panel.page.getByRole("button", { name: "Fast mode" })).toHaveAttribute("aria-pressed", "true");
  await expect(panel.page.getByRole("button", { name: "Fast mode" })).toBeEnabled();
  expect(ext.agent("session/set_config_option").map(r => [r.params.configId, r.params.value])).toEqual([["fast", "on"]]);
  expect(await stored(ext, "config:claude:fast")).toBe("on");
  expect(panel.errors).toEqual([]);
});

test("saved choices are per provider and applied automatically to the next session of that provider", async ({ ext }) => {
  const panel = await ext.openPanel();
  await panel.ready();
  await panel.page.locator("#config-opt-model").evaluate((el: HTMLSelectElement) => { el.value = "claude-large"; el.dispatchEvent(new Event("change")); });
  await expect(panel.page.locator("#config-opt-model")).toBeEnabled();

  await panel.press(panel.provider("codex"));
  await panel.ready();
  await expect(panel.page.locator("#config-opt-model")).toHaveValue("codex-small"); // claude's choice does not leak
  await panel.page.locator("#config-opt-model").evaluate((el: HTMLSelectElement) => { el.value = "codex-large"; el.dispatchEvent(new Event("change")); });
  await expect(panel.page.locator("#config-opt-model")).toBeEnabled();
  expect(await stored(ext, "config:codex:model")).toBe("codex-large");

  // Back to claude: a brand-new session starts as claude-small at the agent and the panel re-applies claude-large.
  const before = ext.agent("session/set_config_option").length;
  await panel.press(panel.provider("claude"));
  await panel.ready();
  await expect(panel.page.locator("#config-opt-model")).toHaveValue("claude-large");
  // The menu can show the saved choice just before the agent logs the call.
  await ext.until("the re-applied choice", () => ext.agent("session/set_config_option").length > before);
  const applied = ext.agent("session/set_config_option").slice(before);
  expect(applied.map(r => [r.provider, r.params.configId, r.params.value])).toEqual([["claude", "model", "claude-large"]]);
  expect((await panel.askTimed("check")).text).toContain("echo(claude claude-large low)");

  // And a plain "New chat" keeps the choice too.
  await panel.press(panel.page.locator("#new-chat"));
  await panel.ready();
  await expect(panel.page.locator("#config-opt-model")).toHaveValue("claude-large");
  expect((await panel.askTimed("again")).text).toContain("echo(claude claude-large low)");
});

test("a saved value the agent no longer offers is ignored", async ({ ext }) => {
  await ext.sw.evaluate(() => chrome.storage.local.set({ "config:claude:model": "claude-retired" }));
  const panel = await ext.openPanel();
  await panel.ready();
  await expect(panel.page.locator("#config-opt-model")).toHaveValue("claude-small");
  expect(ext.agent("session/set_config_option")).toHaveLength(0);
  expect(panel.errors).toEqual([]);
});

test.describe("slow set_config", () => {
  test.use({ setup: { flags: { claude: "delay-set=600" }, config: {}, sync: {}, noHost: false, args: [] } });
  test("the select is locked while the change is pending and a prompt waits for it", async ({ ext }) => {
    const panel = await ext.openPanel();
    await panel.ready();
    const model = panel.page.locator("#config-opt-model");
    await model.evaluate((el: HTMLSelectElement) => { el.value = "claude-large"; el.dispatchEvent(new Event("change")); });
    await expect(model).toBeDisabled();
    const a = await panel.askTimed("after change"); // typed right away, not sent until the new model is confirmed
    expect(a.text).toContain("claude-large");
    expect(ext.agent().map(r => r.method).filter(m => /set_config|prompt/.test(m))).toEqual(["session/set_config_option", "session/prompt"]);
  });

  test("a prompt waits for both saved model and reasoning choices on a new session", async ({ ext }) => {
    await ext.sw.evaluate(() => chrome.storage.local.set({ "config:claude:model": "claude-large", "config:claude:effort": "high" }));
    const panel = await ext.openPanel();
    await panel.ready();
    await expect(panel.page.locator("#config-opt-model")).toBeDisabled();
    await expect(panel.page.locator("#config-opt-effort")).toBeDisabled();
    const answer = await panel.askTimed("use both saved choices");
    expect(answer.text).toContain("echo(claude claude-large high)");
    await expect(panel.page.locator("#config-opt-model")).toBeEnabled();
    await expect(panel.page.locator("#config-opt-effort")).toBeEnabled();
    expect(await stored(ext, "config:claude:model")).toBe("claude-large");
    expect(await stored(ext, "config:claude:effort")).toBe("high");
    expect(ext.agent("session/set_config_option").map(r => [r.params.configId, r.params.value])).toEqual([["model", "claude-large"], ["effort", "high"]]);
    const frames = ext.nm();
    const confirmed = frames.findIndex(r => r.dir === "out" && r.msg.type === "session_config" &&
      r.msg.options.some((o: any) => o.id === "model" && o.currentValue === "claude-large") &&
      r.msg.options.some((o: any) => o.id === "effort" && o.currentValue === "high"));
    expect(confirmed).toBeGreaterThanOrEqual(0);
    expect(frames.findIndex(r => r.dir === "in" && r.msg.type === "prompt")).toBeGreaterThan(confirmed);
    expect(panel.errors).toEqual([]);
  });
});
