// Feature 31: PDF parity with Chrome's built-in Gemini. Local file:// PDFs (odd paths, with/without "Allow access to file URLs"),
// http/redirected PDFs, 300 pages, page labels, scroll position, scanned/encrypted/corrupt files, two PDFs at once,
// PDF <-> HTML tab switches and cache reuse. Fixtures are generated with pdf-lib into e2e/fixtures-31/.
import { createHash, randomBytes } from "node:crypto";
import { createServer, type Server } from "node:http";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { deflateSync, crc32 } from "node:zlib";
import { PDFDocument, PDFName, PDFString, StandardFonts } from "pdf-lib";
import { test, expect, metric, rssMb, sleep, ROOT, type Ext, type Panel } from "../fixtures";

const HERE = dirname(fileURLToPath(import.meta.url));
const FX = resolve(HERE, "../fixtures-31");
const OUT = resolve(ROOT, "work/out-pdf");

// ---------------------------------------------------------------- PDF generators
interface PdfSpec { pages: string[][]; size?: number; labels?: unknown; outline?: [title: string, page: number][]; }
async function makePdf({ pages, size = 12, labels, outline }: PdfSpec): Promise<Buffer> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const made = pages.map(lines => {
    const page = doc.addPage([800, 600]);
    lines.forEach((t, i) => page.drawText(t, { x: 40, y: 540 - i * (size + 4) * (size > 30 ? 1.4 : 1), size, font }));
    return page;
  });
  const c = doc.context;
  if (labels) doc.catalog.set(PDFName.of("PageLabels"), c.obj(labels as any));
  if (outline?.length) {
    const root = c.nextRef(), refs = outline.map(() => c.nextRef());
    outline.forEach(([title, p], i) => c.assign(refs[i], c.obj({ Title: PDFString.of(title), Parent: root, Dest: c.obj([made[p - 1].ref, PDFName.of("Fit")]), ...(i > 0 ? { Prev: refs[i - 1] } : {}), ...(i < refs.length - 1 ? { Next: refs[i + 1] } : {}) })));
    c.assign(root, c.obj({ Type: PDFName.of("Outlines"), First: refs[0], Last: refs.at(-1)!, Count: refs.length }));
    doc.catalog.set(PDFName.of("Outlines"), root);
  }
  return Buffer.from(await doc.save());
}
/** Pages "<name> page N" with a unique marker per page: MARK<name>-<N>. */
/** Digits as letters: a line that differs from its neighbours only in digits is a running header to the converter and gets stripped. */
const letters = (n: number) => String(n).replace(/[0-9]/g, d => "abcdefghij"[+d]);
const simple = (name: string, n: number): string[][] => Array.from({ length: n }, (_, i) => [`Document ${name}, physical page ${i + 1}.`, `Unique marker MARK${name}-${i + 1} appears only on this page.`, "Some filler sentence so the page has a text layer."]);

function raw(objs: (string | Buffer)[], trailer: string): Buffer {
  const chunks: Buffer[] = [Buffer.from("%PDF-1.4\n")], offs: number[] = [];
  let pos = chunks[0].length;
  objs.forEach((o, i) => { offs.push(pos); const b = Buffer.concat([Buffer.from(`${i + 1} 0 obj\n`), Buffer.from(o), Buffer.from("\nendobj\n")]); chunks.push(b); pos += b.length; });
  chunks.push(Buffer.from(`xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offs.map(o => `${String(o).padStart(10, "0")} 00000 n \n`).join("")}trailer\n<< /Size ${objs.length + 1} ${trailer} >>\nstartxref\n${pos}\n%%EOF\n`));
  return Buffer.concat(chunks);
}
const stream = (data: Buffer) => Buffer.concat([Buffer.from(`<< /Length ${data.length} >>\nstream\n`), data, Buffer.from("\nendstream")]);
function rc4(key: Buffer, data: Buffer): Buffer {
  const s = Array.from({ length: 256 }, (_, i) => i); let j = 0;
  for (let i = 0; i < 256; i++) { j = (j + s[i] + key[i % key.length]) & 255; [s[i], s[j]] = [s[j], s[i]]; }
  const out = Buffer.alloc(data.length); let a = 0, b = 0;
  for (let k = 0; k < data.length; k++) { a = (a + 1) & 255; b = (b + s[a]) & 255; [s[a], s[b]] = [s[b], s[a]]; out[k] = data[k] ^ s[(s[a] + s[b]) & 255]; }
  return out;
}
const md5 = (...b: Buffer[]) => createHash("md5").update(Buffer.concat(b)).digest();
/** One-page PDF with the standard security handler (RC4 40 bit, R2). userPw "" opens without a prompt, anything else needs the password. */
function encryptedPdf(userPw: string, secret: string): Buffer {
  const PAD = Buffer.from("28BF4E5E4E758A4164004E56FFFA01082E2E00B6D0683E802F0CA9FE6453697A", "hex");
  const pad = (s: string) => Buffer.concat([Buffer.from(s, "latin1"), PAD]).subarray(0, 32);
  const id = randomBytes(16), P = Buffer.alloc(4); P.writeInt32LE(-4);
  const O = rc4(md5(pad("owner-secret")).subarray(0, 5), pad(userPw));
  const key = md5(pad(userPw), O, P, id).subarray(0, 5);
  const U = rc4(key, PAD);
  const content = rc4(md5(key, Buffer.from([4, 0, 0, 0, 0])).subarray(0, 10), Buffer.from(`BT /F1 24 Tf 50 300 Td (${secret}) Tj ET`));
  return raw([
    "<< /Type /Catalog /Pages 2 0 R >>", "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 400] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
    stream(content), "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    `<< /Filter /Standard /V 1 /R 2 /O <${O.toString("hex")}> /U <${U.toString("hex")}> /P -4 >>`,
  ], `/Root 1 0 R /Encrypt 6 0 R /ID [<${id.toString("hex")}> <${id.toString("hex")}>]`);
}
function png(w: number, h: number): Buffer {
  const rows = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const o = y * (w * 3 + 1) + 1 + x * 3; rows[o] = (x * 255 / w) | 0; rows[o + 1] = (y * 255 / h) | 0; rows[o + 2] = ((x ^ y) & 1) * 255; }
  const chunk = (type: string, data: Buffer) => { const t = Buffer.concat([Buffer.from(type), data]), len = Buffer.alloc(4), crc = Buffer.alloc(4); len.writeUInt32BE(data.length); crc.writeUInt32BE(crc32(t)); return Buffer.concat([len, t, crc]); };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(rows)), chunk("IEND", Buffer.alloc(0))]);
}
async function scannedPdf(pages = 2): Promise<Buffer> {
  const doc = await PDFDocument.create(), img = await doc.embedPng(png(240, 160));
  for (let i = 0; i < pages; i++) doc.addPage([800, 600]).drawImage(img, { x: 40, y: 40, width: 720, height: 480 });
  return Buffer.from(await doc.save());
}

