# Helper

The local program that runs the AI adapters for the side panel. How it works is in the wiki: [Helper](../docs/wiki/Helper.md), [Protocol](../docs/wiki/Protocol.md) and [Documents and context](../docs/wiki/Documents-and-context.md).

| Files in `src` | Purpose |
| --- | --- |
| `index.ts`, `nm.ts` | Entry points and native-message framing |
| `helper.ts` | Sessions, prompts, permissions |
| `acp.ts`, `providers.ts` | Starting adapters, `config.json`, provider list |
| `browser-mcp.ts`, `external-mcp.ts` | Browser tools for the AI and for terminal agents |
| `openai-acp.ts` | Adapter for NVIDIA and OpenRouter |
| `loop-guard.ts` | Hints for a model that repeats itself |
| `image-pruning.ts` | Experiment, off by default: drops old automatic screenshots |
| `guide.ts` | The answer guide sent to every provider |
| `prepare-gemini.ts`, `pyi.ts` | Unpacked cache of the Gemini adapter |
| `timing.ts` | The latency log, `timing.log` |
| `docs/` | [PDF engine](src/docs/README.md) |

## Details

Use Node 22+ (required by the bundled Claude adapter). From the repository root:

```powershell
npm.cmd install
npm.cmd run build
npm.cmd test
```

Chrome starts `helper/host.cmd` through the native-host installation. To start
the host directly, run `node dist/helper/src/index.js`; stdin/stdout use native
messaging frames, not terminal text. Adapters advertising HTTP MCP use the
helper's in-process Streamable HTTP server. `--mcp` is the separate stdio MCP
fallback, launched by adapters without HTTP support.

Claude and Codex launch directly with the helper's Node executable and the bin
script from their installed package manifests: `claude-agent-acp` 0.119.2 and
`codex-acp` 2.17.0. There is no npx or shell in these default launches.

