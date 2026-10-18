# Document prompt preparation

`context.ts` resolves explicit sections, chapters and physical page ranges before
calling the agent. Numbered outline entries take precedence. For unnumbered PDF
bookmarks, numbered Markdown lines identify the section's page and the bookmark
supplies its extent. Dotted table-of-contents entries and running page headers
are excluded. Without bookmarks, the next heading of the same or higher numeric
depth bounds the range.

Resolved excerpts are embedded Markdown resources, with their original physical
page markers and printed labels, sharing a 40,000-character budget per prompt.
Missing or unspecified references get a compact outline (at most 6,000 characters
per document). Excerpts ask the agent to answer directly and cite `[p. N]`.

`Helper.preconvertDocument(bytes, title)` and
`Helper.preconvertDocumentTab(sessionId, tabId)` are internal hooks for future
extension integration. Prompt receipt already invokes them, overlapping work
with session resume. Tab preparation uses the existing authenticated bridge
`/call` endpoint and `fetch_document`; ordinary tabs retain `get_page_text`
instructions. Concurrent tab preparations share their fetch, and cache lookup
and conversion share a pending promise by cache directory and document hash.
The shared protocol and browser bridge are unchanged.

PDF attachments accept up to 100 MB, matching the existing tab fetch limit;
other attachments keep their 20 MB limit. Native input frames keep their 300 MB
limit and now allocate the body once instead of concatenating it on every chunk.
This matters for the supplied 73,129,769-byte RLbook2020.pdf.

## Claude settings verified against the installed source

The Claude adapter environment sets `ENABLE_TOOL_SEARCH=false`, so MCP tools
load directly. In `@agentclientprotocol/claude-agent-acp/dist/acp-agent.js`, query
creation forwards the environment to the SDK. Its native Claude dependency
documents and implements `ENABLE_TOOL_SEARCH=false` as the off switch for tool
search and deferred loading.

That same adapter's query creation already forces `includePartialMessages: true`
**after** spreading `_meta.claudeCode.options`. Its `stream_event` handler forwards
`text_delta` events as `agent_message_chunk`, which the helper forwards as
`text_delta`. No extra `_meta` override is needed, and session/settings handling
was left untouched. Actual text streaming was verified below.

## Real Claude measurement (2026-10-18)

The scratchpad script `measure-speed.mjs --cold` starts the built helper using
4-byte little-endian native frames, removes `CLAUDECODE` and
`CLAUDE_CODE_ENTRYPOINT`, and sends the requested PDF attachment and three-bullet
section 6.5 prompt. `--cold` uses a fresh isolated document cache, retaining the
user's signed-in Claude account. Each run creates a new session; the second
reuses the warm adapter and converted document. Times start before framing and
sending the prompt, so they include the large attachment's transport time.

| Run | document_ready | First text_delta | turn_done | Text chunks | Tool calls |
| --- | ---: | ---: | ---: | ---: | ---: |
| 1, fresh document cache | 13,085 ms | 15,123 ms | 17,343 ms | 59 | 0 |
| 2, cached document | 1,043 ms | 2,642 ms | 5,206 ms | 63 | 0 |

An earlier pair against the existing cache measured first text at 2,526 ms and
1,924 ms. Answers cited physical pages 153–154 (printed 131–132). Live browser-tab
transport was covered with a fake extension in node:test; a real extension was
not connected for the Claude benchmark.
