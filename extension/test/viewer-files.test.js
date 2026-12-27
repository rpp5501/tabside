import assert from "node:assert/strict";
import { test } from "node:test";
import { deflateRawSync } from "node:zlib";
import { officeText, viewerFile, viewerFileText } from "../viewer-files.js";
import { fetchDocument, getPageText, findInPage } from "../tools.js";

/** A ZIP file with these parts, packed as Office packs them. */
function zip(parts) {
  const files = [], list = [];
  let at = 0;
  for (const [name, text] of Object.entries(parts)) {
    const data = deflateRawSync(Buffer.from(text)), n = Buffer.from(name);
    const local = Buffer.alloc(30), central = Buffer.alloc(46);
    local.writeUInt32LE(0x04034b50); local.writeUInt16LE(8, 8); local.writeUInt16LE(n.length, 26);
    central.writeUInt32LE(0x02014b50); central.writeUInt16LE(8, 10); central.writeUInt32LE(data.length, 20); central.writeUInt32LE(text.length, 24);
    central.writeUInt16LE(n.length, 28); central.writeUInt32LE(at, 42);
    files.push(local, n, data); list.push(central, n);
    at += 30 + n.length + data.length;
  }
  const size = list.reduce((s, b) => s + b.length, 0), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50); end.writeUInt16LE(Object.keys(parts).length, 10); end.writeUInt32LE(size, 12); end.writeUInt32LE(at, 16);
  return new Uint8Array(Buffer.concat([...files, ...list, end]));
}
const rels = (...items) => `<Relationships>${items.map(([id, type, target]) => `<Relationship Id="${id}" Type="http://x/${type}" Target="${target}"/>`).join("")}</Relationships>`;
const wp = (text, style = "") => `<w:p>${style && `<w:pPr><w:pStyle w:val="${style}"/></w:pPr>`}<w:r><w:t>${text}</w:t></w:r></w:p>`;
const DOCX = zip({
  "word/document.xml": `<w:body>${wp("Title", "Heading1")}${wp("Salt &amp; pepper &lt;3", "ListBullet")}<w:p><w:r><w:rPr><w:vanish/></w:rPr><w:t>SECRET</w:t></w:r><w:r><w:t xml:space="preserve">a </w:t></w:r><w:del><w:r><w:delText>SECRET</w:delText></w:r></w:del><w:r><w:t>b</w:t></w:r><w:r><w:footnoteReference w:id="2"/></w:r></w:p>`
    + `<w:tbl><w:tr><w:tc>${wp("1")}</w:tc><w:tc><w:p/></w:tc><w:tc>${wp("3")}</w:tc></w:tr></w:tbl></w:body>`,
  "word/footnotes.xml": `<w:footnotes><w:footnote w:type="separator" w:id="0">${wp("SECRET")}</w:footnote><w:footnote w:id="2">${wp("the source")}</w:footnote></w:footnotes>`,
  "word/comments.xml": `<w:comments><w:comment w:id="0" w:author="Quincy">${wp("check this")}</w:comment></w:comments>`,
});

test("Word: headings, lists, tables with an empty cell, notes and comments, without hidden or deleted text", async () => {
  assert.equal(await officeText(DOCX), "# Title\n- Salt & pepper <3\na b[note 2]\n1 |  | 3\n[Note 2: the source]\n[Comment by Quincy: check this]");
});

test("PowerPoint: slides in the order they are shown, with speaker notes", async () => {
  const slide = (text) => `<p:sld><a:p><a:r><a:t>${text}</a:t></a:r></a:p></p:sld>`;
  assert.equal(await officeText(zip({
    "ppt/presentation.xml": '<p:sldIdLst><p:sldId id="1" r:id="r2"/><p:sldId id="2" r:id="r1"/></p:sldIdLst>',
    "ppt/_rels/presentation.xml.rels": rels(["r1", "slide", "slides/slide1.xml"], ["r2", "slide", "slides/slide2.xml"]),
    "ppt/slides/slide1.xml": slide("was first"), "ppt/slides/slide2.xml": slide("now first"),
    "ppt/slides/_rels/slide1.xml.rels": rels(["r1", "notesSlide", "../notesSlides/notesSlide1.xml"]),
    "ppt/notesSlides/notesSlide1.xml": '<p:sp><a:p><a:t>speak up</a:t></a:p></p:sp><p:sp><p:ph type="sldNum"/><a:p><a:t>7</a:t></a:p></p:sp>',
  })), "[Slide 1]\nnow first\n\n[Slide 2]\nwas first\n[Speaker notes: speak up]");
});

