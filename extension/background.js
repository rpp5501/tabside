// AI Side Panel - Background Service Worker
// Mirrored from shared/protocol.ts (source of truth).

import { executeTool } from "./tools.js";

export const HOST_NAME = "com.aisidepanel.helper";
export const PROTOCOL_VERSION = 1;

// Keep panel open on toolbar action click
chrome.sidePanel
  .setPanelBehavior({ openPanelOnActionClick: true })
  .catch((err) => console.error("Failed to set side panel behavior:", err));

// Active panel connections (one per window)
const panelPorts = new Set();
let nativePort = null;
let nativeReady = Promise.resolve();
let helloAck = null;
let idleTimer = null;
let idleGeneration = 0;
const activeTurns = new Set();
const pendingOperations = new Map();

export const DEFAULT_SETTINGS = {
  pcAccess: false,
  autoAllowReadTools: true,
  keepReady: "1m",
};

export async function getSettings() {
  try {
    const storage = chrome.storage?.sync || chrome.storage?.local;
    if (storage) {
      const stored = await storage.get(DEFAULT_SETTINGS);
      return {
        pcAccess: typeof stored?.pcAccess === "boolean" ? stored.pcAccess : DEFAULT_SETTINGS.pcAccess,
        autoAllowReadTools: typeof stored?.autoAllowReadTools === "boolean" ? stored.autoAllowReadTools : DEFAULT_SETTINGS.autoAllowReadTools,
        keepReady: typeof stored?.keepReady === "string" ? stored.keepReady : DEFAULT_SETTINGS.keepReady,
      };
    }
  } catch (err) {
    console.error("Failed to get settings from storage:", err);
  }
  return { ...DEFAULT_SETTINGS };
}

export function getIdleDelayMs(keepReady) {
  switch (keepReady) {
    case "1m":
      return 60_000;
    case "15m":
      return 900_000;
    case "always":
      return -1; // Never release
    default:
      return 60_000;
  }
}

async function sendSettingsToHelper() {
  const port = nativePort;
  if (!port) return;
  await nativeReady;
  const settings = await getSettings();
  if (nativePort === port) {
    try {
      port.postMessage({
        type: "settings",
        pcAccess: Boolean(settings.pcAccess),
        autoAllowReadTools: Boolean(settings.autoAllowReadTools),
      });
    } catch (err) {
      console.error("Failed to post settings to native helper:", err);
    }
  }
}

async function sendHelloAndSettings(port) {
  port.postMessage({ type: "hello", version: PROTOCOL_VERSION });
  const settings = await getSettings();
  if (nativePort !== port) throw new Error("Helper disconnected during initialization");
  port.postMessage({ type: "settings", pcAccess: settings.pcAccess, autoAllowReadTools: settings.autoAllowReadTools });
}

chrome.storage.onChanged.addListener((changes, areaName) => {
  if (areaName !== (chrome.storage.sync ? "sync" : "local")) return;
  if ("pcAccess" in changes || "autoAllowReadTools" in changes) {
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
  return activeTurns.size || pendingOperations.size;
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
    port.disconnect();
  }, delayMs);
}

function getHelperNotInstalledMessage(detail) {
  const extId = chrome.runtime?.id || "<extension-id>";
  const reason = detail ? ` (${detail})` : "";
  return `Native messaging helper is not installed or failed to connect${reason}. Please run:\n  powershell scripts/install-native-host.ps1 -ExtensionId ${extId}`;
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

async function sendToHelper(msg, expectedPort) {
  const port = expectedPort || ensureNativeConnected();
  if (!port) throw new Error("Helper is not connected");
  await nativeReady;
  if (nativePort !== port) throw new Error("Helper disconnected");
  if (msg.type === "prompt") activeTurns.add(msg.sessionId);
  if (msg.type === "new_session" || msg.type === "resume_session" || msg.type === "sign_in") {
    const key = `${msg.type}:${msg.provider}`;
    pendingOperations.set(key, (pendingOperations.get(key) || 0) + 1);
  }
  cancelIdle();
  try {
    port.postMessage(msg);
  } catch (err) {
    if (nativePort === port) {
      nativePort = null;
      helloAck = null;
      activeTurns.clear();
      pendingOperations.clear();
      port.disconnect();
    }
    throw err;
  }
  if (!panelPorts.size) scheduleIdle();
}

async function handleHelperMessage(msg, sourcePort) {
  if (nativePort !== sourcePort || !msg || typeof msg !== "object") return;
  if (msg.type === "hello_ack") helloAck = msg;
  if (msg.type === "turn_done") activeTurns.delete(msg.sessionId);
  if (msg.type === "operation_done") {
    const key = `${msg.operation}:${msg.provider}`;
    const count = pendingOperations.get(key) || 0;
    if (count > 1) pendingOperations.set(key, count - 1);
    else pendingOperations.delete(key);
    if (!panelPorts.size) scheduleIdle();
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
      const result = await executeTool(tool, args);
      await sendToHelper({ type: "tool_result", callId, ok: true, result }, sourcePort);
    } catch (err) {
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

  // Relay all other helper -> panel messages unchanged to connected panels
  broadcastToPanels(msg);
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
      nativePort = null;
      helloAck = null;
      activeTurns.clear();
      pendingOperations.clear();
      cancelIdle();
      broadcastToPanels({
        type: "error",
        message: getHelperNotInstalledMessage(lastError),
      });
    });

    nativeReady = sendHelloAndSettings(port);
    nativeReady.catch(err => {
      if (nativePort !== port) return;
      nativePort = null;
      port.disconnect();
      broadcastToPanels({ type: "error", message: getHelperNotInstalledMessage(err?.message) });
    });

    return port;
  } catch (err) {
    nativePort = null;
    broadcastToPanels({
      type: "error",
      message: getHelperNotInstalledMessage(err?.message || String(err)),
    });
    return null;
  }
}

async function handlePanelMessage(msg, port) {
  try {
    await sendToHelper(msg);
  } catch (err) {
    try {
      port.postMessage({
        type: "error",
        message: getHelperNotInstalledMessage(err?.message),
      });
    } catch {}
  }
}

chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== "panel") return;

  panelPorts.add(port);
  cancelIdle();

  port.onDisconnect.addListener(() => {
    panelPorts.delete(port);
    // Active turns, startup and sign-in finish before the grace period starts.
    scheduleIdle();
  });

  port.onMessage.addListener((msg) => {
    handlePanelMessage(msg, port);
  });

  // Lazily connect to native helper on panel connect and send hello + settings
  ensureNativeConnected();
  if (helloAck) port.postMessage(helloAck);
});
