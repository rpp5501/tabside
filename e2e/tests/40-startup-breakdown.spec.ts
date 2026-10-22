// Local UI overhead with STUB providers, NOT real vendor/native adapter startup.
// Run alone after other browser/native work:
// node e2e/run.mjs 40-startup-breakdown.spec.ts --workers=1 --retries=0 --global-timeout=600000 --output=e2e/test-results-startup-breakdown
// 15 fresh fixture contexts: three independent samples per provider/operation.
// One untimed seed prompt per context; no prompts inside measurement windows,
// hover/focus prewarming of switch targets, synthetic delays, or production changes.
// Ext.openPanel opens panel.html in a background tab: includes the real helper +
// stub IPC, excludes Chrome's toolbar/side-panel animation and real vendor latency.
import { test, expect, metric, PROVIDER_LABEL, type Ext, type Panel, type ProviderId } from "../fixtures";

const PROVIDERS: ProviderId[] = ["claude", "codex", "gemini", "nvidia", "openrouter"];
const SAMPLES = 3;
const DEADLINE = 15_000;
type Marks = {
  kind: "open" | "switch";
  startPerf: number; startEpoch: number;
  initPerf: number; initEpoch: number; domPerf: number;
  readyPerf: number; readyEpoch: number;
  disabledSeen: boolean; provider: string;
};
type BenchWindow = Window & { __startupBreakdown: Marks };
type Baseline = { nm: number; agent: number };
const series = new Map<string, Map<string, number[]>>();
const baseline = (ext: Ext): Baseline => ({ nm: ext.nm().length, agent: ext.agent().length });

function record(group: string, sample: number, name: string, value: number, unit = "ms") {
  expect(Number.isFinite(value), `${group}: ${name} is finite`).toBe(true);
  // (epoch) values subtract Date.now taken in Chrome from Date.now taken in another process. On Windows Chrome's clock
  // moves in 15.6 ms system ticks while Node's is precise, so the two can disagree by up to a tick (seen: -1 and -7 ms).
  expect(value, `${group}: ${name} is nonnegative (clock/order invariant)`).toBeGreaterThanOrEqual(name.endsWith("(epoch)") ? -16 : 0);
  metric(group, `${name} / sample ${sample}`, value, unit);
  let values = series.get(group);
  if (!values) series.set(group, values = new Map());
  const key = `${unit}:${name}`;
  const samples = values.get(key) ?? [];
  samples.push(value);
  values.set(key, samples);
}

async function installMarks(ext: Ext) {
  await ext.context.addInitScript(({ labels }) => {
    if (!location.pathname.endsWith("/panel.html")) return;
    const w = window as unknown as BenchWindow;
    const initPerf = performance.now(), initEpoch = Date.now();
    w.__startupBreakdown = {
      kind: "open", startPerf: initPerf, startEpoch: initEpoch,
      initPerf, initEpoch, domPerf: 0, readyPerf: 0, readyEpoch: 0,
      disabledSeen: false, provider: "",
    };
    let loaded = false;
    const mark = () => {
      const m = w.__startupBreakdown;
      const attach = document.getElementById("attach-btn") as HTMLButtonElement | null;
      if (attach?.disabled) m.disabledSeen = true;
      const input = document.getElementById("input") as HTMLTextAreaElement | null;
      const selected = document.querySelector('#providers button[aria-pressed="true"]');
      // Ignore the HTML's initially enabled button: panel.js must have run, gated
      // the session, then enabled it (the same usable-session gate as Panel.ready).
      if (!loaded || !m.disabledSeen || m.readyEpoch || !attach || attach.disabled || !input || input.disabled || input.readOnly || !selected) return;
      m.provider = Object.keys(labels).find(id => selected.textContent?.includes(labels[id])) ?? "";
      m.readyPerf = performance.now();
      m.readyEpoch = Date.now();
    };
    new MutationObserver(mark).observe(document, { subtree: true, childList: true, attributes: true });
    document.addEventListener("DOMContentLoaded", () => {
      loaded = true;
      w.__startupBreakdown.domPerf = performance.now();
      mark();
    }, { once: true });
    // Capture the event before the production click handler. panel.press uses
    // dispatchEvent, so no pointerenter/focus can start a supposedly cold adapter.
    document.addEventListener("click", event => {
      if (!(event.target instanceof Element) || !event.target.closest("#providers button")) return;
      const previous = w.__startupBreakdown;
      w.__startupBreakdown = {
        ...previous, kind: "switch", startPerf: performance.now(), startEpoch: Date.now(),
        readyPerf: 0, readyEpoch: 0, disabledSeen: false, provider: "",
      };
    }, true);
  }, { labels: PROVIDER_LABEL as Record<string, string> });
}

