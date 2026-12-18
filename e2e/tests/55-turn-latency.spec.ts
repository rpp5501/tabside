// Synthetic Send-to-visible turn-latency benchmark with LOCAL STUB providers only.
// Measures startup/readiness separately, then 5 normal prompts in the SAME CHAT:
// - Gemini stub after switching through the UI from default Claude
// - Default Claude stub control in a separate fresh-context test
//
// In-page timing uses performance.now() exclusively (same browser clock for every mark):
//   Send event (capturing Enter / submit / Send click)
//     -> first nonempty rendered assistant .md text (excluding thinking/tool/status/notice)
//     -> next requestAnimationFrame as paint proxy (bounded fallback when background/headless rAF stalls)
//     -> turn completion (#send unhidden after running)
//
// Emits scalar-only durations via metric() and one compact JSON line per test:
// no prompt/response content, URLs, session/chat ids, or screenshots.
import { test, expect, metric, PROVIDER_LABEL, REAL, type Ext, type Panel, type ProviderId } from "../fixtures";

const DEADLINE = 15_000;
const RAF_FALLBACK_MS = 250;
const VISIBILITY_WAIT_MS = 2_000;

// Five normal prompts with no stub command triggers (#slow, #md, #mcp, /watch, etc.).
const PROMPTS = [
  "Summarize what a browser side panel does in one sentence.",
  "List two benefits of keeping context within the same chat.",
  "Contrast a first turn with a follow-up turn briefly.",
  "Name three signals used to measure perceived UI latency.",
  "Give a concise one-line wrap-up.",
] as const;

type PaintMode = "pending" | "raf" | "hidden_fallback" | "timeout_fallback";
type StartupKind = "open" | "switch";

interface StartupMarks {
  kind: StartupKind;
  startPerf: number;
  readyPerf: number;
  disabledSeen: boolean;
  loaded: boolean;
  provider: string;
}

interface TurnMarks {
  armed: boolean;
  sendPerf: number;
  sendEvent: "" | "enter" | "submit" | "click";
  firstAnswerPerf: number;
  paintPerf: number;
  paintMode: PaintMode;
  paintSettled: boolean;
  donePerf: number;
  sawRunning: boolean;
  sawNonAnswerBeforeAnswer: boolean;
  visibilityAtArm: string;
  visibilityAtAnswer: string;
  oldAssistants: WeakSet<Element>;
}

interface BenchState {
  startup: StartupMarks;
  turn: TurnMarks;
  turnToken: number;
  rafTimer: number;
  armTurn: () => void;
}

type BenchWindow = Window & { __turnLatency: BenchState };

interface TurnResult {
  turn: number;
  phase: "first" | "followup";
  sendEvent: "enter" | "submit" | "click";
  firstAnswerMs: number;
  paintProxyMs: number | null;
  paintAfterFirstMs: number | null;
  paintMode: Exclude<PaintMode, "pending">;
  doneMs: number;
  visibility: string;
}

const round1 = (value: number) => Math.round(value * 10) / 10;

function median(values: number[]): number | null {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 0) {
    return round1((sorted[mid - 1] + sorted[mid]) / 2);
  }
  return round1(sorted[mid]);
}

function assertNonNegativeFinite(label: string, value: number) {
  expect(Number.isFinite(value), `${label} must be finite`).toBe(true);
  expect(value, `${label} must be >= 0`).toBeGreaterThanOrEqual(0);
}

