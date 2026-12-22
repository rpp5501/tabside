# Disagreements

Verified against `main` @ `e585770`

This page lists places where code, docs, settings and plans contradict each other. The code is right about what happens, not always about what should happen.

## Open

These need a change to code or settings text, or a person's decision.

| # | One source says | Another source says | Effect |
| --- | --- | --- | --- |
| 1 | An error tells the user to install Node 20+ ([acp.ts:97-99](https://github.com/rpp5501/ai-side-panel/blob/b6e2234df7579c74babcdcfb8bcdf3025da07e2c/helper/src/acp.ts#L97-L99)) | The Claude adapter 0.119.2 declares Node 22 or newer | Node 20 is not enough |
| 2 | The API adapter has no tools ([openai-acp.ts:4](https://github.com/rpp5501/ai-side-panel/blob/e585770dadfd82f840171fff5a0bbc911deecd11/helper/src/openai-acp.ts#L4)) | When a page is cut, the prompt tells every model to call `get_page_text` for the rest ([helper.ts:266-268](https://github.com/rpp5501/ai-side-panel/blob/b6e2234df7579c74babcdcfb8bcdf3025da07e2c/helper/src/helper.ts#L266-L268)) ([helper.ts:1277](https://github.com/rpp5501/ai-side-panel/blob/b6e2234df7579c74babcdcfb8bcdf3025da07e2c/helper/src/helper.ts#L1277)) | NVIDIA and OpenRouter models are told to use a tool they do not have |
| 3 | The manifest names Claude, ChatGPT and Gemini ([manifest.json:5](https://github.com/rpp5501/ai-side-panel/blob/e585770dadfd82f840171fff5a0bbc911deecd11/extension/manifest.json#L5)) | The panel has five providers ([panel.js:7-13](https://github.com/rpp5501/ai-side-panel/blob/e585770dadfd82f840171fff5a0bbc911deecd11/extension/panel.js#L7-L13)) | Wording only |
| 4 | A comment points to `agentTools` "below" ([protocol.ts:144](https://github.com/rpp5501/ai-side-panel/blob/e585770dadfd82f840171fff5a0bbc911deecd11/shared/protocol.ts#L144)) | The function there is `browserToolsForMode` ([protocol.ts:179-185](https://github.com/rpp5501/ai-side-panel/blob/e585770dadfd82f840171fff5a0bbc911deecd11/shared/protocol.ts#L179-L185)) | Misleading comment |
| 5 | A comment says `installed` means "found on PATH" ([protocol.ts:19](https://github.com/rpp5501/ai-side-panel/blob/e585770dadfd82f840171fff5a0bbc911deecd11/shared/protocol.ts#L19)) | Claude and Codex come from `node_modules` ([providers.ts:70-75](https://github.com/rpp5501/ai-side-panel/blob/b6e2234df7579c74babcdcfb8bcdf3025da07e2c/helper/src/providers.ts#L70-L75)) | Misleading comment |

## Plan against code

[PLAN.md](../../PLAN.md) is the plan from October 2026, kept as history.

| Plan | Code |
| --- | --- |
| Actions through `chrome.debugger` ([PLAN.md:34](https://github.com/rpp5501/ai-side-panel/blob/e585770dadfd82f840171fff5a0bbc911deecd11/PLAN.md#L34)) | Synthetic page events ([act.js:4-5](https://github.com/rpp5501/ai-side-panel/blob/e585770dadfd82f840171fff5a0bbc911deecd11/extension/act.js#L4-L5)) |
| Actions only in a dedicated coloured tab group ([PLAN.md:34](https://github.com/rpp5501/ai-side-panel/blob/e585770dadfd82f840171fff5a0bbc911deecd11/PLAN.md#L34)) | Any tab shared with the chat; there is no tab group code |
| A blocklist of sensitive domains ([PLAN.md:35](https://github.com/rpp5501/ai-side-panel/blob/e585770dadfd82f840171fff5a0bbc911deecd11/PLAN.md#L35)) | Only the lists the user types ([act-gate.js:44-51](https://github.com/rpp5501/ai-side-panel/blob/e585770dadfd82f840171fff5a0bbc911deecd11/extension/act-gate.js#L44-L51)) |
| One on/off switch for acting ([PLAN.md:36](https://github.com/rpp5501/ai-side-panel/blob/e585770dadfd82f840171fff5a0bbc911deecd11/PLAN.md#L36)) | Four modes ([act-gate.js:5-13](https://github.com/rpp5501/ai-side-panel/blob/e585770dadfd82f840171fff5a0bbc911deecd11/extension/act-gate.js#L5-L13)) |
| `ai` address-bar keyword and tab grouping ([PLAN.md:40](https://github.com/rpp5501/ai-side-panel/blob/e585770dadfd82f840171fff5a0bbc911deecd11/PLAN.md#L40)) | Not in the code |

## Fixed in code

These were open when this page was first written.

| Was | Now |
| --- | --- |
| The PC access switch did not reach ChatGPT, and turning it off did not restore the lockdown | The switch wins over `config.json`, and a change replaces the ChatGPT adapter ([acp.ts:93](https://github.com/rpp5501/ai-side-panel/blob/b6e2234df7579c74babcdcfb8bcdf3025da07e2c/helper/src/acp.ts#L93)) ([helper.ts:481-500](https://github.com/rpp5501/ai-side-panel/blob/b6e2234df7579c74babcdcfb8bcdf3025da07e2c/helper/src/helper.ts#L481-L500)) |
| A terminal agent could read the active tab after the panel closed | Refused when no panel is open ([background.js:315-321](https://github.com/rpp5501/ai-side-panel/blob/e585770dadfd82f840171fff5a0bbc911deecd11/extension/background.js#L315-L321)) |
| The "Sending to" line named at most 3 tabs and left out notes, memory and earlier messages | All are listed ([panel.js:3392-3407](https://github.com/rpp5501/ai-side-panel/blob/b6e2234df7579c74babcdcfb8bcdf3025da07e2c/extension/panel.js#L3392-L3407)) |
| The panel labelled a `find_in_page` tool that did not exist | The tool exists ([protocol.ts:126-135](https://github.com/rpp5501/ai-side-panel/blob/e585770dadfd82f840171fff5a0bbc911deecd11/shared/protocol.ts#L126-L135)) |

## Installed against main

Checked on the development computer on 2026-12-21, read-only:

- The browsers are registered to run the helper in the main checkout. It was rebuilt on 2026-12-22 from `f7eb49f`, which includes Wave 5.
- The registration file is from 2026-11-16 and allows only the extension ID `dlhcbacpkmahabfloeklkdeaabgfjneb`. The key on `main` gives `cbobhdegaecakgiibjdikmebcjlgbipn`. An extension built from `main` would be refused by this helper until the install script is run again.

## Fixed in the docs

| Document | Was | Now |
| --- | --- | --- |
| `helper/README.md` | Said no API key is ever passed to an adapter | Says which providers get their own key |
| `helper/README.md` | Described browser calls as "Phase-1" | Also covers actions |
| `helper/src/docs/README.md` | One 40,000-character budget per prompt | Budget by provider |
| `helper/src/docs/README.md` | Web tabs are left for the model to read | Their text is sent with the prompt |
| `docs/external-mcp.md` | Closing the panel stops the helper | It stops after the time set in Options |
| `docs/validation/gemini-chrome-reference.md` | Line links pointed at moving code | Links point to the commit it was written against |

## Not verified

- Whether Claude's `auto` mode, the first-run default ([panel.js:460-461](https://github.com/rpp5501/ai-side-panel/blob/b6e2234df7579c74babcdcfb8bcdf3025da07e2c/extension/panel.js#L460-L461)), always asks before a click. If it does not ask, the helper refuses the click ([browser-mcp.ts:590-597](https://github.com/rpp5501/ai-side-panel/blob/e585770dadfd82f840171fff5a0bbc911deecd11/helper/src/browser-mcp.ts#L590-L597)), so the risk is a failed action, not an unapproved one.
- The manifest allows Chrome 114 ([manifest.json:7](https://github.com/rpp5501/ai-side-panel/blob/e585770dadfd82f840171fff5a0bbc911deecd11/extension/manifest.json#L7)). Opening the panel from the right-click menu uses `chrome.sidePanel.open` ([background.js:24](https://github.com/rpp5501/ai-side-panel/blob/e585770dadfd82f840171fff5a0bbc911deecd11/extension/background.js#L24)), which to our knowledge arrived in Chrome 116.
- Sign-in, answers and speed with real accounts. Nothing here was run against a real provider.
- Switching PC access with a real ChatGPT account. The tests use a stand-in for Codex.
- macOS and Linux. The install scripts are for Windows only.