async function marks(panel: Panel, provider: ProviderId, kind: Marks["kind"]): Promise<Marks> {
  await panel.page.waitForFunction(({ provider, kind }) => {
    const m = (window as unknown as BenchWindow).__startupBreakdown;
    return m?.kind === kind && m.provider === provider && m.readyEpoch > 0;
  }, { provider, kind }, { polling: 10, timeout: DEADLINE });
  await panel.ready(DEADLINE);
  await expect(panel.provider(provider)).toHaveAttribute("aria-pressed", "true");
  await expect(panel.input).toBeEditable();
  await expect(panel.banner).toBeHidden();
  expect(panel.errors).toEqual([]);
  return panel.page.evaluate(() => (window as unknown as BenchWindow).__startupBreakdown);
}

async function report(ext: Ext, panel: Panel, before: Baseline, provider: ProviderId,
  operation: string, sample: number, m: Marks, openCallEpoch?: number) {
  const group = `local UI overhead (STUB)/${operation}/${provider}`;
  const frames = ext.nm().slice(before.nm);
  const calls = ext.agent().slice(before.agent);
  const resume = operation === "warm-reopen-closed-history";
  const acquisition = resume ? "resume_session" : "new_session";
  const requests = frames.filter(r => r.dir === "in" && r.msg.type === acquisition && r.msg.provider === provider);
  expect(requests, "one session acquisition per operation").toHaveLength(1);
  const request = requests[0];
  const replies = frames.filter(r => r.dir === "out" && r.msg.type === "session_started" &&
    r.msg.provider === provider && r.msg.requestId === request.msg.requestId);
  expect(replies, "correlated session response").toHaveLength(1);
  const reply = replies[0];
  expect(calls.filter(r => r.method === "session/new" && r.provider === provider)).toHaveLength(resume ? 0 : 1);
  expect(calls.filter(r => r.method === "session/resume" && r.provider === provider)).toHaveLength(resume ? 1 : 0);
  expect(calls.filter(r => r.method === "session/prompt"), "no model prompt inside a measurement window").toHaveLength(0);
  expect(frames.filter(r => r.dir === "in" && r.msg.type === "prompt")).toHaveLength(0);

  // Durations within a document use performance.now exclusively. Native-frame
  // breakdowns use Date.now exclusively, as does nm-tap.mjs. Never subtract a
  // performance.timeOrigin timestamp from a Date.now timestamp.
  record(group, sample, m.kind === "open" ? "page initialization -> usable" : "provider click -> usable", m.readyPerf - m.startPerf);
  if (m.kind === "open") {
    record(group, sample, "navigation -> usable", m.readyPerf);
    record(group, sample, "initialization -> DOMContentLoaded", m.domPerf - m.initPerf);
    record(group, sample, "openPanel call -> usable (epoch)", m.readyEpoch - openCallEpoch!);
    record(group, sample, "openPanel call -> page initialization (epoch)", m.initEpoch - openCallEpoch!);
  }
  record(group, sample, `operation start -> helper ${acquisition} (epoch)`, request.t - m.startEpoch);
  record(group, sample, `helper ${acquisition} -> session_started (epoch)`, reply.t - request.t);
  record(group, sample, "session_started -> usable (epoch)", m.readyEpoch - reply.t);
  if (m.kind === "open") {
    const providers = frames.find(r => r.dir === "out" && r.msg.type === "providers");
    expect(providers, "open waits for provider discovery").toBeDefined();
    record(group, sample, "initialization -> providers listed (epoch)", providers!.t - m.startEpoch);
    record(group, sample, `providers listed -> ${acquisition} (epoch)`, request.t - providers!.t);
  }
  const cold = operation === "cold-open" || operation === "cold-switch";
  expect(calls.filter(r => r.method === "launch" && r.provider === provider)).toHaveLength(cold ? 1 : 0);
  expect(calls.filter(r => r.method === "initialize" && r.provider === provider)).toHaveLength(cold ? 1 : 0);
  expect(frames.filter(r => r.msg.type === "helper_launch")).toHaveLength(operation === "cold-open" ? 1 : 0);
  for (const method of ["launch", "initialize", "session/new", "session/resume", "session/load", "session/close", "session/prompt"]) {
    record(group, sample, `stub ${method} calls`, calls.filter(r => r.method === method && r.provider === provider).length, "count");
  }
  // Safe scalar-only attachment: no config, environment, credentials, prompt text,
  // or complete native frames. Full precision complements metric()'s 0.1ms output.
  await test.info().attach(`${operation}-${provider}-${sample}.json`, {
    body: JSON.stringify({ scope: "local UI overhead with STUB providers; seed prompt excluded; no vendor/model latency", group, sample,
      usable: "session gate released, attach enabled, input editable, selected provider matches",
      openCallEpoch, marks: m, requestEpoch: request.t, sessionStartedEpoch: reply.t,
      stubCalls: calls.map(({ method, provider, t }) => ({ method, provider, t })) }, null, 2),
    contentType: "application/json",
  });
}

