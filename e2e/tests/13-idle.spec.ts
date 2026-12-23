// Feature 13: idle suspend / resume (config idleSeconds ~ 2) and how prewarm-on-typing hides the wake-up.
import { test, expect, metric, pidAlive } from "../fixtures";

const IDLE = { idleSeconds: 2 };

test.describe("idle adapter", () => {
  test.use({ setup: { flags: {}, config: IDLE, sync: {}, noHost: false, args: [] } });

  test("the adapter exits after the idle time; the next prompt wakes the same session", async ({ ext }) => {
    const panel = await ext.openPanel();
    await panel.ready();
    await panel.askTimed("before idle");
    const [first] = ext.adapterPids("claude");
    const idleStart = Date.now();
    await ext.until("adapter idle exit", () => !pidAlive(first), 10_000);
    metric("idle", "adapter exit after last activity (idleSeconds=2)", Date.now() - idleStart);
    expect(ext.helperPid()).toBeTruthy(); // only the adapter went away, the helper stays
    await expect(panel.banner).toBeHidden(); // the panel is not bothered
    expect(ext.nm("error", "out")).toHaveLength(0);

    const remote = ext.nm("session_started", "out")[0].msg.remoteSessionId;
    const a = await panel.askTimed("after idle");
    metric("idle", "prompt after idle without typing first: first words", a.first);
    metric("idle", "prompt after idle without typing first: answer complete", a.done);
    expect(a.text).toContain("after idle");
    expect(ext.agent("initialize")).toHaveLength(2); // a new adapter process
    expect(ext.agent("session/resume").map(r => r.params.sessionId)).toEqual([remote]); // same session, resumed not recreated
    expect(ext.agent("session/new")).toHaveLength(1);
    expect(ext.agent("session/prompt").at(-1)!.params.sessionId).toBe(remote);
    expect(ext.timing(/claude wake suspended session \d+ms/)).toHaveLength(1);
    metric("idle", "helper timing.log: wake suspended session", ext.timingMs(/wake suspended session (\d+)ms/)!);
  });

  test("a model change on a suspended session wakes it first and keeps the choice", async ({ ext }) => {
    const panel = await ext.openPanel();
    await panel.ready();
    const [pid] = ext.adapterPids("claude");
    await ext.until("adapter idle exit", () => !pidAlive(pid), 10_000);
    await panel.page.locator("#config-opt-model").evaluate((el: HTMLSelectElement) => { el.value = "claude-large"; el.dispatchEvent(new Event("change")); });
    await expect(panel.page.locator("#config-opt-model")).toHaveValue("claude-large");
    await expect(panel.page.locator("#config-opt-model")).toBeEnabled();
    expect((await panel.askTimed("which?")).text).toContain("claude-large");
    expect(ext.agent("session/resume")).toHaveLength(0); // the chat was still empty: a fresh session, with the choice kept
    expect(ext.agent("session/new")).toHaveLength(2);
  });

  test("a turn in progress is never suspended, even if it outlasts the idle time", async ({ ext }) => {
    const panel = await ext.openPanel();
    await panel.ready();
    const [pid] = ext.adapterPids("claude");
    await panel.input.fill("long #slow"); // ~5 s of output, idle limit 2 s
    await panel.input.press("Enter");
    await expect(panel.assistant.last()).toContainText("tick45", { timeout: 15_000 });
    expect(pidAlive(pid)).toBe(true);
    expect(ext.agent("initialize")).toHaveLength(1);
    await expect(panel.assistant.last()).not.toHaveAttribute("aria-busy", "true");
  });

  test("Gemini's resumable adapter exits when idle and wakes the same conversation", async ({ ext }) => {
    const panel = await ext.openPanel();
    await panel.ready();
    await panel.press(panel.provider("gemini"));
    await panel.ready();
    await panel.askTimed("first Gemini question"); // an empty chat would get a fresh session instead
    const [pid] = ext.adapterPids("gemini");
    expect(pid).toBeGreaterThan(0);
    const remote = ext.nm("session_started", "out").filter(r => r.msg.provider === "gemini").at(-1)!.msg.remoteSessionId;
    expect(remote).toBeTruthy();
    await ext.until("resumable Gemini adapter idle exit", () => !pidAlive(pid), 10_000);
    expect((await panel.askTimed("wake the same Gemini conversation")).text).toContain("wake the same Gemini conversation");
    expect(ext.agent("session/new").filter(r => r.provider === "gemini")).toHaveLength(1);
    expect(ext.agent("session/resume").filter(r => r.provider === "gemini").map(r => r.params.sessionId)).toEqual([remote]);
  });
});

test.describe("prewarm hides the wake-up", () => {
  // Waking costs ~1.4 s here (adapter start 700 ms + session/resume 700 ms), like a slow real adapter.
  test.use({ setup: { flags: { claude: "delay-init=700,delay-resume=700" }, config: IDLE, sync: {}, noHost: false, args: [] } });

  test("first-words time with typing first (prewarm) versus sending straight away", async ({ ext }) => {
    test.setTimeout(90_000);
    const panel = await ext.openPanel();
    await panel.ready(30_000);

    const idleChat = async () => {
      await panel.press(panel.page.locator("#new-chat")); // resets the panel's 15 s prewarm throttle
      await panel.ready();
      // Something to resume, sent without a typing event: that would use up the throttle.
      await panel.input.evaluate((el: HTMLTextAreaElement) => { el.value = "first question"; });
      await panel.arm();
      await panel.input.press("Enter");
      await panel.turnMarks();
      const pids = ext.adapterPids("claude");
      await ext.until("adapter idle exit", () => ext.adapterPids("claude").every(p => !pidAlive(p)) || pids.length === 0, 15_000);
    };

    // A: no typing event before Enter (text set silently, as if pasted by a script): the wake-up is on the critical path.
    await idleChat();
    await panel.input.evaluate((el: HTMLTextAreaElement) => { el.value = "straight away"; });
    await panel.arm();
    const tA = Date.now();
    await panel.input.press("Enter");
    const a = await panel.turnMarks();
    const withoutTyping = a.firstText - tA;

    // B: the user types, and takes 1.6 s to finish the message: typing woke the session in the background.
    await idleChat();
    const wakesBefore = ext.agent("session/resume").length;
    await panel.input.pressSequentially("typed first", { delay: 20 });
    await ext.until("prewarm resume", () => ext.agent("session/resume").length > wakesBefore, 5_000);
    await panel.page.waitForTimeout(1_600);
    await panel.arm();
    const tB = Date.now();
    await panel.input.press("Enter");
    const b = await panel.turnMarks();
    const withTyping = b.firstText - tB;

    metric("idle", "first words after idle, sent without typing first (wake on the critical path)", withoutTyping);
    metric("idle", "first words after idle, user typed first (prewarm finished while typing)", withTyping);
    expect(ext.nm("prewarm", "in").some(r => r.msg.sessionId)).toBe(true);
    expect(withoutTyping).toBeGreaterThan(1_200); // 700 + 700 stub delays
    expect(withTyping).toBeLessThan(500);
    expect(withTyping).toBeLessThan(withoutTyping / 2);
    expect(panel.errors).toEqual([]);
  });
});
