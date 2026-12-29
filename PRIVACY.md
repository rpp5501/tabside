# Tabside privacy policy

Last changed: December 27, 2026

Tabside is a Chrome extension with a helper program on your computer. It answers questions about your pages with the AI you pick. The developer receives none of your data. There is no developer server, account, advertising or tracking.

## What is sent, and to whom

When you ask a question, the AI company you picked receives:

- your message, earlier messages in that chat, and the files and pictures you attach
- text, PDFs, pictures, selected text and screenshots from the tab you ask about and the tabs you add
- the file behind a page that shows a document, such as Google Docs, Google Drive or Office. Tabside downloads it with your own sign-in on that site, as the site's Download button would
- the page's HTML, and a summary of its scripts and of the requests it made, when the AI needs them to answer. Tabside replaces passwords and values it recognizes as keys or tokens before this is sent
- titles and addresses from your browser history, only when the AI searches it to find a page you visited
- your memory notes and site notes, when you use them

The AI can scroll a page to load the rest of a long list or chat before it reads it.

Watching a tab and scheduled prompts send the same kinds of data at the times you set.

| You pick | It goes to | Their policy |
| --- | --- | --- |
| Claude | Anthropic | <https://www.anthropic.com/legal/privacy> |
| ChatGPT | OpenAI | <https://openai.com/policies/privacy-policy/> |
| Gemini | Google | <https://policies.google.com/privacy> |
| A model on NVIDIA | NVIDIA | <https://www.nvidia.com/en-us/about-nvidia/privacy-policy/> |
| A model on OpenRouter | OpenRouter and the company that runs the model for it | <https://openrouter.ai/privacy> |

An API key is sent only to the company it belongs to, to sign your requests.

If you allow cloud speech recognition in Settings, Chrome sends your dictation to Google's speech service. It is off until you allow it.

If you turn on access for terminal agents in Settings, AI programs you run on the same computer can read your active tab while the panel is open.

## What is kept on your computer

- Chats, API keys, memory, schedules and saved steps, in the extension's storage. They are not synced.
- Settings, saved prompts and site notes, in Chrome's sync storage. If you use Chrome sync, Google copies them to your other computers.
- Text and pictures of the PDFs you ask about, and a log of response times, in `%LOCALAPPDATA%\ai-side-panel`. They stay until you delete that folder.
- The AI programs keep their own copies of your chats in their own folders.

If you turn on "Allow access to file URLs" for Tabside in Chrome, every PDF you open from your disk is shown at an address of the extension, whether or not the panel is open, so that text you select in it can be offered in the panel. The file is read on your computer and is not sent unless you ask about it.

## Deleting it

You can delete chats in the panel's history and keys in Settings. Removing the extension deletes everything in its storage. Delete `%LOCALAPPDATA%\ai-side-panel` for the PDF copies and `%LOCALAPPDATA%\Programs\Tabside` for the helper. What an AI company received is covered by its own policy.

## Limited use

The use of information received from Google APIs will adhere to the [Chrome Web Store User Data Policy](https://developer.chrome.com/docs/webstore/program-policies/user-data-faq), including the Limited Use requirements.

Tabside uses your data only to answer your questions and run the features you turn on. The data is not sold, not used for advertising or credit decisions, and not read by the developer.

## Your agreement and changes

Tabside reads and sends nothing until you agree on its first page. A change to this policy is published here with a new date.

## Contact

Open an issue at <https://github.com/rpp5501/tabside/issues>. Issues are public, so leave out private details.
