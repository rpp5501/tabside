// Panel side of "Watch this tab": the form, the chip, the visible "Watch check" notes and the alert when the condition is met.
// Loaded the first time it is needed (the button, /watch, or a reopened chat that has a watch). host = what panel.js owns.
import { createWatch, clampInterval, DEFAULT_INTERVAL_S } from "./watch.js";
import { getPageText } from "./tools.js";

export function setupWatch(host) {
  const { $, el, state, messagesEl, input } = host;
  const form = $("watch-form"), bar = $("watch-bar"), btn = $("watch-btn"), cond = $("watch-condition");
  let note = null; // the small "Watch check" line, reused while it is the last thing in the chat

  const setNote = (text) => {
    if (!note || note.parentNode !== messagesEl || messagesEl.lastElementChild !== note) {
      note = el("div", "msg notice");
      note.setAttribute("role", "status");
      host.stickyScroll(() => messagesEl.append(note));
    }
    note.textContent = text;
  };

  const bubble = (text) => {
    const b = el("div", "msg assistant", el("div", "md", text));
    b.setAttribute("aria-label", "Assistant");
    b.setAttribute("role", "article");
    host.stickyScroll(() => { messagesEl.querySelector(".empty")?.remove(); messagesEl.append(b); });
    return b;
  };
  // A saved chat message, so the history and a reopened chat have it.
  const say = (text) => {
    const chat = state.currentChat;
    chat.messages.push({ role: "assistant", text, time: Date.now() });
    chat.updatedAt = Date.now();
    host.saveCurrentChat();
    return bubble(text);
  };

  const focusTab = async (tabId) => {
    try {
      const tab = await chrome.tabs.update(tabId, { active: true });
      if (tab?.windowId != null) await chrome.windows.update(tab.windowId, { focused: true });
    } catch { /* the tab is gone */ }
    clearBadge();
  };
  const clearBadge = () => chrome.action?.setBadgeText({ text: "" }).catch(() => {});

  function beep() {
    try {
      const ctx = new AudioContext(), osc = ctx.createOscillator(), gain = ctx.createGain();
      gain.gain.value = 0.08;
      osc.frequency.value = 880;
      osc.connect(gain).connect(ctx.destination);
      osc.onended = () => ctx.close();
      osc.start();
      osc.stop(ctx.currentTime + 0.25);
    } catch { /* no audio */ }
  }

  const watch = createWatch({
    getChat: () => state.currentChat,
    save: () => host.saveCurrentChat(),
    getTab: (id) => chrome.tabs.get(id).catch(() => null),
    readText: (tabId) => getPageText({ tabId }),
    reloadTab: (id) => new Promise((resolve) => {
      const done = () => { chrome.tabs.onUpdated.removeListener(on); clearTimeout(t); resolve(); };
      const on = (tabId, change) => { if (tabId === id && change.status === "complete") done(); };
      const t = setTimeout(done, 20_000);
      chrome.tabs.onUpdated.addListener(on);
      chrome.tabs.reload(id).catch(done);
    }),
    busy: () => state.running || Boolean(state.queued),
    intervalMs: async () => {
      // watchTestIntervalMs lets the end-to-end test run in seconds; it is not in Options.
      const { watchTestIntervalMs } = await chrome.storage.local.get("watchTestIntervalMs").catch(() => ({}));
      if (watchTestIntervalMs > 0) return watchTestIntervalMs;
      const { watchInterval } = await chrome.storage.sync.get({ watchInterval: DEFAULT_INTERVAL_S }).catch(() => ({}));
      return clampInterval(watchInterval) * 1000;
    },
    languageModel: () => globalThis.LanguageModel,
    askAgent: (prompt) => new Promise((resolve, reject) => {
      if (!state.sessionId) return reject(new Error("the AI is not ready yet"));
      setNote("Watch check: the page changed, asking the AI…");
      state.watchTurn = (m) => (m.stopReason === "end_turn" ? resolve(state.cur?.allRawText ?? "") : reject(new Error("the AI did not answer")));
      host.setRunning(true);
      host.send({ type: "prompt", sessionId: state.sessionId, text: prompt });
    }),
    noteResult: setNote,
    say,
    render(w) {
      bar.hidden = !w;
      btn.disabled = Boolean(w);
      btn.title = w ? "Stop the current watch first" : "Watch this tab";
      if (!w) return;
      $("watch-text").textContent = `Watching “${w.title}”: ${w.condition}${w.reload ? " (reloads the page before each check)" : ""}. Checks run only while this panel is open.`;
    },
    onMet(w, reason) {
      const b = say(`Condition met: ${reason || w.condition}`);
      const show = el("button", "msg-action", `Show “${w.title.slice(0, 40)}”`);
      show.type = "button";
      show.onclick = () => focusTab(w.tabId);
      host.stickyScroll(() => b.append(el("div", "msg-actions", show)));
      chrome.action?.setBadgeText({ text: "✓" }).catch(() => {});
      chrome.action?.setBadgeBackgroundColor?.({ color: "#1a7f37" }).catch(() => {});
      if (document.hidden || !document.hasFocus()) beep();
    },
  });

  const close = () => { form.hidden = true; btn.focus(); };
  const begin = async (condition, reload = false) => {
    const tabId = state.autoTabId ?? host.viewedTabId() ?? [...state.chips.keys()][0];
    if (tabId == null) return host.showError("Open the tab you want to watch first.");
    if (!state.currentChat) return;
    if (state.currentChat.title === "New chat") state.currentChat.title = `Watch: ${condition}`.slice(0, 60);
    clearBadge();
    try { await watch.start({ tabId, condition, reload }); } catch (e) { host.showError(e.message); }
  };

  const open = () => { form.hidden = false; cond.focus(); };
  $("watch-cancel").onclick = close;
  form.addEventListener("keydown", (e) => { if (e.key === "Escape") close(); });
  form.addEventListener("submit", (e) => {
    e.preventDefault();
    const condition = cond.value.trim();
    if (!condition) return;
    cond.value = "";
    form.hidden = true;
    void begin(condition, $("watch-reload").checked);
    input.focus();
  });
  $("watch-stop").onclick = () => { void watch.stop(); input.focus(); };
  $("composer").addEventListener("submit", clearBadge);

  return { attach: (chat) => watch.attach(chat), tabClosed: (id) => watch.tabClosed(id), start: (c) => begin(c), openForm: open };
}
