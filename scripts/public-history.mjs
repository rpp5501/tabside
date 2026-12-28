// Writes a copy of the current branch, with its whole history, that can be made public. This repository is not changed.
// In every commit it puts the given address on the owner's commits, and takes out Windows user names, the owner's section of AGENTS.md and the withdrawn speed charts.
// The last commit points links and commit names at the copy's own commits, in rpp5501/tabside. Needs git-filter-repo.
//   node scripts/public-history.mjs <new folder> <GitHub noreply address> [file with one old==>new a line]
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const REPO = String.raw`https:\/\/github\.com\/rpp5501\/ai-side-panel\/`;

/** The text with commits renamed by `rename`, and only the words of links to what the new repository does not have. */
export function forPublic(text, rename) {
  return text.replace(new RegExp(String.raw`\[([^\]]+)\]\(${REPO}(?:pull|actions\/runs|commit)\/[^)]*\)`, "g"), "$1")
    .replace(new RegExp(String.raw`(${REPO}(?:blob|tree)\/)([0-9a-f]{40})`, "g"), (_, start, commit) => {
      const now = rename(commit);
      if (!now) throw new Error(`A link names ${commit}, which is not in this history`);
      return start + now;
    })
    .replace(/`([0-9a-f]{7,40})`/g, (whole, commit) => { const now = rename(commit); return now ? `\`${now.slice(0, commit.length)}\`` : whole; });
}

// Python, run by git-filter-repo on every version of every file. A picture or font is left alone.
const CLEAN = String.raw`
if b"\0" not in blob.data:
  blob.data = re.sub(rb"(?i)(\b[a-z]:[\\/]+users[\\/]+)(?!you\b|me\b)[a-z0-9._-]+", rb"\1you", blob.data)
  blob.data = re.sub(rb"\n## Working with the project owner\r?\n.*?(?=\n## |\Z)", b"", blob.data, flags=re.S)
`;

function main(folder, address, words) {
  if (existsSync(folder)) throw new Error(`${folder} exists. Name a new folder.`);
  const root = join(fileURLToPath(import.meta.url), "../.."), out = resolve(folder);
  const run = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8", maxBuffer: 1 << 28 });
  run(root, "clone", "--no-local", "--single-branch", "--no-tags", root, out);
  run(out, "filter-repo", "--force", "--invert-paths", "--path-glob", "store/images/speed-gemini-*.png",
    "--email-callback", `return email if b"noreply" in email else ${JSON.stringify(address)}.encode()`,
    "--blob-callback", CLEAN, ...(words ? ["--replace-text", resolve(words), "--replace-message", resolve(words)] : []));
  const commits = readFileSync(join(out, ".git/filter-repo/commit-map"), "utf8").trim().split("\n").slice(1).map((line) => line.split(" "));
  const rename = (short) => { const hits = commits.filter(([old]) => old.startsWith(short)); return hits.length === 1 && !/^0+$/.test(hits[0][1]) ? hits[0][1] : undefined; };
  // The current charts were left out with the withdrawn ones, which had the same names.
  for (const path of run(root, "ls-tree", "--name-only", "HEAD", "store/images/").split("\n").filter((path) => path.includes("speed-gemini-")))
    writeFileSync(join(out, path), execFileSync("git", ["show", `HEAD:${path}`], { cwd: root, maxBuffer: 1 << 28 }));
  for (const path of run(out, "ls-files", "*.md").trim().split("\n")) {
    const file = join(out, path), text = readFileSync(file, "utf8");
    writeFileSync(file, forPublic(text, rename));
  }
  // The copy names its own repository. This script and its test keep the private name.
  const named = run(out, "grep", "-lIF", "rpp5501/ai-side-panel", "--", ".", ":!scripts/public-history.mjs", ":!extension/test/public-history.test.js").trim().split("\n");
  for (const path of named) {
    const file = join(out, path);
    writeFileSync(file, readFileSync(file, "utf8").replaceAll("rpp5501/ai-side-panel", "rpp5501/tabside"));
  }
  run(out, "branch", "-M", "main");
  run(out, "add", "-A");
  run(out, "-c", `user.name=${address.split("@")[0].split("+").pop()}`, "-c", `user.email=${address}`, "commit", "-m", "Point links at the commits of the public copy");
  console.log(`${out} is ready. Look it over before you push it.`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [folder, address, words] = process.argv.slice(2);
  if (!folder || !address?.includes("noreply")) throw new Error("Use: node scripts/public-history.mjs <new folder> <GitHub noreply address> [words file]");
  main(folder, address, words);
}
