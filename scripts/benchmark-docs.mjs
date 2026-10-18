// Run after npm run build. Fresh child processes isolate import costs and retained caches.
import { spawnSync } from "node:child_process";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const engineIndex = process.argv.indexOf("--engine");
const enginePath = resolve(root, engineIndex >= 0 ? process.argv[engineIndex + 1] : "dist/helper/src/docs/engine.js");
const mode = process.argv[2];

if (mode === "--probe") {
  const before = performance.now();
  await import(pathToFileURL(enginePath).href);
  global.gc?.();
  console.log(JSON.stringify({ importMs: performance.now() - before, rssMiB: process.memoryUsage().rss / 1048576, heapMiB: process.memoryUsage().heapUsed / 1048576 }));
} else if (mode === "--cache") {
  const dir = process.argv[3];
  process.env.LOCALAPPDATA = dir;
  const { DocumentEngine } = await import(pathToFileURL(enginePath).href);
  const engine = new DocumentEngine();
  global.gc?.();
  const initial = process.memoryUsage();
  const before = performance.now();
  for (let i = 0; i < 24; i++) await engine.get(i.toString(16).padStart(64, "0"));
  global.gc?.();
  const retained = process.memoryUsage();
  const warmBefore = performance.now();
  for (let i = 0; i < 1000; i++) await engine.get((23).toString(16).padStart(64, "0"));
  console.log(JSON.stringify({ load24Ms: warmBefore - before, warmReadMs: (performance.now() - warmBefore) / 1000, heapGrowthMiB: (retained.heapUsed - initial.heapUsed) / 1048576, rssGrowthMiB: (retained.rss - initial.rss) / 1048576 }));
} else if (mode === "--convert") {
  const bytes = new Uint8Array(await readFile(process.argv[3]));
  const before = performance.now();
  const { convertPdfToMarkdown } = await import(pathToFileURL(join(dirname(enginePath), "converter.js")).href);
  const result = await convertPdfToMarkdown(bytes, "Benchmark");
  global.gc?.();
  console.log(JSON.stringify({ coldConvertMs: performance.now() - before, pages: result.metadata.pages, chars: result.markdown.length, heapMiB: process.memoryUsage().heapUsed / 1048576 }));
} else {
  const output = process.argv[process.argv.indexOf("--json") + 1];
  const samplesIndex = process.argv.indexOf("--samples");
  const samples = samplesIndex >= 0 ? Number(process.argv[samplesIndex + 1]) : 5;
  if (!Number.isInteger(samples) || samples < 1 || samples > 30) throw new Error("--samples must be an integer from 1 to 30");
  const dir = await mkdtemp(join(tmpdir(), "side-panel-docs-bench-"));
  try {
    const cacheDir = join(dir, "ai-side-panel", "docs");
    await mkdir(cacheDir, { recursive: true });
    for (let i = 0; i < 24; i++) {
      const docId = i.toString(16).padStart(64, "0");
      await writeFile(join(cacheDir, `${docId}.md`), `<!-- p. 1 -->\nDocument ${i}\n` + "sample document body ".repeat(50000));
      await writeFile(join(cacheDir, `${docId}.json`), JSON.stringify({ docId, title: `Document ${i}`, pages: 1, pageOffsets: [0], outline: [] }));
    }
    const { PDFDocument } = await import("pdf-lib");
    const pdf = await PDFDocument.create();
    for (let p = 0; p < 50; p++) {
      const page = pdf.addPage([800, 800]);
      for (let line = 0; line < 30; line++) page.drawText(`Page ${p + 1} line ${line}: sample document performance text for reading and searching.`, { x: 40, y: 760 - line * 24, size: 10 });
    }
    const pdfPath = join(dir, "fixture.pdf");
    await writeFile(pdfPath, await pdf.save());
    const measure = (probe, arg) => {
      const child = spawnSync(process.execPath, ["--expose-gc", fileURLToPath(import.meta.url), probe, ...(arg ? [arg] : []), "--engine", enginePath], { cwd: root, encoding: "utf8", windowsHide: true });
      if (child.status !== 0) throw new Error(child.stderr || child.stdout || `Probe exited ${child.status}`);
      return JSON.parse(child.stdout.trim().split(/\r?\n/).at(-1));
    };
    const summarize = rows => Object.fromEntries(Object.keys(rows[0]).map(key => {
      const sorted = rows.map(row => row[key]).sort((a, b) => a - b);
      return [key, { median: sorted[Math.floor(sorted.length / 2)], min: sorted[0], max: sorted.at(-1) }];
    }));
    const imports = [], cache = [], conversion = [];
    for (let i = 0; i < samples; i++) {
      imports.push(measure("--probe"));
      cache.push(measure("--cache", dir));
      conversion.push(measure("--convert", pdfPath));
    }
    const report = { node: process.version, enginePath, samples, fixture: "24 cached documents of ~1M characters; 50-page PDF with 30 lines/page", import: summarize(imports), cache: summarize(cache), conversion: summarize(conversion), raw: { imports, cache, conversion } };
    if (process.argv.includes("--json")) await writeFile(resolve(root, output), JSON.stringify(report, null, 2) + "\n");
    console.log(JSON.stringify(report, null, 2));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
