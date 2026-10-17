// Side panel UI. Talks to the background worker over a "panel" port using the JSON
// messages in shared/protocol.ts (PanelToHelper out, HelperToPanel in).
// All model output is untrusted: it is only ever put in the DOM via textContent / text nodes.

// ---- mirrored from shared/protocol.ts (keep in sync) ----
const PROTOCOL_VERSION = 1;
const PROVIDERS = [
  { id: "claude", label: "Claude" },
  { id: "codex", label: "ChatGPT" },
  { id: "gemini", label: "Gemini" },
];
const SIGN_IN_LABEL = { signed_in: "signed in", signed_out: "signed out", unknown: "sign-in unknown" };

// ---- environment: real extension or mock ----
const isMock = new URLSearchParams(location.search).get("mock") === "1" || !globalThis.chrome?.runtime?.connect;
let port;
let queryTabs;
let openUrl;
if (isMock) {
  const { connectMock, MOCK_TABS } = await import("./mock-helper.js");
  port = connectMock();
  queryTabs = async (q = {}) => (q.active ? MOCK_TABS.filter((t) => t.active) : MOCK_TABS);
  openUrl = (url) => window.open(url, "_blank", "noopener,noreferrer");
} else {
  port = chrome.runtime.connect({ name: "panel" });
  queryTabs = (q) => chrome.tabs.query(q);
  openUrl = (url) => chrome.tabs.create({ url });
}

// ---- DOM helpers ----
const $ = (id) => document.getElementById(id);
const el = (tag, cls, ...kids) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  e.append(...kids);
  return e;
};
const messagesEl = $("messages");
const input = $("input");

// ---- safe markdown -> DOM ----
const INLINE = /`([^`\n]+)`|\*\*(.+?)\*\*|(?<![*\w])\*(?!\s)(.+?)(?<!\s)\*(?!\*)|\[([^\]\n]+)\]\(((?:[^()\s]|\([^()\s]*\))+)\)/g;

function safeUrl(s) {
  try {
    const u = new URL(s);
    return u.protocol === "http:" || u.protocol === "https:" ? u.href : null;
  } catch {
    return null;
  }
}

function inline(parent, text) {
  let last = 0;
  for (const m of text.matchAll(INLINE)) {
    parent.append(text.slice(last, m.index));
    if (m[1] != null) parent.append(el("code", "", m[1]));
    else if (m[2] != null) inline(parent.appendChild(el("strong")), m[2]);
    else if (m[3] != null) inline(parent.appendChild(el("em")), m[3]);
    else {
      const href = safeUrl(m[5]);
      if (href) {
        const a = parent.appendChild(el("a"));
        a.href = href;
        a.target = "_blank";
        a.rel = "noopener noreferrer";
        inline(a, m[4]);
      } else parent.append(m[4]);
    }
    last = m.index + m[0].length;
  }
  parent.append(text.slice(last));
}

// shortcut: no tables, nested lists, or setext headings; upgrade if models lean on them.
const LIST = /^\s*([-*+]|\d+[.)])\s+(.*)$/;
function renderMarkdown(src) {
  const frag = document.createDocumentFragment();
  const lines = src.replace(/\r\n?/g, "\n").split("\n");
  let para = [];
  const flush = () => {
    if (para.length) inline(frag.appendChild(el("p")), para.join("\n"));
    para = [];
  };
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    let m;
    if ((m = /^\s*(`{3,}|~{3,})/.exec(line))) {
      flush();
      const close = new RegExp(`^\\s*${m[1][0]}{${m[1].length},}\\s*$`);
      const body = [];
      for (i++; i < lines.length && !close.test(lines[i]); i++) body.push(lines[i]);
      i++; // unclosed fence (still streaming) just runs to the end
      frag.append(el("pre", "", el("code", "", body.join("\n"))));
    } else if ((m = /^(#{1,6})\s+(.*)$/.exec(line))) {
      flush();
      inline(frag.appendChild(el(`h${Math.min(m[1].length + 2, 6)}`)), m[2]);
      i++;
    } else if (LIST.test(line)) {
      flush();
      const tag = (mk) => (/\d/.test(mk) ? "ol" : "ul");
      const list = el(tag(LIST.exec(line)[1]));
      let item;
      while (i < lines.length) {
        const li = LIST.exec(lines[i]);
        if (li) {
          if (tag(li[1]) !== list.localName) break;
          item = list.appendChild(el("li"));
          item.raw = li[2];
        } else if (lines[i].trim() === "" && LIST.test(lines[i + 1] ?? "")) {
          // blank line inside a loose list
        } else if (item && /^\s+\S/.test(lines[i])) item.raw += "\n" + lines[i].trim();
        else break;
        i++;
      }
      for (const li of list.children) inline(li, li.raw);
      frag.append(list);
    } else if (/^>/.test(line)) {
      flush();
      const q = [];
      for (; i < lines.length && /^>/.test(lines[i]); i++) q.push(lines[i].replace(/^>\s?/, ""));
      inline(frag.appendChild(el("blockquote")), q.join("\n"));
    } else if (line.trim() === "") {
      flush();
      i++;
    } else {
      para.push(line);
      i++;
    }
  }
  flush();
  return frag;
}

