import { performance } from "node:perf_hooks";
import { createDocument } from "./dom-harness.js";
import { renderMarkdown } from "../markdown.js";

globalThis.document = createDocument();
const block = "## Results\n\nA **formatted** paragraph with a [safe link](https://example.com) and `code`.\n\n- First item\n- Second item\n\n```js\nconst value = 1;\n```\n\n";
const text = block.repeat(100);
const step = 60;
function run(incremental) {
  const target = document.createElement("div");
  const progress = {};
  let offset = 0, nodes = 0, parsedChars = 0;
  document.resetAllocations();
  const start = performance.now();
  for (let end = step; end < text.length + step; end += step) {
    const raw = text.slice(0, end);
    const suffix = incremental ? raw.slice(offset) : raw;
    parsedChars += suffix.length;
    const fragment = renderMarkdown(suffix, undefined, incremental ? progress : undefined);
    if (incremental) {
      while (target.childNodes.length > nodes) target.childNodes[nodes].remove();
      target.append(fragment);
      offset += progress.stableLength ?? 0;
      nodes += progress.stableNodes ?? 0;
    } else target.replaceChildren(fragment);
  }
  return { ms: +(performance.now() - start).toFixed(2), parsedChars, allocatedNodes: document.allocations };
}
run(false);
const results = [false, true].map(incremental => {
  const runs = Array.from({ length: 5 }, () => run(incremental));
  runs.sort((a, b) => a.ms - b.ms);
  return { mode: incremental ? "incremental" : "full", median: runs[2] };
});
console.log(JSON.stringify({ textChars: text.length, deltaChars: step, runs: 5, results }, null, 2));
