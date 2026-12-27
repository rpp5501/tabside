import assert from "node:assert/strict";
import { test } from "node:test";
import { PDFDocument, StandardFonts, PDFName, PDFString } from "pdf-lib";
import { convertPdfToMarkdown } from "../src/docs/converter.js";

type Text = [string, number, number, number?];
async function pdf(texts: Text[], more?: (doc: PDFDocument) => void | Promise<void>): Promise<string> {
  const doc = await PDFDocument.create(), font = await doc.embedFont(StandardFonts.Helvetica), page = doc.addPage([612, 792]);
  for (const [text, x, y, size = 10] of texts) page.drawText(text, { x, y, size, font });
  await more?.(doc);
  return (await convertPdfToMarkdown(new Uint8Array(await doc.save()))).markdown;
}
const line = (side: string, i: number) => `The ${side} column goes on with its sentence ${"abcdefghijkl"[i]} here`;

test("a page in two columns is read column by column, with the title first and the footer last", async () => {
  const texts: Text[] = [["A title that runs across both of the columns of this page", 90, 740, 16], ["Page footer in the middle", 250, 40]];
  for (let i = 0; i < 12; i++) texts.push([line("left", i), 50, 700 - i * 14], [line("right", i), 320, 700 - i * 14]);
  const text = await pdf(texts), at = (s: string) => text.indexOf(s);
  assert.ok(at("A title") < at(line("left", 0)) && at(line("left", 11)) < at(line("right", 0)) && at(line("right", 11)) < at("Page footer"), text);
});

test("a table keeps its rows, and an empty cell keeps its place", async () => {
  const text = await pdf([["Region", 50, 700], ["Sales", 200, 700], ["Cost", 300, 700], ["North", 50, 680], ["12", 200, 680], ["7", 300, 680], ["South", 50, 660], ["9", 300, 660], ["East", 50, 640], ["15", 200, 640], ["8", 300, 640]]);
  assert.match(text, /Region \| Sales \| Cost\nNorth \| 12 \| 7\nSouth \|  \| 9\nEast \| 15 \| 8/);
});

test("raised and lowered text stays with its word", async () => {
  const font = await (await PDFDocument.create()).embedFont(StandardFonts.Helvetica), texts: Text[] = [];
  let x = 50;
  for (const [s, y, size] of [["The mass is 10", 700, 10], ["-3", 704, 7], [" kg of H", 700, 10], ["2", 697, 7], ["O in the bottle", 700, 10]] as const) { texts.push([s, x, y, size]); x += font.widthOfTextAtSize(s, size); }
  assert.match(await pdf(texts), /10\^-3 kg of H_2O in the bottle/);
});

test("form values stand beside their labels, and secret ones are hidden", async () => {
  const text = await pdf([["Full name:", 50, 700], ["PIN:", 50, 670], ["Owns a home:", 50, 640], ["Has a pet:", 50, 610], ["Phone:", 50, 580]], (doc) => {
    const form = doc.getForm(), page = doc.getPage(0), box = (y: number) => ({ x: 150, y: y - 6, width: 120, height: 20 });
    const name = form.createTextField("name"); name.setText("Quincy Marlowe"); name.addToPage(page, box(700));
    const pin = form.createTextField("field2"); pin.setText("7391"); pin.addToPage(page, box(670));
    const home = form.createCheckBox("home"); home.addToPage(page, { ...box(640), width: 16, height: 16 }); home.check();
    form.createCheckBox("pet").addToPage(page, { ...box(610), width: 16, height: 16 });
    form.createTextField("phone").addToPage(page, box(580));
  });
  assert.match(text, /Full name: \[value: Quincy Marlowe\]\nPIN: \[value hidden\]\nOwns a home: \[x\]\nHas a pet: \[ \]\nPhone: \[empty\]/);
  assert.doesNotMatch(text, /7391/);
});

test("comments and link addresses follow the page's text", async () => {
  const text = await pdf([["Read the annual report", 50, 700]], (doc) => {
    const c = doc.context, page = doc.getPage(0);
    const note = c.register(c.obj({ Type: "Annot", Subtype: "Text", Rect: [300, 700, 320, 720], Contents: PDFString.of("Check this figure") }));
    const link = c.register(c.obj({ Type: "Annot", Subtype: "Link", Rect: [48, 696, 170, 712], A: { Type: "Action", S: "URI", URI: PDFString.of("https://example.com/annual.pdf") } }));
    page.node.set(PDFName.of("Annots"), c.obj([note, link]));
  });
  assert.match(text, /Read the annual report\n\[Comment: Check this figure\]\n\[Link "Read the annual report": https:\/\/example\.com\/annual\.pdf\]/);
});
