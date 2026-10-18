// AI Side Panel - Settings Controller

export const DEFAULT_SETTINGS = {
  pcAccess: false,
  autoAllowReadTools: true,
  keepReady: "15m",
};

let saveTimer = null;

function showSaved() {
  const statusEl = document.getElementById("status");
  if (!statusEl) return;
  statusEl.textContent = "Saved";
  statusEl.classList.add("visible");
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    statusEl.classList.remove("visible");
  }, 1800);
}

export async function loadSettings() {
  let settings = { ...DEFAULT_SETTINGS };

  if (typeof chrome !== "undefined" && chrome?.storage?.sync) {
    try {
      const stored = await chrome.storage.sync.get(DEFAULT_SETTINGS);
      settings = { ...DEFAULT_SETTINGS, ...stored };
    } catch (err) {
      console.warn("Could not read settings from chrome.storage.sync:", err);
    }
  }

  const pcAccessEl = document.getElementById("pcAccess");
  const autoAllowReadToolsEl = document.getElementById("autoAllowReadTools");
  const keepReadyEl = document.getElementById("keepReady");

  if (pcAccessEl) {
    pcAccessEl.checked = Boolean(settings.pcAccess);
  }
  if (autoAllowReadToolsEl) {
    autoAllowReadToolsEl.checked = Boolean(settings.autoAllowReadTools);
  }
  if (keepReadyEl) {
    keepReadyEl.value = settings.keepReady || DEFAULT_SETTINGS.keepReady;
  }

  return settings;
}

export async function saveSettings() {
  const pcAccessEl = document.getElementById("pcAccess");
  const autoAllowReadToolsEl = document.getElementById("autoAllowReadTools");
  const keepReadyEl = document.getElementById("keepReady");

  const settings = {
    pcAccess: pcAccessEl ? pcAccessEl.checked : DEFAULT_SETTINGS.pcAccess,
    autoAllowReadTools: autoAllowReadToolsEl
      ? autoAllowReadToolsEl.checked
      : DEFAULT_SETTINGS.autoAllowReadTools,
    keepReady: keepReadyEl ? keepReadyEl.value : DEFAULT_SETTINGS.keepReady,
  };

  if (typeof chrome !== "undefined" && chrome?.storage?.sync) {
    try {
      await chrome.storage.sync.set(settings);
    } catch (err) {
      console.error("Failed to save settings to chrome.storage.sync:", err);
    }
  }

  showSaved();
  return settings;
}

function init() {
  const form = document.getElementById("settings-form");
  if (form) {
    form.addEventListener("change", () => {
      saveSettings();
    });
  }

  loadSettings();
}

if (typeof document !== "undefined") {
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
}
