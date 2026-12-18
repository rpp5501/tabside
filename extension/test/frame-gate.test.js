import { test } from "node:test";
import assert from "node:assert/strict";
import { frameDiff, FRAME_DIFF_THRESHOLD, FRAME_THUMB_WIDTH, FRAME_THUMB_HEIGHT } from "../frame-gate.js";

const N = FRAME_THUMB_WIDTH * FRAME_THUMB_HEIGHT;
const thumb = (fill) => new Uint8ClampedArray(N).fill(fill);

test("frameDiff is 0 for identical thumbnails", () => {
  assert.equal(N, 576);
  assert.equal(frameDiff(thumb(120), thumb(120)), 0);
  const varied = Uint8ClampedArray.from({ length: N }, (_, i) => (i * 37) % 256);
  assert.equal(frameDiff(varied, Uint8ClampedArray.from(varied)), 0);
});

test("frameDiff is the mean absolute difference per pixel", () => {
  assert.equal(frameDiff(thumb(100), thumb(104)), 4); // every pixel differs by 4: the threshold itself
  assert.equal(frameDiff(thumb(100), thumb(102)), 2);
  const a = thumb(50);
  const b = Uint8ClampedArray.from(a);
  for (let i = 0; i < 32; i++) b[i] = 150; // 32 * 100 / 576
  assert.ok(Math.abs(frameDiff(a, b) - 3200 / 576) < 1e-9);
});

test("frameDiff separates a subtly changed screen from a different one", () => {
  const a = thumb(100);
  const subtle = Uint8ClampedArray.from(a);
  for (let i = 0; i < 16; i++) subtle[i] = 105; // a few pixels moved a little
  assert.ok(frameDiff(a, subtle) < FRAME_DIFF_THRESHOLD);
  assert.equal(frameDiff(thumb(0), thumb(255)), 255);
  assert.ok(frameDiff(thumb(0), thumb(255)) > FRAME_DIFF_THRESHOLD);
  assert.equal(FRAME_DIFF_THRESHOLD, 4);
});

test("frameDiff is Infinity when a thumbnail is missing or of another size", () => {
  assert.equal(frameDiff(null, thumb(0)), Infinity);
  assert.equal(frameDiff(thumb(0), null), Infinity);
  assert.equal(frameDiff(new Uint8ClampedArray(0), new Uint8ClampedArray(0)), Infinity);
  assert.equal(frameDiff(thumb(0), new Uint8ClampedArray(N - 1)), Infinity);
});
