# Running and troubleshooting

Verified against `main` @ `e585770`

This page covers installing, starting and repairing the extension on Windows. Test commands are on [Testing and measurements](Testing-and-measurements.md).

## Install

You need Node 22 or newer on `PATH`, because the Claude adapter requires it and `helper/host.cmd` runs plain `node` ([host.cmd:1-3](https://github.com/rpp5501/ai-side-panel/blob/e585770dadfd82f840171fff5a0bbc911deecd11/helper/host.cmd#L1-L3)).

1. In the repository folder:

   ```powershell
   npm.cmd ci
   npm.cmd run build
   ```

2. Open `chrome://extensions`, turn on Developer mode, choose **Load unpacked** and pick the `extension` folder.
3. Register the helper with the extension's ID. The key in the manifest gives this ID in every folder ([manifest.json:6](https://github.com/rpp5501/ai-side-panel/blob/e585770dadfd82f840171fff5a0bbc911deecd11/extension/manifest.json#L6)):

   ```powershell
   powershell -ExecutionPolicy Bypass -File scripts\install-native-host.ps1 -ExtensionId cbobhdegaecakgiibjdikmebcjlgbipn
   ```

4. Open the panel with the toolbar button or Alt+G ([manifest.json:38-45](https://github.com/rpp5501/ai-side-panel/blob/b6e2234df7579c74babcdcfb8bcdf3025da07e2c/extension/manifest.json#L38-L45)).

The script writes one manifest and points Chrome, Edge and Chromium at it ([install-native-host.ps1:41-51](https://github.com/rpp5501/ai-side-panel/blob/e585770dadfd82f840171fff5a0bbc911deecd11/scripts/install-native-host.ps1#L41-L51)). It replaces an earlier registration, including one for another copy of the repository. `scripts\uninstall-native-host.ps1` removes it.

## Sign in

| Provider | How |
| --- | --- |
| Claude | Sign in with the Claude Code CLI first ([helper.ts:425-427](https://github.com/rpp5501/ai-side-panel/blob/b6e2234df7579c74babcdcfb8bcdf3025da07e2c/helper/src/helper.ts#L425-L427)) |
| ChatGPT, Gemini | Press Sign in in the panel ([acp.ts:172-178](https://github.com/rpp5501/ai-side-panel/blob/b6e2234df7579c74babcdcfb8bcdf3025da07e2c/helper/src/acp.ts#L172-L178)) |
| Gemini, before that | Set `geminiAcpPath` in [config.json](Helper.md#configjson) |
| NVIDIA, OpenRouter | Set the API key as a user environment variable |

## Troubleshooting

| Symptom | Likely cause | Fix |
| --- | --- | --- |
| "Native messaging helper is not installed or failed to connect" | Not registered, registered for another extension ID, or not built | Compare the ID on `chrome://extensions` with `allowed_origins` in `%LOCALAPPDATA%\ai-side-panel\com.aisidepanel.helper.json`. Build, then run the install script with the ID you see |
| History is empty after an update | The new build has another extension ID | Do not remove the old extension: that deletes its chats. Use a build whose manifest has the key |
| Gemini button is greyed out | `geminiAcpPath` is missing or wrong ([providers.ts:67](https://github.com/rpp5501/ai-side-panel/blob/b6e2234df7579c74babcdcfb8bcdf3025da07e2c/helper/src/providers.ts#L67)) | Correct the path |
| First Gemini chat takes up to a minute | Its adapter is being unpacked | Wait once, or run `node dist\helper\src\index.js --prepare-gemini` |
| "Adapter not found … install Node 20+" | A dependency or provider command is missing ([acp.ts:97-99](https://github.com/rpp5501/ai-side-panel/blob/b6e2234df7579c74babcdcfb8bcdf3025da07e2c/helper/src/acp.ts#L97-L99)) | Run `npm.cmd ci` with Node 22 or newer |
| The screenshot of a local PDF is missing | File access is off for the extension ([panel.js:3544-3550](https://github.com/rpp5501/ai-side-panel/blob/aed7b95ea7b1e93b1576d45f9e59c1c11693cba3/extension/panel.js#L3544-L3550)) | Turn on "Allow access to file URLs" in `chrome://extensions` |
| "The active tab is not attached to this chat" | The AI asked for a tab that is not shared ([browser-mcp.ts:621-623](https://github.com/rpp5501/ai-side-panel/blob/e585770dadfd82f840171fff5a0bbc911deecd11/helper/src/browser-mcp.ts#L621-L623)) | Add the tab with `@` |
| The AI says it cannot click | The mode is Look only or Guide | Options, "What the AI may do in your tabs" |
| "The user took over this tab" | A click or key press in that tab | Send another message |
| "Update the helper to the same version as the extension" on a scheduled prompt | The extension is newer than the helper | Build in the repository folder the helper is registered from, then reload the extension |
| "This chat is already open in another panel" | A chat can be open once ([background.js:426-431](https://github.com/rpp5501/ai-side-panel/blob/e585770dadfd82f840171fff5a0bbc911deecd11/extension/background.js#L426-L431)) | Close it in the other window |
| A terminal agent gets "isn't running or external access is off" | The helper is not running, or the setting is off ([external-mcp.ts:9-10](https://github.com/rpp5501/ai-side-panel/blob/e585770dadfd82f840171fff5a0bbc911deecd11/helper/src/external-mcp.ts#L9-L10)) | Open the panel and turn the setting on |
| A terminal agent gets "The AI Side Panel is closed" | No side panel is open, so nothing could show the read ([background.js:319-320](https://github.com/rpp5501/ai-side-panel/blob/e585770dadfd82f840171fff5a0bbc911deecd11/extension/background.js#L319-L320)) | Open the panel |
| ChatGPT still runs commands after PC access was turned off | An answer that was already running finishes under the old setting ([helper.ts:481-500](https://github.com/rpp5501/ai-side-panel/blob/b6e2234df7579c74babcdcfb8bcdf3025da07e2c/helper/src/helper.ts#L481-L500)) | Press Stop |

Start-up times, answer times and PDF conversions are logged in `%LOCALAPPDATA%\ai-side-panel\timing.log`. `npm run speed` shows the answer times per AI; `npm run speed -- 2026-12-24` compares before and from that day.

After changing files in `helper` or `shared`, build again and let the helper restart. After changing files in `extension`, press Reload on `chrome://extensions`.
