# Tabside

A Chrome extension that lets you ask Claude, ChatGPT or Gemini about the page or PDF in front of you, using your own sign-in or an API key.

The extension talks to a small helper program on your computer, and the helper runs each vendor's own adapter. Chat history is saved in the extension, and the adapters keep their own copy on your computer. Your questions and the pages you share go to the provider you pick.

![Side panel, service worker, helper and AI adapter, with the optional parts dashed](docs/diagrams/what-runs-today/what-runs-today.svg)

Dashed parts are optional: two providers that work only with an API key, and read-only access for terminal agents.

![A nine-step order form filled in by Claude, with the panel beside it](store/images/7-fill-in-a-form.png)

More pictures are in [store/images](store/images). How it did on ten web tasks, next to other browser assistants, is in the [test report](docs/validation/real-accounts-2026-12-24.md).

## What works today

- Questions about web pages, PDFs, selected text, images and a shared screen
- Page citations for PDFs, and page images for scans and formulas
- Comparing tabs and PDFs in a table, with a source for each cell
- Resuming a task that was interrupted, from a record you can edit
- Switching provider in the middle of a chat, asking another one when an answer fails, forking, saved history with a backup file
- Pointing at things on the page. Clicking and typing are off by default, and each action needs your approval
- Several tasks in one message
- Answers and tasks go on while you use other tabs, as long as the panel stays open
- Watching a tab for a condition, prompts that run on a schedule, saved prompts, replayable steps, notes per site, optional memory, voice

## Start

You need Windows. The extension's setup page downloads `tabside-setup.cmd`, which installs the helper and, if it is missing, Node.js.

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

## Privacy and license

What is sent and stored is in the [privacy policy](PRIVACY.md). The code is under the [MIT license](LICENSE). How the store release is made is in [docs/store](docs/store/README.md).

Tabside is not made by or affiliated with Anthropic, OpenAI or Google.

## Test

```powershell
npm.cmd test
```

This needs the build step first. Other suites are on [Testing and measurements](docs/wiki/Testing-and-measurements.md).
