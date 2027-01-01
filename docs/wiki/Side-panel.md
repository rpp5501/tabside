# Side panel

Verified against `claude/project-thread-201znr` @ `f075060`

This page covers the chat: history, tabs, provider switching and the features around the composer. What the AI may do on a page is on [Browser tools and safety](Browser-tools-and-safety.md).

## Chats and history

- Chats are stored in `chrome.storage.local`, one record per chat plus a small index, at most 1,000 chats or 32 MB. Scheduled answers nobody replied to are dropped first, then the oldest chats ([chat-store.js:1-38](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/extension/chat-store.js#L1-L38)). The earlier format (one list) is converted on first use and kept for 14 days, so the previous version still works. After that the previous version shows an empty history, although the chats are still stored: make a backup before going back ([chat-store.js:83-129](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/extension/chat-store.js#L83-L129)).
- Every save reads the stored list first, one window at a time. A failed read or a full store shows a message and leaves the stored chats alone. A chat deleted in one window is not saved back by another ([chat-store.js:155-161](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/extension/chat-store.js#L155-L161)) ([panel.js:358-383](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/extension/panel.js#L358-L383)).
- **Back up** in History saves all chats to a file. **Import** reads one ([panel.js:1896-1954](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/extension/panel.js#L1896-L1954)).
- Reopening the panel within 30 minutes of the last activity reopens that chat ([panel.js:337-338](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/extension/panel.js#L337-L338)) ([panel.js:2126-2147](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/extension/panel.js#L2126-L2147)).
- If the agent no longer has the chat, the panel starts a new session and sends the saved messages once, with the task state if there is one ([panel.js:2395-2411](https://github.com/rpp5501/ai-side-panel/blob/9a3d2f0fc7b0152b8de0fd6c3b96a850a1c7ea03/extension/panel.js#L2395-L2411)).
- Closing the panel ends the agent session, not the saved chat ([panel.js:4016-4018](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/extension/panel.js#L4016-L4018)).

History belongs to the extension's ID. A build with another ID starts empty. The key in the manifest fixes the ID ([manifest.json:6](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/extension/manifest.json#L6)). See [decision 0003](../decisions/0003-pin-the-extension-id.md).

## Tabs

- A chat belongs to the tab it started on. Moving to another tab starts a new chat, and coming back reopens the first one ([panel.js:2535-2570](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/extension/panel.js#L2535-L2570)).
- New chat, or opening another chat, stops an answer that is still arriving. What came so far is kept in History.
- `@` adds more tabs, up to 10 ([panel.js:2450-2451](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/extension/panel.js#L2450-L2451)).
- The helper keeps a tab readable until the chat ends, even after its chip is removed ([browser-mcp.ts:229-235](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/helper/src/browser-mcp.ts#L229-L235)).

## AI tabs and Settings

The Settings button in the header opens the Options page. Its first group, "AI providers", lists Anthropic, OpenAI, Google, NVIDIA and OpenRouter with the models each one offers. It shows whether its AI is ready and holds the API keys and, for Claude, ChatGPT and Gemini, the location of a program that isn't found by itself (`extension/options-providers.js`). They are kept in `chrome.storage.local`, never in sync storage, and a saved key is not shown again. Content scripts cannot read that storage (`setAccessLevel` in `extension/background.js`).

NVIDIA and OpenRouter have a tab only while their key is saved there. An open panel follows a change at once. A chat whose AI has lost its key stays readable and asks for a key.

"Appearance" sets the color theme: Default, VS Code, Neon, Nord or Cyberpunk. Default follows the computer's light or dark mode; the others are always dark. `extension/theme.js` runs in the head of each extension page and sets `data-theme` on `<html>`, and `extension/theme.css` holds the colors. The choice is in `chrome.storage.sync`, with a copy in `localStorage` so a page opens in the right colors. A new theme needs a color block in `theme.css`, its name in `theme.js` and an option in `options.html`; `extension/test/theme.test.js` checks that the three agree and that the text is readable. Boxes drawn on web pages keep their own colors.

## Changing provider

The chat stays open. The new provider gets the messages once, in at most 60,000 characters. A longer chat is shortened: the original goal, the user's rules and corrections, the task state and the newest messages stay, and a note says what was left out ([task-handoff.js:266-420](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/extension/task-handoff.js#L266-L420)) ([panel.js:770-772](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/extension/panel.js#L770-L772)) ([panel.js:843-884](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/extension/panel.js#L843-L884)). Fork works the same way ([panel.js:810-842](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/extension/panel.js#L810-L842)). Page text is read again, not copied.

Model and effort choices are saved per provider ([panel.js:394-439](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/extension/panel.js#L394-L439)). A prompt waits until the agent confirms them ([panel.js:3743-3782](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/extension/panel.js#L3743-L3782)).

### When a provider fails

If an answer fails or comes back empty, up to three buttons offer the same question to another installed provider, with the same pages and files. They do not appear after a page action or a step of unknown outcome, and nothing is sent if a page has changed since ([panel.js:886-965](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/extension/panel.js#L886-L965)) ([panel.js:1296-1304](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/extension/panel.js#L1296-L1304)).

A meter shows how full the chat is when the provider reports it. From 80%, **Continue in a fresh chat** starts a new chat with the same provider and a summary of this one ([panel.js:486-501](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/extension/panel.js#L486-L501)).

## What is added to a message

| Added | When |
| --- | --- |
| Selected text | The user highlighted something in a tab of this chat (`showSelection` in `extension/panel.js`) or in the chat itself, such as part of an earlier answer (`document.onselectionchange` in `extension/panel.js`). Clicking elsewhere in the chat, or ×, drops it; clicking the message box does not |
| Passages with comments | The user pressed **Comment** on the Selected chip, once or for several passages (`extension/panel-passages.js`). Each passage of this chat gets a numbered marker; the chip above the message box opens a list to edit or delete them. Passages are sent as a quote; comments are sent, and saved, as part of the user's own message, matched by number. They can be sent without other text. They are lost when the chat is left or the panel closes |
| Site notes | A shared tab matches the note's site ([panel.js:3709-3712](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/extension/panel.js#L3709-L3712)) |
| Memory | First message of a chat, if memory is on (off by default) ([panel.js:3648-3652](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/extension/panel.js#L3648-L3652)) ([panel.js:3713-3716](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/extension/panel.js#L3713-L3716)) |
| Earlier messages | After a fork or provider change ([panel.js:3733-3736](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/extension/panel.js#L3733-L3736)) |
| Screenshot of the view | The tab shows a PDF, video, canvas or large image, or the question asks where a control is ([ui-help.js:13-17](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/extension/ui-help.js#L13-L17)), and the provider takes images. An unchanged view is not sent twice in a chat ([view-reuse.js:40-62](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/extension/view-reuse.js#L40-L62)) ([panel.js:3820-3850](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/extension/panel.js#L3820-L3850)) |
| Shared screen frame | The screen changed since the last one the model surely received ([panel.js:3617-3635](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/extension/panel.js#L3617-L3635)) |
| Answer style | One is switched on for the chat ([panel.js:3724-3725](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/extension/panel.js#L3724-L3725)) |

A line above the composer lists what is being sent. It counts every tab and names two ([panel.js:3657-3672](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/extension/panel.js#L3657-L3672)) ([outgoing.js:21-28](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/extension/outgoing.js#L21-L28)).

A question about where a control is or how to change a setting also tells the model to look in the product's own documentation first ([helper.ts:219-223](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/helper/src/helper.ts#L219-L223)).

## Sending

Reading files, the screen and the page takes a moment. Pressing Enter again during that time sends nothing, and the new text stays in the box. If a file cannot be read, nothing is sent and the question and its files go back into the box ([panel.js:3600-3615](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/extension/panel.js#L3600-L3615)) ([panel.js:3563-3570](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/extension/panel.js#L3563-L3570)).

## Message box size

The box is one line high and grows with the text up to 140 px. Dragging the handle above it, or pressing the up and down arrow keys on the handle, sets a larger size, up to 60% of the window. The size is remembered, and a double-click resets it ([panel.js:3142-3179](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/extension/panel.js#L3142-L3179)).

## Resuming a task

The panel keeps a short record of a chat that looks like a task: the goal, the user's rules, the steps taken and the sources ([task-state.js:44-67](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/extension/task-state.js#L44-L67)) ([panel.js:996-1033](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/extension/panel.js#L996-L1033)). It is saved with the chat.

- An action counts as "uncertain" from its start until the page shows a change ([panel.js:1005-1020](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/extension/panel.js#L1005-L1020)).
- If the turn stops early, or the panel closes during it, **Resume task** appears. The user can edit the record before it is sent ([panel.js:1036-1075](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/extension/panel.js#L1036-L1075)).
- The model is told to check uncertain actions first. Every new action still needs its own approval.

A reply cut off by the length limit gets **Continue** instead.

## Watch this tab

The panel rereads a tab every 30 seconds to 30 minutes (default 1 minute), for at most 8 hours ([watch.js:4-6](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/extension/watch.js#L4-L6)). It asks a model only when the text changed ([watch.js:99-123](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/extension/watch.js#L99-L123)). Chrome's on-device model is used when ready, otherwise the chat's own provider ([watch.js:51-69](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/extension/watch.js#L51-L69)). Checks stop when the panel closes.

## Skills, routines and notes

| Feature | Stored in | Notes |
| --- | --- | --- |
| Skills (`/`) | `storage.sync`, one key each ([skills.js:1-3](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/extension/skills.js#L1-L3)) | Built-in ones can be hidden, not deleted |
| Routines | `storage.local`, 30 at most ([routines.js:1-11](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/extension/routines.js#L1-L11)) | Replayed without the model, only in Act mode ([panel-routines.js:247-255](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/extension/panel-routines.js#L247-L255)) |
| Site notes | `storage.sync`, 1,000 characters per site ([site-notes.js:1-5](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/extension/site-notes.js#L1-L5)) | The longest matching host wins ([site-notes.js:106-129](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/extension/site-notes.js#L106-L129)) |
| Memory | `storage.local`, 12 preferences and 12 recent tasks ([memory.js:1-9](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/extension/memory.js#L1-L9)) | Off by default |

Text in braces, such as `{order}` in typed text or in an address after the site name, is a blank: the panel asks for its value on each run and does not store it ([panel-routines.js:264-275](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/extension/panel-routines.js#L264-L275)). After the AI finishes a routine that failed partway, **Update this routine** shows the old and new steps and replaces them ([panel-routines.js:83-134](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/extension/panel-routines.js#L83-L134)).

A replayed routine passes the same checks as the AI. A step that cannot be undone waits for a real click ([panel-routines.js:1-3](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/extension/panel-routines.js#L1-L3)) ([panel-routines.js:285-291](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/extension/panel-routines.js#L285-L291)). If a step fails, the AI gets the rest ([panel-routines.js:325-347](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/extension/panel-routines.js#L325-L347)).

## Scheduled prompts

Options can save up to 20 prompts that run daily or every 1 to 24 hours, while the browser is open ([schedules.js:6-32](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/extension/schedules.js#L6-L32)) ([schedules.js:64-76](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/extension/schedules.js#L64-L76)). The service worker runs them one at a time, and one that was missed runs once ([background.js:533-566](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/extension/background.js#L533-L566)) ([schedules.js:101-113](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/extension/schedules.js#L101-L113)).

- The AI gets the prompt and, if an address is given, the text of that page. The page is opened in a background tab and closed again. The page text is marked as untrusted data ([schedule-runner.js:7-47](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/extension/schedule-runner.js#L7-L47)).
- Browser tools and permission requests are refused ([background.js:317-326](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/extension/background.js#L317-L326)). Nothing runs while PC access is on ([helper.ts:701-702](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/helper/src/helper.ts#L701-L702)).
- Claude gets no web search ([helper.ts:81](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/helper/src/helper.ts#L81)). The other providers have no such switch for one chat, so they can still search.
- A run stops after 10 minutes. The answer is saved as a chat in History, and the last 15 results are kept ([schedule-runner.js:133-146](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/extension/schedule-runner.js#L133-L146)).
- The next panel shows a notice with a button that opens the answer ([background.js:515-522](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/extension/background.js#L515-L522)) ([panel.js:2089-2110](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/extension/panel.js#L2089-L2110)).
- The helper must confirm these limits before the prompt is sent. An older helper does not, so the run fails and says to update it ([schedule-runner.js:95-99](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/extension/schedule-runner.js#L95-L99)).

## Turn tracing

On by default. The helper writes the times from Send to the first visible words and to the end to `timing.log`, without any text or addresses. Setting `aispTurnTrace` in the panel's `localStorage` to `1` also prints them in the console, and `0` turns tracing off ([panel.js:106-121](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/extension/panel.js#L106-L121)) ([timing.ts:30-41](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/helper/src/timing.ts#L30-L41)).

## Rendering

Model output is untrusted. It reaches the page only as text nodes, never as HTML ([panel.js:1-3](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/extension/panel.js#L1-L3)). Math is drawn by a vendored copy of Temml ([markdown.js:7](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/extension/markdown.js#L7)).
