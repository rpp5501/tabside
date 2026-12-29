<img src="extension/icons/128.png" width="72" alt="Tabside logo: a browser window with a star in its lit side panel">

# Tabside

**Your AI, beside the page.** Ask Claude, ChatGPT or Gemini about the page, PDF or tabs you have open, in Chrome's side panel.

**Use the $20 subscription you already own, and supercharge your productivity.** Tabside works with Claude Pro, ChatGPT Plus and Google AI Pro, or with an API key.

![Claude, ChatGPT and Gemini in one panel, with a list of what it does](store/images/5-one-panel-your-ai.png)

## Why use it

- **One panel for three AIs.** Switch in the middle of a chat, and the next AI carries on from there.
- **No new AI subscription.** Tabside is free and signs in with the Claude, ChatGPT or Google plan you have. Claude Pro and ChatGPT Plus cost $20 a month and Google AI Pro $19.99 (US prices, December 2026). Each company's own terms and limits apply.
- **Answers you can check.** A page number in an answer opens the PDF there, and a comparison table names the source of each cell.
- **You approve each action.** Clicking and typing are off at first. When you turn them on, each action waits for your Allow.
- **Your chats stay on your computer.** There is no Tabside server. Your questions and the pages you share go to the AI you pick.
- **Open source**, under the [MIT license](LICENSE).

## What it does

| | |
| --- | --- |
| ![Asking about a news article](store/images/1-ask-about-a-page.png) | ![An answer with PDF page numbers](store/images/2-pdf-page-numbers.png) |
| ![Three campsites compared in a table](store/images/3-compare-tabs.png) | ![The Allow card before a booking is confirmed](store/images/4-you-approve-actions.png) |
| ![A nine-step order form filled in](store/images/7-fill-in-a-form.png) | ![Books collected across pages and added up](store/images/8-work-across-pages.png) |
| ![A selected line explained with formulas](store/images/11-explain-selected-text.png) | ![Watching a grades page for a change](store/images/10-watch-a-page.png) |
| ![Signing in with the $20 subscription you already own](store/images/6-your-own-account.png) | ![Prompts that run on a schedule](store/images/12-scheduled-prompts.png) |

The sites and answers in these pictures are made up. The panel is real.

**Read and ask**

- Web pages, PDFs, selected text, images and a shared screen
- PDF scans and formulas, read from pictures of the pages
- Several tabs and PDFs compared in one table, which you can save as a CSV file

**Get things done**

- Click, type and fill in forms, one Allow at a time
- Several tasks in one message
- Answers and tasks go on while you use other tabs, as long as the panel stays open
- Pick up a task that was interrupted, from a record you can edit
- Steps you can save and replay

**Keep it going**

- Watch a tab for a change, or run a prompt on a schedule
- Saved prompts, notes for a site, optional memory, voice
- Color themes: VS Code, Neon, Nord and Cyberpunk, or your computer's light or dark mode
- Chat history you can search, export and back up. Fork a chat, or ask another AI when an answer fails

## How it did in tests

![Ten web tasks, all right with Claude, ChatGPT and Gemini](store/images/9-ten-tasks.png)

| Test | Result |
| --- | --- |
| Ten web tasks with real accounts | 10 of 10 right with each of Claude, ChatGPT and Gemini |
| Ten reading tasks with Gemini, three rounds | 30 of 30 right |
| Finding what is on the first screen of 41 public sites | 318 of 328 items (97%) |
| Speed against Claude in Chrome, ten tasks | 1.9x as fast in total, slower on one task |
| Speed against the ChatGPT extension, eight tasks | 9.2x as fast in total |
| Speed against Gemini in Chrome, four reading tasks | About 1.2x as fast on average, up to 1.37x; about even on one task, slower on another |

| | |
| --- | --- |
| ![Speed against Claude in Chrome, task by task](store/images/speed-claude-in-chrome.png) | ![Speed against Gemini in Chrome on four reading tasks](store/images/speed-gemini-in-chrome.png) |
| ![Speed against the ChatGPT extension, task by task](store/images/speed-chatgpt-extension.png) | |

These are small tests on one PC, and the speeds compare the same AI model on both sides. Tabside started with the page open and a script pressed Allow, while Claude in Chrome and the ChatGPT extension also had to open the page. Every time, and what went wrong, is in the [test report](docs/validation/real-accounts-2026-12-24.md).

## Start

You need Windows. The extension's setup page downloads `tabside-setup.cmd`, which installs the helper with its own copy of Node.js. It needs no administrator rights, `winget` or PowerShell, and runs on Intel, AMD and ARM PCs. For Gemini you also need Google's [Antigravity CLI](https://antigravity.google/download), which the setup offers to install.

To run it from this repository instead, with Node 22 or newer:

```powershell
npm.cmd ci
npm.cmd run build
```

Load the `extension` folder on `chrome://extensions` with Developer mode on, then register the helper:

```powershell
powershell -ExecutionPolicy Bypass -File scripts\install-native-host.ps1
```

Open the panel with Alt+G. Sign-in and fixes for common problems are in [Running and troubleshooting](docs/wiki/Running-and-troubleshooting.md).

## How it works

The extension talks to a small helper program on your computer, and the helper runs each AI company's own program. Chat history is saved in the extension, and those programs keep their own copy on your computer.

![Side panel, service worker, helper and AI adapter, with the optional parts dashed](docs/diagrams/what-runs-today/what-runs-today.svg)

Dashed parts are optional: two providers that work only with an API key, and read-only access for terminal agents.

## Where things are

| Folder | Content |
| --- | --- |
| [extension](extension/README.md) | The Chrome extension: panel, service worker, page tools |
| [helper](helper/README.md) | The local program that runs the AI adapters |
| `shared` | The message contract between the two |
| `scripts` | Install scripts and speed benchmarks |
| [e2e](e2e/README.md) | Browser tests |
| [bench/quality](bench/quality/README.md) | Answer-quality benchmark |
| [docs](docs/README.md) | Wiki, diagrams, decisions, reports |

[AGENTS.md](AGENTS.md) has working notes for AI coding agents. [PLAN.md](PLAN.md), [ROUTING.md](ROUTING.md) and `ROUTING_LOG.md` record how the project was planned and built.

## Support Tabside

Tabside is free, and nothing in it is locked. I'm a broke student, so anything helps, even a dollar.

The support page isn't open yet. Its link will be here.

## Privacy and license

What is sent and stored is in the [privacy policy](PRIVACY.md). The code is under the [MIT license](LICENSE). How the store release is made is in [docs/store](docs/store/README.md).

Tabside is not made by or affiliated with Anthropic, OpenAI or Google.

## Test

```powershell
npm.cmd test
```

This needs the build step first. Other suites are on [Testing and measurements](docs/wiki/Testing-and-measurements.md).
