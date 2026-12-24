import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createDocument, serialize } from "./dom-harness.js";
import { renderMarkdown, safeUrl, mathReady } from "../markdown.js";
await mathReady;

globalThis.document = createDocument();

function checkStream(source, step = 1, ctx) {
  const target = document.createElement("div");
  let offset = 0, nodes = 0;
  const progress = {};
  for (let end = step; end < source.length + step; end += step) {
    const raw = source.slice(0, end);
    const fragment = renderMarkdown(raw.slice(offset), ctx, progress);
    while (target.childNodes.length > nodes) target.childNodes[nodes].remove();
    target.append(fragment);
    offset += progress.stableLength;
    nodes += progress.stableNodes;
    assert.equal(target.childNodes.map(serialize).join(""), serialize(renderMarkdown(raw, ctx)), `prefix: ${JSON.stringify(raw)}`);
  }
  return { target, offset, nodes };
}

test("streaming markdown matches full rendering at every character", async () => {
  const sample = await readFile(new URL("./render-sample.md", import.meta.url), "utf8");
  const cases = [
    sample,
    "one\n\ntwo\n\nthree\n\nfour",
    "intro\n\n- first\n\n- second\n\n  continued\n\n# heading\n\ntext",
    "intro\n\n| h1 | h2 |\n| :--- | ---: |\n| a | b |\n\nend\n\nmore",
    "a\n\n```js\ninside\n\n# heading\n\n```\n\nnext\n\nlast",
    "a\n\n~~~~\n```\n\n~~~~\n\nnext\n\nlast",
    "a\n\n1. one\n   - nested\n\n   continuation\n2. two\n\n- other\n\nend",
    "a\n\n> quote\n> another\n\nend\n\nlast",
    "a\n\n**bold** [unsafe](javascript:alert(1)) <img onerror=evil()>\n\nend\n\nlast",
    "a\r\n\r\nb\r\n\r\nc\r\n\r\nd",
    "a\rb\r\rc\r\rd\r\re",
    "a\n\nInline $x^2$ and \\(x\\).\n\n$$x^2\n+y$$\n\nend\n\nlast",
  ];
  for (const source of cases) for (const step of [1, 7, 60]) checkStream(source, step);
});

test("streaming checkpoints preserve completed nodes and bound repeated parsing", () => {
  const first = "# First\n\nparagraph\n\n# Third\n\nlast";
  const progress = {};
  const root = document.createElement("div");
  root.append(renderMarkdown(first, undefined, progress));
  assert.ok(progress.stableLength > 0);
  const node = root.firstChild;
  const { target, offset } = checkStream("# First\n\nparagraph\n\n# Third\n\nlast\n\n".repeat(20), 30);
  assert.ok(offset > 500);
  assert.equal(node.tagName, target.firstChild.tagName);
  const original = root.firstChild;
  const tail = renderMarkdown(first.slice(progress.stableLength) + " more", {});
  while (root.childNodes.length > progress.stableNodes) root.childNodes[progress.stableNodes].remove();
  root.append(tail);
  assert.equal(root.firstChild, original);
});

test("random markdown token streams preserve parser behavior", () => {
  const tokens = ["a", " ", "\n", "\n\n", "-", "- item", "1. item", "  nested", "# head", "| x | y |", "|---|---|", "```", "~~~", "> quote", "**b**", "`x`", "---"];
  let seed = 42;
  for (let sample = 0; sample < 150; sample++) {
    let source = "";
    for (let i = 0; i < 35; i++) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      source += tokens[seed % tokens.length];
    }
    checkStream(source, 5);
  }
});

test("unsafe model URLs remain rejected", () => {
  for (const url of ["javascript:alert(1)", "data:text/html,x", "file:///C:/secret", "chrome://extensions"]) assert.equal(safeUrl(url), null);
  assert.equal(safeUrl("https://example.com"), "https://example.com/");
});

test("stream checkpoints preserve PDF citations in all markdown block types", () => {
  const ctx = { docUrl: "file:///C:/reading/paper.pdf#zoom=100" };
  const source = "# Heading [p. 1]\n\nParagraph [pp. 2-3].\n\n- Item [p. 4]\n- Next [p. 5]\n\n> Quote [p. 6]\n\n| Source | Page |\n|---|---|\n| A | [p. 7] |\n\nEnd [p. 8]\n\nLast.";
  const { target } = checkStream(source, 3, ctx);
  const output = serialize(target);
  for (const page of [1, 2, 4, 5, 6, 7, 8]) assert.ok(output.includes(`file:///C:/reading/paper.pdf#page=${page}`));
});

