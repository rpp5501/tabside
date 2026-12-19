// AI Side Panel - Settings Controller
import { readSkills, saveCustomSkill, deleteCustomSkill, setBuiltinHidden } from "./skills.js";
import { readRoutines, deleteRoutine } from "./routines.js";
import { VOICE_DEFAULTS, sortVoices, formatVoiceLabel } from "./voice.js";
import { initSiteNotesOptions, initMemoryOptions } from "./options-site-memory.js";
import { initExternalMcpOptions } from "./external-mcp-options.js";

export const DEFAULT_SETTINGS = {
  pcAccess: false,
  autoAllowReadTools: true,
  keepReady: "1m",
  watchInterval: 60, // seconds between checks of a watched tab (watch.js clamps it to 30 s - 30 min)
  ...VOICE_DEFAULTS,
  memoryEnabled: false,
  externalMcp: false,
  agentMode: "guide",
  chromeAx: false,
  focusSections: false, // send only the section a narrow PDF question names (helper selectFocusedRange)
  siteAllow: "", // acting site lists, one site per line (act-gate.js parseSiteList)
  siteDeny: "",
};

let saveTimer = null;
let selectedVoiceURI = "";

function populateVoices(preferredURI = selectedVoiceURI) {
  const voiceEl = document.getElementById("voiceURI");
  if (!voiceEl) return;
  const voices = sortVoices(globalThis.speechSynthesis?.getVoices?.() || [], navigator?.language || "");
  const autoOpt = document.createElement("option");
  autoOpt.value = "";
  autoOpt.textContent = "Automatic (prefer local)";
  const options = [autoOpt];
  let found = !preferredURI;
  for (const v of voices) {
    if (!v?.voiceURI) continue;
    const opt = document.createElement("option");
    opt.value = v.voiceURI;
    opt.textContent = formatVoiceLabel(v);
    if (v.voiceURI === preferredURI) found = true;
    options.push(opt);
  }
  if (preferredURI && !found) {
    const kept = document.createElement("option");
    kept.value = preferredURI;
    kept.textContent = preferredURI;
    options.push(kept);
  }
  voiceEl.replaceChildren(...options);
  voiceEl.value = preferredURI || "";
}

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
  const watchIntervalEl = document.getElementById("watchInterval");
  const readAloudEl = document.getElementById("readAloud");
  const voiceURIEl = document.getElementById("voiceURI");
  const voiceRateEl = document.getElementById("voiceRate");
  const sendAfterSpeakingEl = document.getElementById("sendAfterSpeaking");
  const cloudSpeechConsentEl = document.getElementById("cloudSpeechConsent");
  const memoryEnabledEl = document.getElementById("memoryEnabled");
  const externalMcpEl = document.getElementById("externalMcp");

  if (watchIntervalEl) watchIntervalEl.value = String(settings.watchInterval ?? DEFAULT_SETTINGS.watchInterval);
  const mode = document.querySelector(`input[name="agentMode"][value="${settings.agentMode}"]`) || document.querySelector(`input[name="agentMode"][value="${DEFAULT_SETTINGS.agentMode}"]`);
  if (mode) mode.checked = true;
  for (const id of ["siteAllow", "siteDeny"]) document.getElementById(id).value = settings[id] ?? "";
  if (pcAccessEl) {
    pcAccessEl.checked = Boolean(settings.pcAccess);
  }
  if (autoAllowReadToolsEl) {
    autoAllowReadToolsEl.checked = Boolean(settings.autoAllowReadTools);
  }
  if (keepReadyEl) {
    keepReadyEl.value = settings.keepReady || DEFAULT_SETTINGS.keepReady;
  }
  selectedVoiceURI = settings.voiceURI || "";
  populateVoices(selectedVoiceURI);
  if (readAloudEl) {
    readAloudEl.checked = Boolean(settings.readAloud);
  }
  if (voiceURIEl) {
    voiceURIEl.value = selectedVoiceURI;
  }
  if (voiceRateEl) {
    voiceRateEl.value = String(settings.voiceRate || DEFAULT_SETTINGS.voiceRate);
  }
  if (sendAfterSpeakingEl) {
    sendAfterSpeakingEl.checked = Boolean(settings.sendAfterSpeaking);
  }
  if (cloudSpeechConsentEl) {
    cloudSpeechConsentEl.checked = Boolean(settings.cloudSpeechConsent);
  }
  if (memoryEnabledEl) {
    memoryEnabledEl.checked = Boolean(settings.memoryEnabled);
  }
  if (externalMcpEl) {
    externalMcpEl.checked = Boolean(settings.externalMcp);
  }
  const chromeAxEl = document.getElementById("chromeAx");
  if (chromeAxEl) chromeAxEl.checked = Boolean(settings.chromeAx);
  const focusSectionsEl = document.getElementById("focusSections");
  if (focusSectionsEl) focusSectionsEl.checked = Boolean(settings.focusSections);

  return settings;
}