async function installMarks(ext: Ext) {
  await ext.context.addInitScript(({ labels, rafFallbackMs }) => {
    if (!location.pathname.endsWith("/panel.html")) return;

    const NON_ANSWER_SELECTOR = "details.thinking, .thinking, .tool, [role='status'], .notice, .perm, .note, .msg-actions";
    const hasNonEmptyAnswer = (msgEl: Element): boolean => {
      for (const md of msgEl.querySelectorAll(".md")) {
        if (md.closest(NON_ANSWER_SELECTOR)) continue;
        if ((md.textContent ?? "").trim().length > 0) return true;
      }
      return false;
    };
    const hasNonAnswerContent = (msgEl: Element): boolean =>
      Boolean(msgEl.querySelector("details.thinking, .thinking, .tool, [role='status']"));

    const makeTurn = (): TurnMarks => ({
      armed: false,
      sendPerf: 0,
      sendEvent: "",
      firstAnswerPerf: 0,
      paintPerf: 0,
      paintMode: "pending",
      paintSettled: false,
      donePerf: 0,
      sawRunning: false,
      sawNonAnswerBeforeAnswer: false,
      visibilityAtArm: document.visibilityState,
      visibilityAtAnswer: "",
      oldAssistants: new WeakSet<Element>(),
    });

    const bench: BenchState = {
      startup: {
        kind: "open",
        startPerf: performance.now(),
        readyPerf: 0,
        disabledSeen: false,
        loaded: false,
        provider: "",
      },
      turn: makeTurn(),
      turnToken: 0,
      rafTimer: 0,
      armTurn() {
        bench.turnToken += 1;
        if (bench.rafTimer) {
          clearTimeout(bench.rafTimer);
          bench.rafTimer = 0;
        }
        const next = makeTurn();
        next.armed = true;
        next.oldAssistants = new WeakSet(document.querySelectorAll("#messages .msg.assistant"));
        bench.turn = next;
      },
    };
    (window as unknown as BenchWindow).__turnLatency = bench;

    const checkStartup = () => {
      const s = bench.startup;
      const attach = document.getElementById("attach-btn") as HTMLButtonElement | null;
      if (attach?.disabled) s.disabledSeen = true;
      const input = document.getElementById("input") as HTMLTextAreaElement | null;
      const selected = document.querySelector('#providers button[aria-pressed="true"]');
      // Ignore the HTML's initially enabled button: panel.js must gate the session first.
      if (!s.loaded || !s.disabledSeen || s.readyPerf || !attach || attach.disabled || !input || input.disabled || input.readOnly || !selected) return;
      s.provider = Object.keys(labels).find(id => selected.textContent?.includes(labels[id])) ?? "";
      s.readyPerf = performance.now();
    };

    const schedulePaintProxy = (turn: TurnMarks) => {
      const token = bench.turnToken;
      const fallbackTimer = window.setTimeout(() => {
        if (token !== bench.turnToken || turn.paintSettled) return;
        bench.rafTimer = 0;
        turn.paintMode = turn.visibilityAtAnswer === "hidden" ? "hidden_fallback" : "timeout_fallback";
        turn.paintSettled = true;
      }, rafFallbackMs);
      bench.rafTimer = fallbackTimer;
      requestAnimationFrame(() => {
        if (token !== bench.turnToken || turn.paintSettled) return;
        clearTimeout(fallbackTimer);
        bench.rafTimer = 0;
        turn.paintPerf = performance.now();
        turn.paintMode = "raf";
        turn.paintSettled = true;
      });
    };

    const checkTurn = () => {
      const t = bench.turn;
      if (!t.armed || !t.sendPerf) return;
      const sendBtn = document.getElementById("send") as HTMLButtonElement | null;
      if (sendBtn?.hidden) t.sawRunning = true;

      for (const msgEl of document.querySelectorAll("#messages .msg.assistant")) {
        if (t.oldAssistants.has(msgEl)) continue;
        if (!t.firstAnswerPerf) {
          if (hasNonEmptyAnswer(msgEl)) {
            t.firstAnswerPerf = performance.now();
            t.visibilityAtAnswer = document.visibilityState;
            schedulePaintProxy(t);
          } else if (hasNonAnswerContent(msgEl)) {
            t.sawNonAnswerBeforeAnswer = true;
          }
        }
      }

      if (!t.donePerf && t.sawRunning && sendBtn && !sendBtn.hidden) {
        t.donePerf = performance.now();
      }
    };

    new MutationObserver(checkStartup).observe(document, { subtree: true, childList: true, attributes: true });

    // Capture provider button click before panel.js handles it (no hover/focus prewarm with dispatchEvent).
    document.addEventListener("click", event => {
      if (!(event.target instanceof Element) || !event.target.closest("#providers button")) return;
      bench.startup = {
        kind: "switch",
        startPerf: performance.now(),
        readyPerf: 0,
        disabledSeen: false,
        loaded: bench.startup.loaded,
        provider: "",
      };
    }, true);

    document.addEventListener("DOMContentLoaded", () => {
      bench.startup.loaded = true;
      checkStartup();

      const input = document.getElementById("input");
      const composer = document.getElementById("composer");
      const sendBtn = document.getElementById("send");
      const messages = document.getElementById("messages");

      const stampSend = (kind: "enter" | "submit" | "click") => {
        const t = bench.turn;
        if (!t.armed || t.sendPerf) return;
        t.sendPerf = performance.now();
        t.sendEvent = kind;
      };

      input?.addEventListener("keydown", event => {
        const ke = event as KeyboardEvent;
        if (ke.key === "Enter" && !ke.shiftKey && !ke.isComposing && ke.keyCode !== 229) stampSend("enter");
      }, true);
      composer?.addEventListener("submit", () => stampSend("submit"), true);
      sendBtn?.addEventListener("click", () => stampSend("click"), true);

      if (messages) {
        new MutationObserver(checkTurn).observe(messages, {
          subtree: true,
          childList: true,
          characterData: true,
          attributes: true,
          attributeFilter: ["aria-busy", "class"],
        });
      }
      if (sendBtn) {
        new MutationObserver(checkTurn).observe(sendBtn, {
          attributes: true,
          attributeFilter: ["hidden"],
        });
      }
    }, { once: true });
  }, { labels: PROVIDER_LABEL as Record<string, string>, rafFallbackMs: RAF_FALLBACK_MS });
}