async function mixedPdf(): Promise<Buffer> {
  const doc = await PDFDocument.create(), font = await doc.embedFont(StandardFonts.Helvetica), img = await doc.embedPng(png(240, 160));
  const text = (n: number) => { const pg = doc.addPage([800, 600]); ["Mixed document, a page with real text.", `Marker MARKMIX-${n} sits on this page.`, "A few more words so the text layer is clearly present on it."].forEach((t, i) => pg.drawText(t, { x: 40, y: 540 - i * 18, size: 12, font })); };
  text(1); doc.addPage([800, 600]).drawImage(img, { x: 40, y: 40, width: 720, height: 480 }); text(3);
  return Buffer.from(await doc.save());
}

// ---------------------------------------------------------------- fixtures: files on disk + a tiny http server
const files = new Map<string, Buffer>(); // name -> bytes, served at /files/<name> and written to FX
const dl = new Map<string, Buffer>();    // /dl?id=<key>, no .pdf in the URL
let server: Server, origin = "";
const hits: string[] = [];
const LOCAL = {
  spaces: join(FX, "dir with spaces", "my report.pdf"),
  special: join(FX, "odd #1 & co", "a#b & c%41 +d;e.pdf"),
  unicode: join(FX, "ünï-日本語", "résumé ファイル.pdf"),
};

test.beforeAll(async () => {
  mkdirSync(OUT, { recursive: true });
  const put = (name: string, b: Buffer) => { files.set(name, b); mkdirSync(FX, { recursive: true }); writeFileSync(join(FX, name), b); };
  put("doc.pdf", await makePdf({ pages: simple("A", 4) }));
  put("docB.pdf", await makePdf({ pages: simple("B", 4) }));
  put("labels.pdf", await makePdf({ pages: simple("L", 8), labels: { Nums: [0, { S: "r" }, 3, { S: "D" }] } }));
  put("scroll.pdf", await makePdf({ pages: Array.from({ length: 12 }, (_, i) => [`PAGE ${i + 1}`, `MARKS-${i + 1}`]), size: 90 }));
  put("scan.pdf", await scannedPdf());
  put("enc-open.pdf", encryptedPdf("", "ZEBRA-ENC-OPEN"));
  put("enc-pw.pdf", encryptedPdf("hunter2", "ZEBRA-ENC-PW"));
  const good = await makePdf({ pages: simple("T", 6) });
  put("corrupt-garbage.pdf", Buffer.from("%PDF-1.4\nthis is not a pdf at all\n".repeat(20)));
  put("corrupt-truncated.pdf", good.subarray(0, Math.floor(good.length / 2)));
  put("corrupt-empty.pdf", Buffer.alloc(0));
  // 300 pages, a "Chapter k" heading every 20 pages (every 10 would be 10% of the pages: see the dense-chapters test), no outline: the fallback heading detection has to cope.
  put("big300.pdf", await makePdf({ pages: Array.from({ length: 300 }, (_, i) => [
    ...(i % 20 === 0 ? [`Chapter ${i / 20 + 1}`] : []), `Running text of physical page ${i + 1}; marker MARKBIG-${i + 1}. Code ${letters(i + 1)}.`,
    ...Array.from({ length: 24 }, (_, l) => `Line ${l} of page ${i + 1}: the quick brown fox jumps over the lazy dog, again and again and again.`)]) }));
  const bigPages = (n: number) => Array.from({ length: n }, (_, i) => [...(i % 20 === 0 ? [`Chapter ${i / 20 + 1}`] : []), `Running text of physical page ${i + 1}; marker MARKBIG-${i + 1}. Code ${letters(i + 1)}.`,
    ...Array.from({ length: 24 }, (_, l) => `Line ${l} of page ${i + 1}: the quick brown fox jumps over the lazy dog, again and again and again.`)]);
  put("big300l.pdf", await makePdf({ pages: bigPages(300), labels: { Nums: [0, { S: "r" }, 10, { S: "D" }] } })); // i..x, then 1..290
  put("big120.pdf", await makePdf({ pages: bigPages(120) })); // ~270k chars: fits the 400k budget, so it goes whole
  put("scan10.pdf", await scannedPdf(10));
  put("mixed.pdf", await mixedPdf());
  put("garbled.pdf", await makePdf({ pages: [
    ["Garbled test document, page one is fine.", "Marker MARKG-1 and some ordinary sentences to read here today."],
    ["bcdfgh jklmnp qrstvw xzbcdf ghjklm npqrst vwxzbc dfghjk lmnpqr stvwxz bcdfgh jklmnp qrstvw xzbcdf", "bcdfgh jklmnp qrstvw xzbcdf ghjklm npqrst vwxzbc dfghjk lmnpqr stvwxz"],
    ["Page three is fine again.", "Marker MARKG-3 and some ordinary sentences to read here today."]] }));
  put("chapters.pdf", await makePdf({ pages: Array.from({ length: 60 }, (_, i) => [...(i % 5 === 0 ? [`Chapter ${i / 5 + 1}`] : []), `Body of page ${i + 1} marker MARKCH-${i + 1} code ${letters(i + 1)}.`, "Plain sentence one for the body of the page.", "Plain sentence two for the body of the page.", "Plain sentence three for the body of the page."]) }));
  put("hdr.pdf", await makePdf({ pages: Array.from({ length: 12 }, (_, i) => [`ACME Quarterly Report ${i + 1}`, `Body of page ${i + 1} with marker MARKH-${i + 1} and code ${letters(i + 1)}.`, "Plain sentence one for the body of the page.", "Plain sentence two for the body of the page.", `Confidential draft ${i + 1}`]) }));
  for (const [kind, path] of Object.entries(LOCAL)) { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, await makePdf({ pages: simple(kind.toUpperCase(), 3) })); }
  dl.set("1", files.get("doc.pdf")!);
  server = createServer((req, res) => {
    const u = new URL(req.url ?? "/", "http://x");
    hits.push(`${req.method} ${u.pathname}${u.search}`);
    const send = (body: Buffer, type = "application/pdf", extra: Record<string, string> = {}) => { res.writeHead(200, { "Content-Type": type, "Content-Length": body.length, ...extra }); res.end(req.method === "HEAD" ? undefined : body); };
    const redirect = (code: number, to: string) => { res.writeHead(code, { Location: to }); res.end(); };
    if (u.pathname.startsWith("/files/")) { const b = files.get(decodeURIComponent(u.pathname.slice(7))); return b ? send(b) : void res.writeHead(404).end(); }
    if (u.pathname === "/dl") { const b = dl.get(u.searchParams.get("id") ?? ""); return b ? send(b, "application/pdf", { "Content-Disposition": 'inline; filename="x.pdf"' }) : void res.writeHead(404).end(); }
    if (u.pathname === "/redir/chain") return redirect(302, "/redir/chain2");
    if (u.pathname === "/redir/chain2") return redirect(301, "/files/doc.pdf");
    if (u.pathname === "/redir/nox") return redirect(302, "/dl?id=1");
    if (u.pathname === "/redir/js") return send(Buffer.from("<title>go</title><script>location.replace('/files/doc.pdf')</script>"), "text/html");
    if (u.pathname === "/redir/meta") return send(Buffer.from("<title>go</title><meta http-equiv=refresh content='0;url=/dl?id=1'>"), "text/html");
    res.writeHead(404).end("nf");
  });
  await new Promise<void>(r => server.listen(0, "127.0.0.1", r));
  origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});
