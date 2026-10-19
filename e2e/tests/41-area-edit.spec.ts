// Select an area, editing before Done: move a box, resize it from a corner, remove one with its ×.
import { test, expect, type Ext } from "../fixtures";

const images = (ext: Ext) => ext.prompts().at(-1)!.blocks.filter((b: any) => b.type === "image");
const png = (b64: string) => { const buf = Buffer.from(b64, "base64"); return { w: buf.readUInt32BE(16), h: buf.readUInt32BE(20) }; };

// Forced scale factor: no fixed-viewport emulation, so innerWidth matches what captureVisibleTab returns (see 15-browser-integration).
test.use({ setup: { flags: {}, config: {}, sync: {}, noHost: false, args: ["--force-device-scale-factor=1", "--window-size=1100,900"] } });

test("boxes can be moved, resized from a corner and removed one by one before Done", async ({ ext }) => {
  const alpha = await ext.openTab("/site/alpha.html");
  const panel = await ext.openPanel({ over: alpha });
  await panel.ready();
  await panel.press(panel.selectArea);
  await alpha.waitForFunction(() => [...document.documentElement.children].some((e: any) => e.style?.zIndex === "2147483647"), undefined, { polling: 20, timeout: 10_000 });
  const drag = async (x0: number, y0: number, x1: number, y1: number) => {
    await alpha.mouse.move(x0, y0); await alpha.mouse.down(); await alpha.mouse.move(x1, y1, { steps: 5 }); await alpha.mouse.up();
  };
  await drag(40, 40, 140, 120);   // box 1: 100 x 80
  await drag(300, 300, 400, 380); // box 2: 100 x 80
  const labels = alpha.locator("button[aria-label='Remove this box']");
  await expect(labels).toHaveCount(2);
  await drag(90, 80, 190, 130);   // move box 1 by (+100, +50): now at 140,90
  await drag(240, 170, 300, 210); // resize box 1 from its bottom-right corner (240,170) by (+60, +40): 160 x 120
  const numbers = () => alpha.evaluate(() => [...document.documentElement.children].filter((e: any) => e.style?.zIndex === "2147483647").flatMap((e) => [...e.querySelectorAll("span")].map((s) => s.textContent)));
  expect(await numbers()).toEqual(["1", "2"]);
  await labels.first().dispatchEvent("click"); // remove box 1 (a background tab barely paints, so no real click) …
  await expect(labels).toHaveCount(1);
  expect(await numbers()).toEqual(["1"]); // … box 2 is renumbered 1
  await drag(500, 100, 620, 190); // a new box 3: 120 x 90 -> becomes "2"
  await alpha.keyboard.press("Enter");
  await expect(panel.page.locator("#attachment-chips .att-name")).toHaveText(["page-selection-1.png", "page-selection-2.png"]);
  await panel.input.fill("what are these? #attach");
  await panel.input.press("Enter");
  await panel.answer();
  const dims = images(ext).map((i: any) => png(i.data));
  expect(dims).toHaveLength(2);
  for (const [got, want] of [[dims[0].w, 100], [dims[0].h, 80], [dims[1].w, 120], [dims[1].h, 90]]) expect(Math.abs(got - want)).toBeLessThanOrEqual(3);
});

test("a moved and resized box crops what it now covers", async ({ ext }) => {
  const alpha = await ext.openTab("/site/alpha.html");
  const panel = await ext.openPanel({ over: alpha });
  await panel.ready();
  await panel.press(panel.selectArea);
  await alpha.waitForFunction(() => [...document.documentElement.children].some((e: any) => e.style?.zIndex === "2147483647"), undefined, { polling: 20, timeout: 10_000 });
  const drag = async (x0: number, y0: number, x1: number, y1: number) => {
    await alpha.mouse.move(x0, y0); await alpha.mouse.down(); await alpha.mouse.move(x1, y1, { steps: 5 }); await alpha.mouse.up();
  };
  await drag(40, 40, 140, 120);   // 100 x 80
  await drag(90, 80, 290, 180);   // move by (+200, +100) -> at 240,140
  await drag(340, 220, 400, 260); // bottom-right corner (340,220) by (+60, +40) -> 160 x 120
  await drag(240, 140, 260, 150); // top-left corner (240,140) by (+20, +10) -> 140 x 110
  await alpha.keyboard.press("Enter");
  await expect(panel.page.locator("#attachment-chips .att-name")).toHaveText("page-selection.png");
  await panel.input.fill("what is this? #attach");
  await panel.input.press("Enter");
  await panel.answer();
  const [img] = images(ext);
  const d = png(img.data);
  expect(Math.abs(d.w - 140)).toBeLessThanOrEqual(3);
  expect(Math.abs(d.h - 110)).toBeLessThanOrEqual(3);
});
