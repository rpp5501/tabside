// Text highlighted on the page becomes context for the next question, as in Gemini in Chrome.
import { test, expect } from "../fixtures";

const select = (page: any, text: string) => page.evaluate((t: string) => {
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    const i = n.textContent!.indexOf(t);
    if (i >= 0) { const r = document.createRange(); r.setStart(n, i); r.setEnd(n, i + t.length); getSelection()!.removeAllRanges(); getSelection()!.addRange(r); return true; }
  }
  return false;
}, text);

test("selected text on the current tab shows as a chip, goes with the next question once, and can be dismissed", async ({ ext }) => {
  const alpha = await ext.openTab("/site/alpha.html");
  const panel = await ext.openPanel({ over: alpha });
  await panel.ready();
  const chip = panel.page.locator("#selection li");
  expect(await select(alpha, "quick brown fox")).toBe(true);
  await expect(chip).toContainText("Selected: “quick brown fox”");
  await panel.askTimed("what animal is this?");
  const sent = ext.prompts().at(-1)!.blocks.map((b: any) => b.text ?? "").join("\n");
  expect(sent).toContain('"""\nquick brown fox\n"""');
  expect(sent).toContain("what animal is this?");
  await expect(chip).toHaveCount(0); // used once
  await expect(panel.user.last().locator(".msg-text")).toHaveText("what animal is this?"); // the bubble shows what was typed
  await expect(panel.user.last().locator(".msg-quote")).toHaveText("“quick brown fox”"); // and the selection it went with
  await panel.askTimed("and now?");
  expect(ext.prompts().at(-1)!.blocks.map((b: any) => b.text ?? "").join("\n")).not.toContain("quick brown fox");

  expect(await select(alpha, "lazy dog")).toBe(true);
  await expect(chip).toContainText("lazy dog");
  await panel.press(chip.getByRole("button", { name: "Don't include the selected text" }));
  await expect(chip).toHaveCount(0);
  await panel.askTimed("without it");
  expect(ext.prompts().at(-1)!.blocks.map((b: any) => b.text ?? "").join("\n")).not.toContain("lazy dog");
  expect(panel.errors).toEqual([]);
});

test("selecting on the tab being viewed brings it back into the chat; a tab in the background is ignored", async ({ ext }) => {
  const beta = await ext.openTab("/site/beta.html");
  const alpha = await ext.openTab("/site/alpha.html");
  await alpha.bringToFront();
  const panel = await ext.openPanel({ over: alpha });
  await panel.ready();
  await panel.press(panel.chips.first().getByRole("button")); // remove the current tab from the chat
  await expect(panel.chips).toHaveCount(0);
  expect(await select(beta, "five dozen")).toBe(true); // not the tab being viewed
  await panel.page.waitForTimeout(800);
  await expect(panel.page.locator("#selection li")).toHaveCount(0);
  expect(await select(alpha, "quick brown fox")).toBe(true);
  await expect(panel.page.locator("#selection li")).toContainText("quick brown fox");
  await expect(panel.chips).toHaveText([/Alpha Page/]);
  await panel.askTimed("what animal?");
  expect(ext.nm("prompt", "in").at(-1)!.msg.contextTabIds).toHaveLength(1);
  expect(panel.errors).toEqual([]);
});

test("the right-click menu's selection (which also works in PDFs) becomes the Selected chip with its tab", async ({ ext }) => {
  const alpha = await ext.openTab("/site/alpha.html");
  const panel = await ext.openPanel({ over: alpha });
  await panel.ready();
  await panel.press(panel.chips.first().getByRole("button"));
  const tabId = await ext.sw.evaluate(() => chrome.tabs.query({ url: "*://*/site/alpha.html" }).then(t => t[0].id));
  await ext.sw.evaluate((id) => chrome.storage.session.set({ askSelection: { text: "jumps over", tabId: id } }), tabId);
  await expect(panel.page.locator("#selection li")).toContainText("Selected: “jumps over”");
  await expect(panel.chips).toHaveText([/Alpha Page/]);
  await expect(panel.input).toHaveValue("");
  expect(panel.errors).toEqual([]);
});

// Chrome 155 ships the OOPIF viewer (an <iframe> in a closed shadow root); older Chrome has an <embed>. Both are covered.
for (const [viewer, args] of [["embed viewer", []], ["OOPIF viewer", ["--enable-features=PdfOopif"]]] as const) test.describe(viewer, () => {
  test.use({ setup: { flags: {}, config: {}, sync: {}, noHost: false, args: [...args] } });

  test("text selected in Chrome's PDF viewer shows as the Selected chip and goes with the next question", async ({ ext }) => {
    const url = `${ext.site.url}/sample.pdf`;
    const pdf = await ext.openPdf(url);
    const panel = await ext.openPanel({ over: pdf });
    await panel.ready();
    // Select in the viewer the way a user's drag would end up: through the viewer's own scripting API.
    await expect.poll(() => ext.sw.evaluate(async (u) => {
      const [tab] = await chrome.tabs.query({ url: u });
      const [iso] = await chrome.scripting.executeScript({ target: { tabId: tab.id! }, func: () => {
        const root = [document.body, ...document.body.children].map(e => (chrome as any).dom.openOrClosedShadowRoot(e)).find(Boolean);
        const frame: any = root?.querySelector('iframe[type="application/pdf"]');
        frame?.contentWindow.postMessage({ type: "selectAll" }, "*");
        return Boolean(frame);
      } });
      if (iso.result) return true;
      const [main] = await chrome.scripting.executeScript({ target: { tabId: tab.id! }, world: "MAIN", func: () => {
        const embed: any = document.querySelector('embed[type="application/pdf"]');
        embed?.postMessage({ type: "selectAll" });
        return Boolean(embed);
      } });
      return main.result;
    }, url)).toBe(true);
    const chip = panel.page.locator("#selection li");
    await expect(chip).toContainText("Introduction to machine learning", { timeout: 10_000 });
    await panel.askTimed("summarize the selection");
    const sent = ext.prompts().at(-1)!.blocks.map((b: any) => b.text ?? "").join("\n");
    expect(sent).toContain("Introduction to machine learning");
    await expect(chip).toHaveCount(0); // used once; the PDF's selection is unchanged, so it does not come back
    await panel.page.waitForTimeout(2000);
    await expect(chip).toHaveCount(0);
    expect(panel.errors).toEqual([]);
  });
});