test.afterAll(async () => { server.closeAllConnections(); await new Promise<void>(r => server.close(() => r())); });

// The helper must never die: one launch, still alive, nothing fatal on stderr.
test.afterEach(async ({ ext }) => {
  if (!ext.nm("helper_launch").length) return; // the test failed before any panel opened
  // nm-tap is also preloaded into the extraction worker threads, which log the same pid again: count distinct pids.
  expect(new Set(ext.nm("helper_launch").map(r => r.msg.pid)).size, "helper was (re)started: it died during the test").toBe(1);
  expect(ext.helperPid(), "helper process is gone").toBeDefined();
  const err = existsSync(ext.helperStderr) ? readFileSync(ext.helperStderr, "utf8") : "";
  expect(err, "helper stderr").not.toMatch(/exited with code|0xC0000005|Segmentation|FATAL|uncaught|unhandled/i);
});

// ---------------------------------------------------------------- helpers
const resources = (ext: Ext) => ext.prompts().at(-1)!.blocks.filter((b: any) => b.type === "resource").map((b: any) => b.resource.text as string).join("\n");
const lastText = (ext: Ext) => ext.prompts().at(-1)!.text;
const images = (ext: Ext) => ext.prompts().at(-1)!.blocks.filter((b: any) => b.type === "image");
/** The viewer screenshot (an attachment, so after any rendered scanned pages). */
const lastImage = (ext: Ext) => images(ext).at(-1);
/** Text blocks right before an image block, e.g. "[p. 2]" for a rendered scanned page. */
const imageLabels = (ext: Ext) => { const bl = ext.prompts().at(-1)!.blocks; return bl.flatMap((b: any, i: number) => (b.type === "image" && bl[i - 1]?.type === "text" ? [bl[i - 1].text as string] : [])); };
const SENT_EARLIER = /was sent earlier in this chat/;
/** A textual statement of the user's current page (what Gemini in Chrome gets from the live viewer). */
const currentPageHint = (n?: number) => new RegExp(`(currently|user is|viewing|looking at)[^\\n]{0,30}(page|p\\.) ?${n ?? "\\d+"}\\b|current page[^\\n]{0,20}\\b${n ?? "\\d+"}\\b|#page=${n ?? "\\d+"}\\b`, "i");
const bannerText = async (p: Panel) => ((await p.banner.isVisible()) ? await p.banner.innerText() : "");
const everything = async (p: Panel) => `${await bannerText(p)}\n${await p.messages.innerText()}`;
const fetchResults = (ext: Ext) => ext.nm("tool_result", "in").filter(r => r.msg.ok !== undefined && ext.nm("tool_call", "out").some(c => c.msg.callId === r.msg.callId && c.msg.tool === "fetch_document"));
const fetchCalls = (ext: Ext) => ext.nm("tool_call", "out").filter(r => r.msg.tool === "fetch_document");
const getCount = (since: number) => hits.slice(since).filter(h => h.startsWith("GET /files/") || h.startsWith("GET /dl")).length;

/** Opens a PDF whose final url differs from the requested one (redirects). */
async function openRedirected(ext: Ext, start: string, final: string) {
  const page = await ext.context.newPage();
  for (const blank of ext.context.pages()) if (blank !== page && blank.url() === "about:blank") await blank.close();
  await page.goto(start, { waitUntil: "commit" }).catch(() => {});
  await ext.until("redirected pdf tab url", async () => (await ext.sw.evaluate(() => chrome.tabs.query({}))).some((t: any) => t.url === final), 15_000);
  return page;
}
async function openWithPanel(ext: Ext, url: string, over?: any) {
  const pdf = over ?? await ext.openPdf(url);
  const panel = await ext.openPanel({ over: pdf });
  await panel.ready();
  await expect(panel.chips).toHaveCount(1);
  return { pdf, panel };
}
/**
 * Flips "Allow access to file URLs" through chrome://extensions. Playwright's --load-extension profile starts with it ON, and switching it
 * OFF reloads the extension, which Chromium then disables ("Turn on developer mode"): the OFF case cannot be driven from here.
 */
async function setFileUrls(ext: Ext, allowed: boolean): Promise<boolean> {
  const access = async () => { // a fresh extension page each time: a reload closes the old ones. Not options.html, which starts the helper
    const probe = await ext.context.newPage();
    try { await probe.goto(ext.url("share.html")); return await probe.evaluate(() => chrome.extension.isAllowedFileSchemeAccess()); } catch { return undefined; } finally { await probe.close().catch(() => {}); }
  };
  const p = await ext.context.newPage();
  try {
    if ((await access()) === allowed) return true;
    await p.goto(`chrome://extensions/?id=${ext.id}`);
    await p.locator("#allow-on-file-urls").click({ timeout: 8_000 });
    await ext.until(`file access ${allowed}`, async () => (await access()) === allowed, 8_000);
    return true;
  } catch (e) { console.log(`[pdf31] could not toggle file access: ${String((e as Error).message).slice(0, 120)}`); return false; }
  finally { await p.close().catch(() => {}); }
}