// ---- state ----
const state = {
  provider: "claude",
  status: {}, // ProviderId -> ProviderStatus
  sessionId: null,
  running: false,
  started: false,
  signInNote: "", // set by sign_in_required for the current provider
  cur: null, // current assistant message: { el, seg }
  tools: new Map(), // callId -> element
  perms: new Map(), // requestId -> { card, buttons, result }
  chips: new Map(), // tabId -> tab
  autoTabId: null,
  autoDismissed: false,
};
const send = (msg) => port.postMessage(msg);

// ---- providers + sign-in ----
function renderProviders() {
  const box = $("providers");
  box.replaceChildren(
    ...PROVIDERS.map((p) => {
      const st = state.status[p.id];
      const missing = st && !st.installed;
      const dot = el("span", `dot ${missing ? "missing" : (st?.signIn ?? "unknown")}`);
      dot.setAttribute("aria-hidden", "true");
      const label = missing ? "not installed" : SIGN_IN_LABEL[st?.signIn ?? "unknown"];
      const b = el("button", "", dot, p.label, el("span", "sr", ` (${label})`));
      b.type = "button";
      b.title = `${p.label}: ${label}`;
      b.disabled = !!missing;
      b.setAttribute("aria-pressed", String(p.id === state.provider));
      b.onclick = () => {
        if (p.id === state.provider && state.sessionId) return;
        state.provider = p.id;
        newChat();
      };
      return b;
    }),
  );
  renderSignIn();
}

function renderSignIn() {
  const st = state.status[state.provider];
  const label = PROVIDERS.find((p) => p.id === state.provider).label;
  const need = state.signInNote || (st?.installed && st.signIn === "signed_out" ? `Sign in required for ${label}.` : "");
  $("signin").hidden = !need;
  $("signin-text").textContent = need;
}

$("signin-btn").onclick = () => send({ type: "sign_in", provider: state.provider });
// Coming back from the vendor sign-in tab: refresh the status dots.
window.addEventListener("focus", () => send({ type: "list_providers" }));

// ---- banner ----
function showError(message) {
  $("banner-text").textContent = message;
  $("banner").hidden = false;
}
$("banner-close").onclick = () => ($("banner").hidden = true);

// ---- transcript ----
function stickyScroll(fn) {
  const nearBottom = messagesEl.scrollHeight - messagesEl.scrollTop - messagesEl.clientHeight < 40;
  fn();
  if (nearBottom) messagesEl.scrollTop = messagesEl.scrollHeight;
}

function setEmpty(text) {
  messagesEl.replaceChildren(text ? el("div", "empty", text) : "");
}

