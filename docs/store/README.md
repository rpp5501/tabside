# Chrome Web Store release

What to paste into the [developer dashboard](https://chrome.google.com/webstore/devconsole), and the steps in order.

## Before the first upload

1. Publish the source. The setup file, the privacy policy and the source link are read from `rpp5501/tabside`, so that has to be public. This repository stays private, because it also shows the old commits kept with its pull requests:
   1. Install [git-filter-repo](https://github.com/newren/git-filter-repo) and run `node scripts/public-history.mjs <new folder> <your GitHub noreply address> [words file]` on the merged `main`. It writes a copy of the whole history with that address on your commits and without Windows user names or the owner's section of `AGENTS.md`, and points its links at `rpp5501/tabside`. The words file, kept outside the repository, lists more text to replace, one `old==>new` a line.
   2. In the new folder, push the copy: `git push https://github.com/rpp5501/tabside.git main`.
   3. Look it over on GitHub, then make it public in its settings.
2. Put the support page's address in the "Support Tabside" section of the main `README.md` and in `.github/FUNDING.yml`. Settings and the store text link to that section, so the extension does not change with it.
3. Register as a developer (a one-time fee) and turn on 2-step verification for that Google account.
4. Run `npm ci`, `npm run build` and `npm run package`. This writes to `work/`:
   - `tabside-store-<version>.zip`, for the store. It leaves out the manifest `key`, which the store refuses in a first upload.
   - `tabside-setup.cmd` and `tabside-helper.zip`, for a GitHub release.

## Upload

1. In the dashboard choose **New item** and upload the store zip. Do not submit it yet.
2. The store gave the item the ID `pddabbdocfdgebiikdekodaaamhdccig`. It is in the list in `scripts/register-host.mjs`, because the helper refuses any other ID. A new item would get another ID, which has to go there too.
3. Build and package again. Publish a GitHub release with `tabside-setup.cmd` and `tabside-helper.zip` under exactly those names, and mark it as the latest release.
4. Fill in the listing below, then submit. Broad host access means a slower, manual review.

A store copy has another ID than the copy loaded from this repository, so it starts without your chats. Move them with **Back up** and **Import** in the history view.

For each later version, raise `version` in `extension/manifest.json`, and publish the GitHub release before the store update.

## Listing

**Name:** Tabside: ask AI about your tabs

**Summary** (from the manifest): Ask Claude, ChatGPT or Gemini about the page, PDF or tabs you have open. Needs a free helper program (Windows).

**Category:** Tools. **Language:** English.

**Description:**

> Use the $20 subscription you already own, and supercharge your productivity. Tabside works with Claude Pro, ChatGPT Plus and Google AI Pro, or with an API key.
>
> It puts Claude, ChatGPT and Gemini in Chrome's side panel, next to what you're reading. Ask about the page, a PDF or several tabs at once, and check the answer against its source.
>
> What you can do
> • Ask about a web page, a PDF, selected text, an image or your shared screen
> • Select text in a PDF, also one on your disk if you allow file access, and ask about it
> • Click a page number in an answer to open the PDF there
> • Compare several tabs and PDFs in one table
> • Switch to another AI in the middle of a chat
> • Use your own sign-in, or an API key, for each AI
> • Let the AI click and type for you. This is off at first, and each action waits for your Allow
> • Put several tasks in one message and it works through them. Each click, each text it types and each page it opens waits for your Allow
> • Keep working in other tabs while it answers or carries out a task in its own tab. Leave the panel open, and press Allow when it asks
> • Save prompts, run them on a schedule, or watch a page for a change
> • Search, export and back up your chats
> • Pick a color theme: VS Code, Neon, Nord or Cyberpunk
>
> What you need
> • Windows 10 or 11
> • The free helper program. The first page downloads its setup file. It needs about 1 GB and no administrator rights
> • For Claude: Claude Code signed in on your computer, or an API key
> • For ChatGPT: a ChatGPT account or an API key
> • For Gemini: Google's free Antigravity CLI, which the setup can install, with a Google account or an API key
>
> The AI companies set their own terms, limits and prices. $20 a month is the US price of Claude Pro and ChatGPT Plus; Google AI Pro is $19.99.
>
> Your data
> Your questions and the pages you ask about go to the AI you pick. The developer receives nothing. Chats and keys stay on your computer.
>
> Tabside is open source: https://github.com/rpp5501/tabside
>
> Support Tabside
> Tabside is free, and nothing in it is locked. I'm a broke student, so anything helps, even a dollar: https://github.com/rpp5501/tabside#support-tabside
>
> Tabside is not made by or affiliated with Anthropic, OpenAI or Google. Chrome™ and Gemini™ are trademarks of Google LLC. Use of these trademarks is subject to Google Permissions.

**Images**, all in `store/images`. The pages in them are made up, and the answers are examples written for the pictures.

| Slot | File |
| --- | --- |
| Icon, 128 x 128 | `extension/icons/128.png` |
| Screenshots, 1280 x 800, in this order (the store takes at most five) | `5-one-panel-your-ai.png`, `6-your-own-account.png`, `7-fill-in-a-form.png`, `3-compare-tabs.png`, `2-pdf-page-numbers.png` |
| Spare screenshots | `1-ask-about-a-page.png`, `4-you-approve-actions.png`, `8-work-across-pages.png`, `9-ten-tasks.png`, `10-watch-a-page.png`, `11-explain-selected-text.png`, `12-scheduled-prompts.png` |
| Small promo tile, 440 x 280 | `promo-small.png` |
| Marquee, 1400 x 560 | `promo-marquee.png` |
| Promo video, optional | A YouTube address. The video is not in the repository |

If Anthropic says Claude plans may not be used here, replace `6-your-own-account.png` with `9-ten-tasks.png`.

The three `speed-` charts name other products, so keep them out of the store listing. They belong with the [test report](../validation/real-accounts-2026-12-24.md), which has the times behind them.

Draw them again with `STORE_PICTURES=1 node e2e/run.mjs 93-store --trace off`.

## Privacy tab

**Privacy policy:** https://github.com/rpp5501/tabside/blob/main/PRIVACY.md

**Single purpose:** Answer the user's questions about the pages, PDFs and tabs they have open, in Chrome's side panel, with the AI they pick.

**Permission reasons:**

| Permission | Reason |
| --- | --- |
| sidePanel | The whole interface is a side panel next to the page. |
| nativeMessaging | Connects to the user's local helper program, which runs the AI companies' own programs. The extension has no server. |
| tabs | Shows the titles and addresses of open tabs, so the user can pick which ones to ask about, and keeps the panel on the active tab. |
| activeTab | Takes a picture of the current tab when the user asks about it. |
| scripting | Reads the text of the tabs the user asks about, checks that a file opened from disk is a PDF that just opened (only if the user allowed file access), points at elements in them, and carries out clicks and typing the user allowed. |
| pageCapture | Gets the pictures of a page when the AI opens one to answer a question, also pictures that can't be downloaded a second time. Only the chosen pictures are used. The rest of the saved page is dropped at once and never sent. |
| history | Finds a page the user visited when they ask for it. History is searched only during such a question. |
| storage | Saves settings, chats and keys on the computer. |
| unlimitedStorage | Chats with pictures and files can be larger than the normal limit. |
| alarms | Starts prompts the user scheduled and checks pages the user chose to watch. |
| contextMenus | Adds "Ask AI about" to the menu for selected text. |
| Host access to all sites | The user can ask about any page, so the sites are not known in advance. Pages are read for a question, a scheduled prompt or a watch the user set up. A small script on each page reports only the text the user selects, to offer it in the panel. If the user also allows access to file URLs, PDFs opened from disk are shown at an address of the extension, so that text selected in them can be offered too. |

**Remote code:** No. All code is in the package. The helper returns text and requests for the extension's fixed set of tools. When the AI asks what a page's scripts do, the extension reads them as text and never runs them.

**Data use.** Tick: personally identifiable information, health information, financial and payment information, authentication information, personal communications, location, web history, user activity, website content. A page the user asks about can hold any of these, and the API keys are authentication information. Then certify all three statements: no sale, no unrelated use, no use for credit decisions.

## Notes for the reviewer

> Tabside needs a local helper program on Windows 10 or 11.
> 1. After adding the extension, press "Agree and continue" on the page that opens.
> 2. Press "Download setup" and run tabside-setup.cmd. If it asks about Gemini, type n. It installs the helper with its own copy of Node.js. This takes a few minutes. Its source is scripts/setup.cmd in the public repository.
> 3. When the page says Tabside is ready, open Settings and save the Anthropic API key given below under Anthropic.
> 4. Open any article, click the Tabside icon and ask "Summarize this page".
> To see an action: in Settings set "What the AI may do in your tabs" to act, then ask it to click a link. A card asks for approval first.

Create a low-limit API key for the review, paste it into the reviewer notes only, and delete it once the item is approved.

## Open points

- Anthropic's [terms for building on Claude Code](https://code.claude.com/docs/en/legal-and-compliance) allow a product that runs the unmodified program and lets each person sign in with their own plan or key. Another paragraph tells developers to use API keys. Ask Anthropic before relying on plan sign-ins.
- The $20 message needs its prices checked before each release: [Claude](https://claude.com/pricing), [ChatGPT](https://learn.chatgpt.com/docs/pricing), [Google](https://antigravity.google/pricing). Last checked December 27, 2026. If Anthropic says no to plans, take Claude Pro out of it.
- OpenAI allows Codex sign-in in local or open-source apps, and [not in commercial or hosted ones](https://developers.openai.com/codex/app-server). Charging for Tabside would change this.
- The name was searched in the store only. Trademarks were not checked.
- The setup file is not signed, so Windows may warn about it.
