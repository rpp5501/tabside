// Safe markdown -> DOM parser with MathML (Temml) support.
// Model output is untrusted: only Temml's MathML output is inserted via template;
// all other text is added via textContent / text nodes.

// Temml (~480 KB) loads right after the panel is up instead of delaying every open; until then math shows as TeX.
let temml = globalThis.temml;
export const mathReady = temml ? Promise.resolve() : import("./vendor/temml.mjs").then((m) => { temml = m.default; });

export const el = (tag, cls, ...kids) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  e.append(...kids);
  return e;
};

export function safeUrl(s) {
  try {
    const u = new URL(s);
    return u.protocol === "http:" || u.protocol === "https:" ? u.href : null;
  } catch {
    return null;
  }
}

function renderMath(tex, displayMode) {
  try {
    let mathml = temml.renderToString(tex.trim(), { displayMode, throwOnError: false, trust: false });
    mathml = mathml.replace(/<mo>(&gt;|>)(<\/mo>)/g, "<mo>$1&#x200b;$2");
    const tmpl = document.createElement("template");
    tmpl.innerHTML = mathml;
    return tmpl.content;
  } catch {
    return document.createTextNode(displayMode ? `\\[${tex}\\]` : `\\(${tex}\\)`);
  }
}

// Inline token regex:
// 1. inline code `...`
// 2. display math \[...\]
// 3. display math $$...$$
// 4. inline math \(...\)
// 5. inline math $...$ (no space after opening $, no space before closing $)
// 6. bold **...**
// 7. italic *...*
// 8. strikethrough ~~...~~
// 9. citation [p. N] / [pp. N-M]
// 10. link [text](url)
const INLINE = /`([^`\n]+)`|\\\[([\s\S]+?)\\\]|\$\$([\s\S]+?)\$\$|\\\(([\s\S]+?)\\\)|\$(?!\s)([^\$\n]+?)(?<!\s)\$|\*\*(.+?)\*\*|(?<![*\w])\*(?!\s)(.+?)(?<!\s)\*(?!\*)|~~([^~\n]+?)~~|\[(pp?\.\s*\d+(?:\s*[\u2013\u2014\-]\s*\d+)?)\](?!\()|\[([^\]\n]+)\]\(((?:[^()\s]|\([^()\s]*\))+)\)/g;

export function inline(parent, text, ctx) {
  let last = 0;
  for (const m of text.matchAll(INLINE)) {
    parent.append(text.slice(last, m.index));
    if (m[1] != null) parent.append(el("code", "", m[1]));
    else if (m[2] != null) parent.append(renderMath(m[2], true));
    else if (m[3] != null) parent.append(renderMath(m[3], true));
    else if (m[4] != null) parent.append(renderMath(m[4], false));
    else if (m[5] != null) parent.append(renderMath(m[5], false));
    else if (m[6] != null) inline(parent.appendChild(el("strong")), m[6], ctx);
    else if (m[7] != null) inline(parent.appendChild(el("em")), m[7], ctx);
    else if (m[8] != null) inline(parent.appendChild(el("del")), m[8], ctx);
    else if (m[9] != null) {
      const citText = m[0];
      const pageMatch = m[9].match(/\d+/);
      const pageNum = pageMatch ? pageMatch[0] : "1";
      const docUrl = typeof ctx === "string" ? ctx : ctx?.docUrl;
      if (docUrl) {
        const a = parent.appendChild(el("a", "citation link citation-link"));
        const targetUrl = `${docUrl.split("#")[0]}#page=${pageNum}`;
        a.href = targetUrl;
        a.dataset.page = pageNum;
        a.dataset.url = targetUrl;
        a.target = "_blank";
        a.rel = "noopener noreferrer";
        a.textContent = citText;
      } else {
        const badge = parent.appendChild(el("span", "citation badge citation-badge"));
        badge.textContent = citText;
      }
    } else {
      const href = safeUrl(m[11]);
      if (href) {
        const a = parent.appendChild(el("a"));
        a.href = href;
        a.target = "_blank";
        a.rel = "noopener noreferrer";
        inline(a, m[10], ctx);
      } else parent.append(m[10]);
    }
    last = m.index + m[0].length;
  }
  parent.append(text.slice(last));
}