test("escaped and price dollars stay text, real math renders, and TeX that fails shows its source", () => {
  const html = src => serialize(renderMarkdown(src));
  // A saved Gemini answer that used to read "...the normal \ParseError: Unexpected character: '\'".
  assert.equal(html(String.raw`If the rule forces rent down to \$700 instead of the normal \$900, flats get scarce.`),
    "<p>If the rule forces rent down to $700 instead of the normal $900, flats get scarce.</p>");
  assert.equal(html("Tickets cost $5-$10, or US$6 at the door."), "<p>Tickets cost $5-$10, or US$6 at the door.</p>");
  assert.equal(html(String.raw`\*not emphasis\*, a\_b, \`tick\` and C:\Users\me`), String.raw`<p>*not emphasis*, a_b, ` + "`tick`" + String.raw` and C:\Users\me</p>`);
  assert.match(html(String.raw`Area is $\pi r^2$ and $$\frac{a}{b}$$.`), /^<p>Area is <math[^]*<\/math> and <math[^]*display="block"[^]*<\/math>\.<\/p>$/);
  assert.equal(html(String.raw`Here $\undefinedmacro{x}$ fails.`), String.raw`<p>Here <code class=math-source>\undefinedmacro{x}</code> fails.</p>`);
  assert.doesNotMatch(html(String.raw`$x^{2$ and \(\frac{1}{\)`), /ParseError/);
});

test("source-specific PDF citations resolve allowed sources and distinguish documents", () => {
  const ctx = {
    docUrl: "file:///C:/ignored/legacy.pdf",
    citationSources: {
      "d-ab12cd34ef56": { url: "https://example.com/alpha.pdf?v=1#old", title: "Alpha PDF" },
      "d-001122334455": { url: "file:///C:/docs/beta.pdf#zoom=80", title: "Beta PDF" },
    },
  };
  const root = document.createElement("div");
  root.append(renderMarkdown("Compare [p. 2 | d-ab12cd34ef56], [pp. 2\u20134 | d-001122334455], [p. 2 | d-AB12CD34EF56], and [p. 2].", ctx));
  const links = root.querySelectorAll(".citation-link");
  assert.equal(links.length, 3);
  assert.equal(links[0].href, "https://example.com/alpha.pdf?v=1#page=2");
  assert.equal(links[0].dataset.source, "d-ab12cd34ef56");
  assert.equal(links[0].dataset.page, "2");
  assert.equal(links[0].dataset.url, "https://example.com/alpha.pdf?v=1#page=2");
  assert.equal(links[0].attributes.get("title"), "Alpha PDF");
  assert.equal(links[0].textContent, "[p. 2 | d-ab12cd34ef56]");
  assert.equal(links[1].href, "file:///C:/docs/beta.pdf#page=2");
  assert.equal(links[1].dataset.source, "d-001122334455");
  assert.equal(links[1].dataset.page, "2");
  assert.equal(links[1].attributes.get("title"), "Beta PDF");
  assert.equal(links[1].textContent, "[pp. 2\u20134 | d-001122334455]");
  assert.equal(links[2].href, "https://example.com/alpha.pdf?v=1#page=2");
  assert.equal(links[2].dataset.source, "d-ab12cd34ef56");
  assert.equal(links[2].textContent, "[p. 2 | d-AB12CD34EF56]");
  const badges = root.querySelectorAll(".citation-badge");
  assert.equal(badges.length, 1);
  assert.equal(badges[0].tagName, "span");
  assert.equal(badges[0].textContent, "[p. 2]");
  assert.equal(badges[0].attributes.get("title"), "Ambiguous citation");
});

