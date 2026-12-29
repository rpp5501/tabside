import { createHash, randomUUID } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { ContentBlock, McpServer, NewSessionRequest, RequestPermissionRequest, RequestPermissionResponse, ResumeSessionResponse, LoadSessionResponse, SessionConfigOption, SessionNotification } from "@agentclientprotocol/sdk";
import { ACTION_TOOLS, AGENT_MODES, PROTOCOL_VERSION, type AgentMode, type ComparisonSource, type ConfigOption, type KeepReady, type PanelToHelper, type HelperToPanel, type ProviderId, type SignInState, type Attachment } from "../../shared/protocol.js";
import type { Adapter } from "./acp.js"; // loaded with the first AI, so that the helper itself starts sooner
import type { BrowserBridge } from "./browser-mcp.js";
import { bundledOnly, contextBudget, GEMINI_AGENT, GEMINI_MESSAGE_BYTES, loadConfig, ownKey, PROVIDER_IDS, PROVIDER_LABELS, providerStatuses, saveGeminiModel, saveGeminiPlain, setProviderSetup, type Config } from "./providers.js";
import { buildDocumentContext, buildFocusedDocument, buildPageImageBlocks, buildWholeDocument, focusCoverageKey, MAX_PAGE_IMAGES, pageAt, selectFocusedRange, type FocusedRange } from "./docs/context.js";
import { allocateSourceBudget } from "./docs/source-budget.js";
import { isValidTraceId, since, timing, traceTiming } from "./timing.js";
import { relevantPassages } from "./page-passages.js";
import { GeminiPreparation } from "./prepare-gemini.js";
import { GUIDE } from "./guide.js";

// The panel guide rides on session/new, resume and load where the adapter takes a system prompt; Codex reads it from
// its config (providers.ts); any other adapter gets it once in the chat's first turn. config.json "assistantPrompt" is the
// quality bench's A/B switch: "off" sends no guide at all; "replace" swaps Claude's coding prompt for it (set per session).
type GuideMode = Config["assistantPrompt"];
const systemPrompt = (adapter: Adapter, guide: GuideMode) => guide !== "off" && adapter.capabilities.sessionCapabilities?.systemPrompt
  ? { systemPrompt: { mode: guide === "replace" && adapter.provider === "claude" ? "override" : "append", content: [{ type: "text" as const, text: GUIDE }] } } : {};
const guided = (adapter: Adapter, guide: GuideMode) => guide === "off" || adapter.provider === "codex" || !!adapter.capabilities.sessionCapabilities?.systemPrompt;
// openai-acp.ts: a plain chat API, with no browser tools and no stored settings.
const usesApiAdapter = (adapter: Adapter) => adapter.provider === "nvidia" || adapter.provider === "openrouter";
// Replacing drops Claude Code's tool guidance, so only without PC access, where it has no tools to guide.
const guideMode = (config: Config, pcAccess: boolean): GuideMode => config.assistantPrompt === "replace" && pcAccess ? "append" : config.assistantPrompt;

// The shortest time an idle adapter stays up for each "keep ready" choice; an older extension sends none.
const KEEP_READY_MS: Record<KeepReady, number> = { "1m": 60_000, "15m": 900_000, always: Infinity };

interface TurnTrace {
  id: string;
  provider: ProviderId | "unknown";
  receivedAt: number;
  firstWordsLogged: boolean;
  done: boolean;
}

interface Session {
  adapter: Adapter;
  remoteId: string;
  cwd: string;
  busy: boolean;
  cancelled: boolean;
  suspended: boolean;
  closing?: boolean; // closed by the panel mid-turn: takes no new prompts, but drains its turn before it is removed
  rebuildTimer?: NodeJS.Timeout;
  rebuilding?: Promise<void>; // Gemini taking over a changed setting; the next question or change waits for it
  restoring?: Promise<void>;
  titles: Map<string, string>;
  options: ConfigOption[];
  sentContext?: Map<string, string>; // source key -> confirmed coverage/hash already sent in this chat
  sentContextKey?: string; // provider:remoteId that sentContext belongs to
  historyGapReason?: "missing" | "corrupt"; // one-time handoff cleared only after end_turn
  turnAbort?: AbortController; // cancels pre-dispatch waits without aborting shared conversions
  pcAccess: boolean;
  unattended?: boolean; // a scheduled prompt: no PC access, and no web search for Claude
  guide: GuideMode; // fixed for the session: Claude fingerprints its system prompt on resume
  promptStarted?: number; // set until the first reply text, for the timing log
  turnTrace?: TurnTrace; // set only when the current prompt opted into tracing
  saved?: boolean; // a turn finished, so the agent has stored the chat (Codex keeps nothing before that)
  prompted?: boolean; // the agent session may hold history: a prompt was sent to it, or it came from saved history
  messageId?: string; // of the last reply text in this turn
  heldImages?: ContentBlock[]; // pictures Gemini asked for in this turn, which its adapter would only save to a file
}

const LEAN_DISALLOWED_TOOLS = [
  "Bash", "Monitor", "Terminal", "TerminalOutput", "TerminalWrite",
  "Read", "View", "Write", "Edit", "MultiEdit", "NotebookEdit",
  "FileRead", "FileWrite", "FileEdit",
  "WebFetch", "Computer", "Task", "Agent", "RunAgent",
  "Glob", "Grep", "EnterWorktree", "ExitWorktree",
];
// PC access off. `tools` is an allowlist: a newer Claude Code can bring built-in tools the list above does not name
// (scheduling, messaging other sessions). The panel's own browser tools come over MCP and are not affected.
const LEAN_CLAUDE_META = { claudeCode: { options: {
  settingSources: [], strictMcpConfig: true,
  skills: [], plugins: [],
  tools: ["WebSearch"],
  disallowedTools: LEAN_DISALLOWED_TOOLS,
} } };
const NO_WEB_CLAUDE_META = { claudeCode: { options: { ...LEAN_CLAUDE_META.claudeCode.options, tools: [], disallowedTools: [...LEAN_DISALLOWED_TOOLS, "WebSearch"] } } };
// Gemini's own file tools read its settings folder (sign-in files, past chats) without asking, so without PC access only its web
// search stays. It learns the panel's tools from files too, so their descriptions are sent up front.
const leanGeminiMeta = (web: boolean) => ({ antigravity: { enabledTools: web ? ["search_web"] : [], eagerMcpServers: ["aisp_browser"] } });


/**
 * Google's Antigravity CLI (`agy acp`, 1.6.2) ignores enabledTools and disabledTools, and its read_file reads its settings folder
 * without asking. An agent file in the chat's folder is an allowlist it does keep: only the tools named there and the panel's.
 * Without the file the CLI falls back to its usual agent, tools and all, so a chat must not start when it can't be written.
 */
async function lockDownFiles(session: Session): Promise<void> {
  if (!session.adapter.takesAgentFile || session.pcAccess) return;
  const dir = join(session.cwd, ".agents", "agents");
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, `${GEMINI_AGENT}.md`), `---
name: ${GEMINI_AGENT}
description: Answers questions in a browser side panel
tools: [${session.unattended ? "" : "search_web"}]
excludeDefaultComponents: true
mainAgent: true
subagent: false
---
You are the assistant in a browser side panel.
`);
}

/** What a chat without PC access tells its agent to switch off. */
function lockdown(session: Session): { _meta?: Record<string, unknown> } {
  if (session.pcAccess) return session.adapter.takesAgentFile ? { _meta: { antigravity: { eagerMcpServers: ["aisp_browser"] } } } : {};
  if (session.adapter.provider === "gemini") return { _meta: leanGeminiMeta(!session.unattended) };
  return session.adapter.provider === "claude" ? { _meta: session.unattended ? NO_WEB_CLAUDE_META : LEAN_CLAUDE_META } : {};
}

/** Gemini remembers a chat's mode, and one that approves every tool by itself must not come back when the chat opens without PC access. */
async function resetGeminiMode(session: Session, options: SessionConfigOption[] | null | undefined): Promise<SessionConfigOption[] | null | undefined> {
  const mode = session.adapter.provider === "gemini" && !session.pcAccess && options?.find(o => o.category === "mode");
  if (!mode || mode.currentValue === "default") return options;
  return (await session.adapter.connection.agent.request("session/set_config_option", { sessionId: session.remoteId, configId: mode.id, value: "default" })).configOptions;
}

/** Why the agent resumed a chat without its earlier messages, if it did (openai-acp.ts session/resume). */
function historyGap(reply: unknown): "missing" | "corrupt" | undefined {
  const meta = (reply as { _meta?: { historyLost?: unknown; reason?: unknown } | null } | null | undefined)?._meta;
  return meta?.historyLost !== true ? undefined : meta.reason === "corrupt" ? "corrupt" : "missing";
}

function configOptions(session: Session, options: SessionConfigOption[] | null | undefined): ConfigOption[] {
  // Codex's "Mode" is its sandbox preset, and Gemini's can approve every tool by itself: without PC access they are not offered, or the
  // panel's saved choice would lift the lockdown.
  const locked = (session.adapter.provider === "codex" || session.adapter.provider === "gemini") && !session.pcAccess;
  return (options ?? []).filter(o => !(locked && o.category === "mode")).filter(o => o.type === "select").map(o => ({
    id: o.id, name: o.name, ...(o.category != null ? { category: o.category } : {}), currentValue: o.currentValue,
    ...(usesApiAdapter(session.adapter) && typeof o._meta?.image === "boolean" ? { image: o._meta.image } : {}),
    options: o.options.flatMap(value => "options" in value ? value.options : [value]).map(({ value, name }) => ({ value, name })),
  }));
}

// Large attachments arrive ahead of their prompt in pieces (Chrome caps one extension -> helper message at 64 MiB).
export const MAX_ATTACHMENT_BYTES = 100 * 1024 * 1024; // PDFs and text files, as in Gemini in Chrome
const MAX_UPLOAD_PARTS = 16, UPLOAD_TTL_MS = 10 * 60_000;

/** NVIDIA and OpenRouter say it per model (openai-acp.ts), the others once for the agent. */
const takesImages = (session: Session): boolean => session.options.find(o => o.image !== undefined)?.image ?? !!session.adapter.promptCapabilities.image;

function attachmentBlocks(attachments: unknown, session: Session): ContentBlock[] {
  const { adapter } = session;
  if (attachments === undefined) return [];
  if (!Array.isArray(attachments)) throw new Error("Attachments must be an array.");
  if (attachments.length > 10) throw new Error("Attach at most 10 attachments per prompt.");
  return attachments.map(a => {
    if (!a || typeof a !== "object" || typeof a.name !== "string" || typeof a.mimeType !== "string" ||
        (a.kind !== "image" && a.kind !== "file") ||
        (a.kind === "image" ? typeof a.data !== "string" || a.text !== undefined :
          !((typeof a.text === "string" && a.data === undefined) || (typeof a.data === "string" && a.text === undefined)))) {
      throw new Error("Invalid attachment; provide a name, MIME type and text or base64 data.");
    }
    const bytes = typeof a.text === "string" ? Buffer.byteLength(a.text, "utf8") : Buffer.byteLength(a.data, "base64");
    // Large uploaded text was already trimmed to the context budget; images arrive downscaled.
    if (bytes > 20 * 1024 * 1024) throw new Error(`Attachment ${a.name} exceeds 20 MB; attach a smaller file.`);
    if (a.kind === "image") {
      if (!takesImages(session)) throw new Error(`${adapter.provider} does not accept images`);
      // Only openai-acp reads the tag (its opt-in pruning of superseded automatic captures); the CLI adapters get plain images.
      const auto = typeof a.auto === "string" && /^[\w:.-]{1,64}$/.test(a.auto) && usesApiAdapter(adapter) ? a.auto : undefined;
      return { type: "image", mimeType: a.mimeType, data: a.data, ...(auto ? { _meta: { aispAuto: auto } } : {}) };
    }
    if (!adapter.promptCapabilities.embeddedContext) throw new Error(`${adapter.provider} does not accept embedded files`);
    return { type: "resource", resource: {
      uri: `file:///attachments/${encodeURIComponent(a.name)}`, mimeType: a.mimeType,
      ...(typeof a.text === "string" ? { text: a.text } : { blob: a.data }),
    } };
  });
}

// pdfjs signals a locked or unreadable file with its own exception names; turn them into advice the user can act on.
export function pdfReadAdvice(name: string, error: unknown): string | undefined {
  const text = `${(error as Error)?.name ?? ""} ${(error as Error)?.message ?? String(error)}`;
  if (/No password given|Incorrect Password|PasswordException/i.test(text)) return `${name} is password-protected, so its text can't be read here. Paste the part you need, or attach an unprotected copy.`;
  if (/Invalid PDF structure|file is empty|InvalidPDFException/i.test(text)) return `${name} looks damaged or empty, so its text can't be read.`;
  return undefined;
}

export const READ_ONLY_AISP_TOOLS = [
  "get_page_text",
  "find_in_page",
  "get_selection",
  "get_accessibility_tree",
  "list_tabs",
  "search_history",
  "doc_outline",
  "doc_search",
  "doc_read",
  "screenshot",
  "get_page_images",
  "get_page_html",
  "inspect_page",
  "highlight_elements", // draws on the page only; never clicks or types
] as const;

