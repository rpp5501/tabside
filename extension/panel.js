// Side panel UI. Talks to the background worker over a "panel" port using the JSON
// messages in shared/protocol.ts (PanelToHelper out, HelperToPanel in).
// All model output is untrusted: it is only ever put in the DOM via textContent / text nodes.

// ---- mirrored from shared/protocol.ts (keep in sync) ----
const PROTOCOL_VERSION = 1;
const PROVIDERS = [
  { id: "claude", label: "Claude", ownKey: "claudeKey" }, // ownKey: used instead of the sign-in once saved in Settings
  { id: "codex", label: "ChatGPT", ownKey: "codexKey" },
  { id: "gemini", label: "Gemini", ownKey: "geminiKey" },
  { id: "nvidia", label: "NVIDIA", key: "nvidiaKey" }, // key: shown only once this is saved in Settings
  { id: "openrouter", label: "OpenRouter", key: "openrouterKey" },
];
const SIGN_IN_LABEL = { signed_in: "signed in", signed_out: "signed out", unknown: "sign-in unknown" };

// ---- environment: real extension or mock ----
const isMock = new URLSearchParams(location.search).get("mock") === "1" || !globalThis.chrome?.runtime?.connect;
let port;
let queryTabs;
const getTab = (id) => chrome.tabs.get(id).then(asLocalPdf);
let openUrl;
if (isMock) {
  const { connectMock, MOCK_TABS } = await import("./mock-helper.js");
  port = connectMock();
  queryTabs = async (q = {}) => (q.active ? MOCK_TABS.filter((t) => t.active) : MOCK_TABS);
  openUrl = (url) => window.open(url, "_blank", "noopener,noreferrer");
} else {
  if (!localStorage.getItem("dataConsent")) { // first run: nothing is read or connected before the user agrees (welcome.js)
    location.replace("welcome.html");
    await new Promise(() => {});
  }
  port = chrome.runtime.connect({ name: "panel" });
  queryTabs = (q) => chrome.tabs.query(q).then((tabs) => tabs.map(asLocalPdf));
  openUrl = (url) => chrome.tabs.create({ url });
}

// ---- DOM helpers ----
const $ = (id) => document.getElementById(id);
const el = (tag, cls, ...kids) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  e.append(...kids);
  return e;
};
const messagesEl = $("messages");
const input = $("input");
const jumpBtn = $("jump-latest");

// ---- safe markdown -> DOM ----
import { renderMarkdown, safeUrl, mathReady, copyFrom, CITATION_ALIAS_KEY, WEB_SOURCE_STATUSES, isValidWebSourceKey, safeWebSourceUrl } from "./markdown.js";
import { asLocalPdf, isLocalPdf, localPdfFile, localPdfUrl } from "./local-pdf.js";
import { tableRows, toCsv, toIcs } from "./export.js";
import { tabShowsVisualMedia, screenshot, captureTab, executeTool } from "./tools.js";
import { frameDiff, FRAME_DIFF_THRESHOLD, FRAME_THUMB_WIDTH, FRAME_THUMB_HEIGHT } from "./frame-gate.js";
import { describeOutgoing, fileKinds, readingLabel, tabTexts } from "./outgoing.js";
import { createVoiceController } from "./voice.js";
import { hostFromUrl, readSiteNotes, matchingSiteNotesForTabs, formatSiteNotesPromptPrefix, splitSiteLessons } from "./site-notes.js";
import { isMemoryEnabled, readMemory, addRecentTask, formatMemoryBlock } from "./memory.js";
import { createSiteNoteEditor, openRememberForm } from "./panel-site-memory.js";
import { createExternalReadNotice } from "./external-notice.js";
import { actChip } from "./act-ui.js";
import { createRoutinesUi } from "./panel-routines.js";
import { createPassagesUi, quoted, withPassages } from "./panel-passages.js";
import { endTakeover } from "./act.js";
import { CARRY_CHARS, buildTaskHandoff } from "./task-handoff.js";
import { isTaskLike, updateTaskFromMessages, recordToolCall, recordSource, markInterrupted, markCompleted, setProgress, splitTaskProgress, formatTaskBrief, buildResumePrompt, TASK_BRIEF_MAX_CHARS } from "./task-state.js";
import { VIEW_REUSE_NOTE, imageDigest, createViewReuse } from "./view-reuse.js";
import { isUiHelpQuestion } from "./ui-help.js";
import { addChats, patchChat, putChat, readChat, readChats, removeChat } from "./chat-store.js";

// ---- state ----
const state = {
  provider: "claude",
  status: {}, // ProviderId -> ProviderStatus
  sessionId: null,
  promptCapabilities: null,
  configOptions: [],
  laterConfig: new Map(), // saved values the agent offers only once another saved value is in place
  pendingConfig: new Map(), // option id -> requested value, until the agent confirms it
  sessionConfigApplied: false,
  sessionPending: true, // "Connecting…": the first session is on its way
  attachments: [], // array of { id, file, isImg, thumbUrl }
  running: false,
  started: false,
  signInNote: "", // set by sign_in_required for the current provider
  cur: null, // current assistant message: { el, seg }
  tools: new Map(), // callId -> element
  perms: new Map(), // requestId -> { card, buttons, result }
  chips: new Map(), // tabId -> tab
  autoTabId: null,
  autoDismissed: false,
  currentChat: null,
  isReadOnly: false,
  docUrl: null,
  docSources: {},
  webSources: null,
  citationVersion: 0,
  resuming: false,
  checkedFileAccess: false, // chrome.extension.isAllowedFileSchemeAccess is asked at most once per panel
  siteNotes: [],
  siteNotesLoaded: false,
  skippedSiteNotes: new Set(),
  memoryEnabled: false,
};
const actRefresh = actChip(state);
const send = (msg) => {
  if (!state.disconnected) port.postMessage(msg); // a dead port throws on postMessage
  // act.js (background): a new message ends "the user took over this tab"; Stop clears what the AI drew on pages.
  if (msg.type === "prompt" || msg.type === "cancel") globalThis.chrome?.runtime?.sendMessage?.({ type: msg.type === "prompt" ? "aisp_new_prompt" : "aisp_stop_marks" })?.catch?.(() => {});
  if (msg.type === "prompt") actRefresh(true);
};

// ---- opt-in per-turn tracing: on unless turned off (browser local clock only; no page data, URLs, text, credentials, or session ids) ----
const TURN_TRACE_KEY = "aispTurnTrace";
const TURN_TRACE_MAX = 20;
const TURN_TRACE_FRAME_TIMEOUT_MS = 1000;
const turnTraceIds = [];
const pendingFrameTraces = new Set();
let activeTurnTrace = null;

function turnTraceFlag() {
  try {
    return globalThis.localStorage?.getItem?.(TURN_TRACE_KEY) ?? null;
  } catch {
    return null;
  }
}
const isTurnTraceEnabled = () => !["0", "false"].includes(turnTraceFlag());

function newTraceId() {
  if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
  const bytes = new Uint8Array(16);
  if (globalThis.crypto?.getRandomValues) globalThis.crypto.getRandomValues(bytes);
  else for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

const traceNow = () => (typeof globalThis.performance?.now === "function" ? globalThis.performance.now() : Date.now());

function clearTraceEntries(traceId) {
  const perf = globalThis.performance;
  if (!perf) return;
  const prefix = `aisp:turn:${traceId}:`;
  try {
    for (const phase of ["send", "queued", "dispatched", "cancel_requested", "first_visible_answer", "done"]) {
      perf.clearMarks?.(prefix + phase);
    }
    for (const name of ["queue_wait", "ttfa", "total"]) {
      perf.clearMeasures?.(prefix + name);
    }
  } catch {}
}

function trackTraceId(traceId) {
  turnTraceIds.push(traceId);
  while (turnTraceIds.length > TURN_TRACE_MAX) {
    clearTraceEntries(turnTraceIds.shift());
  }
}

function traceMark(traceId, phase, time, detail) {
  try {
    globalThis.performance?.mark?.(`aisp:turn:${traceId}:${phase}`, { startTime: time, detail });
  } catch {}
}

function traceMeasure(traceId, name, start, end, detail) {
  if (typeof start !== "number" || typeof end !== "number" || end < start) return;
  try {
    globalThis.performance?.measure?.(`aisp:turn:${traceId}:${name}`, { start, end, detail });
  } catch {}
}

function cancelTraceFrame(trace) {
  const caf = globalThis.cancelAnimationFrame;
  if (trace.rafId !== null && typeof caf === "function") {
    try { caf(trace.rafId); } catch {}
  }
  trace.rafId = null;
  if (trace.frameTimer !== null) {
    clearTimeout(trace.frameTimer);
    trace.frameTimer = null;
  }
  pendingFrameTraces.delete(trace);
}

function emitTurnTrace(trace) {
  if (trace.emitted) return;
  trace.emitted = true;
  cancelTraceFrame(trace);
  if (activeTurnTrace === trace) activeTurnTrace = null;
  const round = (v) => (typeof v === "number" && Number.isFinite(v) ? Math.round(v) : null);
  const elapsed = (a, b) => (typeof a === "number" && typeof b === "number" && b >= a ? Math.round(b - a) : null);
  const summary = {
    traceId: trace.traceId,
    clock: "browser",
    provider: trace.provider,
    outcome: trace.outcome ?? "unknown",
    queued: trace.queued,
    sawAnswer: trace.firstVisibleAt !== null,
    ...(trace.cancelRequested ? { cancelRequested: true } : {}),
    ...(trace.frameTimedOut ? { frameTimedOut: true } : {}),
    ...(trace.sawDomAnswer && trace.firstVisibleAt === null ? { sawDomAnswer: true } : {}),
    queueWaitMs: elapsed(trace.queuedAt, trace.dispatchedAt),
    ttfaMs: elapsed(trace.sendAt, trace.firstVisibleAt),
    totalMs: elapsed(trace.sendAt, trace.doneAt),
    sendMs: round(trace.sendAt),
    dispatchedMs: round(trace.dispatchedAt),
    firstVisibleMs: round(trace.firstVisibleAt),
    doneMs: round(trace.doneAt),
  };
  // The console line is for someone who asked for it; everyone else gets only the helper's timing log.
  if (!["1", "true"].includes(turnTraceFlag())) return;
  try { console.info("[aisp:turn_trace]", JSON.stringify(summary)); } catch {}
}

function startTurnTrace(provider) {
  if (activeTurnTrace) finalizeTurnTrace("superseded");
  if (!isTurnTraceEnabled()) return null;
  const traceId = newTraceId();
  const sendAt = traceNow();
  const trace = {
    traceId,
    provider,
    sendAt,
    queued: false,
    queuedAt: null,
    dispatchedAt: null,
    cancelRequested: false,
    sawDomAnswer: false,
    answerFrameStarted: false,
    firstVisibleAt: null,
    doneAt: null,
    outcome: null,
    rafId: null,
    frameTimer: null,
    frameTimedOut: false,
    emitted: false,
    answerEl: null,
  };
  activeTurnTrace = trace;
  trackTraceId(traceId);
  traceMark(traceId, "send", sendAt, { traceId, clock: "browser", phase: "send", provider });
  return trace;
}

function markTurnQueued(trace) {
  if (!trace || activeTurnTrace !== trace || trace.queued || trace.dispatchedAt !== null || trace.emitted) return;
  trace.queued = true;
  trace.queuedAt = traceNow();
  traceMark(trace.traceId, "queued", trace.queuedAt, { traceId: trace.traceId, clock: "browser", phase: "queued", provider: trace.provider });
}

function markTurnDispatched(traceId) {
  const trace = activeTurnTrace;
  if (!trace || trace.traceId !== traceId || trace.dispatchedAt !== null || trace.emitted) return;
  trace.dispatchedAt = traceNow();
  traceMark(traceId, "dispatched", trace.dispatchedAt, { traceId, clock: "browser", phase: "dispatched", provider: trace.provider, queued: trace.queued });
  if (trace.queuedAt !== null) {
    traceMeasure(traceId, "queue_wait", trace.queuedAt, trace.dispatchedAt, { traceId, clock: "browser", phase: "queue_wait", provider: trace.provider });
  }
}

function markTurnCancelRequested() {
  const trace = activeTurnTrace;
  if (!trace || trace.cancelRequested || trace.emitted) return;
  trace.cancelRequested = true;
  traceMark(trace.traceId, "cancel_requested", traceNow(), { traceId: trace.traceId, clock: "browser", phase: "cancel_requested", provider: trace.provider });
}

function scheduleTurnFirstVisible(answerEl) {
  const trace = activeTurnTrace;
  if (!trace || trace.answerFrameStarted || trace.emitted) return;
  trace.answerFrameStarted = true;
  trace.sawDomAnswer = true;
  trace.answerEl = answerEl;
  const raf = globalThis.requestAnimationFrame;
  if (typeof raf !== "function") return;
  pendingFrameTraces.add(trace);
  trace.frameTimer = setTimeout(() => {
    trace.frameTimer = null;
    trace.frameTimedOut = true;
    cancelTraceFrame(trace);
    if (trace.doneAt !== null) emitTurnTrace(trace);
  }, TURN_TRACE_FRAME_TIMEOUT_MS);
  const onFrame2 = () => {
    trace.rafId = null;
    if (trace.emitted) return;
    cancelTraceFrame(trace);
    if (trace.answerEl && (trace.answerEl.isConnected === false || trace.answerEl.hidden)) {
      if (trace.doneAt !== null) emitTurnTrace(trace);
      return;
    }
    trace.firstVisibleAt = traceNow();
    traceMark(trace.traceId, "first_visible_answer", trace.firstVisibleAt, { traceId: trace.traceId, clock: "browser", phase: "first_visible_answer", provider: trace.provider });
    traceMeasure(trace.traceId, "ttfa", trace.sendAt, trace.firstVisibleAt, { traceId: trace.traceId, clock: "browser", phase: "ttfa", provider: trace.provider });
    if (trace.doneAt !== null) emitTurnTrace(trace);
  };
  trace.rafId = raf(() => {
    if (trace.emitted) return;
    trace.rafId = raf(onFrame2);
  });
}

function finalizeTurnTrace(outcome, { waitForFrame = false, expectedTraceId } = {}) {
  const trace = activeTurnTrace;
  if (!trace || trace.emitted) return;
  if (expectedTraceId !== undefined && expectedTraceId !== trace.traceId) return;
  trace.doneAt = traceNow();
  trace.outcome = outcome;
  activeTurnTrace = null;
  traceMark(trace.traceId, "done", trace.doneAt, { traceId: trace.traceId, clock: "browser", phase: "done", provider: trace.provider, outcome, sawAnswer: trace.firstVisibleAt !== null });
  traceMeasure(trace.traceId, "total", trace.sendAt, trace.doneAt, { traceId: trace.traceId, clock: "browser", phase: "total", provider: trace.provider, outcome });
  if (waitForFrame && pendingFrameTraces.has(trace)) return;
  emitTurnTrace(trace);
}

function flushPendingTraceFrames() {
  for (const trace of [...pendingFrameTraces]) {
    emitTurnTrace(trace);
  }
}
// ---- end opt-in per-turn tracing ----
const voice = createVoiceController({
  input,
  micBtn: $("mic-btn"),
  statusEl: $("voice-status"),
  interimEl: $("voice-interim"),
  announceEl: $("voice-announce"),
  consentBar: $("voice-consent"),
  consentAllowBtn: $("voice-consent-allow"),
  consentCancelBtn: $("voice-consent-cancel"),
  onInputChanged: () => { autosize(); updateSendEnabled(); },
  onSubmit: () => submit(),
  onError: (msg) => showError(msg),
  canInteract: () => !state.isReadOnly && !state.disconnected,
  canAutoSend: () => !state.isReadOnly && !state.disconnected && !state.running,
  win: typeof window !== "undefined" ? window : globalThis,
  doc: document,
  chromeApi: typeof chrome !== "undefined" ? chrome : undefined,
});

// ---- chat history storage ----
const OPEN_CHAT_KEY = "openChat"; // id of the chat that was open when the panel closed; New chat clears it
const RESTORE_MS = 30 * 60_000; // reopening the panel within this long of the chat's last activity resumes it
const chatStorage = isMock ? {
  get(keys) { // null: every chat record
    const found = {};
    for (const key of keys ?? Object.keys(localStorage).filter((k) => k.startsWith("savedChat:"))) {
      const raw = localStorage.getItem(key);
      if (raw !== null) found[key] = JSON.parse(raw);
    }
    return found;
  },
  set(values) {
    for (const [key, value] of Object.entries(values)) localStorage.setItem(key, JSON.stringify(value));
  },
  async remove(keys) {
    for (const key of keys) localStorage.removeItem(key);
  },
} : chrome.storage?.local;
const pendingChatDeletes = new Map();
const chatSaveErrors = new Set();

async function saveCurrentChat() {
  const chat = state.currentChat;
  if (!chat?.id || !chat.messages?.length) return; // empty chats stay out of History
  try {
    updateSendEnabled(); // Save as .md becomes available
    const snapshot = structuredClone(chat);
    // A save queued during a delete can proceed only if the delete fails.
    const deletion = pendingChatDeletes.get(snapshot.id);
    if (deletion && await deletion.then(() => true, () => false)) return;
    if (state.currentChat === chat) { // before the save: the panel can close any moment, and an id with no chat is harmless
      try { localStorage.setItem(OPEN_CHAT_KEY, snapshot.id); } catch {}
    }
    await putChat(snapshot, chatStorage);
    if (chatSaveErrors.has($("banner-text").textContent)) $("banner").hidden = true;
    chatSaveErrors.clear();
  } catch (e) {
    const message = e?.name === "ChatDeletedError" ? "This chat was deleted in another window, so it is no longer saved. Start a new chat to keep new messages."
      : e?.name === "QuotaExceededError" || /quota/i.test(e?.message || "")
      ? "Chat not saved. Back up your chats, then delete old chats and try again."
      : "Chat not saved. Try again.";
    if (!chatSaveErrors.has(message)) {
      chatSaveErrors.add(message);
      showError(message);
    }
  }
}

// ---- watch this tab (watch.js, watch-panel.js): loaded when first needed ----
let watchP = null;
const watchUi = () => (watchP ??= import("./watch-panel.js").then((m) => m.setupWatch({
  $, el, state, messagesEl, input, send, setRunning, saveCurrentChat, stickyScroll, showError, viewedTabId: () => shownTabId,
})));
const attachWatch = () => { state.watchTurn = null; if (state.currentChat?.watch || watchP) void watchUi().then((w) => w.attach(state.currentChat)).catch(() => {}); };
if (!isMock) chrome.action?.setBadgeText({ text: "" }).catch?.(() => {}); // a "condition met" badge is for the panel that set it
$("watch-btn")?.addEventListener("click", () => { void watchUi().then((w) => w.openForm()).catch(() => {}); });

// ---- storage helpers for provider configs ----
const savedConfigValues = new Map();
let configWriteQueue = Promise.resolve();
async function getSavedConfigs(provider, options) {
  await configWriteQueue;
  const keys = options.map(opt => `config:${provider}:${opt.id}`);
  let values = {};
  if (!isMock && globalThis.chrome?.storage?.local) {
    try {
      values = await chrome.storage.local.get(keys) || {};
    } catch {}
  } else {
    for (const key of keys) {
      try { values[key] = localStorage.getItem(key); } catch {}
    }
  }
  for (const key of keys) savedConfigValues.set(key, values[key]);
  return values;
}

async function saveConfigs(provider, options) {
  const values = {};
  for (const [id, value] of Object.entries(options)) {
    const key = `config:${provider}:${id}`;
    if (savedConfigValues.get(key) === value) continue;
    values[key] = value;
    savedConfigValues.set(key, value);
  }
  if (!Object.keys(values).length) return;
  configWriteQueue = configWriteQueue.then(async () => {
    if (!isMock && globalThis.chrome?.storage?.local) {
      try {
        await chrome.storage.local.set(values);
      } catch {
        for (const [key, value] of Object.entries(values)) {
          if (savedConfigValues.get(key) === value) savedConfigValues.delete(key);
        }
      }
    } else {
      for (const [key, value] of Object.entries(values)) {
        try { localStorage.setItem(key, value); } catch { savedConfigValues.delete(key); }
      }
    }
  });
  await configWriteQueue;
}

// ---- session settings bar ----
// An On/Off option (Claude's Fast mode) is a toggle button, not a two-item menu.
const isToggle = (opt) => opt.options?.length === 2 && opt.options.every((c) => c.value === "on" || c.value === "off");
// Used until the user picks something: the current Sonnet at medium effort, tools approved by Claude's auto mode. Actions still show an Allow card (helper: approved()).
const FIRST_RUN_CONFIG = { claude: { model: "sonnet", effort: "medium", mode: "auto" } };

function getOptionRank(opt) {
  const cat = opt.category?.toLowerCase() || "";
  const id = opt.id?.toLowerCase() || "";
  if (cat === "model" || id === "model") return 1;
  if (isToggle(opt)) return 1.5;
  if (cat === "thought_level" || id === "thought_level" || id === "reasoning" || id === "reasoning_effort" || id === "effort") return 2;
  if (cat === "mode" || id === "mode") return 3;
  return 4;
}

function getOptionLabel(opt) {
  const cat = opt.category?.toLowerCase();
  if (cat === "thought_level") return "Reasoning";
  return opt.name || opt.id;
}

// NVIDIA's and OpenRouter's lists name each model "Maker: Model" and are long: the menu groups them by maker.
const makerOf = (choice) => (choice.value.includes("/") ? /^([^:]+): (.+)/.exec(choice.name) : null)?.slice(1);

// ---- collapsible controls: collapsed, the top is one slim row "● Claude · Sonnet ⌄" + History + New chat ----
const COLLAPSE_KEY = "controlsCollapsed";
function setCollapsed(on, save = true) {
  document.body?.classList?.toggle("controls-collapsed", on);
  const t = $("controls-toggle");
  t?.setAttribute("aria-expanded", String(!on));
  t?.setAttribute("title", on ? "Show AI and model choices" : "Hide AI and model choices");
  if (save) Promise.resolve(isMock ? localStorage.setItem(COLLAPSE_KEY, String(on)) : chrome.storage?.local?.set({ [COLLAPSE_KEY]: on })).catch(() => {});
}
function renderSummary() {
  const text = $("controls-summary");
  if (!text) return;
  const model = state.configOptions?.find((o) => o.category === "model" || o.id === "model");
  const current = model?.options?.find((c) => c.value === model.currentValue);
  const modelName = current && (makerOf(current)?.[1] ?? current.name);
  const label = PROVIDERS.find((p) => p.id === state.provider)?.label ?? "";
  text.textContent = modelName ? `${label} · ${modelName}` : label;
  $("controls-dot").className = `dot ${state.status[state.provider]?.signIn ?? "unknown"}`;
}
// The chat is being left while its answer arrives: what came so far stays in History, as after Stop.
function keepPartialAnswer() {
  const chat = state.currentChat;
  if (!state.running || state.watchTurn || !chat || !state.cur?.allRawText.trim()) return;
  takeSiteLessons(state.cur);
  takeTaskProgress(state.cur);
  chat.messages.push({ role: "assistant", text: state.cur.allRawText, ...currentCitationContext(), time: Date.now() });
  chat.updatedAt = Date.now();
  void saveCurrentChat(); // copies the chat before it is replaced
}
function resetSessionControls() {
  clearRetry();
  $("context-usage").hidden = true;
  $("context-offer").hidden = true;
}
function showContextUsage({ used, size }) {
  if (!state.sessionId || !Number.isFinite(used) || used < 0 || !Number.isFinite(size) || size <= 0) return;
  const percent = Math.min(100, Math.round(100 * (used / size)));
  const meter = $("context-usage");
  meter.textContent = `${percent}% full`;
  meter.setAttribute("aria-valuenow", String(percent));
  meter.setAttribute("aria-label", `This chat uses ${percent}% of the AI's memory for one conversation`);
  meter.hidden = false;
  $("context-offer").hidden = used / size < 0.8 || !state.currentChat;
}
$("fresh-chat").onclick = async () => {
  const chat = state.currentChat, sessionId = state.sessionId;
  if ($("context-offer").hidden || !chat || state.running) return;
  await saveCurrentChat();
  if (chat === state.currentChat && sessionId === state.sessionId) forkChat(chat.messages.length);
};
$("controls-toggle")?.addEventListener("click", () => setCollapsed(!document.body.classList.contains("controls-collapsed")));

// ---- zoom: trackpad pinch (Chrome sends it as wheel + ctrlKey), Ctrl +/-/0; the side panel has no browser zoom of its own ----
// Only the conversation scales: the header and the composer keep their size.
const ZOOM_KEY = "panelZoom", ZOOM_MIN = 0.7, ZOOM_MAX = 2;
let zoom = 1, zoomSave = 0;
function setZoom(z, save = true) {
  zoom = Math.round(Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, z)) * 100) / 100;
  messagesEl.style.zoom = zoom === 1 ? "" : String(zoom);
  if (!save) return;
  clearTimeout(zoomSave); // a pinch is dozens of events: store once it settles
  zoomSave = setTimeout(() => Promise.resolve(isMock ? localStorage.setItem(ZOOM_KEY, String(zoom)) : chrome.storage?.local?.set({ [ZOOM_KEY]: zoom })).catch(() => {}), 300);
}
addEventListener("wheel", (e) => {
  if (!e.ctrlKey) return;
  e.preventDefault();
  setZoom(zoom * Math.exp(-e.deltaY / 100));
}, { passive: false });
addEventListener("keydown", (e) => {
  if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
  const step = { "=": 1.1, "+": 1.1, "-": 1 / 1.1, "0": 0 }[e.key];
  if (step === undefined) return;
  e.preventDefault();
  setZoom(step ? zoom * step : 1);
});
Promise.resolve(isMock ? Number(localStorage.getItem(ZOOM_KEY)) : chrome.storage?.local?.get([ZOOM_KEY]).then((r) => r?.[ZOOM_KEY]))
  .then((z) => { if (z > 0) setZoom(z, false); }, () => {});
