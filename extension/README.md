# Extension

The Chrome extension: plain JavaScript modules, no build step. How it works is in the wiki: [Side panel](../docs/wiki/Side-panel.md) and [Browser tools and safety](../docs/wiki/Browser-tools-and-safety.md).

| Files | Purpose |
| --- | --- |
| `background.js` | Service worker: connects to the helper, routes messages, runs browser tools |
| `panel.js`, `panel.html`, `panel.css` | The side panel |
| `welcome.*` | First run: consent, then the helper setup |
| `theme.js`, `theme.css` | Color themes, loaded by every page of the extension |
| `tools.js` | Reading tools: page text, elements, screenshot, history, PDF download |
| `act.js`, `act-gate.js`, `act-ui.js` | Clicking and typing, the rules that allow it, and its status chip |
| `selection.js` | Content script that reports selected text |
| `local-pdf.js`, `local-pdf-view.js` | Reopen a local PDF at the extension's own address, so that selected text can be read |
| `markdown.js`, `vendor/temml*` | Rendering answers and math |
| `script-facts.js`, `vendor/acorn.mjs` | Turning a page's scripts into short facts for `inspect_page` |
| `voice.js`, `mic.*` | Dictation and reading aloud |
| `share.*`, `frame-gate.js` | Screen sharing |
| `watch.js`, `watch-panel.js` | Watch this tab |
| `chat-store.js` | Saved chats: the only code that writes them |
| `schedules.js`, `schedule-runner.js` | Scheduled prompts |
| `skills.js`, `routines.js`, `panel-routines.js` | Saved prompts and replayable steps |
| `memory.js`, `site-notes.js`, `panel-site-memory.js` | Memory and notes per site |
| `task-state.js`, `task-handoff.js` | Task record for Resume, and the summary given to a new provider |
| `view-reuse.js`, `ui-help.js` | Skips unchanged screenshots; spots questions about where a control is |
| `panel-passages.js` | Passages picked for the next message, each with a comment |
| `export.js`, `outgoing.js`, `external-notice.js` | Table export, the "Sending to" line, the external-read notice |
| `options*.js`, `external-mcp-options.js`, `options.html` | The Options page |
| `mock-helper.js` | Fake helper for opening `panel.html?mock=1` without the extension |

```powershell
npm.cmd run test:extension
```

After a change, press Reload on `chrome://extensions`.
