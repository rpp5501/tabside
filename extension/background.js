// Tabside - Background Service Worker
// Mirrored from shared/protocol.ts (source of truth).

import { executeTool, getPageText } from "./tools.js";
import { scheduleStore } from "./schedules.js";
import { runSchedule, RUN_LIMIT_MS } from "./schedule-runner.js";
import { chatIds } from "./chat-store.js";
import { isLocalPdf, localPdfFile, localPdfUrl } from "./local-pdf.js";

export const HOST_NAME = "com.aisidepanel.helper";
export const PROTOCOL_VERSION = 1;

// A local PDF reopened at the extension's own address (local-pdf.js). Every other page of the extension skips this worker.
globalThis.addEventListener?.("install", (e) => {
  e.addRoutes?.([{ condition: { not: { urlPattern: { pathname: "/local/*" } } }, source: "network" }])?.catch(() => {});
});
globalThis.addEventListener?.("fetch", (e) => {
  const file = localPdfFile(e.request.url);
  if (!file) return;
  e.respondWith(fetch(file).then(
    (r) => new Response(r.body, { headers: { "content-type": "application/pdf" } }), // always a PDF, so no file can run as a page of the extension
    () => new Response("This PDF can't be opened. It may have been moved or deleted, or \"Allow access to file URLs\" is off for this extension.", { status: 404, headers: { "content-type": "text/plain" } }),
  ));
});

// Reopens a local PDF there as it opens, whether or not the panel is open. Left alone: one the person went back to, and one
// open for a while (jumping to a page also changes its address), which may hold typed-in form values. Without "Allow access
// to file URLs" the script can't run, and nothing happens.
async function reopenLocalPdf(tab) {
  if (!isLocalPdf(tab.url)) return;
  const fresh = await chrome.scripting.executeScript({ target: { tabId: tab.id }, injectImmediately: true, func: () =>
    document.contentType === "application/pdf" && performance.now() < 10_000 && performance.getEntriesByType("navigation")[0]?.type !== "back_forward",
  }).then(([r]) => r?.result, () => false);
  if (fresh) await chrome.tabs.update(tab.id, { url: localPdfUrl(tab.url) }).catch(() => {}); // the tab was closed
}
chrome.tabs?.onUpdated?.addListener((tabId, change, tab) => { if (change.status) void reopenLocalPdf(tab); });
// Opening a PDF can be what starts Chrome, and then it can load before this worker does.
void chrome.tabs?.query({}).then((tabs) => tabs.forEach(reopenLocalPdf));

// Keep panel open on toolbar action click
chrome.sidePanel
  .setPanelBehavior({ openPanelOnActionClick: true })
  .catch((err) => console.error("Failed to set side panel behavior:", err));

// Right-click "Ask AI" on selected text, as in Gemini in Chrome: open the panel with the selection ready to ask about.
chrome.runtime.onInstalled.addListener((details) => {
  if (details?.reason === "install") void chrome.tabs.create({ url: "welcome.html" });
  chrome.contextMenus.create({ id: "ask-selection", title: "Ask AI about \"%s\"", contexts: ["selection"] });
  // Chrome injects content scripts only into pages loaded later, so a selection on an already open tab went unseen.
  chrome.tabs.query({}).then((tabs) => {
    for (const t of tabs) chrome.scripting.executeScript({ target: { tabId: t.id, allFrames: true }, files: ["selection.js"] }).catch(() => {});
  }, () => {});
});
chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (info.menuItemId !== "ask-selection" || !tab) return;
  chrome.sidePanel.open({ windowId: tab.windowId }).catch(() => {}); // must stay synchronous inside the click gesture
  void chrome.storage.session.set({ askSelection: { text: info.selectionText, tabId: tab.id } });
});

// Local storage holds the API keys, so the content script (selection.js, which uses no storage) cannot read it.
chrome.storage.local.setAccessLevel?.({ accessLevel: "TRUSTED_CONTEXTS" })?.catch?.(() => {});