(async () => {
  let saved;
  try { saved = isMock ? localStorage.getItem(COLLAPSE_KEY) : (await chrome.storage?.local?.get([COLLAPSE_KEY]))?.[COLLAPSE_KEY]; } catch {}
  setCollapsed(saved === undefined || saved === null ? true : saved === true || saved === "true", false); // collapsed unless the user opened it
})();

function renderSettings() {
  renderSummary();
  const box = $("settings");
  if (!box) return;
  if (!state.configOptions || state.configOptions.length === 0) {
    box.hidden = true;
    box.replaceChildren();
    return;
  }

  const sorted = [...state.configOptions].sort((a, b) => getOptionRank(a) - getOptionRank(b));
  box.replaceChildren(
    ...sorted.map((opt) => {
      const labelText = getOptionLabel(opt);
      const selectId = `config-opt-${opt.id}`;
      const label = el("label", "setting-label", labelText);
      label.setAttribute("for", selectId);

      if (isToggle(opt)) {
        const on = (state.pendingConfig.get(opt.id) ?? opt.currentValue) === "on";
        const btn = el("button", "setting-toggle", opt.name || opt.id);
        btn.type = "button";
        btn.id = selectId;
        btn.title = opt.description || labelText;
        btn.setAttribute("aria-pressed", String(on));
        btn.disabled = state.pendingConfig.has(opt.id);
        btn.onclick = () => {
          const val = on ? "off" : "on";
          state.pendingConfig.set(opt.id, val);
          btn.disabled = true;
          saveConfigs(state.provider, { [opt.id]: val });
          send({ type: "set_config", sessionId: state.sessionId, optionId: opt.id, value: val });
        };
        return el("div", "setting-group", btn);
      }

      const select = el("select", "setting-select");
      select.id = selectId;
      select.setAttribute("aria-label", labelText);

      const makers = new Map(); // maker -> its optgroup
      let older = null; // Claude's dated ids (claude-opus-4-8) are older models; the bare aliases are the current ones
      for (const choice of opt.options || []) {
        const [maker, model] = makerOf(choice) ?? [];
        const o = el("option", "", model ?? choice.name);
        o.value = choice.value;
        if (maker) {
          if (!makers.has(maker)) { const group = el("optgroup"); group.label = maker; makers.set(maker, group); select.append(group); }
          makers.get(maker).append(o);
          continue;
        }
        if (/^claude-.*\d/.test(choice.value) && getOptionRank(opt) === 1) {
          if (!older) { older = el("optgroup"); older.label = "Older models"; select.append(older); }
          older.append(o);
        } else select.append(o);
      }
      select.value = state.pendingConfig.get(opt.id) ?? opt.currentValue;

      select.title = `${labelText}: ${select.selectedOptions?.[0]?.textContent ?? select.value}`;

      if (state.pendingConfig.has(opt.id)) {
        select.disabled = true;
      }

      select.onfocus = () => prewarm();
      select.onchange = () => {
        const val = select.value;
        state.pendingConfig.set(opt.id, val);
        select.disabled = true;
        saveConfigs(state.provider, { [opt.id]: val });
        send({ type: "set_config", sessionId: state.sessionId, optionId: opt.id, value: val });
      };

      return el("div", "setting-group", label, select);
    }),
  );
  box.hidden = false;
}

async function handleSessionConfig(m) {
  if (m.sessionId !== state.sessionId) return;
  const provider = state.provider;
  state.configOptions = m.options || [];

  if (!state.sessionConfigApplied) {
    state.sessionConfigApplied = true;
    const savedValues = await getSavedConfigs(provider, state.configOptions);
    if (m.sessionId !== state.sessionId || provider !== state.provider) return;
    for (const opt of state.configOptions) {
      const saved = savedValues[`config:${provider}:${opt.id}`] ?? FIRST_RUN_CONFIG[provider]?.[opt.id];
      if (saved && opt.options?.length && !opt.options.some((o) => o.value === saved)) state.laterConfig.set(opt.id, saved); // e.g. a reasoning level only the saved model has
      if (saved && saved !== opt.currentValue && opt.options?.some((o) => o.value === saved)) {
        state.pendingConfig.set(opt.id, saved);
        send({ type: "set_config", sessionId: state.sessionId, optionId: opt.id, value: saved });
      }
    }
  } else {
    const confirmed = {};
    for (const id of [...state.pendingConfig.keys()]) if (!state.configOptions.some((o) => o.id === id)) state.pendingConfig.delete(id); // the new model does not have this setting
    for (const opt of state.configOptions) {
      const later = state.laterConfig.get(opt.id);
      if (later && later !== opt.currentValue && opt.options?.some((o) => o.value === later)) {
        state.laterConfig.delete(opt.id);
        state.pendingConfig.set(opt.id, later);
        send({ type: "set_config", sessionId: state.sessionId, optionId: opt.id, value: later });
      }
      if (state.pendingConfig.has(opt.id) && state.pendingConfig.get(opt.id) !== opt.currentValue) continue;
      state.pendingConfig.delete(opt.id);
      confirmed[opt.id] = opt.currentValue;
    }
    if (!state.pendingConfig.size) state.laterConfig.clear(); // until then, the setting it waits for may still be on its way
    saveConfigs(provider, confirmed);
  }
  const image = state.configOptions.find((o) => typeof o.image === "boolean")?.image;
  if (image !== undefined && !state.pendingConfig.size) { // the saved model is in place
    state.promptCapabilities = { ...state.promptCapabilities, image };
    dropPendingImages();
    updateAttachCapabilities();
    updateShareCapabilities();
  }
  stickyScroll(renderSettings); // the model bar coming back must not push a followed transcript off the bottom
  flushQueued();
}

// ---- providers + sign-in ----
const KEY_NAMES = PROVIDERS.map((p) => p.key ?? p.ownKey);
const savedKeys = new Set(); // which keys Settings has; never the keys themselves
const keyMissing = () => { const { key } = PROVIDERS.find((p) => p.id === state.provider); return Boolean(key) && !savedKeys.has(key); };
const usesOwnKey = () => savedKeys.has(PROVIDERS.find((p) => p.id === state.provider).ownKey);
let awaitingKey = null; // the chat that opens again once its AI's key is saved
const shownProviders = () => PROVIDERS.filter((p) => !p.key || savedKeys.has(p.key));
function renderProviders() {
  const box = $("providers");
  box.replaceChildren(
    ...shownProviders().map((p) => {
      const st = state.status[p.id];
      const missing = st && !st.installed;
      const dot = el("span", `dot ${missing ? "missing" : (st?.signIn ?? "unknown")}`);
      dot.setAttribute("aria-hidden", "true");
      const label = missing ? "not installed" : SIGN_IN_LABEL[st?.signIn ?? "unknown"];
      // A new session now would lose the reply on its way; forkChat refuses then too.
      const locked = !missing && state.running && p.id !== state.provider && state.currentChat?.messages?.length > 0;
      const b = el("button", "", dot, p.label, el("span", "sr", ` (${label})`));
      b.type = "button";
      b.title = locked ? `${p.label}: wait for the reply to finish, or press Stop` : `${p.label}: ${label}`;
      b.disabled = !!missing || locked;
      b.setAttribute("aria-pressed", String(p.id === state.provider));
      // Launch the provider's adapter while the pointer is on its button.
      b.onpointerenter = b.onfocus = () => p.id !== state.provider && !missing && send({ type: "prewarm", provider: p.id });
      b.onclick = () => {
        if (p.id === state.provider && state.sessionId) return;
        const keep = state.currentChat?.messages?.length > 0; // only an empty chat starts over
        if (keep && (state.running || (p.id === state.provider && state.sessionPending))) return;
        if (!isMock) Promise.resolve(chrome.storage?.local?.set({ lastProvider: p.id })).catch(() => {});
        if (keep) return switchProvider(p.id);
        state.provider = p.id;
        newChat();
      };
      return b;
    }),
  );
  renderSummary();
  renderSignIn();
}

function renderSignIn() {
  const st = state.status[state.provider];
  const label = PROVIDERS.find((p) => p.id === state.provider).label;
  const noKey = keyMissing() && !state.running && state.currentChat?.messages?.length > 0; // a reply on its way may finish
  $("signin-btn").textContent = noKey || usesOwnKey() ? "Open Settings" : "Sign in";
  const signedOut = state.signInNote || (st?.installed && st.signIn === "signed_out" ? `Sign in required for ${label}.` : "");
  const need = noKey ? `${label} needs an API key.` : signedOut && usesOwnKey() ? `${label} did not accept your API key.` : signedOut;
  $("signin").hidden = !need;
  $("signin-text").textContent = need;
}

$("signin-btn").onclick = () => keyMissing() || usesOwnKey() ? openSettings?.() : send({ type: "sign_in", provider: state.provider });
// Coming back from the vendor sign-in tab: refresh the status dots.
window.addEventListener("focus", () => send({ type: "list_providers" }));

// ---- banner ----
function showError(message, setup = false) {
  $("banner-text").textContent = message;
  $("banner-setup").hidden = !setup;
  $("banner").hidden = false;
}
$("banner-close").onclick = () => ($("banner").hidden = true);
$("banner-setup").onclick = () => location.replace("welcome.html");
const openSettings = !isMock && globalThis.chrome?.runtime?.openOptionsPage ? () => chrome.runtime.openOptionsPage() : null;
$("settings-btn").hidden = !openSettings;
$("settings-btn").onclick = openSettings;
const externalReadNotice = typeof createExternalReadNotice === "function"
  ? createExternalReadNotice({
      bar: $("external-read"),
      textEl: $("external-read-text"),
      settingsBtn: $("external-read-settings"),
      openSettings,
      setTimeout: (fn, ms) => setTimeout(fn, ms),
      clearTimeout: (id) => clearTimeout(id),
    })
  : null;

// ---- transcript ----
// Reading the scroll position lays the whole transcript out again, so it is read once per batch of changes, not per change.
let follow = null; // { top, atEnd }: the scroll position before the batch
function stickyScroll(fn) {
  if (!follow) {
    const top = messagesEl.scrollTop;
    follow = { top, atEnd: messagesEl.scrollHeight - top - messagesEl.clientHeight < 40 };
    setTimeout(() => {
      const { top, atEnd } = follow;
      follow = null;
      if (atEnd && messagesEl.scrollTop >= top) messagesEl.scrollTop = messagesEl.scrollHeight; // less: the user scrolled up meanwhile
      updateJump();
    }, 16);
  }
  fn();
}

// Same "at the bottom" test as stickyScroll: the affordance mirrors the auto-follow.
function updateJump() {
  if (jumpBtn) jumpBtn.hidden = messagesEl.scrollHeight - messagesEl.scrollTop - messagesEl.clientHeight < 40;
}
// Opening a form or typing a taller message shrinks the transcript: keep showing its end if that was in view.
let lastHeight = messagesEl.clientHeight, atBottom = true;
messagesEl.addEventListener("scroll", () => {
  // This can come before the observer below has seen a new height, so a shrink alone must not count as scrolling up.
  atBottom = messagesEl.scrollHeight - messagesEl.scrollTop - Math.max(lastHeight, messagesEl.clientHeight) < 40;
  updateJump();
});
if (globalThis.ResizeObserver) new ResizeObserver(() => {
  if (atBottom) messagesEl.scrollTop = messagesEl.scrollHeight;
  lastHeight = messagesEl.clientHeight;
  updateJump();
}).observe(messagesEl);
jumpBtn?.addEventListener("click", () => { messagesEl.scrollTop = messagesEl.scrollHeight; updateJump(); });

function setEmpty(text) {
  messagesEl.replaceChildren(text ? el("div", "empty", text) : "");
}

// The passages in a saved quote. quoteLengths is there when it has more than one.
function quoteParts({ quote, quoteLengths }) {
  if (!quote || !Array.isArray(quoteLengths)) return quote;
  let at = 0;
  return quoteLengths.map((length) => { const part = quote.slice(at, at + length); at += length + 2; return part; }).filter(Boolean);
}
function addUser(text, attachments, quote, index) {
  stickyScroll(() => {
    messagesEl.querySelector(".empty")?.remove();
    const bubble = el("div", "msg user");
    bubble.setAttribute("aria-label", "You");
    bubble.setAttribute("role", "article");
    if (attachments && attachments.length > 0) {
      const attsEl = el("div", "msg-attachments");
      for (const att of attachments) {
        if (att.kind === "image" && att.data) {
          const img = el("img", "msg-thumb");
          img.src = `data:${att.mimeType || "image/jpeg"};base64,${att.data}`;
          img.alt = att.name;
          img.title = att.name;
          attsEl.append(img);
        } else {
          const icon = el("span", "", att.kind === "image" ? "🖼️" : "📄");
          icon.setAttribute("aria-hidden", "true");
          const name = el("span", "file-name", att.name);
          const pill = el("div", "msg-file-pill", icon, name);
          pill.title = att.name;
          attsEl.append(pill);
        }
      }
      bubble.append(attsEl);
    }
    if (quote) { // the selected text it was sent with, as in Gemini in Chrome
      for (const part of [quote].flat()) { // several passages are numbered, like the comments on them
        const q = el("div", "msg-quote", `“${part.replace(/\s+/g, " ")}”`);
        q.title = part.slice(0, 1000);
        bubble.append(q);
      }
    }
    if (text) {
      bubble.append(el("div", "msg-text", text));
    }
    if (text) addReply(bubble, text);
    if (index !== undefined) addMsgAction(bubble, "Edit", "Edit this message in a new branch", () => forkChat(index, text));
    if (text) addRemember(bubble, text);
    messagesEl.append(bubble);
  });
}

function assistant() {
  if (!state.cur) {
    const e = el("div", "msg assistant");
    e.setAttribute("aria-label", "Assistant");
    e.setAttribute("role", "article");
    e.setAttribute("aria-busy", "true"); // announce once the turn is done, not per delta
    stickyScroll(() => messagesEl.append(e));
    state.cur = { el: e, seg: null, segments: [], dirty: new Set(), allRawText: "", citationVersion: state.citationVersion };
  }
  return state.cur;
}

// ---- edit and fork: a branch is a new chat holding the earlier messages; the model gets them once, as a transcript ----
// No provider can rewind its own session to an earlier message, so this works the same for every one of them.
const transcript = (messages, options = {}) => buildTaskHandoff(messages, { maxChars: CARRY_CHARS, ...options });
// Copy, Reply, Fork, Edit and Continue share one row under the message, so they cost one line of height.
const actionRow = (bubble) => bubble.querySelector(":scope > .msg-actions") ?? bubble.appendChild(el("div", "msg-actions"));
function addMsgAction(bubble, label, aria, onclick) {
  const btn = el("button", "msg-action", label);
  btn.type = "button";
  btn.setAttribute("aria-label", aria);
  btn.onclick = onclick;
  actionRow(bubble).append(btn);
}
// Text selected inside root, without the labels of the buttons on a message: user-select: none does not always keep them out.
function selectedIn(root) {
  const sel = getSelection();
  if (sel.isCollapsed || !root.contains(sel.anchorNode) || !root.contains(sel.focusNode)) return "";
  const rows = [...root.querySelectorAll(".msg-actions, .passage-mark")].filter((row) => sel.containsNode(row, true));
  for (const row of rows) row.style.display = "none";
  const text = sel.toString().trim().slice(0, 20_000);
  for (const row of rows) row.style.display = "";
  return text;
}
// Reply: the message, or the part of it selected here, goes with the next question.
function addReply(bubble, text) {
  addMsgAction(bubble, "Reply", "Quote this message in your next question", () => {
    const part = selectedIn(bubble);
    state.selection = { reply: true, text: part || text.slice(0, 20_000), bubble, range: part ? getSelection().getRangeAt(0).cloneRange() : null };
    renderSelection();
    input.focus();
  });
}
// Text selected in the chat goes with the next question too, as on a page (selection.js can't run in the panel's own page).
// Moving to the message box, or an answer redrawn while it streams, also ends the selection, so only a click in the chat drops the text.
let pickTimer = 0, lastPicked = "";
document.onselectionchange = () => {
  clearTimeout(pickTimer);
  pickTimer = setTimeout(() => {
    const sel = getSelection();
    if (messagesEl.contains(sel.anchorNode) && !messagesEl.contains(sel.focusNode)) { // dragged past the edge of the chat: stop at it
      const below = messagesEl.compareDocumentPosition(sel.focusNode) & Node.DOCUMENT_POSITION_FOLLOWING;
      sel.extend(messagesEl, below ? messagesEl.childNodes.length : 0);
    }
    const text = selectedIn(messagesEl);
    if (text === lastPicked) return;
    lastPicked = text;
    if (!text) return;
    state.selection = { reply: true, picked: true, text, range: sel.getRangeAt(0).cloneRange() };
    renderSelection();
  }, 250);
};
messagesEl.addEventListener("pointerdown", () => { lastPicked = ""; }); // the same words can be selected again
messagesEl.addEventListener("click", (e) => {
  if (!state.selection?.picked || !getSelection().isCollapsed || e.target.closest("button, a, summary")) return;
  state.selection = null;
  renderSelection();
});
// Comment: the selected text becomes one of several passages for the next message, each with its own comment.
const passagesUi = createPassagesUi({ $, el, messagesEl, input, onChange: () => updateSendEnabled() });
function pinSelection(options) {
  const s = state.selection;
  let { range } = s;
  if (s.bubble && !range) { // Reply to a whole message
    range = document.createRange();
    range.selectNodeContents(s.bubble);
    range.setEndBefore(actionRow(s.bubble));
  }
  const from = s.reply ? "an earlier message in this chat" : `the page ${JSON.stringify(state.chips.get(s.tabId)?.title ?? "")} (tab ${s.tabId})`;
  state.selection = null;
  renderSelection();
  passagesUi.add({ text: s.text, from, range }, options);
}
const rememberButtons = new Set();
function updateRememberButtons() {
  for (const b of rememberButtons) b.hidden = !state.memoryEnabled;
}
function addRemember(bubble, text) {
  const btn = el("button", "msg-action msg-remember", "Remember…");
  btn.type = "button";
  btn.hidden = !state.memoryEnabled;
  btn.setAttribute("aria-label", "Remember a preference from this message");
  btn.onclick = () => openRememberForm(bubble, text, btn, () => {
    btn.textContent = "Remembered";
    setTimeout(() => { btn.textContent = "Remember…"; }, 1500);
  });
  rememberButtons.add(btn);
  actionRow(bubble).append(btn);
}
function forkChat(upTo, draft) { // messages [0, upTo) go into the branch; draft, if any, into the composer
  if (state.running || !state.currentChat) return;
  const src = state.currentChat;
  const kept = src.messages.slice(0, upTo).map((m) => {
    const copy = { ...m };
    if (hasOwn(copy, "citationSources") && isPlainObject(copy.citationSources)) {
      copy.citationSources = normalizeCitationSources(copy.citationSources);
    }
    if (hasOwn(copy, "webSources")) {
      if (isPlainObject(copy.webSources)) copy.webSources = normalizeWebSources(copy.webSources);
      else delete copy.webSources;
    }
    return copy;
  });
  const forkedDocSources = normalizeDocSources(src.docSources);
  const forkedDocUrl = src.docUrl ?? null;
  const forkedStyles = Array.isArray(src.styles) ? [...src.styles] : src.styles;
  newChat();
  Object.assign(state.currentChat, {
    title: `${src.title || "Chat"} (branch)`,
    messages: kept,
    docUrl: forkedDocUrl,
    ...(Object.keys(forkedDocSources).length ? { docSources: forkedDocSources } : {}),
    styles: forkedStyles,
  });
  if (kept.length) state.currentChat.carry = transcript(src.messages, { forkBoundary: kept.length });
  state.docUrl = state.currentChat.docUrl;
  state.docSources = normalizeDocSources(forkedDocSources);
  state.citationVersion++;
  renderStyles();
  if (kept.length) { messagesEl.replaceChildren(); renderMessages(kept); void saveCurrentChat(); }
  if (draft !== undefined) { input.value = draft; autosize(); updateSendEnabled(); input.focus(); }
}
// Another provider takes over the open chat: the view and its History entry stay, a new session gets the messages once.
// id can be the current provider: a retry after a failed start or a sign-in.
function switchProvider(id, retryBoundary) {
  resetSessionControls();
  voice.stopSpeaking();
  finalizeTurnTrace("provider_switch");
  flushPendingTraceFrames();
  const chat = state.currentChat, left = state.provider;
  closeHistory();
  $("banner").hidden = true;
  if (state.sessionId) send({ type: "close_session", sessionId: state.sessionId });
  lastPrewarm = 0;
  state.provider = id;
  state.sessionId = null;
  state.cur = null;
  state.signInNote = "";
  state.configOptions = [];
  state.pendingConfig.clear();
  state.laterConfig.clear();
  state.sessionConfigApplied = false;
  state.webSources = null;
  state.citationVersion++;
  state.tools.clear();
  state.perms.clear();
  state.resuming = state.autoRestore = false; // a reopen still in flight must not fall back to the provider just left
  resetFrameGate();
  setReadOnly(false);
  for (const m of chat.messages) if (m.role === "assistant") m.provider ??= left; // Save as .md names who gave each answer
  const carry = retryBoundary === undefined ? transcript(chat.messages, { taskBrief: taskBriefOf(chat) }) : transcript(chat.messages.slice(0, retryBoundary));
  Object.assign(chat, { provider: id, remoteSessionId: null, carry, updatedAt: Date.now() });
  void saveCurrentChat();
  renderProviders();
  renderSettings();
  if (id !== left) {
    const note = el("div", "msg notice", `Switched to ${PROVIDERS.find((p) => p.id === id).label}`);
    note.setAttribute("role", "status");
    stickyScroll(() => messagesEl.append(note));
  }
  send({ type: "new_session", provider: id });
  state.sessionPending = true;
  updateSendEnabled();
  input.focus(); // the pressed button was just replaced
}

