# Notes for AI coding agents

What an agent would otherwise get wrong here. How the program works is in the [wiki](docs/wiki/Home.md).

## Check a change

- Run `npm run build` and then `npm test`. The helper tests run the compiled files in `dist`, so build first. Three tests are skipped outside Windows.
- `npm run test:e2e` is the browser suite. GitHub does not run it, so run it by hand after changing the panel, the page tools or the helper. Do not rebuild while it runs: it uses `dist`.
- To save time, run `node e2e/run.mjs --shard=1/3`, `2/3` and `3/3` at once.
- In a Linux container whose Chromium is not the one Playwright 1.56.1 looks for, make a folder with a link `chromium-1194/chrome-linux` to the installed browser's folder, and set `PLAYWRIGHT_BROWSERS_PATH` to it.
- No test uses a real AI account. Say so when a change depends on how a provider really answers.

## Branches

- Do not merge `auto-browse`, `bench`, `codex/gemini-parity-tests`, `codex/performance`, `p1-integration`, `p15-chat-parity`, `p16-int`, `pd-slim`, `swarm-int` or `claude/upbeat-noether-x8uphx`. The history of `main` was rewritten, and they share no commit with it.
- `auto-browse` was built again on `main` as Act mode (`extension/act.js`, `extension/act-gate.js`).

## Docs

- Wiki pages link to code at a fixed commit. Merge with a merge commit, not a squash, so those commits stay in the history of `main`.
- When a change makes a wiki page wrong, fix the page in the same pull request. Known contradictions are listed in [Disagreements](docs/wiki/Disagreements.md).
- Diagrams are drawn from the JSON files in `docs/diagrams`. Do not edit the SVG files by hand.

## Easy to break

- NVIDIA and OpenRouter chats have no tools. Text sent to them must not tell the model to call one (`usesApiAdapter` in `helper/src/helper.ts`).
- The panel recognises some helper errors by their wording, such as "could not reopen this chat". Change both sides together.
- After a change in `helper` or `shared`, the person must build again and let the helper restart. After a change in `extension`, they must reload it on `chrome://extensions`.
