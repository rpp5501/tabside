# Helper

Verified against `main` @ `0b10760`

This page covers the Node process that runs the AI adapters: providers, sessions, permissions, idling and its files. How it fills a prompt is on [Documents and context](Documents-and-context.md).

## Entry points

`dist/helper/src/index.js` has four modes ([index.ts:1-15](https://github.com/rpp5501/ai-side-panel/blob/0b107608f863414e293794d7ec98c78576fe7e9c/helper/src/index.ts#L1-L15)):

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

Sources: ([providers.ts:47-74](https://github.com/rpp5501/ai-side-panel/blob/0b107608f863414e293794d7ec98c78576fe7e9c/helper/src/providers.ts#L47-L74)) ([panel.js:7-13](https://github.com/rpp5501/ai-side-panel/blob/0b107608f863414e293794d7ec98c78576fe7e9c/extension/panel.js#L7-L13)). A key can come from the environment or, on Windows, from the user's registry environment ([providers.ts:54-60](https://github.com/rpp5501/ai-side-panel/blob/0b107608f863414e293794d7ec98c78576fe7e9c/helper/src/providers.ts#L54-L60)).

An adapter gets a short list of operating system variables. The two API providers also get their own key ([providers.ts:97-106](https://github.com/rpp5501/ai-side-panel/blob/0b107608f863414e293794d7ec98c78576fe7e9c/helper/src/providers.ts#L97-L106)).

`openai-acp.js` has no tools. It answers from the text and images in the prompt, and keeps its chats on disk for 30 days ([openai-acp.ts:1-4](https://github.com/rpp5501/ai-side-panel/blob/0b107608f863414e293794d7ec98c78576fe7e9c/helper/src/openai-acp.ts#L1-L4)) ([openai-acp.ts:31-38](https://github.com/rpp5501/ai-side-panel/blob/0b107608f863414e293794d7ec98c78576fe7e9c/helper/src/openai-acp.ts#L31-L38)).

## Sessions

- A new session gets an empty temporary folder as its working directory ([helper.ts:476-486](https://github.com/rpp5501/ai-side-panel/blob/0b107608f863414e293794d7ec98c78576fe7e9c/helper/src/helper.ts#L476-L486)).
- Reopening a chat uses the adapter's `session/resume`, or `session/load` where resume is missing ([helper.ts:558-560](https://github.com/rpp5501/ai-side-panel/blob/0b107608f863414e293794d7ec98c78576fe7e9c/helper/src/helper.ts#L558-L560)).
- A session that never finished a turn is replaced by a new one, because the agent stored nothing ([helper.ts:456-474](https://github.com/rpp5501/ai-side-panel/blob/0b107608f863414e293794d7ec98c78576fe7e9c/helper/src/helper.ts#L456-L474)).
- Closing a chat cancels its running turn first, so an old answer cannot stream into a reopened chat ([helper.ts:610-634](https://github.com/rpp5501/ai-side-panel/blob/0b107608f863414e293794d7ec98c78576fe7e9c/helper/src/helper.ts#L610-L634)).

All providers get the same answer guide. Adapters that accept a system prompt get it there, Codex gets it as developer instructions, and any other adapter gets it in the first turn ([helper.ts:16-24](https://github.com/rpp5501/ai-side-panel/blob/0b107608f863414e293794d7ec98c78576fe7e9c/helper/src/helper.ts#L16-L24)) ([providers.ts:107-110](https://github.com/rpp5501/ai-side-panel/blob/0b107608f863414e293794d7ec98c78576fe7e9c/helper/src/providers.ts#L107-L110)).

## Permissions

The helper answers the adapter's permission requests in this order ([helper.ts:876-919](https://github.com/rpp5501/ai-side-panel/blob/0b107608f863414e293794d7ec98c78576fe7e9c/helper/src/helper.ts#L876-L919)):

1. With PC access off, anything that is not one of this project's browser tools is rejected.
2. Reading tools are allowed without asking, unless the user turned that off.
3. Dry run actions are allowed, because they change nothing. Scrolling is allowed in Act mode.
4. Other actions in Act mode show an Allow card.

A tool is recognised only by the name the adapter supplies, never by the model's own arguments ([helper.ts:123-133](https://github.com/rpp5501/ai-side-panel/blob/0b107608f863414e293794d7ec98c78576fe7e9c/helper/src/helper.ts#L123-L133)).

With PC access off, Claude also starts without its file, shell and web tools ([helper.ts:46-52](https://github.com/rpp5501/ai-side-panel/blob/0b107608f863414e293794d7ec98c78576fe7e9c/helper/src/helper.ts#L46-L52)) ([helper.ts:487-493](https://github.com/rpp5501/ai-side-panel/blob/0b107608f863414e293794d7ec98c78576fe7e9c/helper/src/helper.ts#L487-L493)), and Codex starts with its shell and plugins disabled ([providers.ts:110-119](https://github.com/rpp5501/ai-side-panel/blob/0b107608f863414e293794d7ec98c78576fe7e9c/helper/src/providers.ts#L110-L119)). The two read different settings. See [Disagreements](Disagreements.md#open).

## Idling

Two timers are easy to confuse:

| Timer | Default | Set by | Effect |
| --- | --- | --- | --- |
| Adapter idle | 60 s, Gemini 600 s | `idleSeconds` in `config.json`; `0` disables it | Stops one adapter and suspends its chats ([acp.ts:14-17](https://github.com/rpp5501/ai-side-panel/blob/0b107608f863414e293794d7ec98c78576fe7e9c/helper/src/acp.ts#L14-L17)) ([helper.ts:385-406](https://github.com/rpp5501/ai-side-panel/blob/0b107608f863414e293794d7ec98c78576fe7e9c/helper/src/helper.ts#L385-L406)) |
| Helper idle | 1 minute after the last panel closes | Options: 1 minute, 15 minutes, Always | Disconnects the helper ([background.js:72-83](https://github.com/rpp5501/ai-side-panel/blob/0b107608f863414e293794d7ec98c78576fe7e9c/extension/background.js#L72-L83)) ([background.js:165-181](https://github.com/rpp5501/ai-side-panel/blob/0b107608f863414e293794d7ec98c78576fe7e9c/extension/background.js#L165-L181)) |

An adapter that supports neither resume nor load stays up while it has a chat ([helper.ts:387-392](https://github.com/rpp5501/ai-side-panel/blob/0b107608f863414e293794d7ec98c78576fe7e9c/helper/src/helper.ts#L387-L392)).

## Gemini start-up

The Gemini adapter is a one-file program that unpacks about 320 MB on each launch. The helper unpacks it once into a cache and reuses that ([pyi.ts:1-3](https://github.com/rpp5501/ai-side-panel/blob/0b107608f863414e293794d7ec98c78576fe7e9c/helper/src/pyi.ts#L1-L3)) ([acp.ts:107-126](https://github.com/rpp5501/ai-side-panel/blob/0b107608f863414e293794d7ec98c78576fe7e9c/helper/src/acp.ts#L107-L126)). A low-priority process prepares the cache after 1.5 idle seconds and pauses while the helper is busy ([prepare-gemini.ts:20-61](https://github.com/rpp5501/ai-side-panel/blob/0b107608f863414e293794d7ec98c78576fe7e9c/helper/src/prepare-gemini.ts#L20-L61)). Timings are in [Gemini startup](../gemini-startup.md).

## Files

Everything is under `%LOCALAPPDATA%\ai-side-panel`:

| Path | Content |
| --- | --- |
| `config.json` | Optional settings, below |
| `com.aisidepanel.helper.json` | Native host manifest, written by the installer ([install-native-host.ps1:13-30](https://github.com/rpp5501/ai-side-panel/blob/0b107608f863414e293794d7ec98c78576fe7e9c/scripts/install-native-host.ps1#L13-L30)) |
| `docs\` | Converted PDFs ([cache.ts:8-11](https://github.com/rpp5501/ai-side-panel/blob/0b107608f863414e293794d7ec98c78576fe7e9c/helper/src/docs/cache.ts#L8-L11)) |
| `pyi-cache\` | Unpacked Gemini adapter ([pyi.ts:103](https://github.com/rpp5501/ai-side-panel/blob/0b107608f863414e293794d7ec98c78576fe7e9c/helper/src/pyi.ts#L103)) |
| `nim-sessions\` | Chats of the two API providers ([openai-acp.ts:31-35](https://github.com/rpp5501/ai-side-panel/blob/0b107608f863414e293794d7ec98c78576fe7e9c/helper/src/openai-acp.ts#L31-L35)) |
| `external-mcp.json` | Port and token for terminal agents, only while that is on ([external-mcp.ts:18-20](https://github.com/rpp5501/ai-side-panel/blob/0b107608f863414e293794d7ec98c78576fe7e9c/helper/src/external-mcp.ts#L18-L20)) |
| `timing.log` | Latency log, emptied at start above 1 MB ([timing.ts:4-12](https://github.com/rpp5501/ai-side-panel/blob/0b107608f863414e293794d7ec98c78576fe7e9c/helper/src/timing.ts#L4-L12)) |

### config.json

A missing file means defaults. An invalid one is an error ([providers.ts:19-45](https://github.com/rpp5501/ai-side-panel/blob/0b107608f863414e293794d7ec98c78576fe7e9c/helper/src/providers.ts#L19-L45)).

| Field | Meaning | Default |
| --- | --- | --- |
| `geminiAcpPath` | Path to the Gemini adapter | none |
| `idleSeconds` | Adapter idle time | 60, Gemini 600 |
| `pcAccess` | PC access for Codex, and for other providers until the extension sends its setting | `false` |
| `contextChars` | Characters of page and PDF text per turn, by provider | see [Documents and context](Documents-and-context.md#budget) |
| `providers` | Replacement `command` and `args` by provider | none |
| `pyiCache` | Use the Gemini cache | on |
| `sweepStaleMei` | Delete the Gemini adapter's old temp folders at start | off |
| `assistantPrompt` | `off`, `append` or `replace` the answer guide; made for the benchmark | the guide is added |