// ================================================================ 1. local file:// with awkward paths
for (const [kind, path] of Object.entries(LOCAL)) {
  test(`file:// path with ${kind} characters: read from disk, page selected, citation link round-trips`, async ({ ext }) => {
    const url = pathToFileURL(path).href;
    const { pdf, panel } = await openWithPanel(ext, url);
    const name = kind.toUpperCase();
    const q = await panel.askTimed("what does page 2 say? #cite");
    metric("pdf31", `file ${kind} path: first question -> answer`, q.done);
    const f = fetchResults(ext)[0].msg;
    expect(f.ok, JSON.stringify(f)).toBe(true);
    expect(f.result.filePath).toBe(fileURLToPath(url));
    expect(resources(ext)).toContain(`MARK${name}-2`); // small documents are now sent whole on the first question
    expect(resources(ext)).toContain(`MARK${name}-3`);
    await expect(panel.page.locator(".doc-ready-chip")).toHaveText(/Converted: .* \(3 pages\)/);
    const cite = panel.assistant.last().locator("a.citation-link", { hasText: "[p. 3]" });
    await expect(cite).toHaveAttribute("data-url", `${url}#page=3`);
    await cite.dispatchEvent("click");
    await ext.until("pdf tab navigated to page 3", async () => (await ext.sw.evaluate(() => chrome.tabs.query({}))).some((t: any) => ext.shownUrl(t.url) === `${url}#page=3`));
    expect((await ext.sw.evaluate(() => chrome.tabs.query({}))).filter((t: any) => ext.shownUrl(t.url).startsWith(url))).toHaveLength(1);
    void pdf;
  });
}

// ================================================================ 2. "Allow access to file URLs"
test("file:// WITHOUT 'Allow access to file URLs': the user gets a clear, actionable message (or full function), never a silent gap", async ({ ext }) => {
  const url = pathToFileURL(LOCAL.spaces).href;
  test.setTimeout(90_000);
  if (!(await setFileUrls(ext, false))) {
    // The OFF state cannot be driven here (see setFileUrls), so check the one thing that matters statically: does any code look at it?
    const src = ["background.js", "panel.js", "tools.js"].map(f => readFileSync(join(ROOT, "extension", f), "utf8")).join(" ");
    expect(src, "nothing calls chrome.extension.isAllowedFileSchemeAccess(): without 'Allow access to file URLs' captureVisibleTab fails and panel.js:1650 swallows it").toMatch(/isAllowedFileSchemeAccess/);
    return;
  }
  const { panel } = await openWithPanel(ext, url);
  const q = await panel.askTimed("what is on this page?");
  metric("pdf31", "file:// without file access: first question -> answer", q.done);
  const docOk = resources(ext).includes("MARKSPACES") || lastText(ext).includes("physical page"); // text reached the model through the helper (disk read)
  const image = !!lastImage(ext);
  const msg = await everything(panel);
  console.log(`[pdf31] no-file-access: doc text reached model=${docOk}; viewer screenshot attached=${image}; panel text mentions file access=${/file URL|allow access/i.test(msg)}`);
  console.log(`[pdf31] no-file-access banner: ${JSON.stringify(await bannerText(panel))}`);
  expect(docOk || /file URL|allow access/i.test(msg), "document content missing and no explanation").toBe(true);
  // Gemini parity: the model knows where the user is in the PDF. Without file access captureVisibleTab throws and the catch in
  // captureActivePdfView swallows it (panel.js:1650), so nothing tells the user or the model that the current-page view is missing.
  expect(image || /file URL|allow access/i.test(msg), "no current-page screenshot AND no message telling the user to enable 'Allow access to file URLs'").toBe(true);
});

test("file:// WITH 'Allow access to file URLs': current-view screenshot is attached and the document is read", async ({ ext }) => {
  test.setTimeout(90_000);
  test.skip(!(await setFileUrls(ext, true)), "could not switch 'Allow access to file URLs' on through chrome://extensions");
  const url = pathToFileURL(LOCAL.spaces).href;
  const { panel } = await openWithPanel(ext, url);
  const q = await panel.askTimed("what is on this page?");
  metric("pdf31", "file:// with file access: first question -> answer", q.done);
  expect(lastText(ext)).toContain("screenshot of what the user currently sees");
  expect(lastImage(ext)).toBeTruthy();
  expect(resources(ext) + lastText(ext)).toMatch(/Document .*pages|MARKSPACES/);
});

// ================================================================ 3. http, cache reuse, redirects
test("http PDF: follow-ups, a new chat and a second tab of the same URL reuse the cache (no re-download)", async ({ ext }) => {
  const url = `${origin}/files/doc.pdf`;
  const { panel } = await openWithPanel(ext, url);
  const start = hits.length;
  const q1 = await panel.askTimed("what does page 1 say?");
  metric("pdf31", "http 4-page PDF: first question -> answer", q1.done);
  const afterQ1 = hits.length;
  expect(resources(ext)).toContain("MARKA-1");
  expect(resources(ext), "small PDF is sent whole on the first question").toContain("MARKA-4");
  const q2 = await panel.askTimed("and page 3?");
  metric("pdf31", "http 4-page PDF: second question -> answer", q2.done);
  expect(resources(ext), "second question in the same chat re-sent the document").toBe("");
  expect(lastText(ext)).toMatch(SENT_EARLIER);
  expect(resources(ext)).not.toContain("MARKA-3");
  await panel.askTimed("and page 4?");
  // A cheap freshness check (HEAD/validators) is allowed; re-downloading the body is not.
  expect(hits.slice(afterQ1).filter(h => h.startsWith("GET")), "follow-ups must not re-download the PDF body").toEqual([]);
  const results = fetchResults(ext).map(r => r.msg);
  expect(results.at(-1).result.cached).toBe(true);
  expect(results.at(-1).result.data).toBeUndefined();
  // New chat on the same URL: the helper still has it.
  await panel.press(panel.page.locator("#new-chat"));
  await panel.ready();
  await panel.askTimed("page 2 please");
  expect(resources(ext), "a new chat starts with the whole document again").toContain("MARKA-2");
  const gets = getCount(start);
  console.log(`[pdf31] GETs for the PDF over 4 questions + new chat: ${gets} (the viewer's own load counts as 1)`);
  expect(gets, "PDF downloaded again after the first question").toBeLessThanOrEqual(2);
  expect(hits.slice(afterQ1).filter(h => h.startsWith("GET"))).toEqual([]);
});