async function waitStartupReady(panel: Panel, provider: ProviderId, kind: StartupKind): Promise<number> {
  await panel.page.waitForFunction(({ provider, kind }) => {
    const s = (window as unknown as BenchWindow).__turnLatency?.startup;
    return s?.kind === kind && s.provider === provider && s.readyPerf > 0;
  }, { provider, kind }, { polling: 10, timeout: DEADLINE });
  await panel.ready(DEADLINE);
  await expect(panel.provider(provider)).toHaveAttribute("aria-pressed", "true");
  await expect(panel.input).toBeEditable();
  await expect(panel.banner).toBeHidden();
  expect(panel.errors).toEqual([]);
  const duration = await panel.page.evaluate(() => {
    const s = (window as unknown as BenchWindow).__turnLatency.startup;
    return s.readyPerf - s.startPerf;
  });
  assertNonNegativeFinite(`${kind}/${provider} readiness`, duration);
  return duration;
}

async function waitAlphaChip(panel: Panel) {
  await expect(panel.chips).toHaveCount(1);
  await expect(panel.chips.first()).toContainText("Alpha Page");
}

async function activatePanelForRaf(panel: Panel, provider: ProviderId): Promise<string> {
  // Bring panel.html to front AFTER session & Alpha chip are established:
  // panel.js tabActivated() ignores extension pages, so Alpha stays attached,
  // while document.visibilityState becomes "visible" so rAF runs normally instead
  // of being throttled to ~1 Hz in a background tab.
  await panel.page.bringToFront();
  await panel.page.waitForFunction(() => document.visibilityState === "visible", undefined, { timeout: VISIBILITY_WAIT_MS }).catch(() => {});
  await panel.ready(DEADLINE);
  await expect(panel.provider(provider)).toHaveAttribute("aria-pressed", "true");
  await waitAlphaChip(panel);
  return panel.page.evaluate(() => document.visibilityState);
}

async function lastAnswerText(panel: Panel): Promise<string> {
  return panel.page.evaluate(() => {
    const msg = [...document.querySelectorAll("#messages .msg.assistant")].at(-1);
    if (!msg) return "";
    return [...msg.querySelectorAll(".md")]
      .filter(md => !md.closest("details.thinking, .thinking, .tool, [role='status'], .notice, .perm, .note, .msg-actions"))
      .map(md => md.textContent ?? "")
      .join("")
      .trim();
  });
}

