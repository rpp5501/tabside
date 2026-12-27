# Browser tools and safety

Verified against `claude/project-thread-201znr` @ `f075060`

This page covers what the AI can read and do in the browser, and what stops it. Permission requests in general are on [Helper](Helper.md#permissions).

## Modes

The user picks one mode in Options. The default is Guide ([act-gate.js:5-13](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/extension/act-gate.js#L5-L13)).

| Mode | Read | Point | Act |
| --- | --- | --- | --- |
| Look only (`read`) | yes | no | no |
| Guide (`guide`) | yes | yes | no |
| Dry run (`dryrun`) | yes | yes | marks the target, changes nothing |
| Act (`act`) | yes | yes | yes, with an Allow card |

The mode decides which tools the model is offered, and calls to other tools are rejected ([protocol.ts:183-189](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/shared/protocol.ts#L183-L189)) ([browser-mcp.ts:29-37](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/helper/src/browser-mcp.ts#L29-L37)). The badge in the panel shows the mode and opens the setting ([act-ui.js:8-24](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/extension/act-ui.js#L8-L24)). The extension checks the mode again ([act.js:552-555](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/extension/act.js#L552-L555)).

## Tools

| Tool | Does |
| --- | --- |
| `list_tabs` | Lists the tabs shared with this chat ([browser-mcp.ts:599-602](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/helper/src/browser-mcp.ts#L599-L602)) |
| `get_page_text` | Text of all frames, including collapsed parts ([tools.js:564-635](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/extension/tools.js#L564-L635)). Star ratings drawn by CSS are included as their label or class, such as `[star-rating Three]` |
| `find_in_page` | Exact text in one shared web page: up to 25 matches, with a note on what was not searched ([tools.js:702-1006](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/extension/tools.js#L702-L1006)) |
| `get_selection` | Selected text |
| `get_accessibility_tree` | Up to 500 visible elements with a reference number each, filtered by role or name on request. Items in closed menus are left out ([tools.js:1070-1081](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/extension/tools.js#L1070-L1081)). Says when there are more ([tools.js:1363-1383](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/extension/tools.js#L1363-L1383)) |
| `screenshot` | The visible part of the tab in front. Discarded if another tab or page is showing by then ([tools.js:1740-1750](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/extension/tools.js#L1740-L1750)) ([tools.js:1752-1765](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/extension/tools.js#L1752-L1765)) |
| `get_page_images` | Up to four pictures by the number they have in the page text, such as `[Image 3: Red shoe]`: photos, SVG pictures, CSS backgrounds and canvases, also far down the page or with the tab in the background (`getPageImages` in `extension/tools.js`) |
| `get_page_html` | The page as HTML, closed components included, without scripts and styles. A CSS selector or the words of a link narrow it down (`getPageHtml` in `extension/tools.js`) |
| `inspect_page` | What is behind the main page, as a short summary instead of code: failed requests, requests for data, and what the scripts do (what each button checks and does, what happens on load, tables of prices or rules). With words, the parts about them and the data the page keeps; with an address, the data that request brought, as a table (`inspectPage` in `extension/tools.js`) |
| `search_history` | Browser history ([tools.js:1478-1514](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/extension/tools.js#L1478-L1514)) |
| `highlight_elements` | Draws boxes; never clicks ([tools.js:1385-1391](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/extension/tools.js#L1385-L1391)) |
| `navigate`, `click`, `type`, `scroll` | Actions ([act.js:551-626](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/extension/act.js#L551-L626)). `scroll` to the bottom goes on until an endless list stops growing, for at most 20 seconds |

Tools that read a tab work only on tabs shared with the chat, or opened by the AI ([browser-mcp.ts:585-627](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/helper/src/browser-mcp.ts#L585-L627)). `search_history` is not tied to a tab, so that rule does not limit it.

## What happens before a click

![The steps from the permission request to the click, with the four ways it can stop](../diagrams/before-the-ai-clicks/before-the-ai-clicks.svg)

1. The helper asks the extension what the action would do. A target that is not allowed is rejected without asking the user ([helper.ts:1432-1440](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/helper/src/helper.ts#L1432-L1440)).
2. The card shows the action and the site. Actions that cannot be undone are marked ([panel.js:1233-1264](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/extension/panel.js#L1233-L1264)) ([act-gate.js:63-81](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/extension/act-gate.js#L63-L81)).
3. Allow covers one call with the arguments on the card. If the adapter gave no arguments, it covers the next call of that tool ([browser-mcp.ts:241-257](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/helper/src/browser-mcp.ts#L241-L257)).
4. The extension checks the element again just before acting: still there, visible, enabled, same role and name, and not covered by something else ([act.js:229-302](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/extension/act.js#L229-L302)).
5. It watches the page for up to 0.3 seconds and tells the AI what changed: address, dialog, focus, checked state, typed value ([act.js:421-462](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/extension/act.js#L421-L462)) ([act.js:36-104](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/extension/act.js#L36-L104)). "No visible change" and "outcome unknown" come with the advice to look before repeating ([act.js:110-132](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/extension/act.js#L110-L132)).

A form counts as confirmed only when the address changes, because a rejected form looks the same as a sent one until then ([act.js:47-52](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/extension/act.js#L47-L52)).

Scrolling in Act mode needs no card ([helper.ts:1425-1431](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/helper/src/helper.ts#L1425-L1431)).

## What is always refused

- Typing into password, card or code fields ([act-gate.js:53-61](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/extension/act-gate.js#L53-L61))
- Browser pages and the Chrome Web Store ([act-gate.js:23-30](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/extension/act-gate.js#L23-L30))
- Sites the user excluded, or sites outside the user's list if there is one ([act-gate.js:44-51](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/extension/act-gate.js#L44-L51))
- Addresses other than `http` and `https` ([act.js:479-484](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/extension/act.js#L479-L484))

There is no built-in list of sensitive sites.

## Taking over

A real click or key press in a tab the AI acted in pauses acting there. Pressing Esc twice within a second also stops the turn ([act.js:209-226](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/extension/act.js#L209-L226)). The user's next message hands the tab back ([act.js:634-640](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/extension/act.js#L634-L640)).

## Secrets

Gemini's adapter saves pictures from tools to a file its model can't open. So the helper keeps each screenshot or page picture Gemini asks for and sends it as a second message in the same turn ([helper.ts:1357-1362](https://github.com/rpp5501/ai-side-panel/blob/9cbc06359102d35d9cdf26034710be1c27587938/helper/src/helper.ts#L1357-L1362)).

Password, card and code fields are painted black in screenshots ([tools.js:1713-1738](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/extension/tools.js#L1713-L1738)), and selections in them are not read ([selection.js:11-16](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/extension/selection.js#L11-L16)). An embedded frame that shows such a field, such as a payment provider's card form, is painted over whole. If its place on the page can't be found, no screenshot is taken ([tools.js:1779-1784](https://github.com/rpp5501/ai-side-panel/blob/804d2906fe1bbfada5cb2c8b3ee95b721790f564/extension/tools.js#L1779-L1784)).

`get_page_images` takes a picture from Chrome's saved copy of the page (`chrome.pageCapture`), which holds what the user sees, also behind a sign-in or at an address that works only once. A picture that hasn't loaded yet is downloaded instead, with the user's cookies only when it is on the page's own site, and never from a local network address of another site. When the page itself doesn't have the picture's address yet, the AI is told that it loads once the page is scrolled to it. The saved copy also holds the page's HTML, passwords included, so everything but the chosen pictures is dropped in the extension (`savedPictures` in `extension/tools.js`). Pictures are scaled to 2,000 pixels and re-encoded, which removes the place and time a camera writes into a photo.

`get_page_html` writes `[hidden]` for the values of secret and hidden fields, for attributes and address parts named like a key or token, and for signed tokens (`extractPageHtmlInContent` in `extension/tools.js`). A secret that a site puts in an attribute with an ordinary name is not recognised.

`inspect_page` sends facts, not code. `scriptFacts` in `extension/script-facts.js` parses each script in the browser, without running it or asking an AI, and writes out handlers, conditions, tables and requests in short lines. Scripts over 40 KB, mostly libraries, are read only when they contain one of the words or belong to a button that matches them. A page's scripts get 2 seconds together, and the result is about 5,000 characters of facts at most; it says what was left out.

With words, it starts from the buttons and fields whose label matches them. `buttonsInPage` in `extension/tools.js` runs in the page and collects what ties each one to code: the functions that React, Vue, Svelte, Angular, jQuery and similar libraries keep on it or on the parts around it, method names in its HTML (`@click`, `data-action`), its id, classes and data attributes, and the form it sends. `scriptFacts` then finds that code: first by the function's own text, then by the method name, then by a selector that fits this button. The closest match wins. In a script file over 5 MB, only the functions tied to a matching button are cut out and read (`narrow` in `extension/script-facts.js`). An extension cannot ask Chrome which handlers a button has, so a handler that is tied to a button in none of these ways is not found. The result then says so and quotes about 400 characters of the nearest code, with keys and tokens hidden. Known cases are compiled Dart and Elm, and pages that attach a handler only after another action. When a click is handled on the server, as in NiceGUI, the summary shows only what the browser sends.

`inspect_page` never reads cookies or stored site data. It replaces values that look like keys or tokens, the values of the site's cookies, which some sites copy into their data, and whatever the page's password and hidden fields hold, with `[hidden]` (`hideSecrets` in `extension/tools.js`). Script files are downloaded again, with the user's cookies only when they are on the page's own site. The answer to a data request comes only from Chrome's store, so nothing is sent again and many answers are no longer there. Console messages, and scripts and requests inside embedded frames, are not read.

## Known limits

- Pictures inside frames of other sites have no number, so the AI can't open them. A canvas drawn with WebGL usually can't be read either; both need a screenshot.

- Clicks and typing are synthetic events. Sites that insist on real input ignore them ([act.js:4-5](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/extension/act.js#L4-L5)).

## Terminal agents (external MCP)

Off by default. When on, the helper writes a port and token to a local file, and `--external-mcp` uses them ([external-mcp.ts:101-124](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/helper/src/external-mcp.ts#L101-L124)) ([external-mcp.ts:169-186](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/helper/src/external-mcp.ts#L169-L186)). It offers eight read-only tools, for the active tab only ([protocol.ts:213-229](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/shared/protocol.ts#L213-L229)) ([browser-mcp.ts:534-556](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/helper/src/browser-mcp.ts#L534-L556)). Every read is refused when no side panel is open ([background.js:340-346](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/extension/background.js#L340-L346)). The panel shows a notice for each one ([external-notice.js:19-41](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/extension/external-notice.js#L19-L41)). Setup is in [External coding agents](../external-mcp.md).

The server listens on `127.0.0.1` at a random port. Chats and terminal agents use different random tokens ([browser-mcp.ts:152-176](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/helper/src/browser-mcp.ts#L152-L176)) ([browser-mcp.ts:629-637](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/helper/src/browser-mcp.ts#L629-L637)).