for (const [label, start, final, kind] of [
  ["301/302 chain to a .pdf url", "/redir/chain", "/files/doc.pdf", "http"],
  ["302 to an extension-less url served as application/pdf", "/redir/nox", "/dl?id=1", "http"],
  ["JS location.replace from an html page", "/redir/js", "/files/doc.pdf", "js"],
  ["meta refresh from an html page to an extension-less pdf", "/redir/meta", "/dl?id=1", "meta"],
] as const) {
  test(`PDF opened via redirect: ${label}`, async ({ ext }) => {
    const finalUrl = origin + final;
    const pdf = await openRedirected(ext, origin + start, finalUrl);
    const panel = await ext.openPanel({ over: pdf });
    await panel.ready();
    await expect(panel.chips).toHaveCount(1);
    const q = await panel.askTimed("what does page 2 say?");
    metric("pdf31", `redirect (${kind}) PDF: first question -> answer`, q.done);
    const fr = fetchResults(ext)[0].msg;
    expect(fr.ok, JSON.stringify(fr)).toBe(true);
    expect(fr.result.url).toBe(finalUrl);
    expect(resources(ext)).toContain("MARKA-2");
    expect(ext.nm("document_ready", "out")[0].msg.source).toBe(finalUrl);
  });
}

// A PDF that changes while the helper stays up (it lives 60 s past the last panel).
test("PDF changed at the same http URL after the first question: the second answer reflects the new file", async ({ ext }) => {
  files.set("mut.pdf", await makePdf({ pages: simple("M1", 2) }));
  const { pdf, panel } = await openWithPanel(ext, `${origin}/files/mut.pdf`);
  await panel.askTimed("what does page 1 say?");
  expect(resources(ext)).toContain("MARKM1-1");
  files.set("mut.pdf", await makePdf({ pages: simple("M2", 2) }));
  await pdf.reload({ waitUntil: "commit" }).catch(() => {});
  await panel.page.waitForTimeout(500);
  await panel.askTimed("what does page 1 say now?");
  expect.soft(resources(ext), "helper kept serving the old document (cache is keyed by URL only: docsByUrl in browser-mcp.ts)").toContain("MARKM2-1");
});
test("local PDF overwritten on disk between two questions: the second answer reflects the new file", async ({ ext }) => {
  const path = join(FX, "mut-local.pdf");
  writeFileSync(path, await makePdf({ pages: simple("D1", 2) }));
  const { panel } = await openWithPanel(ext, pathToFileURL(path).href);
  await panel.askTimed("what does page 1 say?");
  expect(resources(ext)).toContain("MARKD1-1");
  writeFileSync(path, await makePdf({ pages: simple("D2", 3) }));
  await panel.askTimed("what does page 1 say now?");
  expect(resources(ext)).toContain("MARKD2-1");
});

// ================================================================ 4. 300 pages
for (const kind of ["file", "http"] as const) {
  test(`300-page PDF via ${kind}: time to first answer, section/page selection, helper memory`, async ({ ext }) => {
    test.setTimeout(180_000);
    const url = kind === "file" ? pathToFileURL(join(FX, "big300.pdf")).href : `${origin}/files/big300.pdf`;
    const { panel } = await openWithPanel(ext, url);
    const pid = ext.helperPid()!, rss0 = rssMb(pid) ?? 0;
    let peak = rss0, sampling = true;
    const sampler = (async () => { while (sampling) { peak = Math.max(peak, rssMb(pid) ?? 0); await sleep(120); } })();
    // Worst case: set the text without an input event, so the panel's prewarm (which converts the tab while the user types) never runs.
    await panel.input.evaluate((el: HTMLTextAreaElement) => { el.value = "summarize page 150"; });
    await panel.arm();
    const t0 = Date.now();
    await panel.input.press("Enter");
    const marks = await panel.turnMarks(120_000);
    sampling = false; await sampler;
    const sent = ext.nm("prompt", "in")[0].t, ready = ext.nm("document_ready", "out")[0].t;
    metric("pdf31", `300 pages (${kind}): cold first question -> first text`, marks.firstText - t0);
    metric("pdf31", `300 pages (${kind}): cold first question -> done`, marks.done - t0);
    metric("pdf31", `300 pages (${kind}): prompt received -> document_ready (read + convert)`, ready - sent);
    metric("pdf31", `300 pages (${kind}): helper RSS peak during first conversion (idle ${rss0.toFixed(0)} MB)`, peak, "MB");
    console.log(`[pdf31] 300p ${kind} helper RSS ${rss0.toFixed(0)} -> peak ${peak.toFixed(0)} -> ${(rssMb(pid) ?? 0).toFixed(0)} MB; timing: ${ext.timing(/prompt prepared|turn done/).join(" | ")}`);
    expect(resources(ext)).toContain("MARKBIG-150");
    expect(resources(ext)).not.toContain("MARKBIG-149");
    await expect(panel.page.locator(".doc-ready-chip")).toHaveText(/\(300 pages\)/);
    const q2 = await panel.askTimed("summarize chapter 8", 60_000);
    metric("pdf31", `300 pages (${kind}): second question (chapter 8) -> done`, q2.done);
    expect(resources(ext)).toContain("MARKBIG-141"); // chapter 8 = pages 141-160
    expect(resources(ext)).toContain("MARKBIG-150");
    metric("pdf31", `300 pages (${kind}): context injected for chapter 8`, resources(ext).length, "chars");
    expect(resources(ext).length).toBeLessThanOrEqual(400_000);
    metric("pdf31", `300 pages (${kind}): helper RSS after 2 questions`, rssMb(ext.helperPid()!) ?? 0, "MB");
    const q3 = await panel.askTimed("what is this document about?", 60_000); // no reference: outline only
    expect(q3.text).toBeTruthy();
    expect(resources(ext)).toBe("");
    expect(lastText(ext)).toMatch(/300 pages/);
  });
}

