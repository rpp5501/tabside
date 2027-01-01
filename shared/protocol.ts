// Contract between side panel, helper and browser tools. Read-only for workers.
// Transport: native messaging, one JSON object per frame (see helper/src/nm.ts).

export const HOST_NAME = "com.aisidepanel.helper";
export const PROTOCOL_VERSION = 1;

export type ProviderId = "claude" | "codex" | "gemini" | "nvidia" | "openrouter";

/** How long the helper keeps an idle AI process, as chosen in Options. */
export type KeepReady = "1m" | "15m" | "always";

// How far the AI may go in the user's tabs (Options > "What the AI may do"). guide is the default.
//   read: read tools only. guide: read tools and highlight_elements. dryrun: also the action tools, which only mark what they would do.
//   act: the action tools really run, each behind an Allow card.
export type AgentMode = "read" | "guide" | "dryrun" | "act";
export const AGENT_MODES: AgentMode[] = ["read", "guide", "dryrun", "act"];

// What the user entered under Options > AI providers. It wins over the environment and config.json.
// The first three are optional: without one, that AI uses the sign-in of its own program.
export interface ProviderSetup { claudeKey?: string; codexKey?: string; geminiKey?: string; nvidiaKey?: string; openrouterKey?: string; claudePath?: string; codexPath?: string; geminiPath?: string }

export type SignInState = "signed_in" | "signed_out" | "unknown";

export interface ProviderStatus {
  id: ProviderId;
  installed: boolean; // the provider's adapter (bundled, configured, or run by the API key) can be started
  signIn: SignInState;
  path?: string; // Gemini's program location in use, for the Options page
}

// A setting the agent exposes (ACP session configOptions): model, reasoning effort, mode, ...
// Rendered generically by the panel; values come from the agent, never hard-coded.
export interface ConfigOption {
  id: string; // e.g. "model", "reasoning_effort" (Codex), "effort" (Claude), "mode"
  name: string;
  category?: string; // ACP category, e.g. "model" | "thought_level" | "mode"
  currentValue: string;
  image?: boolean; // on NVIDIA's and OpenRouter's model: whether the chosen one takes pictures (else promptCapabilities says it)
  options: { value: string; name: string }[];
}

// What the agent accepts in a prompt besides text (ACP promptCapabilities).
export interface PromptCapabilities { image: boolean; audio: boolean; embeddedContext: boolean }

// A file the user attached. data is base64 (no data: prefix). Text-like files may send text instead.
export type Attachment =
  // auto: an automatic capture of a view (e.g. "tab:12"), not a user upload; an opaque key the helper passes on as _meta.aispAuto.
  | { kind: "image"; name: string; mimeType: string; data: string; auto?: string }
  | { kind: "file"; name: string; mimeType: string; text: string }
  | { kind: "file"; name: string; mimeType: string; data: string }
  // A large file sent ahead in upload_part messages (Chrome caps one native message at 64 MiB); asText: decode as UTF-8 text.
  | { kind: "file"; name: string; mimeType: string; uploadId: string; asText?: boolean };

// ---- panel -> helper ----
export type PanelToHelper =
  | { type: "hello"; version: number }
  | { type: "list_providers" }
  | { type: "sign_in"; provider: ProviderId; requestId?: string } // run the vendor's own sign-in flow (e.g. Gemini oauth-personal)
  | { type: "new_session"; provider: ProviderId; unattended?: boolean; requestId?: string } // unattended: a scheduled prompt nobody watches. Refused with PC access on; Claude gets no WebSearch (the other adapters have no per-chat switch)
  | { type: "resume_session"; provider: ProviderId; remoteSessionId: string; requestId?: string } // reopen a saved chat (ACP session/resume or session/load)
  | { type: "settings"; pcAccess: boolean; autoAllowReadTools: boolean; externalMcp?: boolean; agentMode?: AgentMode; keepReady?: KeepReady } & ProviderSetup // from the Options page; sent after hello and on change
  | { type: "prompt"; sessionId: string; text: string; contextTabIds?: number[]; attachments?: Attachment[]; instructions?: string; traceId?: string; focusQuestion?: string; uiHelp?: boolean } // instructions: answer styles on for this chat ("" = turned off); traceId: optional opaque per-turn trace ID unless panel tracing is turned off; focusQuestion: opt-in (Options), the user's own words, read to send only the asked section of a PDF for a narrow question (text also carries notes the panel adds); uiHelp: the question asks where/how something is done in an app's interface
  | { type: "upload_part"; uploadId: string; index: number; total: number; data: string } // base64 piece of a large attachment, sent before its prompt
  | { type: "set_config"; sessionId: string; optionId: string; value: string } // change model / effort / mode
  | { type: "cancel"; sessionId: string } // Stop button: abort the current turn
  | { type: "close_session"; sessionId: string; requestId?: string } // chat left (new chat / switch / history): free the agent's session
  // User is about to act (typing, hovering a provider): launch the provider's adapter, wake a suspended session, prepare PDF tabs.
  | { type: "prewarm"; provider?: ProviderId; sessionId?: string; contextTabIds?: number[]; requestId?: string }
  | { type: "permission_response"; requestId: string; allow: boolean }
  | { type: "tool_result"; callId: string; ok: true; result: unknown }
  | { type: "tool_result"; callId: string; ok: false; error: string };

