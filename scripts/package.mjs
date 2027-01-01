// Builds the release files in work/: the Chrome Web Store upload, and the setup file and helper zip its users download from a GitHub release.
// Run `npm run build` first.
import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const work = join(root, "work", "package");
rmSync(work, { recursive: true, force: true });
const { key, ...manifest } = JSON.parse(readFileSync(join(root, "extension/manifest.json"), "utf8"));

function zip(dir, name) {
  const file = join(root, "work", name);
  rmSync(file, { force: true });
  // Windows has no zip, but its tar writes one.
  if (process.platform === "win32") execFileSync("tar", ["-a", "-cf", file, "-C", dir, "."]);
  else execFileSync("zip", ["-qr", file, "."], { cwd: dir });
  console.log(file);
}

const store = join(work, "store");
const skip = new Set(["test", "mock-helper.js", "README.md"]);
cpSync(join(root, "extension"), store, { recursive: true, filter: (path) => !skip.has(basename(path)) });
writeFileSync(join(store, "manifest.json"), JSON.stringify(manifest, null, 2)); // without the key: the store refuses it in a first upload
zip(store, `tabside-store-${manifest.version}.zip`);

const helper = join(work, "helper");
mkdirSync(join(helper, "scripts"), { recursive: true });
for (const path of ["dist/shared", "dist/helper/src", "helper/host.cmd", "helper/gemini-engine.cmd", "package.json", "package-lock.json", "LICENSE",
  "scripts/install-native-host.ps1", "scripts/uninstall-native-host.ps1", "scripts/outside-package.ps1"]) cpSync(join(root, path), join(helper, path), { recursive: true });
// cmd.exe can miss a label in a file with bare newlines.
const cmd = (from, to) => writeFileSync(to, readFileSync(join(root, from), "utf8").replace(/\r?\n/g, "\r\n"));
cmd("scripts/install.cmd", join(helper, "install.cmd"));
cmd("helper/host.cmd", join(helper, "helper/host.cmd"));
zip(helper, "tabside-helper.zip"); // no version in these two names: setup.cmd and the welcome page link to releases/latest/download
cmd("scripts/setup.cmd", join(root, "work/tabside-setup.cmd"));
