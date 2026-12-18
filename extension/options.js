// AI Side Panel - Settings Controller
import { readSkills, saveCustomSkill, deleteCustomSkill, setBuiltinHidden } from "./skills.js";
import { initSiteNotesOptions, initMemoryOptions } from "./options-site-memory.js";

export const DEFAULT_SETTINGS = {
  pcAccess: false,
  autoAllowReadTools: true,
  keepReady: "1m",
  memoryEnabled: false,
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
  const memoryEnabledEl = document.getElementById("memoryEnabled");

  if (pcAccessEl) {
    pcAccessEl.checked = Boolean(settings.pcAccess);
  }
  if (autoAllowReadToolsEl) {
    autoAllowReadToolsEl.checked = Boolean(settings.autoAllowReadTools);
  }
  if (keepReadyEl) {
    keepReadyEl.value = settings.keepReady || DEFAULT_SETTINGS.keepReady;
  }
  if (memoryEnabledEl) {
    memoryEnabledEl.checked = Boolean(settings.memoryEnabled);
  }

  return settings;
}

export async function saveSettings() {
  const pcAccessEl = document.getElementById("pcAccess");
  const autoAllowReadToolsEl = document.getElementById("autoAllowReadTools");
  const keepReadyEl = document.getElementById("keepReady");
  const memoryEnabledEl = document.getElementById("memoryEnabled");

  const settings = {
    pcAccess: pcAccessEl ? pcAccessEl.checked : DEFAULT_SETTINGS.pcAccess,
    autoAllowReadTools: autoAllowReadToolsEl
      ? autoAllowReadToolsEl.checked
      : DEFAULT_SETTINGS.autoAllowReadTools,
    keepReady: keepReadyEl ? keepReadyEl.value : DEFAULT_SETTINGS.keepReady,
    memoryEnabled: memoryEnabledEl ? memoryEnabledEl.checked : DEFAULT_SETTINGS.memoryEnabled,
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
  initSkills();
  initSiteNotesOptions();
  initMemoryOptions();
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