let retryTurn = null;
let retryButtons = [];
function removeRetryButtons() {
  for (const button of retryButtons) button.remove();
  retryButtons = [];
}
function clearRetry() {
  removeRetryButtons();
  retryTurn = null;
}
const retryProviders = () => shownProviders().filter(p => p.id !== state.provider && state.status[p.id]?.installed && state.status[p.id].signIn !== "signed_out").slice(0, 3);
function offerRetry() {
  const providers = retryProviders();
  removeRetryButtons();
  if (!providers.length) return clearRetry();
  retryTurn.bubble ??= assistant().el;
  for (const provider of providers) {
    const button = el("button", "msg-action msg-retry", `Try with ${provider.label}`);
    button.type = "button";
    button.onclick = () => retryButtons.includes(button) && retryWith(provider.id);
    retryButtons.push(button);
    actionRow(retryTurn.bubble).append(button);
  }
}
// A PDF viewer rewrites #page=N while the user scrolls; that is still the same page to ask about.
const withoutPdfPage = (url) => String(url ?? "").replace(/#(?:[^#]*&)?page=\d+.*$/i, "");
async function samePages(pages) {
  const tabs = await queryTabs({}).catch(() => []);
  return pages.every(page => tabs.some(tab => tab.id === page.id && withoutPdfPage(tab.url) === withoutPdfPage(page.url)));
}
const PAGE_CHANGED = "A page from this question changed or closed. Choose the pages and ask again.";
async function retryWith(id) {
  const turn = retryTurn;
  if (!turn || state.running || state.disconnected) return;
  removeRetryButtons();
  turn.bubble = null;
  const msg = { ...turn.prompt };
  if (turn.missingView) {
    clearRetry();
    return showError("The earlier screen image is no longer available. Attach it again to retry.");
  }
  if (msg.tabs?.length) {
    const same = await samePages(msg.tabs);
    if (retryTurn !== turn) return;
    if (!same) {
      clearRetry();
      return showError(PAGE_CHANGED);
    }
  }
  try {
    // The first prompt consumed large uploads. Send fresh parts from the original files.
    if (msg.attachments?.some(a => a.uploadId)) {
      msg.attachments = [...await processAttachments(turn.files), ...msg.attachments.slice(turn.files.length)];
    }
  } catch {
    if (retryTurn === turn) {
      clearRetry();
      showError("The attachment is no longer available. Attach it again to retry.");
    }
    return;
  }
  if (retryTurn !== turn || state.disconnected || !retryProviders().some(p => p.id === id)) return;
  continueBtn?.remove();
  continueBtn = null;
  switchProvider(id, turn.index);
  retryTurn = turn;
  turn.replaying = true;
  const carry = state.currentChat.carry;
  if (carry) msg.text = withCarry(carry, msg.text);
  const trace = startTurnTrace(id);
  if (trace) msg.traceId = trace.traceId;
  showOutgoing(id, carry ? [...turn.parts, "the earlier conversation"] : turn.parts);
  setRunning(true);
  state.queued = msg;
  if (trace) markTurnQueued(trace);
}
const withCarry = (carry, text) => `<earlier-conversation>\nThis chat continues an earlier conversation. Its messages so far, oldest first:\n${carry}\n</earlier-conversation>\n\n${text}`;
const CONTINUE_PROMPT = "Continue exactly where your last reply stopped, without repeating any of it.";
let continueBtn = null; // only the latest stopped reply can be continued
function addContinue(bubble) {
  const btn = continueBtn = el("button", "msg-action msg-continue", "Continue");
  btn.type = "button";
  btn.setAttribute("aria-label", "Continue the answer where it stopped");
  btn.onclick = () => { if (!state.running) sendAs(CONTINUE_PROMPT); };
  actionRow(bubble).append(btn);
}

// ---- task state (task-state.js): kept per chat so an interrupted multi-step task can be resumed ----
const taskBriefOf = (chat) => (chat?.task ? formatTaskBrief(chat.task) : undefined);
const taskMessages = (chat) => (chat?.messages ?? []).filter((m) => !m.resume); // the resume message repeats the brief
const RESUME_TEXT = "Resume the task from where it stopped.";
function sendAs(text) { // sent like a typed message; the user's draft comes back after
  const draft = input.value, passages = passagesUi.take(); // submit() takes the composer text synchronously
  input.value = text;
  void submit();
  input.value = draft;
  passagesUi.restore(passages);
  autosize();
}

// A message that starts a task, or follows one: track it; inFlight marks a turn that has not finished (restart recovery).
function trackTaskTurn(chat) {
  const messages = taskMessages(chat);
  if (!chat.task && !isTaskLike(messages)) return;
  let task = updateTaskFromMessages(chat.task, messages);
  for (const t of [...state.chips.values()].slice(0, 3)) task = recordSource(task, { kind: "tab", id: t.id, title: t.title, url: t.url });
  chat.task = { ...task, inFlight: true };
}

// background.js tool_event: an action is "uncertain" from its start until the page reports back.
function recordTaskTool(m) {
  const chat = state.currentChat;
  if (!chat || m.sessionId !== state.sessionId || state.watchTurn) return;
  const mutating = m.tool === "click" || m.tool === "type" || m.tool === "navigate";
  if (mutating || m.tool === "scroll" || m.uncertain) clearRetry();
  if (!chat.task) {
    if (!mutating || m.phase !== "start") return;
    chat.task = { ...updateTaskFromMessages(null, taskMessages(chat)), inFlight: true };
  }
  const args = m.acted ? { ...m.args, role: m.acted.role, name: m.acted.name } : m.args;
  let task = recordToolCall(chat.task, { tool: m.tool, args, phase: m.phase, callId: m.callId, uncertain: m.uncertain === true, dry: m.dry === true });
  if (m.phase === "ok" && m.args?.docId != null) task = recordSource(task, { kind: "doc", id: m.args.docId, pages: m.args.pages });
  chat.task = task;
  if (mutating) void saveCurrentChat(); // a panel closed mid-action still knows the action may have happened
}

// The turn ended: keep the model's progress note (an untrusted hint) and why it stopped.
function settleTask(m, progress) {
  const chat = state.currentChat;
  if (!chat || (!chat.task?.inFlight && !progress)) return false;
  let task = chat.task ?? updateTaskFromMessages(null, taskMessages(chat));
  if (progress) task = setProgress(task, progress);
  else if (m.stopReason === "end_turn") { task = { ...task }; delete task.progress; } // finished: an old "next step" must not come back in a later brief
  task = m.stopReason === "end_turn" ? markCompleted(task) : markInterrupted(task, m.disconnected ? "disconnect" : m.stopReason);
  delete task.inFlight;
  chat.task = task;
  return true;
}
const canResume = (task) => Boolean(task?.interruption && task.interruption.reason !== "length" && (task.steps.length || task.progress?.next || task.progress?.open?.length || task.interruption.reason === "restart"));

// Resume Task, unlike Continue, starts from the saved task state, not from the cut-off text: the user checks the brief first.
function addResumeTask(bubble) {
  continueBtn?.remove();
  const btn = continueBtn = el("button", "msg-action msg-continue msg-resume", "Resume task");
  btn.type = "button";
  btn.setAttribute("aria-label", "Resume the interrupted task from its saved state");
  btn.onclick = () => openResumeCard(btn);
  if (bubble) return void actionRow(bubble).append(btn);
  const note = el("div", "msg notice", "This task was interrupted. ");
  note.append(btn);
  messagesEl.append(note);
}

function openResumeCard(btn) {
  const chat = state.currentChat;
  if (!chat?.task || state.running || document.querySelector(".resume-task")) return;
  const area = el("textarea");
  area.value = formatTaskBrief(chat.task);
  area.maxLength = TASK_BRIEF_MAX_CHARS;
  area.rows = 10;
  area.setAttribute("aria-label", "Task brief to send");
  const go = el("button", "primary", "Resume");
  const cancel = el("button", "", "Cancel");
  go.type = cancel.type = "button";
  const card = el("div", "perm resume-task", el("strong", "", "Resume this task"),
    el("div", "note", "The assistant gets this brief. Edit anything that is wrong. Actions whose outcome is unknown are checked first, never repeated, and every new action still needs your approval."),
    area, el("div", "row", go, cancel));
  card.setAttribute("role", "group");
  card.setAttribute("aria-label", "Resume task");
  cancel.onclick = () => { card.remove(); btn.focus(); };
  go.onclick = () => {
    if (state.running || state.currentChat !== chat) return;
    state.resumeBrief = buildResumePrompt({ ...chat.task, brief: area.value.trim().slice(0, TASK_BRIEF_MAX_CHARS) }); // used once, never stored
    card.remove();
    sendAs(RESUME_TEXT);
    state.resumeBrief = null; // submit takes it synchronously; one it refused must not ride on a later message
  };
  stickyScroll(() => messagesEl.append(card));
  area.focus();
}

function saveFile(name, text, type) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([text], { type }));
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
}
const chatFileName = (chat) => (chat?.title || "chat").replace(/[\\/:*?"<>|\n]+/g, " ").trim().slice(0, 80) || "chat";

// Tables in a finished answer: get the data out as CSV, or the dated rows into a calendar.
function addTableActions(root) {
  root.querySelectorAll(".table-wrap").forEach((wrap, n) => {
    const rows = tableRows(wrap.querySelector("table"));
    const save = (text, type, ext) => saveFile(`${chatFileName(state.currentChat)} table ${n + 1}.${ext}`, text, type);
    const row = el("div", "table-actions");
    const add = (label, aria, onclick) => { const b = el("button", "msg-action", label); b.type = "button"; b.setAttribute("aria-label", aria); b.onclick = onclick; row.append(b); };
    add("Download CSV", "Download this table as CSV", () => save(toCsv(rows), "text/csv;charset=utf-8", "csv"));
    const ics = toIcs(rows);
    if (ics) add(`Add to calendar (${ics.count})`, `Add ${ics.count} ${ics.count === 1 ? "event" : "events"} from this table to your calendar (.ics)`, () => save(ics.text, "text/calendar;charset=utf-8", "ics"));
    wrap.after(row);
  });
}

// Copy whole answer: same feedback as the code block's .code-copy, on the finished message.
function addCopyAnswer(bubble, text) {
  const btn = el("button", "msg-copy", "Copy");
  btn.type = "button";
  btn.setAttribute("aria-label", "Copy answer");
  btn.onclick = () => copyFrom(btn, text);
  actionRow(bubble).append(btn);
}

function addPart(node) {
  const cur = assistant();
  cur.seg = null;
  stickyScroll(() => cur.el.append(node));
}

let renderTimer = 0;
function renderDirty() {
  clearTimeout(renderTimer);
  renderTimer = 0;
  const cur = state.cur;
  if (!cur) return;
  if (cur.citationVersion !== state.citationVersion) {
    cur.citationVersion = state.citationVersion;
    for (const seg of cur.segments) {
      if (seg.kind !== "text") continue;
      seg.stableLength = seg.stableNodes = 0;
      cur.dirty.add(seg);
    }
  }
  const citationCtx = currentCitationContext();
  let sawVisibleText = false;
  stickyScroll(() => {
    for (const seg of cur.dirty) {
      if (seg.kind === "text") {
        const progress = {};
        const fragment = renderMarkdown(seg.raw.slice(seg.stableLength), citationCtx, progress);
        while (seg.el.childNodes.length > seg.stableNodes) seg.el.childNodes[seg.stableNodes].remove();
        seg.el.append(fragment);
        seg.stableLength += progress.stableLength;
        seg.stableNodes += progress.stableNodes;
        if (
          activeTurnTrace &&
          !activeTurnTrace.answerFrameStarted &&
          !sawVisibleText &&
          !state.watchTurn &&
          cur.el.isConnected !== false &&
          !cur.el.hidden &&
          !seg.el.hidden &&
          typeof seg.el.textContent === "string" &&
          seg.el.textContent.trim().length > 0
        ) {
          sawVisibleText = true;
        }
      } else {
        seg.textNode.appendData(seg.raw.slice(seg.renderedLength));
        seg.renderedLength = seg.raw.length;
      }
    }
    cur.dirty.clear();
  });
  if (sawVisibleText) scheduleTurnFirstVisible(cur.el);
}

function refreshCurrentMarkdown() {
  if (!state.cur) return;
  state.cur.citationVersion = state.citationVersion;
  for (const seg of state.cur.segments) {
    if (seg.kind !== "text") continue;
    seg.stableLength = seg.stableNodes = 0;
    state.cur.dirty.add(seg);
  }
  renderDirty();
}

function appendDelta(kind, text) {
  const cur = assistant();
  if (cur.seg?.kind !== kind) {
    let body;
    if (kind === "text") {
      body = el("div", "md");
      cur.el.append(body);
    } else {
      body = el("div");
      const d = el("details", "thinking", el("summary", "", "Thinking"), body);
      cur.el.append(d);
    }
    cur.seg = { kind, el: body, raw: "", stableLength: 0, stableNodes: 0, renderedLength: 0 };
    cur.segments.push(cur.seg);
    if (kind !== "text") {
      cur.seg.textNode = document.createTextNode("");
      body.append(cur.seg.textNode);
    }
  }
  cur.seg.raw += text;
  if (kind === "text") {
    cur.allRawText = (cur.allRawText || "") + text;
  }
  cur.dirty.add(cur.seg);
  // Completed blocks are retained; batch only the changing tail for smooth updates.
  const mutableLength = cur.seg.raw.length - cur.seg.stableLength;
  renderTimer ||= setTimeout(renderDirty, kind === "text" ? Math.min(250, 30 + (mutableLength >> 8)) : 30);
}

const TOOL_ICON = { running: "…", done: "✓", failed: "✗" };
function toolStatus(m) {
  let line = state.tools.get(m.callId);
  if (!line) {
    line = el("div", "tool", el("span", "ico"), el("span", "title"), el("span", "sr"));
    line.firstChild.setAttribute("aria-hidden", "true");
    state.tools.set(m.callId, line);
    addPart(line);
    const read = readingLabel(m.title);
    if (read) addOutgoingReading(read);
  }
  line.className = `tool ${m.status}`;
  line.children[0].textContent = TOOL_ICON[m.status];
  line.children[1].textContent = m.title;
  line.children[2].textContent = ` (${m.status})`;
  actRefresh();
}

function permissionRequest(m) {
  const respond = (allow) => {
    send({ type: "permission_response", requestId: m.requestId, allow });
    settle(allow ? "Allowed" : "Denied");
  };
  const clearMarks = () => globalThis.chrome?.runtime?.sendMessage?.({ type: "aisp_stop_marks" })?.catch?.(() => {}); // the box drawn for this card
  const allowBtn = el("button", "primary", "Allow");
  const denyBtn = el("button", "", "Deny");
  allowBtn.type = denyBtn.type = "button";
  allowBtn.onclick = () => respond(true);
  denyBtn.onclick = () => respond(false);
  const result = el("span", "note");
  const card = el("div", "perm", el("strong", "", m.title));
  if (m.risk === "irreversible") { // an action that can't be taken back: say so before the buttons
    card.classList.add("irreversible");
    card.append(el("div", "warn", "Can't be undone"));
  }
  if (m.detail) card.append(el("pre", "", m.detail));
  card.append(el("div", "row", allowBtn, denyBtn, result));
  card.setAttribute("role", "group");
  card.setAttribute("aria-label", "Permission request");
  function settle(text) {
    allowBtn.disabled = denyBtn.disabled = true;
    result.textContent = text;
    state.perms.delete(m.requestId);
    if (text !== "Allowed") clearMarks();
    actRefresh();
  }
  state.perms.set(m.requestId, settle);
  actRefresh();
  addPart(card);
}

function turnDone(m) {
  if (renderTimer || (state.cur && state.cur.citationVersion !== state.citationVersion)) {
    clearTimeout(renderTimer);
    renderDirty();
  }
  for (const settle of [...state.perms.values()]) settle("Expired");
  if (state.watchTurn) { // a Watch check's reply: the watch reads it, and it stays out of the chat
    const done = state.watchTurn;
    state.watchTurn = null;
    done(m);
    state.cur?.el.remove();
    state.cur = null;
    state.webSources = null;
    return setRunning(false);
  }
  const lessons = takeSiteLessons(state.cur);
  const taskChanged = settleTask(m, takeTaskProgress(state.cur));
  if (m.stopReason === "end_turn") viewReuse.confirm(); else viewReuse.drop(); // reuse only a screenshot the model surely got
  if (m.stopReason === "cancelled") addPart(el("div", "note", "Stopped."));
  if (state.cur?.allRawText && state.currentChat) {
    state.currentChat.messages.push({
      role: "assistant",
      text: state.cur.allRawText,
      ...currentCitationContext(),
      time: Date.now(),
    });
    state.currentChat.updatedAt = Date.now();
    saveCurrentChat();
  } else if (taskChanged) void saveCurrentChat();
  const resumeTask = m.stopReason !== "end_turn" && state.sessionId && canResume(state.currentChat?.task);
  if (state.running && retryTurn) {
    const failed = m.stopReason === "error" || !state.cur?.allRawText.trim();
    const steps = state.currentChat?.task?.steps;
    const uncertain = Array.isArray(steps) && steps.some(step => step?.status === "uncertain");
    if (failed && !m.disconnected && m.stopReason !== "cancelled" && !uncertain) {
      if (!state.cur?.allRawText.trim()) addPart(el("div", "note", "No answer received."));
      offerRetry();
    } else clearRetry();
  }
  state.cur?.el.removeAttribute("aria-busy");
  // The session has it now. A stopped turn may never have reached the model: repeating the messages beats losing them.
  if (m.stopReason !== "error" && m.stopReason !== "cancelled" && state.currentChat?.carry) { delete state.currentChat.carry; saveCurrentChat(); }
  const cur = state.cur;
  if (cur?.allRawText) stickyScroll(() => { // the buttons must not push a followed transcript off the bottom
    addCopyAnswer(cur.el, cur.allRawText);
    voice.addReadAloud(cur.el, cur.allRawText);
    addReply(cur.el, cur.allRawText);
    addTableActions(cur.el);
    if (state.currentChat) {
      const i = state.currentChat.messages.length - 1;
      addMsgAction(cur.el, "Fork", "Continue from here in a new branch", () => forkChat(i + 1));
    }
    // A reply that stopped early (Stop, an error, the length limit) can be picked up where it left off, as in the Claude app.
    if (m.stopReason !== "end_turn" && state.sessionId && !resumeTask) addContinue(cur.el);
  });
  if (resumeTask) stickyScroll(() => addResumeTask(cur?.el));
  void routinesUi.afterTurn(cur?.el ?? null, lessons, m.stopReason, state.currentChat?.messages.findLast((x) => x.role === "user")?.text);
  state.cur = null;
  state.webSources = null;
  setRunning(false);
  settlePendingFrame(m);
  const outcome = typeof m.stopReason === "string" && m.stopReason ? m.stopReason : "unknown";
  finalizeTurnTrace(outcome, {
    waitForFrame: outcome !== "cancelled" && outcome !== "error",
    expectedTraceId: m.traceId,
  });
  if (cur?.allRawText && m.stopReason !== "cancelled" && m.stopReason !== "error") {
    void voice.onReplyFinished(cur.el, cur.allRawText);
  }
}

// The agent's site-lessons block (guide.ts) is offered as site notes instead of being shown, saved or exported.
function takeSiteLessons(cur) {
  const { text, lessons } = splitSiteLessons(cur?.allRawText);
  if (!lessons.length) return lessons;
  cur.allRawText = text;
  for (const seg of cur.segments) if (seg.kind === "text") seg.raw = splitSiteLessons(seg.raw).text;
  refreshCurrentMarkdown();
  return lessons;
}

// The agent's task-progress block (guide.ts) goes into the chat's task state, not the answer.
function takeTaskProgress(cur) {
  if (!cur?.allRawText) return null;
  const { text, progress } = splitTaskProgress(cur.allRawText);
  if (text === cur.allRawText) return null;
  cur.allRawText = text;
  for (const seg of cur.segments) if (seg.kind === "text") seg.raw = splitTaskProgress(seg.raw).text;
  refreshCurrentMarkdown();
  return progress;
}

const routinesUi = createRoutinesUi({
  stickyScroll, messagesEl, actionRow, setBusy: setRunning, isBusy: () => state.running, runTool: executeTool, endTakeover,
  ask: sendAs,
  tab: async (tabId) => (tabId !== undefined ? getTab(tabId) : (await queryTabs({ active: true, lastFocusedWindow: true }))[0]),
});

function setRunning(r) {
  state.running = r;
  $("fresh-chat").disabled = r;
  actRefresh();
  if (!r) hideOutgoing();
  $("send").hidden = r;
  $("stop").hidden = !r;
  updateSendEnabled();
  renderProviders(); // the other providers lock while a reply is on its way
}

// ---- what leaves your computer: one line above the composer while the turn runs ----
let outgoing = null; // { provider, parts, extra } from the message being sent until the turn ends
function renderOutgoing() {
  const line = $("outgoing");
  if (!line) return;
  stickyScroll(() => { // the line taking height from the transcript must not push a followed transcript off the bottom
    line.textContent = outgoing ? describeOutgoing(outgoing) : "";
    line.hidden = !outgoing;
  });
}
function showOutgoing(provider, parts) {
  outgoing = { provider, parts, extra: [] };
  renderOutgoing();
}
function addOutgoingReading(label) {
  if (!outgoing || outgoing.extra.includes(label)) return;
  outgoing.extra.push(label);
  renderOutgoing();
}
function hideOutgoing() {
  outgoing = null;
  renderOutgoing();
}

function updateSendEnabled() {
  const save = document.getElementById("save-chat");
  if (save) save.disabled = !state.currentChat?.messages?.length;
  if (state.isReadOnly || state.disconnected) {
    $("send").disabled = true;
    return;
  }
  const hasText = Boolean(input.value.trim().length > 0);
  const hasAttachments = state.attachments.length > 0;
  // A prompt may wait for a session that is starting, but not for one that will never come (signed out, failed).
  $("send").disabled = keyMissing() || (!state.sessionId && !state.sessionPending) || (!hasText && !hasAttachments && !isSharingScreen && !passagesUi.hasComment());
  updateAttachCapabilities();
  updateShareCapabilities();
}

function setReadOnly(ro) {
  state.isReadOnly = ro;
  input.disabled = ro;
  voice.setDisabled(ro);
  if (ro) {
    input.placeholder = "Couldn't reopen with the AI — start a new chat to continue";
    $("send").disabled = true;
    const attBtn = $("attach-btn");
    if (attBtn) attBtn.disabled = true;
    const shareBtn = $("share-screen-btn");
    if (shareBtn) shareBtn.disabled = true;
  } else {
    input.placeholder = "Ask about this page (@ tabs, / skills)";
    updateSendEnabled();
    updateAttachCapabilities();
    updateShareCapabilities();
  }
}

const FULL_DOC_ID = /^[0-9a-f]{64}$/;
const hasOwn = (obj, key) => Object.prototype.hasOwnProperty.call(obj, key);
const isPlainObject = (v) => Boolean(v) && typeof v === "object" && !Array.isArray(v);
const docAliasOf = (docId) => `d-${docId.slice(0, 12)}`;

function normalizeSourceTitle(title) {
  return typeof title === "string" ? title.trim().slice(0, 500) : "";
}

function safeSourceUrl(raw) {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    const u = new URL(trimmed);
    if (u.protocol !== "http:" && u.protocol !== "https:" && u.protocol !== "file:") return null;
    return u.href;
  } catch {
    return null;
  }
}

function normalizeSources(raw, keyPattern) {
  const out = {};
  if (!isPlainObject(raw)) return out;
  for (const key of Object.keys(raw)) {
    if (!keyPattern.test(key)) continue;
    const entry = raw[key];
    if (!isPlainObject(entry)) continue;
    const url = safeSourceUrl(entry.url);
    const title = normalizeSourceTitle(entry.title);
    out[key] = { ...(url ? { url } : {}), ...(title ? { title } : {}) };
  }
  return out;
}

function normalizeDocSources(raw) { return normalizeSources(raw, FULL_DOC_ID); }
function normalizeCitationSources(raw) { return normalizeSources(raw, CITATION_ALIAS_KEY); }

function normalizeWebSources(raw) {
  const out = {};
  if (!isPlainObject(raw)) return out;
  for (const key of Object.keys(raw)) {
    if (!isValidWebSourceKey(key)) continue;
    const entry = raw[key];
    if (!isPlainObject(entry)) continue;
    if (!WEB_SOURCE_STATUSES.has(entry.status)) continue;
    const url = safeWebSourceUrl(entry.url);
    const title = normalizeSourceTitle(entry.title);
    out[key] = { ...(title ? { title } : {}), ...(url ? { url } : {}), status: entry.status };
  }
  return out;
}

function buildCitationSources(docSources) {
  const byAlias = new Map();
  for (const docId of Object.keys(docSources || {})) {
    if (!FULL_DOC_ID.test(docId)) continue;
    const alias = docAliasOf(docId);
    let list = byAlias.get(alias);
    if (!list) byAlias.set(alias, list = []);
    list.push(docSources[docId]);
  }
  const out = {};
  for (const [alias, entries] of byAlias) {
    // On prefix collision leave an empty entry so the alias stays unresolved and cannot
    // shrink citationSources.size to 1 (which would let a bare [p. N] jump to another doc).
    if (entries.length !== 1) {
      out[alias] = {};
      continue;
    }
    const entry = entries[0];
    const url = safeSourceUrl(entry.url);
    const title = normalizeSourceTitle(entry.title);
    out[alias] = { ...(url ? { url } : {}), ...(title ? { title } : {}) };
  }
  return out;
}

function currentCitationContext() {
  const citationSources = buildCitationSources(state.docSources);
  const web = state.webSources !== null ? { webSources: normalizeWebSources(state.webSources) } : {};
  if (Object.keys(citationSources).length > 0) return { citationSources, ...web };
  return { docUrl: state.docUrl ?? null, ...web };
}

function messageCitationContext(msg) {
  const web = msg && hasOwn(msg, "webSources") && isPlainObject(msg.webSources)
    ? { webSources: normalizeWebSources(msg.webSources) }
    : {};
  if (msg && hasOwn(msg, "citationSources") && isPlainObject(msg.citationSources)) {
    return { citationSources: normalizeCitationSources(msg.citationSources), ...web };
  }
  if (msg && hasOwn(msg, "docUrl")) {
    return { docUrl: msg.docUrl === null ? null : safeSourceUrl(msg.docUrl), ...web };
  }
  return { docUrl: state.docUrl, ...web };
}

function handleComparisonSources(m) {
  if (!state.sessionId || m.sessionId !== state.sessionId) return;
  state.webSources = normalizeWebSources(m.sources);
  state.citationVersion++;
  if (state.cur) refreshCurrentMarkdown();
}

function hasSourceUrl(docSources, targetUrl) {
  const normalized = safeSourceUrl(targetUrl);
  if (!normalized) return false;
  const base = normalized.split("#")[0];
  for (const docId of Object.keys(docSources || {})) {
    const u = safeSourceUrl(docSources[docId]?.url);
    if (u && (u === normalized || u.split("#")[0] === base)) return true;
  }
  return false;
}

function handleDocumentReady(m) {
  const safeSrcUrl = safeSourceUrl(m.source);
  const hasDocId = typeof m.docId === "string" && FULL_DOC_ID.test(m.docId);
  const title = normalizeSourceTitle(m.title);
  let changed = false;

  if (hasDocId) {
    const prev = hasOwn(state.docSources, m.docId) ? state.docSources[m.docId] : null;
    const mergedUrl = prev?.url || safeSrcUrl || null;
    const mergedTitle = prev?.title || title || "";
    const next = { ...(mergedUrl ? { url: mergedUrl } : {}), ...(mergedTitle ? { title: mergedTitle } : {}) };
    if (!prev || (prev.url ?? null) !== (next.url ?? null) || (prev.title ?? "") !== (next.title ?? "")) {
      state.docSources[m.docId] = next;
      if (state.currentChat) state.currentChat.docSources = normalizeDocSources(state.docSources);
      changed = true;
    }
    const hasLegacyAssistant = Boolean(state.currentChat?.messages?.some(
      (msg) => msg.role === "assistant" && !hasOwn(msg, "citationSources") && !hasOwn(msg, "docUrl"),
    ));
    if (safeSrcUrl && !state.docUrl && !hasLegacyAssistant) {
      state.docUrl = safeSrcUrl;
      if (state.currentChat) state.currentChat.docUrl = safeSrcUrl;
      changed = true;
    }
  } else if (safeSrcUrl && !Object.keys(state.docSources).length) {
    if (state.docUrl !== safeSrcUrl) {
      state.docUrl = safeSrcUrl;
      if (state.currentChat) state.currentChat.docUrl = safeSrcUrl;
      changed = true;
    }
  }

  if (changed) {
    state.citationVersion++;
    if (state.currentChat) saveCurrentChat();
  }
  stickyScroll(() => {
    messagesEl.querySelector(".empty")?.remove();
    const chip = el("div", "doc-ready-chip",
      el("span", "doc-chip-icon", "📄"),
      el("span", "doc-chip-text", `Converted: ${m.title} (${m.pages} pages)`),
    );
    messagesEl.append(chip);
  });
  if (state.cur) {
    refreshCurrentMarkdown();
  }
}

// Clickable citations navigation
messagesEl.addEventListener("click", (e) => {
  const cit = e.target.closest("a.citation-link, a[data-page]");
  if (cit) {
    e.preventDefault();
    const url = cit.dataset.url || cit.href;
    openOrFocusTab(url);
  }
});

async function openOrFocusTab(targetUrl) {
  if (!targetUrl) return;
  if (isMock || !globalThis.chrome?.tabs?.query) {
    openUrl(targetUrl);
    return;
  }
  try {
    const tabs = await chrome.tabs.query({});
    const targetBase = targetUrl.split("#")[0];
    const existing = tabs.find((t) => asLocalPdf(t).url?.split("#")[0] === targetBase);
    if (existing) {
      await chrome.tabs.update(existing.id, { active: true, url: localPdfFile(existing.url) ? localPdfUrl(targetUrl) : targetUrl });
      if (existing.windowId && chrome.windows?.update) {
        await chrome.windows.update(existing.windowId, { focused: true }).catch(() => {});
      }
    } else {
      await chrome.tabs.create({ url: targetUrl });
    }
  } catch (err) {
    console.error("Failed to open or focus tab:", err);
    openUrl(targetUrl);
  }
}

// Stop and Escape share this: cancel the running turn (or drop a still-queued prompt).
function stopTurn() {
  clearRetry();
  voice.stopSpeaking();
  if (routinesUi.playing) return routinesUi.stop();
  if (state.queued) return dropQueued("cancelled");
  clearPendingFrame();
  if (state.sessionId) {
    markTurnCancelRequested();
    send({ type: "cancel", sessionId: state.sessionId });
  }
}
$("stop").onclick = stopTurn;
// Esc twice within a second stops the AI from anywhere in the panel (the composer already stops on one Esc), as it does in a tab the AI is driving.
let lastEsc = 0;
addEventListener("keydown", (e) => {
  if (e.key !== "Escape" || e.repeat) return;
  if (e.timeStamp - lastEsc < 1000 && state.running) stopTurn();
  lastEsc = e.timeStamp;
});

// ---- history UI ----
function formatDate(ts) {
  if (!ts) return "";
  const d = new Date(ts);
  const now = new Date();
  if (d.toDateString() === now.toDateString()) {
    return d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  }
  return d.toLocaleDateString([], { month: "short", day: "numeric" });
}

function openHistory() {
  const view = $("history-view");
  if (!view) return;
  view.hidden = false;
  $("history-btn").setAttribute("aria-expanded", "true");
  const search = $("history-search");
  if (search) {
    search.value = "";
    search.focus();
  }
  renderHistoryList();
}

function closeHistory() {
  const view = $("history-view");
  if (!view || view.hidden) return; // newChat() calls this too: nothing to close, and focus must not move
  view.hidden = true;
  historyChats = null;
  const btn = $("history-btn");
  btn.setAttribute("aria-expanded", "false");
  const active = document.activeElement;
  if (view && (active === document.body || view.contains(active))) btn.focus();
}

$("history-btn").onclick = openHistory;
$("history-close").onclick = closeHistory;
$("history-search").addEventListener("input", () => renderHistoryList(true));
// Escape closes History wherever focus is inside the panel (search, list row, …).
window.addEventListener("keydown", (e) => {
  const view = $("history-view");
  if (e.key === "Escape" && view && !view.hidden) {
    e.preventDefault();
    closeHistory();
  }
});

let historyChats = null; // the chats History shows, so typing in its search does not read them all from storage on every key
async function renderHistoryList(searching = false) {
  const list = $("history-list");
  if (!list) return;
  let chats = searching ? historyChats : null;
  try {
    chats ??= await readChats(chatStorage);
    historyChats = $("history-view")?.hidden ? null : chats;
  } catch {
    list.replaceChildren(el("li", "history-empty", "Could not read chat history. Try again."));
    return;
  }
  const q = ($("history-search")?.value || "").trim().toLowerCase();
  const filtered = q
    ? chats.filter((c) =>
        (c.title && c.title.toLowerCase().includes(q)) ||
        (c.messages && c.messages.some((m) => m.text && m.text.toLowerCase().includes(q))),
      )
    : chats;

  if (filtered.length === 0) {
    list.replaceChildren(el("li", "history-empty", q ? "No matching chats found." : "No chat history yet."));
    return;
  }

  list.replaceChildren(
    ...filtered.map((chat) => {
      const item = el("li", "history-item");
      item.dataset.id = chat.id;

      const titleSpan = el("span", "history-item-title", chat.title || "Untitled chat");
      const providerLabel = PROVIDERS.find((p) => p.id === chat.provider)?.label || chat.provider;
      const metaSpan = el("span", "history-item-meta", `${providerLabel} · ${formatDate(chat.updatedAt || chat.createdAt)}`);
      const mainDiv = el("button", "history-item-main", titleSpan, metaSpan);
      mainDiv.type = "button";

      const renameBtn = el("button", "history-rename-btn", "Rename");
      renameBtn.type = "button";
      renameBtn.title = "Rename chat";
      renameBtn.setAttribute("aria-label", `Rename chat ${chat.title || "Untitled"}`);

      const deleteBtn = el("button", "history-delete-btn", "Delete");
      deleteBtn.type = "button";
      deleteBtn.title = "Delete chat";
      deleteBtn.setAttribute("aria-label", `Delete chat ${chat.title || "Untitled"}`);

      const actionsDiv = el("div", "history-item-actions", renameBtn, deleteBtn);

      // Reopening the chat whose answer is still arriving would close its session and lose the answer.
      mainDiv.onclick = () => (state.running && chat.id === state.currentChat?.id ? closeHistory() : openChat(chat));

      renameBtn.onclick = (e) => {
        e.stopPropagation();
        const inputEdit = el("input", "history-rename-input");
        inputEdit.type = "text";
        inputEdit.value = chat.title || "";
        inputEdit.setAttribute("aria-label", "Chat name");
        const saveBtn = el("button", "primary", "Save");
        saveBtn.type = "button";
        const cancelBtn = el("button", "", "Cancel");
        cancelBtn.type = "button";
        const box = el("div", "history-rename-box", inputEdit, saveBtn, cancelBtn);

        const doSave = async () => {
          const val = inputEdit.value.trim().slice(0, 60);
          if (val) {
            await renameChat(chat.id, val);
          } else {
            renderHistoryList();
          }
        };

        saveBtn.onclick = (se) => {
          se.stopPropagation();
          doSave();
        };
        cancelBtn.onclick = (ce) => {
          ce.stopPropagation();
          renderHistoryList();
        };
        inputEdit.onkeydown = (ke) => {
          if (ke.key === "Enter") {
            ke.preventDefault();
            doSave();
          } else if (ke.key === "Escape") {
            ke.preventDefault();
            renderHistoryList();
          }
        };

        item.replaceChildren(box);
        inputEdit.focus();
        inputEdit.select();
      };

      deleteBtn.onclick = async (e) => {
        e.stopPropagation();
        if (window.confirm(`Delete chat "${chat.title || "Untitled"}"?`)) {
          await deleteChat(chat.id);
        }
      };

      item.append(mainDiv, actionsDiv);
      return item;
    }),
  );
}

async function renameChat(id, newTitle) {
  const trimmed = newTitle.trim().slice(0, 60);
  if (!trimmed) return;
  try {
    const saved = await patchChat(id, (chat) => {
      chat.title = trimmed;
      chat.updatedAt = Date.now();
    }, chatStorage);
    if (saved && state.currentChat?.id === id) {
      state.currentChat.title = trimmed;
    }
  } catch {
    $("history-note").textContent = "Could not rename the chat. Try again.";
    return;
  }
  await renderHistoryList();
}

async function deleteChat(id) {
  if (pendingChatDeletes.has(id)) return;
  try {
    const deletion = removeChat(id, chatStorage);
    pendingChatDeletes.set(id, deletion);
    await deletion;
  } catch {
    $("history-note").textContent = "Could not delete the chat. Try again.";
    return;
  } finally {
    pendingChatDeletes.delete(id);
  }
  if (state.currentChat?.id === id) {
    state.cur = null; // an answer still arriving goes with its chat
    newChat();
  }
  await renderHistoryList();
}

// History lives only in this extension's storage, so a file of chats (rebuilt, or from another install) comes back here.
async function importChats(file) {
  const note = $("history-note");
  try {
    const parsed = JSON.parse(await file.text());
    if (!Array.isArray(parsed)) throw new Error("Expected a list of chats.");
    const isMessage = (m) => (m?.role === "user" || m?.role === "assistant") && typeof m.text === "string";
    const candidates = parsed.filter((c) => typeof c?.id === "string" && PROVIDERS.some((p) => p.id === c.provider) && Array.isArray(c.messages) && c.messages.every(isMessage))
      .map((c) => {
        const sanitized = { ...c, remoteSessionId: null, docUrl: (c.docUrl && safeUrl(c.docUrl)) || null }; // no agent holds these sessions
        delete sanitized.webSources;
        const docSources = normalizeDocSources(c.docSources);
        if (Object.keys(docSources).length) sanitized.docSources = docSources;
        else delete sanitized.docSources;
        sanitized.messages = c.messages.map((m) => {
          const msg = { ...m };
          if (hasOwn(msg, "citationSources")) {
            if (isPlainObject(msg.citationSources)) msg.citationSources = normalizeCitationSources(msg.citationSources);
            else delete msg.citationSources;
          }
          if (hasOwn(msg, "webSources")) {
            if (isPlainObject(msg.webSources)) msg.webSources = normalizeWebSources(msg.webSources);
            else delete msg.webSources;
          }
          if (hasOwn(msg, "docUrl")) {
            msg.docUrl = msg.docUrl === null ? null : (safeSourceUrl(msg.docUrl) || null);
          }
          return msg;
        });
        return sanitized;
      });
    const added = await addChats(candidates, chatStorage);
    note.textContent = `Imported ${added.length} of ${parsed.length} chats.`;
  } catch {
    note.textContent = "Could not import that file. No chats changed.";
  }
  await renderHistoryList();
}

async function backupChats() {
  const note = $("history-note");
  try {
    const chats = await readChats(chatStorage);
    if (!chats.length) {
      note.textContent = "There are no chats to back up.";
      return;
    }
    saveFile(`ai-side-panel-chats-${new Date().toISOString().slice(0, 10)}.json`, JSON.stringify(chats), "application/json");
    note.textContent = `Backed up ${chats.length} ${chats.length === 1 ? "chat" : "chats"}.`;
  } catch {
    note.textContent = "Could not back up chats. Try again.";
  }
}
$("history-import").onclick = () => $("history-file").click();
$("history-file").onchange = (e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) void importChats(f); };
$("history-backup").onclick = backupChats;

