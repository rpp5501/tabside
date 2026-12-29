# Running and troubleshooting

Verified against `claude/project-thread-201znr` @ `f075060`

This page covers installing, starting and repairing the extension on Windows. Test commands are on [Testing and measurements](Testing-and-measurements.md).

## Install

**As a user.** The welcome page opens after the extension is added (`extension/welcome.js`). It asks for consent, then offers `tabside-setup.cmd` (`scripts/setup.cmd`). That file unpacks the helper into `%LOCALAPPDATA%\Programs\Tabside` and runs `install.cmd`, which downloads Node into that folder and checks its SHA-256, downloads the packages, registers the helper and, if the user says yes, runs Google's installer for the Antigravity CLI. None of this needs an administrator, `winget` or PowerShell. `curl` and `npm` use the proxy in `HTTPS_PROXY`, or else the one set by hand in Windows; a proxy that Windows gets from a script (PAC) has to be put in `HTTPS_PROXY` first.

**From the repository.** You need Node 22 or newer on `PATH`, because the Claude adapter requires it and `helper/host.cmd` runs plain `node` unless setup put a copy beside it.

1. In the repository folder:

   ```powershell
   npm.cmd ci
   npm.cmd run build
   ```

2. Open `chrome://extensions`, turn on Developer mode, choose **Load unpacked** and pick the `extension` folder.
3. Register the helper. Without `-ExtensionId` the script registers the Chrome Web Store copy and the ID that the key in the manifest gives in every folder ([manifest.json:6](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/extension/manifest.json#L6)):

   ```powershell
   powershell -ExecutionPolicy Bypass -File scripts\install-native-host.ps1
   ```

4. Open the panel with the toolbar button or Alt+G ([manifest.json:40-47](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/extension/manifest.json#L40-L47)).

The script writes one manifest and points Chrome, Edge and Chromium at it (`scripts/register-host.mjs`). `-ExtensionId` takes several IDs with spaces between them, for a store copy next to this one. The script replaces an earlier registration, including one for another copy of the repository. `scripts\uninstall-native-host.ps1` removes it.

## Sign in

| Provider | How |
| --- | --- |
| Claude, ChatGPT, Gemini with an API key | Save the key in Settings, "AI providers". It is used instead of the sign-in until you remove it (`ownKey` in `helper/src/providers.ts`). ChatGPT's own sign-in on the computer is left alone |
| Claude | Sign in with the Claude Code CLI first ([helper.ts:442-444](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/helper/src/helper.ts#L442-L444)) |
| ChatGPT, Gemini | Press Sign in in the panel ([acp.ts:178-184](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/helper/src/acp.ts#L178-L184)) |
| Gemini, before that | Install Google's [Antigravity CLI](https://antigravity.google/download). If it is not [found](Helper.md#which-gemini-program), enter its location in Settings, "AI providers", or set `geminiAcpPath` in [config.json](Helper.md#configjson) |
| NVIDIA, OpenRouter | Save the API key in Settings, "AI providers". Their tabs appear only then, even if the key is in an environment variable |

## Troubleshooting

| Symptom | Likely cause | Fix |
| --- | --- | --- |
| "The helper program is not installed or did not start" | Not registered, registered for another extension ID, or not built | Press **Set up** and run the setup file. From the repository: compare the ID on `chrome://extensions` with `allowed_origins` in `%LOCALAPPDATA%\ai-side-panel\com.aisidepanel.helper.json`. Build, then run the install script with the ID you see |
| History is empty after an update | The new build has another extension ID | Do not remove the old extension: that deletes its chats. Use a build whose manifest has the key |
| Gemini button is greyed out | Google's Antigravity CLI is not installed, or the location in Settings is wrong | Install it, or correct the location in Settings, "AI providers" |
| No NVIDIA or OpenRouter tab | No key is saved in Settings (`shownProviders` in `extension/panel.js`) | Save one in Settings, "AI providers" |
| First Gemini chat takes up to a minute | Its adapter is being unpacked | Wait once, or run `node dist\helper\src\index.js --prepare-gemini` |
| "Adapter not found … install Node 22+" | A dependency or provider command is missing ([acp.ts:99-102](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/helper/src/acp.ts#L99-L102)) | Run `npm.cmd ci` with Node 22 or newer |
| "needs an API key" (NVIDIA, OpenRouter) | The chat uses an AI whose key was removed | Save a key in Settings, "AI providers", or choose another AI |
| "did not accept your key" or "your API key" | The key expired or was deleted | Create a new key and save it in Settings, "AI providers" |
| "did not answer within 90 seconds" (NVIDIA, OpenRouter) | NVIDIA or OpenRouter accepted the question and sent nothing (`SILENCE_MS` in `helper/src/openai-acp.ts`) | Try again later or pick another AI |
| The screenshot of a local PDF is missing | File access is off for the extension ([panel.js:3834-3840](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/extension/panel.js#L3834-L3840)) | Turn on "Allow access to file URLs" in `chrome://extensions` |
| Text selected in a local PDF is not added | The PDF was open before the extension was loaded, or file access is off | Press Reopen above the message box. If there is no button, turn on "Allow access to file URLs" in `chrome://extensions` |
| "The active tab is not attached to this chat" | The AI asked for a tab that is not shared, or named none while several are ([browser-mcp.ts:621-623](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/helper/src/browser-mcp.ts#L621-L623)) | Add the tab with `@` |
| The AI says it cannot click | The mode is Look only or Guide | Options, "What the AI may do in your tabs" |
| "Claude is signed out", or another AI is, in the middle of a chat | Its sign-in ran out | Sign in again as above, then send the message again. The chat goes on where it was |
| "The user took over this tab" | A click or key press in that tab | Send another message |
| "Update the helper to the same version as the extension" on a scheduled prompt | The extension is newer than the helper | Build in the repository folder the helper is registered from, then reload the extension |
| "This chat is already open in another panel" | A chat can be open once ([background.js:451-456](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/extension/background.js#L451-L456)) | Close it in the other window |
| A terminal agent gets "isn't running or external access is off" | The helper is not running, or the setting is off ([external-mcp.ts:9-10](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/helper/src/external-mcp.ts#L9-L10)) | Open the panel and turn the setting on |
| A terminal agent gets "Tabside is closed" | No side panel is open, so nothing could show the read ([background.js:344-345](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/extension/background.js#L344-L345)) | Open the panel |
| ChatGPT still runs commands after PC access was turned off | An answer that was already running finishes under the old setting ([helper.ts:498-517](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/helper/src/helper.ts#L498-L517)) | Press Stop |

Start-up times, answer times and PDF conversions are logged in `%LOCALAPPDATA%\ai-side-panel\timing.log`. `npm run speed` shows the answer times per AI; `npm run speed -- 2026-12-24` compares before and from that day.

After changing files in `helper` or `shared`, build again and let the helper restart. After changing files in `extension`, press Reload on `chrome://extensions`.
