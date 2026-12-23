# Helper

Verified against `main` @ `e585770`

This page covers the Node process that runs the AI adapters: providers, sessions, permissions, idling and its files. How it fills a prompt is on [Documents and context](Documents-and-context.md).

## Entry points

`dist/helper/src/index.js` has four modes ([index.ts:1-15](https://github.com/rpp5501/ai-side-panel/blob/e585770dadfd82f840171fff5a0bbc911deecd11/helper/src/index.ts#L1-L15)):

| Argument | Purpose |
| --- | --- |
| none | Native messaging host, started by the browser |
| `--mcp` | Browser tools over stdio, for adapters without HTTP MCP |
| `--external-mcp` | Read-only tools for terminal agents |
| `--prepare-gemini` | Unpacks the Gemini adapter ahead of time |

## Providers

| Id | Label in the panel | Runs | Available when |
| --- | --- | --- | --- |
| `claude` | Claude | `claude-agent-acp` from `node_modules` | Dependencies are installed |
| `codex` | ChatGPT | `codex-acp` from `node_modules` | Dependencies are installed |
| `gemini` | Gemini | The executable named in `geminiAcpPath` | That setting exists |
| `nvidia` | Step 5 (NIM) | `openai-acp.js` | `NVIDIA_API_KEY` is set |
| `openrouter` | DeepSeek V4.1 Flash | `openai-acp.js` | `OPENROUTER_API_KEY` is set |

Sources: ([providers.ts:49-76](https://github.com/rpp5501/ai-side-panel/blob/b6e2234df7579c74babcdcfb8bcdf3025da07e2c/helper/src/providers.ts#L49-L76)) ([panel.js:7-13](https://github.com/rpp5501/ai-side-panel/blob/e585770dadfd82f840171fff5a0bbc911deecd11/extension/panel.js#L7-L13)). A key can come from the environment or, on Windows, from the user's registry environment ([providers.ts:56-62](https://github.com/rpp5501/ai-side-panel/blob/b6e2234df7579c74babcdcfb8bcdf3025da07e2c/helper/src/providers.ts#L56-L62)).

An adapter gets a short list of operating system variables. The two API providers also get their own key ([providers.ts:136-145](https://github.com/rpp5501/ai-side-panel/blob/b6e2234df7579c74babcdcfb8bcdf3025da07e2c/helper/src/providers.ts#L136-L145)).

`openai-acp.js` has no tools. It answers from the text and images in the prompt, and keeps its chats on disk for 30 days ([openai-acp.ts:1-4](https://github.com/rpp5501/ai-side-panel/blob/e585770dadfd82f840171fff5a0bbc911deecd11/helper/src/openai-acp.ts#L1-L4)) ([openai-acp.ts:32-49](https://github.com/rpp5501/ai-side-panel/blob/e585770dadfd82f840171fff5a0bbc911deecd11/helper/src/openai-acp.ts#L32-L49)).

## Sessions

- A new session gets an empty temporary folder as its working directory ([helper.ts:668-678](https://github.com/rpp5501/ai-side-panel/blob/b6e2234df7579c74babcdcfb8bcdf3025da07e2c/helper/src/helper.ts#L668-L678)).
- Reopening a chat uses the adapter's `session/resume`, or `session/load` where resume is missing ([helper.ts:755-757](https://github.com/rpp5501/ai-side-panel/blob/b6e2234df7579c74babcdcfb8bcdf3025da07e2c/helper/src/helper.ts#L755-L757)).
- A session that never finished a turn is replaced by a new one, because the agent stored nothing ([helper.ts:642-666](https://github.com/rpp5501/ai-side-panel/blob/b6e2234df7579c74babcdcfb8bcdf3025da07e2c/helper/src/helper.ts#L642-L666)).
- What a chat has already sent is recorded only when a turn ends normally. After Stop or an error, the next question sends the pages again ([helper.ts:1295-1303](https://github.com/rpp5501/ai-side-panel/blob/b6e2234df7579c74babcdcfb8bcdf3025da07e2c/helper/src/helper.ts#L1295-L1303)).
- If an API provider's saved chat is missing or damaged, the user is told, and the model is told once ([helper.ts:574-589](https://github.com/rpp5501/ai-side-panel/blob/b6e2234df7579c74babcdcfb8bcdf3025da07e2c/helper/src/helper.ts#L574-L589)) ([openai-acp.ts:235-259](https://github.com/rpp5501/ai-side-panel/blob/e585770dadfd82f840171fff5a0bbc911deecd11/helper/src/openai-acp.ts#L235-L259)).
- Closing a chat cancels its running turn first, so an old answer cannot stream into a reopened chat ([helper.ts:810-841](https://github.com/rpp5501/ai-side-panel/blob/b6e2234df7579c74babcdcfb8bcdf3025da07e2c/helper/src/helper.ts#L810-L841)).

All providers get the same answer guide. Adapters that accept a system prompt get it there, Codex gets it as developer instructions, and any other adapter gets it in the first turn ([helper.ts:17-25](https://github.com/rpp5501/ai-side-panel/blob/e585770dadfd82f840171fff5a0bbc911deecd11/helper/src/helper.ts#L17-L25)) ([providers.ts:147-150](https://github.com/rpp5501/ai-side-panel/blob/b6e2234df7579c74babcdcfb8bcdf3025da07e2c/helper/src/providers.ts#L147-L150)).

## Which models are offered

The list comes from the Claude Code or Codex program that the adapter runs, not from this project. When the adapter starts, the helper compares the user's own `claude` or `codex` on `PATH` with the bundled one and runs the newest, if the major version is the same. For Codex it also checks the copy inside the ChatGPT desktop app, which the Microsoft Store updates, and the copy that Codex's background service updates itself ([providers.ts:107-137](https://github.com/rpp5501/ai-side-panel/blob/b6e2234df7579c74babcdcfb8bcdf3025da07e2c/helper/src/providers.ts#L107-L137)). New models therefore appear once that program updates and the adapter restarts.

If the user's copy does not start, the helper uses the bundled one until it restarts itself ([acp.ts:116-125](https://github.com/rpp5501/ai-side-panel/blob/b6e2234df7579c74babcdcfb8bcdf3025da07e2c/helper/src/acp.ts#L116-L125)) ([helper.ts:695-703](https://github.com/rpp5501/ai-side-panel/blob/b6e2234df7579c74babcdcfb8bcdf3025da07e2c/helper/src/helper.ts#L695-L703)). A provider override in `config.json` skips all of this.

## Permissions

The helper answers the adapter's permission requests in this order ([helper.ts:1366-1410](https://github.com/rpp5501/ai-side-panel/blob/b6e2234df7579c74babcdcfb8bcdf3025da07e2c/helper/src/helper.ts#L1366-L1410)):

1. With PC access off, anything that is not one of this project's browser tools is rejected.
2. Reading tools are allowed without asking, unless the user turned that off.
3. Dry run actions are allowed, because they change nothing. Scrolling is allowed in Act mode.
4. Other actions in Act mode show an Allow card.

A tool is recognised only by the name the adapter supplies, never by the model's own arguments ([helper.ts:148-158](https://github.com/rpp5501/ai-side-panel/blob/b6e2234df7579c74babcdcfb8bcdf3025da07e2c/helper/src/helper.ts#L148-L158)).

With PC access off, each provider also starts with less:

- **Claude** gets one built-in tool, web search, from an allowlist. A tool that a newer Claude Code adds stays out ([helper.ts:66-73](https://github.com/rpp5501/ai-side-panel/blob/b6e2234df7579c74babcdcfb8bcdf3025da07e2c/helper/src/helper.ts#L66-L73)).
- **ChatGPT** starts with its shell, plugins and ChatGPT apps off, in a read-only sandbox ([providers.ts:147-160](https://github.com/rpp5501/ai-side-panel/blob/b6e2234df7579c74babcdcfb8bcdf3025da07e2c/helper/src/providers.ts#L147-L160)). Codex merges the panel's settings with the user's `config.toml`, so each MCP server found there is turned off by name ([providers.ts:98-105](https://github.com/rpp5501/ai-side-panel/blob/b6e2234df7579c74babcdcfb8bcdf3025da07e2c/helper/src/providers.ts#L98-L105)).

The Options switch wins over `config.json` ([acp.ts:93](https://github.com/rpp5501/ai-side-panel/blob/b6e2234df7579c74babcdcfb8bcdf3025da07e2c/helper/src/acp.ts#L93)). When it changes:

- **ChatGPT:** its adapter reads these settings only when it starts, so the helper replaces it. Open chats move to the new one with their next message, and a running answer finishes on the old one ([helper.ts:481-500](https://github.com/rpp5501/ai-side-panel/blob/b6e2234df7579c74babcdcfb8bcdf3025da07e2c/helper/src/helper.ts#L481-L500)). Commands Codex runs without asking are not stopped until that answer ends.
- **Claude and Gemini:** open chats keep the setting they started with.

While access is off, the panel is not offered Codex's Mode, because that is its sandbox setting ([helper.ts:75-82](https://github.com/rpp5501/ai-side-panel/blob/b6e2234df7579c74babcdcfb8bcdf3025da07e2c/helper/src/helper.ts#L75-L82)).

## Loop hints

When a model repeats itself within one turn, the helper adds a hint to the tool result. It never blocks a call ([loop-guard.ts:134-221](https://github.com/rpp5501/ai-side-panel/blob/e585770dadfd82f840171fff5a0bbc911deecd11/helper/src/loop-guard.ts#L134-L221)).

| Trigger | Count in one turn |
| --- | --- |
| Same call, same result (not `click` or `type`) | 3 |
| Searches without a match | 3 |
| Page loads that fail | 2 for one site, 3 in total |
| Actions on outdated element references | 2 |
| The user refused, or the tool is not available | 1 |

## Idling

Two timers are easy to confuse:

| Timer | Default | Set by | Effect |
| --- | --- | --- | --- |
| Adapter idle | 60 s, Gemini 600 s | `idleSeconds` in `config.json`; `0` disables it | Stops one adapter and suspends its chats ([acp.ts:14-17](https://github.com/rpp5501/ai-side-panel/blob/e585770dadfd82f840171fff5a0bbc911deecd11/helper/src/acp.ts#L14-L17)) ([helper.ts:530-554](https://github.com/rpp5501/ai-side-panel/blob/b6e2234df7579c74babcdcfb8bcdf3025da07e2c/helper/src/helper.ts#L530-L554)) |
| Helper idle | 1 minute after the last panel closes | Options: 1 minute, 15 minutes, Always | Disconnects the helper ([background.js:72-83](https://github.com/rpp5501/ai-side-panel/blob/e585770dadfd82f840171fff5a0bbc911deecd11/extension/background.js#L72-L83)) ([background.js:165-181](https://github.com/rpp5501/ai-side-panel/blob/e585770dadfd82f840171fff5a0bbc911deecd11/extension/background.js#L165-L181)) |

An adapter that supports neither resume nor load stays up while it has a chat ([helper.ts:533-540](https://github.com/rpp5501/ai-side-panel/blob/b6e2234df7579c74babcdcfb8bcdf3025da07e2c/helper/src/helper.ts#L533-L540)).

## Gemini start-up

The Gemini adapter is a one-file program that unpacks about 320 MB on each launch. The helper unpacks it once into a cache and reuses that ([pyi.ts:1-3](https://github.com/rpp5501/ai-side-panel/blob/e585770dadfd82f840171fff5a0bbc911deecd11/helper/src/pyi.ts#L1-L3)) ([acp.ts:112-141](https://github.com/rpp5501/ai-side-panel/blob/b6e2234df7579c74babcdcfb8bcdf3025da07e2c/helper/src/acp.ts#L112-L141)). A low-priority process prepares the cache after 1.5 idle seconds and pauses while the helper is busy ([prepare-gemini.ts:20-61](https://github.com/rpp5501/ai-side-panel/blob/e585770dadfd82f840171fff5a0bbc911deecd11/helper/src/prepare-gemini.ts#L20-L61)). Timings are in [Gemini startup](../gemini-startup.md).

## Files

Everything is under `%LOCALAPPDATA%\ai-side-panel`:

| Path | Content |
| --- | --- |
| `config.json` | Optional settings, below |
| `com.aisidepanel.helper.json` | Native host manifest, written by the installer ([install-native-host.ps1:13-30](https://github.com/rpp5501/ai-side-panel/blob/e585770dadfd82f840171fff5a0bbc911deecd11/scripts/install-native-host.ps1#L13-L30)) |
| `docs\` | Converted PDFs ([cache.ts:8-11](https://github.com/rpp5501/ai-side-panel/blob/e585770dadfd82f840171fff5a0bbc911deecd11/helper/src/docs/cache.ts#L8-L11)) |
| `pyi-cache\` | Unpacked Gemini adapter ([pyi.ts:103](https://github.com/rpp5501/ai-side-panel/blob/e585770dadfd82f840171fff5a0bbc911deecd11/helper/src/pyi.ts#L103)) |
| `nim-sessions\` | Chats of the two API providers ([openai-acp.ts:32-38](https://github.com/rpp5501/ai-side-panel/blob/e585770dadfd82f840171fff5a0bbc911deecd11/helper/src/openai-acp.ts#L32-L38)) |
| `external-mcp.json` | Port and token for terminal agents, only while that is on ([external-mcp.ts:18-20](https://github.com/rpp5501/ai-side-panel/blob/e585770dadfd82f840171fff5a0bbc911deecd11/helper/src/external-mcp.ts#L18-L20)) |
| `timing.log` | Latency log, emptied at start above 1 MB. Also turn traces, if switched on in the panel ([timing.ts:4-12](https://github.com/rpp5501/ai-side-panel/blob/e585770dadfd82f840171fff5a0bbc911deecd11/helper/src/timing.ts#L4-L12)) ([timing.ts:15-47](https://github.com/rpp5501/ai-side-panel/blob/e585770dadfd82f840171fff5a0bbc911deecd11/helper/src/timing.ts#L15-L47)) |

### config.json

A missing file means defaults. An invalid one is an error ([providers.ts:21-47](https://github.com/rpp5501/ai-side-panel/blob/b6e2234df7579c74babcdcfb8bcdf3025da07e2c/helper/src/providers.ts#L21-L47)).

| Field | Meaning | Default |
| --- | --- | --- |
| `geminiAcpPath` | Path to the Gemini adapter | none |
| `idleSeconds` | Adapter idle time | 60, Gemini 600 |
| `pcAccess` | PC access until the extension sends its setting, which then wins | `false` |
| `contextChars` | Characters of page and PDF text per turn, by provider | see [Documents and context](Documents-and-context.md#budget) |
| `providers` | Replacement `command` and `args` by provider | none |
| `pyiCache` | Use the Gemini cache | on |
| `sweepStaleMei` | Delete the Gemini adapter's old temp folders at start | off |
| `assistantPrompt` | `off`, `append` or `replace` the answer guide; made for the benchmark | the guide is added |