async function openChat(chat) {
  keepPartialAnswer();
  resetSessionControls();
  voice.stopSpeaking();
  clearTimeout(renderTimer);
  renderTimer = 0;
  finalizeTurnTrace("chat_switched");
  flushPendingTraceFrames();
  closeHistory();
  routinesUi.leave();
  if (state.sessionId) send({ type: "close_session", sessionId: state.sessionId });
  state.queued = null;
  lastPrewarm = 0;
  state.currentChat = chat;
  renderStyles();
  state.provider = chat.provider;
  state.sessionId = null;
  state.cur = null;
  state.signInNote = "";
  state.chips.clear();
  state.autoTabId = null;
  state.autoDismissed = false;
  state.configOptions = [];
  state.pendingConfig.clear();
  state.laterConfig.clear();
  state.sessionConfigApplied = false;
  state.docUrl = safeSourceUrl(chat.docUrl) || null;
  state.docSources = normalizeDocSources(chat.docSources);
  state.webSources = null;
  state.citationVersion++;
  state.resuming = true;
  resetFrameGate();
  setReadOnly(false);
  clearAttachments();
  renderProviders();
  renderSettings();
  state.selection = null; // a quote belongs to the chat being left
  passagesUi.take();
  state.skippedSiteNotes.clear();
  rememberButtons.clear();
  siteNoteEditor?.close();
  renderSelection();
  renderChips();
  state.tools.clear();
  state.perms.clear();
  setRunning(false);

  // Keep active-tab discovery ahead of acquisition, including very fast resumes.
  queryTabs({ active: true, lastFocusedWindow: true }).then((t) => setAutoTab(t[0]), () => {});
  // The helper can resume while this window rebuilds the saved transcript.
  // Rendering is synchronous, so session callbacks still see the complete history.
  awaitingKey = keyMissing() ? chat : null;
  state.sessionPending = !awaitingKey;
  try {
    if (!state.sessionPending) state.resuming = false; // the bar asks for the key
    else if (chat.remoteSessionId) {
      send({ type: "resume_session", provider: chat.provider, remoteSessionId: chat.remoteSessionId });
    } else {
      if (chat.messages?.length) chat.carry ??= transcript(chat.messages, { taskBrief: taskBriefOf(chat) }); // nothing to resume: the new session gets them once
      send({ type: "new_session", provider: chat.provider });
    }
  } catch (error) {
    // A port can die before onDisconnect runs; keep the saved conversation readable.
    onMessage({ type: "error", message: error?.message || "Could not reconnect to the helper." });
  }

  // Re-render messages
  messagesEl.replaceChildren();
  renderMessages(chat.messages || []);
  viewReuse.drop();
  if (chat.task?.inFlight) { // the panel closed or reloaded mid-turn
    const task = markInterrupted(chat.task, "restart");
    delete task.inFlight;
    chat.task = task;
    void saveCurrentChat();
  }
  if (canResume(chat.task)) addResumeTask(chat.messages.at(-1)?.role === "assistant" ? [...messagesEl.querySelectorAll(".msg.assistant")].at(-1) : null);
  if (!chat.messages?.length) {
    setEmpty("No messages in this chat.");
  } else {
    messagesEl.querySelector(".empty")?.remove();
  }
  updateSendEnabled();
  attachWatch();
}

function renderMessages(messages) {
  messages.forEach((msg, i) => {
    if (msg.role === "user") {
      addUser(msg.text, msg.attachments, quoteParts(msg), i);
    } else if (msg.role === "assistant") {
      const bubble = el("div", "msg assistant");
      bubble.setAttribute("aria-label", "Assistant");
      bubble.setAttribute("role", "article");
      const mdDiv = el("div", "md");
      mdDiv.append(renderMarkdown(msg.text, messageCitationContext(msg)));
      bubble.append(mdDiv);
      if (msg.text) { addCopyAnswer(bubble, msg.text); voice.addReadAloud(bubble, msg.text); addReply(bubble, msg.text); }
      addTableActions(bubble);
      addMsgAction(bubble, "Fork", "Continue from here in a new branch", () => forkChat(i + 1));
      messagesEl.append(bubble);
    }
  });
}

// ---- scheduled prompt results: background.js records them, Settings asks for one to be opened ----
const GONE = "This answer is no longer in History.";
const panelWindow = !isMock ? globalThis.chrome?.windows?.getCurrent().then((w) => w.id, () => null) : null;
let opening = Promise.resolve(); // one open at a time, so a request never starts a second session beside the restore
let runNotice = null;
let earlyOpen = null; // chosen while still connecting: restoreOrNew opens it instead of the last chat

const answering = () => { // unlike a click in History, a result can be opened from outside the chat: never cut an answer off
  if (state.running) showError("Wait for this answer to finish or press Stop, then open the result.");
  return state.running;
};

async function openSavedChat(id) {
  if (answering()) return;
  const chat = await readChat(id, chatStorage);
  if (!chat) return showError(GONE);
  await openChat(chat);
}
const queueOpen = (task) => {
  opening = opening.then(task).catch(() => showError("Could not open this answer. Try again from History."));
};

async function takeOpenRequest() {
  try {
    const { openChatRequest: request } = await chrome.storage.session.get("openChatRequest");
    if (!request || request.windowId !== await panelWindow) return null;
    await chrome.storage.session.remove("openChatRequest");
    return Date.now() - request.at < 30_000 ? request.chatId : null;
  } catch {
    return null;
  }
}

function showRunNotice(notice) {
  runNotice = notice;
  $("run-notice").hidden = !notice;
  if (!notice) return;
  const text = notice.ok ? `${notice.name} has finished.` : `${notice.name} did not finish: ${notice.error}`;
  $("run-notice-text").textContent = notice.more ? `${text} (and ${notice.more} more in Settings)` : text;
  $("run-notice-open").hidden = !(notice.ok && notice.chatId);
}
function clearRunNotice() {
  showRunNotice(null);
  chrome.storage.local.remove("scheduleNotice")?.catch(() => {});
  chrome.action?.setBadgeText({ text: "" }).catch?.(() => {});
  input.focus(); // the pressed button is gone with the notice
}
$("run-notice-dismiss").onclick = clearRunNotice;
$("run-notice-open").onclick = () => {
  if (answering()) return;
  const { chatId } = runNotice;
  clearRunNotice();
  if (state.started) queueOpen(() => openSavedChat(chatId));
  else earlyOpen = chatId;
};
if (!isMock && globalThis.chrome?.storage?.session) {
  // Before the helper has started, restoreOrNew takes the request.
  chrome.storage.session.onChanged.addListener((changes) => {
    if (changes.openChatRequest?.newValue && state.started) queueOpen(async () => {
      const id = await takeOpenRequest();
      if (id) await openSavedChat(id);
    });
  });
}
if (!isMock && globalThis.chrome?.storage?.local) {
  Promise.resolve(chrome.storage.local.get(["scheduleNotice"]))
    .then((r) => { if (r?.scheduleNotice) showRunNotice(r.scheduleNotice); }, () => {});
}

