// Feature 12: error paths - helper missing / crashing, adapter exiting, sign-in required, missing providers.
import { test, expect, knownBug, metric, pidAlive } from "../fixtures";

test.describe("helper not installed", () => {
  test.use({ setup: { flags: {}, config: {}, sync: {}, noHost: true, args: [] } });
  test("the panel says so, and a new chat connects once the helper has been installed", async ({ ext }) => {
    const panel = await ext.openPanel();
    await expect(panel.banner).toBeVisible();
    await expect(panel.banner).toContainText("Native messaging helper is not installed or failed to connect");
    await expect(panel.banner).toContainText("install-native-host.ps1 -ExtensionId " + ext.id); // the message carries the fix
    await expect(panel.attach).toBeDisabled();
    ext.installHost();
    await panel.page.locator("#banner-close").dispatchEvent("click");
    await panel.press(panel.page.locator("#new-chat")); // the next panel message reconnects
    await panel.ready();
    await expect(panel.banner).toBeHidden();
    expect((await panel.askTimed("now it works")).text).toContain("now it works");
  });
});

test("helper crash: the banner appears, and the next action starts a fresh helper", async ({ ext }) => {
  const panel = await ext.openPanel();
  await panel.ready();
  await panel.askTimed("before the crash");
  const pid = ext.helperPid()!;
  const t0 = Date.now();
  process.kill(pid, "SIGKILL");
  await expect(panel.banner).toContainText("Native messaging helper is not installed or failed to connect");
  metric("errors", "helper killed -> error banner in the panel", Date.now() - t0);
  await expect(panel.banner).toContainText("Native host has exited");
  // The old chat cannot continue (its agent is gone) but the user is not stuck: New chat reconnects.
  const t1 = Date.now();
  await panel.press(panel.page.locator("#new-chat"));
  await panel.ready();
  metric("errors", "after a crash: New chat -> new helper + session usable", Date.now() - t1);
  expect(ext.nm("helper_launch")).toHaveLength(2);
  expect(pidAlive(pid)).toBe(false);
  expect((await panel.askTimed("after the crash")).text).toContain("after the crash");
});

test("helper crash during a running turn does not leave the composer stuck in 'Stop' mode", async ({ ext }) => {
  const panel = await ext.openPanel();
  await panel.ready();
  await panel.input.fill("count #slow");
  await panel.input.press("Enter");
  await expect(panel.assistant.last()).toContainText("tick2", { timeout: 5_000 });
  process.kill(ext.helperPid()!, "SIGKILL");
  await expect(panel.banner).toBeVisible();
  // BUG panel.js:876-888: an "error" without a turn_done leaves state.running = true (Send hidden, Stop shown, aria-busy forever).
  await knownBug("panel-stuck-running-after-helper-crash", async () => {
    await expect(panel.send).toBeVisible({ timeout: 2_000 });
    await expect(panel.assistant.last()).not.toHaveAttribute("aria-busy", "true", { timeout: 500 });
  });
  await panel.press(panel.page.locator("#new-chat")); // the way out always works
  await panel.ready();
  await expect(panel.send).toBeVisible();
});

test("the adapter dies in the middle of a turn: error shown, composer usable, a new chat gets a new adapter", async ({ ext }) => {
  const panel = await ext.openPanel();
  await panel.ready();
  await panel.askTimed("warm up");
  await panel.input.fill("please #die");
  await panel.input.press("Enter");
  await expect(panel.banner).toContainText("Claude prompt failed", { timeout: 10_000 });
  await expect(panel.send).toBeVisible();
  await expect(panel.assistant.last()).not.toHaveAttribute("aria-busy", "true");
  // The chat's session is gone with its adapter: a follow-up is refused with a clear message instead of hanging.
  await panel.input.fill("still there?");
  await panel.input.press("Enter");
  await expect(panel.banner).toContainText("start a new session");
  // BUG helper.ts:154-201 / panel.js:876: prompt() for an unknown session answers with "error" only (no turn_done), and the panel
  // never leaves its running state on an error, so Send stays hidden behind Stop until the user starts a new chat.
  await knownBug("panel-stuck-running-after-prompt-to-dead-session", async () => { await expect(panel.send).toBeVisible({ timeout: 1_000 }); });
  await panel.press(panel.page.locator("#new-chat"));
  await panel.ready();
  expect(ext.agent("initialize")).toHaveLength(2);
  expect((await panel.askTimed("fresh adapter")).text).toContain("fresh adapter");
});