test("Excel: every visible sheet, values as they are shown, without hidden sheets, rows and columns", async () => {
  assert.equal(await officeText(zip({
    "xl/workbook.xml": '<sheets><sheet name="Plan" r:id="r1"/><sheet name="H" state="hidden" r:id="r2"/></sheets>',
    "xl/_rels/workbook.xml.rels": rels(["r1", "worksheet", "worksheets/sheet1.xml"], ["r2", "worksheet", "worksheets/sheet2.xml"]),
    "xl/sharedStrings.xml": "<sst><si><t>Rent</t></si><si><r><t>two </t></r><r><t>runs</t></r></si></sst>",
    "xl/styles.xml": '<numFmts><numFmt numFmtId="164" formatCode="[$€-2] #,##0.00"/><numFmt numFmtId="165" formatCode="yyyy\\-mm"/></numFmts><cellXfs count="4"><xf numFmtId="0"/><xf numFmtId="164"/><xf numFmtId="10"/><xf numFmtId="165"/></cellXfs>',
    "xl/worksheets/sheet1.xml": '<cols><col min="3" max="3" hidden="1"/></cols><sheetData><row r="2"><c r="A2" t="s"><v>0</v></c><c r="C2"><v>666</v></c><c r="D2" s="1" t="n"><v>12.5</v></c><c r="E2" s="2"><v>0.256</v></c><c r="F2" s="3"><v>46082</v></c></row>'
      + '<row r="3" hidden="1"><c r="A3"><v>666</v></c></row><row r="5"><c r="A5" t="s"><v>1</v></c></row></sheetData>',
    "xl/worksheets/sheet2.xml": '<row r="1"><c r="A1"><v>666</v></c></row>',
  })), '[Sheet "Plan", 2 rows with text; each starts with its row number]\n2: Rent |  | €12.5 | 25.6% | 2026-03-01\n5: two runs');
});

test("the file behind a page is found on the sites that show files, and nowhere else", () => {
  const id = "1InRTZJPbh9P1Qnc1VBB7UxDflXaxNqh";
  for (const [page, file] of [
    [`https://docs.google.com/document/u/1/d/${id}/edit?tab=t.0#heading=h.1`, `https://docs.google.com/document/u/1/d/${id}/export?format=docx`],
    [`https://docs.google.com/spreadsheets/d/${id}/edit#gid=5`, `https://docs.google.com/spreadsheets/d/${id}/export?format=xlsx`],
    [`https://docs.google.com/presentation/d/${id}/edit`, `https://docs.google.com/presentation/d/${id}/export/pptx`],
    [`https://drive.google.com/file/d/${id}/view?usp=sharing&resourcekey=0-a`, `https://drive.google.com/uc?export=download&id=${id}&resourcekey=0-a`],
    ["https://github.com/o/r/blob/main/docs/a%20b.pdf", "https://github.com/o/r/raw/main/docs/a%20b.pdf"],
    ["https://www.dropbox.com/scl/fi/x1/talk.pdf?rlkey=k&dl=0", "https://www.dropbox.com/scl/fi/x1/talk.pdf?rlkey=k&dl=1"],
    ["https://school.instructure.com/courses/12/files/345?module_item_id=6", "https://school.instructure.com/courses/12/files/345/download?download_frd=1"],
    ["https://school.instructure.com/courses/12/files/folder/Week%201?preview=345", "https://school.instructure.com/courses/12/files/345/download?download_frd=1"],
    ["https://view.officeapps.live.com/op/view.aspx?src=https%3A%2F%2Fexample.com%2Fa.docx", "https://example.com/a.docx"],
    ["https://school.sharepoint.com/sites/x/_layouts/15/Doc.aspx?sourcedoc=%7BAB-12%7D&action=default", "https://school.sharepoint.com/sites/x/_layouts/15/download.aspx?UniqueId=AB-12"],
    ["https://example.com/web/viewer.html?file=/files/a.pdf", "https://example.com/files/a.pdf"],
  ]) assert.equal(viewerFile(page)?.url, file, page);
  for (const page of ["https://github.com/o/r/blob/main/a.js", "https://github.com/o/r", "https://docs.google.com/document/u/0/", `https://docs.google.com/document/d/e/2PACX-${id}/pub`, "https://drive.google.com/drive/my-drive",
    "https://school.instructure.com/courses/12/files", "https://example.com/viewer.html?file=https://other.com/a.pdf", "https://view.officeapps.live.com/op/view.aspx?src=file:///etc/passwd", "file:///C:/a.pdf", "chrome://settings", ""]) assert.equal(viewerFile(page), null, page);
});

