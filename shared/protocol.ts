// Contract between side panel, helper and browser tools. Read-only for workers.
// Transport: native messaging, one JSON object per frame (see helper/src/nm.ts).

export const HOST_NAME = "com.aisidepanel.helper";
export const PROTOCOL_VERSION = 1;

export type ProviderId = "claude" | "codex" | "gemini" | "nvidia" | "openrouter";

export type SignInState = "signed_in" | "signed_out" | "unknown";

export interface ProviderStatus {
  id: ProviderId;
  installed: boolean; // adapter binary found on PATH
  signIn: SignInState;
}

// A setting the agent exposes (ACP session configOptions): model, reasoning effort, mode, ...
// Rendered generically by the panel; values come from the agent, never hard-coded.
export interface ConfigOption {
  id: string; // e.g. "model", "reasoning_effort" (Codex), "effort" (Claude), "mode"
  name: string;
  category?: string; // ACP category, e.g. "model" | "thought_level" | "mode"
  currentValue: string;
  options: { value: string; name: string }[];
}

// What the agent accepts in a prompt besides text (ACP promptCapabilities).
export interface PromptCapabilities { image: boolean; audio: boolean; embeddedContext: boolean }

// A file the user attached. data is base64 (no data: prefix). Text-like files may send text instead.
export type Attachment =
  | { kind: "image"; name: string; mimeType: string; data: string }
  | { kind: "file"; name: string; mimeType: string; text: string }
  | { kind: "file"; name: string; mimeType: string; data: string }
  // A large file sent ahead in upload_part messages (Chrome caps one native message at 64 MiB); asText: decode as UTF-8 text.
  | { kind: "file"; name: string; mimeType: string; uploadId: string; asText?: boolean };

// ---- panel -> helper ----
export type PanelToHelper =
  | { type: "hello"; version: number }
  | { type: "list_providers" }
  | { type: "sign_in"; provider: ProviderId; requestId?: string } // run the vendor's own sign-in flow (e.g. Gemini oauth-personal)
  | { type: "new_session"; provider: ProviderId; requestId?: string }
  | { type: "resume_session"; provider: ProviderId; remoteSessionId: string; requestId?: string } // reopen a saved chat (ACP session/resume or session/load)
  | { type: "settings"; pcAccess: boolean; autoAllowReadTools: boolean; externalMcp?: boolean } // from the Options page; sent after hello and on change
  | { type: "prompt"; sessionId: string; text: string; contextTabIds?: number[]; attachments?: Attachment[]; instructions?: string } // instructions: answer styles on for this chat ("" = turned off)
  | { type: "upload_part"; uploadId: string; index: number; total: number; data: string } // base64 piece of a large attachment, sent before its prompt
  | { type: "set_config"; sessionId: string; optionId: string; value: string } // change model / effort / mode
  | { type: "cancel"; sessionId: string } // Stop button: abort the current turn
  | { type: "close_session"; sessionId: string; requestId?: string } // chat left (new chat / switch / history): free the agent's session
  // User is about to act (typing, hovering a provider): launch the provider's adapter, wake a suspended session, prepare PDF tabs.
  | { type: "prewarm"; provider?: ProviderId; sessionId?: string; contextTabIds?: number[]; requestId?: string }
  | { type: "permission_response"; requestId: string; allow: boolean }
  | { type: "tool_result"; callId: string; ok: true; result: unknown }
  | { type: "tool_result"; callId: string; ok: false; error: string };

