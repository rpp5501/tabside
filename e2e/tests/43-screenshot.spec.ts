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

test("screenshot: a tab switch during the capture discards the image instead of labelling another page's pixels", async ({ ext }) => {
  await ext.openTab("/site/beta.html");
  const canvas = await ext.openTab("/site/canvas.html");
  const panel = await ext.openPanel({ over: canvas });
  await panel.ready();
  const [tabId, betaId] = [await ext.tabId("canvas.html"), await ext.tabId("beta.html")];
  await ext.sw.evaluate(other => {
    const capture = chrome.tabs.captureVisibleTab.bind(chrome.tabs) as (...a: unknown[]) => Promise<string>;
    (chrome.tabs as any).captureVisibleTab = async (...a: unknown[]) => { await chrome.tabs.update(other, { active: true }); return capture(...a); };
  }, betaId);
  const shot = await panel.askTimed(`look #mcp:screenshot:{"tabId":${tabId}}`);
  expect(shot.text).toContain(`mcp-error: Tab ${tabId} changed while it was being captured`);
  expect(ext.agent("mcp/image")).toHaveLength(0);
});

test("screenshot: secret fields are painted over and the guide's boxes are left out of the image, not the page", async ({ ext }) => {
  const page = await ext.openTab("/site/checkout.html");
  await page.emulateMedia({ reducedMotion: "reduce" });
  for (const [id, v] of [["name", "Sam Lee"], ["card", "4111111111111111"], ["pw", "hunter22"]]) await page.fill(`#${id}`, v);
  const panel = await ext.openPanel({ over: page });
  await panel.ready();
  const tree = (await panel.askTimed("look #mcp:get_accessibility_tree:{}")).text;
  expect(tree).toContain('heading(1) "Checkout"'); // the model reads one line per element
  const card = /(\d+) textbox "Card number"/.exec(tree)![1];
  await panel.askTimed(`look #mcp:highlight_elements:{"refs":["${card}"]}`);
  const overlay = page.locator("html > div[popover]");
  await expect(overlay).toHaveCount(1);

  expect((await panel.askTimed("look #mcp:screenshot:{}")).text).toMatch(/mcp-result: Screenshot of tab/);
  const px = await page.evaluate(async ({ mimeType, data }) => {
    const bmp = await createImageBitmap(new Blob([Uint8Array.from(atob(data), c => c.charCodeAt(0))], { type: mimeType }));
    const g = new OffscreenCanvas(bmp.width, bmp.height).getContext("2d")!;
    g.drawImage(bmp, 0, 0);
    const s = bmp.width / innerWidth;
    const at = (x: number, y: number) => [...g.getImageData(Math.round(x * s), Math.round(y * s), 1, 1).data].slice(0, 3);
    // Five points across each field, and the spot just left of the card field where the guide's amber border is drawn.
    const across = (id: string) => { const r = document.getElementById(id)!.getBoundingClientRect(); return [0.05, 0.3, 0.5, 0.7, 0.95].map(f => at(r.left + r.width * f, r.top + r.height / 2)); };
    const c = document.getElementById("card")!.getBoundingClientRect();
    return { card: across("card"), pw: across("pw"), name: across("name"), border: at(c.left - 3, c.top + c.height / 2) };
  }, ext.agent("mcp/image").at(-1) as any);
  const dark = ([r, g, b]: number[]) => r < 50 && g < 50 && b < 50;
  for (const p of [...px.card, ...px.pw]) expect(dark(p), JSON.stringify(px)).toBe(true);
  expect(px.name.some(([r, g, b]) => r > 200 && g > 200 && b > 200)).toBe(true); // an ordinary field is left as it is
  expect(px.border[2], "no amber border in the image").toBeGreaterThan(150);
  // The boxes are back on the page for the user.
  await expect(overlay).toHaveCount(1);
  expect(await overlay.evaluate(e => getComputedStyle(e).visibility)).toBe("visible");
  expect(panel.errors).toEqual([]);
});

test("screenshot: a frame of another site is painted over when a secret field shows in it, and only then", async ({ ext }) => {
  const page = await ext.openTab("/site/canvas.html");
  const other = new URL("/site/", page.url()); other.hostname = "localhost"; // another site, as a payment provider's frame is
  await ext.context.route(`${other.origin}/**`, route => route.continue());
  await page.evaluate(src => {
    // The nested one: the field sits two frames down.
    const nested = `<body style="margin:0"><iframe src="${src}checkout.html" style="border:0;width:400px;height:380px"></iframe>`;
    document.body.innerHTML = ["pay", "nested", "plain"].map(id => `<iframe id="${id}" style="border:0;width:400px;height:${id === "pay" ? 300 : 120}px;display:block;margin:4px"></iframe>`).join("");
    const f = (id: string) => document.getElementById(id) as HTMLIFrameElement;
    f("pay").src = `${src}checkout.html`; f("nested").srcdoc = nested; f("plain").src = `${src}alpha.html`;
  }, other.href);
  await expect(page.frameLocator("#pay").locator("#card")).toBeVisible();
  await expect(page.frameLocator("#nested").frameLocator("iframe").locator("#card")).toBeVisible();
  await expect(page.frameLocator("#plain").locator("h1")).toBeVisible();
  const panel = await ext.openPanel({ over: page });
  await panel.ready();
  expect((await panel.askTimed("look #mcp:screenshot:{}")).text).toMatch(/mcp-result: Screenshot of tab/);
  const black = await page.evaluate(async ({ mimeType, data }) => {
    const bmp = await createImageBitmap(new Blob([Uint8Array.from(atob(data), c => c.charCodeAt(0))], { type: mimeType }));
    const g = new OffscreenCanvas(bmp.width, bmp.height).getContext("2d")!;
    g.drawImage(bmp, 0, 0);
    const s = bmp.width / innerWidth;
    return Object.fromEntries(["pay", "nested", "plain"].map(id => {
      const r = document.getElementById(id)!.getBoundingClientRect();
      const px = [0.1, 0.5, 0.9].flatMap(x => [0.1, 0.5, 0.9].map(y => g.getImageData(Math.round((r.x + r.width * x) * s), Math.round((r.y + r.height * y) * s), 1, 1).data));
      return [id, px.every(p => p[0] < 30 && p[1] < 30 && p[2] < 30)];
    }));
  }, ext.agent("mcp/image").at(-1) as any);
  expect(black).toEqual({ pay: true, nested: true, plain: false });

  // A frame inside a shadow root can't be located, so there is no image rather than one with the field in it.
  await page.evaluate(src => {
    document.body.innerHTML = "<div></div>";
    document.querySelector("div")!.attachShadow({ mode: "open" }).innerHTML = `<iframe src="${src}checkout.html" style="width:400px;height:300px"></iframe>`;
  }, other.href);
  await expect(page.frameLocator("iframe").locator("#card")).toBeVisible();
  expect((await panel.askTimed("look #mcp:screenshot:{}")).text).toContain("mcp-error: The page shows a password, card or code field in an embedded frame");
});