test("unknown aliases, invalid protocols, non-lowercase keys, and raw model URLs stay unlinked", () => {
  const ctx = {
    docUrl: "https://example.com/legacy.pdf",
    citationSources: {
      "d-111111111111": { url: "javascript:alert(1)", title: "Bad JS" },
      "d-222222222222": { url: "data:application/pdf,x", title: "Bad Data" },
      "d-333333333333": { url: "chrome://extensions", title: "Bad Chrome" },
      "d-444444444444": { url: "/relative/paper.pdf", title: "Bad Rel" },
      "d-AABBCCDDEEFF": { url: "https://example.com/upper.pdf", title: "Upper Key" },
    },
  };
  const root = document.createElement("div");
  root.append(renderMarkdown(
    "[p. 2 | d-999999999999] [p. 2 | d-111111111111] [p. 2 | d-222222222222] [p. 2 | d-333333333333] [p. 2 | d-444444444444] [p. 2 | d-aabbccddeeff] [p. 2 | d-AABBCCDDEEFF] [p. 2 | https://evil.example/x.pdf]",
    ctx
  ));
  assert.equal(root.querySelectorAll(".citation-link").length, 0);
  const badges = root.querySelectorAll(".citation-badge");
  assert.equal(badges.length, 7);
  assert.equal(badges[0].attributes.get("title"), undefined);
  assert.equal(badges[1].attributes.get("title"), "Bad JS");
  assert.equal(badges[2].attributes.get("title"), "Bad Data");
  assert.equal(badges[3].attributes.get("title"), "Bad Chrome");
  assert.equal(badges[4].attributes.get("title"), "Bad Rel");
  assert.equal(badges[5].attributes.get("title"), undefined);
  assert.equal(badges[6].attributes.get("title"), undefined);
  assert.ok(serialize(root).includes("[p. 2 | https://evil.example/x.pdf]"));
});

test("citationSources is authoritative and legacy single-source links keep existing behavior", () => {
  const render = (src, ctx) => {
    const root = document.createElement("div");
    root.append(renderMarkdown(src, ctx));
    return root;
  };
  for (const ctx of ["file:///C:/reading/paper.pdf#zoom=100", { docUrl: "file:///C:/reading/paper.pdf#zoom=100" }]) {
    const r = render("See [p. 2].", ctx);
    const a = r.querySelector(".citation-link");
    assert.ok(a);
    assert.equal(a.href, "file:///C:/reading/paper.pdf#page=2");
    assert.equal(a.dataset.source, undefined);
    const q = render("See [p. 2 | d-ab12cd34ef56].", ctx);
    assert.equal(q.querySelectorAll(".citation-link").length, 0);
    assert.equal(q.querySelectorAll(".citation-badge").length, 1);
  }
  const empty = render("See [p. 2].", { docUrl: "https://example.com/legacy.pdf", citationSources: {} });
  assert.equal(empty.querySelectorAll(".citation-link").length, 0);
  assert.equal(empty.querySelectorAll(".citation-badge").length, 1);
  const single = render("See [p. 2] and [p. 2 | d-ffffffffffff].", {
    docUrl: "https://example.com/legacy.pdf",
    citationSources: { "d-abcdef012345": { url: "https://example.com/only.pdf#page=9", title: "Only PDF" } },
  });
  assert.equal(single.querySelectorAll(".citation-link").length, 1);
  assert.equal(single.querySelector(".citation-link").href, "https://example.com/only.pdf#page=2");
  assert.equal(single.querySelector(".citation-link").dataset.source, "d-abcdef012345");
  assert.equal(single.querySelector(".citation-link").attributes.get("title"), "Only PDF");
  assert.equal(single.querySelectorAll(".citation-badge").length, 1);
  const noUrl = render("See [p. 2].", {
    docUrl: "https://example.com/legacy.pdf",
    citationSources: { "d-abcdef012345": { title: "Local Only" } },
  });
  assert.equal(noUrl.querySelectorAll(".citation-link").length, 0);
  const badge = noUrl.querySelector(".citation-badge");
  assert.ok(badge);
  assert.equal(badge.dataset.source, "d-abcdef012345");
  assert.equal(badge.attributes.get("title"), "Local Only");
});

test("zero and overflow page labels stay unlinked while valid citations stream consistently", () => {
  const ctx = { docUrl: "https://example.com/paper.pdf#section" };
  const root = document.createElement("div");
  root.append(renderMarkdown("[p. 0] [pp. 0-3] [pp. 2-0] [p. 1000001] [p. 99999999999999999999] [p. 02]", ctx));
  const links = root.querySelectorAll(".citation-link");
  assert.equal(links.length, 1);
  assert.equal(links[0].href, "https://example.com/paper.pdf#page=2");
  assert.equal(links[0].dataset.page, "2");
  assert.equal(root.querySelectorAll(".citation-badge").length, 5);

  const badDoc = document.createElement("div");
  badDoc.append(renderMarkdown("See [p. 2].", { docUrl: "javascript:alert(1)" }));
  assert.equal(badDoc.querySelectorAll(".citation-link").length, 0);
  assert.equal(badDoc.querySelectorAll(".citation-badge").length, 1);

  const multiCtx = {
    citationSources: {
      "d-ab12cd34ef56": { url: "https://example.com/a.pdf", title: "A" },
      "d-001122334455": { url: "file:///C:/b.pdf#zoom=100", title: "B" },
    },
  };
  checkStream("First [p. 2 | d-ab12cd34ef56].\n\nSecond [pp. 2\u20134 | d-001122334455].\n\nThird [p. 2].\n\nLast.", 4, multiCtx);
});

