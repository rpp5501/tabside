// AI Side Panel - Background Service Worker
// Mirrored from shared/protocol.ts (source of truth).

import { executeTool } from "./tools.js";

export const HOST_NAME = "com.aisidepanel.helper";
export const PROTOCOL_VERSION = 1;

// Keep panel open on toolbar action click
chrome.sidePanel
  .setPanelBehavior({ openPanelOnActionClick: true })
  .catch((err) => console.error("Failed to set side panel behavior:", err));

// Right-click "Ask AI" on selected text, as in Gemini in Chrome: open the panel with the selection ready to ask about.
chrome.runtime.onInstalled.addListener(() => {
  chrome.contextMenus.create({ id: "ask-selection", title: "Ask AI about \"%s\"", contexts: ["selection"] });
});
chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (info.menuItemId !== "ask-selection" || !tab) return;
  chrome.sidePanel.open({ windowId: tab.windowId }).catch(() => {}); // must stay synchronous inside the click gesture
  void chrome.storage.session.set({ askSelection: info.selectionText });
});

// Active panel connections (one per window)
const panelPorts = new Set();
let nativePort = null;
let idleTimer = null;

export const DEFAULT_SETTINGS = {
  pcAccess: false,
  autoAllowReadTools: true,
  keepReady: "15m",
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
      return 900_000;
  }
}

async function sendSettingsToHelper() {
  if (!nativePort) return;
  const settings = await getSettings();
  if (nativePort) {
    try {
      nativePort.postMessage({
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
  try {
    port.postMessage({ type: "hello", version: PROTOCOL_VERSION });  } catch (err) {
    nativePort = null;
    return;
  }
  await sendSettingsToHelper();
}

chrome.storage.onChanged.addListener((changes, areaName) => {
  if (areaName !== "sync") return;
  if ("pcAccess" in changes || "autoAllowReadTools" in changes) {
    sendSettingsToHelper();
  }
});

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
    const native = ensureNativeConnected();
    if (native) {
      sendHelloAndSettings(native);
    }
  }
  if (nativePort) {
    try {
      nativePort.postMessage(msg);
    } catch (err) {
      console.error("Failed to post message to native helper:", err);
      if (msg.type === "tool_result" && msg.ok && /length/i.test(err?.message || "")) {
        // Over Chrome's 64 MiB native-message limit: answer with an error instead of dropping the port and leaving the helper waiting 60 s.
        sendToHelper({ type: "tool_result", callId: msg.callId, ok: false, error: "The result was too large to send to the helper." });
        return;
      }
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
    const native = ensureNativeConnected();
    if (native) {
      sendHelloAndSettings(native);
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

  port.onDisconnect.addListener(async () => {
    panelPorts.delete(port);
    // No panel left: release the helper (and its agents) after a grace period, so a quick reopen stays instant.
    if (panelPorts.size === 0) {
      const { keepReady } = await getSettings();
      if (panelPorts.size !== 0) return;
      const delayMs = getIdleDelayMs(keepReady);
      if (delayMs < 0) {
        // "always" -> keep ready indefinitely
        return;
      }
      idleTimer = setTimeout(() => {
        if (panelPorts.size === 0 && nativePort) {
          nativePort.disconnect();
          nativePort = null;
        }
      }, delayMs);
    }
  });

  port.onMessage.addListener((msg) => {
    handlePanelMessage(msg, port);
  });

  // Lazily connect to native helper on panel connect and send hello + settings
  const isNewConnection = !nativePort;
  const native = ensureNativeConnected();
  if (native && isNewConnection) {
    sendHelloAndSettings(native);
  }
});