export const ALL_AISP_TOOLS = [
  ...READ_ONLY_AISP_TOOLS,
  "navigate",
  "click",
  "type",
  "scroll",
  "fetch_document",
] as const;

type ToolCallInfo = { title?: string | null; name?: string | null; rawInput?: unknown; _meta?: unknown };

// Only adapter-supplied names count: rawInput is the model's own arguments, and a shell call's title can contain
// arbitrary command text, so neither may grant a permission. Anchored: Claude "mcp__aisp_browser__x", Codex "mcp.aisp_browser.x".
function namesAispTool(toolCall: ToolCallInfo, tools: readonly string[]): boolean {
  const claudeCode = (toolCall._meta as { claudeCode?: { toolName?: unknown; mcpServer?: { name?: unknown } } } | null | undefined)?.claudeCode;
  const prefixed = String.raw`(?:mcp__aisp_browser__|mcp\.aisp_browser\.|(?:mcp_)?aisp_browser(?:[.:] ?|_))`; // Gemini: "aisp_browser_get_page_text", from the Antigravity CLI "mcp_aisp_browser_get_page_text"
  const test = (val: unknown, prefix: string) => typeof val === "string" && tools.some(tool =>
    new RegExp(String.raw`^${prefix}${tool}(?: \(MCP\))?$`, "i").test(val.trim()));
  // A bare name is trusted only from the adapter's name field, never from a display title.
  return test(toolCall.name, `${prefixed}?`) || test(toolCall.title, prefixed) || test(claudeCode?.toolName, prefixed) ||
    (claudeCode?.mcpServer?.name === "aisp_browser" && test(claudeCode?.toolName, ""));
}

export function isAispBrowserToolCall(toolCall: ToolCallInfo): boolean {
  return namesAispTool(toolCall, ALL_AISP_TOOLS);
}

// Which action tool (click, type, scroll, navigate) the adapter says is being called, by its own name for it.
export function aispActionToolOf(toolCall: ToolCallInfo): (typeof ACTION_TOOLS)[number] | undefined {
  return ACTION_TOOLS.find(tool => namesAispTool(toolCall, [tool]));
}

// The adapter's rawInput, cut to the arguments the action tools take (what the Allow card is about).
function actionArgs(raw: unknown): Record<string, unknown> {
  const kinds: Record<string, string> = { ref: "string", text: "string", submit: "boolean", direction: "string", url: "string", tabId: "number", expect: "object" };
  const input = raw && typeof raw === "object" && !Array.isArray(raw) ? raw as Record<string, unknown> : {};
  return Object.fromEntries(Object.entries(input).filter(([k, v]) => k in kinds && typeof v === kinds[k] && (k !== "expect" || (v !== null && !Array.isArray(v)))));
}

export function isReadOnlyAispBrowserToolCall(toolCall: ToolCallInfo): boolean {
  return namesAispTool(toolCall, READ_ONLY_AISP_TOOLS);
}

function validateMessage(value: unknown): asserts value is PanelToHelper {
  if (!value || typeof value !== "object") throw new Error("Panel message must be an object");
  const m = value as Record<string, unknown>;
  const string = (key: string) => typeof m[key] === "string" && (m[key] as string).length > 0;
  let valid = false;
  switch (m.type) {
    case "hello": valid = Number.isInteger(m.version); break;
    case "list_providers": valid = true; break;
    case "sign_in": valid = PROVIDER_IDS.includes(m.provider as ProviderId); break;
    case "new_session": valid = PROVIDER_IDS.includes(m.provider as ProviderId) && (m.unattended === undefined || typeof m.unattended === "boolean"); break;
    case "resume_session": valid = PROVIDER_IDS.includes(m.provider as ProviderId) && string("remoteSessionId"); break;
    case "settings": valid = typeof m.pcAccess === "boolean" && typeof m.autoAllowReadTools === "boolean" && (m.externalMcp === undefined || typeof m.externalMcp === "boolean") && (m.agentMode === undefined || AGENT_MODES.includes(m.agentMode as AgentMode)) && (m.keepReady === undefined || Object.keys(KEEP_READY_MS).includes(m.keepReady as string)) &&
      [m.claudeKey, m.codexKey, m.geminiKey, m.nvidiaKey, m.openrouterKey, m.claudePath, m.codexPath, m.geminiPath].every(v => v === undefined || typeof v === "string"); break;
    case "prompt": valid = string("sessionId") && typeof m.text === "string" && (m.contextTabIds === undefined || (Array.isArray(m.contextTabIds) && m.contextTabIds.every(Number.isSafeInteger))) &&
      (m.instructions === undefined || (typeof m.instructions === "string" && m.instructions.length <= 20_000)); break;
    case "set_config": valid = string("sessionId") && string("optionId") && typeof m.value === "string"; break;
    case "upload_part": valid = string("uploadId") && (m.uploadId as string).length <= 64 && Number.isInteger(m.total) && (m.total as number) >= 1 && (m.total as number) <= MAX_UPLOAD_PARTS &&
      Number.isInteger(m.index) && (m.index as number) >= 0 && (m.index as number) < (m.total as number) && typeof m.data === "string"; break;
    case "cancel": case "close_session": valid = string("sessionId"); break;
    case "prewarm": valid = (m.provider === undefined || PROVIDER_IDS.includes(m.provider as ProviderId)) &&
      (m.sessionId === undefined || string("sessionId")) && (m.provider !== undefined || m.sessionId !== undefined) &&
      (m.contextTabIds === undefined || (Array.isArray(m.contextTabIds) && m.contextTabIds.every(Number.isSafeInteger))); break;
    case "permission_response": valid = string("requestId") && typeof m.allow === "boolean"; break;
    case "tool_result": valid = string("callId") && (m.ok === true || (m.ok === false && typeof m.error === "string")); break;
  }
  if (!valid) throw new Error("Invalid panel message; check its type and required fields.");
  if (m.requestId !== undefined && !string("requestId")) throw new Error("Invalid requestId; expected a nonempty string.");
  if (m.type === "prompt" && m.traceId !== undefined && !isValidTraceId(m.traceId)) {
    throw new Error("Invalid traceId; expected 1-64 characters matching [A-Za-z0-9_-].");
  }
}

// Per turn, after the cached context, so the guide prefix stays the same for every question.
const UI_HELP_NOTE = "This question asks where something is, or how to do something, in an app's or website's interface. Answer docs-first: " +
  "if you can search or fetch the web, look up the product's official documentation or help pages (its own domain) and use any screenshot or page text attached here at the same time. " +
  "Give the steps, then say which come from the official docs (link them) and which you can see on the screen; if they disagree, say so and prefer what is on the screen for this user's version. " +
  "With neither docs nor a screenshot, say the steps are from general knowledge and may differ in their version. Do not turn on or ask for desktop access or screen sharing yourself; the user can attach a screenshot if one would help.\n\n";