test("web citations render compact accessible anchors with hyphen-escaped text fragments", () => {
  const ctx = {
    webSources: {
      "w-42": { title: "Acme Docs", url: "https://acme.example/plan?tier=pro#top", status: "included" },
      "w-7": { title: "Beta Docs", url: "http://beta.example/docs", status: "partial" },
    },
  };
  const root = document.createElement("div");
  root.append(renderMarkdown(
    "| Feature | Acme | Beta |\n|---|---|---|\n| SSO | Yes [w-42: SAML 2.0-ready, $10 & 50%] | Limited [w-7: beta-only] |",
    ctx,
  ));
  const links = root.querySelectorAll(".citation-link");
  assert.equal(links.length, 2);
  assert.equal(links[0].href, "https://acme.example/plan?tier=pro#:~:text=SAML%202.0%2Dready%2C%20%2410%20%26%2050%25");
  assert.equal(links[0].dataset.source, "w-42");
  assert.equal(links[0].dataset.url, links[0].href);
  assert.equal(links[0].dataset.status, undefined);
  assert.equal(links[0].target, "_blank");
  assert.equal(links[0].rel, "noopener noreferrer");
  assert.equal(links[0].textContent, "[Acme Docs]");
  assert.equal(links[0].attributes.get("title"), 'Acme Docs: "SAML 2.0-ready, $10 & 50%"');
  assert.equal(links[0].attributes.get("aria-label"), 'Source Acme Docs: "SAML 2.0-ready, $10 & 50%"');
  assert.equal(links[1].href, "http://beta.example/docs#:~:text=beta%2Donly");
  assert.equal(links[1].dataset.source, "w-7");
  assert.equal(links[1].dataset.status, "partial");
  assert.equal(links[1].textContent, "[Beta Docs]");
  assert.equal(links[1].attributes.get("title"), 'Beta Docs (partial): "beta-only"');
  assert.equal(links[1].attributes.get("aria-label"), 'Source Beta Docs (partial): "beta-only"');
  root.append(renderMarkdown("| Tab | Evidence |\n|---|---|\n| Acme | [w-42: SAML ready] |", ctx)); // the quote is all the cell says
  assert.equal(root.querySelectorAll(".citation-link")[2].textContent, '"SAML ready"');
});

test("missing, unsafe, unsupported, unavailable, and invalid web sources stay unlinked", () => {
  const ctx = {
    webSources: {
      "w-1": { title: "Unavail", url: "https://ok.example/page", status: "unavailable" },
      "w-2": { title: "Creds", url: "https://user:pass@ok.example/page", status: "included" },
      "w-3": { title: "UserOnly", url: "https://user@ok.example/page", status: "included" },
      "w-4": { title: "PassOnly", url: "https://:pass@ok.example/page", status: "included" },
      "w-5": { title: "JS", url: "javascript:alert(1)", status: "included" },
      "w-6": { title: "File", url: "file:///C:/secret.html", status: "included" },
      "w-7": { title: "Data", url: "data:text/html,hi", status: "included" },
      "w-8": { title: "BadStatus", url: "https://ok.example/s", status: "cached" },
      "w-09": { title: "ZeroPad", url: "https://ok.example/z", status: "included" },
    },
  };
  const root = document.createElement("div");
  root.append(renderMarkdown(
    "[w-1: q1] [w-2: q2] [w-3: q3] [w-4: q4] [w-5: q5] [w-6: q6] [w-7: q7] [w-8: q8] [w-09: q9] [w-99: q99] [w-1:   ]",
    ctx,
  ));
  assert.equal(root.querySelectorAll(".citation-link").length, 0);
  const badges = root.querySelectorAll(".web-citation");
  assert.equal(badges.length, 9);
  assert.equal(badges[0].dataset.status, "unavailable");
  assert.equal(badges[0].textContent, "Source unavailable");
  assert.equal(badges[0].attributes.get("title"), 'Unavail (unavailable): "q1"');
  assert.equal(badges[7].dataset.status, undefined);
  assert.equal(badges[7].textContent, "Source unavailable");
  assert.equal(badges[7].attributes.get("title"), 'BadStatus (unsupported): "q8"');
  assert.equal(badges[8].dataset.source, "w-99");
  assert.equal(badges[8].textContent, "Source unavailable");
  assert.equal(badges[8].attributes.get("title"), 'Source unavailable (missing): "q99"');
  for (const badge of badges) {
    assert.equal(badge.tagName, "span");
    assert.equal(badge.textContent, "Source unavailable");
  }
  const html = serialize(root);
  assert.equal(html.includes(":~:text="), false);
  assert.ok(html.includes("[w-09: q9]"));
  assert.ok(html.includes("[w-1:   ]"));
});

