// External MCP setup commands and clipboard copy helpers for Options.
const FALLBACK_HELPER_PATH = "<path-to-ai-side-panel>\\dist\\helper\\src\\index.js";

export function formatMcpCommands(helperPath) {
  const target = helperPath || FALLBACK_HELPER_PATH;
  return {
    claude: `claude mcp add aisp-browser -- node "${target}" --external-mcp`,
    codex: `codex mcp add aisp-browser -- node "${target}" --external-mcp`,
  };
}

function fallbackCopy(text) {
  const ta = document.createElement("textarea");
  ta.value = text;
  ta.style.cssText = "position:fixed;opacity:0";
  document.body.append(ta);
  ta.select();
  const ok = document.execCommand("copy");
  ta.remove();
  if (!ok) throw new Error("Copy failed");
}

function copyText(text) {
  if (navigator.clipboard?.writeText) {
    return navigator.clipboard.writeText(text).catch(() => fallbackCopy(text));
  }
  return fallbackCopy(text);
}

function bindCopy(button, getCommand) {
  if (!button) return;
  let timer = 0;
  button.addEventListener("click", () => {
    Promise.resolve(copyText(getCommand())).then(() => {
      button.textContent = "Copied";
      clearTimeout(timer);
      timer = setTimeout(() => {
        button.textContent = "Copy";
      }, 1500);
    }, () => {});
  });
}

export async function initExternalMcpOptions() {
  const claudeEl = document.getElementById("claude-mcp-cmd");
  const codexEl = document.getElementById("codex-mcp-cmd");
  const copyClaude = document.getElementById("copy-claude-mcp");
  const copyCodex = document.getElementById("copy-codex-mcp");
  if (!claudeEl || !codexEl) return;

  let current = formatMcpCommands(null);
  const render = (helperPath) => {
    current = formatMcpCommands(helperPath);
    claudeEl.textContent = current.claude;
    codexEl.textContent = current.codex;
  };
  render(null);

  bindCopy(copyClaude, () => current.claude);
  bindCopy(copyCodex, () => current.codex);

  if (typeof chrome === "undefined") return;
  chrome.storage?.onChanged?.addListener((changes, areaName) => {
    if (areaName === "local" && changes.helperPath?.newValue) {
      render(changes.helperPath.newValue);
    }
  });
  const askHelper = () => chrome.runtime?.sendMessage?.({ type: "get_helper_path" })
    .then((reply) => { if (reply?.helperPath) render(reply.helperPath); }, () => {});
  try {
    const stored = await chrome.storage?.local?.get(["helperPath"]);
    if (stored?.helperPath) {
      render(stored.helperPath);
      return;
    }
    // Asking starts the helper, so only once the user has turned external access on.
    const toggle = document.getElementById("externalMcp");
    toggle?.addEventListener("change", () => { if (toggle.checked) askHelper(); });
    if ((await chrome.storage?.sync?.get(["externalMcp"]))?.externalMcp) askHelper();
  } catch {}
}