/** One tab at `url` whose page has the text "Menu", and a server that answers as `answers` says. */
function site(t, url, title, answers) {
  const { chrome, fetch } = globalThis, asked = [];
  t.after(() => { globalThis.chrome = chrome; globalThis.fetch = fetch; });
  globalThis.chrome = {
    tabs: { get: async () => ({ id: 5, url, title, status: "complete" }) },
    scripting: { executeScript: async ({ target, func }) => [{ frameId: 0, result: func.name === "extractPageTextInContent" ? { title, url, text: "Menu", totalChars: 4 } : target.allFrames ? "" : { isPdf: false, isOrdinaryHtml: true, url } }] },
  };
  globalThis.fetch = async (address, { method = "GET", signal } = {}) => {
    signal?.throwIfAborted();
    asked.push(`${method} ${address}`);
    const [type, body, status = 200] = answers[address] ?? ["text/html", "<!DOCTYPE html>Sign in", 200];
    return new Response(method === "HEAD" ? null : body, { status, headers: { "content-type": type } });
  };
  return asked;
}
const G = "https://docs.google.com/document/d/1InRTZJPbh9P1Qnc1VBB7UxDflXaxNqh", PDF = new TextEncoder().encode("%PDF-1.7 rest");

test("a Google document is read whole; as plain text when the file doesn't come; else the page says that it shows only a part", async (t) => {
  site(t, `${G}/edit`, "Plan", { [`${G}/export?format=docx`]: ["application/vnd.x", DOCX] });
  assert.match((await getPageText({ tabId: 5 })).text, /^\[Whole file\]\n# Title\n[\s\S]*\n\n\[The page around the file\]\nMenu$/);
  await assert.rejects(findInPage({ tabId: 5, query: "salt" }), /Use get_page_text/);
  await assert.rejects(fetchDocument({ tabId: 5 }), /not a PDF/);
  site(t, `${G}/edit`, "Plan", { [`${G}/export?format=txt`]: ["text/plain; charset=utf-8", "Plain copy"] });
  const page = await getPageText({ tabId: 5 });
  assert.match(page.text, /^\[Whole file\]\nPlain copy\n/);
  assert.equal(page.totalChars, page.text.length);
  site(t, `${G}/edit`, "Plan", {});
  assert.match((await getPageText({ tabId: 5 })).text, /^\[This page shows a file, and only the part it has loaded is below\..*\]\n\nMenu$/);
});

test("a PDF shown inside a page goes to the document tools; a web page or a video in its place doesn't", async (t) => {
  const page = "https://github.com/o/r/blob/main/a.pdf", raw = "https://github.com/o/r/raw/main/a.pdf";
  site(t, page, "a.pdf", { [raw]: ["application/octet-stream", PDF] });
  const got = await fetchDocument({ tabId: 5 });
  assert.equal(got.url, page);
  assert.equal(atob(got.data), "%PDF-1.7 rest");
  site(t, page, "a.pdf", {});
  await assert.rejects(fetchDocument({ tabId: 5 }), /not a PDF/);
  assert.match((await getPageText({ tabId: 5 })).text, /Menu$/);
  const video = "https://drive.google.com/file/d/1InRTZJPbh9P1Qnc1VBB7UxDflXaxNqh/view";
  site(t, video, "Lecture", { "https://drive.google.com/uc?export=download&id=1InRTZJPbh9P1Qnc1VBB7UxDflXaxNqh": ["video/mp4", new Uint8Array(1000)] });
  await assert.rejects(fetchDocument({ tabId: 5 }), /not a PDF/);
  assert.equal(await viewerFileText(video, "Lecture"), "");
});

test("a direct PDF address that answers with a web page isn't a PDF", async (t) => {
  site(t, "https://example.com/gone.pdf", "Gone", {});
  await assert.rejects(fetchDocument({ tabId: 5 }), /not a PDF/);
  assert.equal((await getPageText({ tabId: 5 })).text, "Menu");
});
