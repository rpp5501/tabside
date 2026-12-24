// The "AI providers" group in Options: how each AI is doing, the API keys, and where Gemini is installed.
// Values stay in chrome.storage.local (never sync) and background.js passes them to the helper. A saved key is never shown again.
import { PROVIDERS } from "./schedules.js";

const PROGRAM_STATUS = {
  signed_in: ["Ready", "good"],
  signed_out: ["Signed out", "warn"],
  unknown: ["Installed", ""],
};

// field: the storage name background.js sends to the helper.
const ROWS = [
  { id: "claude", hint: "Uses your Claude Code sign-in.", signIn: "Sign in with Claude Code on this computer." },
  { id: "codex", hint: "Uses your ChatGPT sign-in." },
  { id: "gemini", hint: "Full path to agy_acp_server.exe.", field: "geminiPath", label: "Program location", save: "Save location" },
  { id: "nvidia", hint: "Runs through NVIDIA. Its tab appears in the panel once a key is saved.", field: "nvidiaKey", label: "API key", save: "Save key", link: "https://build.nvidia.com/settings/api-keys" },
  { id: "openrouter", hint: "Runs through OpenRouter. Its tab appears in the panel once a key is saved.", field: "openrouterKey", label: "API key", save: "Save key", link: "https://openrouter.ai/settings/keys" },
];

/** What a row says about its AI: [words, dot]. reply: the helper's answer to get_providers, or null while waiting for it. */
export function providerStatus(row, reply, hasKey) {
  if (row.link) return hasKey ? ["Key saved", "good"] : ["No key", ""];
  if (!reply) return ["Checking…", ""];
  if (reply.error) return ["Could not check", "warn"];
  if (!reply.providers) return ["Helper not running", ""];
  const status = reply.providers.find((p) => p.id === row.id);
  if (!status?.installed) return [row.id === "gemini" ? "Not found" : "Not installed", "warn"];
  return PROGRAM_STATUS[status.signIn] ?? PROGRAM_STATUS.unknown;
}

/** The text to store, or an Error that says what is wrong with it. */
export function cleanValue(field, text) {
  const value = text.trim();
  if (field === "geminiPath") return value.replace(/^"(.*)"$/, "$1"); // Windows "Copy as path" adds quotes
  if (!/^[\x21-\x7e]+$/.test(value)) throw new Error("a key has no spaces or special characters");
  return value;
}

function el(tag, className = "", text = "") {
  const node = document.createElement(tag);
  node.className = className;
  node.textContent = text;
  return node;
}
function button(text, label, className = "") {
  const node = el("button", className, text);
  node.type = "button";
  node.setAttribute("aria-label", label);
  return node;
}

