// Feature 35: media parity with Gemini in Chrome - select-from-screen at zoom / HiDPI, paste, drag and drop, limits, screenshots.
import { test, expect, ROOT, bigFile, samplePdfBytes, type Ext, type Panel } from "../fixtures";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import type { Page } from "@playwright/test";

const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAYAAADED76LAAAAEklEQVR4nGP8z8Dwn4EIwDiqEAA2YgIB8A9bvAAAAABJRU5ErkJggg==", "base64");
const images = (ext: Ext) => ext.prompts().at(-1)!.blocks.filter((b: any) => b.type === "image");
const dims = (b64: string) => { const b = Buffer.from(b64, "base64"); return { w: b.readUInt32BE(16), h: b.readUInt32BE(20) }; };
const attached = (answer: string) => JSON.parse(/attachments: (.*)/.exec(answer)![1]).filter((b: any) => b.type !== "text");
const OVERLAY = "[...document.documentElement.children].some(e => e.style && e.style.zIndex === '2147483647')";
const NO_OVERLAY = `!(${OVERLAY})`;

/** Serves e2e/fixtures-35/<name> from the fixture origin (the site server only knows fixed files). */
async function serveFixture(ext: Ext, name: string) {
  await ext.context.route(`${ext.site.url}/fx35/${name}`, r => r.fulfill({ status: 200, contentType: "text/html; charset=utf-8", body: readFileSync(join(ROOT, "e2e/fixtures-35", name)) }));
  return ext.openTab(`/fx35/${name}`);
}
async function setZoom(ext: Ext, page: Page, factor: number) {
  const tabId = await ext.tabId("/fx35/");
  await ext.sw.evaluate(([id, z]) => chrome.tabs.setZoom(id as number, z as number), [tabId, factor]);
  await expect.poll(() => page.evaluate(() => devicePixelRatio)).toBeGreaterThan(0);
}
async function pick(panel: Panel, over: Page, from: [number, number], to: [number, number], extra: [number, number][][] = []) {
  const before = await panel.page.locator("#attachment-chips .att-chip").count();
  await panel.press(panel.selectArea);
  await over.waitForFunction(OVERLAY, undefined, { polling: 20, timeout: 10_000 });
  await over.mouse.move(...from); await over.mouse.down();
  await over.mouse.move((from[0] + to[0]) / 2, (from[1] + to[1]) / 2, { steps: 3 }); await over.mouse.move(...to, { steps: 3 }); await over.mouse.up();
  for (const [a, b] of extra) { await over.mouse.move(...a); await over.mouse.down(); await over.mouse.move(...b, { steps: 3 }); await over.mouse.up(); }
  await over.keyboard.press("Enter"); // multi-area select: Enter (or the Done button) finishes
  await over.waitForFunction(NO_OVERLAY, undefined, { polling: 20 });
  await expect(panel.page.locator("#attachment-chips .att-chip")).toHaveCount(before + 1 + extra.length, { timeout: 10_000 });
}
/** Bounding box (px) of the pure-red cell in a base64 PNG, found in the panel page. Independent oracle for scale and offset. */
const redBox = (panel: Panel, b64: string) => panel.page.evaluate(async (d) => {
  const bmp = await createImageBitmap(await (await fetch("data:image/png;base64," + d)).blob());
  const c = new OffscreenCanvas(bmp.width, bmp.height).getContext("2d")!; c.drawImage(bmp, 0, 0);
  const px = c.getImageData(0, 0, bmp.width, bmp.height).data; let x0 = 1e9, y0 = 1e9, x1 = -1, y1 = -1;
  for (let y = 0; y < bmp.height; y++) for (let x = 0; x < bmp.width; x++) { const i = (y * bmp.width + x) * 4; if (px[i] > 200 && px[i + 1] < 60 && px[i + 2] < 60) { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); } }
  return { x0, y0, w: x1 - x0 + 1, h: y1 - y0 + 1, iw: bmp.width, ih: bmp.height };
}, b64);
const capture = (ext: Ext) => ext.sw.evaluate(async () => { const [t] = await chrome.tabs.query({ active: true, lastFocusedWindow: true }); return (await chrome.tabs.captureVisibleTab(t.windowId, { format: "png" })).split(",")[1]; });
/** RGB at the centre of a base64 PNG, decoded in the panel page. */
const centre = (panel: Panel, b64: string) => panel.page.evaluate(async (d) => {
  const bmp = await createImageBitmap(await (await fetch("data:image/png;base64," + d)).blob());
  const c = new OffscreenCanvas(bmp.width, bmp.height).getContext("2d")!; c.drawImage(bmp, 0, 0);
  return [...c.getImageData(bmp.width >> 1, bmp.height >> 1, 1, 1).data.slice(0, 3)];
}, b64);