// ---- sessions ----
async function restoreOrNew() {
  const wanted = earlyOpen ?? (!isMock && globalThis.chrome?.storage?.session ? await takeOpenRequest() : null);
  earlyOpen = null;
  const asked = wanted ? await readChat(wanted, chatStorage).catch(() => null) : null;
  if (asked) return openChat(asked);
  await restoreLast();
  if (asked === undefined) showError(GONE); // after restoreLast: newChat hides the banner
}

async function restoreLast() {
  let chat;
  try {
    const id = localStorage.getItem(OPEN_CHAT_KEY);
    chat = id && await readChat(id, chatStorage);
  } catch {
    newChat({ keepOpenChat: true });
    showError("Could not reopen the last chat. Try again from History.");
    return;
  }
  if (chat?.messages?.length && Date.now() - (chat.updatedAt || chat.createdAt || 0) < RESTORE_MS) { state.autoRestore = true; return openChat(chat); }
  newChat();
}

function newChat({ keepOpenChat = false } = {}) {
  voice.stopSpeaking();
  state.autoRestore = false;
  if (!keepOpenChat) {
    try { localStorage.removeItem(OPEN_CHAT_KEY); } catch {}
  }
  clearTimeout(renderTimer);
  renderTimer = 0;
  keepPartialAnswer();
  if (keyMissing()) state.provider = (shownProviders().find((p) => state.status[p.id]?.installed) ?? PROVIDERS[0]).id;
  const early = !state.currentChat && state.queued; // sent while the panel still said "Connecting…"
  const earlyRetry = early && retryTurn;
  resetSessionControls();
  if (earlyRetry) retryTurn = earlyRetry;
  if (!early) finalizeTurnTrace("chat_reset");
  flushPendingTraceFrames();
  closeHistory();
  $("banner").hidden = true;
  routinesUi.leave();
  if (state.sessionId) send({ type: "close_session", sessionId: state.sessionId });
  state.queued = null;
  lastPrewarm = 0;
  state.sessionId = null;
  state.cur = null;
  state.signInNote = "";
  state.chips.clear();
  state.autoTabId = null;
  state.configOptions = [];
  state.pendingConfig.clear();
  state.laterConfig.clear();
  state.sessionConfigApplied = false;
  state.docUrl = null;
  state.docSources = {};
  state.webSources = null;
  state.citationVersion++;
  state.resuming = false;
  resetFrameGate();
  setReadOnly(false);
  clearAttachments();
  renderSettings();
  state.selection = null; // a quote belongs to the chat being left
  passagesUi.take();
  state.skippedSiteNotes.clear();
  rememberButtons.clear();
  siteNoteEditor?.close();
  renderSelection();
  renderChips();
  state.tools.clear();
  state.perms.clear();
  setRunning(false);
  setEmpty("Starting session…");
  renderProviders();
  state.autoDismissed = false;

  state.currentChat = {
    id: `chat_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
    provider: state.provider,
    remoteSessionId: null,
    title: "New chat",
    createdAt: Date.now(),
    updatedAt: Date.now(),
    messages: [],
    docUrl: null,
  };
  renderStyles();
  if (early) {
    const text = early.typed ?? stripViewNote(early.text);
    state.queued = early;
    state.currentChat.title = text.slice(0, 60) || "New chat";
    state.currentChat.messages.push({ role: "user", text, attachments: (early.attachments || []).map((a) => ({ name: a.name, kind: a.kind })), time: Date.now() });
    addUser(text, early.attachments || []);
    setRunning(true);
  }
  saveCurrentChat();

  queryTabs({ active: true, lastFocusedWindow: true }).then((t) => setAutoTab(t[0]), () => {});
  send({ type: "new_session", provider: state.provider });
  state.sessionPending = true;
  updateSendEnabled();
  attachWatch();
}
$("new-chat").onclick = newChat;

/** The chat as Markdown: answers are already Markdown, so they go in as written. */
function chatMarkdown(chat) {
  const who = (id) => PROVIDERS.find((p) => p.id === id)?.label ?? id;
  const when = new Date(chat.createdAt || Date.now()).toLocaleString();
  return [`# ${chat.title || "Chat"}`, `*${who(chat.provider)} · ${when}*`, ...(chat.messages || []).map((m) => {
    const files = m.attachments?.length ? `\n\n*Attached: ${m.attachments.map((a) => a.name).join(", ")}*` : "";
    const quote = m.quote ? `${m.quote.replace(/^/gm, "> ")}\n\n` : "";
    return m.role === "user" ? `## You\n\n${quote}${m.text}${files}` : `## ${who(m.provider ?? chat.provider)}\n\n${m.text}`;
  })].join("\n\n") + "\n";
}
$("save-chat").onclick = () => {
  const chat = state.currentChat;
  if (chat?.messages?.length) saveFile(`${chatFileName(chat)}.md`, chatMarkdown(chat), "text/markdown");
};

// ---- incoming messages ----
let configQueue = Promise.resolve();
function onMessage(m) {
  // Drop events from a previous / not-yet-started session.
  if ("sessionId" in m && m.sessionId !== undefined && m.sessionId !== state.sessionId && m.type !== "session_started") return;
  switch (m.type) {
    case "hello_ack":
      if (m.version !== PROTOCOL_VERSION) showError(`Helper protocol version ${m.version} does not match the panel (${PROTOCOL_VERSION}).`);
      break;
    case "providers": {
      state.status = Object.fromEntries(m.providers.map((p) => [p.id, p]));
      if (retryTurn?.bubble) offerRetry();
      const cur = state.status[state.provider];
      if (!state.started) {
        if (cur && !cur.installed) state.provider = shownProviders().find((p) => state.status[p.id]?.installed)?.id ?? state.provider;
        if (shownProviders().some((p) => state.status[p.id]?.installed)) {
          state.started = true;
          opening = restoreOrNew().catch((err) => console.error("Could not restore the last chat:", err));
        } else {
          showError("No AI is ready yet. Set one up in Settings.");
          state.sessionPending = false;
          dropQueued("no_providers");
          setEmpty("");
        }
      }
      // Signed in for a chat that was waiting on it: carry on. An empty chat waits for New chat, as it always has.
      if (cur?.signIn === "signed_in" && state.signInNote && !state.sessionId && !state.sessionPending && state.currentChat?.messages?.length) switchProvider(state.provider);
      if (cur?.signIn === "signed_in") state.signInNote = "";
      // The list comes after the helper has the new key, so the chat that waited for it can open now.
      if (awaitingKey && awaitingKey === (state.currentChat ?? "new") && !keyMissing() && !state.sessionId && !state.sessionPending) {
        const chat = awaitingKey;
        awaitingKey = null;
        if (chat.messages?.length) void openChat(chat); else newChat();
      }
      renderProviders();
      break;
    }
    case "sign_in_required":
      if (m.provider !== state.provider) break;
      if (!state.sessionId) state.sessionPending = false;
      dropQueued("sign_in_required");
      updateSendEnabled();
      if (m.url && safeUrl(m.url)) {
        openUrl(safeUrl(m.url));
        state.signInNote = "Sign-in page opened in a new tab. Finish there, then come back.";
      } else state.signInNote = "Sign in required.";
      renderSignIn();
      break;
    case "session_started":
      if (m.replaced && m.sessionId !== state.sessionId) break; // about a chat this panel has already left
      if (state.sessionId && m.sessionId === state.sessionId) { // the agent replaced a chat it never stored: keep history pointing at the new one
        if (state.currentChat) { state.currentChat.remoteSessionId = m.remoteSessionId; saveCurrentChat(); }
        break;
      }
      // The background closes a superseded request's session, but not one already on its way here when the user moved on.
      if (m.provider !== state.provider || state.sessionId) { send({ type: "close_session", sessionId: m.sessionId }); break; }
      state.sessionId = m.sessionId;
      state.sessionPending = false;
      resetFrameGate();
      state.promptCapabilities = m.promptCapabilities || { image: true, audio: false, embeddedContext: true };
      state.sessionConfigApplied = false;
      state.resuming = false; state.autoRestore = false;
      setReadOnly(false);
      applyAsk(); // a right-click selection that opened the panel: the chat's tabs are set up now
      // The helper reports sign-in only when the panel connects, before any session ("unknown"): a session means signed in.
      if (state.status[m.provider]) { state.status[m.provider].signIn = "signed_in"; renderProviders(); }
      if (state.currentChat) {
        state.currentChat.remoteSessionId = m.remoteSessionId;
        state.currentChat.provider = m.provider;
        saveCurrentChat();
      }
      if (!PROVIDERS.find((p) => p.id === m.provider).key) dropPendingImages(); // for those it depends on the model, which session_config brings
      updateAttachCapabilities();
      updateShareCapabilities();
      if (!state.currentChat?.messages?.length && !messagesEl.querySelector(".doc-ready-chip")) {
        setEmpty("Ask about this page. Type @ to add other tabs.");
      } else {
        messagesEl.querySelector(".empty")?.remove();
      }
      updateSendEnabled();
      break;
    case "document_ready":
      handleDocumentReady(m);
      break;
    case "comparison_sources":
      handleComparisonSources(m);
      break;
    case "page_selection": // text highlighted on a tab (selection.js): one in this chat, or the one being viewed
      if (state.chips.has(m.tabId) || m.tabId === shownTabId) void showSelection(m.tabId, m.text);
      break;
    case "external_read":
      externalReadNotice?.handle(m);
      break;
    case "context_trimmed": {
      viewReuse.invalidate({ chatId: state.currentChat?.id }); // an earlier screenshot may be gone with the trimmed turns
      const q = (l) => l.map((t) => `"${t}"`).join(", ");
      const parts = [m.cut.length && `Truncated: only part of ${q(m.cut)} fit`, m.omitted.length && `Omitted: ${q(m.omitted)} did not fit`].filter(Boolean);
      // The API providers have no tools to read more with (helper.ts usesApiAdapter).
      const rest = ["nvidia", "openrouter"].includes(state.provider) ? "this AI cannot read the rest" : "the assistant can read the rest on demand";
      const note = el("div", "msg notice", `${parts.join("; ")}; ${rest}.`);
      note.setAttribute("role", "status");
      stickyScroll(() => messagesEl.append(note));
      break;
    }
    case "session_config":
      configQueue = configQueue.then(() => handleSessionConfig(m)).catch(err => console.error("Could not apply session settings:", err));
      break;
    case "context_usage":
      if (m.sessionId === state.sessionId) showContextUsage(m);
      break;
    case "text_delta":
      appendDelta("text", m.text);
      break;
    case "thought_delta":
      appendDelta("thought", m.text);
      break;
    case "tool_status":
      toolStatus(m);
      break;
    case "tool_event": // background.js: a browser tool call started or finished
      recordTaskTool(m);
      break;
    case "context_focus": { // helper.ts: only the asked section of a PDF went with this question (focusQuestion)
      if (m.sessionId !== state.sessionId) break;
      const pages = m.fromPage === m.toPage ? `page ${m.fromPage}` : `pages ${m.fromPage}–${m.toPage}`;
      const note = el("div", "msg notice", `Sent only ${m.label} (${pages}) of "${m.title}". `);
      const whole = el("button", "msg-action", "Use whole document");
      whole.type = "button";
      whole.setAttribute("aria-label", "Ask again with the whole document");
      whole.onclick = () => {
        const last = taskMessages(state.currentChat).filter((x) => x.role === "user").at(-1);
        if (state.running || !last?.text) return;
        whole.disabled = true;
        state.wholeDocOnce = true;
        if (last.quote) state.selection = { reply: true, text: last.quote };
        sendAs(last.text);
        state.wholeDocOnce = false;
      };
      note.append(whole);
      note.setAttribute("role", "status");
      stickyScroll(() => messagesEl.append(note));
      break;
    }
    case "tool_done": // background.js: a finished browser tool call, kept to offer saving the steps as a routine
      routinesUi.record(m);
      break;
    case "permission_request":
      permissionRequest(m);
      break;
    case "turn_done":
      turnDone(m);
      break;
    case "error":
      if ((m.helperLost || / disconnected; start a new session/.test(m.message || "")) && reconnectChat(m.helperLost)) break; // helper.ts
      viewReuse.invalidate({ chatId: state.currentChat?.id }); // e.g. earlier history could not be read: no screenshot to point back to
      // The chat restored on reopen can still be live in another panel (OPEN_CHAT_KEY is shared): nobody asked for it
      // here, so start a fresh chat instead of leaving the panel stuck on "Starting session…".
      if (state.autoRestore && /another panel/i.test(m.message || "")) { newChat(); break; }
      // The AI no longer has this chat, or never had a turn of it (a branch closed before its first message): carry on in a
      // new session that gets the saved messages once, as a branch does.
      if (state.resuming && /could not reopen this chat/i.test(m.message || "") && state.currentChat?.messages?.length) { // helper.ts resumeSession
        state.resuming = false;
        const chat = state.currentChat, waiting = state.queued;
        if (!chat.carry) {
          // A question already waiting was built without the earlier messages, and is itself the last saved one.
          chat.carry = transcript(waiting ? chat.messages.slice(0, -1) : chat.messages, { taskBrief: taskBriefOf(chat) });
          if (waiting && chat.carry) {
            waiting.typed ??= chat.messages.at(-1).text; // what goes back into the composer if it cannot be sent
            waiting.text = withCarry(chat.carry, waiting.text);
          }
        }
        send({ type: "new_session", provider: chat.provider });
        break;
      }
      showError(m.message, m.helperMissing);
      if (!state.sessionId) { state.sessionPending = false; dropQueued("session_error"); updateSendEnabled(); }
      // The turn cannot finish (session or helper gone): give the composer back instead of a stuck Stop button.
      else if (state.running && (!m.sessionId || /disconnect|Session not found|start a new|prompt failed/i.test(m.message))) turnDone({ stopReason: "error" });
      if (state.resuming) {
        state.resuming = false;
        setReadOnly(true);
        showError(/another panel/i.test(m.message || "") ? m.message : "Couldn't reopen with the AI — start a new chat to continue");
      }
      if (state.pendingConfig.size > 0) {
        state.pendingConfig.clear();
        renderSettings();
        dropQueued("config_error"); // the prompt was waiting on this setting: return it to the composer to retry
      }
      break;
    // tool_call is handled by the background and never reaches the panel.
  }
}
port.onMessage.addListener(onMessage);
// The helper program or the AI's own program stopped: start it again and go on in the same chat, with the composer as it
// was. False when it stopped again within 30 s: then the error is shown and New chat tries again.
let lastLoss = 0;
function reconnectChat(helperLost) {
  const chat = state.currentChat;
  if (!chat || state.isReadOnly || Date.now() - lastLoss < 30_000) return false;
  lastLoss = Date.now();
  if (state.running) turnDone({ stopReason: "error", disconnected: true });
  dropQueued("session_error");
  if (state.sessionId && !helperLost) send({ type: "close_session", sessionId: state.sessionId }); // else the background still sees this chat as open
  state.sessionId = null;
  state.pendingConfig.clear();
  state.laterConfig.clear();
  state.sessionConfigApplied = false;
  state.sessionPending = true;
  state.resuming = !!(chat.messages?.length && chat.remoteSessionId);
  if (state.resuming) send({ type: "resume_session", provider: chat.provider, remoteSessionId: chat.remoteSessionId });
  else {
    if (chat.messages?.length) chat.carry ??= transcript(chat.messages, { taskBrief: taskBriefOf(chat) });
    send({ type: "new_session", provider: chat.provider });
  }
  updateSendEnabled();
  showError(`${helperLost ? "The helper program" : PROVIDERS.find((p) => p.id === chat.provider)?.label} stopped and was started again. If its last answer was cut off, ask again.`);
  return true;
}
const RECONNECT_KEY = "reconnects", DRAFT_KEY = "draft";
port.onDisconnect.addListener(async () => {
  void globalThis.chrome?.runtime?.lastError;
  clearPendingFrame();
  finalizeTurnTrace("disconnected");
  flushPendingTraceFrames();
  turnDone({ stopReason: "error", disconnected: true }); // expire permission cards and clear aria-busy, not just the Stop button
  externalReadNotice?.reset();
  state.disconnected = true; // the port is dead: keep further prompts in the composer
  voice.setDisabled(true);
  updateSendEnabled();
  // The background worker went away (Chrome stops idle MV3 workers; the extension was reloaded). Reload the panel:
  // restore-on-reopen brings the chat back and the draft is kept. Twice within 10 s means it is not coming back.
  try {
    const last = JSON.parse(sessionStorage.getItem(RECONNECT_KEY) || "null");
    const n = last && Date.now() - last.t < 10_000 ? last.n : 0;
    if (n < 2 && typeof location.reload === "function") {
      sessionStorage.setItem(RECONNECT_KEY, JSON.stringify({ n: n + 1, t: Date.now() }));
      sessionStorage.setItem(DRAFT_KEY, input.value);
      await saveCurrentChat().catch(() => {});
      return location.reload();
    }
  } catch {}
  showError("Lost connection to the extension background. Close and reopen the panel.");
});
try { const draft = sessionStorage.getItem(DRAFT_KEY); if (draft) { input.value = draft; sessionStorage.removeItem(DRAFT_KEY); } } catch {}

// ---- tab chips ----
const MAX_TABS = 10; // Gemini in Chrome references at most 10 tabs per chat
const TAB_LIMIT_NOTE = `Limit reached: a chat can use at most ${MAX_TABS} tabs. Remove one to add another.`;
function renderChips() {
  if (state.chips.size < MAX_TABS) $("tab-note").textContent = "";
  if (state.selection && !state.chips.has(state.selection.tabId)) renderSelection();
  $("chips").replaceChildren(
    ...[...state.chips.values()].map((t) => {
      const x = el("button", "", "×");
      x.type = "button";
      x.setAttribute("aria-label", `Remove tab: ${t.title}`);
      x.onclick = () => {
        state.chips.delete(t.id);
        if (t.id === state.autoTabId) {
          state.autoTabId = null;
          state.autoDismissed = true;
        }
        renderChips();
        input.focus();
      };
      const name = el("span", "", t.title || t.url || `Tab ${t.id}`);
      name.title = t.url ?? "";
      return el("li", "", name, x);
    }),
  );
  renderSiteNotes();
}

function activeSiteNotes() {
  return matchingSiteNotesForTabs([...state.chips.values()], state.siteNotes)
    .filter((n) => !state.skippedSiteNotes.has(n.host));
}
function renderSiteNotes() {
  const list = $("site-notes");
  if (!list) return;
  list.replaceChildren(...activeSiteNotes().map((n) => {
    const x = el("button", "", "×");
    x.type = "button";
    x.setAttribute("aria-label", `Don't include site note for ${n.host}`);
    x.title = "Don't include for this message";
    x.onclick = () => { state.skippedSiteNotes.add(n.host); renderSiteNotes(); };
    const label = el("span", "", `Site note: ${n.host}`);
    label.title = n.note;
    return el("li", "", label, x);
  }));
}
async function refreshSiteNotes() {
  state.siteNotes = await readSiteNotes();
  state.siteNotesLoaded = true;
  renderSiteNotes();
}
async function refreshMemoryEnabled() {
  state.memoryEnabled = await isMemoryEnabled();
  updateRememberButtons();
}
async function getCurrentTabHost() {
  const chipUrl = state.autoTabId != null ? state.chips.get(state.autoTabId)?.url : null;
  if (hostFromUrl(chipUrl)) return hostFromUrl(chipUrl);
  if (!isMock && shownTabId != null && globalThis.chrome?.tabs?.get) {
    const tab = await chrome.tabs.get(shownTabId).catch(() => null);
    if (hostFromUrl(tab?.url)) return hostFromUrl(tab.url);
  }
  const [active] = await queryTabs({ active: true, lastFocusedWindow: true }).catch(() => []);
  return hostFromUrl(active?.url);
}
const siteNoteEditor = createSiteNoteEditor({
  getCurrentHost: getCurrentTabHost,
  getNotes: () => state.siteNotes,
  onChange: async (host) => { state.skippedSiteNotes.delete(host); await refreshSiteNotes(); },
  showNote: (msg) => { const n = $("tab-note"); if (n) n.textContent = msg; },
});

function setAutoTab(tab) {
  if (state.autoDismissed) return;
  if (state.autoTabId != null) state.chips.delete(state.autoTabId);
  state.autoTabId = null;
  if (tab && !state.chips.has(tab.id)) {
    if (state.chips.size >= MAX_TABS) $("tab-note").textContent = `The current tab was not added. ${TAB_LIMIT_NOTE}`;
    else {
      state.chips.set(tab.id, tab);
      state.autoTabId = tab.id;
    }
  }
  renderChips();
}

// A chat belongs to the tab it was used on, as in Gemini in Chrome: another tab gets its own new chat (instead of its
// page joining the old conversation), and coming back reopens that tab's chat. An empty chat just follows the tab.
const tabChats = new Map(); // tabId -> { chat id, tabs the user added with @ }, for this panel's lifetime
let shownTabId = null;
async function tabActivated(tab) {
  if (tab.url?.startsWith(chrome.runtime.getURL(""))) return; // the panel's own page opened in a tab is not a site
  const left = shownTabId;
  shownTabId = tab.id;
  watchPdf(tab.id);
  if (state.running) return; // an answer is streaming: leave the chat (and its tab) alone
  if (state.currentChat?.messages?.length && left != null) {
    tabChats.set(left, { id: state.currentChat.id, tabs: [...state.chips.keys()].filter((id) => id !== state.autoTabId) });
  }
  const own = tabChats.get(tab.id);
  if (own && own.id !== state.currentChat?.id) {
    let chat;
    try {
      chat = await readChat(own.id, chatStorage);
    } catch {
      if (shownTabId === tab.id) {
        shownTabId = left;
        showError("Could not open the chat for this tab. Try again.");
      }
      return;
    }
    if (shownTabId !== tab.id || state.running) return;
    if (chat) {
      await openChat(chat);
      for (const t of await Promise.all(own.tabs.map((id) => getTab(id).catch(() => null)))) if (t && state.chips.size < MAX_TABS) state.chips.set(t.id, t);
      return renderChips();
    }
  }
  if (state.currentChat?.messages?.length && own?.id !== state.currentChat.id) return newChat();
  setAutoTab(tab);
  prewarm(1000); // a PDF tab is fetched before the question
}

