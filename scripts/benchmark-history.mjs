// Synthetic archive pruning only: excludes browser storage and rendering.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";

const panel = await readFile(new URL("../extension/panel.js", import.meta.url), "utf8");
const source = panel.match(/^function pruneChats\(chats\) \{[\s\S]*?^\}/m)?.[0];
assert.ok(source, "Cannot find the panel's pruning function");
const current = vm.runInNewContext(`${source}\npruneChats`, { Blob, JSON });
// Previous algorithm, retained to compare performance and exact retention.
function baseline(chats) {
  chats.sort((a, b) => (b.updatedAt || b.createdAt || 0) - (a.updatedAt || a.createdAt || 0));
  if (chats.length > 200) chats.length = 200;
  let str = JSON.stringify(chats);
  while (chats.length > 1 && new Blob([str]).size > 8 * 1024 * 1024) {
    chats.pop();
    str = JSON.stringify(chats);
  }
  return chats;
}
const median = samples => [...samples].sort((a, b) => a - b)[Math.floor(samples.length / 2)];
const results = [];
for (const chars of [40_000, 55_000]) {
  const chats = Array.from({ length: 200 }, (_, i) => ({
    id: String(i), updatedAt: 200 - i,
    messages: [{ role: "assistant", text: "x".repeat(chars) }],
  }));
  const measurements = {};
  const expected = baseline([...chats]).map(c => c.id);
  for (const [name, prune] of Object.entries({ baseline, current })) {
    const samples = [];
    for (let run = 0; run < 6; run++) {
      const input = [...chats];
      const start = performance.now();
      const retained = prune(input);
      const ms = performance.now() - start;
      assert.deepEqual(retained.map(c => c.id), expected);
      if (run > 0) samples.push(ms); // one warm-up, then five samples
    }
    measurements[name] = +median(samples).toFixed(2);
  }
  results.push({ chats: chats.length, archiveBytes: new Blob([JSON.stringify(chats)]).size,
    retained: expected.length, runs: 5, medianMs: measurements });
}
console.log(JSON.stringify({ node: process.version, measurement: "Synthetic pruning; no model/network/browser timing", results }, null, 2));
