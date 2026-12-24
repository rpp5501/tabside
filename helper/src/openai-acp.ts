// Minimal ACP agent over stdio for an OpenAI-compatible chat-completions API (NVIDIA NIM, OpenRouter), for side-by-side
// comparison with the CLI agents. Usage: node openai-acp.js <chat-completions url> <model> <api-key env var> [options]
// options (comma list): "images" = accepts images; "reasoning" = OpenRouter reasoning on, reasoning_details handed back.
// Text plus inlined page/PDF context; no tools (the browser MCP is not offered to it).
import { randomUUID } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { pruneSupersededAutoImages, shouldPrune, type Message, type MessageTags, type Part, type Tag } from "./image-pruning.js";

const [, , url = "", model = "", keyVar = "", optionArg = "images"] = process.argv;
const options = new Set(optionArg.split(","));
const images = options.has("images"), reasoning = options.has("reasoning");
const SILENCE_MS = Number(process.env.AISP_API_SILENCE_MS) || 90_000;
const extra = (() => { try { return JSON.parse(process.env.AISP_API_EXTRA || "{}"); } catch { return {}; } })(); // merged into every request body
const pruneEvery = Number(process.env.AISP_PRUNE_AUTO_IMAGES_EVERY) || 0;
type SessionState = { messages: Message[]; tags: MessageTags; abort?: AbortController; effort?: string; system?: string; closed?: boolean };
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
    writeFileSync(tmp, JSON.stringify(session.tags.some(Boolean) ? { messages: session.messages, tags: session.tags } : session.messages));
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
function parseTag(value: unknown): { ok: true; tag: Tag } | { ok: false } {
  if (value === null || value === undefined) return { ok: true, tag: undefined };
  if (typeof value !== "object" || Array.isArray(value)) return { ok: false };
  const auto = (value as Record<string, unknown>).auto;
  if (typeof auto !== "string" || auto.length === 0) return { ok: false };
  return { ok: true, tag: { auto } };
}
// Accepts legacy Message[] files (no tags) and { messages, tags } files; rejects malformed tags.
function parseHistory(value: unknown): { messages: Message[]; tags: MessageTags } | undefined {
  if (Array.isArray(value)) {
    return isValidHistory(value) ? { messages: value, tags: new Array<Tag[] | undefined>(value.length).fill(undefined) } : undefined;
  }
  if (!value || typeof value !== "object") return undefined;
  const obj = value as Record<string, unknown>;
  const messages = obj.messages;
  if (!isValidHistory(messages) || !Array.isArray(obj.tags) || obj.tags.length !== messages.length) return undefined;
  const tags: MessageTags = [];
  for (let i = 0; i < messages.length; i++) {
    const rawMsgTags = obj.tags[i];
    if (rawMsgTags === null || rawMsgTags === undefined) {
      tags.push(undefined);
      continue;
    }
    const content = messages[i].content;
    if (!Array.isArray(rawMsgTags) || !Array.isArray(content) || rawMsgTags.length !== content.length) return undefined;
    const msgTags: Tag[] = [];
    let hasTag = false;
    for (let j = 0; j < rawMsgTags.length; j++) {
      const parsed = parseTag(rawMsgTags[j]);
      if (!parsed.ok) return undefined;
      if (parsed.tag) hasTag = true;
      msgTags.push(parsed.tag);
    }
    tags.push(hasTag ? msgTags : undefined);
  }
  return { messages, tags };
}
for (const name of readdirSync(historyDir)) { // chats not touched in 30 days; the panel may keep them longer, and hands its messages to a new session on reopen
  try { if (Date.now() - statSync(join(historyDir, name)).mtimeMs > 30 * 86_400_000) rmSync(join(historyDir, name)); } catch { /* in use */ }
}

const send = (m: unknown) => process.stdout.write(JSON.stringify(m) + "\n");
const update = (sessionId: string, sessionUpdate: string, text: string) =>
  send({ jsonrpc: "2.0", method: "session/update", params: { sessionId, update: { sessionUpdate, content: { type: "text", text } } } });

type PromptBlock = { type: string; text?: string; data?: string; mimeType?: string; resource?: { uri?: string; text?: string }; _meta?: { aispAuto?: unknown } };

// Keep auto-capture tags local only; never copy _meta or internal keys into outbound message parts.
function partsWithTags(prompt: PromptBlock[]): { content: Part[]; tags?: Tag[] } {
  const content: Part[] = [];
  const tags: Tag[] = [];
  let hasTag = false;
  for (const b of prompt) {
    if (b.type === "text" && b.text) {
      content.push({ type: "text", text: b.text });
      tags.push(undefined);
    } else if (b.type === "image" && b.data) {
      content.push({ type: "image_url", image_url: { url: `data:${b.mimeType ?? "image/png"};base64,${b.data}` } });
      const auto = b._meta?.aispAuto;
      const tag: Tag = typeof auto === "string" && auto.length > 0 ? { auto } : undefined;
      if (tag) hasTag = true;
      tags.push(tag);
    } else if (b.type === "resource" && b.resource?.text) {
      content.push({ type: "text", text: `<resource uri="${b.resource.uri ?? ""}">\n${b.resource.text}\n</resource>` });
      tags.push(undefined);
    }
  }
  return { content, ...(hasTag ? { tags } : {}) };
}

