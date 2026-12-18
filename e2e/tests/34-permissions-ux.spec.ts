// Permission UX audit: zero prompts for read-only reading, no debugger/notifications path, minimal manifest, no hidden-tab leak.
import { readFileSync, readdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { test, expect } from "../fixtures";

const EXT = join(dirname(fileURLToPath(import.meta.url)), "../../extension");
const manifest = JSON.parse(readFileSync(join(EXT, "manifest.json"), "utf8"));
const src = readdirSync(EXT).filter(f => f.endsWith(".js")).map(f => readFileSync(join(EXT, f), "utf8")).join("\n");
const prompts = (ext: any) => ext.nm("permission_request");

test("manifest: no debugger/notifications, and every permission is used by code", () => {
  expect(manifest.permissions).not.toContain("debugger");
  expect(manifest.permissions).not.toContain("notifications");
  // debugger only as an optional permission, asked for by the off-by-default Chrome-tree setting and used only in ax-chrome.js
  expect(manifest.optional_permissions ?? []).toEqual(["debugger"]);
  const outside = readdirSync(EXT).filter(f => f.endsWith(".js") && f !== "ax-chrome.js").map(f => readFileSync(join(EXT, f), "utf8")).join("\n");
  expect(outside).not.toMatch(/chrome\.debugger\b/);
  expect(src).not.toMatch(/chrome\.notifications\b/);
  const api: Record<string, RegExp> = {
    sidePanel: /chrome\.sidePanel/, nativeMessaging: /chrome\.runtime\.connectNative/, tabs: /chrome\.tabs\./,
    scripting: /chrome\.scripting\./, history: /chrome\.history\./, tabGroups: /chrome\.tabGroups/,
    storage: /chrome\.storage/, contextMenus: /chrome\.contextMenus/,
  };
  const unused = manifest.permissions.filter((p: string) => p !== "activeTab" && api[p] && !api[p].test(src));
  test.info().annotations.push({ type: "unused", description: unused.join(",") });
  expect(unused, `unused manifest permissions: ${unused}`).toEqual([]);
});

test("read-only flows (page, follow-up, 3 tabs, history) raise zero permission cards", async ({ ext }) => {
  const a = await ext.openTab("/site/alpha.html"), b = await ext.openTab("/site/beta.html");
  const panel = await ext.openPanel({ over: a });
  await panel.ready();
  await panel.askTimed("Summarize this page.");
  await panel.askTimed("Follow-up: and the main point?");
  await panel.input.fill("@beta");
  await panel.press(panel.page.locator("#mentions li").first());
  await panel.askTimed("Compare these tabs.");
  for (const t of ["list_tabs", "get_page_text", "search_history", "get_selection", "doc_read", "highlight_elements"])
    expect((await panel.askTimed(`#perm:${t}:aisp`)).text).toContain("perm-outcome: allow");
  expect(prompts(ext)).toHaveLength(0);
  await expect(panel.page.locator(".perm")).toHaveCount(0);
  void b;
});

test("no remembered 'always allow': every mutating call asks again; denial leaves the composer usable", async ({ ext }) => {
  const panel = await ext.openPanel();
  await panel.ready();
  for (const decision of ["Allow", "Allow", "Deny"]) {
    const n = prompts(ext).length;
    await panel.ask("#perm:navigate:aisp");
    // Settled cards from earlier turns stay in the transcript with disabled buttons: wait for this turn's live card.
    const button = panel.page.locator(".perm button:not([disabled])", { hasText: decision });
    await expect(button).toHaveCount(1);
    await panel.press(button);
    await panel.answer();
    expect(prompts(ext).length).toBe(n + 1); // asked every time (no persistence)
  }
  await expect(panel.input).toBeEnabled();
  expect((await panel.askTimed("hello after denial")).text).toContain("hello after denial");
});

test("only chipped tabs are sent; unchipped open tabs never reach the prompt", async ({ ext }) => {
  const a = await ext.openTab("/site/alpha.html");
  await ext.openTab("/site/beta.html");
  const panel = await ext.openPanel({ over: a });
  await panel.ready();
  await panel.askTimed("Read the page.");
  const text = JSON.stringify(ext.prompts().at(-1));
  expect(text).toContain("E2E-MARKER-ALPHA");
  expect(text).not.toContain("E2E-MARKER-BETA");
  const ids = ext.nm("prompt", "in").at(-1)!.msg.contextTabIds;
  expect(ids).toHaveLength(1);
  await expect(panel.chips).toHaveCount(1);
});
