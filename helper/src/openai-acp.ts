// Minimal ACP agent over stdio for an OpenAI-compatible chat-completions API (NVIDIA NIM, OpenRouter), for side-by-side
// comparison with the CLI agents. Usage: node openai-acp.js <chat-completions url> <model> <api-key env var> [options]
// options (comma list): "images" = accepts images; "reasoning" = OpenRouter reasoning on, reasoning_details handed back.
// Text plus inlined page/PDF context; no tools (the browser MCP is not offered to it).
import { randomUUID } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";

const [, , url = "", model = "", keyVar = "", optionArg = "images"] = process.argv;
const options = new Set(optionArg.split(","));
const images = options.has("images"), reasoning = options.has("reasoning");
const extra = (() => { try { return JSON.parse(process.env.AISP_API_EXTRA || "{}"); } catch { return {}; } })(); // merged into every request body
type Part = { type: "text"; text: string } | { type: "image_url"; image_url: { url: string } };
type Message = { role: "user" | "assistant"; content: string | Part[]; reasoning_details?: unknown[] };
const sessions = new Map<string, { messages: Message[]; abort?: AbortController; effort?: string; system?: string }>();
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
const historyFile = (id: string) => join(historyDir, `${id.replace(/[^\w-]/g, "")}.json`);
const save = (id: string) => { try { writeFileSync(historyFile(id), JSON.stringify(sessions.get(id)?.messages ?? [])); } catch { /* best effort */ } };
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
  session.messages.push({ role: "user", content: parts(blocks) });
  const abort = session.abort = new AbortController();
  let answer = "", finish = "";
  const details: unknown[] = [];
  try {
    const response = await fetch(url, {
      method: "POST", signal: abort.signal,
      headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json", Accept: "text/event-stream" },
      body: JSON.stringify({ model, messages: session.system ? [{ role: "system", content: session.system }, ...session.messages] : session.messages, stream: true, max_tokens: MAX_TOKENS, temperature: 0.5, top_p: 1, ...(reasoning ? { reasoning: { enabled: true, effort: session.effort ?? DEFAULT_EFFORT } } : {}), ...extra }),
    });
    if (!response.ok || !response.body) throw new Error(`${model}: HTTP ${response.status} ${(await response.text()).slice(0, 300)}`);
    let buffer = "";
    for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
      buffer += Buffer.from(chunk).toString("utf8");
      let nl: number;
      while ((nl = buffer.indexOf("\n")) >= 0) {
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
    if (finish !== "length") return { stopReason: "end_turn" };
    // The note is not saved to history: it only tells the user why the reply stopped. A turn with no answer is dropped from history.
    update(sessionId, "agent_message_chunk", answer ? "\n\n*(Cut off: the reply reached the output limit.)*"
      : "*The model spent its whole output budget reasoning and didn't answer. Try again, or pick a lower Reasoning level.*");
    if (!answer) session.messages.pop();
    return { stopReason: "max_tokens" };
  } catch (error) {
    if (abort.signal.aborted) return { stopReason: "cancelled" };
    session.messages.pop(); // keep history consistent for a retry
    throw error;
  } finally {
    // reasoning_details go back unmodified so the model continues its reasoning on the next turn.
    if (answer) session.messages.push({ role: "assistant", content: answer, ...(details.length ? { reasoning_details: details } : {}) });
    session.abort = undefined;
    save(sessionId);
  }
}

async function handle(m: { id?: number | string; method: string; params?: any }): Promise<unknown> {
  switch (m.method) {
    case "initialize": return { protocolVersion: 1, agentCapabilities: { promptCapabilities: { image: images, audio: false, embeddedContext: true }, sessionCapabilities: { close: {}, resume: {}, systemPrompt: {} } }, authMethods: [] };
    case "session/new": { const system = systemText(m.params), sessionId = randomUUID(); sessions.set(sessionId, { messages: [], system }); save(sessionId); return { sessionId, configOptions: configOptionsFor(sessionId) }; }
    case "session/set_config_option": {
      const session = sessions.get(String(m.params?.sessionId));
      if (!session) throw new Error("Unknown session");
      if (m.params?.configId !== "effort" || !EFFORTS.includes(m.params?.value)) throw new Error("Unknown setting or value");
      session.effort = m.params.value;
      return { configOptions: configOptionsFor(m.params.sessionId) };
    }
    case "session/resume": {
      const id = String(m.params?.sessionId ?? ""), system = systemText(m.params);
      if (!sessions.has(id)) {
        let messages: Message[] = [];
        try { messages = JSON.parse(readFileSync(historyFile(id), "utf8")); } catch { /* unknown or pruned: continue without earlier turns */ }
        sessions.set(id, { messages });
      }
      sessions.get(id)!.system = system;
      return reasoning ? { configOptions: configOptionsFor(id) } : {};
    }
    case "session/prompt": return prompt(m.params.sessionId, m.params.prompt ?? []);
    case "session/cancel": sessions.get(m.params?.sessionId)?.abort?.abort(); return undefined;
    case "session/close": sessions.get(m.params?.sessionId)?.abort?.abort(); sessions.delete(m.params?.sessionId); return {};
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
