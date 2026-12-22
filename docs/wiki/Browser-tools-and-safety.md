# Browser tools and safety

Verified against `main` @ `e585770`

This page covers what the AI can read and do in the browser, and what stops it. Permission requests in general are on [Helper](Helper.md#permissions).

## Modes

The user picks one mode in Options. The default is Guide ([act-gate.js:5-13](https://github.com/rpp5501/ai-side-panel/blob/e585770dadfd82f840171fff5a0bbc911deecd11/extension/act-gate.js#L5-L13)).

| Mode | Read | Point | Act |
| --- | --- | --- | --- |
| Look only (`read`) | yes | no | no |
| Guide (`guide`) | yes | yes | no |
| Dry run (`dryrun`) | yes | yes | marks the target, changes nothing |
| Act (`act`) | yes | yes | yes, with an Allow card |

The mode decides which tools the model is offered, and calls to other tools are rejected ([protocol.ts:179-185](https://github.com/rpp5501/ai-side-panel/blob/e585770dadfd82f840171fff5a0bbc911deecd11/shared/protocol.ts#L179-L185)) ([browser-mcp.ts:29-37](https://github.com/rpp5501/ai-side-panel/blob/e585770dadfd82f840171fff5a0bbc911deecd11/helper/src/browser-mcp.ts#L29-L37)). The extension checks the mode again ([act.js:552-555](https://github.com/rpp5501/ai-side-panel/blob/e585770dadfd82f840171fff5a0bbc911deecd11/extension/act.js#L552-L555)).

## Tools

| Tool | Does |
| --- | --- |
| `list_tabs` | Lists the tabs shared with this chat ([browser-mcp.ts:599-602](https://github.com/rpp5501/ai-side-panel/blob/e585770dadfd82f840171fff5a0bbc911deecd11/helper/src/browser-mcp.ts#L599-L602)) |
| `get_page_text` | Text of all frames, including collapsed parts ([tools.js:565-634](https://github.com/rpp5501/ai-side-panel/blob/e585770dadfd82f840171fff5a0bbc911deecd11/extension/tools.js#L565-L634)) |
| `find_in_page` | Exact text in one shared web page: up to 25 matches, with a note on what was not searched ([tools.js:701-1005](https://github.com/rpp5501/ai-side-panel/blob/e585770dadfd82f840171fff5a0bbc911deecd11/extension/tools.js#L701-L1005)) |
| `get_selection` | Selected text |
| `get_accessibility_tree` | Up to 500 elements with a reference number each, filtered by role or name on request. Says when there are more ([tools.js:1355-1375](https://github.com/rpp5501/ai-side-panel/blob/e585770dadfd82f840171fff5a0bbc911deecd11/extension/tools.js#L1355-L1375)) |
| `screenshot` | The visible part of the tab in front. Discarded if another tab or page is showing by then ([tools.js:1732-1742](https://github.com/rpp5501/ai-side-panel/blob/e585770dadfd82f840171fff5a0bbc911deecd11/extension/tools.js#L1732-L1742)) ([tools.js:1744-1757](https://github.com/rpp5501/ai-side-panel/blob/e585770dadfd82f840171fff5a0bbc911deecd11/extension/tools.js#L1744-L1757)) |
| `search_history` | Browser history ([tools.js:1470-1506](https://github.com/rpp5501/ai-side-panel/blob/e585770dadfd82f840171fff5a0bbc911deecd11/extension/tools.js#L1470-L1506)) |
| `highlight_elements` | Draws boxes; never clicks ([tools.js:1377-1383](https://github.com/rpp5501/ai-side-panel/blob/e585770dadfd82f840171fff5a0bbc911deecd11/extension/tools.js#L1377-L1383)) |
| `navigate`, `click`, `type`, `scroll` | Actions ([act.js:551-626](https://github.com/rpp5501/ai-side-panel/blob/e585770dadfd82f840171fff5a0bbc911deecd11/extension/act.js#L551-L626)) |

Tools that read a tab work only on tabs shared with the chat, or opened by the AI ([browser-mcp.ts:585-627](https://github.com/rpp5501/ai-side-panel/blob/e585770dadfd82f840171fff5a0bbc911deecd11/helper/src/browser-mcp.ts#L585-L627)). `search_history` is not tied to a tab, so that rule does not limit it.

## What happens before a click

![The steps from the permission request to the click, with the four ways it can stop](../diagrams/before-the-ai-clicks/before-the-ai-clicks.svg)

1. The helper asks the extension what the action would do. A target that is not allowed is rejected without asking the user ([helper.ts:1385-1393](https://github.com/rpp5501/ai-side-panel/blob/e585770dadfd82f840171fff5a0bbc911deecd11/helper/src/helper.ts#L1385-L1393)).
2. The card shows the action and the site. Actions that cannot be undone are marked ([panel.js:1142-1173](https://github.com/rpp5501/ai-side-panel/blob/e585770dadfd82f840171fff5a0bbc911deecd11/extension/panel.js#L1142-L1173)) ([act-gate.js:63-81](https://github.com/rpp5501/ai-side-panel/blob/e585770dadfd82f840171fff5a0bbc911deecd11/extension/act-gate.js#L63-L81)).
3. Allow covers one call with the arguments on the card. If the adapter gave no arguments, it covers the next call of that tool ([browser-mcp.ts:241-257](https://github.com/rpp5501/ai-side-panel/blob/e585770dadfd82f840171fff5a0bbc911deecd11/helper/src/browser-mcp.ts#L241-L257)).
4. The extension checks the element again just before acting: still there, visible, enabled, same role and name, and not covered by something else ([act.js:229-302](https://github.com/rpp5501/ai-side-panel/blob/e585770dadfd82f840171fff5a0bbc911deecd11/extension/act.js#L229-L302)).

5. It watches the page for up to 0.3 seconds and tells the AI what changed: address, dialog, focus, checked state, typed value ([act.js:421-462](https://github.com/rpp5501/ai-side-panel/blob/e585770dadfd82f840171fff5a0bbc911deecd11/extension/act.js#L421-L462)) ([act.js:36-104](https://github.com/rpp5501/ai-side-panel/blob/e585770dadfd82f840171fff5a0bbc911deecd11/extension/act.js#L36-L104)). "No visible change" and "outcome unknown" come with the advice to look before repeating ([act.js:110-132](https://github.com/rpp5501/ai-side-panel/blob/e585770dadfd82f840171fff5a0bbc911deecd11/extension/act.js#L110-L132)).

A form counts as confirmed only when the address changes, because a rejected form looks the same as a sent one until then ([act.js:47-52](https://github.com/rpp5501/ai-side-panel/blob/e585770dadfd82f840171fff5a0bbc911deecd11/extension/act.js#L47-L52)).

Scrolling in Act mode needs no card ([helper.ts:1378-1384](https://github.com/rpp5501/ai-side-panel/blob/e585770dadfd82f840171fff5a0bbc911deecd11/helper/src/helper.ts#L1378-L1384)).

## What is always refused

- Typing into password, card or code fields ([act-gate.js:53-61](https://github.com/rpp5501/ai-side-panel/blob/e585770dadfd82f840171fff5a0bbc911deecd11/extension/act-gate.js#L53-L61))
- Browser pages and the Chrome Web Store ([act-gate.js:23-30](https://github.com/rpp5501/ai-side-panel/blob/e585770dadfd82f840171fff5a0bbc911deecd11/extension/act-gate.js#L23-L30))
- Sites the user excluded, or sites outside the user's list if there is one ([act-gate.js:44-51](https://github.com/rpp5501/ai-side-panel/blob/e585770dadfd82f840171fff5a0bbc911deecd11/extension/act-gate.js#L44-L51))
- Addresses other than `http` and `https` ([act.js:479-484](https://github.com/rpp5501/ai-side-panel/blob/e585770dadfd82f840171fff5a0bbc911deecd11/extension/act.js#L479-L484))

There is no built-in list of sensitive sites.

## Taking over

A real click or key press in a tab the AI acted in pauses acting there. Pressing Esc twice within a second also stops the turn ([act.js:209-226](https://github.com/rpp5501/ai-side-panel/blob/e585770dadfd82f840171fff5a0bbc911deecd11/extension/act.js#L209-L226)). The user's next message hands the tab back ([act.js:634-640](https://github.com/rpp5501/ai-side-panel/blob/e585770dadfd82f840171fff5a0bbc911deecd11/extension/act.js#L634-L640)).

## Secrets

Password, card and code fields are painted black in screenshots ([tools.js:1705-1730](https://github.com/rpp5501/ai-side-panel/blob/e585770dadfd82f840171fff5a0bbc911deecd11/extension/tools.js#L1705-L1730)), and selections in them are not read ([selection.js:11-16](https://github.com/rpp5501/ai-side-panel/blob/e585770dadfd82f840171fff5a0bbc911deecd11/extension/selection.js#L11-L16)). The screenshot rule covers only the top frame, so a card field inside a payment provider's frame stays visible ([tools.js:1708](https://github.com/rpp5501/ai-side-panel/blob/e585770dadfd82f840171fff5a0bbc911deecd11/extension/tools.js#L1708)).

## Known limits

- Clicks and typing are synthetic events. Sites that insist on real input ignore them ([act.js:4-5](https://github.com/rpp5501/ai-side-panel/blob/e585770dadfd82f840171fff5a0bbc911deecd11/extension/act.js#L4-L5)).
- `chromeAx` is an optional setting that reads names from Chrome's own accessibility tree. It needs the `debugger` permission and works only in Dry run and Act ([ax-chrome.js:41-50](https://github.com/rpp5501/ai-side-panel/blob/e585770dadfd82f840171fff5a0bbc911deecd11/extension/ax-chrome.js#L41-L50)).

## Terminal agents (external MCP)

Off by default. When on, the helper writes a port and token to a local file, and `--external-mcp` uses them ([external-mcp.ts:101-124](https://github.com/rpp5501/ai-side-panel/blob/e585770dadfd82f840171fff5a0bbc911deecd11/helper/src/external-mcp.ts#L101-L124)) ([external-mcp.ts:169-186](https://github.com/rpp5501/ai-side-panel/blob/e585770dadfd82f840171fff5a0bbc911deecd11/helper/src/external-mcp.ts#L169-L186)). It offers eight read-only tools, for the active tab only ([protocol.ts:209-225](https://github.com/rpp5501/ai-side-panel/blob/e585770dadfd82f840171fff5a0bbc911deecd11/shared/protocol.ts#L209-L225)) ([browser-mcp.ts:534-556](https://github.com/rpp5501/ai-side-panel/blob/e585770dadfd82f840171fff5a0bbc911deecd11/helper/src/browser-mcp.ts#L534-L556)). Every read is refused when no side panel is open ([background.js:315-321](https://github.com/rpp5501/ai-side-panel/blob/e585770dadfd82f840171fff5a0bbc911deecd11/extension/background.js#L315-L321)). The panel shows a notice for each one ([external-notice.js:19-41](https://github.com/rpp5501/ai-side-panel/blob/e585770dadfd82f840171fff5a0bbc911deecd11/extension/external-notice.js#L19-L41)). Setup is in [External coding agents](../external-mcp.md).

The server listens on `127.0.0.1` at a random port. Chats and terminal agents use different random tokens ([browser-mcp.ts:152-176](https://github.com/rpp5501/ai-side-panel/blob/e585770dadfd82f840171fff5a0bbc911deecd11/helper/src/browser-mcp.ts#L152-L176)) ([browser-mcp.ts:629-637](https://github.com/rpp5501/ai-side-panel/blob/e585770dadfd82f840171fff5a0bbc911deecd11/helper/src/browser-mcp.ts#L629-L637)).
