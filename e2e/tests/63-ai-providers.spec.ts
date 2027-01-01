// The AI providers group in Settings, and the tabs that depend on it.
import { createServer } from "node:http";
import { join } from "node:path";
import { test, expect, ROOT } from "../fixtures";

const config = { providers: { gemini: undefined } }; // no stub, so the location from Settings decides
test.use({ setup: { flags: {}, config, sync: {}, noHost: false, args: [] } });

test("a saved key shows OpenRouter's tab in an open panel, and removing it hides the tab", async ({ ext }) => {
  const panel = await ext.openPanel();
  await panel.ready();
  await expect(panel.provider("openrouter")).toHaveCount(0);
  await expect(panel.provider("nvidia")).toHaveCount(0);
  await expect(panel.provider("gemini")).toBeDisabled();

  const [options] = await Promise.all([ext.context.waitForEvent("page"), panel.press(panel.page.locator("#settings-btn"))]);
  await options.waitForURL(/options\.html/);
  await expect(options.locator(".provider-name")).toHaveText(["Anthropic", "OpenAI", "Google", "NVIDIA", "OpenRouter"]);
  await expect(options.locator(".provider", { hasText: "NVIDIA" }).first()).toContainText("from many makers");
  const row = options.locator(".provider", { hasText: "OpenRouter" }).first();
  const key = row.locator("input");
  await expect(row).toContainText("No key");
  await expect(options.locator(".provider", { hasText: "Claude" }).first()).toContainText("Ready"); // the panel has a chat with it
  await expect(row.getByRole("button", { name: "Save key" })).toBeDisabled();
  await key.fill("bad key");
  await key.press("Enter");
  await expect(row.getByRole("alert")).toContainText("no spaces");
  await key.fill(" sk-test-1 ");
  await key.press("Enter");
  await expect(row).toContainText("Key saved");
  await expect(key).toHaveValue("");
  await expect(panel.provider("openrouter")).toBeEnabled();
  expect(ext.nm("settings", "in").at(-1)!.msg.openrouterKey).toBe("sk-test-1");

  await options.reload();
  await expect(row).toContainText("Key saved");
  expect(await options.content()).not.toContain("sk-test-1");
  expect(JSON.stringify(await ext.sw.evaluate(() => chrome.storage.sync.get(null)))).not.toContain("sk-test-1");
  await options.locator("#settings-search").fill("openrouter");
  await expect(row).toBeVisible();
  await expect(options.locator("#permissions")).toBeHidden();
  await options.locator("#settings-search").fill("");

  await panel.press(panel.provider("openrouter"));
  await panel.ask("hello");
  expect(await panel.answer()).toContain("hello");
  await row.getByRole("button", { name: "Remove key" }).click();
  await expect(row.getByRole("button", { name: "Keep key" })).toBeFocused();
  await options.keyboard.press("Escape");
  await expect(row.getByRole("button", { name: "Remove key" })).toBeFocused();
  await options.keyboard.press("Enter");
  await row.getByRole("button", { name: "Confirm" }).click();
  await expect(row).toContainText("No key");
  await expect(panel.provider("openrouter")).toHaveCount(0);
  await expect(panel.page.locator("#signin-text")).toHaveText("OpenRouter needs an API key.");
  await panel.input.fill("still there?");
  await expect(panel.send).toBeDisabled();
  await key.fill("sk-test-2");
  await key.press("Enter");
  await expect(panel.page.locator("#signin")).toBeHidden();
  await panel.ask("again");
  await expect(panel.messages).toContainText(/echo\([^)]*\)[\s\S]*again/);
  expect(panel.errors).toEqual([]);
});

