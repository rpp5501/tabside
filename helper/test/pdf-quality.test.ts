import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Worker } from "node:worker_threads";
import { serialize } from "node:v8";
import { PDFDocument, PDFName, PDFString, StandardFonts, type PDFFont, type PDFPage } from "pdf-lib";
import { getDocsCacheDir, getOrConvertDocument, loadCachedDocument } from "../src/docs/cache.js";
import { assemblePdfMarkdown, convertPdfToMarkdown, hasValidPageOffsets, SCANNED_PAGE_NOTE } from "../src/docs/converter.js";
import type { ExtractJob, ExtractResult } from "../src/docs/extract-worker.js";
import { isGarbled, runningLines } from "../src/docs/page-quality.js";
import { buildDocumentContext, parseDocumentReferences, resolveDocumentReference } from "../src/docs/context.js";

const PROSE = "The gradient of the loss function points in the direction of steepest ascent so we step against it";

async function build(pages: (string[] | ((p: number) => string[]))[], size = 11): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  pages.forEach((spec, p) => {
    const page = doc.addPage([612, 792]);
    (typeof spec === "function" ? spec(p) : spec).forEach((text, i) => page.drawText(text, { x: 50, y: 740 - i * 16, size, font }));
  });
  return doc.save();
}

test("garbled text layer is routed to images, normal pages are not", async () => {
  const junk = ["‘ 4 : ; Means Ata = “ae Peo Bp ed peg SD", "~ ^ ` | \\ { } [ ] < > ~ ^ ` | \\ { } [ ] < >", "Xq Zk Vb Qw Rt Pn Mj Hf Gd Cs Bz Yx"];
  const { markdown, metadata } = await convertPdfToMarkdown(await build([[PROSE, PROSE], junk, [PROSE, PROSE]]), "t");
  assert.deepEqual(metadata.scannedPages, [2]);
  assert.deepEqual(metadata.quality, { textPages: 2, scannedPages: 0, garbledPages: 1 });
  const page2 = markdown.split("<!-- p. 3")[0].split("<!-- p. 2")[1];
  assert.match(page2, /Unreadable text layer/);
  assert.doesNotMatch(page2, /Means Ata/);
});

test("math, code, table, and non-Latin pages are not garbled", () => {
  const math = "Let f: ℝ → ℝ be differentiable. Then ∑ᵢ xᵢ² ≤ ∫ f(x) dx for all α, β ∈ ℝ and ∀ ε > 0 there exists δ > 0 such that |x − y| < δ implies |f(x) − f(y)| < ε. Hence the sequence converges.\nλ = ∂L/∂θ , σ(z) = 1 / (1 + e^{−z}) , ∇θ J(θ) = E[ ∇ log π(a|s) Q(s,a) ]";
  const code = "def train(model, data, lr=0.01):\n    for x, y in data:\n        loss = (model(x) - y) ** 2\n        grad = 2 * (model(x) - y) * x\n        model.w -= lr * grad\n    return model  # {a: [1, 2], b: (3, 4)}";
  const table = "Method | Accuracy | Recall\nBaseline | 0.81 | 0.77\nOurs | 0.93 | 0.91\n| 12 | 345 | 6789 |\n---- ---- ----\nMean 0.87 0.84";
  const zh = "机器学习是人工智能的一个分支，它使用统计方法让计算机从数据中学习规律，并在没有明确编程的情况下改进性能。";
  const ru = "Машинное обучение — это раздел искусственного интеллекта, который изучает алгоритмы, улучшающиеся автоматически благодаря опыту и данным.";
  const ar = "التعلم الآلي هو فرع من الذكاء الاصطناعي يهتم بتطوير خوارزميات تتحسن تلقائيا من خلال الخبرة والبيانات المتاحة لها.";
  const hi = "मशीन लर्निंग कृत्रिम बुद्धिमत्ता की एक शाखा है जो डेटा से सीखने वाले एल्गोरिदम का अध्ययन करती है और अनुभव से सुधार करती है।";
  for (const [name, text] of Object.entries({ math, code, table, zh, ru, ar, hi, PROSE })) assert.equal(isGarbled(text), false, name);
  assert.equal(isGarbled("� ".repeat(20)), true);
  assert.equal(isGarbled(" abc ".repeat(15)), true);
});