if (!isMock && chrome.tabs?.onActivated) {
  queryTabs({ active: true, lastFocusedWindow: true }).then((t) => { shownTabId ??= t[0]?.id ?? null; watchPdf(shownTabId); }, () => {});
  let panelWindow = null; // the side panel belongs to one window; tab switches elsewhere are not ours
  chrome.windows?.getCurrent?.().then((w) => { panelWindow = w.id; }, () => {});
  chrome.tabs.onActivated.addListener(({ tabId, windowId }) => { if (panelWindow == null || windowId === panelWindow) getTab(tabId).then(tabActivated, () => {}); });
  // Keep chips current when a tab navigates (the chip shows the page the AI will read).
  chrome.tabs.onUpdated?.addListener((tabId, change, tab) => {
    if (state.chips.has(tabId) && (change.title || change.url)) { state.chips.set(tabId, asLocalPdf(tab)); renderChips(); }
    if (tabId === shownTabId && change.status === "complete") watchPdf(tabId); // it may have become a PDF
  });
  chrome.tabs.onRemoved?.addListener((tabId) => {
    if (watchP) void watchUi().then((w) => w.tabClosed(tabId)).catch(() => {});
    if (!state.chips.delete(tabId)) return;
    if (tabId === state.autoTabId) state.autoTabId = null;
    renderChips();
  });
}

// ---- @-mention picker ----
let mention = null; // { start, q, items, index }
let tabsCache = null;
const listEl = $("mentions");

function closeMention() {
  mention = null;
  skill = null;
  listEl.hidden = true;
  listEl.setAttribute("aria-label", "Open tabs");
  input.setAttribute("aria-expanded", "false");
  input.removeAttribute("aria-activedescendant");
}

function renderMention() {
  const q = mention.q.toLowerCase();
  const full = state.chips.size >= MAX_TABS;
  mention.items = full ? [] : (tabsCache ?? [])
    .filter((t) => !state.chips.has(t.id) && `${t.title} ${t.url}`.toLowerCase().includes(q))
    .slice(0, 8);
  mention.index = Math.min(mention.index, Math.max(mention.items.length - 1, 0));
  listEl.replaceChildren(
    ...(mention.items.length
      ? mention.items.map((t, i) => {
          const li = el("li", "", t.title || t.url, el("small", "", t.url ?? ""));
          li.id = `mention-${i}`;
          li.setAttribute("role", "option");
          li.setAttribute("aria-selected", String(i === mention.index));
          li.onmousedown = (e) => e.preventDefault(); // keep focus in the textarea
          li.onclick = () => pickMention(t);
          return li;
        })
      : [el("li", "none", full ? TAB_LIMIT_NOTE : tabsCache ? "No matching tabs" : "Loading tabs…")]),
  );
  listEl.hidden = false;
  input.setAttribute("aria-expanded", "true");
  if (mention.items.length) input.setAttribute("aria-activedescendant", `mention-${mention.index}`);
  else input.removeAttribute("aria-activedescendant");
}

async function updateMention() {
  const pos = input.selectionStart;
  const m = /(^|\s)@([^\s@]*)$/.exec(input.value.slice(0, pos));
  if (!m) return closeMention();
  const fresh = !mention;
  mention = { start: pos - m[2].length - 1, q: m[2], index: fresh ? 0 : mention.index, items: [] };
  if (fresh) tabsCache = null;
  renderMention();
  if (fresh) {
    tabsCache = await queryTabs({}).catch(() => []);
    if (mention) renderMention();
  }
}

// ---- "/" skills picker (shares the mentions list element and its styling) ----
let skill = null; // { start, q, items, index }
let skillsCache = null;

function renderSkill() {
  const q = skill.q.toLowerCase();
  const found = (skillsCache ?? []).filter((s) => s.name.toLowerCase().includes(q));
  skill.items = [...found.filter((s) => !s.routine).slice(0, 20), ...found.filter((s) => s.routine).slice(0, 20)];
  skill.index = Math.min(skill.index, Math.max(skill.items.length - 1, 0));
  listEl.setAttribute("aria-label", "Skills");
  listEl.replaceChildren(
    ...(skill.items.length
      ? skill.items.flatMap((s, i) => {
          const li = el("li", "", s.style ? `${s.name} — ${chatStyles().includes(s.id) ? "on (pick to turn off)" : "stays on for this chat"}` : s.name);
          li.id = `mention-${i}`;
          li.setAttribute("role", "option");
          li.setAttribute("aria-selected", String(i === skill.index));
          li.onmousedown = (e) => e.preventDefault(); // keep focus in the textarea
          li.onclick = () => pickSkill(s);
          if (!s.routine) return [li];
          li.append(el("small", "", `Routine · ${s.steps.length} step${s.steps.length === 1 ? "" : "s"}`));
          if (skill.items[i - 1]?.routine) return [li];
          const heading = el("li", "group", "Routines");
          heading.setAttribute("role", "presentation");
          heading.onmousedown = (e) => e.preventDefault();
          return [heading, li];
        })
      : [el("li", "none", skillsCache ? "No matching skills" : "Loading skills…")]),
  );
  listEl.hidden = false;
  input.setAttribute("aria-expanded", "true");
  if (skill.items.length) input.setAttribute("aria-activedescendant", `mention-${skill.index}`);
  else input.removeAttribute("aria-activedescendant");
}

// Returns true when the caret is in a "/query" token (picker shown).
function updateSkill() {
  const pos = input.selectionStart;
  const m = /(^|\s)\/([^\s/]*)$/.exec(input.value.slice(0, pos));
  if (!m) return false;
  const fresh = !skill;
  skill = { start: pos - m[2].length - 1, q: m[2], index: fresh ? 0 : skill.index, items: [] };
  if (fresh) skillsCache = null;
  renderSkill();
  if (fresh) {
    Promise.all([import("./skills.js").then((s) => s.loadSkills()).catch(() => []), routinesUi.list()]).then(([list, routines]) => {
      skillsCache = [...list, ...routines];
      if (skill) renderSkill();
    });
  }
  return true;
}

// ---- selected text: highlighted on a tab in the chat, it goes with the next question, as in Gemini in Chrome ----
// Selecting on the tab being viewed is asking about it, so that tab joins the chat even if its chip was removed.
async function showSelection(tabId, text) {
  if (!text && state.selection?.reply) return; // a page losing its selection says nothing about a quoted message
  if (text && !state.chips.has(tabId)) {
    if (state.chips.size >= MAX_TABS) { $("tab-note").textContent = `The selected text was not added. ${TAB_LIMIT_NOTE}`; return; }
    const tab = await getTab(tabId).catch(() => null);
    if (!tab) return;
    state.chips.set(tab.id, tab);
    renderChips();
  }
  if (!state.chips.has(tabId)) return;
  state.selection = text ? { tabId, text } : null;
  renderSelection();
}
// Chrome's PDF viewer runs no content scripts, so selection.js never sees a selection there. The viewer answers
// {type: "getSelectedText"}, so while the panel is open the PDF tab being viewed is asked every 800 ms. Current Chrome
// (OOPIF viewer) keeps it in an <iframe> inside a closed shadow root that only an extension's isolated world can open;
// older Chrome has an <embed> whose postMessage exists only in the page world. Every frame is asked: a page can embed a PDF.
// The result: the text; false, a PDF that didn't answer (still loading, or busy); true, a local PDF; null, no PDF here.
function askPdfViewer(tabId, world, func) {
  return chrome.scripting.executeScript({ target: { tabId, allFrames: true }, world, func }).then((r) => {
    const all = r.map((f) => f.result ?? null);
    return all.find(Boolean) ?? all.find((a) => a !== null) ?? null;
  }, () => null);
}
// A reopened local PDF (local-pdf.js) is a page of this extension: scripting may not enter it, but the panel can reach its window.
const localPdfView = (tabId) => chrome.extension?.getViews?.({ tabId }).find((view) => localPdfFile(view.location.href)) ?? null;
async function readLocalPdfSelection(view) {
  if (view.document.contentType !== "application/pdf") return null; // the file is gone: background.js says so in the tab
  if (!view.document.body) return false; // still loading
  if (!view.readPdfSelection) await new Promise((resolve, reject) => {
    const script = view.document.createElement("script");
    script.src = chrome.runtime.getURL("local-pdf-view.js");
    script.onload = resolve;
    script.onerror = reject;
    view.document.head.append(script);
  });
  return view.readPdfSelection();
}
async function readPdfSelection(tabId) {
  const view = localPdfView(tabId);
  if (view) return readLocalPdfSelection(view).catch(() => false); // the tab is loading something else
  // The two functions run in the tab, so each one is self-contained.
  const oopif = await askPdfViewer(tabId, "ISOLATED", () => {
    if (document.contentType !== "application/pdf") return null;
    // The viewer answers only a window of the PDF's own origin. A local page's origin is "null", so Chrome drops the answer (local-pdf.js).
    if (location.protocol === "file:") return true;
    const root = [document.body, ...(document.body?.children ?? [])].map((e) => e && chrome.dom?.openOrClosedShadowRoot?.(e)).find(Boolean);
    const frame = root?.querySelector('iframe[type="application/pdf"]');
    if (!frame?.contentWindow) return false;
    return new Promise((resolve) => {
      const on = (e) => { if (typeof e.data?.selectedText === "string") { removeEventListener("message", on); resolve(e.data.selectedText); } };
      addEventListener("message", on);
      frame.contentWindow.postMessage({ type: "getSelectedText" }, "*");
      setTimeout(() => { removeEventListener("message", on); resolve(false); }, 1000);
    });
  });
  if (oopif !== false) return oopif;
  return (await askPdfViewer(tabId, "MAIN", () => {
    const embed = document.querySelector('embed[type="application/pdf"]');
    if (typeof embed?.postMessage !== "function") return null;
    return new Promise((resolve) => {
      const on = (e) => { if (typeof e.data?.selectedText === "string") { removeEventListener("message", on); resolve(e.data.selectedText); } };
      addEventListener("message", on);
      embed.postMessage({ type: "getSelectedText" });
      setTimeout(() => { removeEventListener("message", on); resolve(false); }, 1000);
    });
  })) ?? false;
}
// background.js reopens a local PDF as it opens. One still at its own address was open before the extension was loaded, or
// the person went back to it. It may hold typed-in form values, which reopening drops, so the person decides.
async function localPdfShown(tabId) {
  const gen = pdfGen;
  await new Promise((resolve) => setTimeout(resolve, 1000)); // background.js may be about to reopen it
  const tab = await chrome.tabs.get(tabId).catch(() => null);
  if (gen !== pdfGen || !isLocalPdf(tab?.url)) return;
  const button = el("button", "notice-link", "Reopen");
  button.type = "button";
  button.onclick = () => chrome.tabs.update(tabId, { url: localPdfUrl(tab.url) }).catch((e) => showError(`Couldn't reopen the PDF: ${e?.message || e}`));
  $("local-pdf").replaceChildren("To add text you select in this PDF, reopen it here. Anything typed into it and not saved is lost. ", button);
}
let pdfGen = 0;
function watchPdf(tabId) {
  const gen = ++pdfGen;
  $("local-pdf")?.replaceChildren();
  if (isMock || tabId == null) return;
  let last = "";
  const tick = async () => {
    if (gen !== pdfGen) return;
    if (!document.hidden) {
      const text = await readPdfSelection(tabId);
      if (gen !== pdfGen || text === null) return; // another tab is shown, or this one shows no PDF
      if (text === true) return void localPdfShown(tabId);
      if (text !== false) {
        const t = text.trim().slice(0, 20_000);
        if (t !== last) void showSelection(tabId, t);
        last = t;
      }
    }
    setTimeout(tick, 800);
  };
  void tick();
}
function renderSelection() {
  const s = state.selection;
  if (s && !s.reply && !state.chips.has(s.tabId)) state.selection = null; // its tab left the chat
  $("selection")?.replaceChildren(...(state.selection ? [(() => {
    const x = el("button", "", "×");
    x.type = "button";
    x.setAttribute("aria-label", s.reply && !s.picked ? "Don't include the quoted message" : "Don't include the selected text");
    x.onclick = () => { state.selection = null; renderSelection(); };
    const quote = el("span", "", `${s.reply && !s.picked ? "Replying to" : "Selected"}: “${state.selection.text.replace(/\s+/g, " ")}”`);
    quote.title = state.selection.text.slice(0, 1000);
    const comment = el("button", "", "Comment");
    comment.type = "button";
    comment.title = "Add a comment, then select more text";
    comment.onclick = () => pinSelection();
    return el("li", "", quote, comment, x);
  })()] : []));
}

// ---- answer styles: built-in skills that stay on for the whole chat, for every provider ----
const STYLE_TEXT = new Map(); // style id -> instructions, loaded once
import("./skills.js").then(({ BUILTIN_SKILLS }) => { for (const s of BUILTIN_SKILLS) if (s.style) STYLE_TEXT.set(s.id, { name: s.name, instructions: s.instructions }); renderStyles(); }).catch(() => {});
const chatStyles = () => (state.currentChat?.styles ?? []).filter((id) => STYLE_TEXT.has(id));
function renderStyles() {
  $("styles")?.replaceChildren(...chatStyles().map((id) => {
    const x = el("button", "", "×");
    x.type = "button";
    x.setAttribute("aria-label", `Turn off ${STYLE_TEXT.get(id).name}`);
    x.onclick = () => toggleStyle(id);
    return el("li", "", el("span", "", STYLE_TEXT.get(id).name), x);
  }));
}
function toggleStyle(id) {
  if (!state.currentChat) return;
  const on = new Set(state.currentChat.styles ?? []);
  if (on.has(id)) on.delete(id); else on.add(id);
  state.currentChat.styles = [...on];
  if (state.currentChat.messages.length) void saveCurrentChat();
  renderStyles();
}

function pickSkill(s) {
  if (s.style || s.routine) { // a style is switched on (or off) and a routine runs: neither is typed into the message
    const pos = input.selectionStart;
    input.value = input.value.slice(0, skill.start) + input.value.slice(pos);
    input.setSelectionRange(skill.start, skill.start);
    closeMention();
    autosize();
    updateSendEnabled();
    return s.routine ? void routinesUi.play(s) : toggleStyle(s.id);
  }
  const pos = input.selectionStart;
  const before = input.value.slice(0, skill.start);
  const after = input.value.slice(pos);
  // Text typed before the slash becomes {selection}; it is consumed only if the prompt uses it.
  const uses = s.prompt.includes("{selection}");
  const text = s.prompt.replaceAll("{selection}", before.trim());
  const value = (uses && before.trim() ? "" : before) + text;
  input.value = value + after;
  input.setSelectionRange(value.length, value.length);
  closeMention();
  autosize();
  updateSendEnabled();
  input.focus();
}

function pickMention(tab) {
  if (state.chips.size >= MAX_TABS && !state.chips.has(tab.id)) { $("tab-note").textContent = TAB_LIMIT_NOTE; return closeMention(); }
  const pos = input.selectionStart;
  input.value = input.value.slice(0, mention.start) + input.value.slice(pos);
  input.setSelectionRange(mention.start, mention.start);
  state.chips.set(tab.id, tab);
  renderChips();
  closeMention();
  autosize();
  input.focus();
}

// ---- attachments ----
const MAX_ATTACHMENTS = 10;
const MAX_FILE_SIZE = 100 * 1024 * 1024; // PDFs and text files, as in Gemini in Chrome; big ones go to the helper in pieces
const MAX_IMAGE_SIZE = 20 * 1024 * 1024; // images, after downscaling
// Chrome caps one extension -> helper message at 64 MiB: files that would take a prompt above this are sent ahead as upload_part pieces of this size
// (a multiple of 3, so every piece is whole base64).
const UPLOAD_PART_BYTES = 12 * 1024 * 1024;
const MAX_IMAGE_INPUT = 100 * 1024 * 1024; // images are shrunk before the 20 MB check; this only bounds decoding
const MAX_EDGE = 2000;
const RESHRINK_ABOVE = 1024 * 1024; // images this small and within MAX_EDGE are left untouched
const isPdf = (f) => f.type === "application/pdf" || /\.pdf$/i.test(f.name);
// Images the providers actually read; other image/* types are sent as opaque base64 and are refused up front.
const SUPPORTED_IMAGE_TYPES = new Set(["image/png", "image/jpeg", "image/webp", "image/gif", "image/bmp"]); // bmp: shrinkImage converts it
let attCounter = 0;

const TEXT_EXTS = new Set([
  "txt", "md", "markdown", "mdown", "json", "jsonl", "json5", "csv", "tsv",
  "js", "jsx", "mjs", "cjs", "ts", "tsx", "html", "htm", "css", "scss", "sass", "less",
  "xml", "svg", "yaml", "yml", "toml", "ini", "env", "conf", "config",
  "py", "rb", "rs", "go", "java", "c", "cpp", "cc", "cxx", "h", "hpp",
  "cs", "php", "sh", "bash", "zsh", "fish", "ps1", "bat", "cmd",
  "sql", "r", "swift", "kt", "kts", "lua", "dart", "scala", "clj",
  "tex", "bib", "sty", "cls", "ipynb", "rmd", "qmd", "rst", "m", "jl", "srt", "vtt",
  "diff", "patch", "log", "vue", "svelte", "graphql", "gql", "proto",
]);

function isTextLike(file) {
  if (file.type) {
    if (file.type.startsWith("text/")) return true;
    if (
      file.type === "application/json" ||
      file.type === "application/javascript" ||
      file.type === "application/typescript" ||
      file.type === "application/xml" ||
      file.type.includes("yaml") ||
      file.type.includes("csv")
    ) {
      return true;
    }
  }
  const ext = file.name.split(".").pop()?.toLowerCase();
  return ext ? TEXT_EXTS.has(ext) : false;
}

function isImage(file) {
  if (file.type && file.type.startsWith("image/")) return true;
  const ext = file.name.split(".").pop()?.toLowerCase();
  return ["png", "jpg", "jpeg", "gif", "webp", "bmp", "ico", "avif"].includes(ext);
}

// Allow-list: raster images, PDF, and text-like files. Anything else (e.g. a .exe) is refused.
function isSupportedFile(file) {
  return SUPPORTED_IMAGE_TYPES.has(file.type) || isPdf(file) || isTextLike(file);
}

function formatSize(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function readFileAsBase64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = reader.result;
      if (typeof result === "string") {
        const commaIdx = result.indexOf(",");
        resolve(commaIdx >= 0 ? result.slice(commaIdx + 1) : result);
      } else {
        reject(new Error("Expected string from readAsDataURL"));
      }
    };
    reader.onerror = () => reject(reader.error || new Error("Failed to read file"));
    reader.readAsDataURL(file);
  });
}

function updateAttachCapabilities() {
  const noImage = state.promptCapabilities?.image === false;
  const attachBtn = $("attach-btn");
  const fileInput = $("file-input");
  if (!attachBtn || !fileInput) return;
  if (!state.sessionId) {
    attachBtn.disabled = true;
    attachBtn.title = "Starting session…";
    return;
  }
  attachBtn.disabled = state.running;
  if (noImage) {
    attachBtn.title = "Image attachments are disabled because this model does not accept images.";
    fileInput.accept = ["pdf", ...TEXT_EXTS].map((ext) => `.${ext}`).join();
  } else {
    attachBtn.title = "Attach files or images";
    fileInput.removeAttribute("accept");
  }
}

// Long edge <= MAX_EDGE; re-encoded as JPEG when that is smaller than the PNG/original (white behind transparency).
async function shrinkImage(file) {
  if (!/^image\/(png|jpeg|webp|bmp)$/.test(file.type)) return file;
  const bmp = await createImageBitmap(file);
  try {
    const k = Math.min(1, MAX_EDGE / Math.max(bmp.width, bmp.height));
    const bmpFile = file.type === "image/bmp"; // no provider reads it
    if (k === 1 && file.size <= RESHRINK_ABOVE && !bmpFile) return file;
    const w = Math.max(1, Math.round(bmp.width * k)), h = Math.max(1, Math.round(bmp.height * k));
    const canvas = new OffscreenCanvas(w, h);
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, w, h);
    ctx.drawImage(bmp, 0, 0, w, h);
    const jpg = await canvas.convertToBlob({ type: "image/jpeg", quality: 0.85 });
    let best = jpg, type = "image/jpeg";
    if (file.type !== "image/jpeg") {
      ctx.clearRect(0, 0, w, h);
      ctx.drawImage(bmp, 0, 0, w, h);
      const pngOut = await canvas.convertToBlob({ type: "image/png" }); // keeps line art and transparency
      if (pngOut.size <= jpg.size) { best = pngOut; type = "image/png"; }
    }
    if (k === 1 && best.size >= file.size && !bmpFile) return file;
    const ext = type === "image/png" ? "png" : "jpg";
    return new File([best], file.name.replace(/\.[^.\/]+$/, "") + "." + ext, { type });
  } finally {
    bmp.close();
  }
}

async function addFiles(fileList) {
  let files = Array.from(fileList);
  if (!files.length) return;

  if (state.attachments.length + files.length > MAX_ATTACHMENTS) {
    showError(`Maximum ${MAX_ATTACHMENTS} attachments allowed.`);
    return;
  }

  for (const file of files) {
    if (!isSupportedFile(file)) {
      showError(`Can't attach ${file.name}: this file type isn't supported.`);
      return;
    }
    const img = isImage(file);
    const limit = img ? MAX_IMAGE_INPUT : MAX_FILE_SIZE;
    if (file.size > limit) {
      showError(`"${file.name}" exceeds the ${limit / 1024 / 1024} MB limit (${formatSize(file.size)}).`);
      return;
    }
    if (img && state.promptCapabilities?.image === false) {
      showError("This model does not accept images.");
      return;
    }
  }

  try {
    files = await Promise.all(files.map(async (f) => {
      if (!isImage(f)) return f;
      let out = f;
      try { out = await shrinkImage(f); } catch { // undecodable: send as is if small enough
        if (f.type === "image/bmp") throw new Error(`Can't attach ${f.name}: the image could not be read.`);
      }
      if (out.size > MAX_IMAGE_SIZE) throw new Error(`"${f.name}" exceeds the 20 MB limit (${formatSize(out.size)}) and could not be shrunk.`);
      return out;
    }));
  } catch (e) {
    showError(e.message);
    return;
  }
  if (state.attachments.length + files.length > MAX_ATTACHMENTS) {
    showError(`Maximum ${MAX_ATTACHMENTS} attachments allowed.`);
    return;
  }

  for (const file of files) {
    const img = isImage(file);
    const thumbUrl = img ? URL.createObjectURL(file) : null;
    state.attachments.push({
      id: `att-${++attCounter}`,
      file,
      isImg: img,
      thumbUrl,
    });
  }

  renderAttachmentChips();
  updateSendEnabled();
}

function removeAttachment(id) {
  const idx = state.attachments.findIndex((a) => a.id === id);
  if (idx !== -1) {
    const [att] = state.attachments.splice(idx, 1);
    if (att.thumbUrl) URL.revokeObjectURL(att.thumbUrl);
    renderAttachmentChips();
    updateSendEnabled();
  }
}

function clearAttachments() {
  for (const att of state.attachments) {
    if (att.thumbUrl) URL.revokeObjectURL(att.thumbUrl);
  }
  state.attachments = [];
  renderAttachmentChips();
  updateSendEnabled();
}

function renderAttachmentChips() {
  const container = $("attachment-chips");
  if (!container) return;
  if (state.attachments.length === 0) {
    container.hidden = true;
    container.replaceChildren();
    return;
  }

  container.replaceChildren(
    ...state.attachments.map((item) => {
      const delBtn = el("button", "att-del", "×");
      delBtn.type = "button";
      delBtn.setAttribute("aria-label", `Remove attachment: ${item.file.name}`);
      delBtn.onclick = () => removeAttachment(item.id);

      const nameSpan = el("span", "att-name", item.file.name);
      nameSpan.title = item.file.name;
      const sizeSpan = el("span", "att-size", formatSize(item.file.size));
      const infoDiv = el("div", "att-info", nameSpan, sizeSpan);

      if (item.isImg) {
        const img = el("img", "att-thumb");
        img.src = item.thumbUrl;
        img.alt = item.file.name;
        return el("li", "att-chip image", img, infoDiv, delBtn);
      } else {
        const icon = el("span", "att-file-icon", "📄");
        icon.setAttribute("aria-hidden", "true");
        return el("li", "att-chip file", icon, infoDiv, delBtn);
      }
    }),
  );
  container.hidden = false;
}

