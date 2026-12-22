# Side panel

Verified against `main` @ `e585770`

This page covers the chat: history, tabs, provider switching and the features around the composer. What the AI may do on a page is on [Browser tools and safety](Browser-tools-and-safety.md).

## Chats and history

- Chats are stored in `chrome.storage.local`, at most 200 chats or 8 MB. The oldest are dropped first ([panel.js:333-351](https://github.com/rpp5501/ai-side-panel/blob/e585770dadfd82f840171fff5a0bbc911deecd11/extension/panel.js#L333-L351)).
- Reopening the panel within 30 minutes of the last activity reopens that chat ([panel.js:334-336](https://github.com/rpp5501/ai-side-panel/blob/e585770dadfd82f840171fff5a0bbc911deecd11/extension/panel.js#L334-L336)) ([panel.js:1915-1922](https://github.com/rpp5501/ai-side-panel/blob/e585770dadfd82f840171fff5a0bbc911deecd11/extension/panel.js#L1915-L1922)).
- If the agent no longer has the chat, the panel starts a new session and sends the saved messages once, with the task state if there is one ([panel.js:2159-2166](https://github.com/rpp5501/ai-side-panel/blob/e585770dadfd82f840171fff5a0bbc911deecd11/extension/panel.js#L2159-L2166)).
- Closing the panel ends the agent session, not the saved chat ([panel.js:3723-3725](https://github.com/rpp5501/ai-side-panel/blob/b6e2234df7579c74babcdcfb8bcdf3025da07e2c/extension/panel.js#L3723-L3725)).

History belongs to the extension's ID. A build with another ID starts empty. The key in the manifest fixes the ID ([manifest.json:6](https://github.com/rpp5501/ai-side-panel/blob/e585770dadfd82f840171fff5a0bbc911deecd11/extension/manifest.json#L6)). See [decision 0003](../decisions/0003-pin-the-extension-id.md).

## Tabs

- A chat belongs to the tab it started on. Moving to another tab starts a new chat, and coming back reopens the first one ([panel.js:2299-2324](https://github.com/rpp5501/ai-side-panel/blob/e585770dadfd82f840171fff5a0bbc911deecd11/extension/panel.js#L2299-L2324)).
- `@` adds more tabs, up to 10 ([panel.js:2214-2215](https://github.com/rpp5501/ai-side-panel/blob/e585770dadfd82f840171fff5a0bbc911deecd11/extension/panel.js#L2214-L2215)).
- The helper keeps a tab readable until the chat ends, even after its chip is removed ([browser-mcp.ts:229-235](https://github.com/rpp5501/ai-side-panel/blob/e585770dadfd82f840171fff5a0bbc911deecd11/helper/src/browser-mcp.ts#L229-L235)).

## Changing provider

The chat stays open. The new provider gets the messages once, in at most 60,000 characters. A longer chat is shortened: the original goal, the user's rules and corrections, the task state and the newest messages stay, and a note says what was left out ([task-handoff.js:266-420](https://github.com/rpp5501/ai-side-panel/blob/e585770dadfd82f840171fff5a0bbc911deecd11/extension/task-handoff.js#L266-L420)) ([panel.js:765-767](https://github.com/rpp5501/ai-side-panel/blob/e585770dadfd82f840171fff5a0bbc911deecd11/extension/panel.js#L765-L767)) ([panel.js:836-875](https://github.com/rpp5501/ai-side-panel/blob/e585770dadfd82f840171fff5a0bbc911deecd11/extension/panel.js#L836-L875)). Fork works the same way ([panel.js:803-835](https://github.com/rpp5501/ai-side-panel/blob/e585770dadfd82f840171fff5a0bbc911deecd11/extension/panel.js#L803-L835)). Page text is read again, not copied.

Model and effort choices are saved per provider ([panel.js:410-455](https://github.com/rpp5501/ai-side-panel/blob/e585770dadfd82f840171fff5a0bbc911deecd11/extension/panel.js#L410-L455)). A prompt waits until the agent confirms them ([panel.js:3471-3491](https://github.com/rpp5501/ai-side-panel/blob/b6e2234df7579c74babcdcfb8bcdf3025da07e2c/extension/panel.js#L3471-L3491)).

## What is added to a message

| Added | When |
| --- | --- |
| Selected text | The user highlighted something in a tab of this chat ([panel.js:3436-3443](https://github.com/rpp5501/ai-side-panel/blob/b6e2234df7579c74babcdcfb8bcdf3025da07e2c/extension/panel.js#L3436-L3443)) |
| Site notes | A shared tab matches the note's site ([panel.js:3444-3447](https://github.com/rpp5501/ai-side-panel/blob/b6e2234df7579c74babcdcfb8bcdf3025da07e2c/extension/panel.js#L3444-L3447)) |
| Memory | First message of a chat, if memory is on (off by default) ([panel.js:3383-3387](https://github.com/rpp5501/ai-side-panel/blob/b6e2234df7579c74babcdcfb8bcdf3025da07e2c/extension/panel.js#L3383-L3387)) ([panel.js:3448-3451](https://github.com/rpp5501/ai-side-panel/blob/b6e2234df7579c74babcdcfb8bcdf3025da07e2c/extension/panel.js#L3448-L3451)) |
| Earlier messages | After a fork or provider change ([panel.js:3452-3455](https://github.com/rpp5501/ai-side-panel/blob/b6e2234df7579c74babcdcfb8bcdf3025da07e2c/extension/panel.js#L3452-L3455)) |
| Screenshot of the view | The tab shows a PDF, video, canvas or large image, or the question asks where a control is ([ui-help.js:13-17](https://github.com/rpp5501/ai-side-panel/blob/e585770dadfd82f840171fff5a0bbc911deecd11/extension/ui-help.js#L13-L17)), and the provider takes images. An unchanged view is not sent twice in a chat ([view-reuse.js:40-62](https://github.com/rpp5501/ai-side-panel/blob/e585770dadfd82f840171fff5a0bbc911deecd11/extension/view-reuse.js#L40-L62)) ([panel.js:3528-3558](https://github.com/rpp5501/ai-side-panel/blob/b6e2234df7579c74babcdcfb8bcdf3025da07e2c/extension/panel.js#L3528-L3558)) |
| Shared screen frame | The screen changed since the last one the model surely received ([panel.js:3352-3370](https://github.com/rpp5501/ai-side-panel/blob/b6e2234df7579c74babcdcfb8bcdf3025da07e2c/extension/panel.js#L3352-L3370)) |
| Answer style | One is switched on for the chat ([panel.js:3463-3464](https://github.com/rpp5501/ai-side-panel/blob/b6e2234df7579c74babcdcfb8bcdf3025da07e2c/extension/panel.js#L3463-L3464)) |

A line above the composer lists what is being sent. It counts every tab and names two ([panel.js:3392-3407](https://github.com/rpp5501/ai-side-panel/blob/b6e2234df7579c74babcdcfb8bcdf3025da07e2c/extension/panel.js#L3392-L3407)) ([outgoing.js:21-28](https://github.com/rpp5501/ai-side-panel/blob/e585770dadfd82f840171fff5a0bbc911deecd11/extension/outgoing.js#L21-L28)).

A question about where a control is or how to change a setting also tells the model to look in the product's own documentation first ([helper.ts:210-214](https://github.com/rpp5501/ai-side-panel/blob/b6e2234df7579c74babcdcfb8bcdf3025da07e2c/helper/src/helper.ts#L210-L214)).

## Message box size

The box is one line high and grows with the text up to 140 px. Dragging the handle above it, or pressing the up and down arrow keys on the handle, sets a larger size, up to 60% of the window. The size is remembered, and a double-click resets it ([panel.js:2896-2933](https://github.com/rpp5501/ai-side-panel/blob/b6e2234df7579c74babcdcfb8bcdf3025da07e2c/extension/panel.js#L2896-L2933)).

## Resuming a task

The panel keeps a short record of a chat that looks like a task: the goal, the user's rules, the steps taken and the sources ([task-state.js:44-67](https://github.com/rpp5501/ai-side-panel/blob/e585770dadfd82f840171fff5a0bbc911deecd11/extension/task-state.js#L44-L67)) ([panel.js:906-942](https://github.com/rpp5501/ai-side-panel/blob/e585770dadfd82f840171fff5a0bbc911deecd11/extension/panel.js#L906-L942)). It is saved with the chat.

- An action counts as "uncertain" from its start until the page shows a change ([panel.js:915-929](https://github.com/rpp5501/ai-side-panel/blob/e585770dadfd82f840171fff5a0bbc911deecd11/extension/panel.js#L915-L929)).
- If the turn stops early, or the panel closes during it, **Resume task** appears. The user can edit the record before it is sent ([panel.js:945-984](https://github.com/rpp5501/ai-side-panel/blob/e585770dadfd82f840171fff5a0bbc911deecd11/extension/panel.js#L945-L984)).
- The model is told to check uncertain actions first. Every new action still needs its own approval.

A reply cut off by the length limit gets **Continue** instead.

## Watch this tab

The panel rereads a tab every 30 seconds to 30 minutes (default 1 minute), for at most 8 hours ([watch.js:4-6](https://github.com/rpp5501/ai-side-panel/blob/e585770dadfd82f840171fff5a0bbc911deecd11/extension/watch.js#L4-L6)). It asks a model only when the text changed ([watch.js:99-123](https://github.com/rpp5501/ai-side-panel/blob/e585770dadfd82f840171fff5a0bbc911deecd11/extension/watch.js#L99-L123)). Chrome's on-device model is used when ready, otherwise the chat's own provider ([watch.js:51-69](https://github.com/rpp5501/ai-side-panel/blob/e585770dadfd82f840171fff5a0bbc911deecd11/extension/watch.js#L51-L69)). Checks stop when the panel closes.

## Skills, routines and notes

| Feature | Stored in | Notes |
| --- | --- | --- |
| Skills (`/`) | `storage.sync`, one key each ([skills.js:1-3](https://github.com/rpp5501/ai-side-panel/blob/e585770dadfd82f840171fff5a0bbc911deecd11/extension/skills.js#L1-L3)) | Built-in ones can be hidden, not deleted |
| Routines | `storage.local`, 30 at most ([routines.js:1-9](https://github.com/rpp5501/ai-side-panel/blob/e585770dadfd82f840171fff5a0bbc911deecd11/extension/routines.js#L1-L9)) | Replayed without the model, only in Act mode ([panel-routines.js:108-116](https://github.com/rpp5501/ai-side-panel/blob/e585770dadfd82f840171fff5a0bbc911deecd11/extension/panel-routines.js#L108-L116)) |
| Site notes | `storage.sync`, 1,000 characters per site ([site-notes.js:1-5](https://github.com/rpp5501/ai-side-panel/blob/e585770dadfd82f840171fff5a0bbc911deecd11/extension/site-notes.js#L1-L5)) | The longest matching host wins ([site-notes.js:106-129](https://github.com/rpp5501/ai-side-panel/blob/e585770dadfd82f840171fff5a0bbc911deecd11/extension/site-notes.js#L106-L129)) |
| Memory | `storage.local`, 12 preferences and 12 recent tasks ([memory.js:1-9](https://github.com/rpp5501/ai-side-panel/blob/e585770dadfd82f840171fff5a0bbc911deecd11/extension/memory.js#L1-L9)) | Off by default |

A replayed routine passes the same checks as the AI. A step that cannot be undone waits for a real click ([panel-routines.js:1-3](https://github.com/rpp5501/ai-side-panel/blob/e585770dadfd82f840171fff5a0bbc911deecd11/extension/panel-routines.js#L1-L3)) ([panel-routines.js:132-138](https://github.com/rpp5501/ai-side-panel/blob/e585770dadfd82f840171fff5a0bbc911deecd11/extension/panel-routines.js#L132-L138)). If a step fails, the AI gets the rest ([panel-routines.js:173-184](https://github.com/rpp5501/ai-side-panel/blob/e585770dadfd82f840171fff5a0bbc911deecd11/extension/panel-routines.js#L173-L184)).

## Turn tracing

Off by default, for developers. Setting `aispTurnTrace` to `1` in the panel's `localStorage` logs times from Send to the first visible words and to the end, without any text or addresses ([panel.js:105-120](https://github.com/rpp5501/ai-side-panel/blob/e585770dadfd82f840171fff5a0bbc911deecd11/extension/panel.js#L105-L120)) ([panel.js:179-205](https://github.com/rpp5501/ai-side-panel/blob/e585770dadfd82f840171fff5a0bbc911deecd11/extension/panel.js#L179-L205)).

## Rendering

Model output is untrusted. It reaches the page only as text nodes, never as HTML ([panel.js:1-3](https://github.com/rpp5501/ai-side-panel/blob/e585770dadfd82f840171fff5a0bbc911deecd11/extension/panel.js#L1-L3)). Math is drawn by a vendored copy of Temml ([markdown.js:7](https://github.com/rpp5501/ai-side-panel/blob/e585770dadfd82f840171fff5a0bbc911deecd11/extension/markdown.js#L7)).
