// Simulates the native helper (as relayed by the background worker) so panel.html?mock=1
// can be exercised in a normal browser. Speaks the messages in shared/protocol.ts.

export const MOCK_TABS = [
  { id: 1, title: "Example Domain", url: "https://example.com/", active: true },
  { id: 2, title: "MDN Web Docs: Side panel API", url: "https://developer.mozilla.org/docs/Web/API" },
  { id: 3, title: "Hacker News", url: "https://news.ycombinator.com/" },
  { id: 4, title: "Local notes", url: "http://localhost:3000/notes" },
];

const REPLY = `Here is a **summary** with *some* emphasis and \`inline code\`.

## Key points

- First point with a [safe link](https://example.com/docs)
- Reference found on [p. 182] and extended discussion on [pp. 12–15]
- A [bad link](javascript:alert(1)) renders as plain text
- Raw HTML like <img src=x onerror=alert(1)> stays inert text

1. Numbered one
2. Numbered two

> A quoted line

\`\`\`js
function greet(name) {
  return "hello " + name;
}
\`\`\`

That is all.`;

export function connectMock() {
  const listeners = [];
  const disconnectListeners = [];
  const providers = [
    { id: "claude", installed: true, signIn: "signed_in" },
    { id: "codex", installed: true, signIn: "signed_out" },
    { id: "gemini", installed: true, signIn: "signed_out" },
  ];
  const sessions = new Map(); // sessionId -> provider
  const sessionConfigs = new Map(); // sessionId -> ConfigOption[]
  const turns = new Map(); // sessionId -> { cancelled, permResolve }
  let n = 0;

  function getDefaultConfigs(provider) {
    if (provider === "codex") {
      return [
        {
          id: "model",
          name: "Model",
          category: "model",
          currentValue: "o3-mini",
          options: [
            { value: "gpt-4o", name: "GPT-4o" },
            { value: "o3-mini", name: "o3-mini" },
            { value: "fail", name: "Broken Model (fail)" },
          ],
        },
        {
          id: "reasoning_effort",
          name: "Reasoning effort",
          category: "thought_level",
          currentValue: "medium",
          options: [
            { value: "low", name: "Low" },
            { value: "medium", name: "Medium" },
            { value: "high", name: "High" },
            { value: "fail", name: "Fail test" },
          ],
        },
        {
          id: "mode",
          name: "Mode",
          category: "mode",
          currentValue: "chat",
          options: [
            { value: "chat", name: "Chat" },
            { value: "edit", name: "Edit" },
            { value: "fail", name: "Fail test" },
          ],
        },
      ];
    }
    if (provider === "gemini") {
      return [
        {
          id: "model",
          name: "Model",
          category: "model",
          currentValue: "gemini-2.0-flash",
          options: [
            { value: "gemini-2.0-flash", name: "Gemini 2.0 Flash" },
            { value: "gemini-2.0-pro", name: "Gemini 2.0 Pro" },
            { value: "fail", name: "Broken Model (fail)" },
          ],
        },
        {
          id: "thought_level",
          name: "Thinking level",
          category: "thought_level",
          currentValue: "medium",
          options: [
            { value: "minimal", name: "Minimal" },
            { value: "medium", name: "Medium" },
            { value: "extended", name: "Extended" },
            { value: "fail", name: "Fail test" },
          ],
        },
        {
          id: "mode",
          name: "Mode",
          category: "mode",
          currentValue: "general",
          options: [
            { value: "general", name: "General" },
            { value: "coding", name: "Coding" },
            { value: "fail", name: "Fail test" },
          ],
        },
      ];
    }
    // claude (default)
    return [
      {
        id: "model",
        name: "Model",
        category: "model",
        currentValue: "claude-3-5-sonnet",
        options: [
          { value: "claude-3-5-sonnet", name: "Claude 3.5 Sonnet" },
          { value: "claude-3-5-haiku", name: "Claude 3.5 Haiku" },
          { value: "claude-3-opus", name: "Claude 3 Opus" },
          { value: "fail", name: "Broken Model (fail)" },
        ],
      },
      {
        id: "effort",
        name: "Reasoning effort",
        category: "thought_level",
        currentValue: "medium",
        options: [
          { value: "low", name: "Low" },
          { value: "medium", name: "Medium" },
          { value: "high", name: "High" },
          { value: "fail", name: "Fail test" },
        ],
      },
      {
        id: "mode",
        name: "Mode",
        category: "mode",
        currentValue: "chat",
        options: [
          { value: "chat", name: "Chat" },
          { value: "code", name: "Code" },
          { value: "architect", name: "Architect" },
          { value: "fail", name: "Fail test" },
        ],
      },
    ];
  }

  const emit = (m) => setTimeout(() => listeners.forEach((l) => l(JSON.parse(JSON.stringify(m)))), 0);
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  async function runTurn(sessionId, text, ids, attachments) {
    const turn = { cancelled: false, permResolve: null };
    turns.set(sessionId, turn);
    const wait = async (ms) => {
      await sleep(ms);
      if (turn.cancelled) throw turn;
    };
    const stream = async (kind, s) => {
      for (let i = 0; i < s.length; i += 6) {
        emit({ type: kind, sessionId, text: s.slice(i, i + 6) });
        await wait(25);
      }
    };
    try {
      await wait(200);
      if (/error/i.test(text)) {
        emit({ type: "error", sessionId, message: "Mock error: the helper failed this turn." });
        emit({ type: "turn_done", sessionId, stopReason: "error" });
        return;
      }
      if (providers.find((p) => p.id === sessions.get(sessionId)).signIn !== "signed_in") {
        emit({ type: "sign_in_required", provider: sessions.get(sessionId) });
        emit({ type: "turn_done", sessionId, stopReason: "error" });
        return;
      }
      await stream("thought_delta", "The user wants a summary. I should read the page first.");
      emit({ type: "tool_status", sessionId, callId: "c1", title: "Reading page text", status: "running" });
      await wait(600);
      emit({ type: "tool_status", sessionId, callId: "c1", title: "Reading page text", status: "done" });
      emit({ type: "permission_request", requestId: `r${++n}`, sessionId, title: "Open https://example.com/docs?", detail: "The assistant wants to navigate the agent tab." });
      const allow = await new Promise((res) => (turn.permResolve = res));
      if (turn.cancelled) throw turn;
      emit({ type: "tool_status", sessionId, callId: "c2", title: "Navigate to example.com/docs", status: allow ? "done" : "failed" });
      await wait(300);
      let intro = `Using ${ids?.length ?? 0} tab(s) of context.`;
      if (attachments && attachments.length > 0) {
        const names = attachments.map((a) => a.name).join(", ");
        intro += ` Received ${attachments.length} attachment(s): ${names}.`;
      }
      await stream("text_delta", `${intro}${allow ? "" : " (Navigation was denied.)"}\n\n${REPLY}`);
      emit({ type: "turn_done", sessionId, stopReason: "end_turn" });
    } catch (e) {
      if (e !== turn) throw e; // cancelled: turn_done already sent by the cancel handler
    } finally {
      turns.delete(sessionId);
    }
  }

  function handle(msg) {
    switch (msg.type) {
      case "hello":
        return emit({ type: "hello_ack", version: msg.version });
      case "list_providers":
        return emit({ type: "providers", providers });
      case "sign_in": {
        // codex gets a vendor URL, gemini does not (exercises both panel paths)
        emit({ type: "sign_in_required", provider: msg.provider, url: msg.provider === "codex" ? "https://example.com/mock-sign-in" : undefined });
        setTimeout(() => {
          providers.find((p) => p.id === msg.provider).signIn = "signed_in";
          emit({ type: "providers", providers });
        }, 3000);
        return;
      }
      case "new_session": {
        const sessionId = `mock-${++n}`;
        const remoteSessionId = `remote-${sessionId}`;
        sessions.set(sessionId, msg.provider);
        const configs = getDefaultConfigs(msg.provider);
        sessionConfigs.set(sessionId, configs);
        emit({
          type: "session_started",
          sessionId,
          provider: msg.provider,
          promptCapabilities: {
            image: msg.provider !== "gemini",
            audio: false,
            embeddedContext: true,
          },
          remoteSessionId,
        });
        emit({
          type: "session_config",
          sessionId,
          options: JSON.parse(JSON.stringify(configs)),
        });
        emit({
          type: "document_ready",
          sessionId,
          docId: `doc-${sessionId}`,
          title: "Mock Guide.pdf",
          pages: 240,
          source: "https://example.com/docs/mock-guide.pdf",
        });
        return;
      }
      case "resume_session": {
        if (msg.remoteSessionId === "fail" || msg.remoteSessionId === "error") {
          emit({
            type: "error",
            message: "Mock error: failed to resume session.",
          });
          return;
        }
        const sessionId = `mock-resumed-${++n}`;
        sessions.set(sessionId, msg.provider);
        const configs = getDefaultConfigs(msg.provider);
        sessionConfigs.set(sessionId, configs);
        emit({
          type: "session_started",
          sessionId,
          provider: msg.provider,
          promptCapabilities: {
            image: msg.provider !== "gemini",
            audio: false,
            embeddedContext: true,
          },
          remoteSessionId: msg.remoteSessionId,
        });
        emit({
          type: "session_config",
          sessionId,
          options: JSON.parse(JSON.stringify(configs)),
        });
        emit({
          type: "document_ready",
          sessionId,
          docId: `doc-${sessionId}`,
          title: "Mock Guide.pdf",
          pages: 240,
          source: "https://example.com/docs/mock-guide.pdf",
        });
        return;
      }
      case "set_config": {
        const confs = sessionConfigs.get(msg.sessionId);
        if (!confs) return;
        const opt = confs.find((o) => o.id === msg.optionId);
        if (!opt) return;
        if (msg.value === "fail") {
          emit({
            type: "error",
            sessionId: msg.sessionId,
            message: `Mock error: failed to set ${opt.name} to "${msg.value}".`,
          });
          emit({
            type: "session_config",
            sessionId: msg.sessionId,
            options: JSON.parse(JSON.stringify(confs)),
          });
          return;
        }
        opt.currentValue = msg.value;
        emit({
          type: "session_config",
          sessionId: msg.sessionId,
          options: JSON.parse(JSON.stringify(confs)),
        });
        return;
      }
      case "prompt":
        console.log("[mock-helper] prompt received:", {
          sessionId: msg.sessionId,
          text: msg.text,
          contextTabIds: msg.contextTabIds,
          attachments: msg.attachments,
        });
        return void runTurn(msg.sessionId, msg.text, msg.contextTabIds, msg.attachments);
      case "cancel": {
        const t = turns.get(msg.sessionId);
        if (!t) return;
        t.cancelled = true;
        t.permResolve?.(false);
        return emit({ type: "turn_done", sessionId: msg.sessionId, stopReason: "cancelled" });
      }
      case "permission_response":
        for (const t of turns.values()) t.permResolve?.(msg.allow);
        return;
    }
  }

  return {
    name: "panel",
    postMessage: (msg) => setTimeout(() => handle(JSON.parse(JSON.stringify(msg))), 0),
    onMessage: { addListener: (f) => listeners.push(f) },
    onDisconnect: { addListener: (f) => disconnectListeners.push(f) },
    disconnect: () => disconnectListeners.forEach((f) => f()),
  };
}
