// The panel's compact reminder of what the AI may do in the user's tabs (the Options setting agentMode).
import { MODE_INFO, normalizeMode } from "./act-gate.js";

const badge = document.getElementById("agent-mode");
if (badge) {
  const show = (mode) => {
    mode = normalizeMode(mode);
    badge.textContent = MODE_INFO[mode].label;
    badge.dataset.mode = mode;
    badge.title = MODE_INFO[mode].hint;
    badge.setAttribute("aria-label", `AI mode: ${MODE_INFO[mode].label}. ${MODE_INFO[mode].hint} Open permission settings.`);
  };
  show();
  // openOptionsPage() cannot take the #permissions hash.
  const open = () => globalThis.chrome?.tabs?.create({ url: chrome.runtime.getURL("options.html#permissions") });
  badge.setAttribute("role", "button");
  badge.style.cursor = "pointer";
  badge.addEventListener("click", open);
  badge.addEventListener("keydown", (e) => {
    if (e.key !== "Enter" && e.key !== " ") return;
    e.preventDefault();
    open();
  });
  const storage = globalThis.chrome?.storage?.sync || globalThis.chrome?.storage?.local;
  storage?.get({ agentMode: "guide" }).then((s) => show(s.agentMode), () => {});
  globalThis.chrome?.storage?.onChanged?.addListener((changes) => { if (changes.agentMode) show(changes.agentMode.newValue); });
}

// What the AI is doing right now, as a chip in Dry run and Act. refresh() re-reads the panel's state; call it when that changes.
const chip = document.getElementById("act-state");
const ACT_TOOL = /aisp_browser(?:__|:\s*)(?:click|type|scroll|navigate)\b/;
export function actChip(state) {
  let mode = "guide", ended = "";
  const refresh = (newPrompt = false) => {
    if (newPrompt) ended = ""; // the user's next message ends "Paused" and "Stopped"
    const acting = state.running && [...state.tools.values()].some((l) => l.classList.contains("running") && ACT_TOOL.test(l.children[1].textContent));
    const text = mode !== "act" && mode !== "dryrun" ? "" : ended || (state.perms.size ? "Waiting for your Allow" : acting ? "Acting…" : "");
    if (chip) { chip.textContent = text; chip.hidden = !text; }
  };
  const storage = globalThis.chrome?.storage?.sync || globalThis.chrome?.storage?.local;
  storage?.get({ agentMode: "guide" }).then((s) => { mode = normalizeMode(s.agentMode); refresh(); }, () => {});
  globalThis.chrome?.storage?.onChanged?.addListener((changes) => { if (changes.agentMode) { mode = normalizeMode(changes.agentMode.newValue); refresh(); } });
  // The page tells the extension when the user takes over (any click or key) or presses Esc twice; both reach the panel.
  globalThis.chrome?.runtime?.onMessage?.addListener((msg) => {
    if (msg?.type === "aisp_esc2") ended = "Stopped";
    else if (msg?.type === "aisp_taken") ended ||= "Paused: you took over";
    else return;
    refresh();
  });
  return refresh;
}