test("the Gemini location is checked before it replaces the old one", async ({ ext }) => {
  const options = await ext.context.newPage();
  await options.goto(ext.url("options.html"));
  const row = options.locator(".provider", { hasText: "Gemini" }).first();
  const path = row.getByLabel("Program location");
  await expect(row).toContainText("Not found");
  await path.fill(`"${process.execPath}"`);
  await path.press("Enter");
  await expect(row).toContainText("Installed");
  await expect(path).toHaveValue(process.execPath);
  await path.fill("/nowhere/agy.exe");
  await path.press("Enter");
  await expect(row.getByRole("alert")).toHaveText("Google's program is not at that location. Check the path and save again.");
  await expect(row).toContainText("Installed");
  expect((await ext.sw.evaluate(() => chrome.storage.local.get("geminiPath"))).geminiPath).toBe(process.execPath);
});

test("a Claude Code program can be chosen, and an emptied location is found automatically again", async ({ ext }) => {
  const options = await ext.context.newPage();
  await options.goto(ext.url("options.html"));
  const row = options.locator(".provider", { hasText: "Claude" }).first(), path = row.getByLabel("Program location");
  await expect(path).toHaveAttribute("placeholder", "Found automatically");
  await path.fill("/bin/sh"); // it is there, but says no version
  await path.press("Enter");
  await expect(row.getByRole("alert")).toHaveText("Claude Code is not at that location. Check the path and save again.");
  await path.fill(process.execPath);
  await path.press("Enter");
  await expect.poll(() => ext.nm("settings", "in").at(-1)!.msg.claudePath).toBe(process.execPath);
  await options.reload();
  await expect(path).toHaveValue(process.execPath);
  await path.fill("");
  await path.press("Enter");
  await expect.poll(() => ext.nm("settings", "in").at(-1)!.msg.claudePath).toBeUndefined();
  await expect(path).toHaveValue("");
});

