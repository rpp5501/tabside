---
slug: settings-tab
status: trimmed after the person's feedback, not re-checked
shadcn_initialized: false
preset: none
created: 2026-12-24
base_commit: 938b506
---

# Settings tab and small panel changes: UI design contract

Covers four things: a Settings button in the panel, a new "AI providers" group on the existing settings page (`extension/options.html`, opened in a browser tab), which AI tabs the panel shows, and three small panel improvements. The other settings groups keep their content and order, except the AI provider list in Schedules. There is no GSD phase or roadmap behind this file.

**What matters most on screen:** the "AI providers" card is the first thing on the settings page. In each row the eye goes name, then status, then the field.

## Design system

| Property | Value |
|---|---|
| Tool, preset, component library | None. Plain HTML, CSS and JavaScript, as today |
| Icons | Inline SVG, 24 viewBox, stroke 2, round caps, `currentColor`, `aria-hidden="true"`, like the other header icons |
| Font | Each page keeps its own |

Reuse `.card`, `.setting`, `.setting-label`, `.setting-hint`, `.select-input`, `.skill-actions` and `.skill-error`. Search depends on `.group`, `.card`, `.setting`, `.card-title`, `.setting-label` and `.setting-hint`, so use them in the new rows.

## Look: unchanged

The person likes the current look of the panel and the settings page. Do not recolor or resize either one. The new group uses the settings page's existing variables, classes, text sizes and spacing in `options.css`.

- Buttons look like the page's other buttons: outlined, on the card color. Remove key uses the existing `.danger-btn` look (`--error-color` text and outline). Both styles are written per card today (`.memory button`, `.helper-card button`), so add the new card to those selectors.
- Provider names, labels and fields use `.setting-label` and `.select-input`. Hints and statuses use `.setting-hint`.
- Status dots are 8px, 4px before the words. Good is `--saved-color`. Amber is one new variable, `--warn-color`: `#8f5d12` light, `#e0a64a` dark. Hollow is an outline in `--text-muted`.
- 8px between a field and its button. Rows are separated by the existing `.setting-item` line.

## 1. Settings button in the panel

- Last of the header icons: Save, History, New chat, Settings. Class `icon-btn`, with `title` and `aria-label` "Settings".
- It calls `chrome.runtime.openOptionsPage()`, which brings an already open settings tab forward.
- All four icons stay on the first row at the panel's 280px minimum. The provider and model summary shortens with an ellipsis.

## 2. "AI providers" group

Changed 2026-12-29: rows are named after the company (Anthropic, OpenAI, Google, NVIDIA, OpenRouter), the hint starts with the models it offers ("The Claude models. …"), and the card is titled "Your providers". The rest of this section shows the older names.

- First group and first menu entry, `id="ai-providers"`. One card, titled "Your AIs".
- Card hint: "Choose which AIs the panel can use. Claude, ChatGPT and Gemini use your own sign-in. DeepSeek and Step 5 need an API key."
- One `.setting` row each, in the order of the panel's tabs: Claude, ChatGPT, Gemini, Step 5 (NIM), DeepSeek V4.1 Flash. A line separates rows.

```
DeepSeek V4.1 Flash                          ○ No key
Runs through OpenRouter. Its tab appears in the panel
once a key is saved. Get a key
API key
[ ••••••••••••••••••••••••••••••••••• ] [ Save key ]
```

The name is an `h4` with the class `setting-label`, so search finds it. It sits on the left with the status on the right. Below 480px the status goes under the name, and the buttons go under a full-width field.

### Status words

The dot repeats what the words say and is hidden from screen readers.

