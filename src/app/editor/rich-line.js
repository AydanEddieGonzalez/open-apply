// One line of rich text (a bullet, the summary, a letter paragraph): a contenteditable that shows
// marks (marks.js) as bold, italic, underline and links, and hands back marks on every change.
// Pasted text keeps only those four kinds of formatting (sanitizePaste); never the page's fonts,
// sizes or colors, and never a link that isn't https or mailto.

import { parseMarks, toMarks, escapeMarks, safeHref } from "../../lib/marks.js";

const ENTITIES = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };
const decode = (s) =>
  s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => {
    if (e[0] === "#") {
      const code = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(code) && code > 0 ? String.fromCodePoint(code) : "";
    }
    return ENTITIES[e.toLowerCase()] ?? m;
  });
const attr = (attrs, name) => {
  const m = new RegExp(`\\b${name}\\s*=\\s*("([^"]*)"|'([^']*)'|([^\\s>]+))`, "i").exec(attrs);
  return m ? decode(m[2] ?? m[3] ?? m[4] ?? "") : "";
};
const SKIP = new Set(["script", "style", "head", "title", "template", "noscript"]);
const BLOCK = new Set(["p", "div", "li", "ul", "ol", "h1", "h2", "h3", "h4", "h5", "h6", "tr", "td", "th", "table", "section", "article", "blockquote"]);
const VOID = new Set(["br", "img", "hr", "meta", "link", "input", "col", "wbr"]);

// What a tag (with its inline style) adds: bold, italic, underline, a link.
function tagStyle(name, attrs) {
  const st = {};
  const css = attr(attrs, "style").toLowerCase();
  if (name === "b" || name === "strong") st.bold = !/font-weight\s*:\s*(normal|[1-4]00)\b/.test(css);
  if (name === "i" || name === "em") st.italic = true;
  if (name === "u" || name === "ins") st.underline = true;
  if (name === "a") st.href = safeHref(attr(attrs, "href")) || undefined;
  if (/font-weight\s*:\s*(bold|[6-9]00)\b/.test(css)) st.bold = true;
  if (/font-style\s*:\s*italic/.test(css)) st.italic = true;
  if (/text-decoration[^;]*underline/.test(css)) st.underline = true;
  return st;
}

/** Pasted HTML as marks: text, with bold, italic, underline and safe links only. */
export function sanitizePaste(html = "") {
  const runs = [];
  const stack = [];
  let skip = 0;
  const style = () => Object.assign({}, ...stack.map((s) => s.style));
  // Word wraps its list markers in <![if !supportLists]> ... <![endif]>: skipped with what's inside.
  const re = /<!--[\s\S]*?-->|<!\[(if[^\]]*|endif)\]>|<[!?][^>]*>|<(\/?)([a-zA-Z][a-zA-Z0-9-]*)([^>]*)>|([^<]+)/g;
  let m;
  while ((m = re.exec(String(html)))) {
    if (m[1]) {
      skip = m[1] === "endif" ? Math.max(0, skip - 1) : skip + 1;
      continue;
    }
    if (m[5] != null) {
      if (skip) continue;
      const text = decode(m[5]).replace(/\s+/g, " ");
      if (text) runs.push({ ...style(), text });
      continue;
    }
    if (!m[3]) continue;
    const name = m[3].toLowerCase();
    if (m[2]) {
      if (SKIP.has(name)) skip = Math.max(0, skip - 1);
      const at = stack.map((s) => s.name).lastIndexOf(name);
      if (at >= 0) stack.length = at;
      if (BLOCK.has(name)) runs.push({ text: " " });
      continue;
    }
    if (SKIP.has(name)) {
      if (!/\/\s*$/.test(m[4])) skip++;
      continue;
    }
    if (name === "br" || BLOCK.has(name)) runs.push({ text: " " });
    if (VOID.has(name) || /\/\s*$/.test(m[4])) continue;
    stack.push({ name, style: tagStyle(name, m[4]) });
  }
  // One line: whitespace collapsed, none at the ends.
  const joined = [];
  for (const r of runs) {
    const prev = joined[joined.length - 1];
    let text = r.text;
    if ((!prev || /\s$/.test(prev.text)) && /^\s/.test(text)) text = text.replace(/^\s+/, "");
    if (text) joined.push({ ...r, text });
  }
  if (joined.length) joined[joined.length - 1].text = joined[joined.length - 1].text.replace(/\s+$/, "");
  return toMarks(joined.filter((r) => r.text));
}