export type ComparisonSourceStatus = "included" | "partial" | "unavailable";
export interface ComparisonSource {
  title: string;
  url: string;
  status: ComparisonSourceStatus;
}

// ---- helper -> panel ----
export type HelperToPanel =
  | { type: "hello_ack"; version: number; helperPath?: string }
  | { type: "providers"; providers: ProviderStatus[] }
  | { type: "operation_done"; requestId?: string; provider?: ProviderId; sessionId?: string; operation: "new_session" | "resume_session" | "sign_in" | "prewarm" | "close_session" }
  | { type: "sign_in_required"; provider: ProviderId; requestId?: string; url?: string } // url: vendor sign-in page the panel opens in a tab
  | { type: "session_started"; sessionId: string; provider: ProviderId; requestId?: string; promptCapabilities: PromptCapabilities; remoteSessionId: string; unattended?: true; replaced?: true } // remoteSessionId: the agent's id, saved by the panel for chat history; unattended: the limits asked for in new_session are in place (an older helper never says so); replaced: added by background.js when an open chat got a new agent session
  | { type: "document_ready"; sessionId: string; docId: string; title: string; pages: number; source: string } // a PDF (tab or attachment) was converted to Markdown and indexed
  | { type: "context_trimmed"; sessionId: string; cut: string[]; omitted: string[] } // titles of tabs/PDFs only partly included / left out of this prompt by the context budget
  | { type: "context_focus"; sessionId: string; title: string; label: string; fromPage: number; toPage: number } // only this part of a PDF went with the prompt (focusQuestion)
  | { type: "comparison_sources"; sessionId: string; sources: Record<string, ComparisonSource> } // keyed by w-<decimal tabId>; trusted http(s) URLs without credentials, sent ahead of the provider reply for multi-source comparisons
  | { type: "session_config"; sessionId: string; options: ConfigOption[] } // after session_started and whenever the agent changes them
  | { type: "context_usage"; sessionId: string; used: number; size: number }
  | { type: "text_delta"; sessionId: string; text: string }
  | { type: "thought_delta"; sessionId: string; text: string }
  | { type: "tool_status"; sessionId: string; callId: string; title: string; status: "running" | "done" | "failed" }
  | { type: "permission_request"; requestId: string; sessionId: string; title: string; detail?: string; risk?: "low" | "irreversible" } // risk: set for action tools; irreversible shows "Can't be undone"
  | { type: "tool_call"; sessionId?: string; callId: string; tool: BrowserToolName; args: Record<string, unknown> } // extension must answer with tool_result
  | { type: "external_read"; tool: ExternalToolName; phase: "start" | "end" } // an external MCP client started or finished reading the active tab
  | { type: "turn_done"; sessionId: string; stopReason: "end_turn" | "cancelled" | "error" | "max_tokens"; traceId?: string } // max_tokens: cut off at the length limit; traceId echoed only if prompt sent one
  | { type: "error"; sessionId?: string; requestId?: string; message: string };

// ---- browser tools (MCP server "browser" in the helper; executed by the extension) ----
export interface ToolSpec {
  name: BrowserToolName;
  description: string;
  inputSchema: { type: "object"; properties: Record<string, unknown>; required?: string[] };
  phase: 1 | 2;
  mutating: boolean; // mutating tools need an Allow unless the user trusts the session
}

