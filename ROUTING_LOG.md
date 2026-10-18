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
