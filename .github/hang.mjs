// Temporary: repeats PDF page rendering on Windows to find a rare hang.
import { Worker } from "node:worker_threads";
import { spawnSync } from "node:child_process";
const o = ["<</Type/Catalog/Pages 2 0 R>>", "<</Type/Pages/Kids[3 0 R 4 0 R]/Count 2>>", ...[0, 0].map(() => "<</Type/Page/Parent 2 0 R/MediaBox[0 0 612 792]/Contents 5 0 R/Resources<</Font<</F 6 0 R>>>>>>"), "<</Length 44>>stream\nBT /F 24 Tf 72 700 Td (x = sin y dy) Tj ET\n\nendstream", "<</Type/Font/Subtype/Type1/BaseFont/Times-Roman>>"];
let s = "%PDF-1.4\n"; const x = [];
o.forEach((b, i) => { x.push(s.length); s += `${i + 1} 0 obj${b}endobj\n`; });
const p = s.length;
s += `xref\n0 7\n0000000000 65535 f \n${x.map(n => String(n).padStart(10, "0") + " 00000 n \n").join("")}trailer<</Size 7/Root 1 0 R>>\nstartxref\n${p}\n%%EOF`;
const url = new URL("../dist/helper/src/docs/render-worker.js", import.meta.url);
const one = () => new Promise(done => {
  const bytes = new Uint8Array(Buffer.from(s)), t0 = Date.now();
  const w = new Worker(url, { workerData: { bytes, pages: [1, 2], longEdge: 1500, quality: 80 } });
  let online = 0, msg = 0;
  const t = setTimeout(async () => { const k = `HANG online=${online} message=${msg}`; const r = await Promise.race([w.terminate().then(() => "terminated"), new Promise(f => setTimeout(f, 5000, "terminate stuck"))]); done(`${k} ${r}`); }, 15000);
  w.on("online", () => { online = Date.now() - t0; }); w.on("message", () => { msg = Date.now() - t0; });
  w.on("error", e => { clearTimeout(t); done("error " + e.message); });
  w.on("exit", c => { clearTimeout(t); done(msg ? "ok" : "exit " + c); });
});
if (process.argv[2] === "child") { console.log(await one()); process.exit(); }
// Fresh processes, as in the helper: the first render loads the native library.
const n = {}, end = Date.now() + (+process.env.MS || 240000);
while (Date.now() < end) {
  const r = spawnSync(process.execPath, [process.argv[1], "child"], { encoding: "utf8", timeout: 40000 });
  const k = r.stdout?.trim() || `no output, status ${r.status} signal ${r.signal} ${r.stderr?.slice(-300)}`;
  n[k] = (n[k] ?? 0) + 1;
}
console.log("RENDER", JSON.stringify(n));