// ---------- DOM ----------

const escHtml = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** Marks as the HTML a rich line shows. */
export function marksToHtml(marks) {
  return parseMarks(marks)
    .map((r) => {
      let h = escHtml(r.text);
      if (r.href) h = `<a href="${escHtml(r.href)}">${h}</a>`;
      if (r.underline) h = `<u>${h}</u>`;
      if (r.italic) h = `<i>${h}</i>`;
      if (r.bold) h = `<b>${h}</b>`;
      return h;
    })
    .join("");
}

/** A rich line's content back as marks. */
export function domToMarks(root) {
  const runs = [];
  const walk = (node, st) => {
    for (const child of node.childNodes) {
      if (child.nodeType === 3) {
        const text = child.nodeValue.replace(/\s+/g, " ");
        if (text) runs.push({ ...st, text });
      } else if (child.nodeType === 1) {
        const name = child.tagName.toLowerCase();
        if (name === "br") {
          runs.push({ ...st, text: " " });
          continue;
        }
        const next = { ...st, ...tagStyle(name, "") };
        if (name === "a") next.href = safeHref(child.getAttribute("href")) || undefined;
        const css = child.style;
        if (css?.fontWeight && /bold|[6-9]00/.test(css.fontWeight)) next.bold = true;
        if (css?.fontStyle === "italic") next.italic = true;
        if (css?.textDecorationLine?.includes("underline") || css?.textDecoration?.includes("underline")) next.underline = true;
        walk(child, next);
      }
    }
  };
  walk(root, {});
  if (runs.length) {
    runs[0].text = runs[0].text.replace(/^\s+/, "");
    runs[runs.length - 1].text = runs[runs.length - 1].text.replace(/\s+$/, "");
  }
  return toMarks(runs.filter((r) => r.text));
}

/**
 * A one-line rich text box. onChange(marks) on every edit; onEnter() for Enter (a new bullet);
 * onRemove() for Backspace in an empty line.
 */
export function richLine({ value = "", onChange, onEnter, onRemove, placeholder = "", label = "" }) {
  const el = document.createElement("div");
  el.className = "ed-rich";
  el.contentEditable = "true";
  el.spellcheck = true;
  el.setAttribute("role", "textbox");
  if (label) el.setAttribute("aria-label", label);
  if (placeholder) el.dataset.placeholder = placeholder;
  el.innerHTML = marksToHtml(value);
  let last = value;
  const changed = () => {
    const next = domToMarks(el);
    el.classList.toggle("ed-empty", !el.textContent.trim());
    if (next === last) return;
    last = next;
    onChange?.(next);
  };
  el.classList.toggle("ed-empty", !el.textContent.trim());
  el.addEventListener("input", changed);
  el.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      onEnter?.();
    } else if (e.key === "Backspace" && !el.textContent && onRemove) {
      e.preventDefault();
      onRemove();
    }
  });
  const insert = (marks) => document.execCommand("insertHTML", false, marksToHtml(marks));
  el.addEventListener("paste", (e) => {
    e.preventDefault();
    const html = e.clipboardData.getData("text/html");
    const text = e.clipboardData.getData("text/plain");
    insert(html ? sanitizePaste(html) : escapeMarks(text.replace(/\s+/g, " ").trim()));
  });
  el.addEventListener("drop", (e) => {
    e.preventDefault();
    insert(escapeMarks((e.dataTransfer?.getData("text/plain") || "").replace(/\s+/g, " ").trim()));
  });
  // Set from outside (undo): show it without reporting a change.
  el.setMarks = (marks) => {
    last = marks;
    el.innerHTML = marksToHtml(marks);
    el.classList.toggle("ed-empty", !el.textContent.trim());
  };
  return el;
}