export async function initProviders(root, announce) {
  const local = chrome.storage.local;
  const saved = await local.get(ROWS.flatMap((r) => r.field ?? []));
  let reply = null;
  const renders = [];
  const render = () => { for (const fn of renders) fn(); };
  const refresh = async () => {
    reply = await chrome.runtime.sendMessage({ type: "get_providers" }).catch(() => null) ?? {};
    render();
  };

  for (const row of ROWS) {
    const name = PROVIDERS[row.id];
    const box = el("div", "setting provider");
    const head = el("div", "provider-head");
    const title = el("h4", "setting-label provider-name", name);
    title.id = `provider-${row.id}`;
    const status = el("span", "provider-status");
    const hint = el("p", "setting-hint", row.hint);
    hint.id = `provider-${row.id}-hint`;
    if (row.link) {
      const link = el("a", "", "Get a key");
      link.href = row.link;
      link.target = "_blank";
      link.rel = "noreferrer";
      link.setAttribute("aria-label", `Get a key for ${name}`);
      hint.append(" ", link);
    }
    head.append(title, status);
    box.append(head, hint);
    root.append(box);
    const renderStatus = () => {
      const [words, dot] = providerStatus(row, reply, Boolean(saved[row.field]));
      const mark = el("span", `provider-dot ${dot}`);
      mark.setAttribute("aria-hidden", "true");
      status.replaceChildren(mark, words);
      if (!row.link) hint.textContent = words === "Signed out" ? row.signIn ?? "Open the panel and choose Sign in." : row.hint;
    };
    if (!row.field) { renders.push(renderStatus); continue; }

    const form = el("form", "provider-form");
    const label = el("label", "setting-label", row.label);
    const input = el("input", "select-input");
    input.id = `provider-${row.id}-input`;
    label.id = `${input.id}-label`;
    label.htmlFor = input.id;
    input.type = row.link ? "password" : "text";
    input.autocomplete = "off";
    input.spellcheck = false;
    input.setAttribute("aria-labelledby", `${title.id} ${label.id}`);
    const error = el("p", "skill-error");
    error.id = `${input.id}-error`;
    error.setAttribute("role", "alert");
    error.hidden = true;
    input.setAttribute("aria-describedby", `${hint.id} ${error.id}`);
    const save = button(row.save, `${row.save} for ${name}`);
    save.type = "submit";
    const actions = el("div", "provider-field");
    actions.append(input, save);
    form.append(label, actions, error);
    box.append(form);

    const showError = (text) => {
      error.textContent = text;
      error.hidden = !text;
      if (text) input.setAttribute("aria-invalid", "true"); else input.removeAttribute("aria-invalid");
    };
    let busy = false, touched = false;
    const renderForm = () => {
      renderStatus();
      if (!row.link && !touched) input.value = reply?.providers?.find((p) => p.id === row.id)?.path ?? saved[row.field] ?? ""; // config.json may set it too
      save.disabled = busy || !input.value.trim();
      if (!row.link) return;
      remove.hidden = !saved[row.field];
      remove.disabled = busy;
      input.placeholder = saved[row.field] ? "Paste a new key to replace it" : "";
    };
    // Stores a value ("" removes it), then lets the helper answer with it in place.
    const store = async (value) => {
      if (value) await local.set({ [row.field]: value }); else await local.remove(row.field);
      saved[row.field] = value;
      await refresh();
    };
    const attempt = async (work) => {
      busy = true;
      showError("");
      renderForm();
      try { await work(); } catch (err) { showError(`Not saved: ${err?.message || err}. Try again.`); }
      busy = false;
      renderForm();
    };
    input.addEventListener("input", () => { touched = true; showError(""); renderForm(); });
    form.addEventListener("submit", (e) => {
      e.preventDefault();
      if (save.disabled) return;
      void attempt(async () => {
        const value = cleanValue(row.field, input.value), before = saved[row.field] ?? "";
        await store(value);
        if (row.link) {
          input.value = "";
          input.focus();
          return announce(`Key saved. ${name} is now in the panel.`);
        }
        if (!reply.providers) {
          await store(before);
          return showError("Not saved: the helper is not running, so the location could not be checked. Try again in a moment.");
        }
        if (!reply.providers.find((p) => p.id === row.id)?.installed) {
          await store(before);
          return showError("No program at that location. Check the path and save again.");
        }
        touched = false;
        announce("Saved");
      });
    });

    const remove = button("Remove key", `Remove key for ${name}`, "danger-btn");
    if (row.link) {
      actions.append(remove);
      const confirm = el("div", "provider-field");
      const yes = button("Remove key", `Confirm: remove key for ${name}`, "danger-btn");
      const no = button("Keep key", `Keep key for ${name}`);
      confirm.append(el("span", "", `Remove this key? ${name} will leave the panel.`), yes, no);
      confirm.hidden = true;
      form.insertBefore(confirm, error);
      const ask = (open) => { confirm.hidden = !open; actions.hidden = open; };
      const keep = () => { ask(false); remove.focus(); };
      remove.addEventListener("click", () => { ask(true); no.focus(); });
      no.addEventListener("click", keep);
      confirm.addEventListener("keydown", (e) => { if (e.key === "Escape") keep(); });
      yes.addEventListener("click", () => {
        ask(false);
        void attempt(async () => { await store(""); announce("Key removed"); }).then(() => input.focus());
      });
    }
    renders.push(renderForm);
  }
  root.append(el("p", "setting-hint provider", "Keys are saved in this browser on this computer and sent only to NVIDIA or OpenRouter. They are not synced."));
  render();
  void refresh();
}