function addUser(text) {
  stickyScroll(() => {
    messagesEl.querySelector(".empty")?.remove();
    messagesEl.append(el("div", "msg user", text));
  });
}

function assistant() {
  if (!state.cur) {
    const e = el("div", "msg assistant");
    e.setAttribute("aria-busy", "true"); // announce once the turn is done, not per delta
    stickyScroll(() => messagesEl.append(e));
    state.cur = { el: e, seg: null, dirty: new Set() };
  }
  return state.cur;
}

function addPart(node) {
  const cur = assistant();
  cur.seg = null;
  stickyScroll(() => cur.el.append(node));
}

let renderTimer = 0;
function renderDirty() {
  renderTimer = 0;
  const cur = state.cur;
  if (!cur) return;
  stickyScroll(() => {
    for (const seg of cur.dirty) seg.el.replaceChildren(seg.kind === "text" ? renderMarkdown(seg.raw) : seg.raw);
    cur.dirty.clear();
  });
}

function appendDelta(kind, text) {
  const cur = assistant();
  if (cur.seg?.kind !== kind) {
    let body;
    if (kind === "text") {
      body = el("div", "md");
      cur.el.append(body);
    } else {
      body = el("div");
      const d = el("details", "thinking", el("summary", "", "Thinking"), body);
      cur.el.append(d);
    }
    cur.seg = { kind, el: body, raw: "" };
  }
  cur.seg.raw += text;
  cur.dirty.add(cur.seg);
  renderTimer ||= setTimeout(renderDirty, 30);
}

const TOOL_ICON = { running: "…", done: "✓", failed: "✗" };
function toolStatus(m) {
  let line = state.tools.get(m.callId);
  if (!line) {
    line = el("div", "tool", el("span", "ico"), el("span", "title"), el("span", "sr"));
    line.firstChild.setAttribute("aria-hidden", "true");
    state.tools.set(m.callId, line);
    addPart(line);
  }
  line.className = `tool ${m.status}`;
  line.children[0].textContent = TOOL_ICON[m.status];
  line.children[1].textContent = m.title;
  line.children[2].textContent = ` (${m.status})`;
}

function permissionRequest(m) {
  const respond = (allow) => {
    send({ type: "permission_response", requestId: m.requestId, allow });
    settle(allow ? "Allowed" : "Denied");
  };
  const allowBtn = el("button", "primary", "Allow");
  const denyBtn = el("button", "", "Deny");
  allowBtn.type = denyBtn.type = "button";
  allowBtn.onclick = () => respond(true);
  denyBtn.onclick = () => respond(false);
  const result = el("span", "note");
  const card = el("div", "perm", el("strong", "", m.title));
  if (m.detail) card.append(el("pre", "", m.detail));
  card.append(el("div", "row", allowBtn, denyBtn, result));
  card.setAttribute("role", "group");
  card.setAttribute("aria-label", "Permission request");
  function settle(text) {
    allowBtn.disabled = denyBtn.disabled = true;
    result.textContent = text;
    state.perms.delete(m.requestId);
  }
  state.perms.set(m.requestId, settle);
  addPart(card);
}

function turnDone(m) {
  if (renderTimer) {
    clearTimeout(renderTimer);
    renderDirty();
  }
  for (const settle of [...state.perms.values()]) settle("Expired");
  if (m.stopReason === "cancelled") addPart(el("div", "note", "Stopped."));
  state.cur?.el.removeAttribute("aria-busy");
  state.cur = null;
  setRunning(false);
}

function setRunning(r) {
  state.running = r;
  $("send").hidden = r;
  $("stop").hidden = !r;
  updateSendEnabled();
}
function updateSendEnabled() {
  $("send").disabled = !state.sessionId;
}

$("stop").onclick = () => state.sessionId && send({ type: "cancel", sessionId: state.sessionId });