export type BrowserToolName =
  | "list_tabs"
  | "get_page_text"
  | "find_in_page"
  | "get_selection"
  | "get_accessibility_tree"
  | "search_history"
  | "navigate"
  | "click"
  | "type"
  | "scroll"
  | "screenshot"
  | "get_page_images"
  | "get_page_html"
  | "inspect_page"
  | "fetch_document"
  | "highlight_elements"
  | "describe_action";

const tabId = { type: "integer", description: "Chrome tab id; omit for the active tab" };
const expectSchema = { type: "object", description: "Optional: the role and name you expect the element to have, e.g. {\"role\":\"button\",\"name\":\"Send\"}. Defaults to what get_accessibility_tree showed.",
  properties: { role: { type: "string" }, name: { type: "string" } } };

export const BROWSER_TOOLS: ToolSpec[] = [
  { name: "list_tabs", phase: 1, mutating: false, description: "List open tabs (id, title, url).",
    inputSchema: { type: "object", properties: {} } },
  { name: "get_page_text", phase: 1, mutating: false, description: "Readable text of a tab, including frames and collapsed sections; up to 200,000 characters per call. When the result has nextOffset, call again with offset: nextOffset for the rest. When the text says that a part isn't loaded or may be missing (the start of a long chat, more rows of a list) and the answer may need it, call with whole: true.",
    inputSchema: { type: "object", properties: { tabId, offset: { type: "integer", description: "Character offset to start from; default 0" },
      whole: { type: "boolean", description: "Scroll the page to load all of it first, then put it back; takes up to 25 seconds and the tab must be on screen" } } } },
  // Internal aisp_browser MCP only (excluded from EXTERNAL_TOOLS): bounded literal search in an explicitly attached HTML tab.
  { name: "find_in_page", phase: 1, mutating: false, description: "Find literal text matches inside an explicitly attached HTML tab (read-only, bounded snippets and coverage metadata). Requires an explicit tabId; use doc_search for PDFs.",
    inputSchema: { type: "object", properties: {
      tabId: { type: "integer", description: "Explicit Chrome tab id of an attached HTML tab (required)." },
      query: { type: "string", description: "Non-empty literal text to find (trimmed; max 512 chars)." },
      caseSensitive: { type: "boolean", description: "Match exact letter case; default false." },
      contextChars: { type: "integer", description: "Characters of context around each match (0-400; default 120)." },
      maxMatches: { type: "integer", description: "Maximum matches to return (1-25; default 10)." },
      maxScannedChars: { type: "integer", description: "Maximum characters to scan per frame (0-10000000; default 10000000)." },
    }, required: ["tabId", "query"] } },
  { name: "get_selection", phase: 1, mutating: false, description: "Currently selected text in a tab.",
    inputSchema: { type: "object", properties: { tabId } } },
  { name: "get_accessibility_tree", phase: 1, mutating: false, description: "Accessibility tree of a tab (up to 500 elements) with element refs; filter before the cap with optional role (exact ARIA role, case-insensitive) and name (case-insensitive substring), and when several entries match, narrow further rather than guessing.",
    inputSchema: { type: "object", properties: { tabId,
      role: { type: "string", description: "Optional exact ARIA role filter (case-insensitive), applied before the 500-element cap." },
      name: { type: "string", description: "Optional accessible name substring filter (case-insensitive), applied before the 500-element cap." } } } },
  { name: "search_history", phase: 1, mutating: false, description: "Search browser history.",
    inputSchema: { type: "object", properties: { query: { type: "string" }, maxResults: { type: "integer" } }, required: ["query"] } },
  // Action tools (phase 2): offered to agents only in dry-run and act mode (browserToolsForMode below); the helper rejects them in any other mode.
  // Refs come from get_accessibility_tree. Just before acting, the extension checks the element is still there, visible and enabled and
  // still has the role and name the agent last saw (or `expect`); anything else is refused. Secret fields and browser pages are always refused.
  { name: "navigate", phase: 2, mutating: true, description: "Open an http(s) page. With no tabId it opens a new background tab and attaches it to this chat; with a tabId it loads the page in that attached tab. Afterwards call get_accessibility_tree again: refs from the old page are gone.",
    inputSchema: { type: "object", properties: { url: { type: "string" }, tabId }, required: ["url"] } },
  { name: "click", phase: 2, mutating: true, description: "Click an element by its ref from get_accessibility_tree. The user approves each click. Take one step at a time and read the tree again afterwards. Returns an effect field reporting observed changes, navigation in progress, or an uncertain outcome (read once to verify instead of repeating).",
    inputSchema: { type: "object", properties: { ref: { type: "string" }, tabId, expect: expectSchema }, required: ["ref"] } },
  { name: "type", phase: 2, mutating: true, description: "Set the text of a text box (or pick an option of a select) by ref. Replaces what is there. Never works on password, card or code fields. With submit: true it then submits the form (this cannot be undone). Returns an effect field with valueMatches, submitted, and urlChanged (never echoing the typed value), or navigating/uncertain status.",
    inputSchema: { type: "object", properties: { ref: { type: "string" }, text: { type: "string" }, submit: { type: "boolean" }, tabId, expect: expectSchema }, required: ["ref", "text"] } },
  { name: "scroll", phase: 2, mutating: false, description: "Scroll a tab: direction up, down, top or bottom, or bring the element with this ref into view. bottom loads an endless list to its end in one call (loads: how often more came; mayHaveMore: it stopped after 20 seconds, so call it again).",
    inputSchema: { type: "object", properties: { direction: { type: "string", enum: ["up", "down", "top", "bottom"] }, ref: { type: "string" }, tabId } } },
  // Offered only to models that take images (the helper's MCP server returns it as an image block).
  { name: "screenshot", phase: 1, mutating: false, description: "Image of the visible part of a tab, as the user sees it. Use it for what the page text leaves out: charts, diagrams, canvas drawings, equations shown as images. Only the tab showing in its window can be captured.",
    inputSchema: { type: "object", properties: { tabId } } },
  // Offered only to models that take images, as screenshot.
  { name: "get_page_images", phase: 1, mutating: false, description: "Open pictures of a tab: photos, scans, infographics, drawings, also far down the page or with the tab in the background. The page text marks each one as [Image 3] or [Image 3: description]; pass those numbers. Use it when the answer depends on what a picture shows and its description or the text doesn't say. Open only the pictures you need.",
    inputSchema: { type: "object", properties: { tabId, images: { type: "array", items: { type: "integer" }, description: "Picture numbers from the page text, at most 4, e.g. [3, 5]" } }, required: ["images"] } },
  { name: "get_page_html", phase: 1, mutating: false, description: "HTML of a tab, including closed components, without scripts and styles; passwords, hidden fields and tokens are removed. Far longer than the page text, which is enough for reading, so use it only for link addresses or how the page is built, and narrow it: selector \"a[href]\" with containing \"Contact sales\" gives the link with those words, \"main a[href]\" all links in the main part. Up to 200,000 characters per call; when the result has nextOffset, call again with offset: nextOffset for the rest.",
    inputSchema: { type: "object", properties: { tabId, selector: { type: "string", description: "CSS selector; only the elements that match are returned. Omit for the whole page" }, containing: { type: "string", description: "Only matches whose text has these words, e.g. a link's label" }, offset: { type: "integer", description: "Character offset to start from; default 0" } } } },
  { name: "inspect_page", phase: 1, mutating: false, description: "What is behind a page, as a short summary instead of code: what each button checks and does, what happens when the page loads, tables of prices, options and rules held in its scripts, data the page keeps, and requests that failed or fetched data. Keys and tokens are removed. Use it when the page text lacks the answer: why a button or part of the page doesn't work, what clicking something does, rules and prices of options not on screen, exact deadlines, or data behind a chart. Pass find with the words the question is about. With open, returns the data a request brought.",
    inputSchema: { type: "object", properties: { tabId, find: { type: "string", description: "Words the question is about, separated by |: a button's label, an element's id, a product option. With open, only rows with these words are returned" }, open: { type: "string", description: "Part of the address of a request that an earlier call listed" } } } },
  // Guide mode: points, never acts, so it needs no Phase 2 permission (the helper auto-allows it with the reading tools).
  { name: "highlight_elements", phase: 1, mutating: false, description: "Show the user where something is on the page: draws a box around each element, numbered in order when there are several, with an optional short label, and scrolls the first into view. Use it when the user asks where something is or how to do something on the page, together with your answer in words. Take refs from get_accessibility_tree. It only draws: it never clicks or types. The user can press Esc to clear it; an empty refs list clears it too.",
    inputSchema: { type: "object", properties: { tabId,
      refs: { type: "array", items: { type: "string" }, description: "Element refs from get_accessibility_tree, in the order the user should use them; at most 10" },
      labels: { type: "array", items: { type: "string" }, description: "Optional short label for each ref, in the same order, e.g. \"Click Settings\"" } }, required: ["refs"] } },
  // Used by the helper (not offered to agents): get a tab's document, e.g. a PDF open in Chrome's viewer.
  // Result: { url, title, contentType, filePath? } for file:// (the helper reads the file itself) or { ..., data: base64 } for http(s),
  // HTTP results include a validator; cached: true skips data when HEAD matches the helper's cachedValidators entry.
  { name: "fetch_document", phase: 1, mutating: false, description: "Fetch the document shown in a tab (PDF).",
    inputSchema: { type: "object", properties: { tabId, cachedUrls: { type: "array" }, cachedValidators: { type: "object" } } } },
];

