// Minimal ACP agent over stdio for an OpenAI-compatible chat-completions API (NVIDIA NIM, OpenRouter), for side-by-side
// comparison with the CLI agents. Usage: node openai-acp.js <chat-completions url> <model> <api-key env var> [options]
// options (comma list): "images" = accepts images; "reasoning" = OpenRouter reasoning on, reasoning_details handed back.
// Text plus inlined page/PDF context; no tools (the browser MCP is not offered to it).
import { randomUUID } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";

const [, , url = "", model = "", keyVar = "", optionArg = "images"] = process.argv;
const options = new Set(optionArg.split(","));
const images = options.has("images"), reasoning = options.has("reasoning");
const extra = (() => { try { return JSON.parse(process.env.AISP_API_EXTRA || "{}"); } catch { return {}; } })(); // merged into every request body
type Part = { type: "text"; text: string } | { type: "image_url"; image_url: { url: string } };
type Message = { role: "user" | "assistant"; content: string | Part[]; reasoning_details?: unknown[] };
type SessionState = { messages: Message[]; abort?: AbortController; effort?: string; system?: string; closed?: boolean };
const sessions = new Map<string, SessionState>();
// ACP systemPrompt (append mode only): the system message of every request; the client sends it again on resume, so it is not saved.
function systemText(params: { systemPrompt?: { mode?: string; content?: { type?: string; text?: string }[] } | null } | undefined): string | undefined {
  const p = params?.systemPrompt;
  if (!p) return undefined;
  if (p.mode !== "append" || !Array.isArray(p.content) || p.content.some(b => b?.type !== "text")) throw Object.assign(new Error("Unsupported systemPrompt: append mode with text only"), { code: -32602 });
  return p.content.map(b => b.text).join("\n\n");
}
// The Reasoning dropdown (OpenRouter reasoning.effort); the panel remembers the choice per provider and re-applies it.
const EFFORTS = ["low", "medium", "high"], DEFAULT_EFFORT = "medium";
// Reasoning tokens count toward max_tokens: 4096 ran out mid-thought on multi-step math, leaving no answer.
const MAX_TOKENS = 32768;
const configOptionsFor = (id: string) => reasoning ? [{ id: "effort", name: "Reasoning", category: "thought_level", type: "select",
  currentValue: sessions.get(id)?.effort ?? DEFAULT_EFFORT, options: EFFORTS.map(v => ({ value: v, name: v[0].toUpperCase() + v.slice(1) })) }] : [];

// History is kept on disk so a reopened chat resumes after this process (or the helper) was restarted.
const historyDir = join(process.env.AISP_NIM_DIR ?? join(process.env.LOCALAPPDATA ?? process.cwd(), "ai-side-panel", "nim-sessions"));
mkdirSync(historyDir, { recursive: true });
const historyFile = (id: string) => {
  const safe = id.replace(/[^\w-]/g, "");
  return safe ? join(historyDir, `${safe}.json`) : undefined;
};
const save = (id: string, session: SessionState) => {
  if (session.closed || sessions.get(id) !== session) return;
  const file = historyFile(id);
  if (!file) return;
  const tmp = `${file}.${process.pid}.${randomUUID()}.tmp`;
  try {
    writeFileSync(tmp, JSON.stringify(session.messages));
    renameSync(tmp, file);
  } catch {
    try { rmSync(tmp, { force: true }); } catch { /* best effort */ }
  }
};
function isValidPart(p: unknown): boolean {
  if (!p || typeof p !== "object") return false;
  const part = p as Record<string, unknown>;
  if (part.type === "text") return typeof part.text === "string";
  if (part.type === "image_url") {
    const img = part.image_url;
    return !!img && typeof img === "object" && typeof (img as Record<string, unknown>).url === "string";
  }
  return false;
}
function isValidHistory(value: unknown): value is Message[] {
  if (!Array.isArray(value) || value.length % 2 !== 0) return false;
  for (let i = 0; i < value.length; i++) {
    const msg = value[i];
    if (!msg || typeof msg !== "object") return false;
    const m = msg as Record<string, unknown>;
    if (m.role !== (i % 2 === 0 ? "user" : "assistant")) return false;
    if (typeof m.content !== "string" && !(Array.isArray(m.content) && m.content.every(isValidPart))) return false;
    if (m.reasoning_details !== undefined && !Array.isArray(m.reasoning_details)) return false;
  }
  return true;
}
for (const name of readdirSync(historyDir)) { // chats not touched in 30 days are gone from the panel's history too
  try { if (Date.now() - statSync(join(historyDir, name)).mtimeMs > 30 * 86_400_000) rmSync(join(historyDir, name)); } catch { /* in use */ }
}