// ---- sessions ----
function newChat() {
  if (state.running && state.sessionId) send({ type: "cancel", sessionId: state.sessionId });
  state.sessionId = null;
  state.cur = null;
  state.signInNote = "";
  state.chips.clear();
  state.autoTabId = null;
  renderChips();
  state.tools.clear();
  state.perms.clear();
  setRunning(false);
  setEmpty("Starting session…");
  renderProviders();
  state.autoDismissed = false;
  queryTabs({ active: true, lastFocusedWindow: true }).then((t) => setAutoTab(t[0]), () => {});
  send({ type: "new_session", provider: state.provider });
}
$("new-chat").onclick = newChat;

// ---- incoming messages ----
function onMessage(m) {
  // Drop events from a previous / not-yet-started session.
  if ("sessionId" in m && m.sessionId !== undefined && m.sessionId !== state.sessionId && m.type !== "session_started") return;
  switch (m.type) {
    case "hello_ack":
      if (m.version !== PROTOCOL_VERSION) showError(`Helper protocol version ${m.version} does not match the panel (${PROTOCOL_VERSION}).`);
      break;
    case "providers": {
      state.status = Object.fromEntries(m.providers.map((p) => [p.id, p]));
      const cur = state.status[state.provider];
      if (!state.started) {
        if (cur && !cur.installed) state.provider = m.providers.find((p) => p.installed)?.id ?? state.provider;
        if (m.providers.some((p) => p.installed)) {
          state.started = true;
          newChat();
        } else {
          showError("No providers found. Install Claude, Codex or Gemini and check the helper setup.");
          setEmpty("");
        }
      }
      if (cur?.signIn === "signed_in") state.signInNote = "";
      renderProviders();
      break;
    }
    case "sign_in_required":
      if (m.provider !== state.provider) break;
      if (m.url && safeUrl(m.url)) {
        openUrl(safeUrl(m.url));
        state.signInNote = "Sign-in page opened in a new tab. Finish there, then come back.";
      } else state.signInNote = "Sign in required.";
      renderSignIn();
      break;
    case "session_started":
      if (m.provider !== state.provider || state.sessionId) break;
      state.sessionId = m.sessionId;
      setEmpty("Ask about this page. Type @ to add other tabs.");
      updateSendEnabled();
      break;
    case "text_delta":
      appendDelta("text", m.text);
      break;
    case "thought_delta":
      appendDelta("thought", m.text);
      break;
    case "tool_status":
      toolStatus(m);
      break;
    case "permission_request":
      permissionRequest(m);
      break;
    case "turn_done":
      turnDone(m);
      break;
    case "error":
      showError(m.message);
      break;
    // tool_call is handled by the background and never reaches the panel.
  }
}
port.onMessage.addListener(onMessage);
port.onDisconnect.addListener(() => {
  void globalThis.chrome?.runtime?.lastError;
  showError("Lost connection to the extension background. Close and reopen the panel.");
  setRunning(false);
  $("send").disabled = true;
});

// ---- tab chips ----
function renderChips() {
  $("chips").replaceChildren(
    ...[...state.chips.values()].map((t) => {
      const x = el("button", "", "×");
      x.type = "button";
      x.setAttribute("aria-label", `Remove tab: ${t.title}`);
      x.onclick = () => {
        state.chips.delete(t.id);
        if (t.id === state.autoTabId) {
          state.autoTabId = null;
          state.autoDismissed = true;
        }
        renderChips();
        input.focus();
      };
      const name = el("span", "", t.title || t.url || `Tab ${t.id}`);
      name.title = t.url ?? "";
      return el("li", "", name, x);
    }),
  );
}

function setAutoTab(tab) {
  if (state.autoDismissed) return;
  if (state.autoTabId != null) state.chips.delete(state.autoTabId);
  state.autoTabId = null;
  if (tab && !state.chips.has(tab.id)) {
    state.chips.set(tab.id, tab);
    state.autoTabId = tab.id;
  }
  renderChips();
}

if (!isMock && chrome.tabs?.onActivated) {
  chrome.tabs.onActivated.addListener(({ tabId }) => chrome.tabs.get(tabId).then(setAutoTab, () => {}));
}

