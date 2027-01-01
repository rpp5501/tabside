# Helper

Verified against `claude/project-thread-201znr` @ `f075060`

This page covers the Node process that runs the AI adapters: providers, sessions, permissions, idling and its files. How it fills a prompt is on [Documents and context](Documents-and-context.md).

## Entry points

`dist/helper/src/index.js` has five modes ([index.ts:1-15](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/helper/src/index.ts#L1-L15)):

| Argument | Purpose |
| --- | --- |
| none | Native messaging host, started by the browser |
| `--mcp` | Browser tools over stdio, for adapters without HTTP MCP |
| `--external-mcp` | Read-only tools for terminal agents |
| `--prepare-gemini` | Unpacks the Gemini adapter ahead of time |
| `--gemini-engine` | Runs Gemini's engine for its program, see [Gemini start-up](#gemini-start-up) |

## Providers

| Id | Label in the panel | Runs | Available when |
| --- | --- | --- | --- |
| `claude` | Claude | `claude-agent-acp` from `node_modules` | Dependencies are installed |
| `codex` | ChatGPT | `codex-acp` from `node_modules` | Dependencies are installed |
| `gemini` | Gemini | The executable named in Settings or `geminiAcpPath` | A program is there |
| `nvidia` | NVIDIA | `openai-acp.js` | A key is saved in Settings, or `NVIDIA_API_KEY` is set |
| `openrouter` | OpenRouter | `openai-acp.js` | A key is saved in Settings, or `OPENROUTER_API_KEY` is set |

Sources: ([providers.ts:49-75](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/helper/src/providers.ts#L49-L75)) ([panel.js:7-13](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/extension/panel.js#L7-L13)). What the user enters under "AI providers" in Settings comes with the `settings` message and wins (`setProviderSetup` in `helper/src/providers.ts`). A change replaces that provider's adapter, and open chats move to the new one with their next message. The panel shows a tab for the two API providers only while their key is saved in Settings. Without a saved key the helper still finds one in the environment or, on Windows, from the user's registry environment ([providers.ts:56-62](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/helper/src/providers.ts#L56-L62)).

An adapter gets a short list of operating system variables. The two API providers also get their own key ([providers.ts:175-184](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/helper/src/providers.ts#L175-L184)).

The models of NVIDIA and OpenRouter come from the service's own list (`helper/src/api-models.ts`), without the ones that cannot chat. The panel shows them in its model menu, grouped by maker, and remembers the choice. The last list is kept in `nim-sessions`, so a chat keeps its model when the list cannot be loaded. OpenRouter's list says whether a model takes pictures, which reasoning levels it has and how long its answers may be. NVIDIA's mostly gives names, so a model whose name does not suggest pictures is treated as text only. Until something else is chosen, NVIDIA uses Step 5 and OpenRouter uses DeepSeek V4.1 Flash, pinned to one endpoint.

`openai-acp.js` has no tools. It answers from the text and images in the prompt, and keeps its chats on disk for 30 days ([openai-acp.ts:1-4](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/helper/src/openai-acp.ts#L1-L4)) ([openai-acp.ts:32-49](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/helper/src/openai-acp.ts#L32-L49)).

## Sessions

- A new session gets an empty temporary folder as its working directory ([helper.ts:694-706](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/helper/src/helper.ts#L694-L706)).
- Reopening a chat uses the adapter's `session/resume`, or `session/load` where resume is missing ([helper.ts:785-787](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/helper/src/helper.ts#L785-L787)).
- When the helper or an AI program stops, the panel starts it again, reopens the chat and says so (`reconnectChat` in `extension/panel.js`). An answer that was being written keeps what had arrived.
- When a stopped adapter starts again, a chat that never got a message gets a new agent session instead of a resume. So does one whose first turn never finished, if the agent cannot find it ([helper.ts:631-681](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/helper/src/helper.ts#L631-L681)).
- What a chat has already sent is recorded only when a turn ends normally. After Stop or an error, the next question sends the pages again ([helper.ts:1336-1344](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/helper/src/helper.ts#L1336-L1344)).
- If an API provider's saved chat is missing or damaged when it is reopened, the panel sends its own saved messages, as text, to a new session ([helper.ts:795-798](https://github.com/rpp5501/ai-side-panel/blob/9a3d2f0fc7b0152b8de0fd6c3b96a850a1c7ea03/helper/src/helper.ts#L795-L798)) ([panel.js:2395-2411](https://github.com/rpp5501/ai-side-panel/blob/9a3d2f0fc7b0152b8de0fd6c3b96a850a1c7ea03/extension/panel.js#L2395-L2411)). If that happens to a chat that is open, after its adapter stopped, the user is told, and the model is told once ([helper.ts:598-611](https://github.com/rpp5501/ai-side-panel/blob/9a3d2f0fc7b0152b8de0fd6c3b96a850a1c7ea03/helper/src/helper.ts#L598-L611)) ([openai-acp.ts:243-267](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/helper/src/openai-acp.ts#L243-L267)).
- The API adapters keep no settings, so after such a restart the helper sets the chat's choices (Reasoning) again ([helper.ts:683-692](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/helper/src/helper.ts#L683-L692)).
- Closing a chat cancels its running turn first, so an old answer cannot stream into a reopened chat ([helper.ts:840-871](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/helper/src/helper.ts#L840-L871)).

All providers get the same answer guide. Adapters that accept a system prompt get it there, Codex gets it as developer instructions, and any other adapter gets it in the first turn ([helper.ts:17-27](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/helper/src/helper.ts#L17-L27)) ([providers.ts:186-189](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/helper/src/providers.ts#L186-L189)).

## Which models are offered

The list comes from the Claude Code or Codex program that the adapter runs, not from this project. When the adapter starts, the helper compares every copy it finds on the PC with the bundled one and runs the newest, if the major version is the same. It looks in these places (`installedClis` in `helper/src/providers.ts`):

| Where it came from | Where the helper looks |
|---|---|
| Anthropic's or OpenAI's own installer | `~\.local\bin`; `%LOCALAPPDATA%\Programs\OpenAI\Codex\bin` and the copy that Codex's background service updates |
| ChatGPT desktop app (`OpenAI.Codex` package) | The folder Windows recorded for the package, on any drive, and the copy the app puts in `%LOCALAPPDATA%\OpenAI\Codex\bin` |
| winget | Its `Links` folder |
| Scoop, Chocolatey, a release file named `claude.exe` or `codex.exe` | `PATH` |
| npm, pnpm, Yarn, nvm 1 | The `.cmd` file on `PATH`, which names the `node_modules` folder; npm's usual folder is also checked without it |
| nvm for Windows 2 | Its own launcher in `%LOCALAPPDATA%\Author Software\nvm\.shim`. nvm can refuse to start a program until you trust it there (`nvm firewall trust module claude`); until then the bundled one runs |
| Bun, Volta, fnm | Their folders for global packages |
| VS Code, Cursor and Windsurf | The Claude Code and ChatGPT extensions, which bring their own copy |

`PATH` means both the one Chrome started with and the one in the registry now, because Chrome keeps the old one until it restarts (`newPath`). In a `node_modules` folder the helper takes the package for the processor, such as `claude-code-win32-x64`: npm 12 and pnpm do not run install scripts, and then `claude-code\bin\claude.exe` is only a placeholder.

The Claude desktop app's own copy is left out: it has been [reported](https://github.com/anthropics/claude-code/issues/113459) to exit without a word when started from its folder. A copy inside WSL cannot be used either, because it is a Linux program. In both cases the bundled one runs.

For any other folder or file name, set the location under Settings, "AI providers". That copy runs whatever its version, as long as it answers `--version` (`chosenCli`). A `.cmd` file works too.

New models therefore appear once that program updates and the adapter restarts.

That search asks every copy for its version, which took about 0.4 s for Codex and 0.1 s for Claude on the Windows PC it was measured on (2026-12-29). So the helper remembers the last choice in `cli-choice.json` and runs it at once while that file's size and date, and the bundled version, are unchanged. It searches again 15 s later, in the background: a different copy that became the newest is used from the next start (`installedCliEnv` in `helper/src/providers.ts`).

If the user's copy does not start, the helper uses the bundled one until it restarts itself ([acp.ts:122-131](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/helper/src/acp.ts#L122-L131)) ([helper.ts:723-731](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/helper/src/helper.ts#L723-L731)). A provider override in `config.json` skips all of this.

## Permissions

The helper answers the adapter's permission requests in this order ([helper.ts:1410-1454](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/helper/src/helper.ts#L1410-L1454)):

1. With PC access off, anything that is not one of this project's browser tools, or Gemini's web search, is rejected.
2. Reading tools are allowed without asking, unless the user turned that off.
3. Dry run actions are allowed, because they change nothing. Scrolling is allowed in Act mode.
4. Other actions in Act mode show an Allow card.

Some AIs do not ask before an action, such as Claude in its `auto` mode, which is the default. The helper then shows the same card itself when the action arrives, and nothing happens on the page until the user answers (`approved` in `helper/src/browser-mcp.ts`).

A tool is recognised only by the name the adapter supplies, never by the model's own arguments ([helper.ts:156-166](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/helper/src/helper.ts#L156-L166)).

With PC access off, each provider also starts with less:

- **Claude** gets one built-in tool, web search, from an allowlist. A tool that a newer Claude Code adds stays out. A scheduled prompt gets none ([helper.ts:81](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/helper/src/helper.ts#L81)) ([helper.ts:73-80](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/helper/src/helper.ts#L73-L80)).
- **Gemini** keeps only its web search, and its Mode setting is set to Default and hidden, because its modes can approve every tool without asking (`leanGeminiMeta` in `helper/src/helper.ts`). Its own file tool could otherwise read the `.gemini` folder, where its sign-in files are. The Antigravity CLI ignores that list of tools, so for it the helper writes an agent file with the same list into the chat's folder (`lockDownFiles`). If that file can't be written, the chat does not start. MCP servers from the user's own Antigravity settings still start, and the helper refuses their tools unless those settings allow them without asking.
- **ChatGPT** starts with its shell, plugins and ChatGPT apps off, in a read-only sandbox ([providers.ts:186-199](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/helper/src/providers.ts#L186-L199)). Codex merges the panel's settings with the user's `config.toml`, so each MCP server found there is turned off by name. Servers written as one inline table (`mcp_servers = { … }`) are not found, so they stay on; `codex mcp add` does not write that form ([providers.ts:97-116](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/helper/src/providers.ts#L97-L116)).

A scheduled prompt is refused while PC access is on ([helper.ts:701-702](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/helper/src/helper.ts#L701-L702)).

The Options switch wins over `config.json` ([acp.ts:95](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/helper/src/acp.ts#L95)). When it changes:

- **ChatGPT:** its adapter reads these settings only when it starts, so the helper replaces it. Open chats move to the new one with their next message, and a running answer finishes on the old one ([helper.ts:498-517](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/helper/src/helper.ts#L498-L517)). Commands Codex runs without asking are not stopped until that answer ends.
- **Claude and Gemini:** open chats keep the setting they started with.

While access is off, the panel is not offered Codex's or Gemini's Mode, because Codex's is its sandbox setting ([helper.ts:83-90](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/helper/src/helper.ts#L83-L90)).

## Loop hints

When a model repeats itself within one turn, the helper adds a hint to the tool result. It never blocks a call ([loop-guard.ts:134-221](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/helper/src/loop-guard.ts#L134-L221)).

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
| Adapter idle | 60 s, Gemini 600 s, or the "Keep the AI ready" time if that is longer | Options: 1 minute, 15 minutes, Always. `idleSeconds` in `config.json` wins over it; `0` disables the timer | Stops one adapter and suspends its chats. The next message brings a chat back ([helper.ts:547-572](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/helper/src/helper.ts#L547-L572)) ([helper.ts:29-30](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/helper/src/helper.ts#L29-L30)) |
| Helper idle | 1 minute after the last panel closes, and never during an answer or a scheduled prompt | Options: 1 minute, 15 minutes, Always | Disconnects the helper ([background.js:77-88](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/extension/background.js#L77-L88)) ([background.js:173-189](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/extension/background.js#L173-L189)) |

An adapter that supports neither resume nor load stays up while it has a chat ([helper.ts:550-558](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/helper/src/helper.ts#L550-L558)).

## Which Gemini program

Google replaced its separate program, `agy_acp_server.exe`, with the Antigravity CLI in December 2026. The helper runs either. Without a location from Settings or `config.json` it takes the first it finds (`installedGemini` in `helper/src/providers.ts`): the older program in `%LOCALAPPDATA%\ai-side-panel\agy-acp`, then `agy.exe` on `PATH`, in `%LOCALAPPDATA%\agy\bin` (Google's installer), in winget's folder, in `~\.gemini\bin` (the Antigravity IDE) and on the registry's `PATH`, which covers Scoop and Chocolatey. It starts `agy.exe` as `agy acp`. The two do not share a sign-in.

Google's [terms](https://antigravity.google/terms) (section 6, read 2026-12-29) allow running the unmodified program from another app's window over ACP, and do not allow using its sign-in outside it.

## Gemini start-up

This section is about the older program. The Antigravity CLI is not packed, and needs none of it.

The Gemini adapter is a one-file program that unpacks about 320 MB on each launch. The helper unpacks it once into a cache and reuses that ([pyi.ts:1-3](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/helper/src/pyi.ts#L1-L3)) ([acp.ts:118-147](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/helper/src/acp.ts#L118-L147)). A low-priority process prepares the cache after 1.5 idle seconds and pauses while the helper is busy ([prepare-gemini.ts:20-61](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/helper/src/prepare-gemini.ts#L20-L61)). Timings are in [Gemini startup](../gemini-startup.md).

A changed model or reasoning level makes the adapter start its agent again, about 2 s, and by itself it does that only at the next question. The panel sets the saved level in every new chat, so the helper resumes the chat 100 ms after the last change to have it ready before the question (`rebuild` in `helper/src/helper.ts`).

For that reason the helper also remembers the last chosen model, with its level, and starts Gemini's program on it (`AGY_ACP_DEFAULT_MODEL`), so a new chat opens on it at once and is not opened twice. This applies to a Google sign-in only: with an API key, Gemini accepts an id it no longer offers.

Gemini's program runs a separate engine for each chat and connects to it as `localhost`. Windows tries the IPv6 address first, and the engine listens only on IPv4, which costs 2 s per chat. The helper therefore has Gemini start `helper/gemini-engine.cmd` in its place (`ANTIGRAVITY_HARNESS_PATH`), which runs the real engine and asks it to listen on `::1` (`helper/src/gemini-engine.ts`). On one Windows PC, 2026-12-29, the first chat at level Low was ready 4.4 s after the helper started, before 9.2 s (medians of 5); 2.7 s of that is the program itself. Where Windows puts IPv4 first, the engine keeps its usual address. If a new chat fails to open this way, the helper starts Gemini the plain way, and does so for a day.

## Files

Everything is under `%LOCALAPPDATA%\ai-side-panel`:

| Path | Content |
| --- | --- |
| `config.json` | Optional settings, below |
| `com.aisidepanel.helper.json` | Native host manifest, written by the installer (`scripts/register-host.mjs`) |
| `cli-choice.json` | Which copy of Claude Code and Codex to run, from the last search, and the last chosen Gemini model |
| `docs\` | Converted PDFs ([cache.ts:8-11](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/helper/src/docs/cache.ts#L8-L11)) |
| `pyi-cache\` | Unpacked Gemini adapter ([pyi.ts:103](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/helper/src/pyi.ts#L103)) |
| `nim-sessions\` | Chats of the two API providers ([openai-acp.ts:32-38](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/helper/src/openai-acp.ts#L32-L38)) |
| `external-mcp.json` | Port and token for terminal agents, only while that is on ([external-mcp.ts:18-20](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/helper/src/external-mcp.ts#L18-L20)) |
| `timing.log` | Latency log with turn traces. Above 1 MB it is renamed to `timing.log.old` at start, replacing the older one ([timing.ts:4-12](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/helper/src/timing.ts#L4-L12)) |

### config.json

A missing file means defaults. An invalid one is an error ([providers.ts:21-47](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/helper/src/providers.ts#L21-L47)).

| Field | Meaning | Default |
| --- | --- | --- |
| `geminiAcpPath` | Path to the Gemini adapter. The location saved in Settings wins | none |
| `idleSeconds` | Adapter idle time | 60, Gemini 600 |
| `pcAccess` | PC access until the extension sends its setting, which then wins | `false` |
| `contextChars` | Characters of page and PDF text per turn, by provider | see [Documents and context](Documents-and-context.md#budget) |
| `providers` | Replacement `command` and `args` by provider | none |
| `pyiCache` | Use the Gemini cache | on |
| `sweepStaleMei` | Delete the Gemini adapter's old temp folders at start | off |
| `assistantPrompt` | `off`, `append` or `replace` the answer guide; made for the benchmark | the guide is added |