async function switchProvider(ext: Ext, panel: Panel, target: ProviderId,
  operation: "cold-switch" | "warm-switch" | "warm-return", sample: number) {
  const cold = operation === "cold-switch";
  const launches = ext.agent("launch").filter(r => r.provider === target);
  expect(launches).toHaveLength(cold ? 0 : 1);
  if (cold) {
    expect(ext.agent("initialize").filter(r => r.provider === target)).toHaveLength(0);
    expect(ext.nm("prewarm", "in").filter(r => r.msg.provider === target)).toHaveLength(0);
  }
  await expect(panel.provider(target)).toHaveAttribute("aria-pressed", "false");
  const before = baseline(ext);
  await panel.press(panel.provider(target));
  const m = await marks(panel, target, "switch");
  // Also catch prewarming racing the pre-click assertion. No hovering or focus
  // of the target is allowed anywhere in a cold-switch sample.
  if (cold) expect(ext.nm("prewarm", "in").filter(r => r.msg.provider === target)).toHaveLength(0);
  await report(ext, panel, before, target, operation, sample, m);
}

test.describe("bounded startup/provider switch benchmark: local UI overhead with STUB providers", () => {
  test.describe.configure({ mode: "serial", retries: 0, timeout: 90_000 });
  test.use({ setup: { flags: {}, config: { idleSeconds: 0 }, sync: { keepReady: "always" }, noHost: false, args: [] } });

  // Each target starts from its predecessor, including openrouter -> claude. This
  // gives all five providers three cold opens, reopens, cold switches, and warm
  // switches without an earlier measurement accidentally launching the target.
  for (const [index, target] of PROVIDERS.entries()) {
    const source = PROVIDERS[(index + PROVIDERS.length - 1) % PROVIDERS.length];
    for (let sample = 1; sample <= SAMPLES; sample++) {
      test(`${source} open/reopen; ${source} -> ${target} cold/warm switch; sample ${sample}/${SAMPLES}`, async ({ ext }) => {
        await installMarks(ext);
        const over = await ext.openTab("/site/alpha.html"); // fixture navigation is outside the opening measurement
        await ext.sw.evaluate(provider => (globalThis as any).chrome.storage.local.set({ lastProvider: provider }), source);
        expect(ext.agent("launch")).toHaveLength(0);
        expect(ext.nm("helper_launch")).toHaveLength(0);

        let before = baseline(ext);
        let openCallEpoch = Date.now(); // immediately BEFORE openPanel; not after its DOMContentLoaded wait
        let panel = await ext.openPanel({ over });
        await report(ext, panel, before, source, "cold-open", sample, await marks(panel, source, "open"), openCallEpoch);
        expect(ext.agent("launch").map(r => r.provider)).toEqual([source]);
        const helperPid = ext.nm("helper_launch")[0].msg.pid;
        const adapterPid = ext.agent("launch")[0].pid;

        // Seed a real saved history entry OUTSIDE the startup timing window.
        const seed = `startup history seed ${source} ${target} ${sample}`;
        await panel.ask(seed);
        expect(await panel.answer(DEADLINE)).toContain(seed);
        await ext.until("seed chat persisted before close", () => panel.page.evaluate(async text => {
          const id = localStorage.getItem("openChat");
          const { chats } = await (globalThis as any).chrome.storage.local.get("chats");
          return Boolean(chats?.some((chat: any) => chat.id === id && chat.messages?.some((m: any) => m.role === "assistant" && m.text?.includes(text))));
        }, seed), DEADLINE);
        const original = ext.nm("session_started", "out")[0].msg;
        const closeBaseline = ext.nm().length;
        await panel.page.close(); // pagehide sends close_session; closure is untimed
        const close = await ext.until("pagehide close_session reached helper", () => ext.nm().slice(closeBaseline)
          .find(r => r.dir === "in" && r.msg.type === "close_session" && r.msg.sessionId === original.sessionId), DEADLINE);
        await ext.until("helper completed pagehide close_session", () => ext.nm("operation_done", "out")
          .find(r => r.msg.operation === "close_session" && r.msg.requestId === close.msg.requestId), DEADLINE);
        expect(ext.agent("session/close").filter(r => r.provider === source && r.params.sessionId === original.remoteSessionId)).toHaveLength(1);
        before = baseline(ext);
        openCallEpoch = Date.now();
        panel = await ext.openPanel({ over });
        await report(ext, panel, before, source, "warm-reopen-closed-history", sample, await marks(panel, source, "open"), openCallEpoch);
        // Require an actual adapter resume after close, never live reattachment.
        const reopened = ext.nm("session_started", "out").at(-1)!.msg;
        expect(reopened.sessionId).not.toBe(original.sessionId);
        expect(reopened.remoteSessionId).toBe(original.remoteSessionId);
        expect(ext.agent("session/resume")[0].params.sessionId).toBe(original.remoteSessionId);
        await expect(panel.assistant).toContainText(seed);
        expect(ext.nm("helper_launch").map(r => r.msg.pid)).toEqual([helperPid]);
        expect(ext.agent("launch").map(r => r.pid)).toEqual([adapterPid]);
        expect(ext.agent("session/resume")).toHaveLength(1);
        expect(ext.agent("session/load")).toHaveLength(0);

        await switchProvider(ext, panel, target, "cold-switch", sample);
        await switchProvider(ext, panel, source, "warm-return", sample);
        await switchProvider(ext, panel, target, "warm-switch", sample);
        expect(ext.agent("launch").map(r => r.provider)).toEqual([source, target]);
        expect(ext.nm("helper_launch")).toHaveLength(1);
        expect(ext.agent("session/prompt"), "only the untimed history seed was sent").toHaveLength(1);
        expect(panel.errors).toEqual([]);
      });
    }
  }

  test.afterAll(() => {
    // A failed/partial run must not publish a successful-looking median.
    expect(series.size, "all provider/operation groups completed").toBe(PROVIDERS.length * 5);
    for (const [group, measurements] of series) {
      for (const [key, values] of measurements) {
        expect(values, `${group}/${key}: independent samples`).toHaveLength(SAMPLES);
      }
    }
    for (const [group, measurements] of series) {
      for (const [key, values] of measurements) {
        const sorted = [...values].sort((a, b) => a - b);
        const separator = key.indexOf(":");
        metric(group, `${key.slice(separator + 1)} / median (n=${SAMPLES})`, sorted[Math.floor(sorted.length / 2)], key.slice(0, separator));
      }
      metric(group, "independent samples", SAMPLES, "count");
    }
  });
});
