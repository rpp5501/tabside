// Some sites show a file as pictures, or only its first pages. These functions find the file behind such a page and read it
// with the user's own sign-in, exactly as the site's Download button would. A file its owner keeps from being downloaded stays unread.

const MAX_FILE = 40 * 1024 * 1024, MAX_PART = 60_000_000, MAX_TEXT = 2_000_000, ANSWER_MS = 8_000;

/** The download address of the file a viewer page shows ({ url }), with { google, text } for Google's editors, or null for any other page. */
export function viewerFile(address) {
  let u;
  try { u = new URL(address); } catch { return null; }
  if (u.protocol !== "https:" && u.protocol !== "http:") return null;
  const path = u.pathname, host = u.hostname;
  let m;
  if (host === "docs.google.com" && (m = path.match(/^((?:\/a\/[^/]+)?\/(document|spreadsheets|presentation)(?:\/u\/\d+)?\/d\/[\w-]{20,})(?:\/|$)/))) {
    const base = u.origin + m[1];
    if (m[2] === "presentation") return { google: true, url: `${base}/export/pptx`, text: `${base}/export/txt` };
    return m[2] === "document" ? { google: true, url: `${base}/export?format=docx`, text: `${base}/export?format=txt` } : { google: true, url: `${base}/export?format=xlsx` };
  }
  if (host === "drive.google.com" && (m = path.match(/^\/file\/(?:u\/(\d+)\/)?d\/([\w-]{20,})/))) {
    const key = u.searchParams.get("resourcekey"), user = m[1] ?? u.searchParams.get("authuser");
    return { url: `https://drive.google.com/uc?export=download&id=${m[2]}${key ? `&resourcekey=${encodeURIComponent(key)}` : ""}${user ? `&authuser=${encodeURIComponent(user)}` : ""}` };
  }
  const isFile = /\.(pdf|docx|pptx|xlsx)$/i;
  if (host === "github.com" && (m = path.match(/^(\/[^/]+\/[^/]+)\/blob\/(.+)$/)) && isFile.test(path)) return { url: `${u.origin}${m[1]}/raw/${m[2]}` };
  if (host === "www.dropbox.com" && /^\/(scl\/fi|s)\//.test(path) && isFile.test(path)) {
    u.searchParams.set("dl", "1");
    return { url: u.href };
  }
  if (host.endsWith(".instructure.com") && (m = path.match(/^(\/(?:courses|groups|users)\/\d+)?\/files\/(\d+)\/?$/) || (/\/files(\/|$)/.test(path) && /^\d+$/.test(u.searchParams.get("preview") ?? "") && [0, path.match(/^\/(?:courses|groups|users)\/\d+/)?.[0], u.searchParams.get("preview")]))) {
    return { url: `${u.origin}${m[1] ?? ""}/files/${m[2]}/download?download_frd=1` };
  }
  // Word, Excel and PowerPoint on the web: Microsoft's public viewer, and SharePoint or OneDrive for work and school.
  if (host === "view.officeapps.live.com" && /^https?:/.test(u.searchParams.get("src") ?? "")) return { url: u.searchParams.get("src"), credentials: "omit" }; // that viewer shows public files only
  if (host.endsWith(".sharepoint.com") && (m = path.match(/^(.*\/_layouts\/15)\/(?:doc|wopiframe\w*)\.aspx$/i)) && u.searchParams.get("sourcedoc")) {
    return { url: `${u.origin}${m[1]}/download.aspx?UniqueId=${encodeURIComponent(u.searchParams.get("sourcedoc").replace(/[{}]/g, ""))}` };
  }
  // The PDF.js viewer that many sites host themselves; only for a file of the same site.
  if (/\/viewer\.html$/.test(path) && u.searchParams.get("file")) {
    try { const file = new URL(u.searchParams.get("file"), u); if (file.origin === u.origin) return { url: file.href }; } catch { /* not an address */ }
  }
  return null;
}

export const isPdfBytes = (bytes) => new TextDecoder("latin1").decode(bytes.subarray(0, 1024)).includes("%PDF-");

/** Downloads a file, giving up as soon as its first bytes show another kind than `wanted` accepts. Undefined if it can't be had. */
async function download(url, wanted, signal, credentials = "include") {
  const response = await fetch(url, { credentials, signal });
  if (!response.ok || !response.body || Number(response.headers.get("content-length")) > MAX_FILE) { await response.body?.cancel(); return; }
  const reader = response.body.getReader(), chunks = [];
  let size = 0, checked = false;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    size += value.length;
    if (size > MAX_FILE) { await reader.cancel(); return; }
    if (!checked && size >= 4) {
      checked = true;
      if (!wanted(new Uint8Array(await new Blob(chunks).arrayBuffer()), response)) { await reader.cancel(); return; }
    }
  }
  return checked ? new Uint8Array(await new Blob(chunks).arrayBuffer()) : undefined;
}

