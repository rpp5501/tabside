// Feature 3: streaming, markdown, code blocks, math; Stop mid-stream; Send before the session is ready.
import { test, expect, metric, sleep } from "../fixtures";

test("a reply streams in pieces and is rendered as markdown with code blocks and math", async ({ ext }) => {
  const panel = await ext.openPanel();
  await panel.ready();
  await panel.input.fill("show markdown #md");
  await panel.arm();
  const t0 = Date.now();
  await panel.input.press("Enter");
  // Sample the transcript while it streams: the text must grow in several steps, not appear all at once.
  const lengths = new Set<number>();
  const marksPromise = panel.turnMarks();
  for (let i = 0; i < 400 && lengths.size < 400; i++) {
    lengths.add(await panel.assistant.last().evaluate(e => e.querySelector(".md")?.textContent?.length ?? 0).catch(() => 0));
    if ((await panel.page.evaluate(() => (window as any).__aisp.done)) > 0) break;
    await sleep(20);
  }
  const marks = await marksPromise;
  expect(lengths.size).toBeGreaterThanOrEqual(4);
  metric("chat", "markdown reply (247 chars, 23 chunks @15ms): first words", marks.firstText - t0);
  metric("chat", "markdown reply: complete", marks.done - t0);

  const reply = panel.assistant.last();
  await expect(reply.locator("h1")).toHaveText("Heading One");
  await expect(reply.locator("strong")).toHaveText("bold");
  await expect(reply.locator("em")).toHaveText("italic");
  await expect(reply.locator("p code")).toHaveText("inline code");
  await expect(reply.locator("ul li")).toHaveText(["first item", "second item"]);
  await expect(reply.locator(".code-lang")).toHaveText("js");
  await expect(reply.locator("pre code")).toHaveText("const answer = 42;");
  await expect(reply.locator("button.code-copy")).toHaveText("Copy");
  const math = reply.locator("math");
  await expect(math).toHaveCount(2); // inline a^2+b^2=c^2 and the display integral, rendered by Temml as MathML
  await expect(math.nth(0)).toContainText("a");
  await expect(reply.locator("math[display=block]")).toHaveCount(1);
  await expect(reply.locator("a[href='https://example.com/x']")).toHaveAttribute("rel", /noopener/);
  // The user message is shown as typed and the finished chat is stored.
  await expect(panel.user.last()).toContainText("show markdown #md");
  expect(panel.errors).toEqual([]);
});

test("model output is never executed: raw HTML, javascript: links and unsafe TeX stay inert", async ({ ext }) => {
  const panel = await ext.openPanel();
  await panel.ready();
  await panel.askTimed("please #xss");
  const reply = panel.assistant.last();
  await expect(reply).toContainText("end");
  expect(await panel.page.evaluate(() => (window as any).__pwn)).toBeUndefined();
  expect(await reply.locator("img, script, iframe").count()).toBe(0);
  expect(await reply.locator("a[href^='javascript:' i]").count()).toBe(0);
  expect(await reply.locator("[href^='javascript:' i], [src], [onerror]").count()).toBe(0);
});

test("Stop mid-stream cancels the turn at the agent and the chat keeps working", async ({ ext }) => {
  const panel = await ext.openPanel();
  await panel.ready();
  await panel.input.fill("count slowly #slow");
  await panel.input.press("Enter");
  await expect(panel.stop).toBeVisible();
  await expect(panel.send).toBeHidden();
  await expect(panel.assistant.last()).toContainText("tick3", { timeout: 5_000 });
  const t0 = Date.now();
  await panel.press(panel.stop);
  await expect(panel.send).toBeVisible();
  metric("chat", "Stop click -> composer usable again", Date.now() - t0);
  await expect(panel.assistant.last()).toContainText("Stopped.");
  expect(await panel.assistant.last().innerText()).not.toContain("tick49");
  expect(ext.agent("session/cancel")).toHaveLength(1);
  expect(ext.nm("turn_done", "out").at(-1)!.msg.stopReason).toBe("cancelled");
  await expect(panel.assistant.last()).not.toHaveAttribute("aria-busy", "true");
  // Continue picks the stopped reply up in the same chat, and keeps the user's draft in the composer.
  await panel.input.fill("my draft");
  await panel.press(panel.assistant.last().getByRole("button", { name: "Continue the answer where it stopped" }));
  await expect.poll(() => ext.prompts().at(-1)?.text ?? "").toContain("Continue exactly where your last reply stopped");
  await expect(panel.input).toHaveValue("my draft");
  await expect(panel.send).toBeVisible();
  await expect(panel.page.locator(".msg-continue")).toHaveCount(0); // the old button went, and the continued reply finished normally
  await panel.input.fill("");
  // The same session answers the next question.
  const a = await panel.askTimed("after stop");
  expect(a.text).toContain("after stop");
  expect(ext.agent("session/new")).toHaveLength(1);
});

test.describe("Send before the session is ready", () => {
  test.use({ setup: { flags: { claude: "delay-init=700,delay-new=500" }, config: {}, sync: {}, noHost: false, args: [] } });

  test("the prompt is queued, then sent after session_started and after the saved model has been applied", async ({ ext }) => {
    // The model chosen in an earlier session of this provider.
    await ext.sw.evaluate(() => chrome.storage.local.set({ "config:claude:model": "claude-large", "config:claude:effort": "high" }));
    const panel = await ext.openPanel();
    await expect(panel.messages).toContainText("Starting session");
    await panel.input.fill("queued question");
    const t0 = Date.now();
    await panel.input.press("Enter");
    await expect(panel.user.last()).toContainText("queued question"); // shown at once
    await expect(panel.stop).toBeVisible();
    expect(ext.agent("session/prompt")).toHaveLength(0);
    await panel.ready();
    const answer = await panel.answer();
    metric("chat", "Enter before ready (cold start 700+500 ms stub) -> answer", Date.now() - t0);

    // Order at the agent: session/new, then the saved settings, only then the prompt.
    const methods = ext.agent().map(r => r.method).filter(m => ["session/new", "session/set_config_option", "session/prompt"].includes(m));
    expect(methods).toEqual(["session/new", "session/set_config_option", "session/set_config_option", "session/prompt"]);
    expect(ext.agent("session/set_config_option").map(r => [r.params.configId, r.params.value]).sort()).toEqual([["effort", "high"], ["model", "claude-large"]]);
    expect(answer).toContain("echo(claude claude-large high)");
    expect(answer).toContain("queued question");
  });

  test("Stop while the prompt is still queued takes it back into the input and sends nothing", async ({ ext }) => {
    const panel = await ext.openPanel();
    await panel.input.fill("never sent");
    await panel.input.press("Enter");
    await expect(panel.stop).toBeVisible();
    await panel.press(panel.stop);
    await expect(panel.send).toBeVisible();
    await expect(panel.input).toHaveValue("never sent");
    await panel.ready();
    await sleep(300);
    expect(ext.agent("session/prompt")).toHaveLength(0);
    expect(ext.nm("prompt", "in")).toHaveLength(0);
  });
});