// ---- select an area at zoom / device scale factor ----
for (const [zoom, dsf] of [[1.25, 1], [1.5, 1], [1, 1.5], [1, 2], [1.5, 2]] as const) {
  test.describe(`zoom ${zoom} dsf ${dsf}`, () => {
    test.use({ setup: { flags: {}, config: {}, sync: {}, noHost: false, args: [`--force-device-scale-factor=${dsf}`, "--window-size=1100,900"] } });
    test("a dragged box is cropped to the right pixel size and content", async ({ ext }) => {
      const page = await serveFixture(ext, "sticky.html");
      await setZoom(ext, page, zoom);
      const panel = await ext.openPanel({ over: page });
      await panel.ready();
      const m = await page.evaluate(() => ({ dpr: devicePixelRatio, iw: innerWidth }));
      const truth = await redBox(panel, await capture(ext)); // red cell is css (50,160)-(150,260): its pixel size in a fresh capture = real scale
      const sx = truth.w / 100, sy = truth.h / 100;
      await pick(panel, page, [20, 100], [220, 250]);
      await expect(panel.page.locator("#attachment-chips .att-name")).toHaveText("page-selection.png");
      await panel.input.fill("x #attach"); await panel.input.press("Enter"); await panel.answer();
      const img = images(ext)[0]; const d = dims(img.data); const r = await redBox(panel, img.data);
      console.log(`[media] zoom=${zoom} dsf=${dsf} page dpr=${m.dpr} innerWidth=${m.iw} capture=${truth.iw}x${truth.ih} real scale=${sx.toFixed(3)}x${sy.toFixed(3)} -> crop ${d.w}x${d.h} (want ${(200 * sx).toFixed(1)}x${(150 * sy).toFixed(1)}), red cell in crop at (${r.x0},${r.y0}) ${r.w}x${r.h} (want (${(30 * sx).toFixed(1)},${(60 * sy).toFixed(1)}) ${truth.w}x${truth.h})`);
      // panel.js scales by capture.width / innerWidth. That is exact only when the capture covers the viewport at the real scale; Playwright
      // emulates a 1000x700 viewport (and dpr 1) while captureVisibleTab returns the real window surface, so the two often disagree in this harness.
      const consistent = Math.abs(truth.iw / m.iw - sx) < 0.01 * sx;
      if (!consistent) test.info().annotations.push({ type: "harness-capture-mismatch", description: `capture/innerWidth=${(truth.iw / m.iw).toFixed(3)} but real scale=${sx}` });
      const tol = consistent ? 3 : 0.05 * 200 * sx;
      expect(Math.abs(d.w - 200 * sx), "crop width").toBeLessThanOrEqual(tol);
      expect(Math.abs(d.h - 150 * sy), "crop height").toBeLessThanOrEqual(tol);
      expect(Math.abs(r.x0 - 30 * sx), "crop x offset").toBeLessThanOrEqual(tol / 4 + 2);
      expect(Math.abs(r.y0 - 60 * sy), "crop y offset").toBeLessThanOrEqual(tol / 4 + 4);
    });
  });
}

