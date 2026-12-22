# Browser tools and safety

Verified against `main` @ `0b10760`

This page covers what the AI can read and do in the browser, and what stops it. Permission requests in general are on [Helper](Helper.md#permissions).

## Modes

The user picks one mode in Options. The default is Guide ([act-gate.js:5-13](https://github.com/rpp5501/ai-side-panel/blob/0b107608f863414e293794d7ec98c78576fe7e9c/extension/act-gate.js#L5-L13)).

| Mode | Read | Point | Act |
| --- | --- | --- | --- |
| Look only (`read`) | yes | no | no |
| Guide (`guide`) | yes | yes | no |
| Dry run (`dryrun`) | yes | yes | marks the target, changes nothing |
| Act (`act`) | yes | yes | yes, with an Allow card |

The mode decides which tools the model is offered, and calls to other tools are rejected ([protocol.ts:156-162](https://github.com/rpp5501/ai-side-panel/blob/0b107608f863414e293794d7ec98c78576fe7e9c/shared/protocol.ts#L156-L162)) ([browser-mcp.ts:28-36](https://github.com/rpp5501/ai-side-panel/blob/0b107608f863414e293794d7ec98c78576fe7e9c/helper/src/browser-mcp.ts#L28-L36)). The extension checks the mode again ([act.js:205-208](https://github.com/rpp5501/ai-side-panel/blob/0b107608f863414e293794d7ec98c78576fe7e9c/extension/act.js#L205-L208)).

## Tools

| Tool | Does |
| --- | --- |
| `list_tabs` | Lists the tabs shared with this chat ([browser-mcp.ts:386-389](https://github.com/rpp5501/ai-side-panel/blob/0b107608f863414e293794d7ec98c78576fe7e9c/helper/src/browser-mcp.ts#L386-L389)) |
| `get_page_text` | Text of all frames, including collapsed parts ([tools.js:416-471](https://github.com/rpp5501/ai-side-panel/blob/0b107608f863414e293794d7ec98c78576fe7e9c/extension/tools.js#L416-L471)) |
| `get_selection` | Selected text |
| `get_accessibility_tree` | Up to 500 elements with a reference number each ([tools.js:817-828](https://github.com/rpp5501/ai-side-panel/blob/0b107608f863414e293794d7ec98c78576fe7e9c/extension/tools.js#L817-L828)) |
| `screenshot` | The visible part of the tab in front ([tools.js:1168-1181](https://github.com/rpp5501/ai-side-panel/blob/0b107608f863414e293794d7ec98c78576fe7e9c/extension/tools.js#L1168-L1181)) |
| `search_history` | Browser history ([tools.js:923-959](https://github.com/rpp5501/ai-side-panel/blob/0b107608f863414e293794d7ec98c78576fe7e9c/extension/tools.js#L923-L959)) |
| `highlight_elements` | Draws boxes; never clicks ([tools.js:830-836](https://github.com/rpp5501/ai-side-panel/blob/0b107608f863414e293794d7ec98c78576fe7e9c/extension/tools.js#L830-L836)) |
| `navigate`, `click`, `type`, `scroll` | Actions ([act.js:204-248](https://github.com/rpp5501/ai-side-panel/blob/0b107608f863414e293794d7ec98c78576fe7e9c/extension/act.js#L204-L248)) |

Tools that read a tab work only on tabs shared with the chat, or opened by the AI ([browser-mcp.ts:372-411](https://github.com/rpp5501/ai-side-panel/blob/0b107608f863414e293794d7ec98c78576fe7e9c/helper/src/browser-mcp.ts#L372-L411)). `search_history` is not tied to a tab, so that rule does not limit it.

## What happens before a click

![The steps from the permission request to the click, with the four ways it can stop](../diagrams/before-the-ai-clicks/before-the-ai-clicks.svg)

1. The helper asks the extension what the action would do. A target that is not allowed is rejected without asking the user ([helper.ts:897-905](https://github.com/rpp5501/ai-side-panel/blob/0b107608f863414e293794d7ec98c78576fe7e9c/helper/src/helper.ts#L897-L905)).
2. The card shows the action and the site. Actions that cannot be undone are marked ([panel.js:786-817](https://github.com/rpp5501/ai-side-panel/blob/0b107608f863414e293794d7ec98c78576fe7e9c/extension/panel.js#L786-L817)) ([act-gate.js:63-81](https://github.com/rpp5501/ai-side-panel/blob/0b107608f863414e293794d7ec98c78576fe7e9c/extension/act-gate.js#L63-L81)).
3. Allow covers one call with the arguments on the card. If the adapter gave no arguments, it covers the next call of that tool ([browser-mcp.ts:149-165](https://github.com/rpp5501/ai-side-panel/blob/0b107608f863414e293794d7ec98c78576fe7e9c/helper/src/browser-mcp.ts#L149-L165)).
4. The extension checks the element again just before acting: still there, visible, enabled, same role and name ([act.js:56-79](https://github.com/rpp5501/ai-side-panel/blob/0b107608f863414e293794d7ec98c78576fe7e9c/extension/act.js#L56-L79)).

Scrolling in Act mode needs no card ([helper.ts:890-896](https://github.com/rpp5501/ai-side-panel/blob/0b107608f863414e293794d7ec98c78576fe7e9c/helper/src/helper.ts#L890-L896)).

## What is always refused

- Typing into password, card or code fields ([act-gate.js:53-61](https://github.com/rpp5501/ai-side-panel/blob/0b107608f863414e293794d7ec98c78576fe7e9c/extension/act-gate.js#L53-L61))
- Browser pages and the Chrome Web Store ([act-gate.js:23-30](https://github.com/rpp5501/ai-side-panel/blob/0b107608f863414e293794d7ec98c78576fe7e9c/extension/act-gate.js#L23-L30))
- Sites the user excluded, or sites outside the user's list if there is one ([act-gate.js:44-51](https://github.com/rpp5501/ai-side-panel/blob/0b107608f863414e293794d7ec98c78576fe7e9c/extension/act-gate.js#L44-L51))
- Addresses other than `http` and `https` ([act.js:132-137](https://github.com/rpp5501/ai-side-panel/blob/0b107608f863414e293794d7ec98c78576fe7e9c/extension/act.js#L132-L137))

There is no built-in list of sensitive sites.

## Taking over

A real click or key press in a tab the AI acted in pauses acting there. Pressing Esc twice within a second also stops the turn ([act.js:37-54](https://github.com/rpp5501/ai-side-panel/blob/0b107608f863414e293794d7ec98c78576fe7e9c/extension/act.js#L37-L54)). The user's next message hands the tab back ([act.js:256-262](https://github.com/rpp5501/ai-side-panel/blob/0b107608f863414e293794d7ec98c78576fe7e9c/extension/act.js#L256-L262)).

## Secrets

Password, card and code fields are painted black in screenshots ([tools.js:1141-1166](https://github.com/rpp5501/ai-side-panel/blob/0b107608f863414e293794d7ec98c78576fe7e9c/extension/tools.js#L1141-L1166)), and selections in them are not read ([selection.js:11-16](https://github.com/rpp5501/ai-side-panel/blob/0b107608f863414e293794d7ec98c78576fe7e9c/extension/selection.js#L11-L16)). The screenshot rule covers only the top frame, so a card field inside a payment provider's frame stays visible ([tools.js:1144](https://github.com/rpp5501/ai-side-panel/blob/0b107608f863414e293794d7ec98c78576fe7e9c/extension/tools.js#L1144)).

## Known limits

- Clicks and typing are synthetic events. Sites that insist on real input ignore them ([act.js:4-5](https://github.com/rpp5501/ai-side-panel/blob/0b107608f863414e293794d7ec98c78576fe7e9c/extension/act.js#L4-L5)).
- `chromeAx` is an optional setting that reads names from Chrome's own accessibility tree. It needs the `debugger` permission and works only in Dry run and Act ([ax-chrome.js:41-50](https://github.com/rpp5501/ai-side-panel/blob/0b107608f863414e293794d7ec98c78576fe7e9c/extension/ax-chrome.js#L41-L50)).

## Terminal agents (external MCP)

Off by default. When on, the helper writes a port and token to a local file, and `--external-mcp` uses them ([external-mcp.ts:101-124](https://github.com/rpp5501/ai-side-panel/blob/0b107608f863414e293794d7ec98c78576fe7e9c/helper/src/external-mcp.ts#L101-L124)) ([external-mcp.ts:169-186](https://github.com/rpp5501/ai-side-panel/blob/0b107608f863414e293794d7ec98c78576fe7e9c/helper/src/external-mcp.ts#L169-L186)). It offers eight read-only tools, for the active tab only ([protocol.ts:186-202](https://github.com/rpp5501/ai-side-panel/blob/0b107608f863414e293794d7ec98c78576fe7e9c/shared/protocol.ts#L186-L202)) ([browser-mcp.ts:341-363](https://github.com/rpp5501/ai-side-panel/blob/0b107608f863414e293794d7ec98c78576fe7e9c/helper/src/browser-mcp.ts#L341-L363)). An open panel shows a notice for each read ([external-notice.js:19-41](https://github.com/rpp5501/ai-side-panel/blob/0b107608f863414e293794d7ec98c78576fe7e9c/extension/external-notice.js#L19-L41)). Setup is in [External coding agents](../external-mcp.md).

The server listens on `127.0.0.1` at a random port. Chats and terminal agents use different random tokens ([browser-mcp.ts:78-101](https://github.com/rpp5501/ai-side-panel/blob/0b107608f863414e293794d7ec98c78576fe7e9c/helper/src/browser-mcp.ts#L78-L101)) ([browser-mcp.ts:413-421](https://github.com/rpp5501/ai-side-panel/blob/0b107608f863414e293794d7ec98c78576fe7e9c/helper/src/browser-mcp.ts#L413-L421)).
