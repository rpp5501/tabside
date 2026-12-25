import { test } from "node:test";
import assert from "node:assert/strict";
import { moveLine } from "../../scripts/public-release.mjs";

test("moveLine follows a line through added, removed and changed lines", () => {
  // Two lines added after line 4, line 10 removed, lines 20-21 replaced by one.
  const hunks = [...`@@ -4,0 +5,2 @@\n@@ -10 +11,0 @@\n@@ -20,2 +21 @@`.matchAll(/^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/gm)];
  assert.deepEqual([4, 5, 9, 10, 11, 19, 20, 21, 22].map((n) => moveLine(n, hunks)), [4, 7, 11, 11, 12, 20, 21, 21, 22]);
});
