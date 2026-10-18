# Routing log

| Date | Task | Model (harness) | Worked? | Note |
|---|---|---|---|---|
| 2026-10-17 | P1 fixture pages | Muse Spark 1.3 contributor (opencode) | no | "Model has been deprecated", although `opencode models` still lists it; escalated |
| 2026-10-17 | P1 fixture pages | GPT-6 Luna (codex exec) | yes | All markers correct; the Codex sandbox blocked `git commit` in the worktree, so Opus committed it |
| 2026-10-17 | P1 helper | GPT-6.1 Sol (codex exec) | yes | 17/17 tests (re-run by Opus); loopback + timing-safe token; sandbox blocked commit, so Opus committed. Note: env allowlist drops CODEX_HOME/CLAUDE_CONFIG_DIR |
| 2026-10-17 | P1 background + tools | Gemini 3.8 Flash High (agy -p) | yes | Committed itself (agy has no git sandbox); stayed in scope; injected functions self-contained; claimed unit tests weren't committed |
| 2026-10-17 | P1 panel UI | Sonnet 5.5 (Claude subagent) | yes | Mock flow tested in a browser; touched only its own files; no innerHTML; not yet run as a loaded extension |
| 2026-10-17 | P1 integration + real-provider test | Opus 5.5 | yes | Claude ✅ and ChatGPT ✅ read a fixture page via the browser MCP tool. Fixed a Codex tool-name collision ("browser"). Gemini sign-in URL surfaced correctly; waiting on the user's sign-in |
| 2026-10-17 | P1.5 helper: config + attachments | GPT-6.1 Sol (codex exec) | yes | 41/41 tests; sandbox blocked commit, so Opus committed |
| 2026-10-17 | P1.5 panel: settings bar + attachments | Gemini 3.8 Flash High (agy -p) | yes | Mock-tested via CDP; committed itself; no innerHTML |
| 2026-10-17 | P1.5 real e2e (Thorium outside package) | Opus 5.5 | yes | Claude model→haiku, Codex effort→low; both read a text file + image attachment |
| 2026-10-17 | PD helper slimming (direct launch, HTTP MCP, idle suspend/resume) | GPT-6.1 Sol (codex exec) | yes | 57/57 tests; real agents: RAM/chat 617→386 MB (Claude), 626→397 MB (ChatGPT); resume keeps context; sandbox blocked commit, so Opus committed |
| 2026-10-17 | PD panel idle release + adaptive redraw | Opus 5.5 | yes | Helper released 60 s after last panel closes |
| 2026-10-17 | P1.6 docs engine, lean sessions, render, ext (4 branches) + integration | Gemini 3.8 Flash High (agy -p) | yes | Merged in order; 79 tests; render-check 4/4 |
| 2026-10-18 | P1.6 fixes: citations, first doc_read race, read-tool prompts | Gemini 3.8 Flash High (agy -p) | partly | 84 tests; Opus found permission matching trusted tool arguments and loose titles (auto-allow / PC-access bypass), fixed and anchored |
| 2026-10-18 | P1.6 panel: history, citation links, share screen, doc chip | Gemini 3.8 Flash High (agy -p) | yes | No innerHTML; Opus fixed double-hash citation URL |
| 2026-10-18 | Speed pass (first words < 5 s) | Gemini 3.8 Flash High → GPT-6.1 Sol (codex exec) | yes (Sol) | Gemini made no changes, stopped; Sol: context injection + ENABLE_TOOL_SEARCH=false; Opus replaced its duplicate tab-fetch path (broke citation links) with the bridge cache; 95 tests |
| 2026-10-18 | Real e2e in Chrome (Thorium removed): CDP pipe + Extensions.loadUnpacked, launched via WMI | Opus 5.5 | yes | RLbook2020.pdf §6.5: Claude first words 2.2 s / 2.6 s, done ~5 s (was 14 s warm); Gemini 7.8 s first words; no tool calls or prompts |