function renderItemContent(parent, raw, ctx) {
  const lines = raw.split("\n");
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    let m;
    if ((m = /^([^>]*?:\s*)>\s?(.*)$/.exec(line))) {
      if (m[1].trim()) inline(parent, m[1], ctx);
      const q = [m[2]];
      for (i++; i < lines.length && /^\s*>\s?(.*)$/.test(lines[i]); i++) {
        q.push(lines[i].replace(/^\s*>\s?/, ""));
      }
      inline(parent.appendChild(el("blockquote")), q.join("\n"), ctx);
    } else if (/^\s*>\s?(.*)$/.test(line)) {
      const q = [];
      for (; i < lines.length && /^\s*>\s?(.*)$/.test(lines[i]); i++) {
        q.push(lines[i].replace(/^\s*>\s?/, ""));
      }
      inline(parent.appendChild(el("blockquote")), q.join("\n"), ctx);
    } else {
      const textLines = [];
      for (; i < lines.length && !/^\s*>\s?/.test(lines[i]) && !/^[^>]*?:\s*>\s?/.test(lines[i]); i++) {
        textLines.push(lines[i]);
      }
      inline(parent, textLines.join("\n"), ctx);
    }
  }
}

function splitTableRow(rowStr) {
  let s = rowStr.trim();
  if (s.startsWith("|")) s = s.slice(1);
  if (s.endsWith("|") && !s.endsWith("\\|")) s = s.slice(0, -1);
  const cells = [];
  let cur = "";
  let inCode = false;
  for (let idx = 0; idx < s.length; idx++) {
    const ch = s[idx];
    if (ch === "\\") {
      cur += ch + (s[idx + 1] || "");
      idx++;
    } else if (ch === "`") {
      inCode = !inCode;
      cur += ch;
    } else if (ch === "|" && !inCode) {
      cells.push(cur.trim());
      cur = "";
    } else {
      cur += ch;
    }
  }
  cells.push(cur.trim());
  return cells;
}

function parseAlignments(delimStr) {
  if (!delimStr || (!delimStr.includes("|") && !delimStr.includes("-"))) return null;
  const cells = splitTableRow(delimStr);
  if (!cells.length) return null;
  const alignments = [];
  for (const c of cells) {
    if (!/^:?-{1,}:?$/.test(c.trim())) return null;
    const trimmed = c.trim();
    const left = trimmed.startsWith(":");
    const right = trimmed.endsWith(":");
    if (left && right) alignments.push("center");
    else if (right) alignments.push("right");
    else if (left) alignments.push("left");
    else alignments.push("");
  }
  return alignments;
}

const LIST = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/;
const HR = /^\s*([-*_])(?:\s*\1){2,}\s*$/;

