# Protocol

Verified against `claude/project-thread-201znr` @ `f075060`

This page covers the processes and the messages between them. What the helper does with a message is on [Helper](Helper.md). What each browser tool does is on [Browser tools and safety](Browser-tools-and-safety.md).

## Processes

![Side panel, service worker, helper, AI adapter and browser MCP server, with the optional parts dashed](../diagrams/what-runs-today/what-runs-today.svg)

| Process | Started by | Ends when |
| --- | --- | --- |
| Side panel (`panel.html`) | The user opens it | The panel closes |
| Service worker (`background.js`) | Chrome, also for a scheduled prompt | Chrome stops it. The panel then reloads itself, at most twice in 10 seconds ([panel.js:2423-2446](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/extension/panel.js#L2423-L2446)) |
| Helper (`node dist/helper/src/index.js`) | Chrome, through `helper/host.cmd` ([host.cmd:1-3](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/helper/host.cmd#L1-L3)) | Its stdin closes ([index.ts:20-30](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/helper/src/index.ts#L20-L30)) |
| AI adapter, one per provider | The helper, on first use ([helper.ts:519-545](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/helper/src/helper.ts#L519-L545)) | It idles out or the helper exits |

The service worker connects to the helper when a panel connects ([background.js:486-488](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/extension/background.js#L486-L488)), or when a scheduled prompt runs without one ([background.js:491-510](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/extension/background.js#L491-L510)). The "arrow" from the MCP server to the service worker in the diagram uses that same connection.

## Contract

`shared/protocol.ts` defines every message. The extension is plain JavaScript, so it keeps hand-written copies of the constants it needs ([background.js:1-10](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/extension/background.js#L1-L10)) ([panel.js:5-13](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/extension/panel.js#L5-L13)). Change both sides together.

| Direction | Messages |
| --- | --- |
| Panel to helper | `hello`, `list_providers`, `sign_in`, `new_session`, `resume_session`, `settings`, `prompt`, `upload_part`, `set_config`, `cancel`, `close_session`, `prewarm`, `permission_response`, `tool_result` ([protocol.ts:49-65](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/shared/protocol.ts#L49-L65)) |
| Helper to panel | `hello_ack`, `providers`, `operation_done`, `sign_in_required`, `session_started`, `document_ready`, `context_trimmed`, `context_focus`, `comparison_sources`, `session_config`, `context_usage`, `text_delta`, `thought_delta`, `tool_status`, `permission_request`, `tool_call`, `external_read`, `turn_done`, `error` ([protocol.ts:75-94](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/shared/protocol.ts#L75-L94)) |

`tool_event` and `tool_done` go from the service worker to the panel only, so they are not in this file. The service worker also adds `replaced` to a `session_started` that the helper sent on its own, and the panel then saves the chat's new agent id ([background.js:287-293](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/extension/background.js#L287-L293)) ([panel.js:2289-2294](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/extension/panel.js#L2289-L2294)).

The helper checks the type and required fields of every incoming message ([helper.ts:188-217](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/helper/src/helper.ts#L188-L217)).

## The service worker is a router with ownership

- One helper serves every open panel. Each session belongs to the panel that started it, and other panels cannot use it ([background.js:40-44](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/extension/background.js#L40-L44)) ([background.js:448-450](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/extension/background.js#L448-L450)).
- A saved chat can be open in one panel at a time ([background.js:451-456](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/extension/background.js#L451-L456)).
- `tool_call` never reaches the panel. The service worker runs the tool, answers, and tells the panel that owns the chat how it went (`tool_event`) ([background.js:328-374](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/extension/background.js#L328-L374)).
- `settings` goes to the helper right after `hello`, and again when a setting changes ([background.js:111-137](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/extension/background.js#L111-L137)).
- The Options page asks the service worker for the provider list (`get_providers`). The service worker sends `settings` first, so the answer already counts a key saved a moment ago.
- A scheduled prompt has no panel, so the service worker owns its session. It answers that session's tool calls with an error and its permission requests with a denial ([background.js:317-326](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/extension/background.js#L317-L326)).

## Framing and limits

A frame is a 4-byte little-endian length followed by UTF-8 JSON ([nm.ts:1-11](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/helper/src/nm.ts#L1-L11)).

| Limit | Value | What happens above it |
| --- | --- | --- |
| Helper to Chrome, one message | 900 KiB | Text is split. Any other message becomes an error ([nm.ts:24-44](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/helper/src/nm.ts#L24-L44)) |
| Chrome to helper, one frame | 300 MB | The helper reports an error and stops reading ([nm.ts:64-69](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/helper/src/nm.ts#L64-L69)) |
| One uploaded attachment | 100 MB in at most 16 parts | Rejected ([helper.ts:92-94](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/helper/src/helper.ts#L92-L94)) ([helper.ts:875-886](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/helper/src/helper.ts#L875-L886)) |
| Tool call waiting for the extension | 60 seconds | The tool call fails ([browser-mcp.ts:464-474](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/helper/src/browser-mcp.ts#L464-L474)) |

Answer text is sent at once for the first chunk, then in batches of 30 ms or 16 KiB ([helper.ts:334-345](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/helper/src/helper.ts#L334-L345)).

## One question, start to finish

![A question travels from the panel to the AI adapter, page text is fetched on the way, and the answer streams back](../diagrams/one-question/one-question.svg)

The panel builds the prompt ([panel.js:3695-3738](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/extension/panel.js#L3695-L3738)), and the helper reads the shared tabs before it asks the model ([helper.ts:1008-1021](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/helper/src/helper.ts#L1008-L1021)). A tab it cannot read does not stop the question ([helper.ts:1012-1020](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/helper/src/helper.ts#L1012-L1020)).