const W = "Alpha Bravo Charlie Delta Echo Foxtrot Golf Hotel India Juliet Kilo Lima Mike November Oscar Papa Quebec Romeo Sierra Tango".split(" ");
test("chapter headings every five pages survive running-line removal and resolve by chapter", async () => {
  const pages = Array.from({ length: 60 }, (_, p) => [
    ...(p % 5 === 0 ? [`Chapter ${p / 5 + 1}`] : []),
    `Body of page ${p + 1} marker ${W[p % W.length]}.`,
    PROSE, "Plain sentence one for the body.", "Plain sentence two for the body.",
  ]);
  const doc = await convertPdfToMarkdown(await build(pages), "Chapters");
  assert.match(doc.markdown, /Chapter 3\b/);
  assert.match(doc.markdown, /Chapter 7\b/);
  assert.deepEqual(resolveDocumentReference(doc, { kind: "chapter", number: "3" }), { fromPage: 11, toPage: 15 });
});

test("frequent chapter and section headings are preserved", () => {
  for (const heading of ["Chapter 3", "Section 2", "2.1 Control", "Part IV"]) {
    const pages = Array.from({ length: 8 }, () => [heading, PROSE, PROSE, PROSE, PROSE]);
    assert.ok(runningLines(pages, new Set()).every(lines => !lines.has(0)), heading);
  }
});

test("outline titles are preserved even when repeated in page bands", () => {
  const pages = Array.from({ length: 8 }, () => ["Feedback control", PROSE, PROSE, PROSE, PROSE]);
  assert.ok(runningLines(pages, new Set(), ["Feedback control"]).every(lines => !lines.has(0)));
});

test("running headers, footers and page numbers are removed from a 20-page doc", async () => {
  const pages = Array.from({ length: 20 }, (_, p) => (p: number) => [
    `6.3 Logistic regression as a single neuron ANN ${p + 30}`,
    ...(p === 0 ? ["My Textbook Title"] : []),
    `Sentence ${W[p]} body ${p}.`,
    `Content ${W[19 - p]} here ${p * 13}.`,
    `Third unique line ${p * 3} with extra words.`,
    `Fourth unique line ${p * 5} with other words.`,
    `${p + 1}`,
  ]).map((f, p) => f(p));
  const { markdown } = await convertPdfToMarkdown(await build(pages), "t");
  assert.doesNotMatch(markdown.split("<!-- p. 2 ")[1] ?? markdown.split("<!-- p. 2")[1], /Logistic regression|^\d+$/m);
  assert.doesNotMatch(markdown.split("<!-- p. 5")[1], /Logistic regression|^\d+$/m);
  assert.match(markdown, /Sentence Hotel body 7/);
  assert.match(markdown, /My Textbook Title/); // first page keeps its title
  assert.equal((markdown.match(/Logistic regression/g) ?? []).length, 1); // only page 1 keeps its header
});

type MathFonts = Record<"i" | "r" | "s", PDFFont>;
function drawEquation(page: PDFPage, fonts: MathFonts, tex: string, x: number, y: number, size = 12): void {
  for (let i = 0; i < tex.length; i++) {
    let c = tex[i], rise = 0, s = size;
    if (c === " ") { x += size / 4; continue; }
    if (c === "^" || c === "_") { rise = c === "^" ? size * 0.4 : -size * 0.25; s = size * 0.7; c = tex[++i]; }
    const font = /[a-zA-Z]/.test(c) ? fonts.i : /[0-9()+=,./]/.test(c) ? fonts.r : fonts.s;
    page.drawText(c, { x, y: y + rise, size: s, font });
    x += font.widthOfTextAtSize(c, s);
  }
}

