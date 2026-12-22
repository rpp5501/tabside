import { test } from "node:test";
import assert from "node:assert/strict";
import { captureTab } from "../tools.js";

const tab = { id: 7, windowId: 1, active: true, url: "https://shop.example/a" };

test("captureTab returns the image only if the same page is still the visible tab afterwards", async (t) => {
  const old = globalThis.chrome;
  t.after(() => { globalThis.chrome = old; });
  const capture = (after) => {
    globalThis.chrome = { tabs: { captureVisibleTab: async () => "data:image/png;base64,AA==", get: async () => ({ ...tab, ...after }) } };
    return captureTab(tab);
  };
  assert.equal(await capture({}), "data:image/png;base64,AA==");
  for (const after of [{ active: false }, { windowId: 2 }, { url: "https://shop.example/b" }]) await assert.rejects(capture(after), /changed while it was being captured/);
});