export function renderMarkdown(src, ctx, progress) {
  const frag = document.createDocumentFragment();
  const lines = src.replace(/\r\n?/g, "\n").split("\n");
  // Keep two trailing blocks mutable: an incomplete list marker can still join
  // the preceding list, and a table delimiter can reinterpret its header.
  const lineOffsets = [0];
  if (progress) for (const m of src.matchAll(/\r\n?|\n/g)) lineOffsets.push(m.index + m[0].length);
  const blockStarts = [];
  const appendBlock = (node, line) => {
    if (progress) blockStarts.push(lineOffsets[line]);
    return frag.appendChild(node);
  };
  let para = [];
  let paraStart = 0;
  const flush = () => {
    if (para.length) inline(appendBlock(el("p"), paraStart), para.join("\n"), ctx);
    para = [];
  };
  let i = 0;
  while (i < lines.length) {
    const blockLine = i;
    const line = lines[i];
    let m;
    if ((m = /^\s*(`{3,}|~{3,})(.*)$/.exec(line))) {
      flush();
      const fenceChar = m[1][0];
      const fenceLen = m[1].length;
      const lang = m[2].trim().split(/\s+/)[0];
      const close = new RegExp(`^\\s*${fenceChar}{${fenceLen},}\\s*$`);
      const body = [];
      for (i++; i < lines.length && !close.test(lines[i]); i++) body.push(lines[i]);
      i++; // unclosed fence (still streaming) just runs to the end
      const codeText = body.join("\n");

      const codeWrap = el("div", "code-block");
      const header = el("div", "code-header");
      if (lang) {
        header.append(el("span", "code-lang", lang));
      }
      const copyBtn = el("button", "code-copy", "Copy");
      copyBtn.type = "button";
      copyBtn.setAttribute("aria-label", "Copy code");
      copyBtn.addEventListener("click", () => {
        const doCopy = navigator.clipboard && navigator.clipboard.writeText
          ? navigator.clipboard.writeText(codeText)
          : Promise.reject();
        doCopy.then(() => {
          copyBtn.textContent = "Copied";
          setTimeout(() => { copyBtn.textContent = "Copy"; }, 1500);
        }).catch(() => {
          try {
            const ta = document.createElement("textarea");
            ta.value = codeText;
            ta.style.position = "fixed";
            ta.style.opacity = "0";
            document.body.appendChild(ta);
            ta.select();
            document.execCommand("copy");
            ta.remove();
            copyBtn.textContent = "Copied";
            setTimeout(() => { copyBtn.textContent = "Copy"; }, 1500);
          } catch {}
        });
      });
      header.append(copyBtn);
      codeWrap.append(header);

      const pre = el("pre");
      const code = el("code", "", codeText);
      pre.append(code);
      codeWrap.append(pre);
      appendBlock(codeWrap, blockLine);
    } else if (HR.test(line)) {
      flush();
      appendBlock(el("hr"), blockLine);
      i++;
    } else if (line.includes("|") && i + 1 < lines.length && parseAlignments(lines[i + 1])) {
      const headerCells = splitTableRow(line);
      const alignments = parseAlignments(lines[i + 1]);
      if (alignments && headerCells.length === alignments.length) {
        flush();
        i += 2;
        const bodyRows = [];
        while (i < lines.length) {
          const curLine = lines[i];
          if (curLine.trim() === "" || !curLine.includes("|")) break;
          if (HR.test(curLine) || /^\s*(`{3,}|~{3,})/.test(curLine)) break;
          bodyRows.push(splitTableRow(curLine));
          i++;
        }
        const wrap = el("div", "table-wrap");
        const table = el("table");
        const thead = el("thead");
        const hTr = el("tr");
        headerCells.forEach((cellText, colIdx) => {
          const th = el("th");
          const align = alignments[colIdx];
          if (align) th.style.textAlign = align;
          inline(th, cellText, ctx);
          hTr.append(th);
        });
        thead.append(hTr);
        table.append(thead);

        const tbody = el("tbody");
        bodyRows.forEach((rowCells) => {
          const tr = el("tr");
          for (let c = 0; c < headerCells.length; c++) {
            const td = el("td");
            const align = alignments[c];
            if (align) td.style.textAlign = align;
            const text = rowCells[c] != null ? rowCells[c] : "";
            inline(td, text, ctx);
            tr.append(td);
          }
          tbody.append(tr);
        });
        table.append(tbody);
        wrap.append(table);
        appendBlock(wrap, blockLine);
        continue;
      }
      if (!para.length) paraStart = i;
      para.push(line);
      i++;
    } else if ((m = /^(#{1,6})\s+(.*)$/.exec(line))) {
      flush();
      inline(appendBlock(el(`h${m[1].length}`), blockLine), m[2], ctx);
      i++;
    } else if (LIST.test(line)) {
      flush();
      const firstMatch = LIST.exec(line);
      const baseIndent = firstMatch[1].length;
      const isOrdered = /\d/.test(firstMatch[2]);
      const rootTag = isOrdered ? "ol" : "ul";
      const rootList = el(rootTag);
      if (isOrdered) {
        const num = parseInt(firstMatch[2], 10);
        if (!isNaN(num)) rootList.setAttribute("start", String(num));
      }

      const allItems = [];
      const stack = [{
        listEl: rootList,
        indent: baseIndent,
        tag: rootTag,
        curLi: null
      }];

      while (i < lines.length) {
        const curLine = lines[i];
        if (curLine.trim() === "") {
          let j = i + 1;
          while (j < lines.length && lines[j].trim() === "") j++;
          if (j >= lines.length) break;
          const nextM = LIST.exec(lines[j]);
          if (nextM) {
            const nextIndent = nextM[1].length;
            const nextTag = /\d/.test(nextM[2]) ? "ol" : "ul";
            if (nextIndent > baseIndent || (nextIndent === baseIndent && nextTag === rootTag)) {
              i = j;
              continue;
            }
          } else if (/^\s+\S/.test(lines[j])) {
            i = j;
            continue;
          }
          break;
        }

        const lm = LIST.exec(curLine);
        if (lm) {
          const indent = lm[1].length;
          const marker = lm[2];
          const text = lm[3];
          const isOrd = /\d/.test(marker);
          const tag = isOrd ? "ol" : "ul";

          if (indent > stack[stack.length - 1].indent) {
            const parentLi = stack[stack.length - 1].curLi;
            const subList = el(tag);
            if (isOrd) {
              const num = parseInt(marker, 10);
              if (!isNaN(num)) subList.setAttribute("start", String(num));
            }
            if (parentLi) parentLi.append(subList);
            else stack[stack.length - 1].listEl.append(subList);
            const subLi = el("li");
            subLi.raw = text;
            allItems.push(subLi);
            subList.append(subLi);
            stack.push({ listEl: subList, indent, tag, curLi: subLi });
          } else {
            while (stack.length > 1 && stack[stack.length - 1].indent > indent) {
              stack.pop();
            }
            const top = stack[stack.length - 1];
            if (indent === top.indent && tag === top.tag) {
              const li = el("li");
              li.raw = text;
              allItems.push(li);
              top.listEl.append(li);
              top.curLi = li;
            } else if (stack.length === 1 && (indent < top.indent || tag !== top.tag)) {
              break;
            } else {
              while (stack.length > 1 && (stack[stack.length - 1].indent > indent || (stack[stack.length - 1].indent === indent && stack[stack.length - 1].tag !== tag))) {
                stack.pop();
              }
              const curTop = stack[stack.length - 1];
              if (curTop.indent === indent && curTop.tag === tag) {
                const li = el("li");
                li.raw = text;
                allItems.push(li);
                curTop.listEl.append(li);
                curTop.curLi = li;
              } else if (indent > curTop.indent) {
                const subList = el(tag);
                if (isOrd) {
                  const num = parseInt(marker, 10);
                  if (!isNaN(num)) subList.setAttribute("start", String(num));
                }
                if (curTop.curLi) curTop.curLi.append(subList);
                else curTop.listEl.append(subList);
                const subLi = el("li");
                subLi.raw = text;
                allItems.push(subLi);
                subList.append(subLi);
                stack.push({ listEl: subList, indent, tag, curLi: subLi });
              } else {
                break;
              }
            }
          }
          i++;
        } else if (/^\s+\S/.test(curLine)) {
          const cur = stack[stack.length - 1].curLi;
          if (cur) cur.raw = (cur.raw || "") + "\n" + curLine.trim();
          i++;
        } else {
          break;
        }
      }

      for (const item of allItems) {
        if (item.raw) {
          const contentFrag = document.createDocumentFragment();
          renderItemContent(contentFrag, item.raw, ctx);
          item.prepend(contentFrag);
          delete item.raw;
        }
      }
      appendBlock(rootList, blockLine);
    } else if (/^\s*>/.test(line)) {
      flush();
      const q = [];
      for (; i < lines.length && /^\s*>/.test(lines[i]); i++) q.push(lines[i].replace(/^\s*>\s?/, ""));
      inline(appendBlock(el("blockquote"), blockLine), q.join("\n"), ctx);
    } else if (line.trim() === "") {
      flush();
      i++;
    } else {
      if (!para.length) paraStart = i;
      para.push(line);
      i++;
    }
  }
  flush();
  if (progress) {
    progress.stableNodes = Math.max(0, blockStarts.length - 2);
    progress.stableLength = progress.stableNodes ? blockStarts[progress.stableNodes] : 0;
  }
  return frag;
}
