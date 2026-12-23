// AI Side Panel - Settings Controller
import { readSkills, saveCustomSkill, deleteCustomSkill, setBuiltinHidden } from "./skills.js";
import { readRoutines, deleteRoutine } from "./routines.js";
import { VOICE_DEFAULTS, sortVoices, formatVoiceLabel } from "./voice.js";
import { initSiteNotesOptions, initMemoryOptions } from "./options-site-memory.js";
import { initExternalMcpOptions } from "./external-mcp-options.js";
import { initSchedules } from "./options-schedules.js";

export const DEFAULT_SETTINGS = {
  pcAccess: false,
  autoAllowReadTools: true,
  keepReady: "1m",
  watchInterval: 60, // seconds between checks of a watched tab (watch.js clamps it to 30 s - 30 min)
  ...VOICE_DEFAULTS,
  memoryEnabled: false,
  externalMcp: false,
  agentMode: "guide",
  focusSections: false, // send only the section a narrow PDF question names (helper selectFocusedRange)
  siteAllow: "", // acting site lists, one site per line (act-gate.js parseSiteList)
  siteDeny: "",
};

let saveTimer = null;
// The form's values as last loaded or stored; null until a load succeeds, so defaults never overwrite stored settings.
let saved = null;
let saveQueue = Promise.resolve();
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

function setStatus(text, isError) {
  const statusEl = document.getElementById("status");
  if (!statusEl) return null;
  clearTimeout(saveTimer);
  statusEl.setAttribute("role", isError ? "alert" : "status");
  statusEl.setAttribute("aria-live", isError ? "assertive" : "polite");
  statusEl.classList.toggle("error", isError);
  statusEl.textContent = text;
  statusEl.classList.add("visible");
  return statusEl;
}

function notSavedMessage([key, err]) {
  if (/QUOTA_BYTES_PER_ITEM/.test(err?.message) && (key === "siteAllow" || key === "siteDeny")) {
    const list = key === "siteAllow" ? "Only act on these sites" : "Never act on these sites";
    return `Not saved: the list "${list}" is too long for Chrome sync storage (8 KB). Make it shorter.`;
  }
  if (/QUOTA_BYTES/.test(err?.message)) return "Not saved: Chrome sync storage is full.";
  return `Not saved: ${err?.message || err}`;
}

function showSaved() {
  const statusEl = setStatus("Saved", false);
  if (!statusEl) return;
  saveTimer = setTimeout(() => {
    statusEl.classList.remove("visible");
  }, 1800);
}

function setFormDisabled(disabled) {
  for (const el of [...Object.keys(DEFAULT_SETTINGS).map((id) => document.getElementById(id)), ...document.querySelectorAll('input[name="agentMode"]')]) {
    if (el) el.disabled = disabled;
  }
}

