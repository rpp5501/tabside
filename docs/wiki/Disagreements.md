# Disagreements

Verified against `main` @ `0b10760`

This page lists places where code, docs, settings and plans contradict each other. The code is right about what happens, not always about what should happen.

## Open

These need a change to code or settings text, or a person's decision.

| # | One source says | Another source says | Effect |
| --- | --- | --- | --- |
| 1 | Options offers a switch for file and command access, for all providers ([options.html:31](https://github.com/rpp5501/ai-side-panel/blob/0b107608f863414e293794d7ec98c78576fe7e9c/extension/options.html#L31)) | Codex gets its lockdown when it starts, from `config.json` ([acp.ts:103](https://github.com/rpp5501/ai-side-panel/blob/0b107608f863414e293794d7ec98c78576fe7e9c/helper/src/acp.ts#L103)) ([providers.ts:107-120](https://github.com/rpp5501/ai-side-panel/blob/0b107608f863414e293794d7ec98c78576fe7e9c/helper/src/providers.ts#L107-L120)). The switch reaches only the session ([helper.ts:294](https://github.com/rpp5501/ai-side-panel/blob/0b107608f863414e293794d7ec98c78576fe7e9c/helper/src/helper.ts#L294)) ([helper.ts:482](https://github.com/rpp5501/ai-side-panel/blob/0b107608f863414e293794d7ec98c78576fe7e9c/helper/src/helper.ts#L482)) | The switch does not give ChatGPT PC access. With `pcAccess: true` in `config.json`, turning the switch off does not restore ChatGPT's lockdown, though the helper still rejects the permission requests it receives |
| 2 | Options: external access "works only while the side panel is open" ([options.html:146](https://github.com/rpp5501/ai-side-panel/blob/0b107608f863414e293794d7ec98c78576fe7e9c/extension/options.html#L146)) | The helper runs on for 1 minute, 15 minutes or always ([background.js:165-181](https://github.com/rpp5501/ai-side-panel/blob/0b107608f863414e293794d7ec98c78576fe7e9c/extension/background.js#L165-L181)), and an external read checks only the setting ([background.js:311-319](https://github.com/rpp5501/ai-side-panel/blob/0b107608f863414e293794d7ec98c78576fe7e9c/extension/background.js#L311-L319)) | A terminal agent can read the active tab after the panel closes. No notice appears, because no panel is there to show it |
| 3 | The line above the composer says what leaves the computer ([panel.js:900-909](https://github.com/rpp5501/ai-side-panel/blob/0b107608f863414e293794d7ec98c78576fe7e9c/extension/panel.js#L900-L909)) | It names at most 3 tabs ([panel.js:2627](https://github.com/rpp5501/ai-side-panel/blob/0b107608f863414e293794d7ec98c78576fe7e9c/extension/panel.js#L2627)), but up to 10 are sent ([panel.js:2676-2679](https://github.com/rpp5501/ai-side-panel/blob/0b107608f863414e293794d7ec98c78576fe7e9c/extension/panel.js#L2676-L2679)). Site notes, memory and earlier messages are sent without being listed ([panel.js:2663-2674](https://github.com/rpp5501/ai-side-panel/blob/0b107608f863414e293794d7ec98c78576fe7e9c/extension/panel.js#L2663-L2674)) | The user sees less than what is sent |
| 4 | An error tells the user to install Node 20+ ([acp.ts:92-94](https://github.com/rpp5501/ai-side-panel/blob/0b107608f863414e293794d7ec98c78576fe7e9c/helper/src/acp.ts#L92-L94)) | The Claude adapter 0.93.0 declares Node 22 or newer | Node 20 is not enough |
| 5 | The API adapter has no tools ([openai-acp.ts:4](https://github.com/rpp5501/ai-side-panel/blob/0b107608f863414e293794d7ec98c78576fe7e9c/helper/src/openai-acp.ts#L4)) | When a page is cut, the prompt tells every model to call `get_page_text` for the rest ([helper.ts:797](https://github.com/rpp5501/ai-side-panel/blob/0b107608f863414e293794d7ec98c78576fe7e9c/helper/src/helper.ts#L797)) ([helper.ts:813](https://github.com/rpp5501/ai-side-panel/blob/0b107608f863414e293794d7ec98c78576fe7e9c/helper/src/helper.ts#L813)) | NVIDIA and OpenRouter models are told to use a tool they do not have |
| 6 | The manifest names Claude, ChatGPT and Gemini ([manifest.json:5](https://github.com/rpp5501/ai-side-panel/blob/0b107608f863414e293794d7ec98c78576fe7e9c/extension/manifest.json#L5)) | The panel has five providers ([panel.js:7-13](https://github.com/rpp5501/ai-side-panel/blob/0b107608f863414e293794d7ec98c78576fe7e9c/extension/panel.js#L7-L13)) | Wording only |
| 7 | The panel labels a `find_in_page` tool ([outgoing.js:50](https://github.com/rpp5501/ai-side-panel/blob/0b107608f863414e293794d7ec98c78576fe7e9c/extension/outgoing.js#L50)) | No such tool exists ([protocol.ts:91-104](https://github.com/rpp5501/ai-side-panel/blob/0b107608f863414e293794d7ec98c78576fe7e9c/shared/protocol.ts#L91-L104)) | Dead entry |
| 8 | A comment points to `agentTools` "below" ([protocol.ts:121](https://github.com/rpp5501/ai-side-panel/blob/0b107608f863414e293794d7ec98c78576fe7e9c/shared/protocol.ts#L121)) | The function there is `browserToolsForMode` ([protocol.ts:156-162](https://github.com/rpp5501/ai-side-panel/blob/0b107608f863414e293794d7ec98c78576fe7e9c/shared/protocol.ts#L156-L162)) | Misleading comment |
| 9 | A comment says `installed` means "found on PATH" ([protocol.ts:19](https://github.com/rpp5501/ai-side-panel/blob/0b107608f863414e293794d7ec98c78576fe7e9c/shared/protocol.ts#L19)) | Claude and Codex come from `node_modules` ([providers.ts:68-73](https://github.com/rpp5501/ai-side-panel/blob/0b107608f863414e293794d7ec98c78576fe7e9c/helper/src/providers.ts#L68-L73)) | Misleading comment |

## Plan against code

[PLAN.md](../../PLAN.md) is the plan from October 2026, kept as history.

| Plan | Code |
| --- | --- |
| Actions through `chrome.debugger` ([PLAN.md:34](https://github.com/rpp5501/ai-side-panel/blob/0b107608f863414e293794d7ec98c78576fe7e9c/PLAN.md#L34)) | Synthetic page events ([act.js:4-5](https://github.com/rpp5501/ai-side-panel/blob/0b107608f863414e293794d7ec98c78576fe7e9c/extension/act.js#L4-L5)) |
| Actions only in a dedicated coloured tab group ([PLAN.md:34](https://github.com/rpp5501/ai-side-panel/blob/0b107608f863414e293794d7ec98c78576fe7e9c/PLAN.md#L34)) | Any tab shared with the chat; there is no tab group code |
| A blocklist of sensitive domains ([PLAN.md:35](https://github.com/rpp5501/ai-side-panel/blob/0b107608f863414e293794d7ec98c78576fe7e9c/PLAN.md#L35)) | Only the lists the user types ([act-gate.js:44-51](https://github.com/rpp5501/ai-side-panel/blob/0b107608f863414e293794d7ec98c78576fe7e9c/extension/act-gate.js#L44-L51)) |
| One on/off switch for acting ([PLAN.md:36](https://github.com/rpp5501/ai-side-panel/blob/0b107608f863414e293794d7ec98c78576fe7e9c/PLAN.md#L36)) | Four modes ([act-gate.js:5-13](https://github.com/rpp5501/ai-side-panel/blob/0b107608f863414e293794d7ec98c78576fe7e9c/extension/act-gate.js#L5-L13)) |
| `ai` address-bar keyword and tab grouping ([PLAN.md:40](https://github.com/rpp5501/ai-side-panel/blob/0b107608f863414e293794d7ec98c78576fe7e9c/PLAN.md#L40)) | Not in the code |

## Work that is not on main

| What | State on 2026-12-21 |
| --- | --- |
| `main` on this computer | 16 commits ahead of GitHub. Until it is pushed, the code links in this wiki give 404 on GitHub |
| `codex/panel-wave5` @ `a51698c` | 42 commits ahead of `main`, not merged. `PROPOSED` from the point of view of these pages |

## Installed against main

Checked on the development computer on 2026-12-21, read-only:

- The browsers are registered to run the helper in the main checkout. Its build dates from 2026-12-18, about 37 minutes after the commit above.
- The registration file is from 2026-11-16 and allows only the extension ID `dlhcbacpkmahabfloeklkdeaabgfjneb`. The key on `main` gives `cbobhdegaecakgiibjdikmebcjlgbipn`. An extension built from `main` would be refused by this helper until the install script is run again.

## Fixed with this wiki

| Document | Was | Now |
| --- | --- | --- |
| `helper/README.md` | Said no API key is ever passed to an adapter | Says which providers get their own key |
| `helper/README.md` | Described browser calls as "Phase-1" | Also covers actions |
| `helper/src/docs/README.md` | One 40,000-character budget per prompt | Budget by provider |
| `helper/src/docs/README.md` | Web tabs are left for the model to read | Their text is sent with the prompt |
| `docs/external-mcp.md` | Closing the panel stops the helper | It stops after the time set in Options |
| `docs/validation/gemini-chrome-reference.md` | Line links pointed at moving code | Links point to the commit it was written against |

## Not verified

- Whether Claude's `auto` mode, the first-run default ([panel.js:243-244](https://github.com/rpp5501/ai-side-panel/blob/0b107608f863414e293794d7ec98c78576fe7e9c/extension/panel.js#L243-L244)), always asks before a click. If it does not ask, the helper refuses the click ([browser-mcp.ts:377-384](https://github.com/rpp5501/ai-side-panel/blob/0b107608f863414e293794d7ec98c78576fe7e9c/helper/src/browser-mcp.ts#L377-L384)), so the risk is a failed action, not an unapproved one.
- The manifest allows Chrome 114 ([manifest.json:7](https://github.com/rpp5501/ai-side-panel/blob/0b107608f863414e293794d7ec98c78576fe7e9c/extension/manifest.json#L7)). Opening the panel from the right-click menu uses `chrome.sidePanel.open` ([background.js:24](https://github.com/rpp5501/ai-side-panel/blob/0b107608f863414e293794d7ec98c78576fe7e9c/extension/background.js#L24)), which to our knowledge arrived in Chrome 116.
- Sign-in, answers and speed with real accounts. Nothing here was run against a real provider.
- macOS and Linux. The install scripts are for Windows only.
