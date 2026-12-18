// Visibility notice shown in the side panel while an external coding agent reads the active tab.
export function createExternalReadNotice({
  bar,
  textEl,
  settingsBtn,
  openSettings,
  holdMs = 5000,
  setTimeout: scheduleTimeout = (fn, ms) => globalThis.setTimeout(fn, ms),
  clearTimeout: cancelTimeout = (id) => globalThis.clearTimeout(id),
}) {
  let activeCount = 0;
  let hideTimer = 0;

  if (settingsBtn && openSettings) {
    settingsBtn.hidden = false;
    settingsBtn.onclick = () => openSettings();
  }

  function handle(msg) {
    if (!bar || !textEl) return;
    if (msg.phase === "start") {
      activeCount++;
      cancelTimeout(hideTimer);
      hideTimer = 0;
      textEl.textContent = `A coding agent read this tab (${msg.tool})`;
      bar.hidden = false;
    } else if (msg.phase === "end") {
      activeCount = Math.max(0, activeCount - 1);
      if (msg.tool && !textEl.textContent) {
        textEl.textContent = `A coding agent read this tab (${msg.tool})`;
      }
      if (activeCount === 0) {
        cancelTimeout(hideTimer);
        bar.hidden = false;
        hideTimer = scheduleTimeout(() => {
          hideTimer = 0;
          if (activeCount === 0) bar.hidden = true;
        }, holdMs);
      }
    }
  }

  function reset() {
    activeCount = 0;
    cancelTimeout(hideTimer);
    hideTimer = 0;
    if (bar) bar.hidden = true;
  }

  return { handle, reset };
}
