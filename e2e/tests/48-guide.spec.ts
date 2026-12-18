// Guide mode (after Freefall's): the agent points at elements on an attached page and never acts.
// Secret fields (card numbers and codes, one-time codes, passwords) are never read, by any tool or the selection chip.
import { test, expect, type Ext } from "../fixtures";

const lastResult = (ext: Ext, tool: string) => {
  const call = ext.nm("tool_call", "out").filter(r => r.msg.tool === tool).at(-1)!;
  return ext.nm("tool_result", "in").find(r => r.msg.callId === call.msg.callId)!.msg;
};

test("guide: secret fields stay masked; highlight_elements boxes elements, scrolls, ignores the pointer and clears", async ({ ext }) => {
  const page = await ext.openTab("/site/checkout.html");
  await page.emulateMedia({ reducedMotion: "reduce" }); // the scroll is instant, so box positions can be read at once
  for (const [id, v] of [["name", "Sam Lee"], ["card", "4111111111111111"], ["card_cvv", "987"], ["code", "654321"], ["pw", "hunter22"], ["note", "Leave at door"]])
    await page.fill(`#${id}`, v);
  const panel = await ext.openPanel({ over: page });
  await panel.ready();

  await panel.askTimed("look #mcp:get_accessibility_tree:{}");
  const tree = lastResult(ext, "get_accessibility_tree").result as { ref: string; name: string; value?: string }[];
  const field = (name: string) => tree.find(e => e.name === name)!;
  expect(field("Name on card").value).toBe("Sam Lee");
  expect(field("Delivery note").value).toBe("Leave at door");
  for (const name of ["Card number", "Security check", "Sign-in code", "Password"]) expect(field(name).value, name).toBe("••••••••");
  for (const secret of ["4111111111111111", "987", "654321", "hunter22"]) expect(JSON.stringify(tree)).not.toContain(secret);

  // get_selection and the selection chip skip a secret field, and still read an ordinary one.
  const chip = panel.page.locator("#selection li");
  await page.focus("#card"); await page.keyboard.press("Control+A");
  await panel.askTimed("look #mcp:get_selection:{}");
  expect(lastResult(ext, "get_selection").result).toBe("");
  await page.waitForTimeout(500); // past selection.js's 250 ms debounce
  await expect(chip).toHaveCount(0);
  await page.focus("#note"); await page.keyboard.press("Control+A");
  await expect(chip).toContainText("Leave at door"); // so the empty chip above was the guard, not a field Chrome never reports
  await panel.askTimed("look #mcp:get_selection:{}");
  expect(lastResult(ext, "get_selection").result).toBe("Leave at door");

  // Two steps, in order, with labels. The boxes sit in the top layer and the page can't see the guide's state.
  const card = field("Card number").ref, pay = field("Pay now").ref;
  await panel.askTimed(`look #mcp:highlight_elements:{"refs":["${card}","${pay}"],"labels":["Type your card number","Then pay"]}`);
  expect(lastResult(ext, "highlight_elements").result).toMatchObject({ shown: [card, pay], missing: [] });
  const overlay = page.locator("html > div[popover]");
  await expect(overlay).toHaveCount(1);
  expect(await overlay.evaluate(e => [e.matches(":popover-open"), e.getAttribute("aria-hidden")])).toEqual([true, "true"]);
  expect(await page.evaluate(() => typeof (window as any).__aispGuideClear)).toBe("undefined"); // the isolated world's, not the page's
  // An amber border just left of the card field.
  const box = (await page.locator("#card").boundingBox())!;
  const png = await page.screenshot({ clip: { x: box.x - 3, y: box.y + box.height / 2, width: 1, height: 1 } });
  const rgb = await page.evaluate(async b64 => {
    const bmp = await createImageBitmap(new Blob([Uint8Array.from(atob(b64), c => c.charCodeAt(0))], { type: "image/png" }));
    const g = new OffscreenCanvas(bmp.width, bmp.height).getContext("2d")!;
    g.drawImage(bmp, 0, 0);
    return [...g.getImageData(0, 0, 1, 1).data].slice(0, 3);
  }, png.toString("base64"));
  expect(rgb[0]).toBeGreaterThan(200); expect(rgb[1]).toBeGreaterThan(120); expect(rgb[1]).toBeLessThan(190); expect(rgb[2]).toBeLessThan(80);
  // It only draws: a click on the boxed field reaches the field, and Esc clears the boxes.
  await page.click("#card");
  expect(await page.evaluate(() => document.activeElement?.id)).toBe("card");
  await page.keyboard.press("Escape");
  await expect(overlay).toHaveCount(0);

  // One far-down element is scrolled into view; an empty list clears; stale refs say how to recover.
  await panel.askTimed(`look #mcp:highlight_elements:{"refs":["${pay}"]}`);
  await expect(overlay).toHaveCount(1);
  expect(await page.evaluate(() => { const r = document.getElementById("pay")!.getBoundingClientRect(); return r.top >= 0 && r.bottom <= innerHeight && scrollY > 500; })).toBe(true);
  await panel.askTimed(`look #mcp:highlight_elements:{"refs":[]}`);
  await expect(overlay).toHaveCount(0);
  expect((await panel.askTimed(`look #mcp:highlight_elements:{"refs":["99999"]}`)).text).toContain("mcp-error: None of these refs are on the page now");
  expect(await page.evaluate(() => [...document.querySelectorAll("input")].map(i => i.value))).toEqual(["Sam Lee", "4111111111111111", "987", "654321", "hunter22", "Leave at door"]);
  expect(panel.errors).toEqual([]);
});
