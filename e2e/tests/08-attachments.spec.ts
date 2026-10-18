// Feature 8: attachments - text, image, PDF (and the limits).
import { test, expect, samplePdfBytes } from "../fixtures";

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
  const chats = await ext.sw.evaluate(async () => (await chrome.storage.local.get("chats")).chats);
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

test("limits: more than 10 files and files over 20 MB are refused with a message", async ({ ext }) => {
  const panel = await ext.openPanel();
  await panel.ready();
  await panel.page.locator("#file-input").setInputFiles({ name: "huge.txt", mimeType: "text/plain", buffer: Buffer.alloc(21 * 1024 * 1024, 97) });
  await expect(panel.banner).toContainText("exceeds the 20 MB limit");
  await expect(panel.page.locator("#attachment-chips .att-chip")).toHaveCount(0);
  await panel.page.locator("#banner-close").dispatchEvent("click");
  const eleven = Array.from({ length: 11 }, (_, i) => ({ name: `f${i}.txt`, mimeType: "text/plain", buffer: Buffer.from("x") }));
  await panel.page.locator("#file-input").setInputFiles(eleven);
  await expect(panel.banner).toContainText("Maximum 10 attachments");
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