// Active panel connections (one per window)
const panelPorts = new Set();
let scheduledOwner = null;
const isConnected = port => panelPorts.has(port) || (scheduledOwner !== null && port === scheduledOwner);
let nativePort = null;
let nativeReady = Promise.resolve();
let helloAck = null;
let idleTimer = null;
let idleGeneration = 0;
const activeTurns = new Set();
const pendingOperations = new Map();
const latestAcquisitions = new Map(); // panel port -> most recent new/resume request
const sessionOwners = new Map(); // local session id -> { port, provider, remoteSessionId }
const permissionSessions = new Map(); // permission request id -> local session id
let nextOperationId = 0;
const OPERATION_TYPES = new Set(["new_session", "resume_session", "sign_in", "prewarm", "close_session"]);
const ROUTINE_TOOLS = new Set(["get_accessibility_tree", "navigate", "click", "type", "scroll"]); // results the panel records
const isAcquisition = (msg) => msg.type === "new_session" || msg.type === "resume_session";

export const DEFAULT_SETTINGS = {
  pcAccess: false,
  autoAllowReadTools: true,
  keepReady: "1m",
  externalMcp: false,
  agentMode: "guide", // read | guide | dryrun | act (act-gate.js)
};

export async function getSettings() {
  try {
    const storage = chrome.storage?.sync || chrome.storage?.local;
    if (storage) {
      const stored = await storage.get(DEFAULT_SETTINGS);
      return {
        pcAccess: typeof stored?.pcAccess === "boolean" ? stored.pcAccess : DEFAULT_SETTINGS.pcAccess,
        autoAllowReadTools: typeof stored?.autoAllowReadTools === "boolean" ? stored.autoAllowReadTools : DEFAULT_SETTINGS.autoAllowReadTools,
        keepReady: ["1m", "15m", "always"].includes(stored?.keepReady) ? stored.keepReady : DEFAULT_SETTINGS.keepReady,
        externalMcp: typeof stored?.externalMcp === "boolean" ? stored.externalMcp : DEFAULT_SETTINGS.externalMcp,
        agentMode: ["read", "guide", "dryrun", "act"].includes(stored?.agentMode) ? stored.agentMode : DEFAULT_SETTINGS.agentMode,
      };
    }
  } catch (err) {
    console.error("Failed to get settings from storage:", err);
  }
  return { ...DEFAULT_SETTINGS };
}

export function getIdleDelayMs(keepReady) {
  switch (keepReady) {
    case "15m":
      return 900_000;
    case "always":
      return -1; // Never release
    default:
      return 60_000; // "1m"
  }
}

// What the user entered under Options > AI providers. Kept in local storage: sync would copy the keys to their Google account.
const PROVIDER_SETUP = ["claudeKey", "codexKey", "geminiKey", "nvidiaKey", "openrouterKey", "claudePath", "codexPath", "geminiPath"];
async function helperSettings() {
  const [settings, stored] = await Promise.all([getSettings(), chrome.storage.local.get(PROVIDER_SETUP)]);
  const setup = Object.fromEntries(PROVIDER_SETUP.filter(k => typeof stored?.[k] === "string" && stored[k]).map(k => [k, stored[k]]));
  return { type: "settings", ...settings, ...setup };
}

// The Options page, waiting for the next provider list.
const providerWaiters = [];
const answerProviders = (reply) => { for (const answer of providerWaiters.splice(0)) answer(reply); };
async function askProviders() {
  ensureNativeConnected();
  await sendSettingsToHelper(); // a key saved a moment ago has to be there first
  await sendToHelper({ type: "list_providers" });
}

async function sendSettingsToHelper() {
  const port = nativePort;
  if (!port) return;
  await nativeReady;
  const settings = await helperSettings();
  if (nativePort === port) {
    try {
      port.postMessage(settings);
    } catch (err) {
      console.error("Failed to post settings to native helper:", err);
    }
  }
}

