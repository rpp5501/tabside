// Feature 10: screen sharing - the composer button (getDisplayMedia in the panel) and the share.html fallback.
// Needs a real display (the suite runs headed under xvfb); Chromium's fake-UI flags answer the screen picker.
import { test, expect, knownBug } from "../fixtures";

const FLAGS = ["--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream", "--auto-select-desktop-capture-source=Entire screen", "--auto-accept-this-tab-capture"];
const frames = (answer: string): { type: string; mime: string; bytes: number }[] => JSON.parse(/attachments: (.*)/.exec(answer)![1]).filter((b: any) => b.type === "image");

test.describe("with the picker auto-answered", () => {
  test.use({ setup: { flags: {}, config: {}, sync: {}, noHost: false, args: FLAGS } });

  test("the share button starts sharing, a frame goes with a prompt as an image, Stop ends it", async ({ ext }) => {
    const panel = await ext.openPanel();
    await panel.ready();
    await expect(panel.share).toBeEnabled();
    await panel.page.bringToFront(); // getDisplayMedia needs a visible page with a user gesture: use a real click
    await panel.share.click();
    await expect(panel.page.locator("#sharing-bar")).toBeVisible({ timeout: 15_000 });
    await expect(panel.share).toHaveAttribute("title", /Screen sharing active/);
    expect(panel.errors.filter(e => !/favicon/.test(e))).toEqual([]);

    // Sharing alone makes an empty message sendable; the frame is a JPEG of at most 1280 px.
    await expect(panel.send).toBeEnabled();
    await panel.input.fill("what is on my screen? #attach");
    await panel.input.press("Enter");
    const first = frames(await panel.answer());
    expect(first).toHaveLength(1);
    expect(first[0]).toMatchObject({ mime: "image/jpeg" });
    expect(first[0].bytes).toBeGreaterThan(500);
    await expect(panel.user.last().locator("img.msg-thumb")).toHaveAttribute("alt", "screen.jpg");

    // Still sharing: the next prompt gets a fresh frame only if the screen changed since the last one (see 54-share-frames).
    await panel.input.fill("and now? #attach");
    await panel.input.press("Enter");
    if (!frames(await panel.answer()).length) expect(ext.prompts().at(-1)!.text).toContain("Shared screen unchanged since the last image.");

    await panel.stopShare();
    await expect(panel.page.locator("#sharing-bar")).toBeHidden();
    await panel.input.fill("no screen now #attach");
    await panel.input.press("Enter");
    expect(frames(await panel.answer())).toHaveLength(0);
    await expect(panel.send).toBeDisabled(); // nothing typed, nothing shared: Send is off again
  });

  test("the fallback page share.html shares the screen and the panel gets frames from it", async ({ ext }) => {
    const panel = await ext.openPanel();
    await panel.ready();
    // Make the panel's own getDisplayMedia fail the way it does when Chrome refuses a side panel.
    await panel.page.evaluate(() => { navigator.mediaDevices.getDisplayMedia = () => Promise.reject(new DOMException("Not allowed", "NotAllowedError")); });
    const opened = ext.context.waitForEvent("page");
    await panel.press(panel.share);
    const share = await opened;
    await share.waitForURL(/share\.html/);
    await share.waitForLoadState("domcontentloaded");
    expect(share.url()).toBe(ext.url("share.html"));
    // share.html tries to start at once, but without a user gesture Chrome refuses; the user then clicks "Select Screen".
    // (With the fake-UI flags Chromium sometimes lets the automatic attempt through, sometimes not: handle both.)
    await expect(share.locator("#status")).toContainText(/active|cancelled|failed|Click/, { timeout: 5_000 });
    await share.waitForTimeout(1_500);
    const auto = await share.locator("#status").innerText();
    console.log(`[screenshare] share.html automatic start: ${auto}`);
    if (!/active/.test(auto)) await share.locator("#start-btn").click();
    await expect(share.locator("#status")).toContainText("Screen sharing active", { timeout: 15_000 });
    await expect(panel.page.locator("#sharing-bar")).toBeVisible();

    await ext.context.pages().find(p => p.url().includes("alpha"))?.bringToFront();
    await panel.input.fill("frame from share page #attach");
    await panel.input.press("Enter");
    const got = frames(await panel.answer());
    expect(got).toHaveLength(1);
    expect(got[0].mime).toBe("image/jpeg");

    await panel.stopShare();
    await expect(share.locator("#status")).toHaveText("Screen sharing stopped.");
    await expect(panel.page.locator("#sharing-bar")).toBeHidden();
  });
});

test("when sharing was not actually started on share.html the panel must not claim it is sharing", async ({ ext }) => {
  const panel = await ext.openPanel();
  await panel.ready();
  await panel.page.evaluate(() => { navigator.mediaDevices.getDisplayMedia = () => Promise.reject(new DOMException("Permission denied", "NotAllowedError")); });
  const opened = ext.context.waitForEvent("page");
  await panel.press(panel.share);
  const share = await opened;
  await share.waitForURL(/share\.html/);
  await share.waitForLoadState("domcontentloaded");
  await expect(share.locator("#start-btn")).toBeVisible(); // nothing is being shared yet
  // BUG panel.js:1376: setSharingScreenActive(true) right after tabs.create(share.html), before the user picked anything.
  await knownBug("panel-claims-sharing-before-share-page-starts", async () => { await expect(panel.page.locator("#sharing-bar")).toBeHidden({ timeout: 1_000 }); });
  await share.close();
  // ... and closing the share tab (or cancelling the picker there) is never reported back.
  await knownBug("panel-stays-in-sharing-after-share-page-closed", async () => { await expect(panel.page.locator("#sharing-bar")).toBeHidden({ timeout: 1_000 }); });
});
