// Gemini's program starts a local engine for each chat and connects to it as "localhost". Windows tries that name's IPv6
// address first and gives up only after 2 s, because the engine listens on 127.0.0.1 alone. The helper has Gemini start this
// script instead (ANTIGRAVITY_HARNESS_PATH, gemini-engine.cmd): it runs the real engine and has it listen on ::1.
import { spawn } from "node:child_process";
import { lookup } from "node:dns/promises";

/** The engine's first input, a 4-byte little-endian length and a protobuf message, with bind_address (field 3) "::1" added. Undefined: not complete yet. */
export function bindToIPv6(input: Buffer): Buffer | undefined {
  if (input.length < 4) return undefined;
  const length = input.readUInt32LE(0), end = 4 + length;
  if (input.length < end) return undefined;
  const address = Buffer.from([0x1a, 3, ...Buffer.from("::1")]), header = Buffer.alloc(4);
  header.writeUInt32LE(length + address.length);
  return Buffer.concat([header, input.subarray(4, end), address, input.subarray(end)]);
}

export async function runGeminiEngine(engine: string): Promise<void> {
  // Where "localhost" means 127.0.0.1 first there is nothing to wait for, and Gemini would never try ::1.
  const ipv6 = (await lookup("localhost", { all: true, verbatim: true }).catch(() => []))[0]?.address === "::1";
  const child = spawn(engine, [], { windowsHide: true, stdio: [ipv6 ? "pipe" : "inherit", "inherit", "inherit"] });
  child.on("error", () => process.exit(1));
  child.on("exit", code => process.exit(code ?? 1));
  const { stdin } = child;
  if (!stdin) return;
  stdin.on("error", () => {}); // the engine is gone: "exit" follows
  let head = Buffer.alloc(0);
  const end = () => stdin.end();
  process.stdin.on("end", end).on("data", function read(chunk: Buffer) {
    head = Buffer.concat([head, chunk]);
    const first = bindToIPv6(head);
    if (!first) return;
    process.stdin.off("data", read).off("end", end);
    stdin.write(first);
    process.stdin.pipe(stdin);
  });
}
