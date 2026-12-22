# Side panel

Verified against `main` @ `0b10760`

This page covers the chat: history, tabs, provider switching and the features around the composer. What the AI may do on a page is on [Browser tools and safety](Browser-tools-and-safety.md).

## Chats and history

- Chats are stored in `chrome.storage.local`, at most 200 chats or 8 MB. The oldest are dropped first ([panel.js:116-134](https://github.com/rpp5501/ai-side-panel/blob/0b107608f863414e293794d7ec98c78576fe7e9c/extension/panel.js#L116-L134)).
- Reopening the panel within 30 minutes of the last activity reopens that chat ([panel.js:117-119](https://github.com/rpp5501/ai-side-panel/blob/0b107608f863414e293794d7ec98c78576fe7e9c/extension/panel.js#L117-L119)) ([panel.js:1306-1313](https://github.com/rpp5501/ai-side-panel/blob/0b107608f863414e293794d7ec98c78576fe7e9c/extension/panel.js#L1306-L1313)).
- If the agent no longer has the chat, the panel starts a new session and sends the saved messages once ([panel.js:1517-1524](https://github.com/rpp5501/ai-side-panel/blob/0b107608f863414e293794d7ec98c78576fe7e9c/extension/panel.js#L1517-L1524)).
- Closing the panel ends the agent session, not the saved chat ([panel.js:2924-2926](https://github.com/rpp5501/ai-side-panel/blob/0b107608f863414e293794d7ec98c78576fe7e9c/extension/panel.js#L2924-L2926)).

History belongs to the extension's ID. A build with another ID starts empty. The key in the manifest fixes the ID ([manifest.json:6](https://github.com/rpp5501/ai-side-panel/blob/0b107608f863414e293794d7ec98c78576fe7e9c/extension/manifest.json#L6)). See [decision 0003](../decisions/0003-pin-the-extension-id.md).

## Tabs

- A chat belongs to the tab it started on. Moving to another tab starts a new chat, and coming back reopens the first one ([panel.js:1654-1679](https://github.com/rpp5501/ai-side-panel/blob/0b107608f863414e293794d7ec98c78576fe7e9c/extension/panel.js#L1654-L1679)).
- `@` adds more tabs, up to 10 ([panel.js:1569-1570](https://github.com/rpp5501/ai-side-panel/blob/0b107608f863414e293794d7ec98c78576fe7e9c/extension/panel.js#L1569-L1570)).
- The helper keeps a tab readable until the chat ends, even after its chip is removed ([browser-mcp.ts:141-147](https://github.com/rpp5501/ai-side-panel/blob/0b107608f863414e293794d7ec98c78576fe7e9c/helper/src/browser-mcp.ts#L141-L147)).

## Changing provider

The chat stays open. The new provider gets the messages once, as text cut to the last 60,000 characters ([panel.js:550-554](https://github.com/rpp5501/ai-side-panel/blob/0b107608f863414e293794d7ec98c78576fe7e9c/extension/panel.js#L550-L554)) ([panel.js:601-636](https://github.com/rpp5501/ai-side-panel/blob/0b107608f863414e293794d7ec98c78576fe7e9c/extension/panel.js#L601-L636)). Fork works the same way ([panel.js:590-600](https://github.com/rpp5501/ai-side-panel/blob/0b107608f863414e293794d7ec98c78576fe7e9c/extension/panel.js#L590-L600)). Page text is read again, not copied.

Model and effort choices are saved per provider ([panel.js:193-238](https://github.com/rpp5501/ai-side-panel/blob/0b107608f863414e293794d7ec98c78576fe7e9c/extension/panel.js#L193-L238)). A prompt waits until the agent confirms them ([panel.js:2688-2700](https://github.com/rpp5501/ai-side-panel/blob/0b107608f863414e293794d7ec98c78576fe7e9c/extension/panel.js#L2688-L2700)).

## What is added to a message

| Added | When |
| --- | --- |
| Selected text | The user highlighted something in a tab of this chat ([panel.js:2655-2662](https://github.com/rpp5501/ai-side-panel/blob/0b107608f863414e293794d7ec98c78576fe7e9c/extension/panel.js#L2655-L2662)) |
| Site notes | A shared tab matches the note's site ([panel.js:2663-2666](https://github.com/rpp5501/ai-side-panel/blob/0b107608f863414e293794d7ec98c78576fe7e9c/extension/panel.js#L2663-L2666)) |
| Memory | First message of a chat, if memory is on (off by default) ([panel.js:2616-2620](https://github.com/rpp5501/ai-side-panel/blob/0b107608f863414e293794d7ec98c78576fe7e9c/extension/panel.js#L2616-L2620)) ([panel.js:2667-2670](https://github.com/rpp5501/ai-side-panel/blob/0b107608f863414e293794d7ec98c78576fe7e9c/extension/panel.js#L2667-L2670)) |
| Earlier messages | After a fork or provider change ([panel.js:2671-2674](https://github.com/rpp5501/ai-side-panel/blob/0b107608f863414e293794d7ec98c78576fe7e9c/extension/panel.js#L2671-L2674)) |
| Screenshot of the view | The tab shows a PDF, video, canvas or large image, and the provider takes images ([panel.js:2734-2759](https://github.com/rpp5501/ai-side-panel/blob/0b107608f863414e293794d7ec98c78576fe7e9c/extension/panel.js#L2734-L2759)) |
| Shared screen frame | The screen changed since the last one sent ([panel.js:2589-2606](https://github.com/rpp5501/ai-side-panel/blob/0b107608f863414e293794d7ec98c78576fe7e9c/extension/panel.js#L2589-L2606)) |
| Answer style | One is switched on for the chat ([panel.js:2682-2683](https://github.com/rpp5501/ai-side-panel/blob/0b107608f863414e293794d7ec98c78576fe7e9c/extension/panel.js#L2682-L2683)) |

A line above the composer lists what is being sent. It is incomplete; see [Disagreements](Disagreements.md#open).

## Watch this tab

The panel rereads a tab every 30 seconds to 30 minutes (default 1 minute), for at most 8 hours ([watch.js:4-6](https://github.com/rpp5501/ai-side-panel/blob/0b107608f863414e293794d7ec98c78576fe7e9c/extension/watch.js#L4-L6)). It asks a model only when the text changed ([watch.js:99-123](https://github.com/rpp5501/ai-side-panel/blob/0b107608f863414e293794d7ec98c78576fe7e9c/extension/watch.js#L99-L123)). Chrome's on-device model is used when ready, otherwise the chat's own provider ([watch.js:51-69](https://github.com/rpp5501/ai-side-panel/blob/0b107608f863414e293794d7ec98c78576fe7e9c/extension/watch.js#L51-L69)). Checks stop when the panel closes.

## Skills, routines and notes

| Feature | Stored in | Notes |
| --- | --- | --- |
| Skills (`/`) | `storage.sync`, one key each ([skills.js:1-3](https://github.com/rpp5501/ai-side-panel/blob/0b107608f863414e293794d7ec98c78576fe7e9c/extension/skills.js#L1-L3)) | Built-in ones can be hidden, not deleted |
| Routines | `storage.local`, 30 at most ([routines.js:1-9](https://github.com/rpp5501/ai-side-panel/blob/0b107608f863414e293794d7ec98c78576fe7e9c/extension/routines.js#L1-L9)) | Replayed without the model, only in Act mode ([panel-routines.js:108-116](https://github.com/rpp5501/ai-side-panel/blob/0b107608f863414e293794d7ec98c78576fe7e9c/extension/panel-routines.js#L108-L116)) |
| Site notes | `storage.sync`, 1,000 characters per site ([site-notes.js:1-5](https://github.com/rpp5501/ai-side-panel/blob/0b107608f863414e293794d7ec98c78576fe7e9c/extension/site-notes.js#L1-L5)) | The longest matching host wins ([site-notes.js:106-129](https://github.com/rpp5501/ai-side-panel/blob/0b107608f863414e293794d7ec98c78576fe7e9c/extension/site-notes.js#L106-L129)) |
| Memory | `storage.local`, 12 preferences and 12 recent tasks ([memory.js:1-9](https://github.com/rpp5501/ai-side-panel/blob/0b107608f863414e293794d7ec98c78576fe7e9c/extension/memory.js#L1-L9)) | Off by default |

A replayed routine passes the same checks as the AI. A step that cannot be undone waits for a real click ([panel-routines.js:1-3](https://github.com/rpp5501/ai-side-panel/blob/0b107608f863414e293794d7ec98c78576fe7e9c/extension/panel-routines.js#L1-L3)) ([panel-routines.js:132-138](https://github.com/rpp5501/ai-side-panel/blob/0b107608f863414e293794d7ec98c78576fe7e9c/extension/panel-routines.js#L132-L138)). If a step fails, the AI gets the rest ([panel-routines.js:173-184](https://github.com/rpp5501/ai-side-panel/blob/0b107608f863414e293794d7ec98c78576fe7e9c/extension/panel-routines.js#L173-L184)).

## Rendering

Model output is untrusted. It reaches the page only as text nodes, never as HTML ([panel.js:1-3](https://github.com/rpp5501/ai-side-panel/blob/0b107608f863414e293794d7ec98c78576fe7e9c/extension/panel.js#L1-L3)). Math is drawn by a vendored copy of Temml ([markdown.js:7](https://github.com/rpp5501/ai-side-panel/blob/0b107608f863414e293794d7ec98c78576fe7e9c/extension/markdown.js#L7)).