| Row | State | Dot | Words |
|---|---|---|---|
| Claude, ChatGPT, Gemini | Waiting for the helper | Hollow | Checking… |
| Claude, ChatGPT, Gemini | Helper did not answer | Hollow | Helper not running |
| Claude, ChatGPT, Gemini | Helper answered with an error | Amber | Could not check |
| Claude, ChatGPT, Gemini | Signed in | Good | Ready |
| Claude, ChatGPT, Gemini | Sign-in not known yet | Hollow | Installed |
| Claude, ChatGPT, Gemini | Signed out | Amber | Signed out |
| Claude, ChatGPT | Cannot be started | Amber | Not installed |
| Gemini | No location, or no program there | Amber | Not found |
| DeepSeek, Step 5 | No key | Hollow | No key |
| DeepSeek, Step 5 | Key saved | Good | Key saved |

- Say "Ready" only when the helper reports `signed_in`. "Installed" is the honest word before the first chat.
- "Key saved" does not claim that the key works. A rejected key shows in the chat, with the wording below.
- For "Signed out", add the hint "Open the panel and choose Sign in." For Claude: "Sign in with Claude Code on this computer."
- DeepSeek and Step 5 read their status from local storage and never wait for the helper, so a key can be saved without it.

### Hints, fields and buttons

| Row | Hint | Field label | Placeholder | Buttons |
|---|---|---|---|---|
| Claude | Uses your Claude Code sign-in. | Program location (optional) | Found automatically | Save location |
| ChatGPT | Uses your ChatGPT sign-in. | Program location (optional) | Found automatically | Save location |
| Gemini | Needs Google's Antigravity CLI. Set its location only if it isn't found. | Program location (optional) | Found automatically | Save location |
| Step 5 (NIM) | Runs through NVIDIA. Its tab appears in the panel once a key is saved. **Get a key** | API key | Paste a new key to replace it (only when one is saved) | Save key, Remove key |
| DeepSeek V4.1 Flash | Runs through OpenRouter. Its tab appears in the panel once a key is saved. **Get a key** | API key | Paste a new key to replace it (only when one is saved) | Save key, Remove key |

- Under the DeepSeek and Step 5 rows, once: "Keys are saved in this browser on this computer and sent only to NVIDIA or OpenRouter. They are not synced."
- Key fields: `type="password"`, `autocomplete="off"`, `spellcheck="false"`. Always empty on load. Never put a saved key, or part of one, back on the page.
- The location field shows the location in use, including one already set in `config.json`.
- Save is disabled while its field is empty after trimming spaces, except that saving an emptied location removes it. Remove appears only when a key is saved.
- The generic autosave in `options.js` must not touch these fields. They save only on the button or Enter.
- "Get a key" opens the provider's own key page in a new tab. Open each link once before merging.

### Saving and removing

| Action | What happens |
|---|---|
| Save key | Buttons disabled while saving. Field clears, status becomes "Key saved", badge says "Key saved. DeepSeek is now in the panel." Focus stays in the field |
| Save fails | What was typed stays. Row error: "Not saved: {reason}. Try again." |
| Remove key | The button row becomes "Remove this key? DeepSeek will leave the panel." with **Remove key** and **Keep key**, laid out like Memory's Clear all. Focus moves to Keep key |
| After removing | Status "No key", badge "Key removed". Focus moves to the key field |
| Keep key, or Escape | The first buttons return and focus goes back to Remove key |
| Save location, program found | Badge "Saved". The status updates |
| Save location, nothing there | Row error: "No program at that location. Check the path and save again." The old location stays in use |
| Save location, helper not running | What was typed stays. Row error: "Not saved: the helper is not running, so the location could not be checked. Try again in a moment." The old location stays in use |
| Save location with an empty field | Not possible: Save is disabled |

## 3. AI tabs in the panel

- DeepSeek and Step 5 have a tab only while their key is saved in Settings. No tab means no disabled button and no gap.
- Read this from local storage before the first draw, so a tab never flashes in or out at startup.
- Claude, ChatGPT and Gemini always have a tab. When one cannot start, it stays disabled, and its tooltip says "not installed" as today.
- Saving or removing a key updates an open panel at once and does not move focus.