async function sendHelloAndSettings(port) {
  port.postMessage({ type: "hello", version: PROTOCOL_VERSION });
  const settings = await helperSettings();
  if (nativePort !== port) throw new Error("Helper disconnected during initialization");
  port.postMessage(settings);
}

chrome.storage.onChanged.addListener((changes, areaName) => {
  if (areaName !== (chrome.storage.sync ? "sync" : "local")) return;
  if ("pcAccess" in changes || "autoAllowReadTools" in changes || "externalMcp" in changes || "agentMode" in changes || "keepReady" in changes) {
    sendSettingsToHelper().catch(err => console.error("Could not update helper settings:", err));
  }
  if ("keepReady" in changes) scheduleIdle();
});

function cancelIdle() {
  idleGeneration++;
  clearTimeout(idleTimer);
  idleTimer = null;
}

function isBusy() {
  return scheduledOwner || activeTurns.size || pendingOperations.size;
}

function clearConnections() {
  answerProviders({}); // not running
  scheduledOwner?.postMessage({ type: "error", message: "The helper disconnected." });
  activeTurns.clear();
  pendingOperations.clear();
  latestAcquisitions.clear();
  sessionOwners.clear();
  permissionSessions.clear();
}

function postToOwner(port, msg) {
  if (!isConnected(port)) return;
  try { port.postMessage(msg); } catch { /* already disconnected */ }
}

function forgetSession(sessionId) {
  sessionOwners.delete(sessionId);
  for (const [requestId, id] of permissionSessions) if (id === sessionId) permissionSessions.delete(requestId);
}

function currentOperation(requestId) {
  const operation = pendingOperations.get(requestId);
  return operation && isConnected(operation.origin) &&
    (!isAcquisition(operation.msg) || latestAcquisitions.get(operation.origin) === requestId) ? operation : null;
}

function closeUnownedSession(sessionId, sourcePort) {
  if (sessionOwners.has(sessionId) || [...pendingOperations.values()].some(op => op.msg.type === "close_session" && op.msg.sessionId === sessionId)) return;
  void sendToHelper({ type: "close_session", sessionId }, sourcePort).catch(() => {});
}

async function scheduleIdle() {
  cancelIdle();
  if (panelPorts.size || !nativePort || isBusy()) return;
  const generation = idleGeneration;
  const { keepReady } = await getSettings();
  if (generation !== idleGeneration || panelPorts.size || !nativePort || isBusy()) return;
  const delayMs = getIdleDelayMs(keepReady);
  if (delayMs < 0) return;
  idleTimer = setTimeout(() => {
    if (generation !== idleGeneration || panelPorts.size || !nativePort || isBusy()) return;
    const port = nativePort;
    nativePort = null;
    helloAck = null;
    clearConnections();
    port.disconnect();
  }, delayMs);
}

function helperMissing(detail) {
  return { type: "error", message: `The helper program is not installed or did not start${detail ? ` (${detail})` : ""}.`, helperMissing: true };
}

function broadcastToPanels(msg) {
  for (const port of panelPorts) {
    try {
      port.postMessage(msg);
    } catch {
      // Ignore disconnected ports
    }
  }
}

// selection.js: text highlighted on a page. Panels keep it only for tabs that are in their chat.
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg?.type === "aisp_selection" && sender.tab?.id && typeof msg.text === "string") {
    broadcastToPanels({ type: "page_selection", tabId: sender.tab.id, text: msg.text.slice(0, 20_000) });
    return;
  }
  if (msg?.type === "get_helper_path") {
    if (helloAck?.helperPath) {
      sendResponse({ helperPath: helloAck.helperPath });
      return;
    }
    ensureNativeConnected();
    sendResponse({ helperPath: null });
  }
  if (msg?.type === "get_providers" && sender.id === chrome.runtime.id && sender.url?.startsWith(chrome.runtime.getURL(""))) {
    providerWaiters.push(sendResponse);
    askProviders().catch(() => answerProviders({}));
    return true;
  }
});

