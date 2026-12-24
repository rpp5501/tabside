// Feature 39: attachment type allow-list - binaries are refused, text-like files and images pass.
import { test, expect } from "../fixtures";

// 8x8 solid PNG
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAYAAADED76LAAAAEklEQVR4nGP8z8Dwn4EIwDiqEAA2YgIB8A9bvAAAAABJRU5ErkJggg==", "base64");
const MD = Buffer.from("# Title\n\nbody");
const attached = (answer: string) => JSON.parse(/attachments: (.*)/.exec(answer)![1]).filter((b: any) => b.type !== "text"); // minus the page-text block of the active tab

test("an unsupported binary (.exe) is refused with a banner and no chip", async ({ ext }) => {
  const panel = await ext.openPanel();
  await panel.ready();
  await panel.page.locator("#file-input").setInputFiles({ name: "tool.exe", mimeType: "application/x-msdownload", buffer: Buffer.from("MZ\x90\x00") });
  await expect(panel.banner).toContainText("Can't attach tool.exe: this file type isn't supported.");
  await expect(panel.page.locator("#attachment-chips .att-chip")).toHaveCount(0);
});

test("a .md with an empty mime type and a .png are accepted and sent", async ({ ext }) => {
  const panel = await ext.openPanel();
  await panel.ready();
  // A browser usually reports no type at all for a .md; setInputFiles would fill in text/markdown, so build the File here.
  await panel.page.locator("#file-input").evaluate((input: HTMLInputElement, files: { name: string; type: string; bytes: number[] }[]) => {
    const dt = new DataTransfer();
    for (const f of files) dt.items.add(new File([new Uint8Array(f.bytes)], f.name, { type: f.type }));
    input.files = dt.files;
    input.dispatchEvent(new Event("change", { bubbles: true }));
  }, [{ name: "readme.md", type: "", bytes: [...MD] }, { name: "dot.png", type: "image/png", bytes: [...PNG] }]);
  await expect(panel.page.locator("#attachment-chips .att-chip")).toHaveCount(2);
  await panel.input.fill("what is this? #attach");
  await panel.input.press("Enter");
  expect(attached(await panel.answer())).toEqual([
    { type: "resource", mime: "text/plain", uri: "file:///attachments/readme.md", text: "# Title\n\nbody" },
    { type: "image", mime: "image/png", bytes: PNG.length },
  ]);
});

test("a .csv is accepted and sent as a text resource", async ({ ext }) => {
  const panel = await ext.openPanel();
  await panel.ready();
  await panel.page.locator("#file-input").setInputFiles({ name: "rows.csv", mimeType: "text/csv", buffer: Buffer.from("a,b\n1,2") });
  await expect(panel.page.locator("#attachment-chips .att-chip")).toHaveCount(1);
  await panel.input.fill("read it #attach");
  await panel.input.press("Enter");
  expect(attached(await panel.answer())).toEqual([{ type: "resource", mime: "text/csv", uri: "file:///attachments/rows.csv", text: "a,b\n1,2" }]);
});

test("a .bmp is sent as a PNG or JPEG, a broken one is refused, and .tex and .ipynb go as text", async ({ ext }) => {
  const panel = await ext.openPanel();
  await panel.ready();
  const files = panel.page.locator("#file-input");
  const BMP = Buffer.from("Qk06AAAAAAAAADYAAAAoAAAAAQAAAAEAAAABABgAAAAAAAQAAADEDgAAxA4AAAAAAAAAAAAAAAD/AA==", "base64"); // 1x1 red
  await files.setInputFiles({ name: "broken.bmp", mimeType: "image/bmp", buffer: Buffer.from("BM") });
  await expect(panel.banner).toContainText("Can't attach broken.bmp: the image could not be read.");
  await files.setInputFiles([
    { name: "dot.bmp", mimeType: "image/bmp", buffer: BMP },
    { name: "paper.tex", mimeType: "application/x-tex", buffer: Buffer.from("\\section{A}") },
    { name: "lab.ipynb", mimeType: "", buffer: Buffer.from("{}") },
  ]);
  await expect(panel.page.locator("#attachment-chips .att-chip")).toHaveCount(3);
  await panel.askTimed("#attach");
  const sent = ext.prompts().at(-1)!.blocks.filter((b: any) => b.type !== "text");
  expect(sent[0].mimeType).toMatch(/^image\/(png|jpeg)$/);
  expect(sent.slice(1).map((b: any) => b.resource.text)).toEqual(["\\section{A}", "{}"]);
});
