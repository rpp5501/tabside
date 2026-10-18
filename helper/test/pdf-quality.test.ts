import { test } from "node:test";
import assert from "node:assert/strict";
import { PDFDocument, StandardFonts } from "pdf-lib";
import { convertPdfToMarkdown } from "../src/docs/converter.js";
import { isGarbled, runningLines } from "../src/docs/page-quality.js";
import { resolveDocumentReference } from "../src/docs/context.js";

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