// ================================================================ 5. page labels
test("page labels, small PDF (i, ii, iii, 1..5): sent whole with 'printed' markers so the model can map the toolbar number to a page", async ({ ext }) => {
  const { panel } = await openWithPanel(ext, `${origin}/files/labels.pdf`);
  await panel.askTimed("what is on page 1?");
  const r = resources(ext);
  expect(r).toContain("<!-- p. 4 (printed 1) -->");
  expect(r).toContain("<!-- p. 2 (printed ii) -->");
  expect(r).toContain("MARKL-4");
  await panel.askTimed("and page ii?");
  expect(lastText(ext)).toMatch(SENT_EARLIER);
});
test("page labels, large PDF (over the context budget): 'page 1' and 'page ii' resolve to the printed page, as the viewer's toolbar shows", async ({ ext }) => {
  const { panel } = await openWithPanel(ext, `${origin}/files/big300l.pdf`);
  await panel.askTimed("what is on page 1?", 60_000);
  console.log(`[pdf31] labels (large): "page 1" injected physical ${[...resources(ext).matchAll(/MARKBIG-([0-9]+)/g)].map(m => m[1]).join(",")}`);
  expect.soft(resources(ext), "'page 1' resolved to physical page 1 (printed 'i') instead of printed page 1 (= physical 11)").toContain("MARKBIG-11");
  await panel.askTimed("what is on page ii?", 60_000);
  console.log(`[pdf31] labels (large): "page ii" -> resources=${JSON.stringify(resources(ext).slice(0, 60))}`);
  expect.soft(resources(ext), "roman-numeral page references are not parsed (outline only is sent)").toContain("MARKBIG-2");
});

// ================================================================ 6. current page after scrolling
async function scrollTo(pdf: any, wheel: number) {
  await pdf.mouse.move(400, 350);
  await pdf.mouse.click(400, 350);
  await pdf.mouse.wheel(0, wheel);
  await pdf.waitForTimeout(800);
}
// known gap: Chrome's PDF viewer does not expose its scroll position, so the text context cannot name the current page after a scroll (only a #page=N fragment is read); the screenshot assertion still documents the gap.
test.fixme("'what's on this page?' after scrolling to page N: a viewer screenshot is attached and the toolbar shows the page", async ({ ext }) => {
  const url = `${origin}/files/scroll.pdf`;
  const { pdf, panel } = await openWithPanel(ext, url);
  await pdf.waitForTimeout(1500);
  await scrollTo(pdf, 5200);
  await pdf.bringToFront();
  const q = await panel.askTimed("what is on this page?");
  metric("pdf31", "scrolled PDF: 'what is on this page' -> done", q.done);
  const img = lastImage(ext);
  if (img) writeFileSync(join(OUT, "scroll-view.jpg"), Buffer.from(img.data, "base64"));
  console.log(`[pdf31] scroll: image attached=${!!img}${img ? ` (${Buffer.from(img.data, "base64").length} bytes, saved work/out-pdf/scroll-view.jpg)` : ""}; resources=${JSON.stringify(resources(ext).slice(0, 80))}`);
  expect(img, "no viewer screenshot attached").toBeTruthy();
  expect(lastText(ext)).toContain("toolbar shows the current page number");
  // The whole document is in the prompt now, but nothing in the text says which page the user is on: the model must read the toolbar off the picture.
  expect(resources(ext)).toContain("MARKS-11");
  expect.soft(`${lastText(ext)}\n${resources(ext)}`, "text context names no current page; relies on vision").toMatch(currentPageHint());
});

test.describe("provider without image input", () => {
test.use({ setup: { flags: { claude: "no-image", codex: "no-image", gemini: "no-image" }, config: {}, sync: {}, noHost: false, args: [] } });
// known gap: with a provider that takes no images there is no viewer screenshot either, and the scroll position is not available to extensions (only a #page=N fragment would name the page).
test.fixme("scrolled PDF with a provider that takes no images: the model has no way to know the current page", async ({ ext }) => {
  const { pdf, panel } = await openWithPanel(ext, `${origin}/files/scroll.pdf`);
  await pdf.waitForTimeout(1500);
  await scrollTo(pdf, 5200);
  await panel.askTimed("what is on this page?");
  expect(lastImage(ext)).toBeUndefined();
  expect(`${lastText(ext)}\n${resources(ext)}`, "no textual page hint for providers without vision (Gemini in Chrome answers from the live page)").toMatch(currentPageHint());
});
});

test("PDF opened at url#page=7: the fragment is used as the current-page hint", async ({ ext }) => {
  const { panel } = await openWithPanel(ext, `${origin}/files/scroll.pdf#page=7`);
  await panel.askTimed("what is on this page?");
  const text = `${lastText(ext)}\n${resources(ext)}`;
  console.log(`[pdf31] #page=7: doc source=${ext.nm("document_ready", "out")[0]?.msg.source}; hint in text=${currentPageHint(7).test(text)}`);
  expect(text, "url fragment #page=7 ignored").toMatch(currentPageHint(7));
});