// Used by the helper (not offered to agents): what an action would do, for its Allow card. Same arguments as the action, plus its name.
// Result: { summary, risk: "low" | "irreversible", refusal?: string } (refusal: the action would be refused, so the helper does not ask).
BROWSER_TOOLS.push({ name: "describe_action", phase: 1, mutating: false, description: "Describe a pending browser action.",
  inputSchema: { type: "object", properties: { tool: { type: "string" }, ref: { type: "string" }, text: { type: "string" }, submit: { type: "boolean" },
    direction: { type: "string" }, url: { type: "string" }, tabId, expect: { type: "object" } }, required: ["tool"] } });

// Give pictures, so they are offered only to models that take them.
export const IMAGE_TOOLS: readonly string[] = ["screenshot", "get_page_images"];
export const ACTION_TOOLS = ["navigate", "click", "type", "scroll"] as const;
const INTERNAL_TOOLS = ["fetch_document", "describe_action"];

// The browser tools an agent may be offered (and may call) in a mode. Document tools are always on.
export function browserToolsForMode(mode: AgentMode): ToolSpec[] {
  return BROWSER_TOOLS.filter(t => !INTERNAL_TOOLS.includes(t.name) && (
    (ACTION_TOOLS as readonly string[]).includes(t.name) ? mode === "dryrun" || mode === "act" :
    t.name === "highlight_elements" ? mode !== "read" : true));
}

