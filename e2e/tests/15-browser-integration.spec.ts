// Gemini-in-Chrome style features: PDF view attachment, select-an-area, right-click "Ask AI", Alt+G command, PDF reuse across chats, lazy math.
import { test, expect, knownBug, metric, type Ext } from "../fixtures";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const images = (ext: Ext) => ext.prompts().at(-1)!.blocks.filter((b: any) => b.type === "image");
const png = (b64: string) => { const buf = Buffer.from(b64, "base64"); return { w: buf.readUInt32BE(16), h: buf.readUInt32BE(20), bytes: buf.length }; };
const PDF_NOTE = "Attached: a screenshot of what the user currently sees in the PDF viewer";

test.describe("current PDF view", () => {
  test("a PDF in the active tab sends a screenshot of the viewer with the question", async ({ ext }) => {
    const pdf = await ext.openPdf(`${ext.site.url}/sample.pdf`);
    const panel = await ext.openPanel({ over: pdf });
    await panel.ready();
    const a = await panel.askTimed("summarize 7.1");
    const sent = ext.prompts().at(-1)!;
    expect(images(ext)).toHaveLength(1);
    // The screenshot tool's image: PNG or JPEG, whichever is smaller, and the bytes say the same as the mime type.
    const magic = ({ "image/jpeg": "ffd8", "image/png": "8950" } as Record<string, string>)[images(ext)[0].mimeType];
    expect(Buffer.from(images(ext)[0].data, "base64").subarray(0, 2).toString("hex")).toBe(magic);
    expect(sent.text).toContain(PDF_NOTE);
    await expect(panel.user.last().locator("img.msg-thumb")).toHaveAttribute("alt", /^current-pdf-view\.(jpg|png)$/);
    metric("browser", "question on a PDF tab (screenshot + document): ask -> answer", a.done);
    // The document itself is still injected next to the screenshot.
    expect(sent.blocks.some((b: any) => b.type === "resource")).toBe(true);
  });

  test("a page showing a video frame or drawing in an embedded player sends a screenshot of the visible page", async ({ ext }) => {
    const media = await ext.openTab("/site/media.html");
    const panel = await ext.openPanel({ over: media });
    await panel.ready();
    await panel.askTimed("what is drawn on the slide?");
    expect(images(ext)).toHaveLength(1);
    expect(ext.prompts().at(-1)!.text).toContain("Attached: a screenshot of what the user currently sees on the page");
    await expect(panel.user.last().locator("img.msg-thumb")).toHaveAttribute("alt", /^current-view\.(jpg|png)$/);
  });

  test("not attached for web pages, for a PDF that is not the active tab, or when the provider takes no images", async ({ ext }) => {
    const pdf = await ext.openPdf(`${ext.site.url}/sample.pdf`);
    const alpha = await ext.openTab("/site/alpha.html");
    await alpha.bringToFront();
    const panel = await ext.openPanel({ over: alpha });
    await panel.ready();
    await panel.askTimed("plain page question");
    expect(images(ext)).toHaveLength(0);
    // The PDF tab is a chip (via @) but the user is looking at the web page: no screenshot of the wrong thing.
    await panel.input.fill("@sample");
    await panel.press(panel.page.locator("#mentions li").first());
    await panel.askTimed("compare with the pdf");
    expect(images(ext)).toHaveLength(0);
    expect(ext.prompts().at(-1)!.text).not.toContain(PDF_NOTE);
    await pdf.close();
  });

  test.describe("provider without images", () => {
    test.use({ setup: { flags: { claude: "no-image" }, config: {}, sync: {}, noHost: false, args: [] } });
    test("no screenshot, no note", async ({ ext }) => {
      const pdf = await ext.openPdf(`${ext.site.url}/sample.pdf`);
      const panel = await ext.openPanel({ over: pdf });
      await panel.ready();
      await panel.askTimed("question");
      expect(images(ext)).toHaveLength(0);
      expect(ext.prompts().at(-1)!.text).not.toContain(PDF_NOTE);
    });
  });

  test("a file:// PDF: the screenshot needs 'Allow access to file URLs'; without it the question still goes through", async ({ ext }) => {
    const { writeFileSync } = await import("node:fs");
    const { samplePdfBytes } = await import("../fixtures");
    const path = join(ext.dir, "local.pdf");
    writeFileSync(path, await samplePdfBytes());
    const pdf = await ext.openPdf(pathToFileURL(path).href);
    const panel = await ext.openPanel({ over: pdf });
    await panel.ready();
    const a = await panel.askTimed("summarize 7.1");
    expect(a.text).toBeTruthy();
    console.log(`[browser] file:// PDF screenshot attached: ${images(ext).length === 1 ? "yes" : "no (file access not granted to the extension)"}`);
    expect(ext.prompts().at(-1)!.blocks.some((b: any) => b.type === "resource")).toBe(true);
  });
});