// ---- @-mention picker ----
let mention = null; // { start, q, items, index }
let tabsCache = null;
const listEl = $("mentions");

function closeMention() {
  mention = null;
  listEl.hidden = true;
  input.setAttribute("aria-expanded", "false");
  input.removeAttribute("aria-activedescendant");
}

function renderMention() {
  const q = mention.q.toLowerCase();
  mention.items = (tabsCache ?? [])
    .filter((t) => !state.chips.has(t.id) && `${t.title} ${t.url}`.toLowerCase().includes(q))
    .slice(0, 8);
  mention.index = Math.min(mention.index, Math.max(mention.items.length - 1, 0));
  listEl.replaceChildren(
    ...(mention.items.length
      ? mention.items.map((t, i) => {
          const li = el("li", "", t.title || t.url, el("small", "", t.url ?? ""));
          li.id = `mention-${i}`;
          li.setAttribute("role", "option");
          li.setAttribute("aria-selected", String(i === mention.index));
          li.onmousedown = (e) => e.preventDefault(); // keep focus in the textarea
          li.onclick = () => pickMention(t);
          return li;
        })
      : [el("li", "none", tabsCache ? "No matching tabs" : "Loading tabs…")]),
  );
  listEl.hidden = false;
  input.setAttribute("aria-expanded", "true");
  if (mention.items.length) input.setAttribute("aria-activedescendant", `mention-${mention.index}`);
  else input.removeAttribute("aria-activedescendant");
}

async function updateMention() {
  const pos = input.selectionStart;
  const m = /(^|\s)@([^\s@]*)$/.exec(input.value.slice(0, pos));
  if (!m) return closeMention();
  const fresh = !mention;
  mention = { start: pos - m[2].length - 1, q: m[2], index: fresh ? 0 : mention.index, items: [] };
  if (fresh) tabsCache = null;
  renderMention();
  if (fresh) {
    tabsCache = await queryTabs({}).catch(() => []);
    if (mention) renderMention();
  }
}

function pickMention(tab) {
  const pos = input.selectionStart;
  input.value = input.value.slice(0, mention.start) + input.value.slice(pos);
  input.setSelectionRange(mention.start, mention.start);
  state.chips.set(tab.id, tab);
  renderChips();
  closeMention();
  autosize();
  input.focus();
}

// ---- composer ----
function autosize() {
  input.style.height = "auto";
  input.style.height = `${input.scrollHeight + 2}px`; // +2: border
}

input.addEventListener("input", () => {
  autosize();
  updateMention();
});
input.addEventListener("click", updateMention);
input.addEventListener("blur", closeMention);
input.addEventListener("keydown", (e) => {
  if (mention?.items?.length) {
    const move = { ArrowDown: 1, ArrowUp: -1 }[e.key];
    if (move) {
      e.preventDefault();
      mention.index = (mention.index + move + mention.items.length) % mention.items.length;
      return renderMention();
    }
    if (e.key === "Enter" || e.key === "Tab") {
      e.preventDefault();
      return pickMention(mention.items[mention.index]);
    }
  }
  if (e.key === "Escape" && mention) {
    e.preventDefault();
    return closeMention();
  }
  if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
    e.preventDefault();
    submit();
  }
});

$("composer").addEventListener("submit", (e) => {
  e.preventDefault();
  submit();
});

function submit() {
  const text = input.value.trim();
  if (!text || state.running || !state.sessionId) return;
  const msg = { type: "prompt", sessionId: state.sessionId, text };
  if (state.chips.size) msg.contextTabIds = [...state.chips.keys()];
  input.value = "";
  autosize();
  closeMention();
  addUser(text);
  setRunning(true);
  send(msg);
}

// ---- start ----
renderProviders();
renderChips();
setEmpty("Connecting…");
updateSendEnabled();
send({ type: "hello", version: PROTOCOL_VERSION });
send({ type: "list_providers" });
