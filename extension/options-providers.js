// The "AI providers" group in Options: one row per company, with the models it offers, how its AI is doing, the API keys, and where its program is.
// Values stay in chrome.storage.local (never sync) and background.js passes them to the helper. A saved key is never shown again.
import { PROVIDERS } from "./schedules.js";

const PROGRAM_STATUS = {
  signed_in: ["Ready", "good"],
  signed_out: ["Signed out", "warn"],
  unknown: ["Installed", ""],
};

// field: the storage name background.js sends to the helper. secret: an API key, never shown again.
const key = (field, label = "API key") => ({ field, label, save: "Save key", secret: true });
const location = (field) => ({ field, label: "Program location (optional)", save: "Save location", placeholder: "Found automatically" });
const ROWS = [
  { id: "claude", program: "Claude Code", company: "Anthropic", models: "The Claude models.", hint: "Uses your Claude Code sign-in. To pay by use instead, save an API key.", signIn: "Sign in with Claude Code on this computer, or save an API key.", link: "https://platform.claude.com/settings/keys", fields: [key("claudeKey", "API key (optional)"), location("claudePath")] },
  { id: "codex", program: "Codex", company: "OpenAI", models: "The GPT models, through ChatGPT.", hint: "Uses your ChatGPT sign-in. To pay by use instead, save an API key.", signIn: "Open the panel and choose Sign in, or save an API key.", link: "https://platform.openai.com/api-keys", fields: [key("codexKey", "API key (optional)"), location("codexPath")] },
  { id: "gemini", program: "Google's program", company: "Google", models: "The Gemini models.", hint: "Uses your Google sign-in. To use the Gemini API instead, save an API key. Needs Google's Antigravity CLI (antigravity.google/download). Set its location only if it isn't found.", signIn: "Open the panel and choose Sign in, or save an API key.", link: "https://aistudio.google.com/apikey",
    fields: [location("geminiPath"), key("geminiKey", "API key (optional)")] },
  // keyOnly: no sign-in, so no key means no tab.
  { id: "nvidia", company: "NVIDIA", models: "The chat models NVIDIA hosts, from many makers.", hint: "Its tab appears in the panel once a key is saved.", keyOnly: true, link: "https://build.nvidia.com/settings/api-keys", fields: [key("nvidiaKey")] },
  { id: "openrouter", company: "OpenRouter", models: "Hundreds of models from many makers, paid by use.", hint: "Its tab appears in the panel once a key is saved.", keyOnly: true, link: "https://openrouter.ai/settings/keys", fields: [key("openrouterKey")] },
];

/** What a row says about its AI: [words, dot]. reply: the helper's answer to get_providers, or null while waiting for it. */
export function providerStatus(row, reply, hasKey) {
  if (row.keyOnly) return hasKey ? ["Key saved", "good"] : ["No key", ""];
  if (!reply) return ["Checking…", ""];
  if (reply.error) return ["Could not check", "warn"];
  if (!reply.providers) return ["Helper not running", ""];
  const status = reply.providers.find((p) => p.id === row.id);
  if (!status?.installed) return [row.id === "gemini" ? "Not found" : "Not installed", "warn"];
  if (hasKey) return status.signIn === "signed_out" ? ["Key not accepted", "warn"] : ["Using your API key", "good"];
  return PROGRAM_STATUS[status.signIn] ?? PROGRAM_STATUS.unknown;
}