async function sendToHelper(msg, expectedPort, origin = null) {
  const port = expectedPort || ensureNativeConnected();
  if (!port) throw new Error("Helper is not connected");
  // Register before awaiting initialization: another panel request can arrive during the storage read.
  if (OPERATION_TYPES.has(msg.type)) {
    msg = { ...msg, requestId: `operation_${++nextOperationId}` };
    pendingOperations.set(msg.requestId, { msg, origin, source: port });
    if (origin && isAcquisition(msg)) latestAcquisitions.set(origin, msg.requestId);
  }
  cancelIdle();
  try {
    await nativeReady;
    if (nativePort !== port) throw new Error("Helper disconnected");
    // A departing panel's close_session still goes out: its disconnect cleanup skipped the session because this close was pending.
    if (origin && msg.type !== "close_session" && (!isConnected(origin) || (isAcquisition(msg) && latestAcquisitions.get(origin) !== msg.requestId))) {
      pendingOperations.delete(msg.requestId);
      if (!panelPorts.size) scheduleIdle();
      return;
    }
    // Ownership may have changed while initialization was pending.
    if (origin && msg.sessionId && msg.type !== "close_session" && sessionOwners.get(msg.sessionId)?.port !== origin) {
      pendingOperations.delete(msg.requestId);
      return;
    }
    if (msg.type === "prompt") activeTurns.add(msg.sessionId);
    port.postMessage(msg);
  } catch (err) {
    if (msg.type === "tool_result" && msg.ok && /length/i.test(err?.message || "")) {
      // Answer Chrome's native-message size failure so the helper does not wait for its timeout.
      await sendToHelper({ type: "tool_result", callId: msg.callId, ok: false, error: "The result was too large to send to the helper." }, port);
      return;
    }
    if (nativePort === port) {
      nativePort = null;
      helloAck = null;
      clearConnections();
      port.disconnect();
      broadcastToPanels(helperMissing(err?.message));
    }
    throw err;
  }
  if (!panelPorts.size) scheduleIdle();
}

