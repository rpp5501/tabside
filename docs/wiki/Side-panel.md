# Side panel

Verified against `main` @ `e585770`

This page covers the chat: history, tabs, provider switching and the features around the composer. What the AI may do on a page is on [Browser tools and safety](Browser-tools-and-safety.md).

## Chats and history

- Chats are stored in `chrome.storage.local`, one record per chat plus a small index, at most 200 chats or 8 MB. Scheduled answers nobody replied to are dropped first, then the oldest chats. The earlier format (one list) is converted on first use and kept for 14 days, so the previous version still works. After that the previous version shows an empty history, although the chats are still stored: make a backup before going back ([panel.js:333-351](https://github.com/rpp5501/ai-side-panel/blob/e585770dadfd82f840171fff5a0bbc911deecd11/extension/panel.js#L333-L351)).
- Every save reads the stored list first, one window at a time. A failed read or a full store shows a message and leaves the stored chats alone. A chat deleted in one window is not saved back by another.
- **Back up** in History saves all chats to a file. **Import** reads one.
- Reopening the panel within 30 minutes of the last activity reopens that chat ([panel.js:334-336](https://github.com/rpp5501/ai-side-panel/blob/e585770dadfd82f840171fff5a0bbc911deecd11/extension/panel.js#L334-L336)) ([panel.js:1917-1924](https://github.com/rpp5501/ai-side-panel/blob/aed7b95ea7b1e93b1576d45f9e59c1c11693cba3/extension/panel.js#L1917-L1924)).
- If the agent no longer has the chat, the panel starts a new session and sends the saved messages once, with the task state if there is one ([panel.js:2161-2168](https://github.com/rpp5501/ai-side-panel/blob/aed7b95ea7b1e93b1576d45f9e59c1c11693cba3/extension/panel.js#L2161-L2168)).
- Closing the panel ends the agent session, not the saved chat ([panel.js:3725-3727](https://github.com/rpp5501/ai-side-panel/blob/aed7b95ea7b1e93b1576d45f9e59c1c11693cba3/extension/panel.js#L3725-L3727)).

History belongs to the extension's ID. A build with another ID starts empty. The key in the manifest fixes the ID ([manifest.json:6](https://github.com/rpp5501/ai-side-panel/blob/e585770dadfd82f840171fff5a0bbc911deecd11/extension/manifest.json#L6)). See [decision 0003](../decisions/0003-pin-the-extension-id.md).

## Tabs

- A chat belongs to the tab it started on. Moving to another tab starts a new chat, and coming back reopens the first one ([panel.js:2301-2326](https://github.com/rpp5501/ai-side-panel/blob/aed7b95ea7b1e93b1576d45f9e59c1c11693cba3/extension/panel.js#L2301-L2326)).
- `@` adds more tabs, up to 10 ([panel.js:2216-2217](https://github.com/rpp5501/ai-side-panel/blob/aed7b95ea7b1e93b1576d45f9e59c1c11693cba3/extension/panel.js#L2216-L2217)).
- The helper keeps a tab readable until the chat ends, even after its chip is removed ([browser-mcp.ts:229-235](https://github.com/rpp5501/ai-side-panel/blob/e585770dadfd82f840171fff5a0bbc911deecd11/helper/src/browser-mcp.ts#L229-L235)).

## Changing provider

The chat stays open. The new provider gets the messages once, in at most 60,000 characters. A longer chat is shortened: the original goal, the user's rules and corrections, the task state and the newest messages stay, and a note says what was left out ([task-handoff.js:266-420](https://github.com/rpp5501/ai-side-panel/blob/e585770dadfd82f840171fff5a0bbc911deecd11/extension/task-handoff.js#L266-L420)) ([panel.js:765-767](https://github.com/rpp5501/ai-side-panel/blob/e585770dadfd82f840171fff5a0bbc911deecd11/extension/panel.js#L765-L767)) ([panel.js:838-877](https://github.com/rpp5501/ai-side-panel/blob/aed7b95ea7b1e93b1576d45f9e59c1c11693cba3/extension/panel.js#L838-L877)). Fork works the same way ([panel.js:805-837](https://github.com/rpp5501/ai-side-panel/blob/aed7b95ea7b1e93b1576d45f9e59c1c11693cba3/extension/panel.js#L805-L837)). Page text is read again, not copied.

Model and effort choices are saved per provider ([panel.js:410-455](https://github.com/rpp5501/ai-side-panel/blob/e585770dadfd82f840171fff5a0bbc911deecd11/extension/panel.js#L410-L455)). A prompt waits until the agent confirms them ([panel.js:3473-3493](https://github.com/rpp5501/ai-side-panel/blob/aed7b95ea7b1e93b1576d45f9e59c1c11693cba3/extension/panel.js#L3473-L3493)).

### When a provider fails

If an answer fails or comes back empty, up to three buttons offer the same question to another installed provider, with the same pages and files. They do not appear after a page action or a step of unknown outcome, and nothing is sent if a page has changed since.

A meter shows how full the chat is when the provider reports it. From 80%, **Continue in a fresh chat** starts a new chat with the same provider and a summary of this one.

## What is added to a message

| Added | When |
| --- | --- |
| Selected text | The user highlighted something in a tab of this chat ([panel.js:3438-3445](https://github.com/rpp5501/ai-side-panel/blob/aed7b95ea7b1e93b1576d45f9e59c1c11693cba3/extension/panel.js#L3438-L3445)) |
| Site notes | A shared tab matches the note's site ([panel.js:3446-3449](https://github.com/rpp5501/ai-side-panel/blob/aed7b95ea7b1e93b1576d45f9e59c1c11693cba3/extension/panel.js#L3446-L3449)) |
| Memory | First message of a chat, if memory is on (off by default) ([panel.js:3385-3389](https://github.com/rpp5501/ai-side-panel/blob/aed7b95ea7b1e93b1576d45f9e59c1c11693cba3/extension/panel.js#L3385-L3389)) ([panel.js:3450-3453](https://github.com/rpp5501/ai-side-panel/blob/aed7b95ea7b1e93b1576d45f9e59c1c11693cba3/extension/panel.js#L3450-L3453)) |
| Earlier messages | After a fork or provider change ([panel.js:3454-3457](https://github.com/rpp5501/ai-side-panel/blob/aed7b95ea7b1e93b1576d45f9e59c1c11693cba3/extension/panel.js#L3454-L3457)) |
| Screenshot of the view | The tab shows a PDF, video, canvas or large image, or the question asks where a control is ([ui-help.js:13-17](https://github.com/rpp5501/ai-side-panel/blob/e585770dadfd82f840171fff5a0bbc911deecd11/extension/ui-help.js#L13-L17)), and the provider takes images. An unchanged view is not sent twice in a chat ([view-reuse.js:40-62](https://github.com/rpp5501/ai-side-panel/blob/e585770dadfd82f840171fff5a0bbc911deecd11/extension/view-reuse.js#L40-L62)) ([panel.js:3530-3560](https://github.com/rpp5501/ai-side-panel/blob/aed7b95ea7b1e93b1576d45f9e59c1c11693cba3/extension/panel.js#L3530-L3560)) |
| Shared screen frame | The screen changed since the last one the model surely received ([panel.js:3354-3372](https://github.com/rpp5501/ai-side-panel/blob/aed7b95ea7b1e93b1576d45f9e59c1c11693cba3/extension/panel.js#L3354-L3372)) |
| Answer style | One is switched on for the chat ([panel.js:3465-3466](https://github.com/rpp5501/ai-side-panel/blob/aed7b95ea7b1e93b1576d45f9e59c1c11693cba3/extension/panel.js#L3465-L3466)) |

A line above the composer lists what is being sent. It counts every tab and names two ([panel.js:3394-3409](https://github.com/rpp5501/ai-side-panel/blob/aed7b95ea7b1e93b1576d45f9e59c1c11693cba3/extension/panel.js#L3394-L3409)) ([outgoing.js:21-28](https://github.com/rpp5501/ai-side-panel/blob/e585770dadfd82f840171fff5a0bbc911deecd11/extension/outgoing.js#L21-L28)).

A question about where a control is or how to change a setting also tells the model to look in the product's own documentation first ([helper.ts:210-214](https://github.com/rpp5501/ai-side-panel/blob/b6e2234df7579c74babcdcfb8bcdf3025da07e2c/helper/src/helper.ts#L210-L214)).

## Message box size

The box is one line high and grows with the text up to 140 px. Dragging the handle above it, or pressing the up and down arrow keys on the handle, sets a larger size, up to 60% of the window. The size is remembered, and a double-click resets it ([panel.js:2898-2935](https://github.com/rpp5501/ai-side-panel/blob/aed7b95ea7b1e93b1576d45f9e59c1c11693cba3/extension/panel.js#L2898-L2935)).

## Resuming a task

The panel keeps a short record of a chat that looks like a task: the goal, the user's rules, the steps taken and the sources ([task-state.js:44-67](https://github.com/rpp5501/ai-side-panel/blob/e585770dadfd82f840171fff5a0bbc911deecd11/extension/task-state.js#L44-L67)) ([panel.js:908-944](https://github.com/rpp5501/ai-side-panel/blob/aed7b95ea7b1e93b1576d45f9e59c1c11693cba3/extension/panel.js#L908-L944)). It is saved with the chat.

- An action counts as "uncertain" from its start until the page shows a change ([panel.js:917-931](https://github.com/rpp5501/ai-side-panel/blob/aed7b95ea7b1e93b1576d45f9e59c1c11693cba3/extension/panel.js#L917-L931)).
- If the turn stops early, or the panel closes during it, **Resume task** appears. The user can edit the record before it is sent ([panel.js:947-986](https://github.com/rpp5501/ai-side-panel/blob/aed7b95ea7b1e93b1576d45f9e59c1c11693cba3/extension/panel.js#L947-L986)).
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

Text in braces, such as `{order}` in typed text or in an address after the site name, is a blank: the panel asks for its value on each run and does not store it. After the AI finishes a routine that failed partway, **Update this routine** shows the old and new steps and replaces them.

A replayed routine passes the same checks as the AI. A step that cannot be undone waits for a real click ([panel-routines.js:1-3](https://github.com/rpp5501/ai-side-panel/blob/e585770dadfd82f840171fff5a0bbc911deecd11/extension/panel-routines.js#L1-L3)) ([panel-routines.js:132-138](https://github.com/rpp5501/ai-side-panel/blob/e585770dadfd82f840171fff5a0bbc911deecd11/extension/panel-routines.js#L132-L138)). If a step fails, the AI gets the rest ([panel-routines.js:173-184](https://github.com/rpp5501/ai-side-panel/blob/e585770dadfd82f840171fff5a0bbc911deecd11/extension/panel-routines.js#L173-L184)).

## Scheduled prompts

Options can save up to 20 prompts that run daily or every 1 to 24 hours, while the browser is open. The service worker runs them one at a time, and one that was missed runs once.

- The AI gets the prompt and, if an address is given, the text of that page. The page is opened in a background tab and closed again.
- Browser tools and permission requests are refused. Nothing runs while PC access is on.
- Claude gets no web search. The other providers have no such switch for one chat, so they can still search.
- A run stops after 10 minutes. The answer is saved as a chat in History, and the last 15 results are kept.
- The helper must confirm these limits before the prompt is sent. An older helper does not, so the run fails and says to update it.

## Turn tracing

On by default. The helper writes the times from Send to the first visible words and to the end to `timing.log`, without any text or addresses. Setting `aispTurnTrace` in the panel's `localStorage` to `1` also prints them in the console, and `0` turns tracing off.

## Rendering

Model output is untrusted. It reaches the page only as text nodes, never as HTML ([panel.js:1-3](https://github.com/rpp5501/ai-side-panel/blob/e585770dadfd82f840171fff5a0bbc911deecd11/extension/panel.js#L1-L3)). Math is drawn by a vendored copy of Temml ([markdown.js:7](https://github.com/rpp5501/ai-side-panel/blob/e585770dadfd82f840171fff5a0bbc911deecd11/extension/markdown.js#L7)).
