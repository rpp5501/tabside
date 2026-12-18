// Options UI controllers for Site notes and Memory.
import { readSiteNotes, saveSiteNote, deleteSiteNote } from "./site-notes.js";
import { readMemory, addPreference, deleteMemoryEntry, clearMemory } from "./memory.js";

function makeButton(label, ariaLabel, onclick) {
  const b = document.createElement("button");
  b.type = "button";
  b.textContent = label;
  b.setAttribute("aria-label", ariaLabel);
  b.onclick = onclick;
  return b;
}

function showError(id, err) {
  const box = document.getElementById(id);
  if (!box) return;
  if (!err) {
    box.textContent = "";
    box.hidden = true;
    return;
  }
  box.textContent = /quota/i.test(err.message)
    ? "Not saved: Chrome sync storage is full. Delete a site note or shorten it."
    : err.message;
  box.hidden = false;
}

export async function initSiteNotesOptions() {
  const list = document.getElementById("site-notes-list");
  const form = document.getElementById("site-note-form");
  const hostEl = document.getElementById("site-note-host");
  const textEl = document.getElementById("site-note-text");
  const saveBtn = document.getElementById("site-note-save");
  const cancelBtn = document.getElementById("site-note-cancel");
  if (!list || !form || !hostEl || !textEl || !saveBtn || !cancelBtn) return;

  let editingHost = null;

  const reset = () => {
    editingHost = null;
    form.reset();
    saveBtn.textContent = "Add note";
    cancelBtn.hidden = true;
  };

  async function render() {
    const notes = await readSiteNotes();
    if (!notes.length) {
      const empty = document.createElement("li");
      empty.className = "memory-empty";
      empty.textContent = "No site notes saved yet.";
      list.replaceChildren(empty);
      return;
    }
    list.replaceChildren(...notes.map((n) => {
      const li = document.createElement("li");
      const info = document.createElement("div");
      info.className = "site-note-info";
      const hostSpan = document.createElement("span");
      hostSpan.className = "site-note-host";
      hostSpan.textContent = n.host;
      const textSpan = document.createElement("span");
      textSpan.className = "site-note-preview";
      textSpan.textContent = n.note;
      info.append(hostSpan, textSpan);

      li.append(
        info,
        makeButton("Edit", `Edit note for ${n.host}`, () => {
          editingHost = n.host;
          hostEl.value = n.host;
          textEl.value = n.note;
          saveBtn.textContent = "Save changes";
          cancelBtn.hidden = false;
          showError("site-note-error", null);
          hostEl.focus();
        }),
        makeButton("Delete", `Delete note for ${n.host}`, async () => {
          if (editingHost === n.host) reset();
          try {
            await deleteSiteNote(n.host);
            showError("site-note-error", null);
          } catch (err) {
            showError("site-note-error", err);
          }
          await render();
        }),
      );
      return li;
    }));
  }

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    try {
      const saved = await saveSiteNote({ host: hostEl.value, note: textEl.value });
      if (editingHost && editingHost !== saved.host) {
        await deleteSiteNote(editingHost);
      }
      showError("site-note-error", null);
      reset();
      await render();
    } catch (err) {
      showError("site-note-error", err);
    }
  });

  cancelBtn.addEventListener("click", () => {
    reset();
    showError("site-note-error", null);
  });

  if (globalThis.chrome?.storage?.onChanged) {
    chrome.storage.onChanged.addListener((changes, areaName) => {
      if (areaName === "sync" && Object.keys(changes).some((k) => k.startsWith("sitenote:"))) {
        void render();
      }
    });
  }

  await render();
}

export async function initMemoryOptions() {
  const prefsList = document.getElementById("memory-prefs-list");
  const recentList = document.getElementById("memory-recent-list");
  const prefForm = document.getElementById("memory-pref-form");
  const prefInput = document.getElementById("memory-pref-input");
  const clearBtn = document.getElementById("memory-clear");
  const confirmBox = document.getElementById("memory-clear-confirm");
  const confirmYes = document.getElementById("memory-clear-confirm-btn");
  const confirmNo = document.getElementById("memory-clear-cancel");
  if (!prefsList || !recentList || !prefForm || !prefInput || !clearBtn || !confirmBox || !confirmYes || !confirmNo) return;

  function renderEntries(ul, items, kind, emptyText) {
    if (!items.length) {
      const li = document.createElement("li");
      li.className = "memory-empty";
      li.textContent = emptyText;
      ul.replaceChildren(li);
      return;
    }
    ul.replaceChildren(...items.map((text, idx) => {
      const li = document.createElement("li");
      const span = document.createElement("span");
      span.className = "skill-name";
      span.textContent = text;
      li.append(
        span,
        makeButton("Delete", `Delete ${kind === "preferences" ? "preference" : "recent task"}: ${text}`, async () => {
          try {
            await deleteMemoryEntry(kind, idx);
            showError("memory-error", null);
          } catch (err) {
            showError("memory-error", err);
          }
          await render();
        }),
      );
      return li;
    }));
  }

  async function render() {
    const mem = await readMemory();
    renderEntries(prefsList, mem.preferences, "preferences", "No preferences saved yet.");
    renderEntries(recentList, mem.recent, "recent", "No recent tasks saved yet.");
    const hasAny = mem.preferences.length > 0 || mem.recent.length > 0;
    clearBtn.disabled = !hasAny;
    if (!hasAny) {
      confirmBox.hidden = true;
      clearBtn.hidden = false;
    }
  }

  prefForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    const val = prefInput.value.trim();
    if (!val) {
      showError("memory-error", new Error("Enter a preference to remember."));
      return;
    }
    try {
      await addPreference(val);
      showError("memory-error", null);
      prefForm.reset();
      await render();
    } catch (err) {
      showError("memory-error", err);
    }
  });

  clearBtn.addEventListener("click", () => {
    clearBtn.hidden = true;
    confirmBox.hidden = false;
    confirmYes.focus();
  });

  confirmNo.addEventListener("click", () => {
    confirmBox.hidden = true;
    clearBtn.hidden = false;
    clearBtn.focus();
  });

  confirmYes.addEventListener("click", async () => {
    try {
      await clearMemory();
      showError("memory-error", null);
    } catch (err) {
      showError("memory-error", err);
    }
    confirmBox.hidden = true;
    clearBtn.hidden = false;
    await render();
  });

  if (globalThis.chrome?.storage?.onChanged) {
    chrome.storage.onChanged.addListener((changes, areaName) => {
      if (areaName === "local" && "memory" in changes) {
        void render();
      }
    });
  }

  await render();
}