async function handleHelperMessage(msg, sourcePort) {
  if (nativePort !== sourcePort || !msg || typeof msg !== "object") return;
  if (msg.type === "hello_ack") {
    helloAck = msg;
    if (typeof msg.helperPath === "string") {
      chrome.storage?.local?.set?.({ helperPath: msg.helperPath })?.catch?.(() => {});
    }
  }
  if (msg.type === "providers") answerProviders({ providers: msg.providers });
  if (msg.type === "error" && msg.requestId === undefined && msg.sessionId === undefined) answerProviders({ error: msg.message });
  if (msg.type === "turn_done") activeTurns.delete(msg.sessionId);
  if (msg.type === "operation_done") {
    const operation = pendingOperations.get(msg.requestId);
    if (operation?.source !== sourcePort || operation.msg.type !== msg.operation) return;
    pendingOperations.delete(msg.requestId);
    if (msg.operation === "close_session") activeTurns.delete(operation.msg.sessionId);
    if (!panelPorts.size) scheduleIdle();
    return;
  }

  if (msg.type === "session_started") {
    const operation = currentOperation(msg.requestId);
    const owner = sessionOwners.get(msg.sessionId);
    // The helper replaced an open chat's agent session on its own: its panel must save the new id.
    if (msg.requestId === undefined && owner) {
      owner.remoteSessionId = msg.remoteSessionId;
      postToOwner(owner.port, { ...msg, replaced: true });
      return;
    }
    if (!operation || operation.source !== sourcePort || !isAcquisition(operation.msg) || operation.msg.provider !== msg.provider) {
      closeUnownedSession(msg.sessionId, sourcePort);
      return;
    }
    if (owner && owner.port !== operation.origin) {
      postToOwner(operation.origin, { type: "error", message: "This chat is already open in another panel. Close it there before reopening it." });
      return; // Never close another panel's session, including an aliased resume result.
    }
    sessionOwners.set(msg.sessionId, { port: operation.origin, provider: msg.provider, remoteSessionId: msg.remoteSessionId });
    postToOwner(operation.origin, msg);
    return;
  }

  if (msg.type === "error" || msg.type === "sign_in_required") {
    if (msg.requestId !== undefined) {
      const operation = currentOperation(msg.requestId);
      if (operation?.source === sourcePort) postToOwner(operation.origin, msg);
      return;
    }
    // Auth URLs and account gates must originate in a correlated operation.
    if (msg.type === "sign_in_required") return;
  }

  if (scheduledOwner && sessionOwners.get(msg.sessionId)?.port === scheduledOwner) {
    if (msg.type === "tool_call") {
      await sendToHelper({ type: "tool_result", callId: msg.callId, ok: false, error: "Scheduled prompts cannot use browser tools." }, sourcePort);
    } else if (msg.type === "permission_request") {
      await sendToHelper({ type: "permission_response", requestId: msg.requestId, allow: false }, sourcePort);
    } else {
      postToOwner(scheduledOwner, msg);
    }
    return;
  }

  // Intercept helper tool_call: run it via tools.js and reply with tool_result.
  // Do not forward tool_call to the panel.
  if (msg.type === "tool_call") {
    const { callId, tool, args } = msg;
    if (!callId) {
      console.error("Received tool_call without callId:", msg);
      return;
    }
    try {
      if (msg.sessionId !== undefined) {
        if (!sessionOwners.has(msg.sessionId)) throw new Error("Session closed; browser tool cancelled.");
      } else {
        if (tool === "find_in_page") throw new Error("find_in_page is only available to internal chat sessions.");
        const { externalMcp } = await getSettings();
        if (nativePort !== sourcePort) return;
        if (!externalMcp) throw new Error("External MCP access is disabled.");
        // The helper outlives the panel (keepReady), but only a panel can show that the tab is being read.
        if (!panelPorts.size) throw new Error("Tabside is closed. Open the side panel in Chrome, then try again.");
      }
      // The panel keeps the chat's task state (task-state.js): an action that started but never reported back stays "uncertain".
      if (msg.sessionId !== undefined) postToOwner(sessionOwners.get(msg.sessionId)?.port, { type: "tool_event", sessionId: msg.sessionId, callId, tool, args, phase: "start" });
      const result = await executeTool(tool, args);
      await sendToHelper({ type: "tool_result", callId, ok: true, result }, sourcePort);
      if (msg.sessionId !== undefined) {
        const port = sessionOwners.get(msg.sessionId)?.port;
        const effect = result?.effect;
        postToOwner(port, {
          type: "tool_event", sessionId: msg.sessionId, callId, tool, args, phase: "ok", acted: result?.acted,
          // Only a change the page showed counts as done; a click with no visible effect, or a page still loading, may or may not have worked.
          uncertain: effect?.verified === false || (tool === "navigate" && result?.status === "loading"),
          dry: typeof result === "string" && result.startsWith("Dry run:"), // act.js dry run: nothing was performed
        });
        // The panel offers to save what the AI did as a routine (routines.js).
        if (ROUTINE_TOOLS.has(tool)) postToOwner(port, { type: "tool_done", sessionId: msg.sessionId, tool, args, result });
      }
    } catch (err) {
      if (msg.sessionId !== undefined) postToOwner(sessionOwners.get(msg.sessionId)?.port, { type: "tool_event", sessionId: msg.sessionId, callId, tool, args, phase: "error" });
      if (nativePort !== sourcePort) return;
      await sendToHelper({
        type: "tool_result",
        callId,
        ok: false,
        error: err?.message || String(err),
      }, sourcePort);
    }
    return;
  }

  if (msg.sessionId !== undefined) {
    const owner = sessionOwners.get(msg.sessionId);
    if (owner) {
      if (msg.type === "permission_request") permissionSessions.set(msg.requestId, msg.sessionId);
      postToOwner(owner.port, msg);
    }
    if (msg.type === "turn_done") {
      for (const [requestId, sessionId] of permissionSessions) if (sessionId === msg.sessionId) permissionSessions.delete(requestId);
    }
  } else broadcastToPanels(msg);
  if (!panelPorts.size) scheduleIdle();
}

