# Browser integration tests

These tests run the actual extension and native helper in a disposable Chromium
profile with stub AI providers. They exercise provider switching, settings,
history, pages/PDFs, attachments, permissions, sharing, errors and idle cleanup.
They do not measure live model inference or authenticate provider accounts.

```powershell
npm.cmd ci
npm.cmd run build
$env:PLAYWRIGHT_BROWSERS_PATH = Join-Path $PWD 'work\pw-browsers'
npx.cmd playwright install chromium
$env:E2E_HEADLESS = '1'
npm.cmd run test:e2e
```

On Windows, use a browser directory outside AppData as above when running from
the packaged Codex app. AppData virtualization can otherwise produce a
side-by-side assembly error even though Chromium's manifest is present.
The Windows harness registers a unique native host for each test, removes only
its own registry keys, and leaves the installed extension/helper registration
unchanged.

For screen-capture tests, use a desktop session and remove `E2E_HEADLESS`.
Chrome's native picker, real monitor capture, keyboard shortcuts and OS context
menus still require a manual check; synthetic browser tests do not establish
that those OS interactions work on every machine.

On Linux, the runner uses `xvfb-run` when available and no display is set.
Set `PLAYWRIGHT_BROWSERS_PATH` explicitly if browsers are installed outside the
runner's `/opt/pw-browsers` default.

`known-bug` annotations in the console/report describe reproduced failures;
they must be reviewed separately from the number of passing test cases.
