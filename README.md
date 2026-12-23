# AI Side Panel

A Chrome extension that lets you ask Claude, ChatGPT or Gemini about the page or PDF in front of you, using your own subscription.

The extension talks to a small helper program on your computer, and the helper runs each vendor's own adapter. Chat history is saved in the extension, and the adapters keep their own copy on your computer. Your questions and the pages you share go to the provider you pick.

![Side panel, service worker, helper and AI adapter, with the optional parts dashed](docs/diagrams/what-runs-today/what-runs-today.svg)

Dashed parts are optional: two providers that need an API key, and read-only access for terminal agents.

## What works today

- Questions about web pages, PDFs, selected text, images and a shared screen
- Page citations for PDFs, and page images for scans and formulas
- Comparing tabs and PDFs in a table, with a source for each cell
- Resuming a task that was interrupted, from a record you can edit
- Switching provider in the middle of a chat, asking another one when an answer fails, forking, saved history with a backup file
- Pointing at things on the page. Clicking and typing are off by default, and each action needs your approval
- Watching a tab for a condition, prompts that run on a schedule, saved prompts, replayable steps, notes per site, optional memory, voice

## Start

You need Windows and Node 22 or newer.

```powershell
npm.cmd ci
npm.cmd run build
```

Load the `extension` folder on `chrome://extensions` with Developer mode on, then register the helper:

```powershell
powershell -ExecutionPolicy Bypass -File scripts\install-native-host.ps1 -ExtensionId cbobhdegaecakgiibjdikmebcjlgbipn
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

## Test

```powershell
npm.cmd test
```

This needs the build step first. Other suites are on [Testing and measurements](docs/wiki/Testing-and-measurements.md).