test.describe("select an area: other behaviour", () => {
  test("Escape cancels (even mid-drag) and nothing is attached", async ({ ext }) => {
    const page = await serveFixture(ext, "sticky.html");
    const panel = await ext.openPanel({ over: page }); await panel.ready();
    await panel.press(panel.selectArea);
    await page.waitForFunction(OVERLAY);
    await page.mouse.move(30, 30); await page.mouse.down(); await page.mouse.move(120, 120, { steps: 3 });
    await page.keyboard.press("Escape");
    await page.waitForFunction(NO_OVERLAY);
    await page.mouse.up();
    await panel.page.waitForTimeout(500);
    await expect(panel.page.locator("#attachment-chips .att-chip")).toHaveCount(0);
    await expect(panel.banner).toBeHidden();
  });

  test("multi-area: two boxes, numbered outlines, Enter submits both as separate images; Done button works; no resize/move", async ({ ext }) => {
    const page = await serveFixture(ext, "sticky.html");
    const panel = await ext.openPanel({ over: page }); await panel.ready();
    await panel.press(panel.selectArea);
    await page.waitForFunction(OVERLAY);
    for (const [a, b] of [[[20, 100], [220, 250]], [[300, 100], [420, 250]]] as [number, number][][]) { await page.mouse.move(...a); await page.mouse.down(); await page.mouse.move(...b, { steps: 3 }); await page.mouse.up(); }
    expect(await page.evaluate(OVERLAY)).toBe(true); // still open after a box: Gemini-like
    const numbers = await page.evaluate("[...document.documentElement.children].find(e => e.style && e.style.zIndex === \"2147483647\").querySelectorAll(\"span\").length");
    expect(numbers).toBe(2);
    await page.getByRole("button", { name: /Done/ }).click();
    await expect(panel.page.locator("#attachment-chips .att-name")).toHaveText(["page-selection-1.png", "page-selection-2.png"]);
    await panel.press(panel.page.locator("#attachment-chips .att-del").first()); // remove individually
    await expect(panel.page.locator("#attachment-chips .att-chip")).toHaveCount(1);
    // Not (yet) in the product, compared with Gemini: moving or resizing a drawn box before submitting, deleting a single box in the overlay.
  });

  test("Escape after drawing boxes discards all of them", async ({ ext }) => {
    const page = await serveFixture(ext, "sticky.html");
    const panel = await ext.openPanel({ over: page }); await panel.ready();
    await panel.press(panel.selectArea);
    await page.waitForFunction(OVERLAY);
    await page.mouse.move(20, 100); await page.mouse.down(); await page.mouse.move(220, 250, { steps: 3 }); await page.mouse.up();
    await page.keyboard.press("Escape");
    await page.waitForFunction(NO_OVERLAY);
    await panel.page.waitForTimeout(500);
    await expect(panel.page.locator("#attachment-chips .att-chip")).toHaveCount(0);
  });

  for (const place of ["web", "local"]) test(`${place} PDF tab: the viewer takes the overlay and the crop has the right size`, async ({ ext }) => {
    const pdf = await ext.openPdf(`${ext.site.url}/sample.pdf`);
    const panel = await ext.openPanel({ over: pdf }); await panel.ready();
    if (place === "local") { // the panel reopens it at the extension's own address, where scripting may not go
      writeFileSync(join(ext.dir, "local.pdf"), await samplePdfBytes());
      await pdf.goto(pathToFileURL(join(ext.dir, "local.pdf")).href, { waitUntil: "commit" }).catch(() => {});
      await ext.until("reopened", async () => (await ext.sw.evaluate(() => chrome.tabs.query({}))).some((t: any) => t.url.startsWith(ext.url("local/")) && t.status === "complete"));
    }
    await pick(panel, pdf, [100, 100], [350, 260]);
    await expect(panel.page.locator("#attachment-chips .att-name")).toHaveText(/page-(selection|view)\.png/, { timeout: 10_000 });
    const name = await panel.page.locator("#attachment-chips .att-name").innerText();
    console.log(`[media] pdf tab area -> ${name}`);
    expect(name).toBe("page-selection.png");
    await panel.input.fill("x #attach"); await panel.input.press("Enter"); await panel.answer();
    const png = images(ext).find((b: any) => b.mimeType === "image/png");
    const d = dims(png.data);
    const cap = dims(await capture(ext));
    const vp = await pdf.evaluate(() => [innerWidth, innerHeight]);
    console.log(`[media] pdf crop ${d.w}x${d.h}, capture ${cap.w}x${cap.h}, inner ${vp}; want 250x160 css`);
    // 1 css px = 1 device px here; allow 5% for the emulated-viewport / real-surface mismatch described in the zoom tests
    expect(Math.abs(d.w - 250)).toBeLessThanOrEqual(13); expect(Math.abs(d.h - 160)).toBeLessThanOrEqual(8);
  });

  test("restricted page (chrome://): whole-view fallback or a clear message, never silent", async ({ ext }) => {
    const internal = await ext.openTab("chrome://version");
    const panel = await ext.openPanel({ over: internal }); await panel.ready();
    await panel.press(panel.selectArea);
    await expect(panel.page.locator("#attachment-chips .att-name").or(panel.banner)).toBeVisible({ timeout: 10_000 });
    if (await panel.banner.isVisible()) { console.log(`[media] chrome:// banner: ${await panel.banner.innerText()}`); await expect(panel.banner).toContainText("Couldn't capture the page"); }
    else await expect(panel.page.locator("#attachment-chips .att-name")).toHaveText("page-view.png");
  });

  test("scrolled page with a sticky header: crop matches the viewport, the header is part of the capture", async ({ ext }) => {
    const page = await serveFixture(ext, "sticky.html");
    await page.evaluate(() => scrollTo(0, 1400)); // blue cell now at viewport y=100
    const panel = await ext.openPanel({ over: page }); await panel.ready();
    await pick(panel, page, [20, 100], [220, 250]);
    await panel.input.fill("x #attach"); await panel.input.press("Enter"); await panel.answer();
    expect(await centre(panel, images(ext)[0].data)).toEqual([0, 0, 255]);
    await pick(panel, page, [0, 0], [200, 40]);
    await panel.input.fill("y #attach"); await panel.input.press("Enter");
    await ext.until("second prompt", () => ext.prompts().length >= 2); await panel.answer();
    const [r, g, b] = await centre(panel, images(ext).at(-1).data);
    expect(r).toBeLessThan(80); expect(g).toBeLessThan(80); expect(b).toBeLessThan(80); // #222 header
  });

  // A real window, not an emulated viewport: Chrome screenshots its real surface (974x548 for a 1000x700 emulated viewport in
  // most headless launches), so under emulation the whole-viewport crop came out short. Real users have no emulation.
  test.describe("real window", () => {
  test.use({ setup: { flags: {}, config: {}, sync: {}, noHost: false, args: ["--force-device-scale-factor=1", "--window-size=1100,900"] } });
  test("whole-viewport selection (nearest to 'screenshot of the page') matches the viewport size", async ({ ext }) => {
    const page = await serveFixture(ext, "sticky.html");
    await page.evaluate(() => scrollTo(0, 1400));
    const panel = await ext.openPanel({ over: page }); await panel.ready();
    const { w, h } = await page.evaluate(() => ({ w: innerWidth, h: innerHeight }));
    await pick(panel, page, [2, 2], [w - 2, h - 2]);
    await panel.input.fill("shot #attach"); await panel.input.press("Enter"); await panel.answer();
    const d = dims(images(ext)[0].data);
    console.log(`[media] whole-viewport box ${w - 4}x${h - 4} css -> crop ${d.w}x${d.h}`);
    expect(Math.abs(d.w - (w - 4))).toBeLessThanOrEqual(2); expect(Math.abs(d.h - (h - 4))).toBeLessThanOrEqual(2); // rounding only
  });
  });

  test.describe("provider without images", () => {
    test.use({ setup: { flags: { claude: "no-image" }, config: {}, sync: {}, noHost: false, args: [] } });
    test("select-area is disabled with an explanation, and paste of an image is refused with a clear message", async ({ ext }) => {
      const panel = await ext.openPanel(); await panel.ready();
      await expect(panel.selectArea).toBeDisabled();
      await expect(panel.selectArea).toHaveAttribute("title", /does not accept images/);
      await fileTo(panel, "paste", [{ name: "p.png", type: "image/png", b64: PNG.toString("base64") }]);
      await expect(panel.banner).toContainText("not supported by the current provider");
      await expect(panel.page.locator("#attachment-chips .att-chip")).toHaveCount(0);
    });
  });
});