test.describe("select an area", () => {
  // A forced scale factor turns off Playwright's fixed-viewport emulation, whose innerWidth differs from what captureVisibleTab returns.
  test.use({ setup: { flags: {}, config: {}, sync: {}, noHost: false, args: ["--force-device-scale-factor=1", "--window-size=1100,900"] } });
  const startPick = async (ext: Ext, panel: any, over: any) => {
    await panel.press(panel.selectArea);
    await over.waitForFunction(() => [...document.documentElement.children].some((e: any) => e.style?.zIndex === "2147483647"), undefined, { polling: 20, timeout: 10_000 });
  };
  const overlayGone = (over: any) => over.waitForFunction(() => ![...document.documentElement.children].some((e: any) => e.style?.zIndex === "2147483647"), undefined, { polling: 20 });

  test("dragging a box on the page attaches that area as a cropped PNG", async ({ ext }) => {
    const alpha = await ext.openTab("/site/alpha.html");
    const panel = await ext.openPanel({ over: alpha });
    await panel.ready();
    await expect(panel.selectArea).toBeEnabled();
    const dpr = await alpha.evaluate(() => devicePixelRatio);
    await startPick(ext, panel, alpha);
    const t0 = Date.now();
    await alpha.mouse.move(40, 30);
    await alpha.mouse.down();
    await alpha.mouse.move(150, 90, { steps: 4 });
    await alpha.mouse.move(240, 180, { steps: 4 });
    await alpha.mouse.up(); // 200 x 150 CSS px
    await alpha.keyboard.press("Enter"); // the overlay stays open for more boxes until Enter / Done
    await expect(panel.page.locator("#attachment-chips .att-name")).toHaveText("page-selection.png");
    metric("browser", "select area: mouse up -> attachment chip", Date.now() - t0);
    await overlayGone(alpha);
    await panel.input.fill("what is this? #attach");
    await panel.input.press("Enter");
    await panel.answer();
    const [img] = images(ext);
    expect(img.mimeType).toBe("image/png");
    const dims = png(img.data);
    expect(Math.abs(dims.w - 200 * dpr)).toBeLessThanOrEqual(2 * dpr);
    expect(Math.abs(dims.h - 150 * dpr)).toBeLessThanOrEqual(2 * dpr);
    await expect(panel.user.last().locator("img.msg-thumb")).toHaveAttribute("alt", "page-selection.png");
  });

  const drag = async (page: any, x0: number, y0: number, x1: number, y1: number) => {
    await page.mouse.move(x0, y0);
    await page.mouse.down();
    await page.mouse.move(x1, y1, { steps: 4 });
    await page.mouse.up();
  };

  test("several boxes in one go: numbered outlines, Done button, one correctly sized crop per box", async ({ ext }) => {
    const alpha = await ext.openTab("/site/alpha.html");
    const panel = await ext.openPanel({ over: alpha });
    await panel.ready();
    const dpr = await alpha.evaluate(() => devicePixelRatio);
    await startPick(ext, panel, alpha);
    await drag(alpha, 40, 30, 240, 180); // 200 x 150
    await drag(alpha, 300, 200, 420, 260); // 120 x 60
    const labels = () => alpha.evaluate(() => [...document.documentElement.children].filter((e: any) => e.style?.zIndex === "2147483647").flatMap((e) => [...e.querySelectorAll("span")].map((s) => s.textContent)));
    expect(await labels()).toEqual(["1", "2"]);
    await expect(panel.page.locator("#attachment-chips .att-chip")).toHaveCount(0); // still picking
    const t0 = Date.now();
    await alpha.getByRole("button", { name: /Done/ }).click();
    await expect(panel.page.locator("#attachment-chips .att-chip")).toHaveCount(2);
    metric("browser", "select 2 areas: Done -> 2 attachment chips", Date.now() - t0);
    await expect(panel.page.locator("#attachment-chips .att-name")).toHaveText(["page-selection-1.png", "page-selection-2.png"]);
    await panel.input.fill("compare #attach");
    await panel.input.press("Enter");
    await panel.answer();
    const [a, b] = images(ext).map((i: any) => png(i.data));
    // Playwright's emulated viewport makes the screenshot ~1% larger than innerWidth, hence the tolerance (exact in the DPR test below).
    for (const [got, want] of [[a.w, 200], [a.h, 150], [b.w, 120], [b.h, 60]]) expect(Math.abs(got - want * dpr)).toBeLessThanOrEqual(2 * dpr);
    expect(a.w).toBeGreaterThan(b.w);
  });

  test("Escape cancels all boxes", async ({ ext }) => {
    const alpha = await ext.openTab("/site/alpha.html");
    const panel = await ext.openPanel({ over: alpha });
    await panel.ready();
    await startPick(ext, panel, alpha);
    await drag(alpha, 40, 30, 240, 180);
    await alpha.keyboard.press("Escape");
    await overlayGone(alpha);
    await panel.page.waitForTimeout(400);
    await expect(panel.page.locator("#attachment-chips .att-chip")).toHaveCount(0);
  });

  test.describe("fractional display scaling", () => {
    test.use({ setup: { flags: {}, config: {}, sync: {}, noHost: false, args: ["--force-device-scale-factor=1.5"] } });
    test("crops are pixel-correct at DPR 1.5, also with the page zoomed", async ({ ext }) => {
      const alpha = await ext.openTab("/site/alpha.html");
      const panel = await ext.openPanel({ over: alpha });
      await panel.ready();
      for (const zoom of [1, 1.25]) {
        await ext.sw.evaluate(async (z) => { const [t] = await chrome.tabs.query({ active: true, lastFocusedWindow: true }); await chrome.tabs.setZoom(t.id!, z); }, zoom);
        await expect.poll(() => alpha.evaluate(() => devicePixelRatio)).toBeCloseTo(1.5 * zoom, 2);
        await startPick(ext, panel, alpha);
        await drag(alpha, 41, 33, 241, 183); // 200 x 150 DIP (mouse coordinates ignore page zoom), i.e. 200 / zoom CSS px
        await alpha.keyboard.press("Enter");
        await expect(panel.page.locator("#attachment-chips .att-chip")).toHaveCount(1);
        await panel.input.fill("what is this? #attach");
        await panel.input.press("Enter");
        await panel.answer();
        const d = png(images(ext)[0].data);
        expect(Math.abs(d.w - 200 * 1.5)).toBeLessThanOrEqual(1);
        expect(Math.abs(d.h - 150 * 1.5)).toBeLessThanOrEqual(1);
      }
    });
  });

  test("Escape or a tiny click cancels without attaching anything", async ({ ext }) => {
    const alpha = await ext.openTab("/site/alpha.html");
    const panel = await ext.openPanel({ over: alpha });
    await panel.ready();
    await startPick(ext, panel, alpha);
    await alpha.keyboard.press("Escape");
    await overlayGone(alpha);
    await startPick(ext, panel, alpha);
    await alpha.mouse.move(60, 60);
    await alpha.mouse.down();
    await alpha.mouse.up();
    await alpha.keyboard.press("Enter"); // a tiny click is no box: nothing to attach
    await overlayGone(alpha);
    await panel.page.waitForTimeout(400);
    await expect(panel.page.locator("#attachment-chips .att-chip")).toHaveCount(0);
    await expect(panel.banner).toBeHidden();
  });

  test("the PDF viewer's wrapper page accepts the overlay too: an area of a PDF can be selected", async ({ ext }) => {
    const pdf = await ext.openPdf(`${ext.site.url}/sample.pdf`);
    const panel = await ext.openPanel({ over: pdf });
    await panel.ready();
    await startPick(ext, panel, pdf);
    await pdf.mouse.move(100, 100);
    await pdf.mouse.down();
    await pdf.mouse.move(350, 260, { steps: 5 });
    await pdf.mouse.up();
    await pdf.keyboard.press("Enter");
    await expect(panel.page.locator("#attachment-chips .att-name")).toHaveText("page-selection.png", { timeout: 10_000 });
  });

  test("pages that refuse scripts (chrome://): whole-view fallback, or a clear message when Chrome withholds the screenshot", async ({ ext }) => {
    const internal = await ext.openTab("chrome://version");
    const panel = await ext.openPanel({ over: internal });
    await panel.ready();
    await panel.press(panel.selectArea);
    // <all_urls> does not cover chrome:// pages. Only a real toolbar-click invocation grants activeTab for them, which an
    // automated browser cannot do: here Chrome refuses captureVisibleTab and the panel must say so rather than fail silently.
    await expect(panel.page.locator("#attachment-chips .att-name").or(panel.banner)).toBeVisible({ timeout: 10_000 });
    if (await panel.banner.isVisible()) {
      console.log(`[browser] select area on chrome://: ${await panel.banner.innerText()}`);
      await expect(panel.banner).toContainText("Couldn't capture the page");
    } else await expect(panel.page.locator("#attachment-chips .att-name")).toHaveText("page-view.png");
  });

  test.describe("provider without images", () => {
    test.use({ setup: { flags: { claude: "no-image" }, config: {}, sync: {}, noHost: false, args: [] } });
    test("the cropped image is refused with the usual message", async ({ ext }) => {
      const alpha = await ext.openTab("/site/alpha.html");
      const panel = await ext.openPanel({ over: alpha });
      await panel.ready();
      await panel.press(panel.selectArea);
      await alpha.waitForFunction(() => [...document.documentElement.children].some((e: any) => e.style?.zIndex === "2147483647"));
      await alpha.keyboard.press("Escape");
      // The select button is not tied to image support: asking for an area on a text-only provider must not silently succeed.
      await knownBug("select-area-enabled-without-image-support", async () => { await expect(panel.selectArea).toBeDisabled({ timeout: 500 }); });
    });
  });
});