test("the adapter is killed while idle: the panel is told and recovers with a new chat", async ({ ext }) => {
  const panel = await ext.openPanel();
  await panel.ready();
  await panel.askTimed("hello");
  const [pid] = ext.adapterPids("claude");
  process.kill(pid, "SIGKILL");
  await expect(panel.banner).toContainText("Claude disconnected; start a new session", { timeout: 10_000 });
  await panel.press(panel.page.locator("#new-chat"));
  await panel.ready();
  expect((await panel.askTimed("again")).text).toContain("again");
});

test.describe("adapter fails while starting a session", () => {
  test.use({ setup: { flags: { claude: "delay-new=1500,exit-on-new" }, config: {}, sync: {}, noHost: false, args: [] } });
  test("the error is shown and a queued prompt goes back into the input", async ({ ext }) => {
    const panel = await ext.openPanel();
    await expect(panel.messages).toContainText("Starting session"); // (typing earlier, while "Connecting...", is a separate bug below)
    await panel.input.fill("typed early");
    await panel.input.press("Enter");
    await expect(panel.banner).toBeVisible({ timeout: 10_000 });
    await expect(panel.send).toBeVisible();
    await expect(panel.input).toHaveValue("typed early");
    expect(ext.agent("session/prompt")).toHaveLength(0);
  });
});

test.describe("sign in required", () => {
  test.use({ setup: { flags: { codex: "auth" }, config: {}, sync: {}, noHost: false, args: [] } });
  test("a signed-out provider shows the sign-in bar; Sign in opens the vendor page and the next chat works", async ({ ext }) => {
    const panel = await ext.openPanel();
    await panel.ready();
    await panel.press(panel.provider("codex"));
    await expect(panel.page.locator("#signin")).toBeVisible();
    await expect(panel.page.locator("#signin-text")).toHaveText("Sign in required.");
    await expect(panel.attach).toBeDisabled(); // no session
    // No session can start until the user signs in: Send is disabled and Enter keeps the text in the composer.
    await panel.input.fill("wait for sign-in");
    await panel.input.press("Enter");
    await expect(panel.send).toBeDisabled();
    await expect(panel.input).toHaveValue("wait for sign-in");

    const vendor = ext.context.waitForEvent("page"); // the vendor sign-in page opens in a new tab (its load is not interesting here)
    await panel.press(panel.page.locator("#signin-btn"));
    await vendor;
    expect(ext.nm("sign_in_required", "out").at(-1)!.msg.url).toBe("https://signin.example.test/auth?x=1");
    await expect(panel.provider("codex").locator(".dot")).toHaveClass(/signed_in/);

    await panel.press(panel.page.locator("#new-chat"));
    await panel.ready();
    await expect(panel.page.locator("#signin")).toBeHidden();
    expect((await panel.askTimed("signed in now")).text).toContain("echo(codex");
    expect(ext.nm("sign_in_required", "out").map(r => !!r.msg.url)).toEqual([false, true]);
  });
});

test.describe("Claude signed out", () => {
  test.use({ setup: { flags: { claude: "auth" }, config: {}, sync: {}, noHost: false, args: [] } });
  test("Claude's own login cannot be started from the panel: the message tells the user what to do", async ({ ext }) => {
    const panel = await ext.openPanel();
    await expect(panel.page.locator("#signin")).toBeVisible();
    await panel.press(panel.page.locator("#signin-btn"));
    await expect(panel.banner).toContainText("Sign in with the installed Claude Code CLI");
  });
});

