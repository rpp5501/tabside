// Panel UI helpers for per-site notes editor and "Remember..." preference form.
import { saveSiteNote, deleteSiteNote, matchSiteNote } from "./site-notes.js";
import { addPreference, normalizeMemoryEntry } from "./memory.js";

export function createSiteNoteEditor({ getCurrentHost, getNotes, onChange, showNote }) {
  const btn = document.getElementById("site-note-btn");
  const editor = document.getElementById("site-note-editor");
  const label = document.getElementById("site-note-editor-label");
  const hint = document.getElementById("site-note-editor-hint");
  const input = document.getElementById("site-note-editor-input");
  const errEl = document.getElementById("site-note-editor-error");
  const saveBtn = document.getElementById("site-note-editor-save");
  const delBtn = document.getElementById("site-note-editor-delete");
  const cancelBtn = document.getElementById("site-note-editor-cancel");
  let activeHost = "";

  function setError(message) {
    if (!errEl) return;
    errEl.textContent = message || "";
    errEl.hidden = !message;
  }

  function close(restoreFocus = false) {
    if (!editor) return;
    editor.hidden = true;
    btn?.setAttribute("aria-expanded", "false");
    activeHost = "";
    setError("");
    if (restoreFocus) btn?.focus();
  }

  async function open() {
    if (!editor || !editor.hidden) {
      if (editor && !editor.hidden) close(true);
      return;
    }
    const host = await getCurrentHost();
    if (!host) {
      showNote?.("Open a website tab to add a note for it.");
      return;
    }
    activeHost = host;
    const notes = getNotes();
    const exact = notes.find((n) => n.host === host);
    const inherited = !exact ? matchSiteNote(host, notes) : null;
    if (label) label.textContent = `Note for ${host}`;
    if (hint) {
      hint.textContent = inherited ? `Inherits note from ${inherited.host}` : "";
      hint.hidden = !inherited;
    }
    if (input) input.value = exact ? exact.note : "";
    if (delBtn) delBtn.hidden = !exact;
    setError("");
    editor.hidden = false;
    btn?.setAttribute("aria-expanded", "true");
    input?.focus();
  }

  async function save() {
    if (!activeHost || !input) return;
    try {
      await saveSiteNote({ host: activeHost, note: input.value });
      await onChange(activeHost);
      close(true);
    } catch (err) {
      setError(err?.message || "Could not save note.");
    }
  }

  async function remove() {
    if (!activeHost) return;
    try {
      await deleteSiteNote(activeHost);
      await onChange(activeHost);
      close(true);
    } catch (err) {
      setError(err?.message || "Could not delete note.");
    }
  }

  if (btn) btn.onclick = () => { void open(); };
  if (saveBtn) saveBtn.onclick = () => { void save(); };
  if (delBtn) delBtn.onclick = () => { void remove(); };
  if (cancelBtn) cancelBtn.onclick = () => close(true);
  editor?.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      close(true);
    }
  });
  input?.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      void save();
    }
  });

  return { open, close };
}

export function openRememberForm(bubble, text, triggerBtn, onSaved) {
  const existing = bubble.querySelector?.(".remember-form");
  if (existing) {
    existing.querySelector(".remember-input")?.focus();
    return;
  }
  const form = document.createElement("div");
  form.className = "remember-form";
  form.setAttribute("role", "region");
  form.setAttribute("aria-label", "Save preference to memory");

  const input = document.createElement("input");
  input.type = "text";
  input.className = "remember-input";
  input.maxLength = 200;
  input.setAttribute("aria-label", "Preference to remember");
  input.value = normalizeMemoryEntry(text);

  const saveBtn = document.createElement("button");
  saveBtn.type = "button";
  saveBtn.className = "primary remember-save";
  saveBtn.textContent = "Save";

  const cancelBtn = document.createElement("button");
  cancelBtn.type = "button";
  cancelBtn.className = "remember-cancel";
  cancelBtn.textContent = "Cancel";

  const close = () => {
    form.remove();
    triggerBtn?.focus();
  };

  const commit = async () => {
    const val = normalizeMemoryEntry(input.value);
    if (!val) {
      input.focus();
      return;
    }
    await addPreference(val);
    form.remove();
    onSaved?.();
    triggerBtn?.focus();
  };

  saveBtn.onclick = () => { void commit(); };
  cancelBtn.onclick = close;
  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      void commit();
    } else if (e.key === "Escape") {
      e.preventDefault();
      close();
    }
  });

  form.append(input, saveBtn, cancelBtn);
  bubble.append(form);
  input.focus();
  input.select?.();
}
