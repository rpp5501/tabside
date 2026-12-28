// Text highlighted on the page becomes context for the next question, as in Gemini in Chrome.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { test, expect, samplePdfBytes } from "../fixtures";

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

// A real mouse drag, not the viewer's scripting API. At the harness's 1000x700 page 1's line sits here, in a tab or an iframe.
const LINE = "Introduction to machine learning and pattern classification";
const dragPdf = async (page: any) => { await page.mouse.move(346, 96); await page.mouse.down(); await page.mouse.move(612, 96, { steps: 8 }); await page.mouse.up(); };
const dragUntilChip = (page: any, chip: any) => expect(async () => { await dragPdf(page); await expect(chip).toContainText(LINE, { timeout: 2000 }); }).toPass({ timeout: 20_000 });

test.describe("real drag in the OOPIF viewer", () => {
  test.use({ setup: { flags: {}, config: {}, sync: {}, noHost: false, args: ["--enable-features=PdfOopif"] } });

  test("a viewer too busy to answer in time leaves the chip alone, and the dragged text reaches the prompt", async ({ ext }) => {
    const pdf = await ext.openPdf(`${ext.site.url}/sample.pdf`);
    const panel = await ext.openPanel({ over: pdf });
    await panel.ready();
    const chip = panel.page.locator("#selection li");
    await dragUntilChip(pdf, chip);
    const wiped = panel.page.evaluate(() => new Promise<boolean>((done) => {
      new MutationObserver(() => { if (!document.querySelector("#selection li")) done(true); }).observe(document.getElementById("selection")!, { childList: true });
      setTimeout(() => done(false), 3500);
    }));
    const viewer = pdf.frames().find((f: any) => f.url().startsWith("chrome-extension://mhjf"))!;
    await viewer.evaluate(() => { const end = Date.now() + 2500; while (Date.now() < end); }); // longer than the panel waits for an answer
    expect(await wiped).toBe(false);
    await panel.askTimed("what does this say?");
    const sent = ext.prompts().at(-1)!.blocks.map((b: any) => b.text ?? "").join("\n");
    expect(sent).toContain(`"""\n${LINE}\n"""`);
    expect(panel.errors).toEqual([]);
  });

  test("text dragged over in a PDF embedded in a page's iframe goes with the next question", async ({ ext }) => {
    await ext.context.route("**/embedded.html", r => r.fulfill({ contentType: "text/html", body: "<!doctype html><title>Host page</title><body style=margin:0><iframe src=/sample.pdf style='border:0;width:1000px;height:700px'></iframe>" }));
    const host = await ext.openTab("/embedded.html");
    const panel = await ext.openPanel({ over: host });
    await panel.ready();
    await dragUntilChip(host, panel.page.locator("#selection li"));
    await panel.askTimed("what does this say?");
    expect(ext.prompts().at(-1)!.blocks.map((b: any) => b.text ?? "").join("\n")).toContain(`"""\n${LINE}\n"""`);
    expect(panel.errors).toEqual([]);
  });

});

// Chrome's viewer never answers a file: page, so a local PDF is reopened at the extension's own address (extension/local-pdf.js).
for (const [viewer, args] of [["OOPIF viewer", ["--enable-features=PdfOopif"]], ["embed viewer", ["--disable-features=PdfOopif"]]] as const) test.describe(`local PDF, ${viewer}`, () => {
  test.use({ setup: { flags: {}, config: {}, sync: {}, noHost: false, args: [...args] } });
  const localPdf = async (ext: any) => {
    const file = join(ext.dir, "my notes #1.pdf");
    writeFileSync(file, await samplePdfBytes());
    return pathToFileURL(file).href;
  };
  const tabUrls = (ext: any): Promise<string[]> => ext.sw.evaluate(() => chrome.tabs.query({}).then((tabs) => tabs.map((t) => t.url ?? "")));
  const reopened = (ext: any) => expect.poll(async () => (await tabUrls(ext)).filter((u) => u.startsWith(ext.url("local/my%20notes%20%231.pdf"))).length, { timeout: 10_000 }).toBe(1);

  test("opened while the panel is open: reopened by itself; the dragged text, the file and the view go with the question", async ({ ext }) => {
    const panel = await ext.openPanel();
    await panel.ready();
    const url = await localPdf(ext);
    const pdf = await ext.context.newPage();
    await pdf.goto(url, { waitUntil: "commit" }).catch(() => {});
    await reopened(ext);
    const chip = panel.page.locator("#selection li");
    await dragUntilChip(pdf, chip);
    await panel.askTimed("what does this say? #cite");
    const sent = ext.prompts().at(-1)!.blocks;
    expect(sent.map((b: any) => b.text ?? "").join("\n")).toContain(`"""\n${LINE}\n"""`);
    expect(sent.some((b: any) => b.type === "resource")).toBe(true);
    expect(sent.some((b: any) => b.type === "image")).toBe(true);
    expect(ext.nm("prompt", "in").at(-1)!.msg.tabs.map((t: any) => t.url)).toEqual([url]); // the AI and the chat only know the file
    const cite = panel.assistant.last().locator("a.citation-link").first();
    const target = (await cite.getAttribute("data-url"))!;
    expect(target.startsWith(`${url}#page=`)).toBe(true);
    await cite.dispatchEvent("click"); // jumps in the same tab, which stays at the extension's address
    await expect.poll(async () => (await tabUrls(ext)).filter((u) => u.startsWith(ext.url("local/")) && u.endsWith(new URL(target).hash)).length).toBe(1);
    expect((await tabUrls(ext)).filter((u) => u.startsWith("file:"))).toEqual([]);
    expect(panel.errors).toEqual([]);
  });

  test("opened before the panel: reopened all the same, and again each time it is opened; one gone back to waits for Reopen", async ({ ext }) => {
    const url = await localPdf(ext);
    const pdf = await ext.context.newPage();
    for (let i = 0; i < 2; i++) { // the second time in the same tab
      await pdf.goto(url, { waitUntil: "commit" }).catch(() => {});
      await reopened(ext);
    }
    const panel = await ext.openPanel({ over: pdf });
    await panel.ready();
    const chip = panel.page.locator("#selection li"), button = panel.page.getByRole("button", { name: "Reopen" });
    await dragUntilChip(pdf, chip);
    await expect(button).toHaveCount(0);
    await pdf.goBack({ waitUntil: "commit" }).catch(() => {}); // unlike Chrome's Back button, this doesn't skip the address the tab was moved from
    await expect(button).toBeVisible({ timeout: 10_000 });
    await panel.page.waitForTimeout(1500);
    expect(await tabUrls(ext)).toContain(url);
    await panel.press(button);
    await reopened(ext);
    await expect(button).toHaveCount(0);
    expect(panel.errors).toEqual([]);
  });

  test("a website can't open or frame a file through the extension's address", async ({ ext }) => {
    const url = await localPdf(ext);
    const page = await ext.openTab("/site/alpha.html");
    const target = `${ext.url("local/x.pdf")}?f=${encodeURIComponent(url)}`;
    expect(await page.evaluate((u) => fetch(u).then(() => "read", () => "refused"), target)).toBe("refused");
    await page.evaluate((u) => { const f = document.createElement("iframe"); f.src = u; document.body.append(f); open(u); }, target);
    await page.waitForTimeout(1500);
    expect(ext.context.pages().flatMap((p: any) => p.frames().map((f: any) => f.url())).filter((u: string) => u.startsWith("chrome-extension://mhjf"))).toEqual([]);
  });
});