// ---- document tools (served by the helper itself; offered to agents via the aisp_browser MCP server) ----
// A source is either a docId (from document_ready) or a tabId showing a PDF. PDFs are converted once to Markdown
// with "<!-- p. N -->" page markers and cached by content hash. Agents should cite pages as [p. N].
export type DocToolName = "doc_outline" | "doc_search" | "doc_read";
const source = { docId: { type: "string" }, tabId };
export const DOC_TOOLS: { name: DocToolName; description: string; inputSchema: ToolSpec["inputSchema"] }[] = [
  { name: "doc_outline", description: "Table of contents of a document: section numbers, titles and page ranges.",
    inputSchema: { type: "object", properties: { ...source } } },
  { name: "doc_search", description: "Keyword search in a document. Returns page numbers and snippets.",
    inputSchema: { type: "object", properties: { ...source, query: { type: "string" }, limit: { type: "integer" } }, required: ["query"] } },
  { name: "doc_read", description: "Read a section (e.g. \"7.1\") or a page range of a document as Markdown with page markers.",
    inputSchema: { type: "object", properties: { ...source, section: { type: "string" }, fromPage: { type: "integer" }, toPage: { type: "integer" } } } },
];

// ---- external read-only tools (served via --external-mcp; current tab only) ----
export type ExternalToolName =
  | "get_current_tab"
  | "get_page_text"
  | "get_selection"
  | "get_accessibility_tree"
  | "screenshot"
  | DocToolName;

const externalBrowserNames = new Set<BrowserToolName>(["get_page_text", "get_selection", "get_accessibility_tree", "screenshot"]);

export const EXTERNAL_TOOLS: { name: ExternalToolName; description: string; inputSchema: ToolSpec["inputSchema"] }[] = [
  {
    name: "get_current_tab",
    description: "Get the active tab in the browser's last-focused window (tabId, title, url).",
    inputSchema: { type: "object", properties: {} },
  },
  ...BROWSER_TOOLS
    .filter((t): t is ToolSpec & { name: ExternalToolName } => externalBrowserNames.has(t.name))
    .map(({ name, description, inputSchema }) => ({ name, description, inputSchema })),
  ...DOC_TOOLS.map(({ name, description, inputSchema }) => {
    const properties = { ...inputSchema.properties };
    delete properties.docId;
    return { name, description, inputSchema: { ...inputSchema, properties } };
  }),
];
