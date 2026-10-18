import { renderMarkdown } from "../markdown.js";

async function run() {
  const res = await fetch("render-sample.md");
  const markdown = await res.text();
  const output = document.getElementById("output");
  output.replaceChildren(renderMarkdown(markdown));
}

run().catch((err) => {
  console.error("Failed to render markdown sample:", err);
});
