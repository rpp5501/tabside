import { test } from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { tabShowsVisualMedia } from "../tools.js";

const box = (tag, left, top, width, height) => ({ tag, getBoundingClientRect: () => ({ left, top, right: left + width, bottom: top + height }) });
const frame = (elements, innerWidth = 1000, innerHeight = 800) => ({ innerWidth, innerHeight, document: { querySelectorAll: () => elements } });

function shows(t, frames, url = "https://example.test/video") {
  const originalChrome = globalThis.chrome;
  t.after(() => { globalThis.chrome = originalChrome; });
  globalThis.chrome = { scripting: { executeScript: async ({ target, func }) => {
    if (!target.allFrames) return [{ frameId: 0 }]; // it first waits for the page itself
    assert.deepEqual(target, { tabId: 7, allFrames: true });
    return frames.map((context, frameId) => ({ frameId, result: vm.runInNewContext(`(${func.toString()})()`, context) }));
  } } };
  return tabShowsVisualMedia({ id: 7, url });
}

test("a video player in an embedded frame counts", async (t) => {
  assert.equal(await shows(t, [frame([box("svg", 0, 0, 24, 24)]), frame([box("video", 0, 0, 640, 360)], 640, 360)]), true);
});

test("icons, off-screen media and hidden frames do not count", async (t) => {
  assert.equal(await shows(t, [
    frame([box("svg", 0, 0, 24, 24), box("img", 0, 900, 1000, 600)]), // icon; image scrolled below the viewport
    frame([box("video", 0, 0, 0, 0)], 0, 0), // hidden ad frame
  ]), false);
});

test("a page that cannot be scripted is treated as text-only", async (t) => {
  assert.equal(await shows(t, [], "chrome://settings"), false);
});