async function extractWithCount(pdfBytes: Uint8Array, count: number): Promise<ExtractResult[]> {
  const workerUrl = new URL("../src/docs/extract-worker.js", import.meta.url);
  const jobs = Array.from({ length: count }, (_, k) =>
    new Promise<ExtractResult>((resolve, reject) => {
      const bytes = new Uint8Array(pdfBytes);
      const job: ExtractJob = { bytes, k, count };
      const worker = new Worker(workerUrl, { workerData: job, transferList: [bytes.buffer] });
      let result: ExtractResult | undefined;
      let failure: Error | undefined;
      worker.once("message", (message: ExtractResult) => { result = message; });
      worker.once("error", error => { failure = error instanceof Error ? error : Object.assign(new Error(), error); });
      worker.once("exit", code => {
        if (failure) reject(failure);
        else if (code !== 0 || !result) reject(new Error(`PDF extraction worker exited with code ${code}`));
        else resolve(result);
      });
    }),
  );
  const results = await Promise.allSettled(jobs);
  const failure = results.find(result => result.status === "rejected");
  if (failure?.status === "rejected") throw failure.reason;
  return results.map(result => (result as PromiseFulfilledResult<ExtractResult>).value);
}

async function buildMixedFixture(withOutline = false): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const helvetica = await doc.embedFont(StandardFonts.Helvetica);
  const fonts: MathFonts = {
    i: await doc.embedFont(StandardFonts.TimesRomanItalic),
    r: await doc.embedFont(StandardFonts.TimesRoman),
    s: await doc.embedFont(StandardFonts.Symbol),
  };

  // Page 1 (printed i): mixed font sizes, multi-byte UTF-8 Unicode, inline/standalone/prefix literal markers
  const p1 = doc.addPage([612, 792]);
  p1.drawText("1 Overview", { x: 50, y: 740, size: 18, font: helvetica });
  p1.drawText("SENTINEL_P1 café résumé — €42", { x: 50, y: 700, size: 11, font: helvetica });
  p1.drawText("Inline <!-- p. 2 (printed ii) --> and <!-- p. 3 --> markers.", { x: 50, y: 680, size: 11, font: helvetica });
  p1.drawText("<!-- p. 2 (printed ii) -->", { x: 50, y: 660, size: 11, font: helvetica });
  p1.drawText("Prefix <!-- p. 20 --> marker.", { x: 50, y: 640, size: 11, font: helvetica });

  // Page 2 (printed ii): two columns sharing baselines
  const p2 = doc.addPage([612, 792]);
  p2.drawText("1.1 Two columns", { x: 50, y: 740, size: 14, font: helvetica });
  for (const [row, y] of [["A", 700], ["B", 680], ["C", 660]] as const) {
    p2.drawText(`RIGHT_${row}`, { x: 320, y, size: 11, font: helvetica });
    p2.drawText(`LEFT_${row}`, { x: 50, y, size: 11, font: helvetica });
  }
  p2.drawText("SENTINEL_P2 column footer", { x: 50, y: 640, size: 11, font: helvetica });

  // Page 3 (printed 1): scanned (blank) page
  doc.addPage([612, 792]);

  // Page 4 (printed 2): math-heavy page
  const p4 = doc.addPage([612, 792]);
  p4.drawText("Differentiate each function and simplify.", { x: 72, y: 710, size: 12, font: fonts.r });
  p4.drawText("SENTINEL_P4 equations", { x: 72, y: 690, size: 12, font: fonts.r });
  ["f(x) = x^3 − 2x + 1", "g(t) = t^2 sin t", "h(x) = √x + 1/x^2", "y = αx^2 + βx + γ"]
    .forEach((tex, i) => drawEquation(p4, fonts, tex, 90, 650 - i * 40));

  // Page 5 (printed 3): mixed font sizes and literal marker for page 6
  const p5 = doc.addPage([612, 792]);
  p5.drawText("SENTINEL_P5 mixed sizes heading", { x: 50, y: 740, size: 20, font: helvetica });
  p5.drawText("Subheading sixteen point text", { x: 50, y: 710, size: 16, font: helvetica });
  for (let i = 0; i < 5; i++) p5.drawText(`Ten point prose line ${i} about gradients.`, { x: 50, y: 680 - i * 16, size: 10, font: helvetica });
  for (let i = 0; i < 4; i++) p5.drawText(`Eleven point prose line ${i} about models.`, { x: 50, y: 590 - i * 16, size: 11, font: helvetica });
  for (let i = 0; i < 4; i++) p5.drawText(`Twelve point prose line ${i} about proofs.`, { x: 50, y: 520 - i * 16, size: 12, font: helvetica });
  p5.drawText("Trailing <!-- p. 6 --> literal marker.", { x: 50, y: 440, size: 11, font: helvetica });

  // Page 6 (printed 4): final Unicode prose page with literal marker beyond last page
  const p6 = doc.addPage([612, 792]);
  p6.drawText("2 Conclusion", { x: 50, y: 740, size: 16, font: helvetica });
  p6.drawText("SENTINEL_P6 naïve façade – €99", { x: 50, y: 700, size: 12, font: helvetica });
  p6.drawText(PROSE, { x: 50, y: 680, size: 12, font: helvetica });
  p6.drawText("After last <!-- p. 7 --> literal marker.", { x: 50, y: 660, size: 12, font: helvetica });

  doc.catalog.set(PDFName.of("PageLabels"), doc.context.obj({
    Nums: [
      0, doc.context.obj({ S: PDFName.of("r") }),
      2, doc.context.obj({ S: PDFName.of("D") }),
    ],
  }));

  if (withOutline) {
    const ctx = doc.context;
    const root = ctx.nextRef();
    const item1 = ctx.nextRef();
    const item11 = ctx.nextRef();
    const item2 = ctx.nextRef();
    ctx.assign(item1, ctx.obj({
      Title: PDFString.of("1 Overview"),
      Parent: root,
      Dest: ctx.obj([p1.ref, PDFName.of("Fit")]),
      First: item11,
      Last: item11,
      Next: item2,
      Count: 1,
    }));
    ctx.assign(item11, ctx.obj({
      Title: PDFString.of("1.1 Two columns"),
      Parent: item1,
      Dest: ctx.obj([p2.ref, PDFName.of("Fit")]),
    }));
    ctx.assign(item2, ctx.obj({
      Title: PDFString.of("2 Conclusion"),
      Parent: root,
      Dest: ctx.obj([p6.ref, PDFName.of("Fit")]),
      Prev: item1,
    }));
    ctx.assign(root, ctx.obj({
      Type: PDFName.of("Outlines"),
      First: item1,
      Last: item2,
      Count: 3,
    }));
    doc.catalog.set(PDFName.of("Outlines"), root);
  }

  return doc.save();
}