async function runFiveTurns(ext: Ext, panel: Panel, provider: ProviderId, group: string): Promise<TurnResult[]> {
  const results: TurnResult[] = [];
  let chatKey: string | null = null;
  const promptCountBefore = ext.agent("session/prompt").length;
  const sessionsBefore = ext.nm("session_started", "out").length;

  for (let i = 0; i < PROMPTS.length; i++) {
    const turn = i + 1;
    const phase: "first" | "followup" = turn === 1 ? "first" : "followup";
    const promptText = PROMPTS[i];

    await expect(panel.send).toBeVisible();
    await expect(panel.input).toBeEditable();
    await expect(panel.page.locator("#mentions")).toBeHidden();
    await panel.input.fill(promptText);
    await expect(panel.send).toBeEnabled();

    await panel.page.evaluate(() => (window as unknown as BenchWindow).__turnLatency.armTurn());
    await panel.input.press("Enter");

    await panel.page.waitForFunction(() => {
      const t = (window as unknown as BenchWindow).__turnLatency?.turn;
      return Boolean(t && t.sendPerf > 0 && t.donePerf > 0 && (t.paintSettled || !t.firstAnswerPerf));
    }, undefined, { polling: 10, timeout: DEADLINE });

    const snap = await panel.page.evaluate(() => {
      const t = (window as unknown as BenchWindow).__turnLatency.turn;
      return {
        sendPerf: t.sendPerf,
        sendEvent: t.sendEvent,
        firstAnswerPerf: t.firstAnswerPerf,
        paintPerf: t.paintPerf,
        paintMode: t.paintMode,
        donePerf: t.donePerf,
        visibility: t.visibilityAtAnswer || t.visibilityAtArm,
      };
    });

    expect(snap.sendEvent, `turn ${turn} send event captured`).toBe("enter");
    expect(snap.firstAnswerPerf, `turn ${turn} rendered nonempty assistant answer`).toBeGreaterThan(0);
    expect(snap.paintMode, `turn ${turn} paint proxy settled`).not.toBe("pending");

    const firstAnswerMs = snap.firstAnswerPerf - snap.sendPerf;
    const doneMs = snap.donePerf - snap.sendPerf;
    const paintProxyMs = snap.paintMode === "raf" ? snap.paintPerf - snap.sendPerf : null;
    const paintAfterFirstMs = snap.paintMode === "raf" ? snap.paintPerf - snap.firstAnswerPerf : null;

    assertNonNegativeFinite(`turn ${turn} send->first-answer`, firstAnswerMs);
    assertNonNegativeFinite(`turn ${turn} send->done`, doneMs);
    expect(doneMs, `turn ${turn} completion >= first answer`).toBeGreaterThanOrEqual(firstAnswerMs);
    if (paintProxyMs !== null && paintAfterFirstMs !== null) {
      assertNonNegativeFinite(`turn ${turn} send->paint-proxy`, paintProxyMs);
      assertNonNegativeFinite(`turn ${turn} first-answer->paint-raf`, paintAfterFirstMs);
      expect(paintProxyMs, `turn ${turn} paint proxy >= first answer`).toBeGreaterThanOrEqual(firstAnswerMs);
    }

    await expect(panel.user).toHaveCount(turn);
    await expect(panel.assistant).toHaveCount(turn);
    await expect(panel.assistant.last()).not.toHaveAttribute("aria-busy");
    await expect(panel.banner).toBeHidden();
    expect(panel.errors).toEqual([]);

    const answer = await lastAnswerText(panel);
    expect(answer.length, `turn ${turn} answer text is nonempty`).toBeGreaterThan(0);
    expect(answer, `turn ${turn} excludes thinking/tool prefix`).not.toMatch(/^(thinking|Read page)/);
    expect(answer, `turn ${turn} stub provider prefix`).toContain(`echo(${provider} ${provider}-small low):`);
    expect(answer, `turn ${turn} echoes prompt`).toContain(promptText);
    expect(answer, `turn ${turn} completed stub reply`).toContain("[done]");

    const currentChatKey = await panel.page.evaluate(() => localStorage.getItem("openChat"));
    expect(currentChatKey, `turn ${turn} chat persisted`).toBeTruthy();
    if (chatKey === null) chatKey = currentChatKey;
    else expect(currentChatKey, `turn ${turn} stayed in the same chat`).toBe(chatKey);

    metric(group, `t${turn} ${phase} send->first-answer`, firstAnswerMs);
    if (paintProxyMs !== null && paintAfterFirstMs !== null) {
      metric(group, `t${turn} ${phase} send->paint-proxy`, paintProxyMs);
      metric(group, `t${turn} ${phase} first-answer->paint-raf`, paintAfterFirstMs);
    }
    metric(group, `t${turn} ${phase} send->done`, doneMs);
    metric(group, `t${turn} ${phase} raf-fallback`, snap.paintMode === "raf" ? 0 : 1, "count");

    results.push({
      turn,
      phase,
      sendEvent: snap.sendEvent as TurnResult["sendEvent"],
      firstAnswerMs: round1(firstAnswerMs),
      paintProxyMs: paintProxyMs === null ? null : round1(paintProxyMs),
      paintAfterFirstMs: paintAfterFirstMs === null ? null : round1(paintAfterFirstMs),
      paintMode: snap.paintMode as TurnResult["paintMode"],
      doneMs: round1(doneMs),
      visibility: snap.visibility,
    });
  }

  // Verify all 5 turns stayed on the same provider session with no extra session starts.
  expect(ext.nm("session_started", "out"), "no extra sessions started during turns").toHaveLength(sessionsBefore);
  const prompts = ext.agent("session/prompt").slice(promptCountBefore);
  expect(prompts, "exactly 5 prompts reached the stub agent").toHaveLength(PROMPTS.length);
  expect(prompts.every(r => r.provider === provider), `all prompts handled by ${provider}`).toBe(true);
  expect(new Set(prompts.map(r => r.params.sessionId)).size, "all 5 prompts reused one session").toBe(1);
  for (let i = 0; i < PROMPTS.length; i++) {
    const delivered = prompts[i].params.prompt.filter((b: any) => b.type === "text").map((b: any) => b.text).join("\n");
    expect(delivered, `stub received prompt ${i + 1}`).toContain(PROMPTS[i]);
  }

  return results;
}