// ---- paste, drop, files ----
function fileTo(panel: Panel, how: "paste" | "drop", files: { name: string; type: string; b64: string }[]) {
  return panel.page.evaluate(([how, files]) => {
    const dt = new DataTransfer();
    for (const f of files as any[]) dt.items.add(new File([Uint8Array.from(atob(f.b64), c => c.charCodeAt(0))], f.name, { type: f.type }));
    if (how === "paste") document.getElementById("input")!.dispatchEvent(new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true }));
    else for (const t of ["dragenter", "dragover", "drop"]) window.dispatchEvent(new DragEvent(t, { dataTransfer: dt, bubbles: true, cancelable: true }));
  }, [how, files] as const);
}
const png64 = PNG.toString("base64");

test.describe("paste, drop, limits", () => {
  test("an image pasted from the clipboard becomes a thumbnail chip and an image block", async ({ ext }) => {
    const panel = await ext.openPanel(); await panel.ready();
    await fileTo(panel, "paste", [{ name: "image.png", type: "image/png", b64: png64 }]);
    await expect(panel.page.locator("#attachment-chips img.att-thumb")).toHaveCount(1);
    await panel.input.fill("what? #attach"); await panel.input.press("Enter");
    expect(attached(await panel.answer())).toEqual([{ type: "image", mime: "image/png", bytes: PNG.length }]);
  });

  test("dropping an image and a text file onto the panel attaches both; overlay hides afterwards", async ({ ext }) => {
    const panel = await ext.openPanel(); await panel.ready();
    await fileTo(panel, "drop", [{ name: "d.png", type: "image/png", b64: png64 }, { name: "d.txt", type: "text/plain", b64: Buffer.from("hi").toString("base64") }]);
    await expect(panel.page.locator("#attachment-chips .att-chip")).toHaveCount(2);
    await expect(panel.page.locator("#drop-overlay")).toBeHidden();
  });

  test("exactly 10 attachments are accepted, the 11th is refused, a removed chip frees a slot", async ({ ext }) => {
    const panel = await ext.openPanel(); await panel.ready();
    const mk = (n: number) => Array.from({ length: n }, (_, i) => ({ name: `f${i}.txt`, type: "text/plain", b64: "eA==" }));
    await fileTo(panel, "drop", mk(10));
    await expect(panel.page.locator("#attachment-chips .att-chip")).toHaveCount(10);
    await fileTo(panel, "drop", mk(1));
    await expect(panel.banner).toContainText("Maximum 10 attachments");
    await expect(panel.page.locator("#attachment-chips .att-chip")).toHaveCount(10);
    await panel.press(panel.page.locator("#attachment-chips .att-del").first());
    await fileTo(panel, "drop", mk(1));
    await expect(panel.page.locator("#attachment-chips .att-chip")).toHaveCount(10);
  });

  test("a 100 MiB text file is accepted, one byte more is refused with the size in the message", async ({ ext }) => {
    const panel = await ext.openPanel(); await panel.ready();
    const input = panel.page.locator("#file-input");
    await input.setInputFiles(bigFile("over.txt", 100 * 1024 * 1024 + 1, 97));
    await expect(panel.banner).toContainText(/exceeds the 100 MB limit \(100(\.0)? ?MB/);
    await expect(panel.page.locator("#attachment-chips .att-chip")).toHaveCount(0);
    await panel.page.locator("#banner-close").dispatchEvent("click");
    await input.setInputFiles(bigFile("edge.txt", 100 * 1024 * 1024, 97));
    await expect(panel.page.locator("#attachment-chips .att-chip")).toHaveCount(1);
  });

  test("PDF limit is 100 MB: 101 MB refused naming the limit, 99 MB accepted", async ({ ext }) => {
    const panel = await ext.openPanel(); await panel.ready();
    const input = panel.page.locator("#file-input");
    await input.setInputFiles(bigFile("big.pdf", 101 * 1024 * 1024, 32));
    await expect(panel.banner).toContainText(/exceeds the 100 MB limit/);
    await panel.page.locator("#banner-close").dispatchEvent("click");
    await input.setInputFiles(bigFile("ok.pdf", 99 * 1024 * 1024, 32));
    await expect(panel.page.locator("#attachment-chips .att-chip")).toHaveCount(1);
  });

  test("an unsupported binary type gets a clear refusal rather than a silent attach", async ({ ext }) => {
    const panel = await ext.openPanel(); await panel.ready();
    await panel.page.locator("#file-input").setInputFiles({ name: "tool.exe", mimeType: "application/x-msdownload", buffer: Buffer.from([0x4d, 0x5a, 0, 1, 2]) });
    await panel.page.waitForTimeout(500);
    const refused = await panel.banner.isVisible();
    const chips = await panel.page.locator("#attachment-chips .att-chip").count();
    console.log(`[media] unsupported .exe: banner=${refused ? await panel.banner.innerText() : "none"} chips=${chips}`);
    expect(refused, "no refusal message for an unsupported type").toBe(true);
  });

  test("remove an attachment before send: it is not in the prompt", async ({ ext }) => {
    const panel = await ext.openPanel(); await panel.ready();
    await panel.page.locator("#file-input").setInputFiles([{ name: "a.txt", mimeType: "text/plain", buffer: Buffer.from("AAA") }, { name: "b.png", mimeType: "image/png", buffer: PNG }]);
    await panel.press(panel.page.locator("#attachment-chips .att-chip", { hasText: "b.png" }).locator(".att-del"));
    await panel.input.fill("go #attach"); await panel.input.press("Enter");
    expect(attached(await panel.answer()).map((b: any) => b.type)).toEqual(["resource"]);
  });
});

