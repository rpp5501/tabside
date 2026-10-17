# Phase-1 helper

Use Node 20+ (Node 22+ recommended). From the repository root:

```powershell
npm.cmd install
npm.cmd run build
npm.cmd test
```

Chrome starts `helper/host.cmd` through the native-host installation. To start
the host directly, run `node dist/helper/src/index.js`; stdin/stdout use native
messaging frames, not terminal text. `--mcp` is the separate stdio MCP entrypoint,
launched automatically by the adapter with the helper's bridge environment.

Claude and Codex launch with `npx -y` and the pinned adapter versions. Their first
launch needs npm network access. `installed` reports command availability, not
whether npx has already downloaded the package. Login status starts as `unknown`
and changes after authentication or session creation. Claude uses the existing
Claude Code CLI login; Gemini and Codex use ACP interactive authentication.
Provider credentials are neither managed nor passed by the helper.

Configure `%LOCALAPPDATA%\ai-side-panel\config.json`:

```json
{
  "geminiAcpPath": "C:\\path\\to\\agy_acp_server.exe",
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
do not include shell expressions or credentials. The helper inherits only OS
and runtime paths into adapter processes, with no provider API-key environment.

The browser bridge listens only on `127.0.0.1` at a random port. The adapter gets
`AI_SIDE_PANEL_PORT`, `AI_SIDE_PANEL_TOKEN` (a random bridge token, not a provider
credential), and `AI_SIDE_PANEL_SESSION` in the browser MCP server's environment.
Each valid Phase-1 call becomes a panel `tool_call`. A missing panel response
becomes an MCP error after 60 seconds. Cancellation and disconnect release
pending calls and permission requests. Session working directories are temporary
and removed at normal shutdown or adapter disconnect.

Text/thought deltas are split at 900 KiB, measuring serialized UTF-8 JSON and
preserving Unicode characters. Oversized non-stream messages become bounded
actionable errors because the panel contract has no generic reassembly message.
ACP stop reasons beyond `cancelled` map to `end_turn`; failed prompts use `error`.

Tests use an independent stdio ACP stub, including an MCP SDK client that spawns
the actual `--mcp` process. They do not require provider accounts or Chrome.
Live vendor authentication and Chrome integration remain manual integration checks.