export async function loadSettings() {
  let settings = { ...DEFAULT_SETTINGS };
  let failed = false;
  saved = null;
  setFormDisabled(true); // a change made before the stored values arrive would be overwritten by them

  if (typeof chrome !== "undefined" && chrome?.storage?.sync) {
    try {
      const stored = await chrome.storage.sync.get(DEFAULT_SETTINGS);
      settings = { ...DEFAULT_SETTINGS, ...stored };
    } catch (err) {
      console.warn("Could not read settings from chrome.storage.sync:", err);
      failed = true;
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
  const focusSectionsEl = document.getElementById("focusSections");
  if (focusSectionsEl) focusSectionsEl.checked = Boolean(settings.focusSections);

  if (failed) {
    // What is on screen is not what is stored, so nothing here may be changed or saved.
    setStatus("Could not load your settings, so they cannot be changed here. Reload the page to try again.", true);
  } else {
    saved = readForm();
    setFormDisabled(false);
  }

  return settings;
}

function readForm() {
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

  return {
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
    focusSections: document.getElementById("focusSections")?.checked ?? DEFAULT_SETTINGS.focusSections,
    siteAllow: document.getElementById("siteAllow")?.value ?? "",
    siteDeny: document.getElementById("siteDeny")?.value ?? "",
  };
}

/** Writes only what changed, one key at a time, so one rejected value cannot block the others. */
export function saveSettings() {
  return (saveQueue = saveQueue.then(writeChanges));
}

async function writeChanges() {
  const settings = readForm();
  const store = globalThis.chrome?.storage?.sync;
  if (!saved || !store) return settings;
  const failed = [];
  let wrote = false;
  for (const [key, value] of Object.entries(settings)) {
    if (value === saved[key]) continue;
    try {
      await store.set({ [key]: value });
      saved[key] = value;
      wrote = true;
    } catch (err) {
      console.error("Failed to save settings to chrome.storage.sync:", err);
      failed.push([key, err]);
    }
  }
  if (failed.length) setStatus(notSavedMessage(failed[0]), true);
  else if (wrote || document.getElementById("status")?.classList.contains("error")) showSaved();
  return settings;
}

// ---- Search ----
export function matchesSearch(text, query) {
  const haystack = text.toLowerCase();
  return query.toLowerCase().split(/\s+/).every((word) => haystack.includes(word));
}

/** Hides (by class, so typed text and each element's own hidden state survive) what does not match. */
export function applySearch(query, root = document) {
  const q = query.trim();
  const textOf = (el) => [...el.querySelectorAll(".card-title, .setting-label, .setting-hint")].map((n) => n.textContent).join(" ") || el.textContent;
  let found = false;
  for (const group of root.querySelectorAll(".group")) {
    let groupShown = false;
    for (const card of group.querySelectorAll(".card")) {
      const items = [...card.querySelectorAll(".setting")];
      const whole = !q || matchesSearch([...card.querySelectorAll(".card-title")].map((n) => n.textContent).join(" "), q)
        || Boolean(card.querySelector(".skill-error:not([hidden])")) // never hide an unsaved error
        || (!items.length && matchesSearch(textOf(card), q));
      let shown = whole;
      for (const item of items) {
        const match = whole || matchesSearch(textOf(item), q);
        item.classList.toggle("no-match", !match);
        shown ||= match;
      }
      card.classList.toggle("no-match", !shown);
      groupShown ||= shown && !card.hidden;
    }
    group.classList.toggle("no-match", Boolean(q) && !groupShown);
    found ||= groupShown;
  }
  return !q || found;
}

function initSearch() {
  const input = document.getElementById("settings-search");
  const empty = document.getElementById("search-empty");
  if (!input || !empty) return;
  const run = () => { empty.textContent = applySearch(input.value) ? "" : "No settings match your search."; };
  const clear = () => { input.value = ""; run(); };
  input.addEventListener("input", run);
  input.addEventListener("keydown", (e) => {
    if (e.key !== "Escape") return;
    e.preventDefault();
    clear();
  });
  // A menu link must always reach its group, even one the search has hidden.
  document.querySelector(".side-menu")?.addEventListener("click", (e) => { if (e.target.closest("a")) clear(); });
}

// ---- Helper status ----
/** Asking starts the helper; it needs a moment to answer, so ask a few times before giving up. */
export async function checkHelper(wait = 500) {
  const out = document.getElementById("helper-status");
  if (!out) return;
  out.textContent = "Checking…";
  let path = null;
  for (let attempt = 0; attempt < 6 && !path; attempt++) {
    if (attempt) await new Promise((resolve) => setTimeout(resolve, wait));
    try {
      path = (await chrome.runtime.sendMessage({ type: "get_helper_path" }))?.helperPath;
    } catch { break; }
  }
  out.textContent = path ? `Connected: ${path}` : "Not running";
}

function init() {
  // The other forms on the page sit inside this wrapper, so save only for the settings themselves.
  document.getElementById("settings-form")?.addEventListener("change", (e) => {
    if (e.target.name === "agentMode" || Object.hasOwn(DEFAULT_SETTINGS, e.target.id)) saveSettings();
  });

  initSearch();
  document.getElementById("helper-check")?.addEventListener("click", () => checkHelper());
  const openedGroup = () => { if (location.hash === "#data") checkHelper(); };
  window.addEventListener("hashchange", openedGroup);
  openedGroup();

  globalThis.speechSynthesis?.addEventListener?.("voiceschanged", () => populateVoices(selectedVoiceURI));
  // Lists render late and push groups down, so go to the linked group again once they have.
  Promise.allSettled([loadSettings(), initSkills(), initSiteNotesOptions(), initMemoryOptions(), initExternalMcpOptions(), initSchedules(document.getElementById("schedules-root"))])
    .then(() => { if (location.hash) document.getElementById(location.hash.slice(1))?.scrollIntoView(); });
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