/** The lines of a UTF-8 stream; a character may be split across chunks and the last line may lack its newline. */
async function* linesOf(body: AsyncIterable<Uint8Array>): AsyncGenerator<string> {
  const decoder = new TextDecoder();
  let buffer = "";
  for await (const chunk of body) {
    const lines = (buffer + decoder.decode(chunk, { stream: true })).split("\n");
    buffer = lines.pop()!;
    yield* lines;
  }
  if ((buffer += decoder.decode())) yield buffer;
}

async function prompt(sessionId: string, blocks: PromptBlock[]): Promise<{ stopReason: string }> {
  const session = sessions.get(sessionId);
  if (!session) throw new Error("Unknown session");
  const key = process.env[keyVar];
  if (!key) throw new Error(`${keyVar} is not set`);
  const { content, tags } = partsWithTags(blocks);
  const userTags = pruneEvery > 0 ? tags : undefined; // tags switch the history file to { messages, tags }, which older helpers read as corrupt: keep them only while the experiment is on
  const userMessage: Message = { role: "user", content };
  const abort = session.abort = new AbortController();
  let answer = "", finish = "", committed = false;
  // A service that is down can hold the request open for minutes: give up when nothing at all has come by then.
  const silence = new AbortController(), silent = setTimeout(() => silence.abort(), SILENCE_MS);
  const details: unknown[] = [];
  const commit = () => {
    if (committed || abort.signal.aborted || session.closed || sessions.get(sessionId) !== session || !answer) return;
    committed = true;
    // reasoning_details go back unmodified so the model continues its reasoning on the next turn.
    session.messages.push(userMessage, { role: "assistant", content: answer, ...(details.length ? { reasoning_details: details } : {}) });
    session.tags.push(userTags, undefined);
    if (shouldPrune(session.messages.length / 2, pruneEvery)) {
      const pruned = pruneSupersededAutoImages(session.messages, session.tags);
      if (pruned.removed > 0) {
        session.messages = pruned.messages;
        session.tags = session.tags.map((msgTags, i) => {
          const msgContent = session.messages[i].content;
          if (!msgTags || !Array.isArray(msgContent)) return undefined;
          const next = msgTags.map((t, j) => (msgContent[j]?.type === "image_url" ? t : undefined));
          return next.some(Boolean) ? next : undefined;
        });
      }
    }
    save(sessionId, session);
  };
  try {
    const outbound = [...session.messages, userMessage];
    const response = await fetch(url, {
      method: "POST", signal: AbortSignal.any([abort.signal, silence.signal]),
      headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json", Accept: "text/event-stream" },
      body: JSON.stringify({ model, messages: session.system ? [{ role: "system", content: session.system }, ...outbound] : outbound, stream: true, max_tokens: MAX_TOKENS, temperature: 0.5, top_p: 1, ...(reasoning ? { reasoning: { enabled: true, effort: session.effort ?? DEFAULT_EFFORT } } : {}), ...extra }),
    });
    if (response.status === 401) throw new Error(`The API key was refused: it may have expired or been deleted. Create a new one, put it in the ${keyVar} environment variable, then restart Chrome`);
    if (!response.ok || !response.body) throw new Error(`${model}: HTTP ${response.status} ${(await response.text()).slice(0, 300)}`);
    for await (const raw of linesOf(response.body as unknown as AsyncIterable<Uint8Array>)) {
      if (abort.signal.aborted) return { stopReason: "cancelled" };
      const line = raw.trim();
      if (!line.startsWith("data:") || line === "data: [DONE]") continue;
      clearTimeout(silent);
      const event = JSON.parse(line.slice(5));
      if (event.error) throw new Error(`${model}: ${event.error.message ?? JSON.stringify(event.error).slice(0, 300)}`); // sent mid-stream, after HTTP 200
      const choice = event.choices?.[0] ?? {}, delta = choice.delta ?? {};
      finish = choice.finish_reason ?? finish;
      const thought = delta.reasoning_content ?? delta.reasoning; // NIM / OpenRouter field names
      if (thought) update(sessionId, "agent_thought_chunk", thought);
      if (Array.isArray(delta.reasoning_details)) details.push(...delta.reasoning_details);
      if (delta.content) { answer += delta.content; update(sessionId, "agent_message_chunk", delta.content); }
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
    if (silence.signal.aborted) throw new Error(`${model} did not answer within ${Math.round(SILENCE_MS / 1000)} seconds. The service may be busy or down; try again later or pick another AI`);
    throw error;
  } finally {
    clearTimeout(silent);
    if (session.abort === abort) session.abort = undefined;
  }
}

async function handle(m: { id?: number | string; method: string; params?: any }): Promise<unknown> {
  switch (m.method) {
    case "initialize": return { protocolVersion: 1, agentCapabilities: { promptCapabilities: { image: images, audio: false, embeddedContext: true }, sessionCapabilities: { close: {}, resume: {}, systemPrompt: {} } }, authMethods: [] };
    case "session/new": {
      const system = systemText(m.params), sessionId = randomUUID();
      const session: SessionState = { messages: [], tags: [], system };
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
        let messages: Message[] = [], tags: MessageTags = [];
        const file = historyFile(id);
        if (!file) gap = "missing";
        else {
          try {
            const loaded = parseHistory(JSON.parse(readFileSync(file, "utf8")));
            if (loaded) { messages = loaded.messages; tags = loaded.tags; }
            else gap = "corrupt";
          } catch (error) {
            gap = (error as NodeJS.ErrnoException)?.code === "ENOENT" ? "missing" : "corrupt";
          }
        }
        sessions.set(id, { messages, tags, system });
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