async function processAttachments(items) {
  const result = [];
  let inline = 0; // bytes travelling in the prompt itself
  for (const item of items) {
    const { file, isImg } = item;
    if (inline + file.size <= UPLOAD_PART_BYTES) inline += file.size;
    else { // together too big for one native message once base64-encoded
      const uploadId = crypto.randomUUID(), total = Math.ceil(file.size / UPLOAD_PART_BYTES);
      for (let i = 0; i < total; i++) {
        send({ type: "upload_part", uploadId, index: i, total, data: await readFileAsBase64(file.slice(i * UPLOAD_PART_BYTES, (i + 1) * UPLOAD_PART_BYTES)) });
      }
      result.push({ kind: isImg ? "image" : "file", name: file.name, mimeType: file.type || (isImg ? "image/png" : isPdf(file) ? "application/pdf" : "text/plain"), uploadId, asText: !isImg && !isPdf(file) && isTextLike(file) });
      continue;
    }
    if (isImg) {
      const data = await readFileAsBase64(file);
      result.push({
        kind: "image",
        name: file.name,
        mimeType: file.type || "image/png",
        data,
      });
    } else if (isTextLike(file)) {
      const text = await file.text();
      result.push({
        kind: "file",
        name: file.name,
        mimeType: file.type || "text/plain",
        text,
      });
    } else {
      const data = await readFileAsBase64(file);
      result.push({
        kind: "file",
        name: file.name,
        mimeType: file.type || "application/octet-stream",
        data,
      });
    }
  }
  return result;
}

// ---- composer ----
const HEIGHT_KEY = "composerHeight", INPUT_MIN = 32, INPUT_AUTO_MAX = 140;
let inputHeight = 0; // the height the user dragged the box to; 0 = one line, growing with the text
function autosize() {
  input.style.height = "auto";
  input.style.height = `${Math.max(inputHeight, Math.min(input.scrollHeight, INPUT_AUTO_MAX))}px`;
}
function setInputHeight(px, save = true) {
  const max = Math.round(innerHeight * 0.6); // same limit as #input in panel.css
  inputHeight = px > INPUT_MIN ? Math.min(Math.round(px), max) : 0;
  stickyScroll(autosize);
  const handle = $("composer-resize");
  handle?.setAttribute("aria-valuemax", String(max));
  handle?.setAttribute("aria-valuenow", String(inputHeight || INPUT_MIN));
  if (save) Promise.resolve(isMock ? localStorage.setItem(HEIGHT_KEY, String(inputHeight)) : chrome.storage?.local?.set({ [HEIGHT_KEY]: inputHeight })).catch(() => {});
}
{
  const handle = $("composer-resize");
  let from = null; // { y, height } while dragging
  handle?.addEventListener("pointerdown", (e) => {
    if (e.button !== 0) return;
    from = { y: e.clientY, height: input.offsetHeight };
    handle.setPointerCapture(e.pointerId);
  });
  handle?.addEventListener("pointermove", (e) => { if (from) setInputHeight(from.height + from.y - e.clientY, false); });
  handle?.addEventListener("lostpointercapture", (e) => {
    if (from && e.clientY !== from.y) setInputHeight(inputHeight);
    from = null;
  });
  handle?.addEventListener("dblclick", () => setInputHeight(0));
  handle?.addEventListener("keydown", (e) => {
    const step = { ArrowUp: 20, ArrowDown: -20 }[e.key];
    if (!step) return;
    e.preventDefault();
    setInputHeight(input.offsetHeight + step);
  });
  Promise.resolve(isMock ? Number(localStorage.getItem(HEIGHT_KEY)) : chrome.storage?.local?.get([HEIGHT_KEY]).then((r) => r?.[HEIGHT_KEY]))
    .then((h) => { if (h > 0) setInputHeight(h, false); }, () => {});
}

input.addEventListener("input", () => {
  prewarm();
  autosize();
  if (!updateSkill()) updateMention();
  updateSendEnabled();
});
input.addEventListener("click", () => { if (!updateSkill()) updateMention(); });
input.addEventListener("blur", closeMention);
input.addEventListener("keydown", (e) => {
  if (skill && !skillsCache && (e.key === "Enter" || e.key === "Tab")) return e.preventDefault(); // still loading: don't send "/query"
  if (skill?.items?.length) {
    const move = { ArrowDown: 1, ArrowUp: -1 }[e.key];
    if (move) {
      e.preventDefault();
      skill.index = (skill.index + move + skill.items.length) % skill.items.length;
      return renderSkill();
    }
    if (e.key === "Enter" || e.key === "Tab") {
      e.preventDefault();
      return pickSkill(skill.items[skill.index]);
    }
  }
  if (mention?.items?.length) {
    const move = { ArrowDown: 1, ArrowUp: -1 }[e.key];
    if (move) {
      e.preventDefault();
      mention.index = (mention.index + move + mention.items.length) % mention.items.length;
      return renderMention();
    }
    if (e.key === "Enter" || e.key === "Tab") {
      e.preventDefault();
      return pickMention(mention.items[mention.index]);
    }
  }
  if (e.key === "Escape" && (mention || skill)) {
    e.preventDefault();
    return closeMention();
  }
  if (e.key === "Escape" && state.running) { // no picker open: Escape stops the turn like the Stop button
    e.preventDefault();
    return stopTurn();
  }
  if (e.key === "Enter" && !e.shiftKey && !e.isComposing && e.keyCode !== 229) {
    e.preventDefault();
    submit();
  }
});

input.addEventListener("paste", (e) => {
  const files = e.clipboardData?.files;
  if (files && files.length > 0) {
    e.preventDefault();
    addFiles(files);
  }
});

const dropOverlay = $("drop-overlay");
let dragCounter = 0;

window.addEventListener("dragenter", (e) => {
  if (!e.dataTransfer?.types?.includes("Files")) return;
  e.preventDefault();
  dragCounter++;
  if (dropOverlay) dropOverlay.hidden = false;
});

window.addEventListener("dragover", (e) => {
  if (!e.dataTransfer?.types?.includes("Files")) return;
  e.preventDefault();
  e.dataTransfer.dropEffect = "copy";
});

window.addEventListener("dragleave", (e) => {
  if (!e.dataTransfer?.types?.includes("Files")) return;
  e.preventDefault();
  dragCounter--;
  if (dragCounter <= 0) {
    dragCounter = 0;
    if (dropOverlay) dropOverlay.hidden = true;
  }
});

window.addEventListener("drop", (e) => {
  if (!e.dataTransfer?.types?.includes("Files")) return;
  e.preventDefault();
  dragCounter = 0;
  if (dropOverlay) dropOverlay.hidden = true;
  if (e.dataTransfer.files?.length) {
    addFiles(e.dataTransfer.files);
  }
});

const attachBtn = $("attach-btn");
const fileInput = $("file-input");
if (attachBtn && fileInput) {
  attachBtn.addEventListener("click", () => {
    fileInput.value = "";
    fileInput.click();
  });
  fileInput.addEventListener("change", () => {
    if (fileInput.files?.length) {
      addFiles(fileInput.files);
    }
  });
}

// ---- screen sharing ----
let localScreenStream = null;
let localVideo = null;
let isSharingScreen = false;
let shareStartGen = 0;
let activeShareTabId = null;
// ---- screen-frame delivery gate ----
// Thumbnail of the last screen frame confirmed delivered on a retained end_turn in this chat/share; null sends the next frame.
let lastFrameThumb = null;
let frameGateGen = 0;
let pendingFrame = null; // { gen, chat, sessionId, traceId, thumb, queuedMsg, dispatched }
function clearPendingFrame() { pendingFrame = null; }
function resetFrameGate() { frameGateGen++; lastFrameThumb = null; pendingFrame = null; }
function stagePendingFrame(frame) {
  if (!frame || frame.gen !== frameGateGen || frame.chat !== state.currentChat || !isSharingScreen) return false;
  pendingFrame = {
    gen: frame.gen,
    chat: frame.chat,
    sessionId: null,
    traceId: frame.traceId ?? null,
    thumb: frame.thumb ?? null,
    queuedMsg: frame.queuedMsg,
    dispatched: false,
  };
  return true;
}
function markPendingFrameDispatched(queuedMsg, sessionId, strippedImages) {
  if (!pendingFrame || pendingFrame.queuedMsg !== queuedMsg) return;
  if (strippedImages || pendingFrame.gen !== frameGateGen || pendingFrame.chat !== state.currentChat || !isSharingScreen) {
    pendingFrame = null;
    return;
  }
  pendingFrame.queuedMsg = null;
  pendingFrame.sessionId = sessionId;
  pendingFrame.dispatched = true;
}
function settlePendingFrame(m) {
  const pf = pendingFrame;
  if (!pf || !pf.dispatched) return false;
  if (m.sessionId !== undefined && pf.sessionId !== m.sessionId) return false;
  const isEndTurn = m.stopReason === "end_turn";
  if (isEndTurn) {
    if ((pf.traceId !== null || m.traceId !== undefined) && m.traceId !== pf.traceId) return false;
  } else if (m.traceId !== undefined && m.traceId !== pf.traceId) {
    return false;
  }
  pendingFrame = null;
  if (
    isEndTurn &&
    !state.watchTurn &&
    !state.disconnected &&
    pf.gen === frameGateGen &&
    pf.chat === state.currentChat &&
    pf.sessionId === state.sessionId &&
    isSharingScreen
  ) {
    lastFrameThumb = pf.thumb;
    return true;
  }
  return false;
}
// ---- end screen-frame delivery gate ----
const SCREEN_UNCHANGED_NOTE = "Shared screen unchanged since the last image.";

function updateShareCapabilities() {
  const shareBtn = $("share-screen-btn");
  if (!shareBtn) return;
  const areaBtn = $("select-area-btn");
  areaBtn.disabled = state.isReadOnly || state.promptCapabilities?.image === false;
  areaBtn.title = areaBtn.disabled && !state.isReadOnly ? "This model does not accept images." : "Select an area of the page (no screen sharing needed)";
  if (state.isReadOnly) {
    shareBtn.disabled = true;
    return;
  }
  const noImage = state.promptCapabilities?.image === false;
  if (!state.sessionId) {
    shareBtn.disabled = true;
    shareBtn.title = "Starting session…";
    return;
  }
  if (noImage) {
    shareBtn.disabled = true;
    shareBtn.title = "Screen sharing is disabled because this model does not accept images.";
    if (isSharingScreen) stopScreenShare();
    return;
  }
  shareBtn.disabled = state.running;
  shareBtn.title = isSharingScreen ? "Screen sharing active (click to stop)" : "Share screen";
}

function setSharingScreenActive(active) {
  isSharingScreen = active;
  if (!active) activeShareTabId = null;
  resetFrameGate(); // the first message of every share starts with a frame
  const bar = $("sharing-bar");
  if (bar) bar.hidden = !active;
  updateShareCapabilities();
  updateSendEnabled();
}

async function startScreenShare() {
  if (isSharingScreen) {
    stopScreenShare();
    return;
  }
  const startGen = ++shareStartGen;
  activeShareTabId = null;
  try {
    if (!navigator.mediaDevices?.getDisplayMedia) {
      throw new Error("getDisplayMedia not available in this context");
    }
    const stream = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: false });
    if (startGen !== shareStartGen) {
      stream.getTracks().forEach((t) => t.stop());
      return;
    }
    localScreenStream = stream;
    if (!localVideo) {
      localVideo = document.createElement("video");
      localVideo.muted = true;
      localVideo.playsInline = true;
    }
    localVideo.srcObject = stream;
    await localVideo.play().catch(() => {});
    if (startGen !== shareStartGen || localScreenStream !== stream) {
      stream.getTracks().forEach((t) => t.stop());
      return;
    }
    const track = stream.getVideoTracks()[0];
    if (track) {
      track.addEventListener("ended", () => {
        if (localScreenStream === stream) stopScreenShare();
      });
    }
    setSharingScreenActive(true);
  } catch (err) {
    if (startGen !== shareStartGen) return;
    // Dismissing Chrome's picker is a choice, not a failure: no fallback tab, no error.
    if (err?.name === "NotAllowedError" && /by user/i.test(err.message)) return setSharingScreenActive(false);
    console.warn("Direct getDisplayMedia failed, falling back to share.html:", err);
    if (!isMock && globalThis.chrome?.tabs?.create) {
      try {
        // Active only once share.html reports it (screen_share_status); closing that tab ends it.
        const shareTab = await chrome.tabs.create({ url: chrome.runtime.getURL("share.html") });
        if (startGen !== shareStartGen) return;
        activeShareTabId = shareTab.id;
        const closed = (tabId) => {
          if (tabId !== shareTab.id) return;
          chrome.tabs.onRemoved.removeListener(closed);
          if (activeShareTabId === shareTab.id) {
            activeShareTabId = null;
            setSharingScreenActive(false);
          }
        };
        chrome.tabs.onRemoved.addListener(closed);
      } catch {
        if (startGen !== shareStartGen) return;
        showError(`Failed to share screen: ${err.message || err}`);
        setSharingScreenActive(false);
      }
    } else {
      showError(`Screen sharing not available: ${err.message || err}`);
      setSharingScreenActive(false);
    }
  }
}

function stopScreenShare() {
  shareStartGen++;
  activeShareTabId = null;
  if (localScreenStream) {
    localScreenStream.getTracks().forEach((t) => t.stop());
    localScreenStream = null;
  }
  if (localVideo) {
    localVideo.srcObject = null;
  }
  if (!isMock && globalThis.chrome?.runtime?.sendMessage) {
    chrome.runtime.sendMessage({ type: "stop_share" }).catch(() => {});
  }
  setSharingScreenActive(false);
}

// 32x18 grayscale thumbnail of whatever drawImage accepts (the video, a canvas, a decoded JPEG).
function frameThumb(source) {
  const canvas = document.createElement("canvas");
  canvas.width = FRAME_THUMB_WIDTH;
  canvas.height = FRAME_THUMB_HEIGHT;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  ctx.drawImage(source, 0, 0, FRAME_THUMB_WIDTH, FRAME_THUMB_HEIGHT);
  const { data } = ctx.getImageData(0, 0, FRAME_THUMB_WIDTH, FRAME_THUMB_HEIGHT);
  const gray = new Uint8ClampedArray(FRAME_THUMB_WIDTH * FRAME_THUMB_HEIGHT);
  for (let i = 0; i < gray.length; i++) {
    const p = i * 4;
    gray[i] = (data[p] * 299 + data[p + 1] * 587 + data[p + 2] * 114) / 1000;
  }
  return gray;
}

async function thumbOfJpeg(base64) {
  try {
    const bitmap = await createImageBitmap(await (await fetch(`data:image/jpeg;base64,${base64}`)).blob());
    const thumb = frameThumb(bitmap);
    bitmap.close?.();
    return thumb;
  } catch {
    return null; // no thumbnail: the frame is sent every time
  }
}

// Returns { attachment, thumb } or null: thumb is null when it could not be taken.
async function captureScreenFrame() {
  if (localVideo && localVideo.videoWidth > 0) {
    const longest = Math.max(localVideo.videoWidth, localVideo.videoHeight);
    const scale = longest > 1280 ? 1280 / longest : 1;
    const w = Math.round(localVideo.videoWidth * scale);
    const h = Math.round(localVideo.videoHeight * scale);
    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext("2d");
    ctx.drawImage(localVideo, 0, 0, w, h);
    const dataUrl = canvas.toDataURL("image/jpeg", 0.8);
    const comma = dataUrl.indexOf(",");
    return {
      attachment: {
        kind: "image",
        name: "screen.jpg",
        mimeType: "image/jpeg",
        data: comma >= 0 ? dataUrl.slice(comma + 1) : dataUrl,
      },
      thumb: frameThumb(canvas),
    };
  }
  if (!isMock && globalThis.chrome?.runtime?.sendMessage) {
    try {
      const resp = await chrome.runtime.sendMessage({ type: "capture_frame" });
      if (resp?.ok && resp.data) {
        return {
          attachment: {
            kind: "image",
            name: "screen.jpg",
            mimeType: "image/jpeg",
            data: resp.data,
          },
          thumb: await thumbOfJpeg(resp.data),
        };
      }
    } catch {}
  }
  return null;
}

if (globalThis.chrome?.runtime?.onMessage) {
  chrome.runtime.onMessage.addListener((msg) => {
    if (msg.type === "screen_share_status") {
      setSharingScreenActive(Boolean(msg.active));
    }
    if (msg.type === "act_stop" && state.running) stopTurn(); // Esc twice in a tab the AI is driving
  });
}

window.addEventListener("unload", stopScreenShare);
window.addEventListener("beforeunload", stopScreenShare);

const shareScreenBtn = $("share-screen-btn");
if (shareScreenBtn) shareScreenBtn.onclick = startScreenShare;
const stopShareBtn = $("stop-share-btn");
if (stopShareBtn) stopShareBtn.onclick = stopScreenShare;

$("composer").addEventListener("submit", (e) => {
  e.preventDefault();
  submit();
});

// Reading attachments, the screen and the page takes a moment before the turn runs. A second Enter then keeps its text in the
// composer instead of sending a second prompt beside the first. Another chat may send meanwhile.
let submitting = null; // { chat } while a question is being prepared
async function submit() {
  if (submitting && (!submitting.chat || submitting.chat === state.currentChat)) return;
  const mine = submitting = { chat: state.currentChat };
  try { await prepareAndSend(); } finally { if (submitting === mine) submitting = null; }
}

async function prepareAndSend() {
  if (state.isReadOnly || state.disconnected || keyMissing()) return;
  const watching = /^\/watch\s+(\S[\s\S]*)$/i.exec(input.value.trim()); // "/watch <condition>" starts a watch instead of asking
  if (watching) { input.value = ""; autosize(); closeMention(); return void watchUi().then((w) => w.start(watching[1])).catch(() => {}); }
  voice.stopSpeaking();
  const typed = input.value.trim();
  const resume = state.resumeBrief; // Resume task: the brief the user checked goes instead of the visible text
  const wholeDoc = state.wholeDocOnce; // "Use whole document": this question goes without section focus
  state.resumeBrief = null;
  state.wholeDocOnce = false;
  const hasAtts = state.attachments.length > 0;
  if ((!typed && !hasAtts && !isSharingScreen && !passagesUi.hasComment()) || state.running || (!state.sessionId && !state.sessionPending)) return;
  if (passagesUi.count && state.selection) pinSelection({ editing: false }); // the last one selected goes with the others
  const passages = passagesUi.take();
  const { text, quotes: passageQuotes, before: passagesBefore } = withPassages(passages, typed);

  const rawAtts = [...state.attachments];
  clearRetry();
  const trace = startTurnTrace(state.provider);
  const captureGen = frameGateGen;
  const captureChat = state.currentChat;
  // With no chat yet (the panel is still connecting), the one that opens meanwhile takes the question.
  const leftChat = () => captureChat && state.currentChat !== captureChat;
  continueBtn?.remove(); continueBtn = null;
  input.value = "";
  autosize();
  closeMention();
  clearAttachments();

  let processed = [];
  if (rawAtts.length > 0) {
    try {
      processed = await processAttachments(rawAtts);
    } catch (e) {
      if (trace && activeTurnTrace === trace) finalizeTurnTrace("attachment_error");
      showError(`Failed to process attachment: ${e?.message || e}`);
      if (!leftChat()) passagesUi.restore(passages);
      if (!leftChat() && !input.value && !state.attachments.length) { // nothing was sent: the question and its files go back
        input.value = typed;
        autosize();
        state.attachments = rawAtts.map((a) => (a.thumbUrl ? { ...a, thumbUrl: URL.createObjectURL(a.file) } : a));
        renderAttachmentChips();
        updateSendEnabled();
      }
      return;
    }
  }
  const fileAtts = processed.slice(); // before the screen frame and the active view are added

  let screenSent = false, screenUnchanged = false, stagedFrame = null;
  if (isSharingScreen && captureGen === frameGateGen) {
    try {
      const frame = await captureScreenFrame();
      if (frame && isSharingScreen && captureGen === frameGateGen) {
        // Only a frame whose screen differs from the last confirmed frame in this chat is worth sending.
        const diff = lastFrameThumb && frame.thumb ? frameDiff(frame.thumb, lastFrameThumb) : Infinity;
        if (diff < FRAME_DIFF_THRESHOLD) {
          screenUnchanged = true;
        } else {
          processed.push(frame.attachment);
          screenSent = true;
          stagedFrame = { gen: captureGen, chat: captureChat, thumb: frame.thumb ?? null };
        }
      }
    } catch (e) {
      console.warn("Failed to capture screen frame:", e);
    }
  }

  const uiHelp = isUiHelpQuestion(text);
  const view = isSharingScreen ? null : await captureActiveView({ uiHelp });
  if (leftChat()) return;
  if (view?.attachment) processed.push(view.attachment);

  const isNewChatFirstTurn = !state.currentChat ? true : (!state.currentChat.messages.some((m) => m.role === "user") && !state.currentChat.carry);
  if (!state.siteNotesLoaded) await refreshSiteNotes();
  if (leftChat()) return;
  const notesToSend = activeSiteNotes();
  state.skippedSiteNotes.clear();
  renderSiteNotes();
  let memoryBlock = "";
  if (isNewChatFirstTurn && await isMemoryEnabled()) {
    memoryBlock = formatMemoryBlock(await readMemory());
    if (text) await addRecentTask(text, { enabled: true });
  }
  if (leftChat()) return;

  const quotes = [...passageQuotes, state.selection?.text].filter(Boolean);
  const quote = quotes.join("\n\n");

  // What this message takes with it, shown above the composer while the turn runs.
  const outgoingParts = [];
  if (text) outgoingParts.push("your message");
  if (state.chips.size) outgoingParts.push(tabTexts([...state.chips.values()]));
  if (quote) outgoingParts.push(passages.length > 1 ? `${passages.length} quoted passages` : "the quoted passage");
  const files = fileKinds(fileAtts);
  if (files) outgoingParts.push(files);
  if (screenSent) outgoingParts.push("1 screen image");
  else if (screenUnchanged) outgoingParts.push("screen unchanged");
  if (view?.attachment) outgoingParts.push("a screenshot of the page you are viewing");
  else if (view?.reused) outgoingParts.push("page view unchanged (screenshot not sent again)");
  if (resume) outgoingParts.push("the task brief");
  if (notesToSend.length) outgoingParts.push(`${notesToSend.length} site note${notesToSend.length > 1 ? "s" : ""}`);
  if (memoryBlock) outgoingParts.push("your saved memory");
  if (state.currentChat?.carry) outgoingParts.push("the earlier conversation");
  if (chatStyles().length) outgoingParts.push("your answer style");
  if (state.currentChat) {
    const isFirstUserMsg = !state.currentChat.messages.some((m) => m.role === "user");
    if (isFirstUserMsg && text) {
      state.currentChat.title = text.slice(0, 60);
    }
    state.currentChat.messages.push({
      role: "user",
      text,
      attachments: processed.map((a) => ({ name: a.name, kind: a.kind })),
      ...(quote ? { quote } : {}),
      ...(quotes.length > 1 ? { quoteLengths: quotes.map((q) => q.length) } : {}),
      ...(resume ? { resume: true } : {}),
      time: Date.now(),
    });
    trackTaskTurn(state.currentChat);
    state.currentChat.updatedAt = Date.now();
    saveCurrentChat();
  }

  addUser(text, processed, quotes, state.currentChat ? state.currentChat.messages.length - 1 : undefined);
  showOutgoing(state.provider, outgoingParts);
  setRunning(true);

  const body = resume ?? text;
  const msg = { type: "prompt", text: view?.attachment || view?.reused ? `${body}\n\n(${view.note})` : body };
  if (resume) msg.typed = text;
  if (uiHelp) msg.uiHelp = true; // helper.ts: docs first, then what the screenshot shows
  if (state.focusSections && !wholeDoc && text) msg.focusQuestion = text; // the user's words: msg.text also has the notes added here
  if (trace && activeTurnTrace === trace) msg.traceId = trace.traceId;
  if (passagesBefore) {
    msg.typed = text;
    msg.text = `${passagesBefore}\n\n${msg.text}`;
  }
  if (state.selection) { // used once, then cleared
    const tab = state.chips.get(state.selection.tabId);
    msg.typed = text; // what goes back into the composer if the prompt cannot be sent
    const from = state.selection.reply ? "The user is replying to this passage from an earlier message in this chat" : `The user selected this text on the page ${JSON.stringify(tab?.title ?? "")} (tab ${state.selection.tabId})`;
    msg.text = `${from}:\n${quoted(state.selection.text)}\n\n${msg.text}`;
    state.selection = null;
    renderSelection();
  }
  if (notesToSend.length) {
    msg.typed ??= text;
    msg.text = `${formatSiteNotesPromptPrefix(notesToSend)}\n\n${msg.text}`;
  }
  if (memoryBlock) {
    msg.typed ??= text;
    msg.text = `${memoryBlock}\n\n${msg.text}`;
  }
  if (view?.page) msg.pdfPage = view.page;
  if (state.chips.size) {
    msg.contextTabIds = [...state.chips.keys()];
    msg.tabs = [...state.chips.values()].map((t) => ({ id: t.id, title: t.title, url: t.url }));
  }
  if (processed.length > 0) msg.attachments = processed;
  if (screenUnchanged) msg.text = `${msg.text}\n\n(${SCREEN_UNCHANGED_NOTE})`;
  // "" once a chat has had styles tells the helper they were turned off.
  if (state.currentChat?.styles) msg.instructions = chatStyles().map((id) => STYLE_TEXT.get(id).instructions).join("\n\n");
  const prompt = { ...msg, typed: text };
  delete prompt.traceId;
  retryTurn = {
    prompt, index: state.currentChat ? state.currentChat.messages.length - 1 : 0,
    files: rawAtts, parts: outgoingParts.filter(p => p !== "the earlier conversation"),
    missingView: view?.reused || screenUnchanged,
  };
  if (state.currentChat?.carry) {
    msg.typed ??= text;
    msg.text = withCarry(state.currentChat.carry, msg.text);
  }
  state.queued = msg;
  unsent = passages.length ? { msg, typed, passages, chat: state.currentChat } : null;
  if (stagedFrame) stagePendingFrame({ ...stagedFrame, traceId: msg.traceId ?? null, queuedMsg: msg });
  flushQueued();
  if (trace && state.queued === msg) markTurnQueued(trace);
}

