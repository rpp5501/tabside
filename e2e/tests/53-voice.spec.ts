// Voice: spoken replies (speechSynthesis) and push-to-talk (SpeechRecognition).
import { test, expect, type Ext } from "../fixtures";

async function stubSpeechSynthesis(ext: Ext) {
  await ext.context.addInitScript(() => {
    if (!location.pathname.endsWith("/panel.html")) return;
    const state = ((window as any).__tts = {
      spoken: [] as { text: string; rate: number; voiceURI: string | undefined }[],
      cancelled: 0,
      hold: false,
      active: null as any,
    });
    const voices = [
      { name: "Local Voice", voiceURI: "local-1", lang: "en-US", localService: true, default: true },
      { name: "Cloud Voice", voiceURI: "cloud-1", lang: "en-US", localService: false, default: false },
    ];
    class FakeUtterance {
      text: string;
      voice: any = null;
      rate = 1;
      onend: (() => void) | null = null;
      onerror: ((e: any) => void) | null = null;
      _cancelled = false;
      constructor(text: string) { this.text = text; }
    }
    const synth = {
      speaking: false,
      getVoices: () => voices,
      addEventListener() {},
      removeEventListener() {},
      speak(u: FakeUtterance) {
        state.spoken.push({ text: u.text, rate: u.rate, voiceURI: u.voice?.voiceURI });
        synth.speaking = true;
        state.active = u;
        if (!state.hold) {
          setTimeout(() => {
            if (u._cancelled) return;
            if (state.active === u) state.active = null;
            synth.speaking = false;
            u.onend?.();
          }, 10);
        }
      },
      cancel() {
        state.cancelled++;
        synth.speaking = false;
        if (state.active) {
          state.active._cancelled = true;
          state.active = null;
        }
      },
    };
    Object.defineProperty(window, "SpeechSynthesisUtterance", { value: FakeUtterance, configurable: true, writable: true });
    Object.defineProperty(window, "speechSynthesis", { value: synth, configurable: true, writable: true });
  });
}

async function stubSpeechRecognition(ext: Ext, { mode = "local", transcript = "hello from voice" } = {}) {
  await ext.context.addInitScript(({ mode, transcript }) => {
    if (!location.pathname.endsWith("/panel.html")) return;
    const recState = ((window as any).__stt = { starts: 0, stops: 0, aborts: 0, lastProcessLocally: undefined as boolean | undefined });
    class FakeSpeechRecognition {
      lang = "en-US";
      continuous = false;
      interimResults = false;
      processLocally = false;
      onresult: ((e: any) => void) | null = null;
      onerror: ((e: any) => void) | null = null;
      onend: (() => void) | null = null;
      static async available({ processLocally }: { processLocally?: boolean } = {}) {
        if (mode === "none") return "unavailable";
        if (mode === "local") return "available";
        return processLocally ? "unavailable" : "available";
      }
      start() {
        recState.starts++;
        recState.lastProcessLocally = this.processLocally;
        setTimeout(() => {
          this.onresult?.({ results: [[{ transcript }]] });
        }, 10);
      }
      stop() {
        recState.stops++;
        this.onend?.();
      }
      abort() {
        recState.aborts++;
        this.onend?.();
      }
    }
    Object.defineProperty(window, "SpeechRecognition", { value: FakeSpeechRecognition, configurable: true, writable: true });
    Object.defineProperty(window, "webkitSpeechRecognition", { value: FakeSpeechRecognition, configurable: true, writable: true });
    Object.defineProperty(navigator, "permissions", {
      value: { query: async ({ name }: { name: string }) => ({ state: name === "microphone" ? "granted" : "prompt" }) },
      configurable: true,
    });
  }, { mode, transcript });
}

test("Read aloud speaks chunked, cleaned text with page citations, and Esc cancels it", async ({ ext }) => {
  await stubSpeechSynthesis(ext);
  const panel = await ext.openPanel();
  await panel.ready();

  await panel.askTimed("explain #md");
  await panel.askTimed("cite #cite");
  // Auto-read is off by default.
  expect(await panel.page.evaluate(() => (window as any).__tts.spoken.length)).toBe(0);

  const firstRead = panel.assistant.nth(0).getByRole("button", { name: "Read aloud" });
  await panel.press(firstRead);
  await expect.poll(() => panel.page.evaluate(() => (window as any).__tts.spoken.length)).toBeGreaterThanOrEqual(4);
  await expect(panel.assistant.nth(0).locator(".msg-read-aloud")).toHaveText("Read aloud");

  const chunks: { text: string }[] = await panel.page.evaluate(() => (window as any).__tts.spoken);
  const joined = chunks.map(c => c.text).join("\n");
  expect(joined).toContain("Heading One");
  expect(joined).toContain("code block omitted.");
  expect(joined).toContain("A link ends it.");
  expect(joined).not.toContain("const answer = 42");
  expect(joined).not.toContain("\\int");
  expect(joined).not.toContain("**");
  expect(joined).not.toContain("https://example.com/x");
  for (const c of chunks) expect(c.text.length).toBeLessThanOrEqual(200);

  // Citations [p. N] read as "page N".
  await panel.page.evaluate(() => { (window as any).__tts.spoken = []; });
  await panel.press(panel.assistant.nth(1).getByRole("button", { name: "Read aloud" }));
  await expect.poll(() => panel.page.evaluate(() => (window as any).__tts.spoken.length)).toBeGreaterThanOrEqual(1);
  const citeText = (await panel.page.evaluate(() => (window as any).__tts.spoken.map((s: any) => s.text).join(" "))) as string;
  expect(citeText).toContain("page 3");
  expect(citeText).toContain("page 4");
  expect(citeText).not.toContain("[p.");

  // Esc stops ongoing speech.
  await panel.page.evaluate(() => { (window as any).__tts.spoken = []; (window as any).__tts.hold = true; });
  await panel.press(firstRead);
  await expect(panel.assistant.nth(0).locator(".msg-read-aloud")).toHaveText("Stop reading");
  await expect.poll(() => panel.page.evaluate(() => (window as any).__tts.spoken.length)).toBe(1);
  await panel.page.bringToFront();
  await panel.page.keyboard.press("Escape");
  await expect(panel.assistant.nth(0).locator(".msg-read-aloud")).toHaveText("Read aloud");
  expect(await panel.page.evaluate(() => (window as any).__tts.cancelled)).toBeGreaterThanOrEqual(1);
  expect(await panel.page.evaluate(() => (window as any).__tts.spoken.length)).toBe(1);
  expect(panel.errors).toEqual([]);
});