// ---- helper -> panel ----
export type HelperToPanel =
  | { type: "hello_ack"; version: number; helperPath?: string }
  | { type: "providers"; providers: ProviderStatus[] }
  | { type: "operation_done"; requestId?: string; provider?: ProviderId; sessionId?: string; operation: "new_session" | "resume_session" | "sign_in" | "prewarm" | "close_session" }
  | { type: "sign_in_required"; provider: ProviderId; requestId?: string; url?: string } // url: vendor sign-in page the panel opens in a tab
  | { type: "session_started"; sessionId: string; provider: ProviderId; requestId?: string; promptCapabilities: PromptCapabilities; remoteSessionId: string } // remoteSessionId: the agent's id, saved by the panel for chat history
  | { type: "document_ready"; sessionId: string; docId: string; title: string; pages: number; source: string } // a PDF (tab or attachment) was converted to Markdown and indexed
  | { type: "context_trimmed"; sessionId: string; cut: string[]; omitted: string[] } // titles of tabs/PDFs only partly included / left out of this prompt by the context budget
  | { type: "session_config"; sessionId: string; options: ConfigOption[] } // after session_started and whenever the agent changes them
  | { type: "text_delta"; sessionId: string; text: string }
  | { type: "thought_delta"; sessionId: string; text: string }
  | { type: "tool_status"; sessionId: string; callId: string; title: string; status: "running" | "done" | "failed" }
  | { type: "permission_request"; requestId: string; sessionId: string; title: string; detail?: string }
  | { type: "tool_call"; sessionId?: string; callId: string; tool: BrowserToolName; args: Record<string, unknown> } // extension must answer with tool_result
  | { type: "external_read"; tool: ExternalToolName; phase: "start" | "end" } // an external MCP client started or finished reading the active tab
  | { type: "turn_done"; sessionId: string; stopReason: "end_turn" | "cancelled" | "error" | "max_tokens" } // max_tokens: cut off at the length limit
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
  | "get_selection"
  | "get_accessibility_tree"
  | "search_history"
  | "navigate"
  | "click"
  | "type"
  | "scroll"
  | "screenshot"
  | "fetch_document"
  | "highlight_elements";

const tabId = { type: "integer", description: "Chrome tab id; omit for the active tab" };

export const BROWSER_TOOLS: ToolSpec[] = [
  { name: "list_tabs", phase: 1, mutating: false, description: "List open tabs (id, title, url).",
    inputSchema: { type: "object", properties: {} } },
  { name: "get_page_text", phase: 1, mutating: false, description: "Readable text of a tab, including frames and collapsed sections; up to 200,000 characters per call. When the result has nextOffset, call again with offset: nextOffset for the rest.",
    inputSchema: { type: "object", properties: { tabId, offset: { type: "integer", description: "Character offset to start from; default 0" } } } },
  { name: "get_selection", phase: 1, mutating: false, description: "Currently selected text in a tab.",
    inputSchema: { type: "object", properties: { tabId } } },
  { name: "get_accessibility_tree", phase: 1, mutating: false, description: "Accessibility tree of a tab, with element refs.",
    inputSchema: { type: "object", properties: { tabId } } },
  { name: "search_history", phase: 1, mutating: false, description: "Search browser history.",
    inputSchema: { type: "object", properties: { query: { type: "string" }, maxResults: { type: "integer" } }, required: ["query"] } },
  { name: "navigate", phase: 2, mutating: true, description: "Load a URL in the agent tab group.",
    inputSchema: { type: "object", properties: { url: { type: "string" }, tabId }, required: ["url"] } },
  { name: "click", phase: 2, mutating: true, description: "Click an element by accessibility ref.",
    inputSchema: { type: "object", properties: { ref: { type: "string" }, tabId }, required: ["ref"] } },
  { name: "type", phase: 2, mutating: true, description: "Type text into an element by ref.",
    inputSchema: { type: "object", properties: { ref: { type: "string" }, text: { type: "string" }, tabId }, required: ["ref", "text"] } },
  { name: "scroll", phase: 2, mutating: false, description: "Scroll a tab.",
    inputSchema: { type: "object", properties: { dy: { type: "integer" }, tabId }, required: ["dy"] } },
  // Offered only to models that take images (the helper's MCP server returns it as an image block).
  { name: "screenshot", phase: 1, mutating: false, description: "Image of the visible part of a tab, as the user sees it. Use it for what the page text leaves out: charts, diagrams, canvas drawings, equations shown as images. Only the tab showing in its window can be captured.",
    inputSchema: { type: "object", properties: { tabId } } },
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
