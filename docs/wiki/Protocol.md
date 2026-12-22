# Protocol

Verified against `main` @ `0b10760`

This page covers the processes and the messages between them. What the helper does with a message is on [Helper](Helper.md). What each browser tool does is on [Browser tools and safety](Browser-tools-and-safety.md).

## Processes

![Side panel, service worker, helper, AI adapter and browser MCP server, with the optional parts dashed](../diagrams/what-runs-today/what-runs-today.svg)

| Process | Started by | Ends when |
| --- | --- | --- |
| Side panel (`panel.html`) | The user opens it | The panel closes |
| Service worker (`background.js`) | Chrome | Chrome stops it. The panel then reloads itself, at most twice in 10 seconds ([panel.js:1545-1565](https://github.com/rpp5501/ai-side-panel/blob/0b107608f863414e293794d7ec98c78576fe7e9c/extension/panel.js#L1545-L1565)) |
| Helper (`node dist/helper/src/index.js`) | Chrome, through `helper/host.cmd` ([host.cmd:1-3](https://github.com/rpp5501/ai-side-panel/blob/0b107608f863414e293794d7ec98c78576fe7e9c/helper/host.cmd#L1-L3)) | Its stdin closes ([index.ts:20-30](https://github.com/rpp5501/ai-side-panel/blob/0b107608f863414e293794d7ec98c78576fe7e9c/helper/src/index.ts#L20-L30)) |
| AI adapter, one per provider | The helper, on first use ([helper.ts:358-383](https://github.com/rpp5501/ai-side-panel/blob/0b107608f863414e293794d7ec98c78576fe7e9c/helper/src/helper.ts#L358-L383)) | It idles out or the helper exits |

The service worker connects to the helper when a panel connects ([background.js:445-447](https://github.com/rpp5501/ai-side-panel/blob/0b107608f863414e293794d7ec98c78576fe7e9c/extension/background.js#L445-L447)). The "arrow" from the MCP server to the service worker in the diagram uses that same connection.

## Contract

`shared/protocol.ts` defines every message. The extension is plain JavaScript, so it keeps hand-written copies of the constants it needs ([background.js:1-7](https://github.com/rpp5501/ai-side-panel/blob/0b107608f863414e293794d7ec98c78576fe7e9c/extension/background.js#L1-L7)) ([panel.js:5-13](https://github.com/rpp5501/ai-side-panel/blob/0b107608f863414e293794d7ec98c78576fe7e9c/extension/panel.js#L5-L13)). Change both sides together.

| Direction | Messages |
| --- | --- |
| Panel to helper | `hello`, `list_providers`, `sign_in`, `new_session`, `resume_session`, `settings`, `prompt`, `upload_part`, `set_config`, `cancel`, `close_session`, `prewarm`, `permission_response`, `tool_result` ([protocol.ts:45-61](https://github.com/rpp5501/ai-side-panel/blob/0b107608f863414e293794d7ec98c78576fe7e9c/shared/protocol.ts#L45-L61)) |
| Helper to panel | `hello_ack`, `providers`, `operation_done`, `sign_in_required`, `session_started`, `document_ready`, `context_trimmed`, `session_config`, `text_delta`, `thought_delta`, `tool_status`, `permission_request`, `tool_call`, `external_read`, `turn_done`, `error` ([protocol.ts:64-80](https://github.com/rpp5501/ai-side-panel/blob/0b107608f863414e293794d7ec98c78576fe7e9c/shared/protocol.ts#L64-L80)) |

The helper checks the type and required fields of every incoming message ([helper.ts:155-180](https://github.com/rpp5501/ai-side-panel/blob/0b107608f863414e293794d7ec98c78576fe7e9c/helper/src/helper.ts#L155-L180)).

## The service worker is a router with ownership

- One helper serves every open panel. Each session belongs to the panel that started it, and other panels cannot use it ([background.js:35-39](https://github.com/rpp5501/ai-side-panel/blob/0b107608f863414e293794d7ec98c78576fe7e9c/extension/background.js#L35-L39)) ([background.js:407-409](https://github.com/rpp5501/ai-side-panel/blob/0b107608f863414e293794d7ec98c78576fe7e9c/extension/background.js#L407-L409)).
- A saved chat can be open in one panel at a time ([background.js:410-415](https://github.com/rpp5501/ai-side-panel/blob/0b107608f863414e293794d7ec98c78576fe7e9c/extension/background.js#L410-L415)).
- `tool_call` never reaches the panel. The service worker runs the tool and answers ([background.js:303-333](https://github.com/rpp5501/ai-side-panel/blob/0b107608f863414e293794d7ec98c78576fe7e9c/extension/background.js#L303-L333)).
- `settings` goes to the helper right after `hello`, and again when a setting changes ([background.js:105-124](https://github.com/rpp5501/ai-side-panel/blob/0b107608f863414e293794d7ec98c78576fe7e9c/extension/background.js#L105-L124)).

## Framing and limits

A frame is a 4-byte little-endian length followed by UTF-8 JSON ([nm.ts:1-11](https://github.com/rpp5501/ai-side-panel/blob/0b107608f863414e293794d7ec98c78576fe7e9c/helper/src/nm.ts#L1-L11)).

| Limit | Value | What happens above it |
| --- | --- | --- |
| Helper to Chrome, one message | 900 KiB | Text is split. Any other message becomes an error ([nm.ts:24-44](https://github.com/rpp5501/ai-side-panel/blob/0b107608f863414e293794d7ec98c78576fe7e9c/helper/src/nm.ts#L24-L44)) |
| Chrome to helper, one frame | 300 MB | The helper reports an error and stops reading ([nm.ts:64-69](https://github.com/rpp5501/ai-side-panel/blob/0b107608f863414e293794d7ec98c78576fe7e9c/helper/src/nm.ts#L64-L69)) |
| One uploaded attachment | 100 MB in at most 16 parts | Rejected ([helper.ts:61-63](https://github.com/rpp5501/ai-side-panel/blob/0b107608f863414e293794d7ec98c78576fe7e9c/helper/src/helper.ts#L61-L63)) ([helper.ts:638-649](https://github.com/rpp5501/ai-side-panel/blob/0b107608f863414e293794d7ec98c78576fe7e9c/helper/src/helper.ts#L638-L649)) |
| Tool call waiting for the extension | 60 seconds | The tool call fails ([browser-mcp.ts:282-292](https://github.com/rpp5501/ai-side-panel/blob/0b107608f863414e293794d7ec98c78576fe7e9c/helper/src/browser-mcp.ts#L282-L292)) |

Answer text is sent at once for the first chunk, then in batches of 30 ms or 16 KiB ([helper.ts:220-231](https://github.com/rpp5501/ai-side-panel/blob/0b107608f863414e293794d7ec98c78576fe7e9c/helper/src/helper.ts#L220-L231)).

## One question, start to finish

![A question travels from the panel to the AI adapter, page text is fetched on the way, and the answer streams back](../diagrams/one-question/one-question.svg)

The panel builds the prompt ([panel.js:2654-2685](https://github.com/rpp5501/ai-side-panel/blob/0b107608f863414e293794d7ec98c78576fe7e9c/extension/panel.js#L2654-L2685)), and the helper reads the shared tabs before it asks the model ([helper.ts:734-747](https://github.com/rpp5501/ai-side-panel/blob/0b107608f863414e293794d7ec98c78576fe7e9c/helper/src/helper.ts#L734-L747)). A tab it cannot read does not stop the question ([helper.ts:738-745](https://github.com/rpp5501/ai-side-panel/blob/0b107608f863414e293794d7ec98c78576fe7e9c/helper/src/helper.ts#L738-L745)).
