// Two local origins (A and B, different ports) serving the 30-sites fixtures plus generated pages.
import { createServer } from "node:http";
import { readFileSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { samplePdf } from "../make-pdf.mjs";

export const DIR = dirname(fileURLToPath(import.meta.url));
const para = (i: number) => `Paragraph ${i} of the long article talks about harbours, ferries and tide tables in some detail, filler filler filler.`;
/** Unique sentences inserted once the article has reached this many characters; the article is ~262 KB. */
export const LONG_FACTS: Record<string, number> = { "LONG-FACT-AT-0": 0, "LONG-FACT-AT-20K": 20_000, "LONG-FACT-AT-100K": 100_000, "LONG-FACT-AT-190K": 190_000, "LONG-FACT-AT-250K": 250_000 };
function longArticle() {
  const entries = Object.entries(LONG_FACTS);
  let body = "", n = 0, next = 0;
  while (body.length < 262_000) {
    if (next < entries.length && body.length >= entries[next][1]) body += `<p>${entries[next++][0]}</p>\n`;
    body += `<p>${para(n++)}</p>\n`;
  }
  return `<!doctype html><html><head><meta charset="utf-8"><title>Long Article</title></head><body><article><h1>Long</h1>${body}</article></body></html>`;
}
function links() {
  let a = "";
  for (let i = 0; i < 5000; i++) a += `<li><a href="/x/${i}">Link number ${i}</a></li>`;
  return `<!doctype html><html><head><meta charset="utf-8"><title>Links Page</title></head><body><main><p>LINKS-TOP-FACT-7007</p><ul>${a}</ul><p>LINKS-BOTTOM-FACT-7008</p></main></body></html>`;
}
// Shift_JIS bytes for the katakana/kanji "東京タワー"; windows-1252 bytes for "café naïve jalapeño €".
const SJIS_BODY = Buffer.concat([Buffer.from("<!doctype html><html><head><title>Sjis Page</title></head><body><main><p>SJIS-FACT "), Buffer.from([0x93, 0x8c, 0x8b, 0x9e, 0x83, 0x5e, 0x83, 0x8f, 0x81, 0x5b]), Buffer.from("</p></main></body></html>")]);
const LATIN1_BODY = Buffer.concat([Buffer.from("<!doctype html><html><head><title>Latin1 Page</title></head><body><main><p>LATIN1-FACT caf"), Buffer.from([0xe9, 0x20, 0x6e, 0x61, 0xef, 0x76, 0x65, 0x20, 0x6a, 0x61, 0x6c, 0x61, 0x70, 0x65, 0xf1, 0x6f, 0x20, 0x80]), Buffer.from("</p></main></body></html>")]);

const BLUE_PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAMgAAABkCAIAAABM5OhcAAAAyElEQVR42u3SMREAAAjEsAf/nsEEA0MioddKJnCtJcBYGAtjgbEwFsYCY2EsjAXGwlgYC4yFsTAWGAtjYSwwFsbCWGAsjIWxwFgYC2OBsTAWxgJjYSyMBcbCWBgLjIWxMBYYC2NhLDAWxsJYYCyMhbHAWBgLY4GxMBbGAmNhLIwFxsJYGAuMhbEwFhgLY2EsMBbGwlhgLIyFscBYGAtjgbEwFsYCY2EsjAXGwlgYC4yFsTAWxgJjYSyMBcbCWBgLjIWxMBYYi98WiK0Bx59S0YsAAAAASUVORK5CYII=", "base64"); // 200 x 100

export interface Sites30 { a: string; b: string; hits: string[]; close(): Promise<void> }
export async function startSites30(): Promise<Sites30> {
  const origins = { a: "", b: "" };
  const hits: string[] = [];
  const pdf = await samplePdf();
  let once = 0; // a picture its site gives out only once
  const handler = (req: any, res: any) => {
    const u = new URL(req.url ?? "/", "http://x"); const path = u.pathname; hits.push(`${req.method} ${req.url}`);
    const send = (body: string | Buffer, type = "text/html; charset=utf-8", extra: Record<string, string> = {}) => res.writeHead(200, { "Content-Type": type, ...extra }).end(body);
    if (path === "/long.html") return send(longArticle());
    // Frames as adverts leave them: no answer at all, a page that never ends, and one that waits for its script.
    if (path === "/never") return;
    if (path === "/drip.html") return res.writeHead(200, { "Content-Type": "text/html" }).write("<p>DRIP-FACT-97</p>");
    if (path === "/waits.html") return send(`<p>WAITS-FACT-98</p><script src="/never"></script>`);
    if (/^\/(red|grey-placeholder)\.svg$/.test(path)) return send('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 20"><rect width="40" height="20" fill="#f00"/></svg>', "image/svg+xml");
    if (path === "/once.png") return once++ ? res.writeHead(410).end() : send(BLUE_PNG, "image/png", { "Cache-Control": "no-store" });
    if (path === "/late.png") return /sid=ok/.test(req.headers.cookie ?? "") ? send(BLUE_PNG, "image/png") : res.writeHead(403).end();
    if (path === "/book.pdf") return send(pdf, "application/octet-stream");
    if (path === "/links.html") return send(links());
    if (path === "/order.js") return send(`place.onclick=()=>{if(zip.value.startsWith("995"))members.textContent="ORDER-FACT-91";send({csrfToken:"SECRET-CODE"})}`, "text/javascript");
    if (path === "/buttons.js") return send(`(()=>{const out=(t)=>{document.title=t},b=document.getElementById("r1"),odd=document.querySelector("main"),save=()=>{out("SAVE-FACT-93");fetch("/api/save",{method:"POST",headers:{authorization:"Bearer SECRET-HANDLER-0123456789"}})};
      Object.defineProperty(b,"__reactProps$ab",{value:{onClick:save},enumerable:true});b.addEventListener("click",(...e)=>{b.__reactProps$ab.onClick(...e)});
      const kinds={"odd-widget":{run:"ODD-FACT-94",apiKey:"SECRET-NEAR-0123456789"}};odd.addEventListener("click",(e)=>{for(const k in kinds)if(e.target.className===k)out(kinds[k].run)});
      const around={onRemove:(id)=>{if(id){out("GIVEN-FACT-95");fetch("/api/remove",{method:"DELETE"})}}},del=document.getElementById("r2"),click=(({onRemove})=>()=>{onRemove("r2")})(around);
      Object.assign(del,{"__reactProps$ab":{onClick:click},"__reactFiber$ab":{return:{memoizedProps:around,return:null}}})})()`, "text/javascript");
    if (path === "/api/members") return res.writeHead(503).end();
    if (path === "/api/usage") return send('{"used":"USAGE-FACT-92","api_key":"SECRET-ANSWER"}', "application/json", { "Cache-Control": "max-age=600" });
    if (path === "/sjis.html") return send(SJIS_BODY, "text/html; charset=Shift_JIS");
    if (path === "/latin1.html") return send(LATIN1_BODY, "text/html; charset=windows-1252");
    const csp = ({ "/csp-strict.html": "default-src 'none'; script-src 'none'; style-src 'none'", "/csp-sandbox.html": "sandbox; default-src 'none'", "/csp-trusted.html": "require-trusted-types-for 'script'; script-src 'none'" } as Record<string, string>)[path];
    const file = csp ? "table.html" : path.startsWith("/spa/") ? "spa.html" : path.slice(1);
    const full = join(DIR, file);
    if (!/^[\w-]+\.html$/.test(file) || !existsSync(full)) return res.writeHead(404).end("nf");
    const html = readFileSync(full, "utf8").replaceAll("{{A}}", origins.a).replaceAll("{{B}}", origins.b).replaceAll("{{ID}}", u.searchParams.get("id") ?? "");
    send(html, "text/html; charset=utf-8", csp ? { "Content-Security-Policy": csp } : path === "/pictures.html" ? { "Set-Cookie": "sid=ok; HttpOnly; SameSite=Lax" } : {});
  };
  const servers = [createServer(handler), createServer(handler)];
  await Promise.all(servers.map(s => new Promise<void>(r => s.listen(0, "127.0.0.1", r))));
  const url = (s: any) => `http://127.0.0.1:${s.address().port}`;
  origins.a = url(servers[0]); origins.b = url(servers[1]);
  return { a: origins.a, b: origins.b, hits, close: () => Promise.all(servers.map(s => new Promise<void>(r => { s.closeAllConnections(); s.close(() => r()); }))).then(() => {}) };
}