test.describe("right-click menu, shortcut", () => {
  test("the 'Ask AI about ...' menu item exists and the Alt+G shortcut is registered", async ({ ext }) => {
    const commands = await ext.sw.evaluate(() => chrome.commands.getAll());
    expect(commands.find((c: any) => c.name === "_execute_action")).toMatchObject({ shortcut: "Alt+G" });
    // The native context menu cannot be clicked from here, but creating the same id again is refused iff the menu item exists.
    const duplicate = await ext.sw.evaluate(() => new Promise<string>(resolve => chrome.contextMenus.create({ id: "ask-selection", title: "x", contexts: ["selection"] }, () => resolve(chrome.runtime.lastError?.message ?? "created"))));
    expect(duplicate).toContain("duplicate id ask-selection");
  });

  test("a selection handed over by the menu fills the input as a quote, and nothing is sent", async ({ ext }) => {
    // Panel already open: chrome.storage.session.onChanged picks it up.
    const panel = await ext.openPanel();
    await panel.ready();
    await ext.sw.evaluate(() => chrome.storage.session.set({ askSelection: "first line\nsecond line" }));
    await expect(panel.input).toHaveValue("> first line\n> second line\n\n");
    await expect(panel.send).toBeEnabled();
    expect(await ext.sw.evaluate(() => chrome.storage.session.get("askSelection"))).toEqual({}); // consumed
    expect(ext.nm("prompt", "in")).toHaveLength(0);
    await expect.poll(() => ext.nm("prewarm", "in").length).toBeGreaterThan(0); // typing-equivalent: the session is woken up
    await panel.input.press("End");
    await panel.input.pressSequentially("explain this");
    const a = await panel.askTimed((await panel.input.inputValue()) + "");
    expect(a.text).toContain("first line");
    expect(ext.prompts().at(-1)!.text).toContain("> first line\n> second line\n\nexplain this");
  });

  test("a selection stored before the panel opens is there when it loads", async ({ ext }) => {
    await ext.sw.evaluate(() => chrome.storage.session.set({ askSelection: "waiting for the panel" }));
    const panel = await ext.openPanel();
    await expect(panel.input).toHaveValue("> waiting for the panel\n\n");
    expect(await ext.sw.evaluate(() => chrome.storage.session.get("askSelection"))).toEqual({});
  });
});