function reportSummary(
  scenario: string,
  provider: ProviderId,
  group: string,
  startup: { defaultOpenMs: number; uiSwitchMs?: number },
  visibilityBeforeTurns: string,
  turns: TurnResult[],
) {
  const first = turns[0];
  const followups = turns.slice(1);
  const rafHits = turns.filter(t => t.paintMode === "raf").length;
  const rafFallbacks = turns.length - rafHits;
  const followupFirstMedian = median(followups.map(t => t.firstAnswerMs));
  const followupPaintMedian = median(followups.map(t => t.paintProxyMs).filter((v): v is number => v !== null));
  const followupDoneMedian = median(followups.map(t => t.doneMs));

  metric(group, "first send->first-answer", first.firstAnswerMs);
  if (first.paintProxyMs !== null) metric(group, "first send->paint-proxy", first.paintProxyMs);
  metric(group, "first send->done", first.doneMs);
  if (followupFirstMedian !== null) metric(group, "followup median send->first-answer (n=4)", followupFirstMedian);
  if (followupPaintMedian !== null) metric(group, "followup median send->paint-proxy", followupPaintMedian);
  if (followupDoneMedian !== null) metric(group, "followup median send->done (n=4)", followupDoneMedian);
  metric(group, "turns completed", turns.length, "count");
  metric(group, "raf paint hits", rafHits, "count");
  metric(group, "raf fallbacks", rafFallbacks, "count");

  // Compact machine-readable scalar summary only (no content, URLs, session/chat ids).
  console.log("[turn-latency] " + JSON.stringify({
    scenario,
    provider,
    stub: true,
    startup: {
      defaultOpenMs: round1(startup.defaultOpenMs),
      ...(startup.uiSwitchMs === undefined ? {} : { uiSwitchMs: round1(startup.uiSwitchMs) }),
    },
    visibilityBeforeTurns,
    turns,
    summary: {
      firstTurn: {
        firstAnswerMs: first.firstAnswerMs,
        paintProxyMs: first.paintProxyMs,
        doneMs: first.doneMs,
      },
      followupMedianFirstAnswerMs: followupFirstMedian,
      followupMedianPaintProxyMs: followupPaintMedian,
      followupMedianDoneMs: followupDoneMedian,
      rafHits,
      rafFallbacks,
    },
  }));
}

