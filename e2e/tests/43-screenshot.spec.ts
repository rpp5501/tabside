// The screenshot browser tool: the agent asks over MCP, the extension captures the visible tab, the model gets an image block.
import { test, expect } from "../fixtures";

test("screenshot: the agent gets the visible tab's pixels as an image block; a tab behind another is refused plainly", async ({ ext }) => {
  await ext.openTab("/site/beta.html");
  const canvas = await ext.openTab("/site/canvas.html");
  const panel = await ext.openPanel({ over: canvas });
  await panel.ready();
  const tabId = await ext.tabId("canvas.html");

  const shot = await panel.askTimed("look #mcp:screenshot:{}");
  expect(shot.text).toMatch(new RegExp(`mcp-result: Screenshot of tab ${tabId} \\(.*/site/canvas\\.html\\), viewport \\d+x\\d+\\.\\s*\\[image image/(png|jpeg)\\]`));
  expect(ext.agent("mcp/tools").at(-1)!.tools).toContain("screenshot"); // the stub takes images
  // The pixels are the page's: the canvas's red square is at the top left.
  const { w, rgb } = await canvas.evaluate(async ({ mimeType, data }) => {
    const bmp = await createImageBitmap(new Blob([Uint8Array.from(atob(data), c => c.charCodeAt(0))], { type: mimeType }));
    const g = new OffscreenCanvas(bmp.width, bmp.height).getContext("2d")!;
    g.drawImage(bmp, 0, 0);
    return { w: bmp.width, rgb: [...g.getImageData(40, 40, 1, 1).data].slice(0, 3) };
  }, ext.agent("mcp/image").at(-1) as any);
  expect(w).toBeGreaterThan(500);
  expect(rgb[0]).toBeGreaterThan(180); expect(rgb[1]).toBeLessThan(60); expect(rgb[2]).toBeLessThan(60);

  // A tab attached to the chat (via @) while another tab shows in its window cannot be captured; the result says why.
  await panel.input.fill("@bet");
  await panel.press(panel.page.locator("#mentions li").first());
  await expect(panel.chips).toHaveText([/Canvas Page/, /Beta Page/]);
  const betaId = await ext.tabId("beta.html");
  const hidden = await panel.askTimed(`look #mcp:screenshot:{"tabId":${betaId}}`);
  expect(hidden.text).toContain(`mcp-error: Tab ${betaId} is not visible (another tab is showing in its window)`);
});
