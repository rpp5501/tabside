# Document prompt preparation

`context.ts` resolves explicit sections, chapters and physical page ranges before
calling the agent. Numbered outline entries take precedence. For unnumbered PDF
bookmarks, numbered Markdown lines identify the section's page and the bookmark
supplies its extent. Dotted table-of-contents entries and running page headers
are excluded. Without bookmarks, the next heading of the same or higher numeric
depth bounds the range.

Resolved excerpts are embedded Markdown resources, with their original physical
page markers and printed labels, sharing one character budget per prompt with web page
text. The budget depends on the provider (`contextBudget` in `providers.ts`). A
document that fits is included whole.
Missing or unspecified references get a compact outline (at most 6,000 characters
per document). NVIDIA and OpenRouter models have no document tools, so they get
the start of the text instead. Excerpts ask the agent to answer directly and cite `[p. N]`.

`Helper.preconvertDocument(bytes, title)` converts attachments as soon as a
prompt arrives, overlapping with session resume. PDF tabs go through
`BrowserBridge.tabDocId`, the same per-tab cache the doc tools use, so a tab is
fetched and converted once per session; the text of ordinary tabs is read up
front and included too. Cache lookup and conversion share a pending promise by document hash.

PDF attachments accept up to 100 MB (limits for PDFs in tabs are in the
[wiki](../../../docs/wiki/Documents-and-context.md#where-text-comes-from));
other attachments keep their 20 MB limit. Native input frames keep their 300 MB
limit and now allocate the body once instead of concatenating it on every chunk.
This matters for the supplied 73,129,769-byte RLbook2020.pdf.

## Page images: scanned and equation pages

PDF text garbles math (`x 2` for x², `X` for ∑, fraction and radical bars lost),
so `isMathDense` (page-quality.ts) flags text pages with 20+ isolated letters,
operators, sub/superscript baseline shifts and math symbols making up 15%+ of
their items (monospace code excluded). On 957 pages of real lecture notes,
papers, quizzes and slides that caught 89% of pages set in TeX math fonts; the
misses were pages with only inline math, whose text reads fine.

Those pages keep their text, and image-capable providers also get rendered
page images from `buildPageImageBlocks` (context.ts): pages the question names
(directly or through a section or chapter), then the page in view, then, when
nothing is named, the pages nearest it. Scanned and equation pages share one
budget of 6 images / 4 MB per prompt, minus any images the user attached. Each
document gets a note listing what was attached and what was left out.
Text-only providers get no images and no equation note.

Live check (Claude, 2026-10-20): a problem set whose `f(x) = √(x + 7)` has its
radical drawn as a path, as TeX draws it, so the text reads `f(x) = x + 7`.
Asked for f(2), the build without page images answered 11 (it guessed x² + 7);
with them, 3.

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
