# Model routing for the AI Side Panel build

Checked on this machine 2026-10-17 using `agy models`, `opencode models` and the Codex model cache.

## Routing table (scores 1–5, relative to each other; my judgement, not benchmarks)
| Model | Harness / login | Cost | Intel | Taste | Best for |
|---|---|---|---|---|---|
| Opus 5.5 (orchestrator) | this Claude Code session | 1 | 5 | 4 | Contract, integration, final review, fixing seams |
| GPT-6.1 Sol | `codex exec -m gpt-6.1-sol` (ChatGPT) | 2 | 5 | 3 | Hard protocol and logic work: helper, `chrome.debugger` tools |
| Sonnet 5.5 | Claude subagent (Claude plan) | 3 | 4 | 4 | Panel UI, safety design, careful edits |
| Gemini 3.8 Flash (High) | `agy -p --model gemini-3.8-flash-high` (Google AI Pro) | 4 | 3–4 | 4 | Chrome/Google APIs, page extraction, on-device AI, voice |
| GPT-6 Luna | `codex exec -m gpt-6-luna` (ChatGPT) | 4 | 3 | 2 | Tests, stubs, mechanical code, triaging failures |
| Haiku 5.5 | Claude subagent (Claude plan) | 5 | 2–3 | 2 | Docs, manifest and config, small well-specified features |
| Muse Spark 1.3 contributor | `opencode run -m opencode/muse-spark-1.3-contributor-free` (free) | 5 | ? | ? | Throwaway items: fixture pages, injection test pages, sample data |

Notes:
- **No Gemini 3.8 Pro.** `agy models` lists only **3.8 Flash** (High/Medium/Low). Antigravity also lists Claude Sonnet 4.6 and Opus 4.6, which run on Google's quota, giving extra headroom.
- **Muse Spark is untested here.** The "contributor-free" tier may log prompts. Give it only non-sensitive, disposable work until its terms are checked and it has proven itself.

## Assignments
**Phase 0 (contract):** Opus. The native-messaging install script goes to Haiku.

**Phase 1 (panel chat)**
- Helper: ACP client, native messaging, provider switch → **GPT-6.1 Sol**. Errors here cascade into everything else.
- Side panel UI → **Sonnet 5.5**, because the result depends on taste.
- Page context, multi-tab and history tools → **Gemini 3.8 Flash High**, which knows the Chrome APIs.
- Helper unit tests and the stub agent → **GPT-6 Luna**.
- Fixture HTML pages → **Muse Spark**.
- Integration and end-to-end testing with 3 providers → **Opus**.

**Phase 2 (auto browse)**
- `chrome.debugger` browser tools → **GPT-6.1 Sol**.
- Safety: confirmations, blocklist, Stop button → **Sonnet 5.5**, reviewed by Opus.
- Prompt-injection test pages → **Muse Spark**.
- Running task evals → script. Triaging failures → **GPT-6 Luna**. Fixes → whoever owns that code.

**Phase 3 (extras)**
- Help-me-write and pointer prompting UI → **Sonnet 5.5**.
- On-device Chrome AI and voice → **Gemini 3.8 Flash High**.
- Address-bar keyword, tab groups, memory file → **GPT-6 Luna**.
- README and docs → **Haiku 5.5**.

**Every phase:** Opus reviews and merges, and **GPT-6.1 Sol** gives a cross-model second review, since a different model catches different bugs.

## Rules
- Each worker gets its own git worktree and branch, plus a scoped brief. `shared/protocol.ts` is read-only for workers.
- A worker's output is accepted only when its tests pass and Opus has reviewed it.
- Two failures on the same task: escalate one tier (Haiku/Muse → Luna/Gemini → Sonnet → Sol → Opus).
- Log one line per task in `ROUTING_LOG.md`: task, model, worked y/n.