// ================================================================ 7. scanned, encrypted, corrupt
test("scanned / image-only PDF: pages are rendered as images with [p. N] labels, and the note says what was attached", async ({ ext }) => {
  const { panel } = await openWithPanel(ext, `${origin}/files/scan.pdf`);
  const q = await panel.askTimed("what does this document say?");
  metric("pdf31", "scanned 2-page PDF: question -> done", q.done);
  const text = lastText(ext);
  const labels = imageLabels(ext);
  console.log(`[pdf31] scanned: images=${images(ext).length} labels=${JSON.stringify(labels)}; doc chip=${JSON.stringify(await panel.page.locator(".doc-ready-chip").first().innerText().catch(() => ""))}`);
  expect(text).toMatch(/Scanned pages 1, 2 \(no text layer\) of .* are attached below as images/);
  expect(text).not.toMatch(/OCR not supported/);
  expect(labels.slice(0, 2)).toEqual(["[p. 1]", "[p. 2]"]);
  expect(images(ext).length, "2 page images + the viewer screenshot").toBe(3);
  // The panel itself only says "Converted: ... (2 pages)": the model is told the PDF is scanned, the user is not.
  expect.soft(await everything(panel), "panel UI never tells the user the PDF has no text layer").toMatch(/scanned|no text|image/i);
});
test("scanned 10-page PDF: at most 6 images per message, a named page is what gets sent, the model is told how to ask for more", async ({ ext }) => {
  const { panel } = await openWithPanel(ext, `${origin}/files/scan10.pdf`);
  await panel.askTimed("summarize this");
  // One image budget per prompt: the viewer screenshot takes one of the 6 places.
  expect(images(ext).length).toBe(6);
  expect(imageLabels(ext).filter(l => /^\[p\. \d+\]$/.test(l)).length).toBe(5);
  expect(lastText(ext)).toMatch(/At most 5 page images/);
  expect(lastText(ext)).toMatch(/ask the user to name the page/);
  await panel.askTimed("what is on page 8?");
  expect(imageLabels(ext)).toContain("[p. 8]");
  expect(imageLabels(ext)).not.toContain("[p. 1]");
});
test.describe("scanned PDF with a provider that takes no images", () => {
  test.use({ setup: { flags: { claude: "no-image", codex: "no-image", gemini: "no-image" }, config: {}, sync: {}, noHost: false, args: [] } });
  test("the model is told the pages are unreadable instead of being handed an empty document", async ({ ext }) => {
    const { panel } = await openWithPanel(ext, `${origin}/files/scan.pdf`);
    await panel.askTimed("what does this document say?");
    expect(images(ext)).toHaveLength(0);
    expect(lastText(ext)).toMatch(/cannot read images|content is unavailable/);
  });
});
test("mixed PDF (text, scan, text): text pages as text, the scanned page as an image, in one prompt", async ({ ext }) => {
  const { panel } = await openWithPanel(ext, `${origin}/files/mixed.pdf`);
  await panel.askTimed("summarize the document");
  expect(resources(ext)).toContain("MARKMIX-1");
  expect(resources(ext)).toContain("MARKMIX-3");
  expect(imageLabels(ext)).toContain("[p. 2]");
});
test("garbled text layer: that page goes as an image instead of as gibberish", async ({ ext }) => {
  const { panel } = await openWithPanel(ext, `${origin}/files/garbled.pdf`);
  await panel.askTimed("summarize the document");
  console.log(`[pdf31] garbled: image labels=${JSON.stringify(imageLabels(ext))}; gibberish in text=${/bcdfgh/.test(resources(ext))}`);
  expect(resources(ext)).not.toContain("bcdfgh");
  expect(imageLabels(ext)).toContain("[p. 2]");
  expect(resources(ext)).toContain("MARKG-3");
});
test("running headers and footers: stripped from every page but the first", async ({ ext }) => {
  const { panel } = await openWithPanel(ext, `${origin}/files/hdr.pdf`);
  await panel.askTimed("summarize the report");
  const r = resources(ext);
  expect(r).toContain("MARKH-7");
  const count = (re: RegExp) => (r.match(re) ?? []).length;
  console.log(`[pdf31] headers: ACME lines=${count(/ACME Quarterly Report/g)}, Confidential lines=${count(/Confidential draft/g)} of 12 pages`);
  expect(count(/ACME Quarterly Report/g), "running header kept on most pages").toBeLessThanOrEqual(2);
  expect(count(/Confidential draft/g), "running footer kept on most pages").toBeLessThanOrEqual(2);
});
test("chapter headings that repeat on over 10% of the pages ('Chapter N' every 5 pages) are not stripped as running headers", async ({ ext }) => {
  const { panel } = await openWithPanel(ext, `${origin}/files/chapters.pdf`);
  await panel.askTimed("summarize chapter 3");
  console.log(`[pdf31] dense chapters: 'Chapter 3' in context=${/Chapter 3\b/.test(resources(ext))}; 'Chapter 7'=${/Chapter 7\b/.test(resources(ext))}`);
  expect.soft(resources(ext), "chapter headings were removed as 'running headers' (digit-normalised line repeats on >=10% of pages)").toMatch(/Chapter 3\b/);
  expect.soft(resources(ext)).toMatch(/Chapter 7\b/);
});
test("120-page PDF that fits the context budget: sent whole on the first question, once per chat", async ({ ext }) => {
  test.setTimeout(120_000);
  const { panel } = await openWithPanel(ext, `${origin}/files/big120.pdf`);
  const q1 = await panel.askTimed("what is chapter 7 about?", 60_000);
  metric("pdf31", "120 pages whole-document first question -> done", q1.done);
  metric("pdf31", "120 pages whole-document context size", resources(ext).length, "chars");
  expect(resources(ext)).toContain("MARKBIG-1.");
  expect(resources(ext)).toContain("MARKBIG-120.");
  const q2 = await panel.askTimed("and chapter 3?", 60_000);
  metric("pdf31", "120 pages: follow-up question -> done", q2.done);
  expect(resources(ext)).toBe("");
  expect(lastText(ext)).toMatch(SENT_EARLIER);
  await panel.press(panel.page.locator("#new-chat")); await panel.ready();
  await panel.askTimed("new chat, same document", 60_000);
  expect(resources(ext), "new chat must carry the document again").toContain("MARKBIG-60.");
});

test("encrypted PDF, empty user password: opens and is read like any other", async ({ ext }) => {
  const { panel } = await openWithPanel(ext, `${origin}/files/enc-open.pdf`);
  const q = await panel.askTimed("what does page 1 say?");
  metric("pdf31", "encrypted (no user password): question -> done", q.done);
  console.log(`[pdf31] enc-open: banner=${JSON.stringify(await bannerText(panel))} resources=${JSON.stringify(resources(ext).slice(0, 120))}`);
  expect(resources(ext)).toContain("ZEBRA-ENC-OPEN");
});

test("password-protected PDF: helper survives and the user is told it needs a password", async ({ ext }) => {
  const { panel } = await openWithPanel(ext, `${origin}/files/enc-pw.pdf`);
  const q = await panel.askTimed("what does page 1 say?");
  metric("pdf31", "password PDF: question -> done", q.done);
  const msg = await everything(panel);
  console.log(`[pdf31] enc-pw: banner=${JSON.stringify(await bannerText(panel))}; prompt text=${JSON.stringify(lastText(ext).slice(0, 300))}`);
  expect(msg + lastText(ext)).toMatch(/password|encrypted|protected/i);
  expect.soft(lastText(ext), "the model is told to read the PDF tab with get_page_text, which cannot work").not.toMatch(/get_page_text/);
});

for (const name of ["corrupt-garbage.pdf", "corrupt-truncated.pdf", "corrupt-empty.pdf"]) {
  test(`corrupt PDF (${name}): helper survives, user gets an understandable message, the question still goes out`, async ({ ext }) => {
    const { panel } = await openWithPanel(ext, `${origin}/files/${name}`);
    const q = await panel.askTimed("what does this PDF say?");
    metric("pdf31", `${name}: question -> done`, q.done);
    const banner = await bannerText(panel);
    console.log(`[pdf31] ${name}: banner=${JSON.stringify(banner)}; recovered=${resources(ext).includes("MARKT")}; prompt text=${JSON.stringify(lastText(ext).slice(0, 250))}`);
    if (name === "corrupt-truncated.pdf" && resources(ext).includes("MARKT")) return; // pdfjs rebuilt the xref: fine
    expect(banner, "no error shown").toMatch(/\S/);
    expect(banner, "raw pdfjs exception text instead of a human message").not.toMatch(/InvalidPDFException|Invalid PDF structure$|^Error/);
    expect(banner).toMatch(/pdf|document|corrupt|damaged|read/i);
    expect(q.text).toBeTruthy(); // turn completed
  });
}

