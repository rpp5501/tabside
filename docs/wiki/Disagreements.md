# Disagreements

Verified against `claude/project-thread-201znr` @ `f075060`

This page lists places where code, docs, settings and plans contradict each other. The code is right about what happens, not always about what should happen.

## Open

These need a change to code or settings text, or a person's decision.

| # | One source says | Another source says | Effect |
| --- | --- | --- | --- |
| 1 | The manifest names Claude, ChatGPT and Gemini ([manifest.json:5](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/extension/manifest.json#L5)) | The panel has five providers ([panel.js:7-13](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/extension/panel.js#L7-L13)) | Wording only |
| 2 | A comment in the API adapter says chats untouched for 30 days "are gone from the panel's history too" ([openai-acp.ts:110-112](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/helper/src/openai-acp.ts#L110-L112)) | The panel removes chats by number and size, never by age ([chat-store.js:8-38](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/extension/chat-store.js#L8-L38)) | An older NVIDIA or OpenRouter chat still opens, but the model no longer has its earlier messages. The user is told |
| 3 | A comment calls turn tracing "opt-in" ([panel.js:106](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/extension/panel.js#L106)) | It is on unless the user turns it off ([panel.js:121](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/extension/panel.js#L121)) | Comment only |

## Plan against code

[PLAN.md](../../PLAN.md) is the plan from October 2026, kept as history.

| Plan | Code |
| --- | --- |
| Actions through `chrome.debugger` ([PLAN.md:34](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/PLAN.md#L34)) | Synthetic page events ([act.js:4-5](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/extension/act.js#L4-L5)) |
| Actions only in a dedicated coloured tab group ([PLAN.md:34](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/PLAN.md#L34)) | Any tab shared with the chat; there is no tab group code |
| A blocklist of sensitive domains ([PLAN.md:35](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/PLAN.md#L35)) | Only the lists the user types ([act-gate.js:44-51](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/extension/act-gate.js#L44-L51)) |
| One on/off switch for acting ([PLAN.md:36](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/PLAN.md#L36)) | Four modes ([act-gate.js:5-13](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/extension/act-gate.js#L5-L13)) |
| `ai` address-bar keyword and tab grouping ([PLAN.md:40](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/PLAN.md#L40)) | Not in the code |

## Fixed in code

These were open when this page was first written.

| Was | Now |
| --- | --- |
| The PC access switch did not reach ChatGPT, and turning it off did not restore the lockdown | The switch wins over `config.json`, and a change replaces the ChatGPT adapter ([acp.ts:95](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/helper/src/acp.ts#L95)) ([helper.ts:498-517](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/helper/src/helper.ts#L498-L517)) |
| A terminal agent could read the active tab after the panel closed | Refused when no panel is open ([background.js:340-346](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/extension/background.js#L340-L346)) |
| The "Sending to" line named at most 3 tabs and left out notes, memory and earlier messages | All are listed ([panel.js:3657-3672](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/extension/panel.js#L3657-L3672)) |
| The panel labelled a `find_in_page` tool that did not exist | The tool exists ([protocol.ts:130-139](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/shared/protocol.ts#L130-L139)) |
| An error told the user to install Node 20+ | It says Node 22+, which the Claude adapter needs ([acp.ts](../../helper/src/acp.ts)) |
| Cut pages and documents told every model to call `get_page_text` or `doc_read` | NVIDIA and OpenRouter models, which have no tools, are told the rest was not sent ([helper.ts](../../helper/src/helper.ts)) |
| Two comments in `protocol.ts` named `agentTools` and said `installed` means "found on PATH" | Both describe the code ([protocol.ts](../../shared/protocol.ts)) |

## Installed against main

Checked on the development computer on 2026-12-21 and 2026-12-22, read-only, and not since:

- The browsers are registered to run the helper in the main checkout. It was rebuilt on 2026-12-22 from `f7eb49f`, which includes Wave 5.
- The registration file is from 2026-11-16 and allows only the extension ID `dlhcbacpkmahabfloeklkdeaabgfjneb`. The key on `main` gives `cbobhdegaecakgiibjdikmebcjlgbipn`. An extension built from `main` would be refused by this helper until the install script is run again.

## Fixed in the docs

| Document | Was | Now |
| --- | --- | --- |
| Wiki: Home, Testing | Said there is no CI | Describe the GitHub workflow |
| `helper/README.md` | An idle adapter always stops after 60 seconds, and every stop reason except `cancelled` becomes `end_turn` | Names the "Keep the AI ready" setting, and `max_tokens` |
| `helper/src/docs/README.md` | Attached and web PDFs share one 100 MB limit | Points to the limits in the wiki |
| `helper/README.md` | Said no API key is ever passed to an adapter | Says which providers get their own key |
| `helper/README.md` | Described browser calls as "Phase-1" | Also covers actions |
| `helper/src/docs/README.md` | One 40,000-character budget per prompt | Budget by provider |
| `helper/src/docs/README.md` | Web tabs are left for the model to read | Their text is sent with the prompt |
| `docs/external-mcp.md` | Closing the panel stops the helper | It stops after the time set in Options |
| `docs/validation/gemini-chrome-reference.md` | Line links pointed at moving code | Links point to the commit it was written against |

## Not verified

- Whether Claude's `auto` mode, the first-run default ([panel.js:444-445](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/extension/panel.js#L444-L445)), always asks before a click. If it does not ask, the helper refuses the click ([browser-mcp.ts:590-597](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/helper/src/browser-mcp.ts#L590-L597)), so the risk is a failed action, not an unapproved one.
- The manifest allows Chrome 114 ([manifest.json:7](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/extension/manifest.json#L7)). Opening the panel from the right-click menu uses `chrome.sidePanel.open` ([background.js:27](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/extension/background.js#L27)), which to our knowledge arrived in Chrome 116.
- The browser suite on Windows with the current code.
- Sign-in, answers and speed with real accounts. Nothing here was run against a real provider.
- Switching PC access with a real ChatGPT account. The tests use a stand-in for Codex.
- macOS and Linux. The install scripts are for Windows only.
