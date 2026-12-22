# Protocol

Verified against `main` @ `e585770`

This page covers the processes and the messages between them. What the helper does with a message is on [Helper](Helper.md). What each browser tool does is on [Browser tools and safety](Browser-tools-and-safety.md).

## Processes

![Side panel, service worker, helper, AI adapter and browser MCP server, with the optional parts dashed](../diagrams/what-runs-today/what-runs-today.svg)

| Process | Started by | Ends when |
| --- | --- | --- |
| Side panel (`panel.html`) | The user opens it | The panel closes |
| Service worker (`background.js`) | Chrome | Chrome stops it. The panel then reloads itself, at most twice in 10 seconds ([panel.js:2187-2210](https://github.com/rpp5501/ai-side-panel/blob/e585770dadfd82f840171fff5a0bbc911deecd11/extension/panel.js#L2187-L2210)) |
| Helper (`node dist/helper/src/index.js`) | Chrome, through `helper/host.cmd` ([host.cmd:1-3](https://github.com/rpp5501/ai-side-panel/blob/e585770dadfd82f840171fff5a0bbc911deecd11/helper/host.cmd#L1-L3)) | Its stdin closes ([index.ts:20-30](https://github.com/rpp5501/ai-side-panel/blob/e585770dadfd82f840171fff5a0bbc911deecd11/helper/src/index.ts#L20-L30)) |
| AI adapter, one per provider | The helper, on first use ([helper.ts:494-520](https://github.com/rpp5501/ai-side-panel/blob/e585770dadfd82f840171fff5a0bbc911deecd11/helper/src/helper.ts#L494-L520)) | It idles out or the helper exits |

The service worker connects to the helper when a panel connects ([background.js:461-463](https://github.com/rpp5501/ai-side-panel/blob/e585770dadfd82f840171fff5a0bbc911deecd11/extension/background.js#L461-L463)). The "arrow" from the MCP server to the service worker in the diagram uses that same connection.

## Contract

`shared/protocol.ts` defines every message. The extension is plain JavaScript, so it keeps hand-written copies of the constants it needs ([background.js:1-7](https://github.com/rpp5501/ai-side-panel/blob/e585770dadfd82f840171fff5a0bbc911deecd11/extension/background.js#L1-L7)) ([panel.js:5-13](https://github.com/rpp5501/ai-side-panel/blob/e585770dadfd82f840171fff5a0bbc911deecd11/extension/panel.js#L5-L13)). Change both sides together.

| Direction | Messages |
| --- | --- |
| Panel to helper | `hello`, `list_providers`, `sign_in`, `new_session`, `resume_session`, `settings`, `prompt`, `upload_part`, `set_config`, `cancel`, `close_session`, `prewarm`, `permission_response`, `tool_result` ([protocol.ts:46-62](https://github.com/rpp5501/ai-side-panel/blob/e585770dadfd82f840171fff5a0bbc911deecd11/shared/protocol.ts#L46-L62)) |
| Helper to panel | `hello_ack`, `providers`, `operation_done`, `sign_in_required`, `session_started`, `document_ready`, `context_trimmed`, `context_focus`, `comparison_sources`, `session_config`, `text_delta`, `thought_delta`, `tool_status`, `permission_request`, `tool_call`, `external_read`, `turn_done`, `error` ([protocol.ts:72-90](https://github.com/rpp5501/ai-side-panel/blob/e585770dadfd82f840171fff5a0bbc911deecd11/shared/protocol.ts#L72-L90)) |

`tool_event` and `tool_done` go from the service worker to the panel only, so they are not in this file.

The helper checks the type and required fields of every incoming message ([helper.ts:172-200](https://github.com/rpp5501/ai-side-panel/blob/e585770dadfd82f840171fff5a0bbc911deecd11/helper/src/helper.ts#L172-L200)).

## The service worker is a router with ownership

- One helper serves every open panel. Each session belongs to the panel that started it, and other panels cannot use it ([background.js:35-39](https://github.com/rpp5501/ai-side-panel/blob/e585770dadfd82f840171fff5a0bbc911deecd11/extension/background.js#L35-L39)) ([background.js:423-425](https://github.com/rpp5501/ai-side-panel/blob/e585770dadfd82f840171fff5a0bbc911deecd11/extension/background.js#L423-L425)).
- A saved chat can be open in one panel at a time ([background.js:426-431](https://github.com/rpp5501/ai-side-panel/blob/e585770dadfd82f840171fff5a0bbc911deecd11/extension/background.js#L426-L431)).
- `tool_call` never reaches the panel. The service worker runs the tool, answers, and tells the panel that owns the chat how it went (`tool_event`) ([background.js:303-349](https://github.com/rpp5501/ai-side-panel/blob/e585770dadfd82f840171fff5a0bbc911deecd11/extension/background.js#L303-L349)).
- `settings` goes to the helper right after `hello`, and again when a setting changes ([background.js:105-124](https://github.com/rpp5501/ai-side-panel/blob/e585770dadfd82f840171fff5a0bbc911deecd11/extension/background.js#L105-L124)).

## Framing and limits

A frame is a 4-byte little-endian length followed by UTF-8 JSON ([nm.ts:1-11](https://github.com/rpp5501/ai-side-panel/blob/e585770dadfd82f840171fff5a0bbc911deecd11/helper/src/nm.ts#L1-L11)).

| Limit | Value | What happens above it |
| --- | --- | --- |
| Helper to Chrome, one message | 900 KiB | Text is split. Any other message becomes an error ([nm.ts:24-44](https://github.com/rpp5501/ai-side-panel/blob/e585770dadfd82f840171fff5a0bbc911deecd11/helper/src/nm.ts#L24-L44)) |
| Chrome to helper, one frame | 300 MB | The helper reports an error and stops reading ([nm.ts:64-69](https://github.com/rpp5501/ai-side-panel/blob/e585770dadfd82f840171fff5a0bbc911deecd11/helper/src/nm.ts#L64-L69)) |
| One uploaded attachment | 100 MB in at most 16 parts | Rejected ([helper.ts:76-78](https://github.com/rpp5501/ai-side-panel/blob/e585770dadfd82f840171fff5a0bbc911deecd11/helper/src/helper.ts#L76-L78)) ([helper.ts:842-853](https://github.com/rpp5501/ai-side-panel/blob/e585770dadfd82f840171fff5a0bbc911deecd11/helper/src/helper.ts#L842-L853)) |
| Tool call waiting for the extension | 60 seconds | The tool call fails ([browser-mcp.ts:464-474](https://github.com/rpp5501/ai-side-panel/blob/e585770dadfd82f840171fff5a0bbc911deecd11/helper/src/browser-mcp.ts#L464-L474)) |

Answer text is sent at once for the first chunk, then in batches of 30 ms or 16 KiB ([helper.ts:315-326](https://github.com/rpp5501/ai-side-panel/blob/e585770dadfd82f840171fff5a0bbc911deecd11/helper/src/helper.ts#L315-L326)).

## One question, start to finish

![A question travels from the panel to the AI adapter, page text is fetched on the way, and the answer streams back](../diagrams/one-question/one-question.svg)

The panel builds the prompt ([panel.js:3396-3431](https://github.com/rpp5501/ai-side-panel/blob/e585770dadfd82f840171fff5a0bbc911deecd11/extension/panel.js#L3396-L3431)), and the helper reads the shared tabs before it asks the model ([helper.ts:973-986](https://github.com/rpp5501/ai-side-panel/blob/e585770dadfd82f840171fff5a0bbc911deecd11/helper/src/helper.ts#L973-L986)). A tab it cannot read does not stop the question ([helper.ts:977-985](https://github.com/rpp5501/ai-side-panel/blob/e585770dadfd82f840171fff5a0bbc911deecd11/helper/src/helper.ts#L977-L985)).