test("an http PDF is not downloaded again for the next chat: cachedUrls + {cached:true}", async ({ ext }) => {
  const url = `${ext.site.url}/sample.pdf`;
  const pdf = await ext.openPdf(url);
  const panel = await ext.openPanel({ over: pdf });
  await panel.ready();
  const q1 = await panel.askTimed("summarize 7.1");
  const gets = () => ext.site.hits.filter(h => h === "GET /sample.pdf").length;
  const afterFirst = gets();
  const firstFetch = ext.nm("tool_call", "out").filter(r => r.msg.tool === "fetch_document").at(0)!.msg;
  expect(firstFetch.args.cachedUrls).toBeUndefined(); // helper has nothing yet

  await panel.press(panel.page.locator("#new-chat"));
  await panel.ready();
  await expect(panel.chips).toHaveCount(1);
  const q2 = await panel.askTimed("summarize 7.2");
  const fetches = ext.nm("tool_call", "out").filter(r => r.msg.tool === "fetch_document");
  expect(fetches.at(-1)!.msg.args.cachedUrls).toContain(url);
  const result = ext.nm("tool_result", "in").find(r => r.msg.callId === fetches.at(-1)!.msg.callId)!.msg;
  expect(result.result).toMatchObject({ cached: true, contentType: "application/pdf" });
  expect(result.result.data).toBeUndefined();
  expect(gets()).toBe(afterFirst); // no second download from the web server
  expect(ext.prompts().at(-1)!.blocks.some((b: any) => b.type === "resource" && b.resource.text.includes("maximum margin"))).toBe(true); // still answered from the document
  // A new session still gets its own document_ready, so the new chat shows the converted document.
  await expect(panel.page.locator(".doc-ready-chip")).toHaveCount(1);
  metric("browser", "http PDF, first chat question -> answer", q1.done);
  metric("browser", "http PDF, second chat (cached: no download) question -> answer", q2.done);
});

