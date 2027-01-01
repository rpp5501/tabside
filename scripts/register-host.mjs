// Tells Chrome, Edge and Chromium where the helper is. Run by install.cmd, and by install-native-host.ps1 in a copy of the repository.
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

// The copy loaded from this repository, then the Chrome Web Store copy. The helper refuses any other.
const ids = process.argv.length > 2 ? process.argv.slice(2) : ["cbobhdegaecakgiibjdikmebcjlgbipn", "pddabbdocfdgebiikdekodaaamhdccig"];
const wrong = ids.find((id) => !/^[a-p]{32}$/.test(id));
if (wrong !== undefined) throw new Error(`Invalid extension ID '${wrong}'. Expected 32 lowercase letters a-p (copy the ID from chrome://extensions).`);

const name = "com.aisidepanel.helper";
const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const folder = join(process.env.LOCALAPPDATA, "ai-side-panel");
const manifest = join(folder, `${name}.json`);
mkdirSync(folder, { recursive: true });
writeFileSync(manifest, JSON.stringify({
  name, description: "Tabside native messaging helper", path: join(root, "helper", "host.cmd"), type: "stdio",
  allowed_origins: ids.map((id) => `chrome-extension://${id}/`),
}, null, 2) + "\n");
console.log(`Wrote manifest: ${manifest}`);

// Unpacks an older Gemini program once, before the first chat. Optional: the helper does it later otherwise.
const helper = join(root, "dist", "helper", "src", "index.js");
if (!existsSync(helper)) console.warn("Build the helper (npm.cmd run build).");
else if (spawnSync(process.execPath, [helper, "--prepare-gemini"], { stdio: "inherit" }).status) console.warn("Gemini preparation failed; the helper will retry in the background.");

// Thorium reads the Chromium key (verified with Thorium 138).
for (const browser of ["Google\\Chrome", "Microsoft\\Edge", "Chromium"]) {
  const key = `HKCU\\Software\\${browser}\\NativeMessagingHosts\\${name}`;
  execFileSync(join(process.env.SystemRoot, "System32", "reg.exe"), ["add", key, "/ve", "/t", "REG_SZ", "/d", manifest, "/f"], { stdio: ["ignore", "ignore", "inherit"] });
  console.log(`Set ${key}`);
}
console.log(`Done. Extension IDs: ${ids.join(" ")}`);