test("web citations safely handle surrogate data, unsafe keys, and control-char URLs", () => {
  const ctx = {
    webSources: {
      "w-10": { title: "Valid", url: "https://ok.example/p", status: "included" },
      "w-11": { title: "Ctrl", url: "https://ok.example/p\nnext", status: "included" },
      "w-9007199254740992": { title: "Overflow", url: "https://ok.example/o", status: "included" },
      "constructor": { title: "Proto", url: "https://ok.example/c", status: "included" },
    },
  };
  const root = document.createElement("div");
  root.append(renderMarkdown(
    "[w-10: bad\uD800quote] [w-10: ok \u{1F680}] [w-11: q11] [w-9007199254740992: qover] [constructor: qp]",
    ctx,
  ));
  const links = root.querySelectorAll(".citation-link");
  assert.equal(links.length, 1);
  assert.equal(links[0].href, "https://ok.example/p#:~:text=ok%20%F0%9F%9A%80");
  const badges = root.querySelectorAll(".citation-badge");
  assert.equal(badges.length, 3);
  for (const badge of badges) {
    assert.equal(badge.tagName, "span");
    assert.equal(badge.textContent, "Source unavailable");
  }
  assert.equal(badges[0].attributes.get("title"), 'Valid (unlinked): "bad\uD800quote"');
  assert.equal(badges[1].attributes.get("title"), 'Ctrl (unlinked): "q11"');
  assert.equal(badges[2].attributes.get("title"), 'Source unavailable (missing): "qover"');
  assert.ok(serialize(root).includes("[constructor: qp]"));
});

test("web citations preserve PDFs, ordinary markdown, code, streaming, and do not leak quotes into unrelated URLs", () => {
  const noWeb = document.createElement("div");
  noWeb.append(renderMarkdown("See [w-42: secret-phrase] and [w-42: label](https://unrelated.example/).", { docUrl: "https://example.com/paper.pdf" }));
  assert.equal(noWeb.querySelectorAll(".web-citation").length, 0);
  assert.equal(serialize(noWeb).includes(":~:text="), false);
  assert.ok(serialize(noWeb).includes("href=https://unrelated.example/"));
  assert.ok(serialize(noWeb).includes("See secret-phrase and"));

  const codeRoot = document.createElement("div");
  codeRoot.append(renderMarkdown("Inline `[w-42: code-phrase]`.\n\n```\n[w-42: fence-phrase]\n```", {
    webSources: { "w-42": { title: "Acme", url: "https://acme.example/plan", status: "included" } },
  }));
  assert.equal(codeRoot.querySelectorAll(".citation-link").length, 0);

  const mixedCtx = {
    citationSources: { "d-ab12cd34ef56": { url: "file:///C:/a.pdf", title: "Alpha PDF" } },
    webSources: { "w-42": { url: "https://acme.example/plan", title: "Acme", status: "included" } },
  };
  const { target } = checkStream(
    "| Tab | Info |\n|---|---|\n| Acme | Pro [w-42: pro-tier] |\n| Paper | [p. 2] |\n\nAlso [p. 2 | d-ab12cd34ef56] and [link](https://other.example/).\n\nLast.",
    5,
    mixedCtx,
  );
  const links = target.querySelectorAll(".citation-link");
  assert.deepEqual(links.map((a) => a.href), [
    "https://acme.example/plan#:~:text=pro%2Dtier",
    "file:///C:/a.pdf#page=2",
    "file:///C:/a.pdf#page=2",
  ]);
  assert.equal(links[2].textContent, "[p. 2 | d-ab12cd34ef56]");
  const out = serialize(target);
  assert.ok(out.includes("https://acme.example/plan#:~:text=pro%2Dtier"));
  assert.ok(out.includes("file:///C:/a.pdf#page=2"));
  assert.ok(out.includes("href=https://other.example/>link</a>"));
});