export async function saveSettings() {
  const pcAccessEl = document.getElementById("pcAccess");
  const autoAllowReadToolsEl = document.getElementById("autoAllowReadTools");
  const keepReadyEl = document.getElementById("keepReady");
  const watchIntervalEl = document.getElementById("watchInterval");
  const readAloudEl = document.getElementById("readAloud");
  const voiceURIEl = document.getElementById("voiceURI");
  const voiceRateEl = document.getElementById("voiceRate");
  const sendAfterSpeakingEl = document.getElementById("sendAfterSpeaking");
  const cloudSpeechConsentEl = document.getElementById("cloudSpeechConsent");

  if (voiceURIEl) selectedVoiceURI = voiceURIEl.value;
  const memoryEnabledEl = document.getElementById("memoryEnabled");
  const externalMcpEl = document.getElementById("externalMcp");

  const settings = {
    pcAccess: pcAccessEl ? pcAccessEl.checked : DEFAULT_SETTINGS.pcAccess,
    autoAllowReadTools: autoAllowReadToolsEl
      ? autoAllowReadToolsEl.checked
      : DEFAULT_SETTINGS.autoAllowReadTools,
    keepReady: keepReadyEl ? keepReadyEl.value : DEFAULT_SETTINGS.keepReady,
    watchInterval: watchIntervalEl ? Number(watchIntervalEl.value) : DEFAULT_SETTINGS.watchInterval,
    readAloud: readAloudEl ? readAloudEl.checked : DEFAULT_SETTINGS.readAloud,
    voiceURI: voiceURIEl ? voiceURIEl.value : DEFAULT_SETTINGS.voiceURI,
    voiceRate: voiceRateEl ? Number(voiceRateEl.value) || DEFAULT_SETTINGS.voiceRate : DEFAULT_SETTINGS.voiceRate,
    sendAfterSpeaking: sendAfterSpeakingEl ? sendAfterSpeakingEl.checked : DEFAULT_SETTINGS.sendAfterSpeaking,
    cloudSpeechConsent: cloudSpeechConsentEl ? cloudSpeechConsentEl.checked : DEFAULT_SETTINGS.cloudSpeechConsent,
    memoryEnabled: memoryEnabledEl ? memoryEnabledEl.checked : DEFAULT_SETTINGS.memoryEnabled,
    externalMcp: externalMcpEl ? externalMcpEl.checked : DEFAULT_SETTINGS.externalMcp,
    agentMode: document.querySelector('input[name="agentMode"]:checked')?.value || DEFAULT_SETTINGS.agentMode,
    chromeAx: document.getElementById("chromeAx")?.checked ?? DEFAULT_SETTINGS.chromeAx,
    focusSections: document.getElementById("focusSections")?.checked ?? DEFAULT_SETTINGS.focusSections,
    siteAllow: document.getElementById("siteAllow")?.value ?? "",
    siteDeny: document.getElementById("siteDeny")?.value ?? "",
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

  // Asked from the click itself: Chrome only shows the permission prompt for a user gesture.
  document.getElementById("chromeAx")?.addEventListener("change", async (e) => {
    if (!e.target.checked) return;
    e.stopPropagation();
    e.target.checked = await chrome.permissions.request({ permissions: ["debugger"] }).catch(() => false);
    saveSettings();
  });

  loadSettings();
  globalThis.speechSynthesis?.addEventListener?.("voiceschanged", () => populateVoices(selectedVoiceURI));
  initSkills();
  initSiteNotesOptions();
  initMemoryOptions();
  void initExternalMcpOptions();
}

// ---- Skills (saved prompts) ----
function skillError(err) {
  const box = document.getElementById("skill-error");
  box.textContent = err ? (/quota/i.test(err.message) ? "Not saved: Chrome sync storage is full. Delete a skill or shorten the prompt." : `Not saved: ${err.message}`) : "";
  box.hidden = !err;
}

async function initSkills() {
  const list = document.getElementById("skills-list");
  const form = document.getElementById("skill-form");
  const nameEl = document.getElementById("skill-name");
  const promptEl = document.getElementById("skill-prompt");
  const saveBtn = document.getElementById("skill-save");
  const cancelBtn = document.getElementById("skill-cancel");
  let editing = null; // id of the custom skill being edited

  const reset = () => {
    editing = null;
    form.reset();
    saveBtn.textContent = "Add skill";
    cancelBtn.hidden = true;
  };
  const button = (label, ariaLabel, onclick) => {
    const b = document.createElement("button");
    b.type = "button";
    b.textContent = label;
    b.setAttribute("aria-label", ariaLabel);
    b.onclick = onclick;
    return b;
  };
  // Runs a storage write, shows its failure (quota) instead of throwing, then redraws.
  const run = async (write) => {
    try { await write(); skillError(null); } catch (err) { skillError(err); return false; }
    await render();
    return true;
  };

  async function render() {
    const skills = await readSkills();
    list.replaceChildren(...skills.map((s) => {
      const li = document.createElement("li");
      li.className = s.hidden ? "is-hidden" : "";
      const name = document.createElement("span");
      name.className = "skill-name";
      name.textContent = s.name;
      li.append(name);
      if (!s.custom) {
        const tag = document.createElement("span");
        tag.className = "tag";
        tag.textContent = s.style ? "Built-in · answer style" : "Built-in";
        li.append(tag, button(s.hidden ? "Show" : "Hide", `${s.hidden ? "Show" : "Hide"} ${s.name}`, () => run(() => setBuiltinHidden(s.id, !s.hidden))));
      } else {
        li.append(
          button("Edit", `Edit ${s.name}`, () => {
            editing = s.id;
            nameEl.value = s.name;
            promptEl.value = s.prompt;
            saveBtn.textContent = "Save changes";
            cancelBtn.hidden = false;
            nameEl.focus();
          }),
          button("Delete", `Delete ${s.name}`, () => { if (editing === s.id) reset(); run(() => deleteCustomSkill(s.id)); }),
        );
      }
      return li;
    }), ...(await readRoutines()).map((r) => { // saved from the panel after the AI acted; here they can only be deleted
      const li = document.createElement("li");
      const name = document.createElement("span");
      name.className = "skill-name";
      name.textContent = r.name;
      const tag = document.createElement("span");
      tag.className = "tag";
      tag.textContent = `Routine · ${r.steps.length} step${r.steps.length === 1 ? "" : "s"}`;
      li.append(name, tag, button("Delete", `Delete routine ${r.name}`, () => run(() => deleteRoutine(r.id))));
      return li;
    }));
  }

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const name = nameEl.value.trim(), prompt = promptEl.value.trim();
    if (!name || !prompt) return skillError(new Error("Name and prompt are both required."));
    if (await run(() => saveCustomSkill({ id: editing, name, prompt }))) reset();
  });
  cancelBtn.addEventListener("click", () => { reset(); skillError(null); });
  await render();
}

if (typeof document !== "undefined") {
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
}
