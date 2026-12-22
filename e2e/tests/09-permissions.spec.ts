// Feature 9: permission cards (allow / deny), and with "PC access" off every non-browser tool is refused without asking.
import { test, expect } from "../fixtures";

const outcome = (answer: string) => /perm-outcome: (\w+)/.exec(answer)?.[1];

test.describe("defaults: PC access off, read-only browser tools auto-allowed", () => {
  test("a read-only browser tool is allowed silently; a mutating one asks; a non-browser tool is rejected without asking", async ({ ext }) => {
    const panel = await ext.openPanel();
    await panel.ready();
    expect(await outcome((await panel.askTimed("#perm:get_page_text:aisp")).text)).toBe("allow");
    await expect(panel.page.locator(".perm")).toHaveCount(0);

    expect(await outcome((await panel.askTimed("#perm:x:bash")).text)).toBe("deny"); // auto-rejected: reject_once picked by the helper
    await expect(panel.page.locator(".perm")).toHaveCount(0);

    // navigate changes the user's browser: card with Allow / Deny.
    await panel.input.fill("#perm:navigate:aisp");
    await panel.input.press("Enter");
    const card = panel.page.locator(".perm");
    await expect(card).toBeVisible();
    await expect(card.locator("strong")).toHaveText("mcp__aisp_browser__navigate");
    await panel.press(card.locator("button", { hasText: "Allow" }));
    await expect(card.locator(".note")).toHaveText("Allowed");
    expect(await outcome(await panel.answer())).toBe("allow");
    await expect(card.locator("button").first()).toBeDisabled();

    await panel.input.fill("#perm:click:aisp");
    await panel.input.press("Enter");
    await expect(panel.page.locator(".perm")).toHaveCount(2);
    await panel.press(panel.page.locator(".perm").last().locator("button", { hasText: "Deny" }));
    await expect(panel.page.locator(".perm").last().locator(".note")).toHaveText("Denied");
    expect(await outcome(await panel.answer())).toBe("cancelled"); // the helper reports a denial to the agent as a cancelled request
    expect(ext.agent("session/new")[0].params._meta?.claudeCode?.options?.disallowedTools).toContain("Bash"); // PC access off: lean Claude session
    expect(ext.agent("session/new")[0].params._meta?.claudeCode?.options?.tools).toEqual(["WebSearch"]); // an allowlist: tools a newer Claude Code adds stay out
  });

  test("Stop while a permission is pending cancels it at the agent and expires the card", async ({ ext }) => {
    const panel = await ext.openPanel();
    await panel.ready();
    await panel.input.fill("#perm:navigate:aisp");
    await panel.input.press("Enter");
    await expect(panel.page.locator(".perm")).toBeVisible();
    await panel.press(panel.stop);
    await panel.answer();
    await expect(panel.page.locator(".perm .note")).toHaveText(/Expired|Denied/);
    await expect(panel.page.locator(".perm button").first()).toBeDisabled();
  });
});

test.describe("auto-allow reads turned off", () => {
  test.use({ setup: { flags: {}, config: {}, sync: { autoAllowReadTools: false }, noHost: false, args: [] } });
  test("even read-only browser tools ask", async ({ ext }) => {
    const panel = await ext.openPanel();
    await panel.ready();
    await panel.input.fill("#perm:get_page_text:aisp");
    await panel.input.press("Enter");
    await expect(panel.page.locator(".perm")).toBeVisible();
    await panel.press(panel.page.locator(".perm button", { hasText: "Allow" }));
    expect(await outcome(await panel.answer())).toBe("allow");
  });
});

test.describe("PC access on", () => {
  test.use({ setup: { flags: {}, config: {}, sync: { pcAccess: true }, noHost: false, args: [] } });
  test("non-browser tools are put to the user instead of being refused", async ({ ext }) => {
    const panel = await ext.openPanel();
    await panel.ready();
    await panel.input.fill("#perm:x:bash");
    await panel.input.press("Enter");
    await expect(panel.page.locator(".perm strong")).toHaveText("Run bash command");
    await panel.press(panel.page.locator(".perm button", { hasText: "Allow" }));
    expect(await outcome(await panel.answer())).toBe("allow");
    expect(ext.agent("session/new")[0].params._meta).toBeUndefined(); // full Claude toolset
  });
});

test("toggling PC access while the panel is open applies to the next session, not the running one", async ({ ext }) => {
  const panel = await ext.openPanel();
  await panel.ready();
  await ext.sw.evaluate(() => chrome.storage.sync.set({ pcAccess: true }));
  await ext.until("settings frame", () => ext.nm("settings", "in").some(r => r.msg.pcAccess === true));
  expect(await outcome((await panel.askTimed("#perm:x:bash")).text)).toBe("deny"); // running session was created with PC access off
  await panel.press(panel.page.locator("#new-chat"));
  await panel.ready();
  await panel.input.fill("#perm:x:bash");
  await panel.input.press("Enter");
  await expect(panel.page.locator(".perm")).toBeVisible();
});
