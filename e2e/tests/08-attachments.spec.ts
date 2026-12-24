// Feature 8: attachments - text, image, PDF (and the limits).
import { test, expect, samplePdfBytes, metric, bigFile, savedChats } from "../fixtures";
import { crc32, deflateSync } from "node:zlib";
import { randomBytes } from "node:crypto";

// 8x8 solid PNG
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAYAAADED76LAAAAEklEQVR4nGP8z8Dwn4EIwDiqEAA2YgIB8A9bvAAAAABJRU5ErkJggg==", "base64");
const attached = (answer: string) => JSON.parse(/attachments: (.*)/.exec(answer)![1]).filter((b: any) => b.type !== "text"); // minus the page-text block of the active tab

test("a text file is sent as an embedded text resource and shown on the message", async ({ ext }) => {
  const panel = await ext.openPanel();
  await panel.ready();
  await panel.page.locator("#file-input").setInputFiles({ name: "notes.txt", mimeType: "text/plain", buffer: Buffer.from("hello attachment\nline two") });
  await expect(panel.page.locator("#attachment-chips .att-chip")).toHaveCount(1);
  await expect(panel.page.locator("#attachment-chips .att-name")).toHaveText("notes.txt");
  await expect(panel.page.locator("#attachment-chips .att-size")).toHaveText("25 B");
  await panel.input.fill("read the file #attach");
  await panel.input.press("Enter");
  const answer = await panel.answer();
  expect(attached(answer)).toEqual([{ type: "resource", mime: "text/plain", uri: "file:///attachments/notes.txt", text: "hello attachment\nline two" }]);
  await expect(panel.user.last().locator(".msg-file-pill")).toContainText("notes.txt");
  await expect(panel.page.locator("#attachment-chips")).toBeHidden(); // cleared after sending
  // Attachments are stored in the history entry by name only, never as content.
  const chats = await savedChats(ext.sw);
  expect(chats[0].messages[0].attachments).toEqual([{ name: "notes.txt", kind: "file" }]);
});

test("an image is attached with a thumbnail and arrives as an image block; chips can be removed", async ({ ext }) => {
  const panel = await ext.openPanel();
  await panel.ready();
  await panel.page.locator("#file-input").setInputFiles([{ name: "dot.png", mimeType: "image/png", buffer: PNG }, { name: "drop.txt", mimeType: "text/plain", buffer: Buffer.from("x") }]);
  await expect(panel.page.locator("#attachment-chips .att-chip")).toHaveCount(2);
  await expect(panel.page.locator("#attachment-chips img.att-thumb")).toHaveCount(1);
  await panel.press(panel.page.locator("#attachment-chips .att-chip", { hasText: "drop.txt" }).locator(".att-del"));
  await expect(panel.page.locator("#attachment-chips .att-chip")).toHaveCount(1);
  await panel.input.fill("what is this? #attach");
  await panel.input.press("Enter");
  expect(attached(await panel.answer())).toEqual([{ type: "image", mime: "image/png", bytes: PNG.length }]);
  await expect(panel.user.last().locator("img.msg-thumb")).toHaveCount(1);
  // An attachment alone (no text) can be sent.
  await panel.page.locator("#file-input").setInputFiles({ name: "only.txt", mimeType: "text/plain", buffer: Buffer.from("only") });
  await expect(panel.send).toBeEnabled();
  await panel.input.press("Enter").catch(() => {});
  await panel.press(panel.send);
  await expect(panel.user).toHaveCount(2);
});

test("a PDF attachment is converted by the helper: document_ready, and its section goes into the prompt", async ({ ext }) => {
  const panel = await ext.openPanel();
  await panel.ready();
  await panel.page.locator("#file-input").setInputFiles({ name: "paper.pdf", mimeType: "application/pdf", buffer: await samplePdfBytes() });
  await panel.input.fill("summarize 7.2");
  await panel.arm();
  await panel.input.press("Enter");
  await panel.turnMarks();
  await expect(panel.page.locator(".doc-ready-chip")).toHaveText(/Converted: .* \(4 pages\)/);
  const blocks = ext.prompts().at(-1)!.blocks;
  expect(blocks.some((b: any) => b.type === "resource" && b.resource.text.includes("Support vector machines find the maximum margin"))).toBe(true);
  expect(blocks.some((b: any) => b.type === "resource" && b.resource.mimeType === "application/pdf")).toBe(false); // the raw PDF is not forwarded, only the converted section
  expect(ext.nm("document_ready", "out")[0].msg).toMatchObject({ pages: 4, source: "paper.pdf" });
});