function ensureNativeConnected() {
  if (nativePort) {
    return nativePort;
  }

  try {
    const port = chrome.runtime.connectNative(HOST_NAME);
    nativePort = port;
    helloAck = null;

    port.onMessage.addListener((msg) => {
      handleHelperMessage(msg, port).catch(err => console.error("Could not handle helper message:", err));
    });

    port.onDisconnect.addListener(() => {
      const lastError =
        chrome.runtime.lastError?.message || "Helper process disconnected";
      if (nativePort !== port) return;
      const wasUp = !!helloAck; // it worked and then stopped: panels reconnect (panel.js reconnectChat)
      nativePort = null;
      helloAck = null;
      clearConnections();
      cancelIdle();
      broadcastToPanels({
        ...helperMissing(lastError),
        ...(wasUp ? { helperLost: true } : {}),
      });
    });

    nativeReady = sendHelloAndSettings(port);
    nativeReady.catch(err => {
      if (nativePort !== port) return;
      nativePort = null;
      helloAck = null;
      clearConnections();
      cancelIdle();
      port.disconnect();
      broadcastToPanels(helperMissing(err?.message));
    });

    return port;
  } catch (err) {
    nativePort = null;
    clearConnections();
    broadcastToPanels(helperMissing(err?.message || String(err)));
    return null;
  }
}

async function handlePanelMessage(msg, port) {
  try {
    if (!panelPorts.has(port) || !msg || typeof msg !== "object") return;
    if (msg.type === "tool_result") throw new Error("Browser tool results are handled by the background worker.");
    if (msg.type === "permission_response") {
      const sessionId = permissionSessions.get(msg.requestId);
      if (!sessionId || sessionOwners.get(sessionId)?.port !== port) throw new Error("This permission does not belong to this panel.");
      permissionSessions.delete(msg.requestId);
    } else if (msg.sessionId && sessionOwners.get(msg.sessionId)?.port !== port) {
      throw new Error("This session does not belong to this panel. Start a new chat.");
    }
    if (msg.type === "resume_session") {
      const sameRemote = value => value.provider === msg.provider && value.remoteSessionId === msg.remoteSessionId;
      if ([...sessionOwners.values()].some(sameRemote) || [...pendingOperations.values()].some(op => op.msg.type === "resume_session" && sameRemote(op.msg))) {
        throw new Error("This chat is already open or reopening in another panel. Close it there before reopening it.");
      }
    }
    if (msg.type === "close_session") forgetSession(msg.sessionId);
    await sendToHelper(msg, undefined, port);
  } catch (err) {
    // With no helper connected, a request's own error ("disconnected during initialization") would replace the install hint.
    const detail = err?.message || String(err);
    postToOwner(port, nativePort ? { type: "error", message: detail } : helperMissing(detail));
  }
}

chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== "panel") return;

  panelPorts.add(port);
  cancelIdle();

  port.onDisconnect.addListener(() => {
    panelPorts.delete(port);
    latestAcquisitions.delete(port);
    for (const [sessionId, owner] of sessionOwners) if (owner.port === port) {
      forgetSession(sessionId);
      closeUnownedSession(sessionId, nativePort);
    }
    // Pending acquisitions finish before cleanup closes their returned sessions.
    scheduleIdle();
  });

  port.onMessage.addListener((msg) => {
    handlePanelMessage(msg, port);
  });

  // Lazily connect to native helper on panel connect and send hello + settings
  ensureNativeConnected();
  if (helloAck) port.postMessage(helloAck);
});