const send = (m: unknown) => process.stdout.write(JSON.stringify(m) + "\n");
const update = (sessionId: string, sessionUpdate: string, text: string) =>
  send({ jsonrpc: "2.0", method: "session/update", params: { sessionId, update: { sessionUpdate, content: { type: "text", text } } } });

function parts(prompt: { type: string; text?: string; data?: string; mimeType?: string; resource?: { uri?: string; text?: string } }[]): Part[] {
  return prompt.flatMap((b): Part[] =>
    b.type === "text" && b.text ? [{ type: "text", text: b.text }] :
    b.type === "image" && b.data ? [{ type: "image_url", image_url: { url: `data:${b.mimeType ?? "image/png"};base64,${b.data}` } }] :
    b.type === "resource" && b.resource?.text ? [{ type: "text", text: `<resource uri="${b.resource.uri ?? ""}">\n${b.resource.text}\n</resource>` }] : []);
}

async function prompt(sessionId: string, blocks: Parameters<typeof parts>[0]): Promise<{ stopReason: string }> {
  const session = sessions.get(sessionId);
  if (!session) throw new Error("Unknown session");
  const key = process.env[keyVar];
  if (!key) throw new Error(`${keyVar} is not set`);
  const userMessage: Message = { role: "user", content: parts(blocks) };
  const abort = session.abort = new AbortController();
  let answer = "", finish = "", committed = false;
  const details: unknown[] = [];
  const commit = () => {
    if (committed || abort.signal.aborted || session.closed || sessions.get(sessionId) !== session || !answer) return;
    committed = true;
    // reasoning_details go back unmodified so the model continues its reasoning on the next turn.
    session.messages.push(userMessage, { role: "assistant", content: answer, ...(details.length ? { reasoning_details: details } : {}) });
    save(sessionId, session);
  };
  try {
    const outbound = [...session.messages, userMessage];
    const response = await fetch(url, {
      method: "POST", signal: abort.signal,
      headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json", Accept: "text/event-stream" },
      body: JSON.stringify({ model, messages: session.system ? [{ role: "system", content: session.system }, ...outbound] : outbound, stream: true, max_tokens: MAX_TOKENS, temperature: 0.5, top_p: 1, ...(reasoning ? { reasoning: { enabled: true, effort: session.effort ?? DEFAULT_EFFORT } } : {}), ...extra }),
    });
    if (!response.ok || !response.body) throw new Error(`${model}: HTTP ${response.status} ${(await response.text()).slice(0, 300)}`);
    let buffer = "";
    for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
      if (abort.signal.aborted) return { stopReason: "cancelled" };
      buffer += Buffer.from(chunk).toString("utf8");
      let nl: number;
      while ((nl = buffer.indexOf("\n")) >= 0) {
        if (abort.signal.aborted) return { stopReason: "cancelled" };
        const line = buffer.slice(0, nl).trim(); buffer = buffer.slice(nl + 1);
        if (!line.startsWith("data:") || line === "data: [DONE]") continue;
        const choice = JSON.parse(line.slice(5)).choices?.[0] ?? {}, delta = choice.delta ?? {};
        finish = choice.finish_reason ?? finish;
        const thought = delta.reasoning_content ?? delta.reasoning; // NIM / OpenRouter field names
        if (thought) update(sessionId, "agent_thought_chunk", thought);
        if (Array.isArray(delta.reasoning_details)) details.push(...delta.reasoning_details);
        if (delta.content) { answer += delta.content; update(sessionId, "agent_message_chunk", delta.content); }
      }
    }
    if (abort.signal.aborted) return { stopReason: "cancelled" };
    if (finish !== "length") {
      if (!answer) throw new Error(`${model}: returned an empty response`);
      commit();
      return { stopReason: "end_turn" };
    }
    // The note is not saved to history: it only tells the user why the reply stopped. A turn with no answer is dropped from history.
    update(sessionId, "agent_message_chunk", answer ? "\n\n*(Cut off: the reply reached the output limit.)*"
      : "*The model spent its whole output budget reasoning and didn't answer. Try again, or pick a lower Reasoning level.*");
    commit();
    return { stopReason: "max_tokens" };
  } catch (error) {
    if (abort.signal.aborted) return { stopReason: "cancelled" };
    throw error;
  } finally {
    if (session.abort === abort) session.abort = undefined;
  }
}