// An incompressible RGB PNG of about `mb` MB (stored deflate blocks, so no time is spent compressing noise).
function noisePng(w: number, h: number) {
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) randomBytes(w * 3).copy(raw, y * (w * 3 + 1) + 1);
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    const out = Buffer.alloc(12 + data.length);
    out.writeUInt32BE(data.length, 0); body.copy(out, 4); out.writeUInt32BE(crc32(body), 8 + data.length);
    return out;
  };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  return Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(raw, { level: 0 })), chunk("IEND", Buffer.alloc(0))]);
}
const jpegSize = (b: Buffer) => { // dimensions from the first SOF marker
  for (let i = 2; i < b.length;) { const m = b[i + 1]; if (m >= 0xc0 && m <= 0xc3) return { h: b.readUInt16BE(i + 5), w: b.readUInt16BE(i + 7) }; i += 2 + b.readUInt16BE(i + 2); }
  throw new Error("no SOF");
};

test("a 30 MB image is accepted, downscaled to <= 2000 px as JPEG, and sent", async ({ ext }) => {
  const big = noisePng(3600, 3000);
  expect(big.length).toBeGreaterThan(30 * 1000 * 1000);
  const panel = await ext.openPanel();
  await panel.ready();
  const t0 = Date.now();
  await panel.page.locator("#file-input").setInputFiles({ name: "huge.png", mimeType: "image/png", buffer: big });
  await expect(panel.page.locator("#attachment-chips .att-chip")).toHaveCount(1, { timeout: 30_000 });
  metric("attachments", "30 MB image: attach -> downscaled chip", Date.now() - t0);
  await expect(panel.page.locator("#attachment-chips .att-name")).toHaveText("huge.jpg");
  await panel.input.fill("what is this? #attach");
  await panel.input.press("Enter");
  const answer = await panel.answer();
  const [img] = ext.prompts().at(-1)!.blocks.filter((b: any) => b.type === "image");
  const jpg = Buffer.from(img.data, "base64");
  expect(img.mimeType).toBe("image/jpeg");
  expect(jpg.length).toBeLessThan(20 * 1024 * 1024);
  expect(jpegSize(jpg)).toEqual({ w: 2000, h: Math.round(3000 * 2000 / 3600) });
  expect(answer).toBeTruthy();
});

test("a 90 MB PDF attachment goes to the helper in pieces and is converted; over 100 MB is refused", async ({ ext }) => {
  test.setTimeout(150_000);
  const panel = await ext.openPanel();
  await panel.ready();
  await panel.page.locator("#file-input").setInputFiles(bigFile("big.pdf", 90 * 1024 * 1024, 32, await samplePdfBytes()));
  await expect(panel.page.locator("#attachment-chips .att-chip")).toHaveCount(1);
  await panel.input.fill("summarize 7.2");
  await panel.arm();
  await panel.input.press("Enter");
  const t0 = Date.now();
  await panel.turnMarks(90_000);
  await expect(panel.page.locator(".doc-ready-chip")).toHaveText(/Converted: .* \(4 pages\)/, { timeout: 60_000 });
  metric("attachments", "90 MB PDF: send -> converted (incl. test-side NM tap)", Date.now() - t0);
  expect(ext.nm("upload_part", "in").length).toBe(8); // ~90 MB in 12 MB pieces, each far below the 64 MiB native-message cap
  await panel.page.locator("#file-input").setInputFiles(bigFile("bigger.pdf", 101 * 1024 * 1024, 32));
  await expect(panel.banner).toContainText("exceeds the 100 MB limit");
});

