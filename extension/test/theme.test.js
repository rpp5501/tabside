import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";

const read = (name) => readFileSync(new URL(`../${name}`, import.meta.url), "utf8");
const themes = Object.fromEntries([...read("theme.css").matchAll(/^:root\[data-theme="(\w+)"\] \{([^}]*)\}/gm)]
  .map(([, name, body]) => [name, Object.fromEntries([...body.matchAll(/--([\w-]+): (#[0-9a-f]{6});/g)].map(([, k, v]) => [k, v]))]));

const luminance = (hex) => {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const contrast = (a, b) => { const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x); return (hi + 0.05) / (lo + 0.05); };

test("Settings, theme.js and theme.css name the same themes", () => {
  const select = read("options.html").match(/<select id="theme"[\s\S]*?<\/select>/)[0];
  const offered = [...select.matchAll(/value="(\w+)"/g)].map((m) => m[1]).filter((v) => v !== "default");
  assert.equal(offered.length, 4);
  assert.deepEqual(offered, Object.keys(themes));
  assert.deepEqual(offered, JSON.parse(read("theme.js").match(/THEMES = (\[.*?\])/)[1]));
});

test("every theme sets every panel color, and its text is readable (4.5:1)", () => {
  const needed = [...read("panel.css").match(/:root \{([^}]*)\}/)[1].matchAll(/--([\w-]+):/g)].map((m) => m[1]);
  const pairs = [["accent-fg", "accent"], ["fg", "user"], ["muted", "user"], ["fg", "border"], ["bad", "bad-bg"], ["fg", "bad-bg"], ["bg", "bad"],
    ...["fg", "muted", "link", "ok", "warn", "bad"].flatMap((c) => [[c, "bg"], [c, "surface"]])];
  for (const [name, colors] of Object.entries(themes)) {
    assert.deepEqual(needed.filter((k) => !colors[k]), [], `${name} misses colors`);
    const low = pairs.map(([a, b]) => [a, b, contrast(colors[a], colors[b]).toFixed(2)]).filter(([, , r]) => r < 4.5);
    assert.deepEqual(low, [], `${name} has text that is hard to read`);
  }
});

test("every page of the extension loads the theme", () => {
  for (const page of readdirSync(new URL("..", import.meta.url)).filter((f) => f.endsWith(".html")))
    assert.match(read(page), /href="theme\.css">\s*<script src="theme\.js">/, page);
});
