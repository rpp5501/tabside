// What leaves the panel with a message: the outgoing line above the composer, and change-gated screen frames.
import { test, expect } from "../fixtures";

const FLAGS = ["--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream", "--auto-select-desktop-capture-source=Entire screen", "--auto-accept-this-tab-capture"];
const frames = (answer: string): { type: string; mime: string; bytes: number }[] =>
  JSON.parse(/attachments: (.*)/.exec(answer)![1]).filter((b: any) => b.type === "image");

// Every text the outgoing line shows, in order, so a short-lived "+ ..." reading is not missed.
async function recordOutgoing(panel: { page: any }) {
  await panel.page.evaluate(() => {
    const line = document.getElementById("outgoing")!;
    const seen: string[] = ((window as any).__outgoing = []);
    new MutationObserver(() => {
      const text = line.textContent ?? "";
      if (text && seen.at(-1) !== text) seen.push(text);
    }).observe(line, { childList: true, characterData: true, subtree: true, attributes: true });
  });
}

test("the outgoing line names the provider and the page while a turn runs, then hides", async ({ ext }) => {
  const panel = await ext.openPanel();
  await panel.ready();
  const line = panel.page.locator("#outgoing");
  await expect(line).toBeHidden();
  await expect(panel.chips.first()).toContainText("Alpha Page");
  await recordOutgoing(panel);

  await panel.input.fill("count #slow");
  await panel.input.press("Enter");
  await expect(line).toBeVisible({ timeout: 5_000 });
  await expect(line).toHaveAttribute("aria-live", "polite");
  await expect(line).toHaveText('Sending to Anthropic (Claude): your message, page text of "Alpha Page"');

  await panel.press(panel.stop);
  await expect(panel.send).toBeVisible();
  await expect(line).toBeHidden();
});

test("a browser tool the agent calls adds what it read to the outgoing line", async ({ ext }) => {
  const panel = await ext.openPanel();
  await panel.ready();
  await recordOutgoing(panel);
  const tabId = await ext.tabId("alpha.html");
  await panel.askTimed(`read the page #mcp:get_page_text:{"tabId":${tabId}}`);
  const seen: string[] = await panel.page.evaluate(() => (window as any).__outgoing);
  expect(seen.some((t) => t.includes("+ page text"))).toBe(true);
  expect(seen.some((t) => t.startsWith("Sending to Anthropic (Claude): "))).toBe(true);
  await expect(panel.page.locator("#outgoing")).toBeHidden();
});

test.describe("with the picker auto-answered", () => {
  test.use({ setup: { flags: {}, config: {}, sync: {}, noHost: false, args: FLAGS } });

  test("a shared screen sends a frame only when it changed, and says so in the prompt when it did not", async ({ ext }) => {
    const panel = await ext.openPanel();
    await panel.ready();
    await panel.page.bringToFront();
    await panel.share.click();
    // Screen capture needs a real display: under E2E_HEADLESS=1 no picker answers, so this part skips.
    const sharing = await panel.page.locator("#sharing-bar").waitFor({ state: "visible", timeout: 10_000 }).then(() => true, () => false);
    if (!sharing) {
      for (const p of ext.context.pages()) if (p.url().includes("share.html")) await p.close().catch(() => {});
      test.skip(true, "screen sharing needs a display (E2E_HEADLESS=1)");
    }
    await expect(panel.chips.first()).toContainText("Alpha Page");

    // The first message of a share always carries a frame.
    await panel.input.fill("what is on my screen? #attach");
    await panel.input.press("Enter");
    const first = frames(await panel.answer());
    expect(first).toHaveLength(1);
    expect(first[0]).toMatchObject({ mime: "image/jpeg" });
    expect(first[0].bytes).toBeGreaterThan(500);
    await expect(panel.page.locator("#outgoing")).toBeHidden();

    // The next message carries a frame or the unchanged note, never both and never neither.
    await panel.input.fill("and now? #attach");
    await panel.input.press("Enter");
    const second = frames(await panel.answer());
    const prompt = ext.prompts().at(-1)!.text;
    const note = prompt.includes("(Shared screen unchanged since the last image.)");
    expect(note).toBe(second.length === 0);
    if (second.length) expect(second[0]).toMatchObject({ mime: "image/jpeg" });

    await panel.stopShare();
    await expect(panel.page.locator("#sharing-bar")).toBeHidden();
    expect(panel.errors.filter((e) => !/favicon/.test(e))).toEqual([]);
  });
});
