// Change-gated screen frames: a tiny grayscale thumbnail of the last frame sent in a chat is enough
// to tell whether the shared screen has changed since.
export const FRAME_THUMB_WIDTH = 32;
export const FRAME_THUMB_HEIGHT = 18;
// Mean absolute difference (0-255) below which a new frame counts as unchanged.
export const FRAME_DIFF_THRESHOLD = 4;

/** Mean absolute difference of two thumbnails; Infinity when either is missing or their sizes differ. */
export function frameDiff(a, b) {
  if (!a || !b || a.length === 0 || a.length !== b.length) return Infinity;
  let sum = 0;
  for (let i = 0; i < a.length; i++) sum += Math.abs(a[i] - b[i]);
  return sum / a.length;
}