test("the header and the settings page fit narrow windows", async ({ ext }) => {
  const panel = await ext.openPanel();
  await panel.ready();
  await panel.page.setViewportSize({ width: 280, height: 600 });
  const tops = await panel.page.locator("header :is(#controls-toggle, .icon-btn)").evaluateAll(all => all.map(b => Math.round(b.getBoundingClientRect().top)));
  expect(tops).toHaveLength(5);
  expect(new Set(tops).size).toBe(1);
  const options = await ext.context.newPage();
  await options.setViewportSize({ width: 400, height: 800 });
  await options.goto(ext.url("options.html"));
  await expect(options.locator(".provider")).not.toHaveCount(0);
  expect(await options.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(400);
});

test.describe("an own API key", () => {
  test.use({ setup: { flags: { codex: "auth" }, config: { idleSeconds: 0 }, sync: {}, noHost: false, args: [] } });
  test("replaces the ChatGPT sign-in, and removing it goes back to the sign-in", async ({ ext }) => {
    const panel = await ext.openPanel();
    await panel.ready();
    await panel.press(panel.provider("codex"));
    const bar = panel.page.locator("#signin-text"), button = panel.page.locator("#signin-btn");
    await expect(bar).toHaveText("Sign in required.");
    await expect(button).toHaveText("Sign in");
    const options = await ext.context.newPage();
    await options.goto(ext.url("options.html"));
    const row = options.locator(".provider", { hasText: "ChatGPT" }).first();
    await expect(row).toContainText("Signed out");
    await row.getByLabel("API key").fill("sk-test-1");
    await row.getByLabel("API key").press("Enter");
    // The stub still refuses, as OpenAI does for a wrong key: the bar now talks about the key.
    await expect(bar).toHaveText("ChatGPT did not accept your API key.");
    await expect(button).toHaveText("Open Settings");
    expect(ext.nm("settings", "in").at(-1)!.msg.codexKey).toBe("sk-test-1");
    await options.reload();
    await expect(row).toContainText("Key not accepted");
    expect(await options.content()).not.toContain("sk-test-1");
    await row.getByRole("button", { name: "Remove key" }).click();
    await row.getByRole("button", { name: "Confirm" }).click();
    await expect(bar).toHaveText("Sign in required.");
    await expect(button).toHaveText("Sign in");
    expect(ext.nm("settings", "in").at(-1)!.msg.codexKey).toBeUndefined();
    expect(panel.errors).toEqual([]);
  });

  test("Gemini is told to use the key instead of the last Google sign-in", async ({ ext }) => {
    await ext.sw.evaluate(() => chrome.storage.local.set({ geminiKey: "g-own-1", lastProvider: "gemini" }));
    const panel = await ext.openPanel();
    await panel.ready();
    expect(ext.agent("authenticate").filter(r => r.provider === "gemini").map(r => r.params.methodId)).toEqual(["gemini-api-key"]);
  });
});

test.describe("the models of a service", () => {
  // The real adapter against a stand-in for OpenRouter.
  const asked: any[] = [];
  const entry = (id: string, name: string, input: string[], efforts: string[]) => ({ id, name, context_length: 1_000_000, endpoints: ["/api/v1/chat/completions"],
    architecture: { input_modalities: input, output_modalities: ["text"] }, top_provider: {}, reasoning: { supported_efforts: efforts, default_effort: efforts[0] } });
  const service = createServer((req, res) => {
    if (req.method === "GET") return void res.end(JSON.stringify({ data: [entry("d/flash", "Dee: Flash", ["text"], ["high"]), entry("q/seer", "Quill: Seer", ["text", "image"], ["max", "low"]), entry("q/plain", "Quill: Plain", ["text"], ["max", "low"])] }));
    let raw = ""; req.on("data", c => (raw += c)); req.on("end", () => {
      asked.push(JSON.parse(raw));
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      res.end(`data: ${JSON.stringify({ choices: [{ delta: { content: `from ${asked.at(-1).model}` } }] })}\n\n`);
    });
  });
  const port = 18463;
  test.beforeAll(() => new Promise<void>(r => service.listen(port, "127.0.0.1", r)));
  test.afterAll(() => { service.closeAllConnections(); service.close(); });
  const openrouter = { command: process.execPath, args: [join(ROOT, "dist/helper/src/openai-acp.js"), `http://127.0.0.1:${port}/v1/chat/completions`, "d/flash", "OPENROUTER_API_KEY", "reasoning"] };
  test.use({ setup: { flags: {}, config: { providers: { openrouter } }, sync: {}, noHost: false, args: [] } });

  test("are all in the panel's menu, and the chosen one is used and remembered", async ({ ext }) => {
    await ext.sw.evaluate(() => chrome.storage.local.set({ openrouterKey: "k", lastProvider: "openrouter", controlsCollapsed: false }));
    const panel = await ext.openPanel();
    await panel.ready();
    const model = panel.page.locator("#config-opt-model"), effort = panel.page.locator("#config-opt-effort");
    await expect(model).toHaveValue("d/flash");
    expect(await model.locator("optgroup").evaluateAll(all => all.map(g => [(g as HTMLOptGroupElement).label, ...[...g.children].map(o => o.textContent)]))).toEqual([["Dee", "Flash"], ["Quill", "Plain", "Seer"]]);
    await expect(panel.page.locator("#select-area-btn")).toBeDisabled(); // Flash takes no pictures here
    await model.selectOption("q/seer");
    await expect(effort).toHaveValue("max");
    await expect(panel.page.locator("#select-area-btn")).toBeEnabled();
    await effort.selectOption("low");
    await expect(effort).toBeEnabled();
    await expect(panel.page.locator("#controls-summary")).toHaveText("OpenRouter · Seer");
    await panel.ask("hello");
    await expect(panel.assistant.last()).toContainText("from q/seer");
    expect(asked.at(-1).reasoning).toEqual({ enabled: true, effort: "low" });
    await panel.press(panel.page.locator("#new-chat"));
    await panel.ready();
    await expect(model).toHaveValue("q/seer");
    await expect(effort).toHaveValue("low"); // a level the first model does not have
    await panel.ask("again");
    await expect(panel.assistant.last()).toContainText("from q/seer");
    expect(asked.at(-1).reasoning).toEqual({ enabled: true, effort: "low" });
    if (process.env.E2E_SHOTS) await panel.page.screenshot({ path: join(process.env.E2E_SHOTS, "models.png") });
    expect(panel.errors).toEqual([]);
  });
});