function assertPageSlices(markdown: string, metadata: Awaited<ReturnType<typeof convertPdfToMarkdown>>["metadata"], sentinels: Record<number, string>): void {
  assert.equal(metadata.pageOffsets.length, metadata.pages);
  assert.equal(hasValidPageOffsets(markdown, metadata), true);
  for (let p = 1; p <= metadata.pages; p++) {
    const start = metadata.pageOffsets[p - 1];
    const end = p < metadata.pages ? metadata.pageOffsets[p] : markdown.length;
    const slice = markdown.slice(start, end);
    const label = metadata.pageLabels?.[p - 1]?.trim();
    assert.ok(slice.startsWith(`<!-- p. ${p}${label ? ` (printed ${label})` : ""} -->\n`), `page ${p} marker at offset ${start}`);
    if (p > 1) assert.equal(markdown.slice(start - 2, start), "\n\n", `page ${p} boundary`);
    for (const [owner, token] of Object.entries(sentinels)) {
      if (Number(owner) === p) assert.ok(slice.includes(token), `page ${p} contains ${token}`);
      else assert.ok(!slice.includes(token), `page ${p} excludes ${token}`);
    }
  }
}

test("mixed fixture matches across worker counts, preserves page jumps past literal markers, labels, columns, scanned and math pages", async () => {
  const sentinels = {
    1: "SENTINEL_P1",
    2: "SENTINEL_P2",
    3: SCANNED_PAGE_NOTE,
    4: "SENTINEL_P4",
    5: "SENTINEL_P5",
    6: "SENTINEL_P6",
  };

  for (const withOutline of [false, true]) {
    const bytes = await buildMixedFixture(withOutline);
    const converted = await convertPdfToMarkdown(bytes, "Mixed", "fixed-sha");
    assertPageSlices(converted.markdown, converted.metadata, sentinels);
    assert.deepEqual(converted.metadata.pageLabels, ["i", "ii", "1", "2", "3", "4"]);
    assert.deepEqual(converted.metadata.scannedPages, [3]);
    assert.deepEqual(converted.metadata.mathPages, [4]);
    assert.deepEqual(converted.metadata.quality, { textPages: 5, scannedPages: 1, garbledPages: 0 });

    const page1 = converted.markdown.slice(converted.metadata.pageOffsets[0], converted.metadata.pageOffsets[1]);
    assert.ok(page1.includes("Inline <!-- p. 2 (printed ii) --> and <!-- p. 3 --> markers."));
    assert.ok(page1.includes("\n<!-- p. 2 (printed ii) -->\n"));
    assert.ok(page1.includes("café résumé — €42"));

    const page2 = converted.markdown.slice(converted.metadata.pageOffsets[1], converted.metadata.pageOffsets[2]);
    assert.match(page2, /LEFT_A RIGHT_A\nLEFT_B RIGHT_B\nLEFT_C RIGHT_C/);

    if (withOutline) {
      assert.deepEqual(converted.metadata.outline, [
        { id: "1", title: "1 Overview", level: 1, page: 1, label: "i", fromPage: 1, toPage: 5 },
        { id: "1.1", title: "1.1 Two columns", level: 2, page: 2, label: "ii", fromPage: 2, toPage: 5 },
        { id: "2", title: "2 Conclusion", level: 1, page: 6, label: "4", fromPage: 6, toPage: 6 },
      ]);
    }

    const ref = parseDocumentReferences("page ii", true);
    assert.deepEqual(resolveDocumentReference(converted, ref[0]), { fromPage: 2, toPage: 2 });
    const ctx = buildDocumentContext(converted, "page ii");
    const resource = ctx.find(b => b.type === "resource");
    assert.ok(resource?.type === "resource" && "text" in resource.resource);
    assert.ok(resource.resource.text.startsWith("<!-- p. 2 (printed ii) -->\n"));
    assert.ok(resource.resource.text.includes("SENTINEL_P2"));
    assert.ok(!resource.resource.text.includes("SENTINEL_P1"));

    for (const count of [1, 2, 4, 7]) {
      const result = assemblePdfMarkdown(await extractWithCount(bytes, count), "Mixed", "fixed-sha");
      assert.deepEqual(result, converted, `withOutline=${withOutline} count=${count}`);
    }
  }
});

