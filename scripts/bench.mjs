// Speed and memory benchmark for the helper. Run after `npm run build`: node scripts/bench.mjs [path-to.pdf]
// Without a PDF it generates a 550-page book (~70 MB) with numbered sections.
import { spawn } from "node:child_process";
import { mkdtemp, readFile, writeFile, stat } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const work = await mkdtemp(join(tmpdir(), "aisp-bench-"));
process.env.LOCALAPPDATA = work; // isolated doc cache
const ms = t => `${(performance.now() - t).toFixed(0)} ms`;
const mb = n => `${(n / 1024 / 1024).toFixed(0)} MB`;

async function makeBook(path) {
  const { PDFDocument, StandardFonts, PDFName, PDFString } = await import("pdf-lib");
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.TimesRoman);
  const words = "policy value reward state action agent learning return episode model gradient".split(" ");
  const pages = [];
  for (let p = 0; p < 550; p++) {
    const page = doc.addPage([612, 792]);
    pages.push(page);
    const ch = Math.floor(p / 50) + 1, sec = Math.floor((p % 50) / 10) + 1;
    if (p % 10 === 0) page.drawText(`${ch}.${sec} Section ${ch}.${sec} about ${words[p % words.length]}`, { x: 50, y: 740, size: 14, font });
    for (let line = 0; line < 45; line++) {
      const text = Array.from({ length: 14 }, (_, i) => words[(p * 7 + line * 3 + i) % words.length]).join(" ");
      page.drawText(text, { x: 50, y: 710 - line * 15, size: 10, font });
    }
  }
  // Pad to a realistic file size: big books carry images; hashing and reading cost scales with bytes.
  await doc.attach((await import("node:crypto")).randomBytes(65 * 1024 * 1024), "figures.bin", { mimeType: "application/octet-stream" });
  const ctx = doc.context, outlineRef = ctx.nextRef(), refs = [];
  for (let ch = 1; ch <= 11; ch++) refs.push({ ref: ctx.nextRef(), ch });
  refs.forEach(({ ref, ch }, i) => ctx.assign(ref, ctx.obj({
    Title: PDFString.of(`${ch} Chapter ${ch}`), Parent: outlineRef,
    Dest: ctx.obj([pages[(ch - 1) * 50].ref, PDFName.of("Fit")]),
    ...(i > 0 ? { Prev: refs[i - 1].ref } : {}), ...(i < refs.length - 1 ? { Next: refs[i + 1].ref } : {}),
  })));
  ctx.assign(outlineRef, ctx.obj({ Type: "Outlines", First: refs[0].ref, Last: refs.at(-1).ref, Count: refs.length }));
  doc.catalog.set(PDFName.of("Outlines"), outlineRef);
  await writeFile(path, await doc.save({ useObjectStreams: false }));
}

const pdfPath = process.argv[2] ?? join(tmpdir(), "aisp-bench-book.pdf");
if (!existsSync(pdfPath)) { const t = performance.now(); await makeBook(pdfPath); console.log(`generated test book: ${ms(t)}`); }
console.log(`PDF: ${pdfPath} (${mb((await stat(pdfPath)).size)})`);

// 1. Helper process: start-up to hello_ack, and resident memory.
function frame(msg) { const b = Buffer.from(JSON.stringify(msg)); const h = Buffer.alloc(4); h.writeUInt32LE(b.length); return Buffer.concat([h, b]); }
{
  const t = performance.now();
  const child = spawn(process.execPath, [join(root, "dist/helper/src/index.js")], { env: process.env, stdio: ["pipe", "pipe", "inherit"] });
  await new Promise(resolve => { child.stdout.once("data", resolve); child.stdin.write(frame({ type: "hello", version: 1 })); });
  console.log(`helper start to hello_ack: ${ms(t)}`);
  const status = await readFile(`/proc/${child.pid}/status`, "utf8").catch(() => "");
  const rss = status.match(/VmRSS:\s+(\d+)/)?.[1];
  if (rss) console.log(`helper idle memory: ${mb(Number(rss) * 1024)}`);
  child.stdin.end();
  await new Promise(resolve => child.once("close", resolve));
}

// 2. Document pipeline as a prompt sees it: read file, hash + convert (cold) or hash + load (warm), build context.
const { getOrConvertDocument } = await import(join(root, "dist/helper/src/docs/cache.js"));
const { DocumentEngine } = await import(join(root, "dist/helper/src/docs/engine.js"));
const { buildDocumentContext } = await import(join(root, "dist/helper/src/docs/context.js"));
let t = performance.now();
let bytes = await readFile(pdfPath);
console.log(`read PDF: ${ms(t)}`);
t = performance.now();
const cold = await getOrConvertDocument(bytes, "Bench book");
console.log(`first open (convert + cache): ${ms(t)}  pages=${cold.metadata.pages} markdown=${mb(cold.markdown.length)}`);
console.log(`heap after convert: ${mb(process.memoryUsage().heapUsed)}  rss: ${mb(process.memoryUsage().rss)}`);
// Let freed worker/pdfjs memory return to the OS before sampling (run with --expose-gc for a forced collection).
await new Promise(resolve => setTimeout(resolve, 3000));
global.gc?.();
console.log(`rss 3 s after convert${global.gc ? " (after gc)" : ""}: ${mb(process.memoryUsage().rss)}`);
t = performance.now();
bytes = await readFile(pdfPath);
const warm = await getOrConvertDocument(bytes, "Bench book");
console.log(`reopen, cached (read + hash + load): ${ms(t)}  cacheHit=${warm.cacheHit}`);
const engine = new DocumentEngine();
const doc = await engine.get(warm.metadata.docId);
for (const q of ["summarize 7.1", "what is on pages 120-125?", "explain the main idea"]) {
  t = performance.now();
  const blocks = buildDocumentContext(doc, q);
  const chars = blocks.reduce((n, b) => n + (b.resource?.text?.length ?? b.text?.length ?? 0), 0);
  console.log(`context for "${q}": ${ms(t)}  ${chars} chars`);
}
t = performance.now();
await engine.search(warm.metadata.docId, "policy gradient");
console.log(`first doc_search (builds index): ${ms(t)}`);
t = performance.now();
await engine.search(warm.metadata.docId, "reward episode");
console.log(`next doc_search: ${ms(t)}`);

// 3. Real Claude adapter: process launch + ACP initialize (no sign-in needed for this step).
{
  const { Adapter } = await import(join(root, "dist/helper/src/acp.js"));
  const hooks = { update() {}, permission: async () => ({ outcome: { outcome: "cancelled" } }), url() {}, dead() {} };
  t = performance.now();
  try {
    const adapter = await Adapter.launch("claude", hooks, new AbortController().signal);
    console.log(`claude adapter launch + initialize: ${ms(t)}`);
    adapter.close(); await adapter.stopped;
  } catch (error) { console.log(`claude adapter launch failed: ${error.message}`); }
}