// ================================================================ 8. several tabs
test("two PDFs in two tabs at once: qualified citations resolve per document, bare [p. N] stays unlinked, and links persist across reload", async ({ ext }) => {
  const a = await ext.openPdf(`${origin}/files/doc.pdf`);
  const b = await ext.openPdf(`${origin}/files/docB.pdf`);
  await a.bringToFront();
  const panel = await ext.openPanel({ over: a });
  await panel.ready();
  await expect(panel.chips).toHaveCount(1);
  await panel.input.fill("compare with @");
  const item = panel.page.locator("#mentions li", { hasText: /docB/i });
  await expect(item).toHaveCount(1);
  await item.dispatchEvent("mousedown").catch(() => {});
  await item.click({ force: true }).catch(() => {});
  await expect(panel.chips).toHaveCount(2);
  await panel.input.fill("what does page 2 say in each document? #cite-two-docs");
  await panel.arm();
  await panel.input.press("Enter");
  await panel.turnMarks(40_000);

  const prompt = ext.prompts().at(-1)!;
  const r = resources(ext);
  const docsReady = ext.nm("document_ready", "out");
  console.log(`[pdf31] two tabs: resources have A=${r.includes("MARKA-2")} B=${r.includes("MARKB-2")}; fetch calls=${fetchCalls(ext).length}; docs ready=${docsReady.length}`);
  expect(r).toContain("MARKA-2");
  expect(r).toContain("MARKB-2");
  expect(docsReady).toHaveLength(2);

  // Verify upstream resource URIs match the two distinct real 64-hex docIds announced via document_ready.
  const urlA = `${origin}/files/doc.pdf`;
  const urlB = `${origin}/files/docB.pdf`;
  const expectedA = `${urlA}#page=2`;
  const expectedB = `${urlB}#page=2`;
  const readyByUrl = new Map(docsReady.map((d: any) => [d.msg.source, d.msg.docId as string]));
  const docIdA = readyByUrl.get(urlA)!;
  const docIdB = readyByUrl.get(urlB)!;
  expect(docIdA).toMatch(/^[0-9a-f]{64}$/i);
  expect(docIdB).toMatch(/^[0-9a-f]{64}$/i);
  expect(docIdA).not.toBe(docIdB);
  const resourceDocIds = [...new Set(
    prompt.blocks
      .filter((bl: any) => bl.type === "resource" && typeof bl.resource?.uri === "string")
      .map((bl: any) => /^file:\/\/\/documents\/([0-9a-f]{64})(?:\/|$)/i.exec(bl.resource.uri)?.[1])
      .filter(Boolean) as string[]
  )];
  expect([...resourceDocIds].sort()).toEqual([docIdA, docIdB].sort());

  const assertCitationLinks = async () => {
    const last = panel.assistant.last();
    const links = last.locator("a.citation-link");
    await expect(links).toHaveCount(2);
    const urls = await links.evaluateAll(els => els.map(e => (e as HTMLElement).dataset.url ?? ""));
    console.log(`[pdf31] two tabs: citation links -> ${JSON.stringify(urls)}`);
    expect([...urls].sort()).toEqual([expectedA, expectedB].sort());
    await expect(last.locator("a.citation-link", { hasText: `d-${docIdA.slice(0, 12)}` })).toHaveAttribute("data-url", expectedA);
    await expect(last.locator("a.citation-link", { hasText: `d-${docIdB.slice(0, 12)}` })).toHaveAttribute("data-url", expectedB);
    // Bare [p. 2] stays unlinked when multiple documents are in context.
    await expect(last).toContainText("bare ambiguity control [p. 2]");
    const texts = await links.allInnerTexts();
    expect(texts.some(t => t.trim() === "[p. 2]")).toBe(false);
  };
  await assertCitationLinks();

  // Verify links survive panel reload and reopen from history.
  await panel.page.reload({ waitUntil: "domcontentloaded" });
  await panel.ready();
  await panel.press(panel.page.locator("#history-btn"));
  await expect(panel.page.locator("#history-view")).toBeVisible();
  const firstHistory = panel.page.locator("#history-list .history-item-title").first();
  await expect(firstHistory).toBeVisible();
  await panel.press(firstHistory);
  await expect(panel.page.locator("#history-view")).toBeHidden();
  await assertCitationLinks();
  void b;
});

test("switching tab PDF -> HTML -> PDF: the chip follows, the HTML page is not treated as a PDF, the PDF is not re-downloaded", async ({ ext }) => {
  const pdfUrl = `${origin}/files/doc.pdf`;
  const pdf = await ext.openPdf(pdfUrl);
  const html = await ext.openTab("/site/alpha.html");
  await pdf.bringToFront();
  const panel = await ext.openPanel({ over: pdf });
  await panel.ready();
  await expect(panel.chips).toHaveText([/doc\.pdf/]);
  await panel.askTimed("what does page 2 say?");
  expect(resources(ext)).toContain("MARKA-2");
  const afterPdf = hits.length;

  await html.bringToFront(); // its own new chat
  await panel.ready();
  await expect(panel.chips).toHaveText([/Alpha Page/]);
  await panel.askTimed("what is on this page?");
  expect(resources(ext), "HTML tab got a PDF resource").toBe("");
  expect(lastText(ext)).toContain("<page tabId=");
  expect(lastImage(ext), "PDF screenshot attached for an HTML tab").toBeUndefined();
  expect(await bannerText(panel)).toBe("");

  await pdf.bringToFront(); // back to the PDF tab's chat, whose agent session already has the document
  await panel.ready();
  await expect(panel.chips).toHaveText([/doc\.pdf/]);
  const q = await panel.askTimed("and page 3?");
  metric("pdf31", "back on the PDF tab: question -> done (cached)", q.done);
  expect(lastText(ext), "document already sent in this chat: a one-line note, not the text again").toMatch(SENT_EARLIER);
  // A cheap freshness check (HEAD/validators) is allowed; re-downloading the body is not.
  expect(hits.slice(afterPdf).filter(h => h.startsWith("GET")), "PDF fetched again after tab switch").toEqual([]);
  expect(fetchResults(ext).at(-1)!.msg.result.cached).toBe(true);
  expect(new Set(ext.nm("document_ready", "out").map(m => m.msg.docId)).size, "one document, announced once per chat").toBe(1);
  expect(panel.errors).toEqual([]);
});