test.describe("synthetic Send-to-visible turn latency benchmark (STUB adapters only)", () => {
  test.describe.configure({ mode: "serial", retries: 0, timeout: 60_000 });
  test.use({ setup: { flags: {}, config: { idleSeconds: 0 }, sync: {}, noHost: false, args: [] } });

  test.beforeAll(() => {
    expect(REAL, "55-turn-latency.spec.ts uses local stub adapters only; unset E2E_REAL").toBe(false);
  });

  test("gemini stub: 5 normal prompts in same chat after UI switch", async ({ ext }) => {
    const group = "turn-latency (STUB)/gemini-after-switch";
    await installMarks(ext);
    const over = await ext.openTab("/site/alpha.html");

    const panel = await ext.openPanel({ over });
    const defaultOpenMs = await waitStartupReady(panel, "claude", "open");
    await waitAlphaChip(panel);
    metric(group, "startup: default open ready (claude)", defaultOpenMs);

    // Switch to Gemini via UI while alpha.html stays the active tab so the new empty chat attaches Alpha.
    await panel.press(panel.provider("gemini"));
    const uiSwitchMs = await waitStartupReady(panel, "gemini", "switch");
    await waitAlphaChip(panel);
    metric(group, "startup: ui switch ready (gemini)", uiSwitchMs);
    expect(ext.agent("session/prompt"), "no prompts sent during startup/switch").toHaveLength(0);
    expect(ext.agent("launch").map(r => r.provider)).toEqual(["claude", "gemini"]);

    const visibilityBeforeTurns = await activatePanelForRaf(panel, "gemini");
    const turns = await runFiveTurns(ext, panel, "gemini", group);

    expect(ext.agent("launch").map(r => r.provider)).toEqual(["claude", "gemini"]);
    expect(ext.nm("session_started", "out")).toHaveLength(2);
    reportSummary("gemini-after-switch", "gemini", group, { defaultOpenMs, uiSwitchMs }, visibilityBeforeTurns, turns);
  });

  test("claude stub control: 5 normal prompts in same chat on default provider", async ({ ext }) => {
    const group = "turn-latency (STUB)/claude-control";
    await installMarks(ext);
    const over = await ext.openTab("/site/alpha.html");

    const panel = await ext.openPanel({ over });
    const defaultOpenMs = await waitStartupReady(panel, "claude", "open");
    await waitAlphaChip(panel);
    metric(group, "startup: default open ready (claude)", defaultOpenMs);
    expect(ext.agent("session/prompt"), "no prompts sent during startup").toHaveLength(0);
    expect(ext.agent("launch").map(r => r.provider)).toEqual(["claude"]);

    const visibilityBeforeTurns = await activatePanelForRaf(panel, "claude");
    const turns = await runFiveTurns(ext, panel, "claude", group);

    expect(ext.agent("launch").map(r => r.provider)).toEqual(["claude"]);
    expect(ext.nm("session_started", "out")).toHaveLength(1);
    reportSummary("claude-control", "claude", group, { defaultOpenMs }, visibilityBeforeTurns, turns);
  });
});