async function handle(m: { id?: number | string; method: string; params?: any }): Promise<unknown> {
  switch (m.method) {
    case "initialize": return { protocolVersion: 1, agentCapabilities: { promptCapabilities: { image: images, audio: false, embeddedContext: true }, sessionCapabilities: { close: {}, resume: {}, systemPrompt: {} } }, authMethods: [] };
    case "session/new": {
      const system = systemText(m.params), sessionId = randomUUID();
      const session: SessionState = { messages: [], system };
      sessions.set(sessionId, session);
      save(sessionId, session);
      return { sessionId, configOptions: configOptionsFor(sessionId) };
    }
    case "session/set_config_option": {
      const session = sessions.get(String(m.params?.sessionId));
      if (!session) throw new Error("Unknown session");
      if (m.params?.configId !== "effort" || !EFFORTS.includes(m.params?.value)) throw new Error("Unknown setting or value");
      session.effort = m.params.value;
      return { configOptions: configOptionsFor(m.params.sessionId) };
    }
    case "session/resume": {
      const id = String(m.params?.sessionId ?? ""), system = systemText(m.params);
      let gap: "missing" | "corrupt" | undefined;
      if (!sessions.has(id)) {
        let messages: Message[] = [];
        const file = historyFile(id);
        if (!file) gap = "missing";
        else {
          try {
            const parsed = JSON.parse(readFileSync(file, "utf8"));
            if (isValidHistory(parsed)) messages = parsed;
            else gap = "corrupt";
          } catch (error) {
            gap = (error as NodeJS.ErrnoException)?.code === "ENOENT" ? "missing" : "corrupt";
          }
        }
        sessions.set(id, { messages, system });
      } else {
        sessions.get(id)!.system = system;
      }
      return {
        ...(reasoning ? { configOptions: configOptionsFor(id) } : {}),
        ...(gap ? { _meta: { historyLost: true, reason: gap } } : {}),
      };
    }
    case "session/prompt": return prompt(m.params.sessionId, m.params.prompt ?? []);
    case "session/cancel": sessions.get(m.params?.sessionId)?.abort?.abort(); return undefined;
    case "session/close": {
      const id = m.params?.sessionId, session = sessions.get(id);
      if (session) { session.closed = true; session.abort?.abort(); sessions.delete(id); }
      return {};
    }
    default: throw Object.assign(new Error(`Method not found: ${m.method}`), { code: -32601 });
  }
}

createInterface({ input: process.stdin }).on("line", line => {
  let m: { id?: number | string; method?: string; params?: unknown };
  try { m = JSON.parse(line); } catch { return; }
  if (typeof m.method !== "string") return; // responses to requests we never send
  const id = m.id;
  handle(m as { id?: number | string; method: string }).then(
    result => { if (id !== undefined) send({ jsonrpc: "2.0", id, result: result ?? null }); },
    (error: Error & { code?: number }) => { if (id !== undefined) send({ jsonrpc: "2.0", id, error: { code: error.code ?? -32000, message: error.message } }); });
});