test.describe("auto-read when enabled in Options", () => {
  test.use({ setup: { flags: {}, config: {}, sync: { readAloud: true, voiceURI: "cloud-1", voiceRate: 1.5 }, noHost: false, args: [] } });

  test("finished replies are read automatically using the chosen voice and rate", async ({ ext }) => {
    await stubSpeechSynthesis(ext);
    const panel = await ext.openPanel();
    await panel.ready();

    await panel.askTimed("say hello");
    await expect.poll(() => panel.page.evaluate(() => (window as any).__tts.spoken.length)).toBeGreaterThan(0);
    const spoken = await panel.page.evaluate(() => (window as any).__tts.spoken);
    expect(spoken[0].voiceURI).toBe("cloud-1");
    expect(spoken[0].rate).toBe(1.5);
    expect(panel.errors).toEqual([]);
  });
});

test("push-to-talk fills the input without sending unless Send after speaking is on", async ({ ext }) => {
  await stubSpeechRecognition(ext, { mode: "local", transcript: "draft voice prompt" });
  const panel = await ext.openPanel();
  await panel.ready();

  const mic = panel.page.locator("#mic-btn");
  await expect(mic).toBeVisible();
  await expect(mic).toHaveAttribute("aria-pressed", "false");

  // Hold mic button -> shows listening state & interim text -> release fills input without sending.
  await mic.dispatchEvent("pointerdown", { button: 0 });
  await expect(mic).toHaveAttribute("aria-pressed", "true");
  await expect(panel.page.locator("#voice-status")).toBeVisible();
  await expect(panel.page.locator("#voice-interim")).toHaveText("draft voice prompt");
  await mic.dispatchEvent("pointerup");
  await expect(mic).toHaveAttribute("aria-pressed", "false");
  await expect(panel.input).toHaveValue("draft voice prompt");
  await panel.page.waitForTimeout(150);
  expect(ext.prompts()).toHaveLength(0);

  // Enable Send after speaking and use Alt+Space hold shortcut.
  await ext.sw.evaluate(() => chrome.storage.sync.set({ sendAfterSpeaking: true }));
  await panel.input.fill("");
  await panel.page.bringToFront();
  await panel.page.keyboard.down("Alt");
  await panel.page.keyboard.down("Space");
  await expect(mic).toHaveAttribute("aria-pressed", "true");
  await expect(panel.page.locator("#voice-interim")).toHaveText("draft voice prompt");
  await panel.page.keyboard.up("Space");
  await panel.page.keyboard.up("Alt");

  await expect.poll(() => ext.prompts().length).toBe(1);
  expect(await panel.answer()).toContain("draft voice prompt");
  expect(panel.errors).toEqual([]);
});

test("cloud recognition asks consent once and remembers it in settings", async ({ ext }) => {
  await stubSpeechRecognition(ext, { mode: "cloud", transcript: "cloud transcript" });
  const panel = await ext.openPanel();
  await panel.ready();

  const mic = panel.page.locator("#mic-btn");
  const consent = panel.page.locator("#voice-consent");
  await expect(mic).toBeVisible();

  await mic.dispatchEvent("pointerdown", { button: 0 });
  await expect(consent).toBeVisible();
  await expect(consent).toContainText("Google");
  expect(await panel.page.evaluate(() => (window as any).__stt.starts)).toBe(0);

  await panel.press(panel.page.locator("#voice-consent-allow"));
  await expect(consent).toBeHidden();
  expect(await ext.sw.evaluate(() => chrome.storage.sync.get("cloudSpeechConsent"))).toEqual({ cloudSpeechConsent: true });

  await mic.dispatchEvent("pointerdown", { button: 0 });
  await expect(panel.page.locator("#voice-interim")).toHaveText("cloud transcript");
  await mic.dispatchEvent("pointerup");
  await expect(panel.input).toHaveValue("cloud transcript");
  expect(await panel.page.evaluate(() => (window as any).__stt.lastProcessLocally)).toBe(false);
  expect(panel.errors).toEqual([]);
});

test("mic button is hidden when speech recognition is unavailable", async ({ ext }) => {
  await ext.context.addInitScript(() => {
    if (!location.pathname.endsWith("/panel.html")) return;
    Object.defineProperty(window, "SpeechRecognition", { value: undefined, configurable: true, writable: true });
    Object.defineProperty(window, "webkitSpeechRecognition", { value: undefined, configurable: true, writable: true });
  });
  const panel = await ext.openPanel();
  await panel.ready();

  await expect(panel.page.locator("#mic-btn")).toBeHidden();
  expect(panel.errors).toEqual([]);
});