const CITATION_INSTRUCTION = 'Cite as [p. N] using the physical page number N from the markers (you may add the printed page after, e.g. "[p. 153] (printed 131)").\n\n';
const NEGATED_COMPARE = /\b(?:do not|don't|dont|without|no need to|avoid|should not|must not)\s+compar(?:e|ing)\b/i;
const COMPARISON_PROMPT = /^\s*(?:please\s+|could you\s+|can you\s+|help me\s+)?compar(?:e|ison)\b|\bcompare\b|\bcomparison\s+(?:of|between|across|table)\b|\bcontrast\s+(?:these|them|both|each|the\s+(?:tabs|pages|sources|docs|documents|pdfs|options|plans|terms|policies))\b|\b(?:side[- ]by[- ]side|differences?\s+between|similarities?\s+and\s+differences?|versus|vs\.?)\b|\bhow\s+(?:do|does|are)\b[^.?!\n]{0,60}\b(?:differ|compare|similar|stack\s+up)\b|\bwhich\s+(?:one|tab|page|option|plan|source|doc|document|policy|offer)\s+is\s+(?:better|best|cheaper|faster|more\s+useful|preferable)\b/i;
const isComparisonTabId = (tabId: number) => Number.isSafeInteger(tabId) && tabId >= 0;
const comparisonLabel = (key: string | undefined, title: string) => key ? `${key} (${JSON.stringify(title)})` : JSON.stringify(title);

export function isComparisonPrompt(text: string): boolean {
  return !NEGATED_COMPARE.test(text) && COMPARISON_PROMPT.test(text);
}

export function trustedComparisonUrl(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined;
  const trimmed = raw.trim();
  if (!trimmed || /[\u0000-\u001f\u007f]/.test(trimmed)) return undefined;
  if (/^https?:\/\/[^/?#]*@/i.test(trimmed)) return undefined;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return undefined;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return undefined;
  if (parsed.username || parsed.password) return undefined;
  return parsed.href;
}

// cite: whether to ask for quotes from web pages. On Low, Gemini then thinks for 5 to 10 s more, so it is not asked; the "Compare open tabs" skill still asks.
function buildComparisonInstruction(webKeys: string[], pdfCount: number, multiPdfRulesHere: boolean, cite: boolean): string {
  const parts = ["Compare in a table. Name tabs by title, not id."];
  if (webKeys.length && cite) {
    parts.push(`Cite web cells as [w-<tabId>: short verbatim phrase] (exact substring, no ellipsis/paraphrase) for ${webKeys.join(", ")}.`);
  }
  if (pdfCount > 0) {
    const pdfHint = pdfCount === 1 ? "[p. N]" : multiPdfRulesHere ? "the multi-PDF rules above" : "the earlier multi-PDF alias rules";
    parts.push(`Keep PDF citations (${pdfHint}).`);
  }
  parts.push("Mark unreadable/omitted sources unavailable, missing facts unstated; do not guess.");
  if (cite || pdfCount > 0) parts.push(`For partial/unchanged ${webKeys.length ? "tabs" : "sources"}, cite only text already shown.`);
  return `${parts.join(" ")}\n\n`;
}
// Right under the question, because the same words in the guide did not help: on Low, Gemini rechecks and pads a simple lookup, which doubles its time.
const GEMINI_LOOKUP_NOTE = "\n\n(If this only asks for facts shown above, or a simple sum from them: give just those, briefly, without rechecking. Otherwise ignore this note and answer in full.)";
// The note alone shortened explanations too (1,200 characters instead of 4,700), so it goes only with a question that looks like a lookup.
// shortcut: English only; a lookup in another language just takes as long as before. Add words when that matters.
const LOOKUP = /\b(?:who|whose|when (?:is|was|does|do|did|will)|where|which|how (?:many|much|long|old|far|large|big|tall|high|often)|dates?|prices?|costs?|names?|titles?|versions?|numbers?|totals?|amounts?|scores?|address|authors?|years?|percentages?)\b/i;
const OPEN_ENDED = /\b(?:why|how (?:do|does|did|is|are|was|were|can|could|should|would|to|come)|explain|describe|summar\w*|differences|differ|similar\w*|pros|cons|means?|meaning|review|critique|write|draft|rewrite|translate|teach|quiz|study|derive|prove|solve|code|debug|fix|best|better|should|recommend\w*|understand|overview|main|key (?:points|ideas|takeaways)|details?|every|all)\b/i;
export const isLookup = (question: string): boolean => question.length <= 500 && LOOKUP.test(question) && !OPEN_ENDED.test(question);
// more: what the agent can do about text that was left out ("get_page_text has the rest", or nothing without tools).
type PageText = { more: string; text: string; passages?: string; title?: string | null; url?: string | null; truncated?: boolean; totalChars?: number };
const safeSlice = (text: string, n: number) => {
  if (n <= 0) return "";
  if (n < text.length) {
    const c = text.charCodeAt(n - 1);
    if (c >= 0xd800 && c <= 0xdbff) n--;
  }
  return text.slice(0, n);
};
/** What replaces the end of a text that does not fit in `cap`: the passages after `head`, its beginning, that the question is about. */
const passagesFor = (text: string, question: string, cap: number, place: (from: number, to: number) => string, head = cap - Math.floor(cap / 4)) => {
  if (text.length <= cap) return "";
  const limit = Math.floor(cap / 4);
  return relevantPassages(text, question, head, limit * 0.9).map(p => `\n[${place(p.from, p.to)}, found for this question:]\n${text.slice(p.from, p.to)}`).join("").slice(0, limit);
};
const formatTab = (tabId: number, page: PageText, text: string) => {
  const isPartial = text.length < page.text.length || Boolean(page.truncated);
  const knownTotal = typeof page.totalChars === "number" && page.totalChars >= page.text.length ? page.totalChars : (!page.truncated ? page.text.length : undefined);
  const more = knownTotal !== undefined && text.length < knownTotal
    ? `\n[Included the first ${text.length} of ${knownTotal} characters; ${page.more}.]`
    : isPartial ? `\n[Truncated; ${page.more}.]` : "";
  return { text: `<page tabId="${tabId}" title=${JSON.stringify(page.title ?? "")} url=${JSON.stringify(page.url ?? "")}>\n${text}${more}${isPartial ? page.passages ?? "" : ""}\n</page>`, isPartial };
};
const fitTabText = (tabId: number, page: PageText, cap: number) => {
  if (formatTab(tabId, page, page.text).text.length <= cap) return page.text;
  let n = Math.max(0, cap - formatTab(tabId, page, "").text.length);
  let text = safeSlice(page.text, n);
  for (let i = 0; i < 4 && text; i++) {
    const over = formatTab(tabId, page, text).text.length - cap;
    if (over <= 0) break;
    n = Math.max(0, text.length - over);
    text = safeSlice(page.text, n);
  }
  return formatTab(tabId, page, text).text.length <= cap ? text : "";
};

export class Helper {
  private deltas = new Map<string, { message: Extract<HelperToPanel, { type: "text_delta" | "thought_delta" }>; bytes: number; timer?: NodeJS.Timeout }>();
  private preparation = new GeminiPreparation();
  private foreground = 0;
  private adapters = new Map<ProviderId, Promise<Adapter>>();
  private sessions = new Map<string, Session>();
  private states = new Map<ProviderId, SignInState>();
  private permissions = new Map<string, { sessionId: string; finish: (allow: boolean) => void }>();
  private bridge?: BrowserBridge;
  private bridgeReady?: Promise<BrowserBridge>;
  private closing = false;
  private lifetime = new AbortController();
  private active = new Map<ProviderId, number>();
  private idleTimers = new Map<Adapter, NodeJS.Timeout>();
  private stopping = new Set<Adapter>();
  private retired = new Set<Adapter>(); // Codex adapters started under the other PC access setting, finishing a running turn
  private runtimePcAccess?: boolean;
  private autoAllowReadTools = true;
  private externalMcp = false;
  private externalMcpQueue = Promise.resolve();
  private agentMode: AgentMode = "guide";
  private keepReadyMs = 0;
  private removals = new Set<Promise<unknown>>();
  private resumingRemotes = new Set<string>();
  // What a closed chat had already sent, by provider:remoteId: reopening it (switching back to its tab) resumes an agent
  // session that still has those pages, so they go as one-line notes instead of again in full.
  private sentByRemote = new Map<string, Map<string, string>>();
  private signIns = new Map<ProviderId, { requestId?: string }>();
  private signInsDone = new Map<ProviderId, number>();

  constructor(private write: (msg: HelperToPanel) => void) {}

  private flushDelta(id: string, ended = false): void {
    const pending = this.deltas.get(id);
    if (!pending) return;
    clearTimeout(pending.timer); pending.timer = undefined;
    if (pending.message.text) this.write({ ...pending.message });
    pending.message.text = ""; pending.bytes = 0;
    if (ended) this.deltas.delete(id);
  }

  private send = (msg: HelperToPanel): void => {
    if (msg.type === "text_delta" || msg.type === "thought_delta") {
      let pending = this.deltas.get(msg.sessionId);
      if (pending && pending.message.type !== msg.type) { this.flushDelta(msg.sessionId, true); pending = undefined; }
      // Lead each consecutive run immediately; only subsequent chunks wait for the window.
      if (!pending) {
        this.write(msg); this.deltas.set(msg.sessionId, { message: { ...msg, text: "" }, bytes: 0 }); return;
      }
      pending.message.text += msg.text; pending.bytes += Buffer.byteLength(msg.text, "utf8");
      if (pending.bytes >= 16 * 1024) this.flushDelta(msg.sessionId);
      else pending.timer ??= setTimeout(() => this.flushDelta(msg.sessionId), 30);
      return;
    }
    if ("sessionId" in msg && msg.sessionId) this.flushDelta(msg.sessionId, true);
    else if (msg.type === "error") for (const id of this.deltas.keys()) this.flushDelta(id, true);
    this.write(msg);
  };

  private browserBridge(): Promise<BrowserBridge> {
    return this.bridgeReady ??= (async () => {
      const { BrowserBridge } = await import("./browser-mcp.js");
      this.lifetime.signal.throwIfAborted();
      const bridge = this.bridge = new BrowserBridge(this.send, id => this.sessions.has(id));
      bridge.askToAct = (id, tool, args) => this.askToAct(id, tool, args);
      bridge.holdImage = (id, image) => {
        const session = this.sessions.get(id);
        if (session?.adapter.provider !== "gemini" || !session.busy) return false;
        (session.heldImages ??= []).push(image);
        return true;
      };
      bridge.mode = this.agentMode;
      try {
        await bridge.start();
        this.lifetime.signal.throwIfAborted();
        return bridge;
      } catch (error) { void bridge.close(); throw error; }
    })();
  }

  private syncExternalMcp(): Promise<void> {
    const next = this.externalMcpQueue.then(async () => {
      if (this.externalMcp && !this.closing) {
        const bridge = await this.browserBridge();
        await bridge.setExternalEnabled(this.externalMcp && !this.closing);
      } else if (this.bridgeReady) {
        const bridge = await this.bridgeReady.catch(() => undefined);
        await bridge?.setExternalEnabled(false);
      }
    });
    this.externalMcpQueue = next.catch(() => {});
    return next;
  }

  async handle(value: unknown): Promise<void> {
    if (this.closing) return;
    this.foreground++; this.preparation.pause();
    let sessionId: string | undefined;
    let provider: ProviderId | undefined;
    let isPrompt = false;
    let turnTrace: TurnTrace | undefined;
    let operation: "new_session" | "resume_session" | "sign_in" | "prewarm" | "close_session" | undefined;
    let operationProvider: ProviderId | undefined;
    let operationSessionId: string | undefined;
    let correlation: { requestId?: string } = {};
    try {
      validateMessage(value);
      isPrompt = value.type === "prompt";
      if (value.type === "new_session" || value.type === "resume_session" || value.type === "sign_in" || value.type === "prewarm" || value.type === "close_session") {
        operation = value.type;
        operationProvider = "provider" in value ? value.provider : undefined;
        operationSessionId = "sessionId" in value ? value.sessionId : undefined;
        if (value.requestId !== undefined) correlation = { requestId: value.requestId };
      }
      if ("sessionId" in value) sessionId = value.sessionId;
      const target = sessionId ?? (value.type === "permission_response" ? this.permissions.get(value.requestId)?.sessionId : undefined);
      provider = value.type === "new_session" || value.type === "sign_in" || value.type === "resume_session" ? value.provider :
        target ? this.sessions.get(target)?.adapter.provider : value.type === "prewarm" ? value.provider : undefined;
      if (provider) this.active.set(provider, (this.active.get(provider) ?? 0) + 1);
      if (value.type === "prompt" && value.traceId !== undefined) {
        turnTrace = {
          id: value.traceId,
          provider: provider ?? "unknown",
          receivedAt: performance.now(),
          firstWordsLogged: false,
          done: false,
        };
        traceTiming(turnTrace.id, "receive", { provider: turnTrace.provider, dtMs: 0 });
      }
      switch (value.type) {
        case "hello": this.send({ type: "hello_ack", version: PROTOCOL_VERSION, helperPath: fileURLToPath(new URL("./index.js", import.meta.url)) }); timing(`helper ready ${Math.round(process.uptime() * 1000)}ms after process start`); break;
        case "list_providers": await this.providers(); break;
        case "settings": {
          this.runtimePcAccess = value.pcAccess;
          void this.adapters.get("codex")?.then(adapter => { if (this.stale(adapter)) this.retire(adapter); }, () => {});
          // These adapters read their key or location only when they start: open chats move to a new one with their next message.
          for (const id of setProviderSetup(value)) {
            this.states.delete(id); // signed in or out was about the old key or sign-in
            for (const { adapter } of this.sessions.values()) if (adapter.provider === id) this.retire(adapter); // at once: a prompt may be right behind
            void this.adapters.get(id)?.then(adapter => this.retire(adapter), () => {});
          }
          this.autoAllowReadTools = value.autoAllowReadTools;
          const keepReadyMs = value.keepReady ? KEEP_READY_MS[value.keepReady] : 0;
          if (keepReadyMs !== this.keepReadyMs) {
            this.keepReadyMs = keepReadyMs;
            // Re-time running adapters: a longer choice cancels their timers, a shorter one sets them.
            for (const pending of this.adapters.values()) void pending.then(adapter => this.scheduleIdle(adapter), () => {});
          }
          this.agentMode = value.agentMode ?? "guide";
          if (this.bridge) this.bridge.mode = this.agentMode;
          this.externalMcp = value.externalMcp ?? false;
          await this.syncExternalMcp();
          break;
        }
        case "new_session": await this.newSession(value.provider, correlation, value.unattended); break;
        case "resume_session": await this.resumeSession(value.provider, value.remoteSessionId, correlation); break;
        case "sign_in": {
          const adapter = await this.adapter(value.provider);
          if (this.signIns.has(value.provider)) throw new Error("Sign-in is already running; finish the vendor sign-in page.");
          this.signIns.set(value.provider, correlation);
          try { await adapter.authenticate(); }
          finally { this.signIns.delete(value.provider); }
          // Claude's existing login can only be confirmed by session/new.
          if (value.provider !== "claude") {
            this.states.set(value.provider, "signed_in");
            this.signInsDone.set(value.provider, (this.signInsDone.get(value.provider) ?? 0) + 1);
          }
          else if (this.states.get("claude") === "signed_out") this.send({ type: "error", ...correlation, message: "Sign in with the installed Claude Code CLI or add an API key in Settings, then start a new session." });
          await this.providers(); break;
        }
        case "prompt": await this.prompt(value, turnTrace); break;
        case "upload_part": this.storeUploadPart(value); break;
        case "set_config": await this.setConfig(value); break;
        case "cancel": {
          const session = this.session(value.sessionId);
          session.cancelled = true;
          session.turnAbort?.abort();
          this.cancelPending(value.sessionId);
          if (!session.suspended) await session.adapter.connection.agent.notify("session/cancel", { sessionId: session.remoteId }); break;
        }
        case "close_session": await this.closeSession(value.sessionId); break;
        case "prewarm": await this.prewarm(value); break;
        case "permission_response": this.permissions.get(value.requestId)?.finish(value.allow); break;
        case "tool_result": {
          const id = this.bridge?.result(value.callId, value.ok, value.ok ? value.result : value.error);
          provider = id ? this.sessions.get(id)?.adapter.provider : undefined;
          if (provider) this.active.set(provider, (this.active.get(provider) ?? 0) + 1);
          break;
        }
      }
    } catch (error) {
      this.send({ type: "error", ...correlation, ...(sessionId ? { sessionId } : {}), message: (error as Error).message || "Adapter failed; start a new session." });
      if (turnTrace && !turnTrace.done) {
        const existing = sessionId ? this.sessions.get(sessionId) : undefined;
        this.finishTurnTrace(turnTrace, existing?.busy && !existing.closing ? "busy" : "error", turnTrace.provider);
      }
      if (isPrompt && sessionId && !this.sessions.has(sessionId)) {
        this.send({ type: "turn_done", sessionId, stopReason: "error", ...(turnTrace ? { traceId: turnTrace.id } : {}) });
      }
    }
    finally {
      if (--this.foreground === 0) this.preparation.resume();
      if (provider) {
        this.active.set(provider, (this.active.get(provider) ?? 1) - 1);
        void this.adapters.get(provider)?.then(adapter => this.scheduleIdle(adapter), () => {});
        for (const adapter of this.retired) this.scheduleIdle(adapter);
      }
      if (operation) this.send({ type: "operation_done", operation, ...correlation,
        ...(operationProvider ? { provider: operationProvider } : {}),
        ...(operationSessionId ? { sessionId: operationSessionId } : {}),
      });
    }
  }

  private async providers(): Promise<void> { this.send({ type: "providers", providers: await providerStatuses(this.states) }); }
  private session(id: string): Session {
    const session = this.sessions.get(id);
    if (!session || session.closing) throw new Error("Session not found or adapter disconnected; start a new session.");
    return session;
  }

  // Codex reads its sandbox and shell settings once, when its adapter starts, and all its chats share that process. So a
  // change of the PC access switch replaces the adapter: open chats move to the new one with their next message, and an
  // answer already running finishes on the old one (permission() refuses its commands once access is off).
  private stale(adapter: Adapter): boolean {
    return this.retired.has(adapter) || adapter.provider === "codex" && this.runtimePcAccess !== undefined && adapter.pcAccess === !this.runtimePcAccess;
  }

  private retire(adapter: Adapter): void {
    if (adapter.connection.signal.aborted) return;
    this.retired.add(adapter);
    this.scheduleIdle(adapter);
  }

  private async adapter(provider: ProviderId): Promise<Adapter> {
    const pending = this.launch(provider), adapter = await pending;
    if (!this.stale(adapter)) return adapter;
    if (this.adapters.get(provider) === pending) this.adapters.delete(provider);
    this.retire(adapter);
    return this.adapter(provider);
  }

  private launch(provider: ProviderId): Promise<Adapter> {
    let pending = this.adapters.get(provider);
    if (!pending) {
      let launched: Adapter | undefined;
      const pcAccess = this.runtimePcAccess;
      pending = import("./acp.js").then(({ Adapter }) => Adapter.launch(provider, {
        update: params => this.update(provider, params),
        permission: params => this.permission(provider, params),
        url: url => {
          const correlation = this.signIns.get(provider);
          if (correlation) this.send({ type: "sign_in_required", provider, ...correlation, url });
        },
        dead: () => {
          if (launched) { clearTimeout(this.idleTimers.get(launched)); this.idleTimers.delete(launched); this.retired.delete(launched); }
          if (this.adapters.get(provider) === pending) { this.adapters.delete(provider); this.states.set(provider, "unknown"); }
          for (const [id, session] of this.sessions) if (session.adapter === launched && !session.suspended) {
            this.cancelPending(id, true); this.sessions.delete(id);
            this.removals.add(rm(session.cwd, { recursive: true, force: true }).catch(() => {})); // close() waits for these
            if (!this.closing && !session.busy) this.send({ type: "error", sessionId: id, message: `${PROVIDER_LABELS[provider]} disconnected; start a new session.` });
          }
        },
      }, this.lifetime.signal, pcAccess)).then(adapter => { launched = adapter; this.scheduleIdle(adapter); return adapter; });
      this.adapters.set(provider, pending);
      void pending.catch(() => { if (this.adapters.get(provider) === pending) this.adapters.delete(provider); });
    }
    return pending;
  }

  private scheduleIdle(adapter: Adapter): void {
    clearTimeout(this.idleTimers.get(adapter)); this.idleTimers.delete(adapter);
    const retired = this.retired.has(adapter);
    const resumable = adapter.capabilities.loadSession || adapter.capabilities.sessionCapabilities?.resume != null;
    const protectedAdapter = () => this.closing || adapter.connection.signal.aborted || adapter.authenticating ||
      (this.active.get(adapter.provider) ?? 0) > 0 ||
      (!retired && !resumable &&
        [...this.sessions.values()].some(s => s.adapter === adapter)) ||
      [...this.sessions.values()].some(s => s.adapter === adapter && s.busy) ||
      [...this.permissions.values()].some(p => this.sessions.get(p.sessionId)?.adapter === adapter);
    const idleMs = retired ? 0 : adapter.idleFixed ? adapter.idleMs : Math.max(adapter.idleMs, this.keepReadyMs);
    if ((!adapter.idleMs && !retired) || idleMs === Infinity || protectedAdapter()) return;
    const timer = setTimeout(() => {
      this.idleTimers.delete(adapter);
      if (protectedAdapter()) return;
      // A chat that cannot be resumed is left to dead(), which tells the user it ended.
      if (resumable) for (const [id, session] of this.sessions) if (session.adapter === adapter) {
        session.suspended = true; this.cancelPending(id);
      }
      if (!retired) this.adapters.delete(adapter.provider); // dead() clears a retired one, unless its replacement is there
      this.stopping.add(adapter);
      void adapter.stopped.then(() => this.stopping.delete(adapter));
      adapter.close();
    }, idleMs);
    timer.unref(); this.idleTimers.set(adapter, timer);
  }

  private mcpServers(id: string, adapter: Adapter): McpServer[] {
    const bridge = this.bridge!, images = !!adapter.promptCapabilities.image;
    return adapter.capabilities.mcpCapabilities?.http ? [bridge.http(id, images)] : [{
      // Codex's own browser plugin shadows a server named "browser".
      name: "aisp_browser", command: process.execPath, args: [fileURLToPath(new URL("./index.js", import.meta.url)), "--mcp"], env: bridge.env(id, images),
    }];
  }

  private contextKey(session: Session): string {
    return `${session.adapter.provider}:${session.remoteId}`;
  }

  private clearDeliveryState(session: Session): void {
    this.sentByRemote.delete(this.contextKey(session));
    session.sentContext = undefined;
    session.sentContextKey = undefined;
  }

  private applyResumeMeta(id: string, session: Session, reply: unknown): void {
    const reason = historyGap(reply);
    if (!reason) return;
    this.clearDeliveryState(session);
    session.saved = false;
    session.historyGapReason = reason;
    this.send({
      type: "error",
      sessionId: id,
      message: reason === "corrupt"
        ? "Earlier chat history could not be read; continuing without earlier turns."
        : "Earlier chat history could not be found; continuing without earlier turns.",
    });
  }

  private suspendStale(session: Session): void {
    if (!session.busy && this.stale(session.adapter)) session.suspended = true;
  }

  private async resume(id: string, session: Session): Promise<void> {
    this.suspendStale(session);
    if (!session.suspended) return;
    if (!session.restoring) session.restoring = (async () => {
      const previous = session.options;
      try {
        if (session.adapter.connection.signal.aborted) await session.adapter.stopped;
        const adapter = await this.adapter(session.adapter.provider);
        if (adapter.provider === "codex") session.pcAccess = adapter.pcAccess;
        const request = {
          sessionId: session.remoteId, cwd: session.cwd, mcpServers: this.mcpServers(id, adapter), ...systemPrompt(adapter, session.guide), ...lockdown(session),
        };
        const previousKey = this.contextKey(session);
        session.adapter = adapter;
        const started = performance.now();
        // A chat that never got a prompt has nothing to resume, and a fresh session starts about twice as fast.
        const reply = !session.prompted ? await this.restart(id, session, request, previous) : await (adapter.capabilities.sessionCapabilities?.resume != null ?
          adapter.connection.agent.request<ResumeSessionResponse>("session/resume", request) :
          adapter.connection.agent.request<LoadSessionResponse>("session/load", request)).catch(error => {
          if (session.saved) throw error;
          return this.restart(id, session, request, previous); // nothing stored yet ("no rollout found"), so nothing to lose
        });
        if (this.closing || session.closing || this.sessions.get(id) !== session) return;
        if (adapter.connection.signal.aborted) throw new Error("Adapter disconnected");
        if (this.contextKey(session) !== previousKey) {
          this.sentByRemote.delete(previousKey);
          session.sentContext = undefined;
          session.sentContextKey = undefined;
        }
        reply.configOptions = await resetGeminiMode(session, reply.configOptions);
        timing(`${adapter.provider} wake suspended session ${since(started)}`);
        session.suspended = false;
        if (usesApiAdapter(adapter)) reply.configOptions = await this.reapplyOptions(session, reply.configOptions, previous); // it forgot them
        if (reply.configOptions != null) session.options = configOptions(session, reply.configOptions);
        if (JSON.stringify(session.options) !== JSON.stringify(previous)) {
          this.send({ type: "session_config", sessionId: id, options: session.options });
        }
        this.applyResumeMeta(id, session, reply);
      } catch (error) {
        if (this.closing || session.closing || this.sessions.get(id) !== session) return;
        session.options = previous;
        throw new Error(`Could not resume the ${PROVIDER_LABELS[session.adapter.provider]} chat: ${(error as Error).message}. Start a new chat.`);
      }
    })().finally(() => { session.restoring = undefined; });
    await session.restoring;
  }

  /** A fresh agent session in place of one that was never stored: same chat, directory and settings. */
  private async restart(id: string, session: Session, request: { sessionId: string; cwd: string; mcpServers: McpServer[] }, previous: ConfigOption[]): Promise<{ configOptions?: SessionConfigOption[] | null }> {
    const { sessionId: _, ...fresh } = request;
    const agent = session.adapter.connection.agent;
    const reply = await agent.request<{ sessionId: string; configOptions?: SessionConfigOption[] | null }>("session/new", fresh);
    if (this.closing || session.closing || this.sessions.get(id) !== session) return { configOptions: reply.configOptions };
    this.clearDeliveryState(session); // the new agent session has seen none of the pages
    session.remoteId = reply.sessionId;
    session.saved = false;
    session.prompted = false;
    session.historyGapReason = undefined;
    const raw = await this.reapplyOptions(session, reply.configOptions, previous);
    timing(`${session.adapter.provider} unsaved chat restarted as a new session`);
    // The panel saves the new remote id for chat history.
    this.send({ type: "session_started", sessionId: id, provider: session.adapter.provider, promptCapabilities: session.adapter.promptCapabilities, remoteSessionId: session.remoteId });
    return { configOptions: raw };
  }

  /** Sets again each option whose value the agent session lost; returns its options after that. */
  private async reapplyOptions(session: Session, raw: SessionConfigOption[] | null | undefined, previous: ConfigOption[]): Promise<SessionConfigOption[] | null | undefined> {
    for (const old of previous) {
      const now = configOptions(session, raw).find(o => o.id === old.id);
      if (now && now.currentValue !== old.currentValue && now.options.some(o => o.value === old.currentValue)) {
        raw = (await session.adapter.connection.agent.request<{ configOptions?: SessionConfigOption[] | null }>("session/set_config_option", { sessionId: session.remoteId, configId: old.id, value: old.currentValue })).configOptions ?? raw;
      }
    }
    return raw;
  }

  private async newSession(provider: ProviderId, correlation: { requestId?: string }, unattended?: boolean): Promise<void> {
    const requested = performance.now();
    const [adapter] = await Promise.all([this.adapter(provider), this.browserBridge()]);
    const id = randomUUID();
    const cwd = await mkdtemp(join(tmpdir(), "ai-side-panel-"));
    const config = await loadConfig();
    const pcAccess = this.runtimePcAccess !== undefined ? this.runtimePcAccess : (config.pcAccess ?? false);
    // The setting may have been switched a moment ago: a run nobody watches starts only when this helper sees it off.
    if (unattended && pcAccess) { await rm(cwd, { recursive: true, force: true }); throw new Error("Scheduled prompts do not run while the AI may use files and commands on this computer."); }
    const session: Session = { adapter, remoteId: "", cwd, busy: false, cancelled: false, suspended: false, titles: new Map(), options: [], pcAccess, unattended, guide: guideMode(config, pcAccess) };
    this.sessions.set(id, session);
    const signInsDone = this.signInsDone.get(provider);
    try {
      await lockDownFiles(session);
      const request: NewSessionRequest = { cwd, mcpServers: this.mcpServers(id, adapter), ...systemPrompt(adapter, session.guide), ...lockdown(session) };
      const started = performance.now();
      const reply = await adapter.connection.agent.request("session/new", request);
      if (this.closing || adapter.connection.signal.aborted) throw new Error("Adapter disconnected; start a new session.");
      timing(`${provider} session/new ${since(started)} (since request ${since(requested)})`);
      session.remoteId = reply.sessionId;
      this.states.set(provider, "signed_in");
      session.options = configOptions(session, await resetGeminiMode(session, reply.configOptions));
      this.send({ type: "session_started", ...correlation, sessionId: id, provider, promptCapabilities: adapter.promptCapabilities, remoteSessionId: session.remoteId, ...(unattended ? { unattended } : {}) });
      this.send({ type: "session_config", sessionId: id, options: session.options });
    } catch (error) {
      this.sessions.delete(id); this.cancelPending(id, true); await rm(cwd, { recursive: true, force: true });
      if ((error as { code?: number }).code === -32000) {
        // A sign-in finished while this request was out: the refusal is out of date, so ask again.
        if (this.signInsDone.get(provider) !== signInsDone) return this.newSession(provider, correlation, unattended);
        this.states.set(provider, "signed_out"); this.send({ type: "sign_in_required", ...correlation, provider });
      } else if (adapter.installedCli && !this.closing && !bundledOnly.has(provider)) {
        // The user's own newer CLI, or Gemini's faster start, does not work here: start the plain way, once.
        bundledOnly.add(provider);
        timing(`${provider} ${provider === "gemini" ? "faster start" : "installed CLI"} failed (${(error as Error).message}); starting the plain way`);
        if (this.adapters.get(provider) !== undefined) this.adapters.delete(provider);
        this.retire(adapter);
        await this.newSession(provider, correlation, unattended);
        if (provider === "gemini") await saveGeminiPlain();
      } else throw error;
    }
  }

  private async resumeSession(provider: ProviderId, remoteSessionId: string, correlation: { requestId?: string }): Promise<void> {
    const key = `${provider}:${remoteSessionId}`;
    if (this.resumingRemotes.has(key)) throw new Error("This chat is already being reopened; wait for it to finish.");
    this.resumingRemotes.add(key);
    let id: string | undefined;
    let createdCwd: string | undefined;
    try {
      const existing = [...this.sessions].find(([, session]) => !session.closing && session.adapter.provider === provider && session.remoteId === remoteSessionId);
      if (existing) {
        const [sessionId, session] = existing;
        session.prompted = true; // reopened from saved history
        await this.resume(sessionId, session);
        if (session.historyGapReason) { await this.closeSession(sessionId); throw new Error("History lost"); }
        if (session.sentContextKey !== this.contextKey(session)) {
          session.sentContext = undefined;
          session.sentContextKey = undefined;
        }
        this.states.set(provider, "signed_in");
        this.send({ type: "session_started", ...correlation, sessionId, provider, promptCapabilities: session.adapter.promptCapabilities, remoteSessionId: session.remoteId });
        this.send({ type: "session_config", sessionId, options: session.options });
        return;
      }
      const [adapter] = await Promise.all([this.adapter(provider), this.browserBridge()]);
      id = randomUUID();
      const cwd = await mkdtemp(join(tmpdir(), "ai-side-panel-"));
      createdCwd = cwd;
      const config = await loadConfig();
      const pcAccess = this.runtimePcAccess !== undefined ? this.runtimePcAccess : (config.pcAccess ?? false);
      const priorSent = this.sentByRemote.get(key);
      const session: Session = {
        adapter,
        remoteId: remoteSessionId,
        cwd,
        busy: false,
        cancelled: false,
        suspended: true,
        titles: new Map(),
        options: [],
        pcAccess,
        guide: guideMode(config, pcAccess),
        saved: true,
        prompted: true,
        sentContext: priorSent ? new Map(priorSent) : undefined,
        sentContextKey: priorSent ? key : undefined,
      };
      this.sessions.set(id, session);
      await lockDownFiles(session);
      const request = {
        sessionId: remoteSessionId, cwd, mcpServers: this.mcpServers(id, adapter), ...systemPrompt(adapter, session.guide), ...lockdown(session),
      };
      const reply = adapter.capabilities.sessionCapabilities?.resume != null
        ? await adapter.connection.agent.request<ResumeSessionResponse>("session/resume", request)
        : await adapter.connection.agent.request<LoadSessionResponse>("session/load", request);
      if (this.closing || adapter.connection.signal.aborted) throw new Error("Adapter disconnected; start a new session.");
      if (session.closing || this.sessions.get(id) !== session) return;
      if (historyGap(reply)) { // the panel still has the messages: failing makes it hand them to a new session
        if (adapter.capabilities.sessionCapabilities?.close != null) await adapter.connection.agent.request("session/close", { sessionId: remoteSessionId }).catch(() => {});
        throw new Error("History lost");
      }
      reply.configOptions = await resetGeminiMode(session, reply.configOptions);
      session.suspended = false;
      this.states.set(provider, "signed_in");
      if (reply.configOptions != null) session.options = configOptions(session, reply.configOptions);
      this.send({ type: "session_started", ...correlation, sessionId: id, provider, promptCapabilities: adapter.promptCapabilities, remoteSessionId });
      this.send({ type: "session_config", sessionId: id, options: session.options });
    } catch {
      const closedByCaller = !!(id && !this.sessions.has(id) && !this.closing);
      if (id) {
        this.sessions.delete(id);
        this.cancelPending(id, true);
      }
      if (createdCwd) {
        await rm(createdCwd, { recursive: true, force: true }).catch(() => {});
      }
      if (!closedByCaller) this.send({ type: "error", ...correlation, message: "could not reopen this chat; start a new one" });
    } finally { this.resumingRemotes.delete(key); }
  }

  private async setConfig(msg: Extract<PanelToHelper, { type: "set_config" }>): Promise<void> {
    const session = this.session(msg.sessionId);
    try {
      await session.rebuilding;
      await this.resume(msg.sessionId, session);
      const option = session.options.find(o => o.id === msg.optionId);
      if (!option) throw new Error("Setting not found; choose an available setting.");
      if (!option.options.some(o => o.value === msg.value)) throw new Error(`Invalid value for ${option.name}; choose one of its available options.`);
      const started = performance.now();
      const reply = await session.adapter.connection.agent.request("session/set_config_option", {
        sessionId: session.remoteId, configId: msg.optionId, value: msg.value,
      });
      session.options = configOptions(session, reply.configOptions);
      timing(`${session.adapter.provider} set ${msg.optionId}=${msg.value} ${since(started)}`);
      if (session.adapter.provider === "gemini") this.rebuild(msg.sessionId, session);
    } catch (error) {
      this.send({ type: "error", sessionId: msg.sessionId, message: `Could not change ${msg.optionId} for ${session.adapter.provider}: ${(error as Error).message}. Choose an available value and try again.` });
    }
    this.send({ type: "session_config", sessionId: msg.sessionId, options: session.options });
  }

  /** Gemini's adapter starts its agent again at the first question after a changed setting, about 2 s. Resuming the chat does that now. */
  private rebuild(id: string, session: Session): void {
    clearTimeout(session.rebuildTimer); // the panel sets the model and the reasoning level one after the other
    session.rebuildTimer = setTimeout(() => {
      const { adapter } = session, started = performance.now();
      if (session.busy || session.suspended || session.closing || this.closing || this.sessions.get(id) !== session || adapter.capabilities.sessionCapabilities?.resume == null) return;
      session.rebuilding = adapter.connection.agent.request<ResumeSessionResponse>("session/resume", {
        sessionId: session.remoteId, cwd: session.cwd, mcpServers: this.mcpServers(id, adapter), ...systemPrompt(adapter, session.guide), ...lockdown(session),
      }).then(reply => {
        const model = (reply as { models?: { currentModelId?: unknown } | null }).models?.currentModelId;
        if (typeof model === "string") void saveGeminiModel(model);
        return resetGeminiMode(session, reply.configOptions);
      })
        .then(() => timing(`gemini ready with the new setting ${since(started)}`), () => { session.suspended = true; }) // the next question opens the chat again, and reports it if that fails too
        .finally(() => { session.rebuilding = undefined; });
    }, 100);
    session.rebuildTimer.unref();
  }

  private async prewarm(msg: Extract<PanelToHelper, { type: "prewarm" }>): Promise<void> {
    const work: Promise<unknown>[] = [];
    if (msg.provider) work.push(this.adapter(msg.provider));
    const session = msg.sessionId ? this.sessions.get(msg.sessionId) : undefined;
    if (msg.sessionId && session && !session.busy) {
      work.push(this.resume(msg.sessionId, session));
      const bridge = await this.browserBridge();
      for (const tabId of new Set(msg.contextTabIds ?? [])) work.push(bridge.tabDocId(msg.sessionId, tabId));
    }
    await Promise.allSettled(work); // failures resurface when the user actually sends
  }

  private async closeSession(id: string): Promise<void> {
    const session = this.sessions.get(id);
    if (!session || session.closing) return;
    session.cancelled = true;
    session.turnAbort?.abort();
    // A running turn keeps the session until the agent answers session/prompt: chunks it already sent arrive first,
    // and prompt()'s finally then removes the session. Otherwise remove it now.
    const draining = session.busy && !session.suspended;
    if (draining) session.closing = true; else this.sessions.delete(id);
    const key = this.contextKey(session);
    if (session.saved && !session.busy && session.sentContext?.size && session.sentContextKey === key) { // a cancelled turn may not be in the agent's history
      this.sentByRemote.delete(key); this.sentByRemote.set(key, new Map(session.sentContext));
      if (this.sentByRemote.size > 50) this.sentByRemote.delete(this.sentByRemote.keys().next().value!);
    } else if (!session.saved) {
      this.sentByRemote.delete(key);
    }
    this.cancelPending(id, true);
    // Without this the agent's process for the chat (Claude: a CLI, ~300 MB) lives until the adapter idles out.
    // Cancel a running turn first: a reopened panel resumes this same agent session, and the old answer must not
    // keep streaming into it.
    if (session.busy && !session.suspended) await session.adapter.connection.agent.notify("session/cancel", { sessionId: session.remoteId }).catch(() => {});
    if (!session.suspended && session.adapter.capabilities.sessionCapabilities?.close != null) {
      await session.adapter.connection.agent.request("session/close", { sessionId: session.remoteId }).catch(() => {});
    }
    if (draining) return; // prompt() sends turn_done and cleans up
    if (session.busy) {
      const stopTrace = session.turnTrace;
      this.finishTurnTrace(stopTrace, "cancelled", session.adapter.provider);
      this.send({ type: "turn_done", sessionId: id, stopReason: "cancelled", ...(stopTrace ? { traceId: stopTrace.id } : {}) });
    }
    await rm(session.cwd, { recursive: true, force: true }).catch(() => {});
  }

  private uploads = new Map<string, { parts: (Buffer | undefined)[]; got: number; bytes: number; timer: NodeJS.Timeout }>();

  private storeUploadPart(m: Extract<PanelToHelper, { type: "upload_part" }>): void {
    let u = this.uploads.get(m.uploadId);
    if (!u) {
      const timer = setTimeout(() => this.uploads.delete(m.uploadId), UPLOAD_TTL_MS); // its prompt never came
      timer.unref();
      this.uploads.set(m.uploadId, u = { parts: new Array(m.total), got: 0, bytes: 0, timer });
    }
    if (u.parts.length !== m.total || u.parts[m.index]) throw new Error("Attachment upload is inconsistent; attach the file again.");
    const part = Buffer.from(m.data, "base64");
    if (u.bytes + part.length > MAX_ATTACHMENT_BYTES) { clearTimeout(u.timer); this.uploads.delete(m.uploadId); throw new Error("Attachment exceeds 100 MB; attach a smaller file."); }
    u.parts[m.index] = part; u.got++; u.bytes += part.length;
  }

  /** The bytes of a fully received upload, removed from the store. */
  private takeUpload(id: string, name: string): Buffer {
    const u = this.uploads.get(id);
    if (!u || u.got !== u.parts.length) throw new Error(`Attachment ${name} did not arrive completely; attach it again.`);
    clearTimeout(u.timer); this.uploads.delete(id);
    return Buffer.concat(u.parts as Buffer[]);
  }

  async preconvertDocument(bytes: Uint8Array, title?: string) {
    return (await this.browserBridge()).getDocEngine().getOrConvert(bytes, title);
  }

  private finishTurnTrace(trace: TurnTrace | undefined, stopReason: string, provider?: ProviderId | "unknown"): void {
    if (!trace || trace.done) return;
    trace.done = true;
    traceTiming(trace.id, "done", {
      provider: provider ?? trace.provider,
      dtMs: performance.now() - trace.receivedAt,
      stopReason,
    });
  }

  private awaitOrCancel<T>(work: Promise<T>, signal: AbortSignal): Promise<T | undefined> {
    if (signal.aborted) { void work.catch(() => {}); return Promise.resolve(undefined); }
    return new Promise((resolve, reject) => {
      const onAbort = () => { void work.catch(() => {}); resolve(undefined); };
      signal.addEventListener("abort", onAbort, { once: true });
      work.then(
        value => { signal.removeEventListener("abort", onAbort); resolve(value); },
        error => { signal.removeEventListener("abort", onAbort); if (signal.aborted) resolve(undefined); else reject(error); },
      );
    });
  }

  private async prompt(msg: Extract<PanelToHelper, { type: "prompt" }>, turnTrace?: TurnTrace): Promise<void> {
    const session = this.session(msg.sessionId);
    if (session.busy) throw new Error("A turn is already running; wait or press Stop.");
    const started = performance.now();
    const traceField = turnTrace ? { traceId: turnTrace.id } : {};
    const turnAbort = new AbortController();
    this.suspendStale(session);
    session.busy = true; session.cancelled = false; session.turnAbort = turnAbort; session.promptStarted = started; session.messageId = undefined; session.turnTrace = turnTrace;
    const finishCancelled = () => {
      this.finishTurnTrace(turnTrace, "cancelled", session.adapter.provider);
      if (this.sessions.get(msg.sessionId) === session) this.send({ type: "turn_done", sessionId: msg.sessionId, stopReason: "cancelled", ...traceField });
    };

    let prompt: ContentBlock[] | undefined;
    try {
      const bridge = await this.browserBridge();
      if (session.cancelled) { finishCancelled(); return; }
      bridge.attachTabs(msg.sessionId, msg.contextTabIds ?? []); // inside try: a failure must not leave the session busy
      bridge.beginTurn(msg.sessionId); // loop detection counts repeats within one turn
      // Uploaded (chunked) attachments become ordinary ones: PDFs keep their bytes, text is trimmed to the context budget.
      const budget = contextBudget(await loadConfig(), session.adapter.provider);
      if (session.cancelled) { finishCancelled(); return; }
      const rawAttachments = Array.isArray(msg.attachments) ? msg.attachments.map((a: any) => {
        if (!a || typeof a !== "object" || typeof a.uploadId !== "string") return a;
        const bytes = this.takeUpload(a.uploadId, String(a.name));
        if (typeof a.mimeType === "string" && a.mimeType.toLowerCase() === "application/pdf") return { kind: "file", name: a.name, mimeType: a.mimeType, bytes };
        if (!a.asText) return { kind: a.kind === "image" ? "image" : "file", name: a.name, mimeType: a.mimeType, data: bytes.toString("base64") };
        const text = bytes.toString("utf8");
        return { kind: "file", name: a.name, mimeType: a.mimeType, text: text.length > budget ? `${safeSlice(text, budget)}\n[Truncated: the first ${budget} of ${text.length} characters of ${a.name}.]` : text };
      }) : msg.attachments;
      const pdfAttachments: any[] = [];
      const otherAttachments: Attachment[] = [];

      if (rawAttachments !== undefined) {
        if (!Array.isArray(rawAttachments)) throw new Error("Attachments must be an array.");
        if (rawAttachments.length > 10) throw new Error("Attach at most 10 attachments per prompt.");
        for (const a of rawAttachments) {
          if (a && typeof a === "object" && typeof a.mimeType === "string" && a.mimeType.toLowerCase() === "application/pdf") {
            pdfAttachments.push(a);
          } else {
            otherAttachments.push(a as Attachment);
          }
        }
      }

      // Start as soon as attachments arrive, overlapping conversion/cache I/O with session resume.
      const pendingDocuments = pdfAttachments.map(async a => {
        let bytes: Uint8Array;
        if (a.bytes instanceof Uint8Array) {
          bytes = a.bytes;
        } else if (typeof a.data === "string") {
          bytes = Buffer.from(a.data, "base64");
        } else if (typeof a.text === "string") {
          bytes = Buffer.from(a.text, "utf8");
        } else {
          throw new Error("Invalid attachment; provide a name, MIME type and text or base64 data.");
        }
        if (bytes.length > MAX_ATTACHMENT_BYTES) throw new Error(`PDF attachment ${a.name} exceeds the 100 MB limit; attach a smaller file.`);
        if (session.cancelled) return undefined;
        const doc = await this.preconvertDocument(bytes, a.name);
        if (session.cancelled) return doc;
        const { metadata } = doc;
        this.send({
          type: "document_ready",
          sessionId: msg.sessionId,
          docId: metadata.docId,
          title: metadata.title,
          pages: metadata.pages,
          source: a.name,
        });
        return doc;
      });
      // PDF tabs get the same context injection as attachments; tabDocId caches per tab and sends document_ready once.
      // Web pages: their text is read in parallel with the PDF check and sent with the prompt, as Gemini in Chrome does.
      // The panel knows each context tab's title/url and the page it is showing, and passes both along.
      const extras = msg as { tabs?: { id?: number; title?: string; url?: string }[]; pdfPage?: number };
      const tabMeta = new Map<number, { title?: string; url?: string }>();
      for (const t of Array.isArray(extras.tabs) ? extras.tabs : []) if (t && typeof t.id === "number") tabMeta.set(t.id, t);
      const nameOf = (tabId: number) => {
        const t = tabMeta.get(tabId), file = t?.url?.split("/").pop();
        let name = file ?? "";
        try { name = decodeURIComponent(name); } catch { /* a stray % in the address: use it as it is */ }
        return t?.title || name || `tab ${tabId}`;
      };
      const unreadablePdfs = new Set<number>();
      const pendingTabs = [...new Set(msg.contextTabIds ?? [])].map(async tabId => {
        const page = this.bridge!.pageText(msg.sessionId, tabId, turnAbort.signal)
          // These models can't ask for what the page hasn't loaded, so the panel scrolls to it for them.
          .then(first => first.incomplete && usesApiAdapter(session.adapter) ? this.bridge!.pageText(msg.sessionId, tabId, turnAbort.signal, undefined, true).catch(() => first) : first)
          .catch(() => undefined);
        try {
          return { tabId, doc: await this.bridge!.getDocEngine().get(await this.bridge!.tabDocId(msg.sessionId, tabId, turnAbort.signal)) };
        } catch (error) {
          if (session.cancelled) return { tabId, doc: undefined, page: undefined };
          // A locked or damaged PDF is named by its tab title and gets plain advice; get_page_text cannot read it, so it keeps no tab hint.
          const advice = pdfReadAdvice(nameOf(tabId), error);
          if (advice) { unreadablePdfs.add(tabId); this.send({ type: "error", sessionId: msg.sessionId, message: advice }); }
          // Not a PDF, closed, or unreachable: the question still goes out; an unread tab keeps the get_page_text hint.
          else if (!/not a PDF/i.test((error as Error).message)) this.send({ type: "error", sessionId: msg.sessionId, message: `Couldn't read ${nameOf(tabId)}: ${(error as Error).message}` });
          return { tabId, doc: undefined, page: await page };
        }
      });
      const prepared = await this.awaitOrCancel(
        Promise.all([Promise.all(pendingDocuments), Promise.all(pendingTabs), Promise.resolve(session.rebuilding).then(() => this.resume(msg.sessionId, session))]),
        turnAbort.signal,
      );
      if (!prepared || session.cancelled) { finishCancelled(); return; }
      const [rawDocs, tabDocuments] = prepared;
      const documents = rawDocs.filter((d): d is NonNullable<typeof d> => d !== undefined);
      // One shared character budget per provider; stage delivery state until session/prompt confirms delivery.
      let remaining = budget;
      const contextKey = this.contextKey(session);
      if (session.sentContextKey !== contextKey) {
        session.sentContext = undefined;
        session.sentContextKey = undefined;
      }
      const sent = session.sentContext ?? new Map<string, string>(), newlySent: [string, string][] = [];
      const hash = (text: string) => createHash("sha1").update(text).digest("hex");
      const chars = (bs: ContentBlock[]) => bs.reduce((n, b) => n + (b.type === "text" ? b.text.length : b.type === "resource" && "text" in b.resource ? b.resource.text.length : 0), 0);
      const blockChars = (bs: ContentBlock[]) => chars(bs) + Math.max(0, bs.length - 1);
      const pdfBlocks: ContentBlock[] = [], notes: string[] = [], cut: string[] = [], omitted: string[] = [];
      // A file and multiple tabs can name the same PDF: spend text/image budget once per document.
      const uniqueDocuments = new Map<string, (typeof documents)[number]>();
      for (const doc of [...documents, ...tabDocuments.flatMap(t => t.doc ? [t.doc] : [])]) {
        if (!uniqueDocuments.has(doc.metadata.docId)) uniqueDocuments.set(doc.metadata.docId, doc);
      }
      // Prepare fixed prompt text so shared-budget shares reflect truthful framed block costs within the total budget.
      // The panel reads the page out of the viewer's #page=N fragment; it is only known after a page jump, not a scroll.
      const pageHint = typeof extras.pdfPage === "number" ? `The user is viewing page ${extras.pdfPage} of this PDF.\n\n` : "";
      const historyGap = session.historyGapReason;
      const handoffNote = historyGap
        ? `Note: Earlier messages from this chat could not be restored (history was ${historyGap === "corrupt" ? "unreadable" : "missing"}), so you are seeing only this turn and the attached context.\n\n`
        : "";
      // Answer styles (e.g. ADHD-friendly): sent once per chat and again only when they change, for every provider alike.
      const style = msg.instructions ?? "", priorStyle = sent.get("style") ?? "";
      const styleNote = style === priorStyle ? "" : style
        ? `<answer-style>\nFollow these instructions for every answer in this chat until told otherwise:\n${style}\n</answer-style>\n\n`
        : "The answer-style instructions given earlier in this chat no longer apply; answer normally.\n\n";
      if (style !== priorStyle) newlySent.push(["style", style]);
      const guide: ContentBlock[] = guided(session.adapter, session.guide) || sent.has("guide") ? [] : [{ type: "text", text: `<panel-guide>\n${GUIDE}\n</panel-guide>` }];
      if (guide.length) newlySent.push(["guide", "sent"]);
      // With several sources to deliver they share the remaining budget by truthful framed block length; a lone source
      // keeps the exact legacy budget. Each source's cap is its share plus whatever earlier sources left unspent.
      const activeDocs = [...uniqueDocuments.values()];
      let pendingCitation = "", pendingCitationValue: string | undefined;
      if (activeDocs.length === 1) {
        if (!sent.has("citation")) {
          pendingCitation = CITATION_INSTRUCTION;
          pendingCitationValue = "sent";
        }
      } else if (activeDocs.length > 1) {
        const multiKey = `multi:${activeDocs.map(d => d.metadata.docId).sort().join(",")}`;
        if (sent.get("citation") !== multiKey) {
          const aliasCounts = new Map<string, number>();
          for (const doc of activeDocs) {
            const id = doc.metadata.docId;
            if (/^[0-9a-f]{64}$/.test(id)) {
              const alias = `d-${id.slice(0, 12)}`;
              aliasCounts.set(alias, (aliasCounts.get(alias) ?? 0) + 1);
            }
          }
          const lines = activeDocs.map(doc => {
            const { docId, title } = doc.metadata;
            if (!/^[0-9a-f]{64}$/.test(docId)) {
              return `- (no citation alias available; name the document title): ${JSON.stringify(title)} (docId=${docId})`;
            }
            const alias = `d-${docId.slice(0, 12)}`;
            if ((aliasCounts.get(alias) ?? 0) > 1) {
              return `- (alias ${alias} collides; do not use it—name the document title): ${JSON.stringify(title)} (docId=${docId})`;
            }
            return `- ${alias}: ${JSON.stringify(title)} (docId=${docId})`;
          });
          const sampleAlias = [...aliasCounts.entries()].find(([, count]) => count === 1)?.[0];
          const example = sampleAlias
            ? `e.g. "[p. 2 | ${sampleAlias}]" (you may add the printed page after, e.g. "[p. 153 | ${sampleAlias}] (printed 131)")`
            : "name the document title instead of using a colliding alias";
          pendingCitation =
            `Multiple PDFs are active in this chat. Do not use bare [p. N] citations (this overrides any generic "[p. N]" instruction in the guide or document blocks). ` +
            `Cite each source using its alias and the physical page number N from the markers, ${example}:\n` +
            `${lines.join("\n")}\n\n`;
          pendingCitationValue = multiKey;
        }
      }
      const toolless = usesApiAdapter(session.adapter);
      const pageMore = toolless ? "the rest is not available, so say so if the answer needs it" : "get_page_text has the rest";
      const unreadNote = (ids: number[]) => !ids.length ? "" : toolless
        ? `The user attached these browser tabs, but their text could not be read, so say so instead of guessing: ${ids.map(nameOf).join(", ")}.\n\n`
        : `The user attached browser tab ids: ${ids.join(", ")}. Read them with the get_page_text tool of the aisp_browser MCP server; these ids are tabs in the user's own browser, which no other browser tool can see.\n\n`;
      const tabStatus = new Map<number, { key: string; digest: string; prior?: string; send: boolean }>();
      const eligible: { id: string; need: number }[] = [];
      let hasDocNote = false;
      // Opt-in: a narrow question about one part of the only PDF ("summarize 7.1") gets just that part. It has its own
      // coverage key, so the whole document still goes out in full when a later question needs it.
      let focus: { docId: string; title: string; range: FocusedRange; key: string } | undefined;
      if (typeof msg.focusQuestion === "string" && activeDocs.length === 1) {
        const { docId, title } = activeDocs[0].metadata;
        const range = sent.get(`doc:${docId}`) === docId ? undefined : selectFocusedRange(activeDocs[0], msg.focusQuestion.slice(0, 2000));
        if (range) focus = { docId, title, range, key: focusCoverageKey(docId, range) };
      }
      const focusNote = (f: NonNullable<typeof focus>) =>
        `Only ${f.range.label} (pages ${f.range.fromPage}–${f.range.toPage}) of the document ${JSON.stringify(f.title)} (docId=${f.docId}) was sent earlier in this chat and has not changed; the rest of the document was not sent (${toolless ? "" : "read other pages with doc_read, or "}say which part is missing).`;
      for (const doc of activeDocs) {
        const { docId, title } = doc.metadata, key = `doc:${docId}`;
        if (sent.get(key) === docId) {
          hasDocNote = true;
          notes.push(`The document ${JSON.stringify(title)} (docId=${docId}) was sent earlier in this chat and has not changed.`);
        } else if (focus?.docId === docId && sent.get(focus.key) === docId) {
          hasDocNote = true;
          notes.push(focusNote(focus));
        } else {
          const focused = focus?.docId === docId ? buildFocusedDocument(doc, focus.range, Infinity) : undefined;
          eligible.push({ id: key, need: focused ? chars(focused) : (buildWholeDocument(doc, Infinity) as { resource: { text: string } }).resource.text.length });
        }
      }
      for (const { tabId, page } of tabDocuments) {
        if (!page?.text) continue;
        const label = `tab ${tabId} (${JSON.stringify(page.title ?? "")}, ${page.url ?? ""})`, key = `tab:${tabId}:${page.url ?? ""}`, digest = hash(page.text);
        const prior = sent.get(key), prefix = `${digest}:part:`;
        const priorPart = prior?.startsWith(prefix) ? Number(prior.slice(prefix.length)) : undefined;
        const canExpand = priorPart !== undefined && Number.isFinite(priorPart) && remaining >= 500 && Math.min(page.text.length, remaining) > priorPart * 1.5; // passages took up to a quarter of it: that alone is no reason to send it again
        const send = !((prior === digest || prior === `${digest}:part` || priorPart !== undefined) && !canExpand);
        tabStatus.set(tabId, { key, digest, prior, send });
        if (send) eligible.push({ id: `tab:${tabId}`, need: formatTab(tabId, { ...page, text: page.text, more: pageMore }, page.text).text.length });
        else {
          const partial = Boolean(page.truncated) || prior !== digest;
          notes.push(partial
            ? `Only the beginning of ${label} was sent earlier in this chat; that beginning has not changed, and the rest was not included (${pageMore}).`
            : `The text of ${label} was sent earlier in this chat and has not changed.`);
        }
      }
      const isComparison = (activeDocs.length + tabDocuments.filter(t => !t.doc).length) >= 2 && isComparisonPrompt(msg.text);
      const comparisonMeta = new Map<number, { key?: string; title: string; url?: string }>();
      const comparisonStatus = new Map<number, ComparisonSource["status"]>();
      const omittedDocIds = new Set<string>();
      const unavailableLabels: string[] = [];
      const omittedLabels: string[] = [];
      let unavailableNote = "", omittedNote = "", comparisonInstruction = "";
      const formatOmittedNote = () => omittedLabels.length ? `Omitted by budget (unavailable; do not cite or guess): ${omittedLabels.join(", ")}.\n\n` : "";
      if (isComparison) {
        for (const { tabId, doc, page } of tabDocuments) {
          if (doc) continue;
          if (unreadablePdfs.has(tabId)) {
            unavailableLabels.push(JSON.stringify(nameOf(tabId)));
            continue;
          }
          const rawUrl = typeof page?.url === "string" && page.url.trim() ? page.url : tabMeta.get(tabId)?.url;
          const url = trustedComparisonUrl(rawUrl);
          const key = url && isComparisonTabId(tabId) ? `w-${tabId}` : undefined;
          const title = (page?.title?.trim() || tabMeta.get(tabId)?.title?.trim() || (url ? new URL(url).hostname : "") || `Tab ${tabId}`).slice(0, 300);
          comparisonMeta.set(tabId, { key, title, url });
          const st = tabStatus.get(tabId);
          if (!page?.text || !st) {
            if (key) comparisonStatus.set(tabId, "unavailable");
            unavailableLabels.push(comparisonLabel(key, title));
          } else if (!st.send) {
            if (key) comparisonStatus.set(tabId, Boolean(page.truncated) || st.prior !== st.digest ? "partial" : "included");
          }
        }
        if (unavailableLabels.length) unavailableNote = `Unavailable (could not read; do not cite or guess): ${unavailableLabels.join(", ")}.\n\n`;
        const candidateWebKeys = tabDocuments.flatMap(t => {
          const meta = comparisonMeta.get(t.tabId);
          const st = tabStatus.get(t.tabId);
          return meta?.key && st ? [meta.key] : [];
        });
        comparisonInstruction = buildComparisonInstruction(candidateWebKeys, activeDocs.length, pendingCitation.length > 0, session.adapter.provider !== "gemini");
      }
      let shares = new Map<string, number>();
      if (eligible.length > 1) {
        const eligibleTabs = tabDocuments.filter(t => tabStatus.get(t.tabId)?.send).map(t => t.tabId);
        const unreadTabs = isComparison ? [] : tabDocuments.filter(t => !t.doc && !unreadablePdfs.has(t.tabId) && !tabStatus.has(t.tabId)).map(t => t.tabId);
        const tabIntro = eligibleTabs.length ? `The text of the user's browser tab${eligibleTabs.length > 1 ? "s" : ""} (id ${eligibleTabs.join(", ")}) is included below; answer from it.\n\n` : "";
        const unreadHint = unreadNote(unreadTabs);
        const overhead = chars(guide) + pendingCitation.length +
          handoffNote.length + styleNote.length + pageHint.length + comparisonInstruction.length + tabIntro.length + unreadHint.length + unavailableNote.length +
          notes.reduce((n, s) => n + s.length + 2, 0) + msg.text.length + guide.length + 1 + eligible.length;
        remaining = Math.max(0, remaining - overhead);
        shares = allocateSourceBudget(eligible, remaining);
      }
      const question = ((msg as { typed?: string }).typed || msg.text).replace(/\n\n\(Attached: [^\n]*\)$/, ""); // without the panel's note about its screenshot
      let slack = 0;
      const recordOmitted = (label: string) => {
        if (!isComparison) return;
        const prev = omittedNote.length;
        omittedLabels.push(label);
        omittedNote = formatOmittedNote();
        const delta = omittedNote.length - prev;
        if (delta > 0) slack = Math.max(0, slack - delta);
      };
      const capOf = (id: string) => Math.min(remaining, (shares.size ? (shares.get(id) ?? 0) : remaining) + slack);
      for (const doc of uniqueDocuments.values()) {
        const { docId, title } = doc.metadata, key = `doc:${docId}`;
        if (sent.get(key) === docId) continue;
        const docFocus = focus?.docId === docId ? focus : undefined;
        if (docFocus && sent.get(docFocus.key) === docId) continue;
        const cap = capOf(key);
        const focused = docFocus ? buildFocusedDocument(doc, docFocus.range, cap) : undefined;
        const whole = focused ? undefined : buildWholeDocument(doc, cap);
        let blocks: ContentBlock[];
        if (focused) blocks = focused;
        else if (whole) blocks = [whole];
        else {
          blocks = buildDocumentContext(doc, msg.text, cap, !toolless);
          const startKey = `docstart:${docId}`, startSent = sent.get(startKey) === docId; // its first part is already in this chat
          const place = (from: number) => `From page ${pageAt(doc.metadata, from)}`, hasText = () => blocks.some(b => b.type === "resource");
          if (startSent) blocks.push({ type: "text", text: `The first part of ${JSON.stringify(title)} was sent earlier in this chat.` });
          // Without tools, an outline alone would leave the model with no text at all; Gemini has them, but each search costs it seconds.
          if (shares.size || toolless || session.adapter.provider === "gemini") {
            // Shared budget: the block must stay inside its cap even with the outline/notes buildDocumentContext appends.
            for (let m = cap, tries = 0; blockChars(blocks) > cap && m > 0 && tries++ < 3;) {
              m = Math.max(0, m - (blockChars(blocks) - cap));
              blocks = buildDocumentContext(doc, msg.text, m, !toolless);
            }
            // No section excerpt (or none that fits): a compact header plus a bounded excerpt of the real text beats an outline alone.
            if (!startSent && (blockChars(blocks) > cap || !hasText())) {
              const note = `\n[Excerpt limit: only the first part of this document is included; ${toolless ? "the user can ask about a page or section by number to include it" : "use doc_read for the rest"}.]`;
              const head = `Document ${JSON.stringify(title)} (docId=${docId}, ${doc.metadata.pages} pages). Cite [p. N].\n`;
              const passages = passagesFor(doc.markdown, question, cap, place);
              const excerpt = safeSlice(doc.markdown, cap - head.length - note.length - passages.length);
              if (!excerpt) { omitted.push(title); omittedDocIds.add(docId); slack += cap; recordOmitted(JSON.stringify(title)); continue; }
              blocks = [{ type: "resource", resource: { uri: `file:///documents/${docId}/${encodeURIComponent(title)}-excerpt.md`, mimeType: "text/markdown", text: head + excerpt + note + passages } }];
              newlySent.push([startKey, docId]);
            }
          }
          if (!hasText()) { // an outline, or a note that the first part was sent: add what this question is about
            const passages = passagesFor(doc.markdown, question, Math.min(cap - blockChars(blocks), 160_000), place, 0);
            if (passages) blocks.push({ type: "resource", resource: { uri: `file:///documents/${docId}/${encodeURIComponent(title)}-passages.md`, mimeType: "text/markdown", text: passages.trimStart() } });
          }
        }
        if (focused) newlySent.push([docFocus!.key, docId]);
        else if (whole) newlySent.push([key, docId]);
        else cut.push(title);
        if (!focused && docFocus) focus = undefined; // the excerpt did not fit: the usual path ran, so no focus notice
        const used = shares.size ? blockChars(blocks) : chars(blocks);
        remaining -= used; slack = Math.max(0, cap - used);
        pdfBlocks.push(...blocks);
      }

      const otherBlocks = attachmentBlocks(otherAttachments, session);
      if (session.cancelled) { finishCancelled(); return; }
      // One image budget per prompt: attached images (e.g. the PDF viewer screenshot) count against it. The viewed page
      // belongs to a PDF tab, not to an attached file.
      const tabDocIds = new Set(tabDocuments.flatMap(t => t.doc ? [t.doc.metadata.docId] : []));
      const viewedPage = typeof extras.pdfPage === "number" ? extras.pdfPage : undefined;
      const pageImageBlocks = await this.awaitOrCancel(
        buildPageImageBlocks([...uniqueDocuments.values()].map(doc => ({ doc, page: tabDocIds.has(doc.metadata.docId) ? viewedPage : undefined })),
          msg.text, takesImages(session), MAX_PAGE_IMAGES - otherBlocks.filter(b => b.type === "image").length),
        turnAbort.signal,
      );
      if (!pageImageBlocks || session.cancelled) { finishCancelled(); return; }
      pdfBlocks.push(...pageImageBlocks);

      const hasDoc = pdfBlocks.length > 0 || hasDocNote;
      const citationInstruction = hasDoc ? pendingCitation : "";
      if (hasDoc && pendingCitationValue) newlySent.push(["citation", pendingCitationValue]);

      const pageBlocks: ContentBlock[] = [], included: number[] = [], handled = new Set<number>();
      for (const { tabId, page } of tabDocuments) {
        const status = tabStatus.get(tabId);
        if (!page?.text || !status) continue;
        const place = (from: number, to: number) => `Characters ${from} to ${to} of the page`;
        if (!status.send) {
          handled.add(tabId);
          const part = Number(status.prior?.split(":part:")[1]); // only its beginning is in the chat: add what this question is about
          const passages = part ? passagesFor(page.text, question, Math.min(remaining, 160_000), place, part) : "";
          if (passages) { remaining -= passages.length; pageBlocks.push({ type: "text", text: `<page tabId="${tabId}">${passages}\n</page>` }); }
          continue;
        }
        const cap = capOf(`tab:${tabId}`), passages = passagesFor(page.text, question, cap, place);
        const text = !shares.size
          ? safeSlice(page.text, cap - passages.length)
          : fitTabText(tabId, { ...page, text: page.text, more: pageMore, passages }, cap);
        if ((!shares.size && cap < 500 && page.text.length > cap) || !text) {
          omitted.push(page.title || page.url || `Tab ${tabId}`);
          slack += cap;
          if (isComparison) {
            const meta = comparisonMeta.get(tabId);
            if (meta?.key) comparisonStatus.set(tabId, "unavailable");
            recordOmitted(comparisonLabel(meta?.key, meta?.title ?? (page.title || `Tab ${tabId}`)));
          }
          continue;
        }
        const { text: rendered, isPartial } = formatTab(tabId, { ...page, text: page.text, more: pageMore, passages }, text);
        if (isPartial) cut.push(page.title || page.url || `Tab ${tabId}`);
        if (isComparison && comparisonMeta.get(tabId)?.key) comparisonStatus.set(tabId, isPartial ? "partial" : "included");
        included.push(tabId); handled.add(tabId); newlySent.push([status.key, isPartial ? `${status.digest}:part:${text.length}` : status.digest]);
        const block: ContentBlock = { type: "text", text: rendered };
        const spent = shares.size ? rendered.length : text.length + passages.length;
        remaining -= spent; slack = Math.max(0, cap - spent);
        pageBlocks.push(block);
      }
      if (isComparison && omittedLabels.length) {
        const citableWebKeys = tabDocuments.flatMap(t => {
          const meta = comparisonMeta.get(t.tabId);
          const status = comparisonStatus.get(t.tabId);
          return meta?.key && (status === "included" || status === "partial") ? [meta.key] : [];
        });
        const remainingPdfCount = activeDocs.filter(d => !omittedDocIds.has(d.metadata.docId)).length;
        comparisonInstruction = buildComparisonInstruction(citableWebKeys, remainingPdfCount > 0 ? activeDocs.length : 0, pendingCitation.length > 0, session.adapter.provider !== "gemini");
      }
      let comparisonSources: Record<string, ComparisonSource> | undefined;
      if (isComparison) {
        const sources: Record<string, ComparisonSource> = {};
        for (const { tabId } of tabDocuments) {
          const meta = comparisonMeta.get(tabId);
          const status = comparisonStatus.get(tabId);
          if (!meta?.key || !meta.url || !status) continue;
          sources[meta.key] = { title: meta.title, url: meta.url, status };
        }
        if (Object.keys(sources).length) comparisonSources = sources;
      }
      const pageTabIds = isComparison ? [] : tabDocuments.filter(t => !t.doc && !unreadablePdfs.has(t.tabId) && !handled.has(t.tabId)).map(t => t.tabId);
      const context = handoffNote + styleNote + pageHint + comparisonInstruction + (included.length ? `The text of the user's browser tab${included.length > 1 ? "s" : ""} (id ${included.join(", ")}) is included below; answer from it.\n\n` : "") +
        unreadNote(pageTabIds) +
        unavailableNote + omittedNote +
        notes.map(n => n + "\n\n").join("") + (msg.uiHelp === true ? UI_HELP_NOTE : "");
      // Large context goes first and the question last, so the provider can cache the prefix.
      const large = pageBlocks.length > 0 || pdfBlocks.length > 0;
      const ask = msg.text + (session.adapter.provider === "gemini" && session.guide !== "off" && !style && (documents.length || tabDocuments.length) && isLookup(question) ? GEMINI_LOOKUP_NOTE : "");
      prompt = large ? [...guide, { type: "text", text: citationInstruction + context }, ...pageBlocks, ...pdfBlocks, ...otherBlocks, { type: "text", text: ask }]
        : [...guide, { type: "text", text: citationInstruction + context + ask }, ...otherBlocks];
      // shortcut: the budget counts characters, so text in other scripts (2 or 3 bytes each) can still pass Gemini's limit and lose
      // its end; the question goes first too, so it is never what is lost. Count bytes in the budget if that end is missed.
      if (session.adapter.provider === "gemini" && prompt.reduce((n, b) => n + Buffer.byteLength(b.type === "text" ? b.text : b.type === "resource" && "text" in b.resource ? b.resource.text : ""), 0) > GEMINI_MESSAGE_BYTES)
        prompt.unshift({ type: "text", text: `The user's question (the pages and files follow; the end of this message may be cut off): ${msg.text}\n\n` });
      // A Stop during the awaits above reached the agent before this prompt existed, so the agent would ignore it.
      if (session.cancelled) { finishCancelled(); return; }
      if (cut.length || omitted.length) this.send({ type: "context_trimmed", sessionId: msg.sessionId, cut, omitted }); // the model is told in the prompt; the user is told here
      if (focus) this.send({ type: "context_focus", sessionId: msg.sessionId, title: focus.title, label: focus.range.label, fromPage: focus.range.fromPage, toPage: focus.range.toPage });
      if (comparisonSources) this.send({ type: "comparison_sources", sessionId: msg.sessionId, sources: comparisonSources });
      timing(`${session.adapter.provider} prompt prepared ${since(started)}`);
      if (turnTrace) {
        traceTiming(turnTrace.id, "context_prepared", { provider: session.adapter.provider, dtMs: performance.now() - turnTrace.receivedAt });
        traceTiming(turnTrace.id, "provider_request", { provider: session.adapter.provider, dtMs: performance.now() - turnTrace.receivedAt });
      }
      session.prompted = true;
      session.heldImages = [];
      let result = await session.adapter.connection.agent.request("session/prompt", { sessionId: session.remoteId, prompt });
      while (session.heldImages.length && result.stopReason === "end_turn" && !session.cancelled && !session.closing) {
        this.send({ type: "text_delta", sessionId: msg.sessionId, text: "\n\n" });
        const pictures = session.heldImages.splice(0);
        result = await session.adapter.connection.agent.request("session/prompt", { sessionId: session.remoteId,
          prompt: [...pictures, { type: "text", text: `${pictures.length > 1 ? "These are the pictures" : "This is the picture"} you just asked for${pictures.length > 1 ? ", in that order" : ""}. Go on with the user's last request.` }] });
      }
      if (this.states.get(session.adapter.provider) === "signed_out") { this.states.set(session.adapter.provider, "signed_in"); await this.providers(); }
      const confirmed = result.stopReason === "end_turn" && !session.closing;
      if (confirmed && this.contextKey(session) === contextKey) {
        const committed = session.sentContext && session.sentContextKey === contextKey ? session.sentContext : new Map<string, string>();
        for (const [key, value] of newlySent) committed.set(key, value);
        session.sentContext = committed;
        session.sentContextKey = contextKey;
        session.saved = true;
        if (historyGap && session.historyGapReason === historyGap) session.historyGapReason = undefined;
      }
      timing(`${session.adapter.provider} turn done ${since(started)}`);
      if ((result as { _meta?: unknown })._meta) {
        process.stderr.write(`[prompt_meta] ${JSON.stringify((result as { _meta?: unknown })._meta)}\n`);
      }
      const stopReason = result.stopReason === "cancelled" || session.closing ? "cancelled" : result.stopReason === "max_tokens" ? "max_tokens" : "end_turn";
      this.finishTurnTrace(turnTrace, stopReason, session.adapter.provider);
      this.send({ type: "turn_done", sessionId: msg.sessionId, stopReason, ...traceField });
    } catch (error) {
      const { provider } = session.adapter, label = PROVIDER_LABELS[provider];
      // The sign-in ran out after the chat had started. The API providers use this code for every failure, so not theirs.
      const signedOut = prompt && !usesApiAdapter(session.adapter) && (error as { code?: number }).code === -32000 && /auth|log ?in|sign.?in/i.test((error as Error).message);
      if (signedOut) {
        this.states.set(provider, "signed_out");
        if (provider === "claude") { // it signs in outside this process, so the next message starts a new one
          this.adapters.delete(provider);
          this.retire(session.adapter);
        }
        await this.providers(); // shows the sign-in bar
      }
      this.send({ type: "error", sessionId: msg.sessionId, message: signedOut
        ? ownKey(provider) ? `${label} did not accept your API key. Check it in Settings, then send your message again.` : `${label} is signed out. ${provider === "claude" ? "Sign in with the installed Claude Code CLI or add an API key in Settings" : "Press Sign in"}, then send your message again.`
        : prompt ? `${label} prompt failed: ${(error as Error).message}. Start a new session if it disconnected.` : (error as Error).message });
      if (!turnTrace?.done) {
        this.finishTurnTrace(turnTrace, "error", session.adapter.provider);
        this.send({ type: "turn_done", sessionId: msg.sessionId, stopReason: "error", ...traceField });
      }
    } finally {
      session.busy = false; session.turnAbort = undefined; session.promptStarted = undefined;
      if (session.turnTrace === turnTrace) session.turnTrace = undefined;
      this.cancelPending(msg.sessionId);
      // Its adapter stopped during this turn, when dead() above stayed silent. The panel reopens the chat on these words.
      if (!this.closing && !session.closing && this.sessions.get(msg.sessionId) !== session) this.send({ type: "error", sessionId: msg.sessionId, message: `${PROVIDER_LABELS[session.adapter.provider]} disconnected; start a new session.` });
      if (session.closing) { this.sessions.delete(msg.sessionId); await rm(session.cwd, { recursive: true, force: true }).catch(() => {}); }
    }
  }

  private findSession(provider: ProviderId, remoteId: string): [string, Session] | undefined {
    return [...this.sessions].find(([, s]) => s.adapter.provider === provider && s.remoteId === remoteId);
  }

  private update(provider: ProviderId, params: SessionNotification): void {
    const found = this.findSession(provider, params.sessionId);
    if (!found) return;
    const [sessionId, session] = found;
    const u = params.update;
    // session/load replays history already shown by the panel.
    if (session.suspended) {
      if (u.sessionUpdate === "config_option_update") session.options = configOptions(session, u.configOptions);
      return;
    }
    if ((u.sessionUpdate === "agent_message_chunk" || u.sessionUpdate === "agent_thought_chunk") && u.content.type === "text") {
      if (session.promptStarted !== undefined && u.sessionUpdate === "agent_message_chunk") {
        timing(`${provider} first words ${since(session.promptStarted)}`); session.promptStarted = undefined;
      }
      if (session.turnTrace && !session.turnTrace.firstWordsLogged && !session.turnTrace.done && u.sessionUpdate === "agent_message_chunk" && u.content.text.trim().length > 0) {
        session.turnTrace.firstWordsLogged = true;
        traceTiming(session.turnTrace.id, "first_words", { provider, dtMs: performance.now() - session.turnTrace.receivedAt });
      }
      let text = u.content.text;
      if (session.cancelled && text.trim() === "The request was cancelled by the client.") return; // Gemini writes this into the answer after Stop
      if (session.heldImages?.length && u.sessionUpdate === "agent_message_chunk") return; // "Waiting for the screenshot.": the answer goes on once the picture is sent
      if (u.sessionUpdate === "agent_message_chunk" && u.messageId) {
        // A second message in one turn (Codex sends a progress note, then the answer) starts a new paragraph instead of running on.
        if (session.messageId && session.messageId !== u.messageId) text = "\n\n" + text;
        session.messageId = u.messageId;
      }
      this.send({ type: u.sessionUpdate === "agent_message_chunk" ? "text_delta" : "thought_delta", sessionId, text });
    } else if (u.sessionUpdate === "usage_update") {
      const { used, size } = u;
      if (Number.isFinite(used) && used >= 0 && Number.isFinite(size) && size > 0) {
        this.send({ type: "context_usage", sessionId, used, size });
      }
    } else if (u.sessionUpdate === "config_option_update") {
      session.options = configOptions(session, u.configOptions);
      this.send({ type: "session_config", sessionId, options: session.options });
    } else if (u.sessionUpdate === "tool_call" || u.sessionUpdate === "tool_call_update") {
      const title = u.title ?? session.titles.get(u.toolCallId) ?? "Browser tool";
      session.titles.set(u.toolCallId, title);
      this.send({ type: "tool_status", sessionId, callId: u.toolCallId, title, status: u.status === "completed" ? "done" : u.status === "failed" ? "failed" : "running" });
    }
  }

  private async permission(provider: ProviderId, params: RequestPermissionRequest): Promise<RequestPermissionResponse> {
    const found = this.findSession(provider, params.sessionId);
    if (!found || found[1].cancelled) return { outcome: { outcome: "cancelled" } };
    const [sessionId, session] = found;
    // codex-acp asks to approve a Codex MCP call with only the id of the tool_call it announced: name it from that announcement.
    const toolCall = { ...params.toolCall, title: params.toolCall.title ?? session.titles.get(params.toolCall.toolCallId) };
    // With leanGeminiMeta Gemini names a tool only in its question. Its own tools are off then, so this can't be a command in disguise.
    const asked = provider === "gemini" && !session.pcAccess && /^Run (\w+)\?$/.exec(toolCall.title ?? "")?.[1];
    if (asked === "search_web" && !session.unattended) { // as Claude's web search, which needs no Allow either
      const allow = params.options.find(o => o.kind === "allow_once");
      if (allow) return { outcome: { outcome: "selected", optionId: allow.optionId } };
    }
    if (asked) toolCall.title = `aisp_browser_${asked}`;
    const pcAccess = session.pcAccess && !this.stale(session.adapter); // switched off during this answer
    if (!pcAccess && !isAispBrowserToolCall(toolCall)) {
      const reject = params.options.find(o => o.kind === "reject_once") ?? params.options.find(o => o.kind === "reject_always");
      return reject ? { outcome: { outcome: "selected", optionId: reject.optionId } } : { outcome: { outcome: "cancelled" } };
    }
    if (this.autoAllowReadTools && isReadOnlyAispBrowserToolCall(toolCall)) {
      const allow = params.options.find(o => o.kind === "allow_once") ?? params.options.find(o => o.kind === "allow_always");
      if (allow) return { outcome: { outcome: "selected", optionId: allow.optionId } };
    }
    // Acting on pages. Dry run changes nothing, so it needs no Allow; act asks every time, never "always".
    const action = aispActionToolOf(toolCall);
    let card: { title: string; detail?: string; risk?: "low" | "irreversible" } = { title: toolCall.title ?? "Allow agent tool?" };
    let granted: Record<string, unknown> | undefined;
    if (action && (this.agentMode === "dryrun" || (this.agentMode === "act" && action === "scroll"))) {
      const allow = params.options.find(o => o.kind === "allow_once");
      if (allow) return { outcome: { outcome: "selected", optionId: allow.optionId } };
    } else if (action && this.agentMode === "act") {
      const args = actionArgs(toolCall.rawInput);
      const known = action === "navigate" ? "url" in args : "ref" in args;
      if (known) {
        const info = await (await this.browserBridge()).describeAction(sessionId, action, args);
        const reject = params.options.find(o => o.kind === "reject_once") ?? params.options.find(o => o.kind === "reject_always");
        // The extension would refuse this action whatever the user says (secret field, browser page, stale ref): don't ask.
        if (info.refusal) return reject ? { outcome: { outcome: "selected", optionId: reject.optionId } } : { outcome: { outcome: "cancelled" } };
        card = { title: info.summary, risk: info.risk, ...(info.reason ? { detail: info.reason } : {}) };
        granted = args;
      } else card = { title: `Allow the AI to ${action} on a page?`, detail: "This adapter did not say what it wants to act on, so it cannot be shown. Treat it as an action that can't be undone.", risk: "irreversible" };
    }
    const allow = await this.showCard(sessionId, card);
    const option = params.options.find(o => o.kind === "allow_once") ?? params.options.find(o => o.kind === "allow_always");
    if (allow && option && action) this.bridge?.grant(sessionId, action, granted);
    return { outcome: allow && option ? { outcome: "selected", optionId: option.optionId } : { outcome: "cancelled" } };
  }

  private showCard(sessionId: string, card: { title: string; detail?: string; risk?: "low" | "irreversible" }): Promise<boolean> {
    const requestId = randomUUID();
    return new Promise(resolve => {
      this.permissions.set(requestId, { sessionId, finish: allow => { this.permissions.delete(requestId); resolve(allow); } });
      this.send({ type: "permission_request", sessionId, requestId, ...card });
    });
  }

  // The bridge asks here when the agent acts without having asked (Claude's auto mode).
  private async askToAct(sessionId: string, tool: string, args: Record<string, unknown>): Promise<boolean> {
    const info = await this.bridge!.describeAction(sessionId, tool, args);
    if (info.refusal) throw new Error(info.refusal);
    const session = this.sessions.get(sessionId);
    if (!session || session.cancelled) return false;
    return this.showCard(sessionId, { title: info.summary, risk: info.risk, ...(info.reason ? { detail: info.reason } : {}) });
  }

  // ended: the session is gone (not just a turn), so the bridge also forgets which documents it announced.
  private cancelPending(id: string, ended = false): void {
    this.flushDelta(id, true);
    for (const permission of this.permissions.values()) if (permission.sessionId === id) permission.finish(false);
    this.bridge?.cancelSession(id, ended);
  }

  async close(): Promise<void> {
    if (this.closing) return;
    this.closing = true;
    for (const id of this.deltas.keys()) this.flushDelta(id, true);
    this.preparation.close();
    // Abort callbacks can remove adapters before the first awaited operation.
    const adapters = [...this.adapters.values(), ...this.retired];
    for (const timer of this.idleTimers.values()) clearTimeout(timer);
    this.idleTimers.clear();
    this.lifetime.abort();
    await this.externalMcpQueue;
    await this.bridgeReady?.catch(() => {});
    await this.bridge?.close();
    for (const permission of this.permissions.values()) permission.finish(false);
    await Promise.all(adapters.map(async adapter => {
      try { const a = await adapter; a.close(); await a.stopped; } catch { /* failed launch already stops its child */ }
    }));
    await Promise.all([...this.stopping].map(adapter => adapter.stopped));
    for (const id of this.deltas.keys()) this.flushDelta(id, true);
    await Promise.all([...this.sessions.values()].map(s => rm(s.cwd, { recursive: true, force: true }).catch(() => {})));
    await Promise.all(this.removals);
  }
}