test("mixed web and qualified PDF citations stay intact in 2-column tables across streaming", () => {
  const ctx = {
    citationSources: {
      "d-ab12cd34ef56": { url: "https://example.com/alpha.pdf?v=1#old", title: "Alpha PDF" },
      "d-001122334455": { url: "file:///C:/docs/beta.pdf#zoom=80", title: "Beta PDF" },
    },
    webSources: {
      "w-42": { url: "https://acme.example/plan", title: "Acme", status: "included" },
      "w-7": { url: "http://beta.example/docs", title: "Beta", status: "included" },
    },
  };
  const source = [
    "| Web | PDF |",
    "|---|---|",
    "| Acme [w-42: alpha-quote] | [p. 2 | d-ab12cd34ef56] |",
    String.raw`| Beta [w-7: beta-quote] | [p. 2 \| d-001122334455] |`,
    String.raw`| Both | [p. 2 \| d-ab12cd34ef56] and [p. 2 | d-001122334455] |`,
    String.raw`| Math | $[p. 2 \| d-ab12cd34ef56]$ |`,
    "| a \\| b | `[p. 2 | d-ab12cd34ef56]` and `[p. 2 \\| d-001122334455]` |",
    "",
    "End.",
    "",
    "Last.",
  ].join("\n");

  const { target } = checkStream(source, 1, ctx);
  const table = target.querySelector(".table-wrap").firstChild;
  assert.equal(table.tagName, "table");
  const [thead, tbody] = table.children;
  assert.equal(thead.children.length, 1);
  assert.equal(thead.children[0].children.length, 2);
  assert.deepEqual(thead.children[0].children.map((c) => c.tagName), ["th", "th"]);

  const rows = tbody.children;
  assert.equal(rows.length, 5);
  for (const row of rows) {
    assert.equal(row.children.length, 2);
    assert.deepEqual(row.children.map((c) => c.tagName), ["td", "td"]);
  }

  const alphaHref = "https://example.com/alpha.pdf?v=1#page=2";
  const betaHref = "file:///C:/docs/beta.pdf#page=2";

  const web0 = rows[0].children[0].querySelectorAll(".web-citation");
  assert.equal(web0.length, 1);
  assert.equal(web0[0].href, "https://acme.example/plan#:~:text=alpha%2Dquote");
  const pdf0 = rows[0].children[1].querySelectorAll(".citation-link");
  assert.equal(pdf0.length, 1);
  assert.equal(pdf0[0].href, alphaHref);
  assert.equal(pdf0[0].dataset.source, "d-ab12cd34ef56");
  assert.equal(pdf0[0].dataset.page, "2");
  assert.equal(pdf0[0].textContent, "[p. 2 | d-ab12cd34ef56]");

  const web1 = rows[1].children[0].querySelectorAll(".web-citation");
  assert.equal(web1.length, 1);
  assert.equal(web1[0].href, "http://beta.example/docs#:~:text=beta%2Dquote");
  const pdf1 = rows[1].children[1].querySelectorAll(".citation-link");
  assert.equal(pdf1.length, 1);
  assert.equal(pdf1[0].href, betaHref);
  assert.equal(pdf1[0].dataset.source, "d-001122334455");
  assert.equal(pdf1[0].dataset.page, "2");
  assert.equal(pdf1[0].textContent, "[p. 2 | d-001122334455]");

  const pdf2 = rows[2].children[1].querySelectorAll(".citation-link");
  assert.deepEqual(pdf2.map((a) => a.href), [alphaHref, betaHref]);
  assert.deepEqual(pdf2.map((a) => a.dataset.source), ["d-ab12cd34ef56", "d-001122334455"]);
  assert.deepEqual(pdf2.map((a) => a.textContent), ["[p. 2 | d-ab12cd34ef56]", "[p. 2 | d-001122334455]"]);

  const expectedMath = renderMarkdown(String.raw`$[p. 2 \| d-ab12cd34ef56]$`, ctx).firstChild.childNodes.map(serialize).join("");
  assert.equal(rows[3].children[1].childNodes.map(serialize).join(""), expectedMath);
  assert.equal(rows[3].children[1].querySelectorAll(".citation-link").length, 0);

  assert.equal(rows[4].children[0].textContent, "a | b");
  assert.equal(
    rows[4].children[1].childNodes.map(serialize).join(""),
    "<code>[p. 2 | d-ab12cd34ef56]</code> and <code>[p. 2 \\| d-001122334455]</code>",
  );
  assert.equal(rows[4].children[1].querySelectorAll(".citation-link").length, 0);
});