test("limits: more than 10 files and files over 100 MB are refused with a message", async ({ ext }) => {
  const panel = await ext.openPanel();
  await panel.ready();
  await panel.page.locator("#file-input").setInputFiles(bigFile("huge.txt", 101 * 1024 * 1024, 97));
  await expect(panel.banner).toContainText("exceeds the 100 MB limit");
  await expect(panel.page.locator("#attachment-chips .att-chip")).toHaveCount(0);
  await panel.page.locator("#banner-close").dispatchEvent("click");
  const eleven = Array.from({ length: 11 }, (_, i) => ({ name: `f${i}.txt`, mimeType: "text/plain", buffer: Buffer.from("x") }));
  await panel.page.locator("#file-input").setInputFiles(eleven);
  await expect(panel.banner).toContainText("Maximum 10 attachments");
});

test("ten 8 MB files, and images behind them, fit through the native-message cap together", async ({ ext }) => {
  test.setTimeout(120_000);
  const panel = await ext.openPanel();
  await panel.ready();
  await panel.page.locator("#file-input").setInputFiles(Array.from({ length: 9 }, (_, i) => bigFile(`f${i}.txt`, 8_000_000, 97, Buffer.from(`FILE-${i}-START `))));
  await expect(panel.page.locator("#attachment-chips .att-chip")).toHaveCount(9);
  await panel.page.locator("#file-input").setInputFiles({ name: "dot.png", mimeType: "image/png", buffer: Buffer.concat([PNG, Buffer.alloc(5_000_000)]) });
  await expect(panel.page.locator("#attachment-chips .att-chip")).toHaveCount(10);
  await panel.input.fill("read them");
  await panel.input.press("Enter");
  await panel.answer(90_000);
  const blocks = ext.prompts().at(-1)!.blocks, sent = JSON.stringify(blocks);
  for (let i = 0; i < 9; i++) expect(sent).toContain(`FILE-${i}-START`);
  expect(blocks.filter((b: any) => b.type === "image")).toHaveLength(1);
  expect(panel.errors).toEqual([]);
});

test.describe("provider without image input", () => {
  test.use({ setup: { flags: { claude: "no-image" }, config: {}, sync: {}, noHost: false, args: [] } });
  test("images are refused up front and the attach button says why", async ({ ext }) => {
    const panel = await ext.openPanel();
    await panel.ready();
    await expect(panel.attach).toHaveAttribute("title", /does not support images/);
    await expect(panel.share).toBeDisabled();
    await panel.page.locator("#file-input").setInputFiles({ name: "dot.png", mimeType: "image/png", buffer: PNG });
    await expect(panel.banner).toContainText("not supported by the current provider");
    await expect(panel.page.locator("#attachment-chips .att-chip")).toHaveCount(0);
  });
});

test("a 30 MB text file goes to the helper in pieces and reaches the AI trimmed to its context budget, with a note", async ({ ext }) => {
  test.setTimeout(120_000);
  const panel = await ext.openPanel();
  await panel.ready();
  const text = "LARGE-TEXT-START " + "word ".repeat(6 * 1024 * 1024); // ~30 MB
  await panel.page.locator("#file-input").setInputFiles({ name: "notes.txt", mimeType: "text/plain", buffer: Buffer.from(text) });
  await expect(panel.page.locator("#attachment-chips .att-chip")).toHaveCount(1);
  await panel.input.fill("what does it start with?");
  await panel.input.press("Enter");
  await panel.answer(60_000);
  expect(ext.nm("upload_part", "in")).toHaveLength(3); // 30 MB in 12 MB pieces
  const res = ext.prompts().at(-1)!.blocks.find((b: any) => b.type === "resource" && b.resource.uri.includes("notes.txt"));
  expect(res.resource.text.startsWith("LARGE-TEXT-START")).toBe(true);
  expect(res.resource.text).toMatch(/\[Truncated: the first \d+ of \d+ characters of notes\.txt\.\]$/);
  expect(panel.errors).toEqual([]);
});