// Typing can start before the session (and the saved model choice) is ready; the prompt waits here until it is.
function flushQueued() {
  if (!state.queued || !state.sessionId || state.pendingConfig.size > 0) return;
  const queued = state.queued;
  // The other AI may have taken a while to start: a page that changed meanwhile must not go to it.
  if (retryTurn?.replaying && queued.tabs?.length && !retryTurn.pagesChecked) {
    const turn = retryTurn;
    void samePages(queued.tabs).then((same) => {
      if (state.queued !== queued) return;
      if (!same) { showError(PAGE_CHANGED); return dropQueued("page_changed"); }
      turn.pagesChecked = true;
      flushQueued();
    });
    return;
  }
  let strippedImages = false;
  // Queued before the session reported its capabilities: one image this provider can't take would fail the whole prompt.
  if (!state.promptCapabilities?.image && queued.attachments?.some((a) => a.kind === "image")) {
    if (retryTurn?.replaying) {
      showError("This AI cannot use the attached image. Choose an AI that accepts images.");
      return dropQueued("unsupported_image");
    }
    strippedImages = true;
    const lost = queued.attachments.filter((a) => a.kind === "image" && !isViewName(a.name)).map((a) => a.name);
    queued.attachments = queued.attachments.filter((a) => a.kind !== "image");
    queued.text = stripViewNote(queued.text);
    viewReuse.drop(); // the staged screenshot never went
    if (!queued.attachments.length) delete queued.attachments;
    if (lost.length) imagesLeftOut(lost);
  }
  markPendingFrameDispatched(queued, state.sessionId, strippedImages);
  const outgoingMsg = { ...queued, sessionId: state.sessionId };
  if (retryTurn?.replaying && state.currentChat?.task) {
    state.currentChat.task.inFlight = true;
    void saveCurrentChat();
  }
  if (outgoingMsg.traceId) markTurnDispatched(outgoingMsg.traceId);
  send(outgoingMsg);
  state.queued = null;
}

const imageSubject = () => { const { label, key } = PROVIDERS.find((p) => p.id === state.provider); return key ? "This model" : label; };
const imagesLeftOut = (names) => showError(`${imageSubject()} does not accept images, so ${names.join(", ")} will not be sent.`);
// Attachments stay across a provider switch, until the new session says what it takes.
function dropPendingImages() {
  if (state.promptCapabilities?.image !== false) return;
  const images = state.attachments.filter((a) => a.isImg);
  for (const a of images) removeAttachment(a.id);
  if (images.length) imagesLeftOut(images.map((a) => a.file.name));
}

let unsent = null; // what a waiting message was made of, when it has passages: it goes back the same way
function dropQueued(reason = "dropped") {
  if (!state.queued) return;
  const dropped = state.queued;
  clearRetry();
  const back = unsent?.msg === dropped && unsent.chat === state.currentChat ? unsent : null;
  if (!input.value) { input.value = back ? back.typed : dropped.typed ?? dropped.text; autosize(); }
  if (back) passagesUi.restore(back.passages);
  unsent = null;
  state.queued = null;
  if (pendingFrame?.queuedMsg === dropped) clearPendingFrame();
  viewReuse.drop();
  finalizeTurnTrace(reason);
  setRunning(false);
}

// Like Gemini in Chrome, see what the user sees without asking: attach what a PDF viewer shows (its toolbar shows the
// page number), or the visible part of a page showing a video, canvas or large image, which the page text can't carry
// (captureVisibleTab needs no prompt with the <all_urls> host permission).
const PDF_VIEW_NAME = "current-pdf-view";
const PDF_VIEW_NOTE = "Attached: a screenshot of what the user currently sees in the PDF viewer; its toolbar shows the current page number.";
const PAGE_VIEW_NAME = "current-view";
const PAGE_VIEW_NOTE = "Attached: a screenshot of what the user currently sees on the page, including video frames, images and drawings that the page text does not contain.";
const isViewName = (name) => /^current-(pdf-)?view\.(jpg|png)$/.test(name);
const stripViewNote = (text) => text.replace(`\n\n(${PDF_VIEW_NOTE})`, "").replace(`\n\n(${PAGE_VIEW_NOTE})`, "");
// The viewer keeps the page in the tab URL as #page=N and rewrites it on a page jump.
// shortcut: only #page=N is known; scroll position needs the viewer's page.
const pdfPageOf = (url) => {
  const page = /[#?&]page=(\d+)/i.exec(url ?? "");
  return page ? Number(page[1]) : null;
};
// Returns { page, note, attachment? }: a PDF's page number rides along even when this provider takes no images.
const viewReuse = createViewReuse(); // an unchanged view is not sent twice in one chat session (view-reuse.js)
async function captureActiveView({ uiHelp = false } = {}) {
  const chip = state.chips.get(state.autoTabId);
  if (isMock || !chip) return null;
  try {
    const tab = await getTab(chip.id);
    const url = new URL(tab.url);
    if (!tab.active) return null;
    const isPdf = /\.pdf$/i.test(url.pathname) || tab.url === state.docUrl || hasSourceUrl(state.docSources, tab.url);
    // A question about the page's UI gets the one view screenshot too: docs answer it, the screenshot says what is visible.
    if (!isPdf && (state.promptCapabilities?.image === false || !(uiHelp || await tabShowsVisualMedia(tab)))) return null;
    const page = isPdf ? pdfPageOf(tab.url) : null;
    const [name, note] = isPdf ? [PDF_VIEW_NAME, PDF_VIEW_NOTE] : [PAGE_VIEW_NAME, PAGE_VIEW_NOTE];
    // A file:// PDF is invisible to captureVisibleTab until "Allow access to file URLs" is on: say so once per panel.
    if (url.protocol === "file:" && !state.checkedFileAccess) {
      state.checkedFileAccess = true;
      chrome.extension?.isAllowedFileSchemeAccess?.().then((allowed) => {
        if (!allowed) showError("To let the assistant see the page you're on in local files, turn on Allow access to file URLs for this extension in chrome://extensions.");
      }).catch(() => {});
    }
    if (state.promptCapabilities?.image === false) return { page };
    const shot = await screenshot({ tabId: tab.id }); // as the screenshot tool: without our boxes, secret fields painted over
    const seen = { chatId: state.currentChat?.id, sessionId: state.sessionId, provider: state.provider, tabId: tab.id, url: tab.url, mimeType: shot.mimeType, digest: await imageDigest(shot.data), bytes: shot.data.length };
    if (seen.chatId && seen.sessionId && viewReuse.isReusable(seen)) return { page, note: VIEW_REUSE_NOTE, reused: true };
    viewReuse.stage(seen); // confirmed when the turn ends normally (turnDone)
    return { page, note, attachment: { kind: "image", name: `${name}.${shot.mimeType === "image/png" ? "png" : "jpg"}`, mimeType: shot.mimeType, data: shot.data, auto: `tab:${tab.id}` } };
  } catch {
    return null; // e.g. file:// without "Allow access to file URLs"
  }
}

// The user is about to send: wake a suspended session and prepare PDF tabs while they type.
let lastPrewarm = 0;
function prewarm(minGapMs = 15_000) {
  if (!state.sessionId || state.running || keyMissing() || Date.now() - lastPrewarm < minGapMs) return;
  lastPrewarm = Date.now();
  // provider too: relaunches an adapter that idled out even when its session cannot be resumed (slow Gemini cold start).
  send({ type: "prewarm", provider: state.provider, sessionId: state.sessionId, ...(state.chips.size ? { contextTabIds: [...state.chips.keys()] } : {}) });
}

// "Select from screen", as in Gemini in Chrome: drag one or more boxes on the page; each becomes an image attachment.
// Before finishing, a box can be moved (drag it), resized (drag a corner) or removed (its ×). Enter or "Done" finishes,
// Escape cancels. Uses captureVisibleTab (no screen-share prompt). Pages that refuse scripts (PDF viewer, Web Store)
// attach the whole view. Runs inside the page via executeScript, so it must stay self-contained.
function pickArea(max, view = globalThis) { // view: another window of this extension
  const { document, addEventListener, removeEventListener, requestAnimationFrame } = view;
  return new Promise((resolve) => {
    const BLUE = "#1a73e8", MIN = 5;
    const shade = document.createElement("div");
    // user-select: a drag that selected the labels would turn a later one into a text drag, which stops the box.
    shade.style.cssText = "position:fixed;inset:0;z-index:2147483647;cursor:crosshair;background:rgba(0,0,0,.15);touch-action:none;user-select:none";
    const doneBtn = document.createElement("button");
    doneBtn.textContent = "Done (Enter)";
    doneBtn.style.cssText = `position:fixed;top:12px;left:50%;transform:translateX(-50%);padding:6px 14px;border:0;border-radius:16px;background:${BLUE};color:#fff;font:14px system-ui;cursor:pointer`;
    doneBtn.onpointerdown = (e) => e.stopPropagation();
    doneBtn.onpointerup = (e) => e.stopPropagation();
    shade.append(doneBtn);
    document.documentElement.append(shade);
    const boxes = []; // each: { el, n, r: {x, y, w, h} }
    const place = (b, r) => { b.r = r; Object.assign(b.el.style, { left: `${r.x}px`, top: `${r.y}px`, width: `${r.w}px`, height: `${r.h}px` }); };
    const renumber = () => boxes.forEach((b, i) => { b.n.textContent = String(i + 1); });
    const makeBox = (r) => {
      const el = document.createElement("div");
      el.style.cssText = `position:fixed;border:2px solid ${BLUE};background:rgba(26,115,232,.15);box-sizing:border-box;cursor:move`;
      const n = document.createElement("span");
      n.style.cssText = `position:absolute;top:-1px;left:-1px;min-width:18px;padding:0 4px;background:${BLUE};color:#fff;font:bold 12px/18px system-ui;text-align:center;pointer-events:none`;
      const del = document.createElement("button");
      del.textContent = "×";
      del.setAttribute("aria-label", "Remove this box");
      del.style.cssText = `position:absolute;top:-11px;right:-11px;width:22px;height:22px;padding:0;border:2px solid #fff;border-radius:50%;background:${BLUE};color:#fff;font:bold 14px/16px system-ui;cursor:pointer`;
      el.append(n, del);
      for (const c of ["nw", "ne", "sw", "se"]) {
        const h = document.createElement("i"); // not a span: the box number is the box's only span
        h.dataset.corner = c;
        h.style.cssText = `position:absolute;width:10px;height:10px;background:#fff;border:2px solid ${BLUE};box-sizing:border-box;${c[0] === "n" ? "top" : "bottom"}:-6px;${c[1] === "w" ? "left" : "right"}:-6px;cursor:${c === "nw" || c === "se" ? "nwse" : "nesw"}-resize`;
        el.append(h);
      }
      const b = { el, n };
      del.onpointerdown = (e) => e.stopPropagation();
      del.onclick = (e) => { e.stopPropagation(); el.remove(); boxes.splice(boxes.indexOf(b), 1); renumber(); };
      place(b, r);
      shade.append(el);
      return b;
    };
    let drag = null; // { mode: "new" | "move" | "resize", b, corner, sx, sy, r0 }
    const finish = (ok) => {
      shade.remove(); removeEventListener("keydown", key, true);
      // Let the overlay leave the page before the screenshot is taken.
      requestAnimationFrame(() => requestAnimationFrame(() => resolve(ok && boxes.length ? { rects: boxes.map((b) => b.r), vw: view.innerWidth } : null)));
    };
    const key = (e) => {
      if (e.key !== "Escape" && e.key !== "Enter") return;
      e.preventDefault(); e.stopPropagation();
      finish(e.key === "Enter");
    };
    addEventListener("keydown", key, true);
    doneBtn.onclick = () => finish(true);
    shade.onpointerdown = (e) => {
      const b = boxes.find((x) => x.el.contains(e.target));
      if (b) drag = { mode: e.target.dataset?.corner ? "resize" : "move", b, corner: e.target.dataset?.corner, sx: e.clientX, sy: e.clientY, r0: { ...b.r } };
      else if (boxes.length < max) drag = { mode: "new", b: makeBox({ x: e.clientX, y: e.clientY, w: 0, h: 0 }), sx: e.clientX, sy: e.clientY };
      else return;
      shade.setPointerCapture(e.pointerId);
    };
    shade.onpointermove = (e) => {
      if (!drag) return;
      const { mode, b, corner, sx, sy, r0 } = drag, dx = e.clientX - sx, dy = e.clientY - sy;
      if (mode === "new") place(b, { x: Math.min(sx, e.clientX), y: Math.min(sy, e.clientY), w: Math.abs(dx), h: Math.abs(dy) });
      else if (mode === "move") place(b, { ...r0, x: Math.max(0, Math.min(view.innerWidth - r0.w, r0.x + dx)), y: Math.max(0, Math.min(view.innerHeight - r0.h, r0.y + dy)) });
      else {
        let x1 = r0.x, y1 = r0.y, x2 = r0.x + r0.w, y2 = r0.y + r0.h;
        if (corner[1] === "w") x1 += dx; else x2 += dx;
        if (corner[0] === "n") y1 += dy; else y2 += dy;
        place(b, { x: Math.min(x1, x2), y: Math.min(y1, y2), w: Math.max(MIN, Math.abs(x2 - x1)), h: Math.max(MIN, Math.abs(y2 - y1)) });
      }
    };
    shade.onpointerup = () => {
      if (!drag) return;
      const { mode, b } = drag;
      drag = null;
      if (mode !== "new") return;
      if (b.r.w > 4 && b.r.h > 4) { boxes.push(b); renumber(); } else b.el.remove();
      if (max === 1 && boxes.length === 1) finish(true); // a single free slot: nothing to arrange
    };
  });
}

// Crop rects (CSS px of the viewport) out of a screenshot. Scale from the screenshot/viewport ratio (DPI and page zoom).
// A captureVisibleTab image covers the viewport, so one uniform factor (derived from width) is the right model: the page is
// never stretched. Separate x/y factors would only "fix" a harness artifact where the captured surface's aspect differs
// from the emulated viewport, and they distort the height (35-media PDF tab, 15-browser-integration DPR crops).
// Edges are rounded once so adjacent boxes and sizes stay consistent.
async function cropRects(blob, { rects, vw }) {
  const image = await createImageBitmap(blob);
  const s = image.width / vw; // one uniform scale: the page is never stretched
  const out = [];
  for (const r of rects) {
    const x0 = Math.max(0, Math.round(r.x * s)), y0 = Math.max(0, Math.round(r.y * s));
    const x1 = Math.min(image.width, Math.round((r.x + r.w) * s)), y1 = Math.min(image.height, Math.round((r.y + r.h) * s));
    const canvas = new OffscreenCanvas(Math.max(1, x1 - x0), Math.max(1, y1 - y0));
    canvas.getContext("2d").drawImage(image, x0, y0, canvas.width, canvas.height, 0, 0, canvas.width, canvas.height);
    out.push(await canvas.convertToBlob({ type: "image/png" }));
  }
  image.close();
  return out;
}

async function selectArea() {
  if (isMock) return;
  try {
    const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
    if (!tab) return;
    const room = MAX_ATTACHMENTS - state.attachments.length;
    if (room <= 0) return showError(`Maximum ${MAX_ATTACHMENTS} attachments allowed.`);
    let picked;
    try {
      const local = localPdfView(tab.id);
      if (local) picked = await pickArea(room, local);
      else [{ result: picked }] = await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: pickArea, args: [room] });
      if (!picked) return; // cancelled
    } catch {
      picked = undefined; // script not allowed on this page: use the whole view
    }
    const dataUrl = await captureTab(await chrome.tabs.get(tab.id)); // read again: drawing the boxes took a while
    const shot = await (await fetch(dataUrl)).blob();
    const blobs = picked ? await cropRects(shot, picked) : [shot];
    await addFiles(blobs.map((b, i) => new File([b], !picked ? "page-view.png" : blobs.length > 1 ? `page-selection-${i + 1}.png` : "page-selection.png", { type: "image/png" })));
    input.focus();
  } catch (e) {
    showError(`Couldn't capture the page: ${e?.message || e}`);
  }
}
$("select-area-btn").onclick = selectArea;

// Selection sent from the right-click "Ask AI" menu (background.js). It also works in Chrome's PDF viewer, where
// selection.js cannot run. { text, tabId } becomes the Selected chip once the chat is ready; a bare string is quoted.
let askPending = null;
function applyAsk() {
  const a = askPending;
  askPending = null;
  if (a) void showSelection(a.tabId, a.text).then(() => { input.focus(); prewarm(); });
}
async function takeSelection() {
  const { askSelection } = await chrome.storage.session.get("askSelection");
  if (!askSelection) return;
  await chrome.storage.session.remove("askSelection");
  if (typeof askSelection === "object") { askPending = askSelection; if (state.sessionId) applyAsk(); return; }
  input.value = `> ${askSelection.replace(/\n/g, "\n> ")}\n\n`;
  autosize();
  updateSendEnabled();
  input.focus();
  prewarm();
}
if (!isMock && chrome.storage?.session) {
  void takeSelection();
  chrome.storage.session.onChanged.addListener((c) => c.askSelection?.newValue && void takeSelection());
}

// Closing the side panel ends its chat's agent session (the chat stays in History and can be reopened);
// otherwise every reopen would leave the previous session's process running.
addEventListener("pagehide", () => { clearPendingFrame(); finalizeTurnTrace("pagehide"); flushPendingTraceFrames(); voice.dispose(); if (state.sessionId) send({ type: "close_session", sessionId: state.sessionId }); });

// ---- start ----
renderSettings();
renderChips();
renderAttachmentChips();
setEmpty("Connecting…");
updateSendEnabled();
updateShareCapabilities();
void refreshSiteNotes();
void refreshMemoryEnabled();
if (!isMock) chrome.storage?.sync?.get({ focusSections: false }).then((s) => { state.focusSections = s.focusSections === true; }, () => {});
if (!isMock && globalThis.chrome?.storage?.onChanged) {
  chrome.storage.onChanged.addListener((changes, areaName) => {
    if (areaName === "local" && changes.scheduleNotice) showRunNotice(changes.scheduleNotice.newValue);
    if (areaName === "local" && KEY_NAMES.some((k) => k in changes)) {
      for (const k of KEY_NAMES) if (k in changes) savedKeys[changes[k].newValue ? "add" : "delete"](k);
      if (retryTurn?.bubble) offerRetry();
      for (const p of PROVIDERS) if (p.ownKey in changes && state.status[p.id]) state.status[p.id].signIn = "unknown"; // until the helper has tried it
      // A chat that could not start signed out opens again with the new key, or without the old one.
      if (state.signInNote && !state.sessionId && PROVIDERS.find((p) => p.id === state.provider).ownKey in changes) { state.signInNote = ""; awaitingKey = state.currentChat ?? "new"; }
      // An empty chat on the tab that just went away moves to one that is still there.
      if (state.started && !state.currentChat?.messages?.length && keyMissing()) newChat();
      renderProviders();
      updateSendEnabled();
    }
    if (areaName !== "sync") return;
    if (Object.keys(changes).some((k) => k.startsWith("sitenote:"))) void refreshSiteNotes();
    if ("focusSections" in changes) state.focusSections = changes.focusSections.newValue === true;
    if ("memoryEnabled" in changes) {
      state.memoryEnabled = Boolean(changes.memoryEnabled.newValue);
      updateRememberButtons();
    }
  });
}
void mathReady.then(refreshCurrentMarkdown).catch(err => console.error("Could not load math rendering:", err));
if (isMock) send({ type: "hello", version: PROTOCOL_VERSION });
// Reopen on the provider used last (a Gemini user otherwise waits for Claude's default, then for Gemini's slow cold start).
(async () => {
  try {
    const { lastProvider, ...keys } = (!isMock && await chrome.storage?.local?.get(["lastProvider", ...KEY_NAMES])) || {};
    for (const k of KEY_NAMES) if (keys[k]) savedKeys.add(k);
    if (shownProviders().some((p) => p.id === lastProvider)) state.provider = lastProvider;
  } catch { /* keep the default */ }
  renderProviders(); // first drawn once the saved keys are known, so no tab flashes in or out
  send({ type: "prewarm", provider: state.provider }); // launch the selected adapter now; the provider list round trip comes after
  send({ type: "list_providers" });
})();