/** The whole text of the Google document, or Office file, that a page shows; "" when there is none or it can't be had. */
export async function viewerFileText(address, title = "") {
  const file = viewerFile(address);
  if (!file || (!file.google && /\.pdf\b/i.test(`${title} ${file.url}`))) return ""; // PDFs are read by the document tools
  const signal = AbortSignal.timeout(ANSWER_MS);
  const office = download(file.url, (b) => b[0] === 0x50 && b[1] === 0x4b && b[2] === 3, signal, file.credentials).then((b) => b && officeText(b)).catch(() => undefined);
  // A deck full of pictures can take too long as a file; Google's plain text is small.
  const plain = file.text ? download(file.text, (_, r) => /^text\/plain/i.test(r.headers.get("content-type") ?? ""), signal).then((b) => b && new TextDecoder().decode(b)).catch(() => undefined) : undefined;
  const text = ((await office) || (await plain) || "").trim();
  if (!text) return "";
  return `[Whole file]\n${text.length > MAX_TEXT ? `${text.slice(0, MAX_TEXT)}\n[cut here: the file has ${text.length} characters]` : text}`;
}

/** The parts of a ZIP file by name; each is unpacked when asked for. */
function unzip(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength), parts = new Map();
  let end = bytes.length - 22;
  while (end >= 0 && view.getUint32(end, true) !== 0x06054b50) end--;
  if (end < 0) throw new Error("not a ZIP file");
  for (let i = view.getUint16(end + 10, true), at = view.getUint32(end + 16, true); i > 0; i--) {
    if (view.getUint32(at, true) !== 0x02014b50) break;
    const nameLength = view.getUint16(at + 28, true);
    parts.set(new TextDecoder().decode(bytes.subarray(at + 46, at + 46 + nameLength)), { packed: view.getUint16(at + 10, true) === 8, size: view.getUint32(at + 20, true), full: view.getUint32(at + 24, true), start: view.getUint32(at + 42, true) });
    at += 46 + nameLength + view.getUint16(at + 30, true) + view.getUint16(at + 32, true);
  }
  return async (name) => {
    const part = parts.get(name);
    if (!part || part.full > MAX_PART) return "";
    const from = part.start + 30 + view.getUint16(part.start + 26, true) + view.getUint16(part.start + 28, true);
    const stream = new Blob([bytes.subarray(from, from + part.size)]).stream();
    if (!part.packed) return new Response(stream).text();
    // The stated size can lie, so count what comes out.
    const reader = stream.pipeThrough(new DecompressionStream("deflate-raw")).getReader(), chunks = [];
    for (let size = 0; ;) {
      const { done, value } = await reader.read();
      if (done) return new Blob(chunks).text();
      size += value.length;
      if (size > MAX_PART) { await reader.cancel(); return ""; }
      chunks.push(value);
    }
  };
}

const ENTITIES = { lt: "<", gt: ">", amp: "&", quot: '"', apos: "'" };
const plain = (s) => s.replace(/&(?:#x([\da-f]+)|#(\d+)|(\w+));/gi, (all, hex, dec, name) => {
  if (name) return ENTITIES[name] ?? all;
  try { return String.fromCodePoint(parseInt(hex ?? dec, hex ? 16 : 10)); } catch { return all; }
});
const attribute = (tag, name) => plain(tag.match(new RegExp(`\\s${name}="([^"]*)"`))?.[1] ?? "");

/** Word and PowerPoint text: one line per paragraph, one per table row. `extra` is asked first about each tag. */
function flow(xml, extra) {
  let out = "", inText = false, table = 0, line = "";
  const cells = [];
  const put = (s) => { if (cells.length) cells[cells.length - 1].text += s; else line += s; };
  const endLine = () => { if (cells.length) { if (cells.at(-1).text && !cells.at(-1).text.endsWith(" ")) cells.at(-1).text += " "; } else { out += `${line.trimEnd()}\n`; line = ""; } };
  for (const [, tag, text] of xml.matchAll(/<([^>]+)>([^<]*)/g)) {
    const name = tag.match(/^\/?[\w:]+/)?.[0];
    if (extra?.(name, tag, put) === false) continue;
    switch (name) {
      case "w:t": case "a:t": inText = !tag.endsWith("/"); if (inText) put(plain(text)); break;
      case "w:tab": case "a:tab": if (!inText) put("\t"); break;
      case "w:br": case "w:cr": case "a:br": put(cells.length ? " " : "\n"); break;
      case "/w:t": case "/a:t": inText = false; break;
      case "/w:p": case "/a:p": endLine(); break;
      case "w:tr": case "a:tr": if (!tag.endsWith("/")) cells.push({ row: [], text: "" }); break;
      case "/w:tc": case "/a:tc": { const c = cells.at(-1); if (c) { c.row.push(c.text.trim()); c.text = ""; } break; }
      case "/w:tr": case "/a:tr": { const c = cells.pop(); if (c) { put(c.row.join(" | ")); endLine(); } break; }
    }
  }
  return (out + line).replace(/\n{3,}/g, "\n\n").trim();
}

