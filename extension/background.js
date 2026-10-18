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
const HELPER_IDLE_MS = 60_000;
let idleTimer = null;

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

function sendToHelper(msg) {
  if (!nativePort) {
    ensureNativeConnected();
  }
  if (nativePort) {
    try {
      nativePort.postMessage(msg);
    } catch (err) {
      console.error("Failed to post message to native helper:", err);
      nativePort = null;
    }
  }
}

async function handleHelperMessage(msg) {
  if (!msg || typeof msg !== "object") return;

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
      sendToHelper({ type: "tool_result", callId, ok: true, result });
    } catch (err) {
      sendToHelper({
        type: "tool_result",
        callId,
        ok: false,
        error: err?.message || String(err),
      });
    }
    return;
  }

  // Relay all other helper -> panel messages unchanged to connected panels
  broadcastToPanels(msg);
}

function ensureNativeConnected() {
  if (nativePort) {
    return nativePort;
  }

  try {
    const port = chrome.runtime.connectNative(HOST_NAME);
    nativePort = port;

    port.onMessage.addListener((msg) => {
      handleHelperMessage(msg);
    });

    port.onDisconnect.addListener(() => {
      const lastError =
        chrome.runtime.lastError?.message || "Helper process disconnected";
      nativePort = null;
      broadcastToPanels({
        type: "error",
        message: getHelperNotInstalledMessage(lastError),
      });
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

function handlePanelMessage(msg, port) {
  // Reconnect on the next panel message if currently disconnected
  if (!nativePort) {
    ensureNativeConnected();
    if (nativePort) {
      try {
        nativePort.postMessage({ type: "hello", version: PROTOCOL_VERSION });
      } catch {}
    }
  }

  if (nativePort) {
    try {
      nativePort.postMessage(msg);
    } catch (err) {
      nativePort = null;
      try {
        port.postMessage({
          type: "error",
          message: getHelperNotInstalledMessage(err?.message),
        });
      } catch {}
    }
  } else {
    try {
      port.postMessage({
        type: "error",
        message: getHelperNotInstalledMessage(),
      });
    } catch {}
  }
}

chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== "panel") return;

  panelPorts.add(port);
  clearTimeout(idleTimer);

  port.onDisconnect.addListener(() => {
    panelPorts.delete(port);
    // No panel left: release the helper (and its agents) after a grace period, so a quick reopen stays instant.
    if (panelPorts.size === 0) {
      idleTimer = setTimeout(() => {
        if (panelPorts.size === 0 && nativePort) { nativePort.disconnect(); nativePort = null; }
      }, HELPER_IDLE_MS);
    }
  });

  port.onMessage.addListener((msg) => {
    handlePanelMessage(msg, port);
  });

  // Lazily connect to native helper on panel connect and send hello
  const native = ensureNativeConnected();
  if (native) {
    try {
      native.postMessage({ type: "hello", version: PROTOCOL_VERSION });
    } catch (err) {
      nativePort = null;
      try {
        port.postMessage({
          type: "error",
          message: getHelperNotInstalledMessage(err?.message),
        });
      } catch {}
    }
  }
});
