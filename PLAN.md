# AI Side Panel: build plan

## Goal
A Chrome/Thorium/Edge extension that offers most of what Gemini in Chrome does, using the user's own **Claude, ChatGPT or Gemini** subscription login (no API keys). The same helper program will later power PdfCraft's chat panel.

## What's already proven (2026-10-17, on this machine)
- `claude-agent-acp`, `codex-acp` and Google's `agy-acp-server` all speak ACP (Agent Client Protocol).
- Claude and ChatGPT completed a full ACP session that included calling a stand-in MCP tool. Gemini is waiting on its one-time Google sign-in.

## Architecture
```
side panel (extension, MV3) ⇄ native messaging ⇄ helper (Node/TypeScript)
                                                 ├─ ACP client → claude-agent-acp / codex-acp / agy-acp-server
                                                 └─ MCP server "browser" → tool calls forwarded back to the extension
extension executes tools: chrome.tabs / scripting / debugger / history / tabGroups
```
- **Helper language: TypeScript.** The official ACP TS SDK exists and the Claude and Codex adapters already need Node. PdfCraft can reuse the helper later, or use the Rust ACP crate.
- **Contract first:** `shared/protocol.ts` defines every message (panel ⇄ helper) and every browser-tool schema. It is written before any parallel work starts, so the workstreams can't drift apart.

## Phases and parallel workstreams

### Phase 0: Scaffold and contract (me, alone; ~1–2 h) — DONE 2026-10-17
Set up the repo, `shared/protocol.ts`, the extension manifest, the helper skeleton, and a Windows native-messaging install script (registry key + host manifest).

### Phase 1: Panel chat MVP (3 agents in parallel; ~0.5–1 day)
| Agent | Builds | Done when |
|---|---|---|
| A: Helper | Native-messaging I/O, ACP client (spawn the adapter, initialize/auth/session/prompt, stream updates, handle permission requests), provider switching, sign-in status | Unit tests pass against the stub agent; a manual run works with Claude and Codex |
| B: Panel UI | Side panel: chat with streamed markdown, provider picker with sign-in dot, Allow/Deny cards, Stop button, @-mention tabs | Renders and drives the helper through the contract, using a mock helper |
| C: Page context | Content extraction (readable text, selection, accessibility tree), multi-tab context, history search tool | Tools return correct results on fixture pages |
| Me: integrate | Wire A+B+C together, end-to-end test with all 3 providers, fix the seams | Ask about the current page and get a correct answer from Claude, ChatGPT and Gemini |

### Phase 2: Auto browse (2 agents + me; ~2–4 days, mostly tuning)
- **D, browser tools:** `chrome.debugger`-based navigate / click / type / scroll / screenshot / read page, all confined to a dedicated colored tab group.
- **E, safety:** confirmations before purchase, post, send or delete; a blocklist of sensitive domains; a prompt-injection test page; a Stop button that kills the agent session.
- **Read-only by default:** an Options toggle "Let the AI click, type and navigate in your tabs", off by default. While it is off, the mutating tools are not listed to the agent at all (not just prompted for), and the helper rejects them if called anyway. Permission matching trusts only adapter-supplied tool names, never tool arguments.
- **Me:** task evals on ~10 real tasks for each provider, then iterate. This part doesn't parallelize well.

### Phase 3: Extras (up to 3 agents; ~3–5 days)
Skills (saved prompts), help-me-write on text fields, point-at-element prompting, the `ai` address-bar keyword, a local memory file, tab grouping, Chrome on-device Summarizer/Prompt API, voice dictation, and later WebMCP.

## Estimate (wall-clock)
| Milestone | Time |
|---|---|
| Phase 1 demo (chat about pages, 3 providers) | **~1 day** |
| Phase 2 usable auto browse | **+2–4 days** |
| Phase 3 most extras | **+3–5 days** |
| **Total** | **~1–2 weeks** to something solid |

What parallel agents can't speed up:
- Steps only the user can do: sign-ins, loading the unpacked extension, clicking Chrome permission prompts, judging results on real sites.
- Auto-browse reliability tuning, which is a serial try-and-fix loop.
- Integration seams, which the shared contract shrinks but doesn't remove.
- Cost: each parallel agent uses the user's Claude plan quota.

## Verification
- **Automated:** helper unit tests against a stub ACP agent, and tool tests on local fixture HTML pages.
- **Manual each phase:** load the unpacked extension in Chrome, then ask the same 5 questions through each provider.
- **Phase 2:** the task eval list, plus the prompt-injection page must not cause any action without an Allow.

## Open decisions
- Repo location and name, and whether it goes on GitHub (default: local `C:\Users\you\ai-side-panel`, private).
- Gemini: finish the one-time sign-in before Phase 1 integration.

### Phase D: Slim + distribute as an add-on package (after Phase 1.5)
Measured 2026-10-17 (working-set RAM): helper idle ~70 MB; open session ~620 MB (Claude) / ~625 MB (ChatGPT);
no content scripts, so page loads are unaffected.
1. Slim: launch adapters directly (no `npx`/`cmd` wrappers, ~-150 MB); background disconnects the helper when no panel is open (0 MB idle). Target ~400 MB per open chat.
2. Package: packed extension with a fixed ID + Windows installer that registers the native host for Chrome/Edge/Thorium (reuses scripts/install-native-host.ps1) and checks Claude Code / Codex / Antigravity are installed.
3. Distribute: Chrome Web Store (unlisted) for one-click install in Chrome and Thorium without the developer-mode warning; GitHub release as fallback.
4. Optional: a small, generic upstream PR to Thorium only if needed (e.g. pre-installing an extension); no AI-specific browser patches.

### Phase 1.6: Context engine, PDF → Markdown, screen sharing, permission policy (before Phase 2)
Prompted by a real failure: "summarize 7.1" on a PDF tab ran >5 min. get_page_text can't read Chrome's PDF viewer,
so the agent fell back to recursive PowerShell searches of the user's disk, with a permission prompt per command.
1. **PDF → Markdown (helper).** Convert once and cache by SHA-256 under %LOCALAPPDATA%\ai-side-panel\docs\:
   headings from bookmarks (font-size fallback), `<!-- p. N -->` page markers. Sources: file:// read by the helper,
   http(s) fetched by the extension, PDF attachments converted instead of sent as blobs.
2. **Document tools (agentic search, no vector DB):** doc_outline (TOC + page ranges), doc_search (keyword, page + snippet),
   doc_read (section id like "7.1" or a page range, as Markdown). Multiple docs per chat (docId). Read-only, auto-allowed.
3. **Citations:** agents cite `[p. N]`; the panel links them to the PDF tab at #page=N.
4. **Screen sharing:** a "Share screen" button using Chrome's own picker (getDisplayMedia / desktopCapture): screen,
   window or tab; while sharing, each sent message attaches one downscaled frame as an image. User-controlled indicator + Stop.
5. **Permission policy + settings page:** reading tools auto-allowed by default; agents' own shell/file/computer-use tools
   denied for panel chats (helper auto-denies non-aisp permission requests and disables tools where the adapter supports it);
   an off-by-default toggle for PC access. Phase 2 actions (click/type/buy) always ask.
6. **Later:** cached chapter summaries, graphify-style concept graph across documents, OCR for scanned PDFs, early Gemini sign-in check.
Routing: helper doc engine → Sonnet 5.5; extension (screen share, citations, settings) → Gemini 3.8 Flash; permission policy →
GPT-5.6 Luna or GPT-6.1 Sol after its usage reset; contract + integration + real tests → Opus.