const relations = (xml, folder) => new Map([...xml.matchAll(/<Relationship\s[^>]+>/g)].map(([tag]) => {
  const target = attribute(tag, "Target");
  return [attribute(tag, "Id"), { type: attribute(tag, "Type").split("/").pop(), path: target.startsWith("/") ? target.slice(1) : new URL(target, `http://x/${folder}/`).pathname.slice(1) }];
}));

async function wordText(part) {
  const xml = await part("word/document.xml");
  // Text that Word itself hides or marks as deleted isn't on the page. Text boxes are stored twice; the second copy is a fallback.
  const body = xml.replace(/<mc:Fallback>[\s\S]*?<\/mc:Fallback>/g, "").replace(/<w:r[ >](?:(?!<\/w:r>)[\s\S])*?<w:vanish\/>[\s\S]*?<\/w:r>/g, "");
  const notes = (name, tag, put) => {
    if (name === "w:pStyle") { const level = attribute(tag, "w:val").match(/^(?:Heading|heading ?)([1-6])$/)?.[1]; put(level ? `${"#".repeat(+level)} ` : /^List ?(Bullet|Number)/i.test(attribute(tag, "w:val")) ? "- " : ""); }
    else if (name === "w:numPr" && !tag.startsWith("/")) put("- ");
    else if (name === "w:footnoteReference" || name === "w:endnoteReference") put(`[note ${attribute(tag, "w:id")}]`);
    else if (name === "w14:checked") put(attribute(tag, "w14:val") === "1" ? "[x] " : "[ ] ");
  };
  const lists = async (file, item, label) => [...(await part(file)).matchAll(new RegExp(`<w:${item}\\s([^>]*)>([\\s\\S]*?)</w:${item}>`, "g"))]
    .map(([, tag, inner]) => [` ${tag}`, flow(inner)]).filter(([tag, text]) => text && !/w:type="/.test(tag)).map(([tag, text]) => `[${label(tag)}: ${text}]`);
  const more = [...await lists("word/footnotes.xml", "footnote", (t) => `Note ${attribute(t, "w:id")}`), ...await lists("word/endnotes.xml", "endnote", (t) => `Note ${attribute(t, "w:id")}`),
    ...await lists("word/comments.xml", "comment", (t) => `Comment by ${attribute(t, "w:author") || "someone"}`)];
  return [flow(body, notes).replace(/^((?:.* \| )?)(?:- ){2,}/gm, "$1- "), ...more].join("\n");
}

async function slidesText(part) {
  const links = relations(await part("ppt/_rels/presentation.xml.rels"), "ppt"), slides = [];
  for (const [tag] of (await part("ppt/presentation.xml")).matchAll(/<p:sldId\s[^>]+>/g)) {
    const path = links.get(attribute(tag, "r:id"))?.path;
    if (!path) continue;
    const xml = await part(path);
    const notes = [...relations(await part(path.replace(/([^/]+)$/, "_rels/$1.rels")), "ppt/slides").values()].find((r) => r.type === "notesSlide");
    const said = notes ? flow((await part(notes.path)).replace(/<p:sp>(?:(?!<\/p:sp>)[\s\S])*?type="(?:sldNum|hdr|dt|ftr)"[\s\S]*?<\/p:sp>/g, "")) : "";
    slides.push(`[Slide ${slides.length + 1}${/<p:sld\s[^>]*show="0"/.test(xml) ? ", hidden" : ""}]\n${flow(xml.replace(/<mc:Fallback>[\s\S]*?<\/mc:Fallback>/g, "")) || "(no text)"}${said ? `\n[Speaker notes: ${said}]` : ""}`);
  }
  return slides.join("\n\n");
}

const DATE_FORMATS = new Set([14, 15, 16, 17, 18, 19, 20, 21, 22, 45, 46, 47]);

async function sheetsText(part) {
  const links = relations(await part("xl/_rels/workbook.xml.rels"), "xl"), book = await part("xl/workbook.xml"), styles = await part("xl/styles.xml");
  const words = [...(await part("xl/sharedStrings.xml")).matchAll(/<si>([\s\S]*?)<\/si>|<si\/>/g)].map(([, s = ""]) => [...s.replace(/<rPh[\s\S]*?<\/rPh>/g, "").matchAll(/<t(?:\s[^>]*)?>([^<]*)/g)].map((t) => plain(t[1])).join(""));
  const codes = new Map([...styles.matchAll(/<numFmt\s[^>]+>/g)].map(([t]) => [+attribute(t, "numFmtId"), attribute(t, "formatCode").replace(/\\(.)/g, '"$1"').replace(/\[\$([^\]-]*)[^\]]*\]/g, '"$1"')]));
  const formats = [...(styles.match(/<cellXfs[\s\S]*?<\/cellXfs>/)?.[0] ?? "").matchAll(/<xf\s[^>]*>/g)].map(([t]) => {
    const id = +attribute(t, "numFmtId"), code = codes.get(id) ?? "", bare = code.replace(/"[^"]*"|\[[^\]]*\]/g, "");
    if (DATE_FORMATS.has(id) || /[dyhs]/i.test(bare)) return { date: true };
    return { percent: id === 9 || id === 10 || bare.includes("%"), money: code.match(/[$€£¥₹]/)?.[0] ?? "" };
  });
  const early = /<workbookPr[^>]*date1904="(1|true)"/.test(book) ? 24107 : 25569; // days from the file's day 0 to 1970
  const show = (value, format) => {
    const n = Number(value);
    if (value === "" || !Number.isFinite(n) || !format) return value;
    if (format.date) {
      const when = new Date(Math.round((n - early) * 86400) * 1000);
      if (Number.isNaN(when.getTime())) return value;
      const [day, time] = when.toISOString().slice(0, 19).split("T");
      return n < 1 ? time : time === "00:00:00" ? day : `${day} ${time}`;
    }
    const round = String(Number((format.percent ? n * 100 : n).toPrecision(12)));
    return format.percent ? `${round}%` : format.money ? (n < 0 ? `-${format.money}${round.slice(1)}` : format.money + round) : round;
  };
  const sheets = [];
  for (const [tag] of book.matchAll(/<sheet\s[^>]+>/g)) {
    const name = attribute(tag, "name");
    if (/^(hidden|veryHidden)$/.test(attribute(tag, "state"))) continue; // what the page hides isn't told
    const xml = await part(links.get(attribute(tag, "r:id"))?.path);
    const hidden = [...xml.matchAll(/<col\s[^>]*>/g)].map(([t]) => t).filter((t) => /^(1|true)$/.test(attribute(t, "hidden"))).map((t) => [+attribute(t, "min"), +attribute(t, "max")]);
    const rows = [];
    let last = 0;
    for (const [, rowTag, inner = ""] of xml.matchAll(/<row(\s[^>]*?)?(?:\/>|>([\s\S]*?)<\/row>)/g)) {
      last = +attribute(rowTag ?? "", "r") || last + 1;
      if (/^(1|true)$/.test(attribute(rowTag ?? "", "hidden"))) continue;
      const cells = [];
      let column = 0;
      for (const [, cellTag, body = ""] of inner.matchAll(/<c(\s[^>]*?)?(?:\/>|>([\s\S]*?)<\/c>)/g)) {
        const letters = attribute(cellTag ?? "", "r").match(/^[A-Z]{1,3}/)?.[0];
        column = letters ? [...letters].reduce((n, l) => n * 26 + l.charCodeAt(0) - 64, 0) : column + 1;
        if (hidden.some(([from, to]) => column >= from && column <= to)) continue;
        const type = attribute(cellTag ?? "", "t"), raw = plain(body.match(/<v[^>]*>([^<]*)/)?.[1] ?? "");
        const value = type === "s" ? words[+raw] ?? "" : type === "inlineStr" ? [...body.matchAll(/<t(?:\s[^>]*)?>([^<]*)/g)].map((t) => plain(t[1])).join("") : type === "b" ? (raw === "1" ? "TRUE" : "FALSE") : type && type !== "n" ? raw : show(raw, formats[+attribute(cellTag ?? "", "s")]);
        if (value !== "") cells[column - 1] = value.replace(/\s*\n\s*/g, " / ");
      }
      if (cells.length) rows.push(`${last}: ${Array.from(cells, (c, i) => (hidden.some(([from, to]) => i + 1 >= from && i + 1 <= to) ? null : c ?? "")).filter((c) => c !== null).join(" | ")}`);
    }
    sheets.push(`[Sheet "${name}", ${rows.length} rows with text; each starts with its row number]\n${rows.join("\n")}`);
  }
  return sheets.join("\n\n");
}

/** Text of a .docx, .pptx or .xlsx file; "" for any other ZIP file. */
export async function officeText(bytes) {
  const part = unzip(bytes);
  if (await part("word/document.xml")) return wordText(part);
  if (await part("ppt/presentation.xml")) return slidesText(part);
  if (await part("xl/workbook.xml")) return sheetsText(part);
  return "";
}
