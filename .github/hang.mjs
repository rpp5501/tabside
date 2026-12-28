// Temporary: marks each step of drawing PDF pages in the built files, so a hang shows where it stopped.
import { readFileSync, writeFileSync } from "node:fs";
const log = s => `(await import("node:fs")).writeSync(2, "@@ ${s} " + Date.now() % 1e6 + "\\n");`;
const edit = (file, pairs) => { let s = readFileSync(file, "utf8"); for (const [a, b] of pairs) { if (!s.includes(a)) throw new Error(`${file}: ${a}`); s = s.replace(a, () => b); } writeFileSync(file, s); };
const w = "dist/helper/src/docs/render-worker.js";
edit(w, [
  ["const pdfjsLib = await import", log("worker started") + "\nconst pdfjsLib = await import"],
  ["const task =", log("pdfjs loaded") + "\nconst task ="],
  ["const doc = await task.promise;", "const doc = await task.promise;" + log("document open")],
  ["const base = page", log("page open") + "const base = page"],
  ["await page.render(", log("canvas made") + "await page.render("],
  ["out.push(", log("page drawn") + "out.push("],
  ["page.cleanup();", log("jpeg made") + "page.cleanup();"],
  ["parentPort.postMessage(out);", log("closed") + "parentPort.postMessage(out);"],
]);
edit("dist/helper/src/docs/render.js", [
  ['import { join } from "node:path";', 'import { join } from "node:path"; import { writeSync } from "node:fs"; const mark = s => writeSync(2, "@@ main: " + s + " " + Date.now() % 1e6 + "\\n");'],
  ["let result, failure;", 'let result, failure; mark("worker created"); for (const e of ["online", "message", "error", "exit"]) worker.once(e, () => mark(e));'],
]);
