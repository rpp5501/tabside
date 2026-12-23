// Real answer times from the helper's timing log, per AI: `npm run speed`, or `npm run speed -- 2026-12-24` to compare before and from that day.
import { readFileSync } from "node:fs";
import { join } from "node:path";

const [since = ""] = process.argv.slice(2);
if (since && !/^\d{4}-\d\d-\d\d$/.test(since)) throw new Error("Give the day as YYYY-MM-DD.");
const read = (path) => { try { return readFileSync(path, "utf8"); } catch (e) { if (e.code === "ENOENT") return ""; throw e; } };
const log = join(process.env.LOCALAPPDATA ?? "", "ai-side-panel", "timing.log");

const KINDS = { "first words": "first words", "turn done": "whole answer", "session/new": "new chat", "wake suspended session": "wake old chat" };
const rows = new Map(), started = {};
function add(ai, step, ms, period) {
  const key = [ai, step, period].join("|");
  if (!rows.has(key)) rows.set(key, []);
  rows.get(key).push(ms);
}
for (const line of (read(`${log}.old`) + read(log)).split("\n")) {
  const m = /^(\S+)Z (\w+) (first words|turn done|session\/new|wake suspended session) (\d+)ms/.exec(line);
  if (!m) continue;
  const [, time, ai, kind, ms] = m;
  const period = since && (time >= since ? `from ${since}` : `before ${since}`);
  if (kind === "first words") { started[ai] = Number(ms); continue; } // counted when the answer finishes: failed ones look very fast
  if (kind === "turn done" && started[ai] !== undefined) { add(ai, KINDS["first words"], started[ai], period); delete started[ai]; }
  add(ai, KINDS[kind], Number(ms), period);
}
const at = (sorted, q) => `${(sorted[Math.ceil(q * sorted.length) - 1] / 1000).toFixed(1)} s`;
console.table([...rows].sort(([a], [b]) => a < b ? -1 : 1).map(([key, ms]) => {
  const [ai, step, period] = key.split("|");
  ms.sort((a, b) => a - b);
  return { ai, step, ...(period && { period }), count: ms.length, median: at(ms, 0.5), "slowest 10%": at(ms, 0.9) };
}));