test("without bookmarks, a section ends on its own page when the next one starts there", () => {
  const page = (...lines: string[]) => ({ lines, fontSizes: lines.map(() => 10) });
  const { metadata } = assemblePdfMarkdown([{
    numPages: 4,
    pages: [page("3.1 First part", "body"), page("body", "3.2 Second part", "body", "3.3 Third part"), page("body"), page("3.4 Last part")],
    fontSizes: new Float64Array([10]), fontCounts: new Uint32Array([9]), pageChars: [50, 50, 50, 50], pageMath: [false, false, false, false],
  }]);
  assert.deepEqual(metadata.outline.map(({ id, fromPage, toPage }) => [id, fromPage, toPage]), [["3.1", 1, 1], ["3.2", 2, 2], ["3.3", 2, 3], ["3.4", 4, 4]]);
});

test("assemblePdfMarkdown preserves exact cross-worker median, both whitespace joins, and surrogate-pair Unicode offsets", () => {
  // Multiset across workers: [10, 10, 10, 10, 12, 12] -> exact median is 10 (index 3),
  // distinct from worker-median average (11) and unique-size median (12).
  const part0: ExtractResult = {
    numPages: 3,
    pages: [
      {
        lines: [
          "Intro 😀 𝕫 café",
          "7.1 Heading",
          "Inline <!-- p. 2 (printed ii) --> trap",
          "<!-- p. 2 (printed ii) -->",
        ],
        fontSizes: [10, 10, 10, 10],
        outlineLines: [[1, "7.1  Heading"]],
      },
      {
        lines: ["Page two heading", "Page two body 😀"],
        fontSizes: [13, 10],
      },
    ],
    fontSizes: new Float64Array([10]),
    fontCounts: new Uint32Array([4]),
    pageChars: [50, 30],
    pageMath: [false, false],
    pageLabels: ["i", "ii", "1"],
    outline: [],
    metaTitle: "Synthetic",
  };
  const part1: ExtractResult = {
    numPages: 3,
    pages: [
      {
        lines: ["Page three body"],
        fontSizes: [12],
      },
    ],
    fontSizes: new Float64Array([12]),
    fontCounts: new Uint32Array([2]),
    pageChars: [25],
    pageMath: [false],
  };

  const { markdown, metadata } = assemblePdfMarkdown([part0, part1], undefined, "syn-sha");
  assertPageSlices(markdown, metadata, { 1: "Intro 😀 𝕫 café", 2: "Page two body 😀", 3: "Page three body" });
  // Join #2 title is kept in fallback outline while join #1 body stays un-promoted.
  assert.deepEqual(metadata.outline.map(o => ({ title: o.title, page: o.page, label: o.label })), [
    { title: "7.1  Heading", page: 1, label: "i" },
    { title: "Page two heading", page: 2, label: "ii" },
  ]);
  assert.ok(markdown.includes("\n7.1 Heading\n"));
  assert.ok(!markdown.includes("## 7.1 Heading"));
  assert.ok(markdown.includes("## Page two heading"));

  // Targeted cache offset guard: valid entries pass, known-bad literal-marker and UTF-8 byte offsets fail.
  assert.equal(hasValidPageOffsets(markdown, metadata), true);
  const inlineMarkerOffset = markdown.indexOf("<!-- p. 2 (printed ii) -->", 1);
  assert.equal(hasValidPageOffsets(markdown, { ...metadata, pageOffsets: [0, inlineMarkerOffset, metadata.pageOffsets[2]] }), false);
  const standaloneMarkerOffset = markdown.indexOf("\n<!-- p. 2 (printed ii) -->\n") + 1;
  assert.equal(hasValidPageOffsets(markdown, { ...metadata, pageOffsets: [0, standaloneMarkerOffset, metadata.pageOffsets[2]] }), false);
  const utf8Page1Bytes = Buffer.byteLength(markdown.slice(0, metadata.pageOffsets[1]), "utf8");
  assert.notEqual(utf8Page1Bytes, metadata.pageOffsets[1]);
  assert.equal(hasValidPageOffsets(markdown, { ...metadata, pageOffsets: [0, utf8Page1Bytes, metadata.pageOffsets[2]] }), false);
  assert.equal(hasValidPageOffsets(markdown, { ...metadata, pageOffsets: [0, metadata.pageOffsets[1]] }), false);
  assert.equal(hasValidPageOffsets(markdown, { ...metadata, pageOffsets: [1, metadata.pageOffsets[1], metadata.pageOffsets[2]] }), false);
  assert.equal(hasValidPageOffsets(markdown, { ...metadata, pageOffsets: [0, 1.5, metadata.pageOffsets[2]] }), false);
  assert.equal(hasValidPageOffsets(markdown, { ...metadata, pageOffsets: [0, metadata.pageOffsets[2], metadata.pageOffsets[1]] }), false);
  assert.equal(hasValidPageOffsets(markdown, { ...metadata, pageOffsets: [0, metadata.pageOffsets[1], markdown.length + 1] }), false);
});

