// Safe markdown -> DOM parser with MathML (Temml) support.
// Model output is untrusted: only Temml's MathML output is inserted via template;
// all other text is added via textContent / text nodes.

import temmlModule from "./vendor/temml.mjs";

const temml = globalThis.temml || temmlModule;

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
    const mathml = temml.renderToString(tex.trim(), { displayMode, throwOnError: false, trust: false });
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
// 8. link [text](url)
const INLINE = /`([^`\n]+)`|\\\[([\s\S]+?)\\\]|\$\$([\s\S]+?)\$\$|\\\(([\s\S]+?)\\\)|\$(?!\s)([^\$\n]+?)(?<!\s)\$|\*\*(.+?)\*\*|(?<![*\w])\*(?!\s)(.+?)(?<!\s)\*(?!\*)|\[([^\]\n]+)\]\(((?:[^()\s]|\([^()\s]*\))+)\)/g;

export function inline(parent, text) {
  let last = 0;
  for (const m of text.matchAll(INLINE)) {
    parent.append(text.slice(last, m.index));
    if (m[1] != null) parent.append(el("code", "", m[1]));
    else if (m[2] != null) parent.append(renderMath(m[2], true));
    else if (m[3] != null) parent.append(renderMath(m[3], true));
    else if (m[4] != null) parent.append(renderMath(m[4], false));
    else if (m[5] != null) parent.append(renderMath(m[5], false));
    else if (m[6] != null) inline(parent.appendChild(el("strong")), m[6]);
    else if (m[7] != null) inline(parent.appendChild(el("em")), m[7]);
    else {
      const href = safeUrl(m[9]);
      if (href) {
        const a = parent.appendChild(el("a"));
        a.href = href;
        a.target = "_blank";
        a.rel = "noopener noreferrer";
        inline(a, m[8]);
      } else parent.append(m[8]);
    }
    last = m.index + m[0].length;
  }
  parent.append(text.slice(last));
}

function renderItemContent(parent, raw) {
  const lines = raw.split("\n");
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    let m;
    if ((m = /^([^>]*?:\s*)>\s?(.*)$/.exec(line))) {
      if (m[1].trim()) inline(parent, m[1]);
      const q = [m[2]];
      for (i++; i < lines.length && /^\s*>\s?(.*)$/.test(lines[i]); i++) {
        q.push(lines[i].replace(/^\s*>\s?/, ""));
      }
      inline(parent.appendChild(el("blockquote")), q.join("\n"));
    } else if (/^\s*>\s?(.*)$/.test(line)) {
      const q = [];
      for (; i < lines.length && /^\s*>\s?(.*)$/.test(lines[i]); i++) {
        q.push(lines[i].replace(/^\s*>\s?/, ""));
      }
      inline(parent.appendChild(el("blockquote")), q.join("\n"));
    } else {
      const textLines = [];
      for (; i < lines.length && !/^\s*>\s?/.test(lines[i]) && !/^[^>]*?:\s*>\s?/.test(lines[i]); i++) {
        textLines.push(lines[i]);
      }
      inline(parent, textLines.join("\n"));
    }
  }
}

const LIST = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/;
const HR = /^\s*([-*_])(?:\s*\1){2,}\s*$/;

export function renderMarkdown(src) {
  const frag = document.createDocumentFragment();
  const lines = src.replace(/\r\n?/g, "\n").split("\n");
  let para = [];
  const flush = () => {
    if (para.length) inline(frag.appendChild(el("p")), para.join("\n"));
    para = [];
  };
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    let m;
    if ((m = /^\s*(`{3,}|~{3,})/.exec(line))) {
      flush();
      const close = new RegExp(`^\\s*${m[1][0]}{${m[1].length},}\\s*$`);
      const body = [];
      for (i++; i < lines.length && !close.test(lines[i]); i++) body.push(lines[i]);
      i++; // unclosed fence (still streaming) just runs to the end
      frag.append(el("pre", "", el("code", "", body.join("\n"))));
    } else if (HR.test(line)) {
      flush();
      frag.append(el("hr"));
      i++;
    } else if ((m = /^(#{1,6})\s+(.*)$/.exec(line))) {
      flush();
      inline(frag.appendChild(el(`h${Math.min(m[1].length + 2, 6)}`)), m[2]);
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
          renderItemContent(contentFrag, item.raw);
          item.prepend(contentFrag);
        }
      }
      frag.append(rootList);
    } else if (/^\s*>/.test(line)) {
      flush();
      const q = [];
      for (; i < lines.length && /^\s*>/.test(lines[i]); i++) q.push(lines[i].replace(/^\s*>\s?/, ""));
      inline(frag.appendChild(el("blockquote")), q.join("\n"));
    } else if (line.trim() === "") {
      flush();
      i++;
    } else {
      para.push(line);
      i++;
    }
  }
  flush();
  return frag;
}