/** The text to store, or an Error that says what is wrong with it. */
export function cleanValue(field, text) {
  const value = text.trim();
  if (field.endsWith("Path")) return value.replace(/^"(.*)"$/, "$1"); // Windows "Copy as path" adds quotes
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
  const saved = await local.get(ROWS.flatMap((r) => r.fields.map((f) => f.field)));
  let reply = null;
  const renders = [];
  const render = () => { for (const fn of renders) fn(); };
  let asked = 0;
  const refresh = async () => {
    const turn = ++asked, answer = await chrome.runtime.sendMessage({ type: "get_providers" }).catch(() => null) ?? {};
    if (turn === asked) { reply = answer; render(); } // else a later question is out, which knows what was saved since
    return answer;
  };

  for (const row of ROWS) {
    const name = PROVIDERS[row.id];
    const box = el("div", "setting provider");
    const head = el("div", "provider-head");
    const title = el("h4", "setting-label provider-name", row.company);
    title.id = `provider-${row.id}`;
    const status = el("span", "provider-status");
    const hint = el("p", "setting-hint");
    hint.id = `provider-${row.id}-hint`;
    const hintText = el("span");
    const link = el("a", "", "Get a key");
    link.href = row.link;
    link.target = "_blank";
    link.rel = "noreferrer";
    link.setAttribute("aria-label", `Get a key for ${row.company}`);
    hint.append(hintText, " ", link);
    head.append(title, status);
    box.append(head, hint);
    root.append(box);
    renders.push(() => {
      const [words, dot] = providerStatus(row, reply, row.fields.some((f) => f.secret && saved[f.field]));
      const mark = el("span", `provider-dot ${dot}`);
      mark.setAttribute("aria-hidden", "true");
      status.replaceChildren(mark, words);
      hintText.textContent = `${row.models} ${words === "Signed out" ? row.signIn : row.hint}`;
    });
    for (const field of row.fields) addField(row, field, { name, box, title, hint });
  }

  function addField(row, { field, label: labelText, save: saveText, secret, placeholder = "" }, { name, box, title, hint }) {
    const form = el("form", "provider-form");
    const label = el("label", "setting-label", labelText);
    const input = el("input", "select-input");
    input.id = `provider-${field}-input`;
    label.id = `${input.id}-label`;
    label.htmlFor = input.id;
    input.type = secret ? "password" : "text";
    input.autocomplete = "off";
    input.spellcheck = false;
    input.placeholder = placeholder;
    input.setAttribute("aria-labelledby", `${title.id} ${label.id}`);
    const error = el("p", "skill-error");
    error.id = `${input.id}-error`;
    error.setAttribute("role", "alert");
    error.hidden = true;
    input.setAttribute("aria-describedby", `${hint.id} ${error.id}`);
    const save = button(saveText, `${saveText} for ${row.company}`);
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
      if (!secret && !touched) input.value = reply?.providers?.find((p) => p.id === row.id)?.path ?? saved[field] ?? ""; // config.json may set it too
      save.disabled = busy || !(input.value.trim() || (!secret && saved[field])); // an emptied location is found automatically again
      if (!secret) return;
      remove.hidden = !saved[field];
      remove.disabled = busy;
      input.placeholder = saved[field] ? "Paste a new key to replace it" : "";
    };
    // Stores a value ("" removes it), then lets the helper answer with it in place.
    const store = async (value) => {
      if (value) await local.set({ [field]: value }); else await local.remove(field);
      saved[field] = value;
      return refresh();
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
        const value = cleanValue(field, input.value), before = saved[field] ?? "";
        const { providers } = await store(value);
        if (secret) {
          input.value = "";
          input.focus();
          return announce(row.keyOnly ? `Key saved. ${name} is now in the panel.` : `Key saved. ${name} uses it from now on.`);
        }
        if (!providers) {
          await store(before);
          return showError("Not saved: the helper is not running, so the location could not be checked. Try again in a moment.");
        }
        const status = providers.find((p) => p.id === row.id);
        if (value && !(status?.installed && status.path)) {
          await store(before);
          return showError(`${row.program} is not at that location. Check the path and save again.`);
        }
        touched = false;
        announce("Saved");
      });
    });

    const remove = button("Remove key", `Remove key for ${row.company}`, "danger-btn");
    if (secret) {
      actions.append(remove);
      const confirm = el("div", "provider-field");
      const yes = button("Remove key", `Confirm: remove key for ${row.company}`, "danger-btn");
      const no = button("Keep key", `Keep key for ${row.company}`);
      confirm.append(el("span", "", `Remove this key? ${name} will ${row.keyOnly ? "leave the panel" : "use your sign-in again"}.`), yes, no);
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
  root.append(el("p", "setting-hint provider", "Keys are saved in this browser on this computer and sent only to the company each one belongs to. They are not synced."));
  render();
  void refresh();
}