The model list comes from the Claude Code or Codex program that the adapter
runs. The helper looks for the user's own `claude` or `codex` wherever installers, package managers,
editor extensions and the ChatGPT desktop app put them
([list](../docs/wiki/Helper.md#which-models-are-offered)), or uses the one chosen in Settings. The adapter runs the newest copy when it is newer
than the bundled one (same major version), so new models appear once it updates. The choice is made when the adapter starts. If that copy does not
start, the helper uses the bundled one until it restarts. `config.json` provider
overrides turn this off for that provider.
Login status starts as `unknown`
and changes after authentication or session creation. Claude uses the existing
Claude Code CLI login; Gemini and Codex use ACP interactive authentication.
The helper does not handle the logins of these three. An API key saved in Settings
replaces the sign-in for that AI. For Codex the key goes in as a model provider
for the panel only, so the ChatGPT sign-in on the computer is not replaced. The NVIDIA and OpenRouter
adapters each get their own API key, saved in Settings or else taken from
`NVIDIA_API_KEY` or `OPENROUTER_API_KEY` in the user's environment.

Configure `%LOCALAPPDATA%\ai-side-panel\config.json`:

```json
{
  "idleSeconds": 60,
  "geminiAcpPath": "C:\\path\\to\\agy.exe",
  "providers": {
    "codex": {
      "command": "C:\\path\\to\\custom-adapter.exe",
      "args": []
    }
  }
}
```

`providers.claude`, `providers.codex`, and `providers.gemini` accept the same
`command`/`args` override. Commands can be absolute paths or found on PATH;
do not include shell expressions or credentials. The helper passes only OS
and runtime paths and proxy settings (`HTTPS_PROXY`, `HTTP_PROXY`, `NO_PROXY`,
`NODE_EXTRA_CA_CERTS`) to adapter processes, plus that provider's own API key.

Every provider gets the same answer guide (`src/guide.ts`): how replies should
read in a Markdown/LaTeX chat panel rather than a terminal. It goes as an ACP
`systemPrompt` (append mode) to adapters that advertise one (Claude and the API
adapters), as `developer_instructions` in `CODEX_CONFIG` to Codex, and otherwise
once at the top of a chat's first turn. Without PC access, Codex also runs with
`skills.include_instructions = false`, so the user's own coding skills (about
30,000 characters of listings) stay out of panel chats.

PC access comes from the Options switch; `pcAccess` in `config.json` (default
`false`) counts only until the extension has sent that setting. Codex takes its
shell and sandbox settings when its adapter starts, so changing the switch
replaces a running Codex adapter: open chats resume on the new one with their
next message. An answer already running finishes on the old adapter, and after
the switch is turned off the helper rejects the commands it asks to run.
Commands Codex runs without asking are not stopped until that answer ends;
press Stop to end it at once. While access is off, the panel is not offered
Codex's Mode (its sandbox preset). Claude and Gemini chats keep the setting
they started with.

After 60 seconds without a running turn or panel session message, the helper
stops that provider's adapter and suspends its sessions. A longer "Keep the AI
ready" choice in Options (15 minutes, Always) replaces that time. `idleSeconds`
overrides both (fractional seconds are supported); `0` disables the timeout. Running turns,
pending permissions, and sign-in requests prevent shutdown. The next prompt or
setting change launches the adapter again and calls `session/resume` when
advertised, otherwise `session/load`, preserving the remote session id and cwd.
A chat that never got a prompt starts a new agent session instead.
Load history is suppressed because the panel already has it; changed config
options are sent to the panel again. If restoration fails, start a new chat.

The default is 600 seconds for Gemini, whose PyInstaller one-file adapter takes
tens of seconds to start. On Windows the helper prepares that adapter once in
`%LOCALAPPDATA%\ai-side-panel\pyi-cache` and relaunches it from there through
PyInstaller's child-process environment variables (`"pyiCache": false` turns
this off, including preparation). Installation runs preparation with a visible
one-time progress line. After installing or updating the adapter separately, run
`node dist/helper/src/index.js --prepare-gemini` before opening the panel.
The helper also starts preparation after 1.5 idle seconds, for any selected
provider: a separate low-priority worker reads the CArchive directly with Node,
pauses between files during foreground operations, and stops on helper disconnect.
Only one preparer runs per cache root. A staging directory is published atomically
with `.ready` only after every extracted file passes its size check. Unsupported
archives fall back to a normal initialized launch and harvest. While it unpacks,
the adapter runs with a private `TEMP` so its
`_MEI` directory is kept as the cache or deleted when the adapter ends, instead
of leaking into `%TEMP%`. `"sweepStaleMei": true` (default off) additionally
deletes old leaked `_MEI*` directories from `%TEMP%` at helper start, only those
containing this adapter's `agy_acp_licenses.txt`, untouched for over an hour and
not in use.

The panel prewarms the last-used provider before provider discovery, and Gemini's
button prewarms on both hover and keyboard focus. This reuses the same adapter
promise as session creation; Gemini remains idle-ready for ten minutes by default.
Preparation must finish before the first selection to avoid cold unpacking; an
immediate selection on an unprepared installation can still be slow. See
[Gemini startup measurements](../docs/gemini-startup.md) for timings and limits.

The browser bridge listens only on `127.0.0.1` at a random port. The MCP server is
named `aisp_browser`; HTTP uses `/mcp/<helperSessionId>` with an Authorization
Bearer header containing a random per-run token, checked with a timing-safe
comparison. For stdio, the adapter gets `AI_SIDE_PANEL_PORT`,
`AI_SIDE_PANEL_TOKEN`, and `AI_SIDE_PANEL_SESSION` in the MCP server's environment.
Each valid browser call becomes a `tool_call` that the extension answers. Actions
need Dry run or Act mode, and in Act mode the user's Allow. A missing panel response
becomes an MCP error after 60 seconds. Cancellation and disconnect release
pending calls and permission requests. Session working directories are temporary
and retained during idle suspension, then removed at normal shutdown or an
unexpected adapter disconnect.

Text/thought deltas are split at 900 KiB, measuring serialized UTF-8 JSON and
preserving Unicode characters. Oversized non-stream messages become bounded
actionable errors because the panel contract has no generic reassembly message.
ACP stop reasons other than `cancelled` and `max_tokens` map to `end_turn`; failed prompts use `error`.

Tests use an independent stdio ACP stub, including MCP SDK clients using HTTP
and spawning the actual `--mcp` fallback. They check idle process exit, resume
and load, config restoration, cancellation, and process cleanup on stdin end.
They do not require provider accounts or Chrome.
Live vendor authentication and Chrome integration remain manual integration checks.
