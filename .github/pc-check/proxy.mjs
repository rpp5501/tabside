import http from "node:http"; import net from "node:net"; import { appendFileSync } from "node:fs";
const log = process.argv[2];
http.createServer((q, r) => { appendFileSync(log, `HTTP ${q.url}\n`); r.statusCode = 502; r.end(); }).on("connect", (q, s, head) => {
  appendFileSync(log, `CONNECT ${q.url}\n`); const [h, p] = q.url.split(":"); const t = net.connect(p, h, () => { s.write("HTTP/1.1 200 OK\r\n\r\n"); t.write(head); t.pipe(s); s.pipe(t); }); t.on("error", () => s.destroy()); s.on("error", () => t.destroy());
}).listen(3128, "127.0.0.1");
