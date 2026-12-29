// Starts host.cmd the way Chrome does and opens a chat with each AI named, with made-up keys.
import { spawn } from "node:child_process";
const [host, ...ids] = process.argv.slice(2), t0 = Date.now();
const c = spawn(process.env.ComSpec, ["/d", "/s", "/c", `""${host}" chrome-extension://cbobhdegaecakgiibjdikmebcjlgbipn/ --parent-window=0"`], { windowsVerbatimArguments: true, stdio: ["pipe", "pipe", "inherit"] });
const send = (m) => { const b = Buffer.from(JSON.stringify(m)), n = Buffer.alloc(4); n.writeUInt32LE(b.length); c.stdin.write(Buffer.concat([n, b])); };
let buf = Buffer.alloc(0), left = new Set(ids), hello = false;
const done = () => { if (hello && !left.size) { c.stdin.end(); setTimeout(() => process.exit(0), 3000); } };
c.stdout.on("data", (d) => { buf = Buffer.concat([buf, d]); while (buf.length >= 4 && buf.length >= 4 + buf.readUInt32LE()) { const l = buf.readUInt32LE(), m = JSON.parse(buf.subarray(4, 4 + l)); buf = buf.subarray(4 + l);
  if (["hello_ack", "providers", "session_started", "error"].includes(m.type)) console.log(Date.now() - t0, JSON.stringify(m).slice(0, 900));
  if (m.type === "hello_ack") hello = true;
  if (m.type === "session_started" || (m.type === "error" && m.requestId)) left.delete(m.requestId);
  done(); } });
send({ type: "hello", version: 1 }); send({ type: "settings", pcAccess: false, autoAllowReadTools: true, claudeKey: "sk-ant-fake", codexKey: "sk-fake", geminiKey: "AIzaFAKE" }); send({ type: "list_providers" });
for (const id of ids) send({ type: "new_session", provider: id, requestId: id });
setTimeout(() => { console.log("TIMEOUT", [...left]); process.exit(1); }, 150000);