test("old cached entries without literal-marker collisions remain valid under hasValidPageOffsets", async () => {
  const bytes = await build([[PROSE, "Second line"], ["Page two sentence.", PROSE]]);
  const { markdown, metadata } = await convertPdfToMarkdown(bytes, "Legacy");
  const legacyOffsets = [0, markdown.indexOf("<!-- p. 2", 1)];
  assert.deepEqual(legacyOffsets, metadata.pageOffsets);
  assert.equal(hasValidPageOffsets(markdown, { ...metadata, pageOffsets: legacyOffsets }), true);
});

test("dense many-span fixture emits slim worker payloads and matches across worker counts", async () => {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const pages = 10, linesPerPage = 20, spansPerLine = 12;
  for (let p = 0; p < pages; p++) {
    const page = doc.addPage([612, 792]);
    for (let l = 0; l < linesPerPage; l++) {
      for (let s = 0; s < spansPerLine; s++) {
        page.drawText(`w${p}_${l}_${s}`, { x: 24 + s * 46, y: 760 - l * 32, size: l === 0 && s === 0 ? 14 : 10, font });
      }
    }
  }
  const bytes = await doc.save();

  const parts2 = await extractWithCount(bytes, 2);
  let totalHistogramCount = 0;
  let totalSerializedBytes = 0;
  for (const part of parts2) {
    assert.equal("totalChars" in part, false);
    assert.ok(part.fontSizes instanceof Float64Array);
    assert.ok(part.fontCounts instanceof Uint32Array);
    assert.equal(part.fontSizes.length, part.fontCounts.length);
    assert.ok(part.fontSizes.length > 0 && part.fontSizes.length <= 10);
    let workerCount = 0;
    for (const c of part.fontCounts) workerCount += c;
    assert.ok(workerCount > part.fontSizes.length);
    totalHistogramCount += workerCount;
    for (const page of part.pages) {
      assert.deepEqual(Object.keys(page).filter(key => key !== "outlineLines").sort(), ["fontSizes", "lines"]);
      assert.equal(page.lines.length, page.fontSizes.length);
      assert.equal("items" in page, false);
    }
    totalSerializedBytes += serialize(part).byteLength;
  }
  assert.ok(totalHistogramCount >= pages * linesPerPage);
  assert.ok(totalSerializedBytes > 0);

  const baseline = assemblePdfMarkdown(await extractWithCount(bytes, 1), "Dense", "dense-sha");
  assert.deepEqual(assemblePdfMarkdown(parts2, "Dense", "dense-sha"), baseline);
  assert.deepEqual(assemblePdfMarkdown(await extractWithCount(bytes, 4), "Dense", "dense-sha"), baseline);
  assert.equal(hasValidPageOffsets(baseline.markdown, baseline.metadata), true);
});