for (const [id, name, fix] of [["claude", "Claude", "Sign in with the installed Claude Code CLI"], ["codex", "ChatGPT", "Press Sign in"]] as const) {
  test(`${name}'s sign-in runs out mid-chat: the panel says so, and the same chat goes on after signing in`, async ({ ext }) => {
    const panel = await ext.openPanel();
    await panel.ready();
    if (id === "codex") { await panel.press(panel.provider("codex")); await panel.ready(); }
    await panel.askTimed("first question");
    await panel.ask("#expire");
    await expect(panel.banner).toContainText(`${name} is signed out. ${fix}, then send your message again.`);
    await expect(panel.page.locator("#signin-text")).toHaveText(`Sign in required for ${name}.`);
    await expect(panel.provider(id).locator(".dot")).toHaveClass(/signed_out/);
    await expect(panel.send).toBeVisible();
    if (id === "codex") { // Claude signs in outside the panel
      const vendor = ext.context.waitForEvent("page");
      await panel.press(panel.page.locator("#signin-btn"));
      await vendor;
      await expect(panel.provider(id).locator(".dot")).toHaveClass(/signed_in/);
      await panel.over!.bringToFront(); // back from the sign-in tab, which has a chat of its own
      await expect(panel.user).toHaveCount(2);
      await panel.ready();
    }
    expect((await panel.askTimed("second question")).text).toContain("second question");
    await expect(panel.page.locator("#signin")).toBeHidden();
    await expect(panel.provider(id).locator(".dot")).toHaveClass(/signed_in/);
    expect(new Set(ext.agent("session/prompt").map(r => r.params.sessionId)).size).toBe(1); // still the same conversation
  });
}

test.describe("adapter command missing", () => {
  test.use({ setup: { flags: {}, config: { providers: { claude: { command: "/nonexistent/claude-adapter", args: [] } } }, sync: {}, noHost: false, args: [] } });
  test("a provider whose adapter is not installed is disabled and the panel starts on the next one", async ({ ext }) => {
    const panel = await ext.openPanel();
    await panel.ready();
    await expect(panel.provider("claude")).toBeDisabled();
    await expect(panel.provider("claude")).toHaveAttribute("title", "Claude: not installed");
    await expect(panel.provider("codex")).toHaveAttribute("aria-pressed", "true");
    expect((await panel.askTimed("hi")).text).toContain("echo(codex");
  });
});

test.describe("session start failed earlier", () => {
  test.use({ setup: { flags: { claude: "exit-on-new" }, config: {}, sync: {}, noHost: false, args: [] } });
  test("after the session failed to start, Send is disabled and Enter keeps the text instead of queueing it", async ({ ext }) => {
    const panel = await ext.openPanel();
    await expect(panel.banner).toBeVisible({ timeout: 10_000 });
    await panel.input.fill("sent too late");
    await panel.input.press("Enter");
    await expect(panel.send).toBeVisible();
    await expect(panel.send).toBeDisabled();
    await expect(panel.input).toHaveValue("sent too late");
  });
});

test("a prompt sent while the panel still says 'Connecting...' is not lost", async ({ ext }) => {
  const panel = await ext.openPanel();
  await expect(panel.messages).toContainText("Connecting");
  await panel.input.fill("typed in the first 100 ms");
  await panel.input.press("Enter");
  await panel.ready();
  // BUG panel.js:757-760: the first `providers` message calls newChat(), which wipes the transcript and state.queued;
  // the composer was already emptied by submit(), so the text is gone and nothing is ever sent.
  await knownBug("prompt-typed-while-connecting-is-lost", async () => {
    await expect.poll(() => ext.nm("prompt", "in").length, { timeout: 2_000 }).toBe(1);
  });
});