function connectSchedule(postMessage) {
  const owner = { postMessage };
  scheduledOwner = owner;
  cancelIdle();
  const port = ensureNativeConnected();
  return {
    send: msg => port ? sendToHelper(msg, port, owner) : Promise.reject(new Error("The helper is not connected.")),
    close(cancel) {
      scheduledOwner = null;
      latestAcquisitions.delete(owner);
      for (const [id, op] of pendingOperations) if (op.origin === owner) pendingOperations.delete(id);
      for (const [sessionId, session] of sessionOwners) if (session.port === owner) {
        forgetSession(sessionId);
        if (cancel) void sendToHelper({ type: "cancel", sessionId }, port).catch(() => {});
        closeUnownedSession(sessionId, port);
      }
      scheduleIdle();
    },
  };
}

const schedules = scheduleStore(chrome.storage.local);
const scheduleAlarm = "scheduled-prompts";

// The panel shows this as a notice until it is dismissed or opened.
async function noteRun({ name, runs }, result) {
  const { scheduleNotice: unseen } = await chrome.storage.local.get(["scheduleNotice"]);
  await chrome.storage.local.set({ scheduleNotice: {
    name, chatId: runs[0].chatId, ok: result.status === "completed", error: result.error || "",
    more: unseen ? unseen.more + 1 : 0,
  } });
}
let scheduleQueue = Promise.resolve();
let needsRecovery = true;
let refreshQueued = false;

async function armNextRun() {
  const times = (await schedules.list()).filter(s => s.enabled).map(s => s.nextRun);
  if (times.length) await chrome.alarms.create(scheduleAlarm, { when: Math.min(...times) });
  else await chrome.alarms.clear(scheduleAlarm);
}

async function processSchedules(id, lastRun) {
  if (!id) refreshQueued = false;
  if (needsRecovery) {
    const saved = new Set(await chatIds(chrome.storage.local).catch(() => []));
    if (await schedules.recover(saved)) await chrome.action.setBadgeText({ text: "!" });
    needsRecovery = false;
  }
  const dueBy = Date.now();
  try {
    do {
      const schedule = await schedules.claim(id, dueBy, lastRun);
      if (!schedule) break;
      needsRecovery = true;
      // A one-shot alarm has already fired. Leave a wake-up if this worker dies mid-run.
      await chrome.alarms.create(scheduleAlarm, { when: Date.now() + RUN_LIMIT_MS });
      const result = await runSchedule(schedule, {
        tabs: chrome.tabs, getPageText, storage: chrome.storage, connect: connectSchedule,
      });
      await schedules.finish(schedule.id, result);
      needsRecovery = false;
      await chrome.action.setBadgeText({ text: result.status === "completed" ? "1" : "!" });
      await noteRun(schedule, result).catch(err => console.error("Could not record the scheduled result:", err));
    } while (!id);
  } finally {
    await armNextRun();
  }
}

// Alarms, startup and explicit runs share one queue. Only storage transactions hold the lock.
function enqueueSchedule(id, lastRun) {
  const work = scheduleQueue.then(() => processSchedules(id, lastRun));
  scheduleQueue = work.catch(err => console.error("Scheduled prompt failed:", err));
  return work;
}

function refreshSchedules() {
  if (refreshQueued) return;
  refreshQueued = true;
  void enqueueSchedule();
}
chrome.alarms.onAlarm.addListener(alarm => {
  if (alarm.name === scheduleAlarm) refreshSchedules();
});
chrome.runtime.onInstalled.addListener(refreshSchedules);
chrome.runtime.onStartup.addListener(refreshSchedules);
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && changes.schedules) refreshSchedules();
});
chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  if (msg?.type !== "run_schedule" || sender.id !== chrome.runtime.id || !sender.url?.startsWith(chrome.runtime.getURL(""))) return;
  if (typeof msg.id !== "string" || !msg.id) return;
  enqueueSchedule(msg.id, msg.lastRun).then(() => reply({ ok: true }), err => reply({ error: err.message }));
  return true;
});
refreshSchedules();
