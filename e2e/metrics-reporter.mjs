// Playwright reporter: prints every metric() the tests recorded as tables at the end of the run.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const file = join(dirname(fileURLToPath(import.meta.url)), `.tmp/metrics-${process.pid}.jsonl`);
export default class MetricsReporter {
  constructor() { process.env.AISP_E2E_METRICS_FILE = file; }
  onBegin() { mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, ""); }
  onEnd() {
    if (!existsSync(file)) return;
    const rows = readFileSync(file, "utf8").split("\n").filter(Boolean).map(l => JSON.parse(l));
    const groups = Map.groupBy(rows, r => r.group);
    for (const [group, items] of groups) {
      console.log(`\n== ${group} ==`);
      const w = Math.max(...items.map(r => r.name.length));
      for (const r of items) console.log(`  ${r.name.padEnd(w)}  ${String(r.value).padStart(8)} ${r.unit}`);
    }
  }
  printsToStdio() { return false; }
}