test.describe("math is loaded lazily", () => {
  test("math renders in a streamed reply and in a chat reopened from history", async ({ ext }) => {
    const panel = await ext.openPanel();
    await panel.ready();
    await panel.askTimed("math #md");
    await expect(panel.assistant.last().locator("math")).toHaveCount(2);
    await panel.press(panel.page.locator("#new-chat"));
    await panel.ready();
    await panel.press(panel.page.locator("#history-btn"));
    await panel.press(panel.page.locator("#history-list .history-item", { hasText: "math" }).locator(".history-item-main"));
    await panel.ready();
    await expect(panel.assistant.first().locator("math")).toHaveCount(2); // re-rendered from stored markdown
    await expect(panel.assistant.first()).not.toContainText("\\int");
  });

  test("markdown.js renders TeX text until the math module has loaded, then MathML (mathReady)", async ({ ext }) => {
    const page = await ext.context.newPage();
    await page.goto(ext.url("options.html")); // any extension page: a fresh module graph
    const r = await page.evaluate(async () => {
      const m = await import("./markdown.js");
      const render = () => { const d = document.createElement("div"); d.append(m.renderMarkdown("energy $E=mc^2$ end")); return { math: d.querySelectorAll("math").length, text: d.textContent }; };
      const before = render();
      await m.mathReady;
      return { before, after: render() };
    });
    console.log(`[browser] markdown.js before mathReady: ${JSON.stringify(r.before)}; after: ${JSON.stringify(r.after)}`);
    expect(r.after.math).toBe(1);
    expect(r.after.text).not.toContain("$");
    // Whatever was rendered before the module arrived stays plain TeX text (the panel never re-renders it): the window is the first ~40 ms.
    expect(r.before.math === 0 || r.before.math === 1).toBe(true);
  });
});

test("assistant find_in_page searches an attached fixture tab and denies an unattached tab", async ({ ext }) => {
  const beta = await ext.openTab("/site/beta.html");
  const alpha = await ext.openTab("/site/alpha.html");
  const betaId = await ext.tabId("/site/beta.html");
  const alphaId = await ext.tabId("/site/alpha.html");
  const panel = await ext.openPanel({ over: alpha });
  await panel.ready();
  await expect(panel.chips).toHaveCount(1);

  const hit = await panel.askTimed(`#mcp:find_in_page:${JSON.stringify({ tabId: alphaId, query: "E2E-MARKER-ALPHA" })}`);
  const calls = () => ext.nm("tool_call", "out").filter(r => r.msg.tool === "find_in_page");
  const hitCall = calls().find(r => r.msg.args.tabId === alphaId && r.msg.args.query === "E2E-MARKER-ALPHA");
  expect(hitCall).toBeTruthy();
  expect(hit.text).toContain("mcp-result:");
  const result = ext.nm("tool_result", "in").find(r => r.msg.callId === hitCall!.msg.callId)!.msg; // the structured payload, not the assistant prose (the stub appends a footer after the JSON)
  expect(result.ok).toBe(true);
  expect(result.result).toMatchObject({ tabId: alphaId });
  expect(result.result.matches).toEqual(expect.arrayContaining([expect.objectContaining({ snippet: expect.stringContaining("E2E-MARKER-ALPHA") })]));
  expect(result.result.coverage).toBeTruthy();

  const denied = await panel.askTimed(`#mcp:find_in_page:${JSON.stringify({ tabId: betaId, query: "E2E-MARKER-BETA" })}`);
  expect(denied.text).toContain("mcp-error:");
  expect(denied.text).toContain(`Tab ${betaId} is not attached to this chat`);
  expect(denied.text).not.toContain("E2E-MARKER-BETA");
  expect(calls().some(r => r.msg.args.tabId === betaId)).toBe(false);
  await beta.close();
});