| Case | Behavior |
|---|---|
| Last used AI is hidden when the panel opens | Start on the first AI that has a tab and is installed, with no error. If there is none: "No AI is ready yet. Set one up in Settings." |
| Key removed, its chat is empty | Move to the first AI that has a tab and is installed |
| Key removed, its chat has messages | Keep the chat on screen and disable Send. The sign-in bar says "DeepSeek needs an API key." with **Open Settings**. Choosing another tab carries the chat over, as today |
| Key removed while it is replying | Let the reply finish, then do the above |
| An old DeepSeek chat opened from History | Same bar as above |
| Key saved again | The bar goes away and Send works |
| Buttons that retry with another AI | Never offer a hidden AI |
| "AI provider" list in Schedules | Leave out an AI without a key. Keep one that a saved schedule already uses, marked "needs an API key" |

## 4. Small panel changes

Three changes, in order of value. The layout, icons and colors otherwise stay as they are.

### 4.1 Readable amber

Change the panel's light `--warn` from `#b7791f` to `#8f5d12`. It is 5.6:1 on white and 5.2:1 on the gray surface, where the old one was 3.6:1 and 3.4:1. This covers the Act badge, warnings in approval cards and the signed-out dot. Dark stays.

### 4.2 Mode badge that looks like a button

The badge ("Guide", "Act") opens the permission settings, but it is a flat 11px label under 20px high.

- 12px text, at least 24px high, and an `--accent` outline on hover. Text, colors per mode and position stay.
- Below 360px the badge's side padding is 4px, so Guide, Dry run and Act stay on one line at 280px. "Look only" already wraps to a second line there and may keep doing so.

### 4.3 Names on the model choices

The menus under the AI tabs show only values, such as "Medium", with no visible name. Give each menu a `title` with its name and value, for example "Reasoning effort: Medium", updated when it changes. Screen readers already get the name from the hidden label. On/off buttons keep the title they have.

## Copy elsewhere

| Where | Text |
|---|---|
| Helper error, no key | "DeepSeek needs an API key. Add one in Settings." (replaces "OPENROUTER_API_KEY is not set…"; same for Step 5) |
| Helper error, key rejected (401) | "OpenRouter did not accept your key. It may have expired. Save a new one in Settings." (NVIDIA for Step 5) |
| Helper error, Gemini not found | "Gemini was not found on this computer. Set its location in Settings." |

The key-rejected wording is matched in `helper/test/openai-acp.test.ts`, so change them together.

## Accessibility

- Every field has a visible label. Two rows share "API key", so join it to the provider's name with `aria-labelledby`. Buttons get the name too: `aria-label="Save key for DeepSeek"`.
- Link the hint and the row error to the field with `aria-describedby`; set `aria-invalid` while the error shows. The error uses `role="alert"`.
- The page badge announces results. Row statuses are not live regions, so five rows do not all speak on load.
- Everything works by keyboard, with the page's existing focus outline. Nothing relies on color alone.

## Registry safety

No third-party components or icons. Not applicable.

## Acceptance checks

1. With no DeepSeek key saved, the panel shows no DeepSeek tab, even when `OPENROUTER_API_KEY` is set on the computer.
2. Saving a key makes the tab appear in an open panel without a reload. Removing it makes the tab go.
3. After a reload, no saved key appears in the page or in Chrome sync storage.
4. At 280px the four header icons share one row. At 400px the settings page does not scroll sideways.
5. The existing settings groups look the same as before, in light and dark.
6. Searching settings for "DeepSeek" or "key" finds the rows.
7. At 360px the row of message buttons stays on one line in all four modes. At 280px it does in Guide, Dry run and Act.

## Not included

An Add tab button (typing @ is enough), new colors or text sizes for the settings page, a panel redesign, new icons or text labels on the message buttons, a key test button, model choices (the panel has them), and turning Claude, ChatGPT or Gemini tabs off.