test("cache guards reject stale bad offsets, reconvert when source bytes exist, keep valid legacy entries, and preserve files", async (t) => {
  const tempDir = await mkdtemp(join(tmpdir(), "pdf-offset-cache-test-"));
  const origLocal = process.env.LOCALAPPDATA;
  process.env.LOCALAPPDATA = tempDir;
  t.after(async () => {
    if (origLocal === undefined) delete process.env.LOCALAPPDATA; else process.env.LOCALAPPDATA = origLocal;
    await rm(tempDir, { recursive: true, force: true });
  });

  const dir = getDocsCacheDir();
  await mkdir(dir, { recursive: true });

  // 1. Valid legacy entry without mathPages remains readable via loadCachedDocument.
  const legacyId = "a".repeat(64);
  const legacyMd = `<!-- p. 1 -->\n${PROSE}\n\n<!-- p. 2 -->\nSecond page body.\n`;
  const legacyMeta = { docId: legacyId, title: "Legacy", pages: 2, pageOffsets: [0, legacyMd.indexOf("<!-- p. 2", 1)], outline: [] };
  await writeFile(join(dir, `${legacyId}.md`), legacyMd, "utf8");
  await writeFile(join(dir, `${legacyId}.json`), JSON.stringify(legacyMeta), "utf8");
  const legacyLoaded = await loadCachedDocument(legacyId);
  assert.deepEqual(legacyLoaded, { metadata: legacyMeta, markdown: legacyMd });

  // 2. Zero-page and legacy scanned placeholder entries remain readable via loadCachedDocument.
  const zeroId = "b".repeat(64);
  const zeroMeta = { docId: zeroId, title: "Empty", pages: 0, pageOffsets: [], outline: [] };
  await writeFile(join(dir, `${zeroId}.md`), "", "utf8");
  await writeFile(join(dir, `${zeroId}.json`), JSON.stringify(zeroMeta), "utf8");
  assert.deepEqual(await loadCachedDocument(zeroId), { metadata: zeroMeta, markdown: "" });

  const scanId = "c".repeat(64);
  const scanMd = "This document has no text layer (scanned PDF).";
  const scanMeta = { docId: scanId, title: "Old Scan", pages: 1, pageOffsets: [0], outline: [] };
  await writeFile(join(dir, `${scanId}.md`), scanMd, "utf8");
  await writeFile(join(dir, `${scanId}.json`), JSON.stringify(scanMeta), "utf8");
  assert.deepEqual(await loadCachedDocument(scanId), { metadata: scanMeta, markdown: scanMd });

  // 3. Modern entry with bad offsets mentioning the legacy placeholder phrase is NOT treated as legacy scanned.
  const modernBadId = "d".repeat(64);
  const modernBadMd = "<!-- p. 1 -->\nMentions no text layer (scanned PDF).\n\n<!-- p. 2 -->\nReal page 2.\n";
  const modernBadMeta = { docId: modernBadId, title: "Modern Bad", pages: 2, pageOffsets: [0, 5], mathPages: [], outline: [] };
  await writeFile(join(dir, `${modernBadId}.md`), modernBadMd, "utf8");
  await writeFile(join(dir, `${modernBadId}.json`), JSON.stringify(modernBadMeta), "utf8");
  assert.equal(await loadCachedDocument(modernBadId), null);
  assert.equal(await readFile(join(dir, `${modernBadId}.md`), "utf8"), modernBadMd);

  // 4. Corrupt non-object JSON fails gracefully without deleting files.
  const nullId = "e".repeat(64);
  await writeFile(join(dir, `${nullId}.md`), "<!-- p. 1 -->\nBody\n", "utf8");
  await writeFile(join(dir, `${nullId}.json`), "null", "utf8");
  assert.equal(await loadCachedDocument(nullId), null);
  assert.equal(await readFile(join(dir, `${nullId}.json`), "utf8"), "null");

  // 5. Stale bad-offset entry without source PDF returns null (preserving files), then repairs on getOrConvertDocument.
  const literalBytes = await build([["Intro <!-- p. 2 --> trap", PROSE], ["REAL_PAGE_2", PROSE]]);
  const literalSha = createHash("sha256").update(literalBytes).digest("hex");
  const good = await convertPdfToMarkdown(literalBytes, "Literal", literalSha);
  const badOffset = good.markdown.indexOf("<!-- p. 2 -->", 1);
  assert.notEqual(badOffset, good.metadata.pageOffsets[1]);
  const staleMeta = { ...good.metadata, pageOffsets: [0, badOffset] };
  await writeFile(join(dir, `${literalSha}.md`), good.markdown, "utf8");
  await writeFile(join(dir, `${literalSha}.json`), JSON.stringify(staleMeta), "utf8");

  assert.equal(await loadCachedDocument(literalSha), null);
  assert.equal(await readFile(join(dir, `${literalSha}.md`), "utf8"), good.markdown);
  assert.equal(JSON.parse(await readFile(join(dir, `${literalSha}.json`), "utf8")).pageOffsets[1], badOffset);

  // Mismatched source PDF bytes do not reconvert and files remain intact.
  await writeFile(join(dir, `${literalSha}.pdf`), Buffer.from("not matching pdf"), "utf8");
  assert.equal(await loadCachedDocument(literalSha), null);
  assert.equal(await readFile(join(dir, `${literalSha}.pdf`), "utf8"), "not matching pdf");

  // Valid source PDF bytes allow loadCachedDocument to reconvert, preserve metadata title, and repair cache on disk.
  await writeFile(join(dir, `${literalSha}.pdf`), literalBytes);
  const repairedFromLoad = await loadCachedDocument(literalSha);
  assert.ok(repairedFromLoad);
  assert.equal(hasValidPageOffsets(repairedFromLoad.markdown, repairedFromLoad.metadata), true);
  assert.equal(repairedFromLoad.metadata.title, "Literal");
  assert.ok(repairedFromLoad.markdown.slice(repairedFromLoad.metadata.pageOffsets[1]).startsWith("<!-- p. 2 -->\nREAL_PAGE_2"));
  assert.deepEqual(JSON.parse(await readFile(join(dir, `${literalSha}.json`), "utf8")).pageOffsets, good.metadata.pageOffsets);
  assert.ok((await readFile(join(dir, `${literalSha}.pdf`))).byteLength === literalBytes.byteLength);

  // 6. getOrConvertDocument rejects stale bad offsets, reconverts from passed bytes, then hits the repaired cache.
  await writeFile(join(dir, `${literalSha}.json`), JSON.stringify(staleMeta), "utf8");
  const repairedFromConvert = await getOrConvertDocument(literalBytes, "Literal");
  assert.equal(repairedFromConvert.cacheHit, false);
  assert.equal(hasValidPageOffsets(repairedFromConvert.markdown, repairedFromConvert.metadata), true);
  assert.deepEqual(repairedFromConvert.metadata.pageOffsets, good.metadata.pageOffsets);
  const hitAfterRepair = await getOrConvertDocument(literalBytes, "Literal");
  assert.equal(hitAfterRepair.cacheHit, true);
  assert.deepEqual(hitAfterRepair.metadata.pageOffsets, good.metadata.pageOffsets);
});
