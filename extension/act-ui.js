// The panel's compact reminder of what the AI may do in the user's tabs (the Options setting agentMode).
import { MODE_INFO, normalizeMode } from "./act-gate.js";

const badge = document.getElementById("agent-mode");
if (badge) {
  const show = (mode) => {
    mode = normalizeMode(mode);
    badge.textContent = MODE_INFO[mode].label;
    badge.dataset.mode = mode;
    badge.title = MODE_INFO[mode].hint;
    badge.setAttribute("aria-label", `AI mode: ${MODE_INFO[mode].label}. ${MODE_INFO[mode].hint}`);
  };
  show();
  const storage = globalThis.chrome?.storage?.sync || globalThis.chrome?.storage?.local;
  storage?.get({ agentMode: "guide" }).then((s) => show(s.agentMode), () => {});
  globalThis.chrome?.storage?.onChanged?.addListener((changes) => { if (changes.agentMode) show(changes.agentMode.newValue); });
}
