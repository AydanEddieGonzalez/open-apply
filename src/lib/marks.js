// Inline formatting kept as light marks inside resume and letter text, so every reader that wants
// plain text keeps working (stripMarks) and the PDF writer and the editor can show the formatting
// (parseMarks). Marks: **bold**, *italic*, __underline__, [text](https://...). A backslash makes the
// next character literal; escapeMarks applies that to old text so "__init__" never turns underlined.
//
// Run: { text, bold?, italic?, underline?, href? } (flags only present when true).

const ESCAPABLE = new Set(["\\", "*", "_", "[", "]"]);
const STYLES = ["bold", "italic", "underline"];
const OPEN = { bold: "**", italic: "*", underline: "__" };

export function safeHref(url) {
  const u = String(url || "").trim();
  if (!u || /\s/.test(u)) return null;
  return /^(https:\/\/[^/\s]+|mailto:[^\s@]+@[^\s@]+)/i.test(u) ? u : null;
}

const starRun = (s, i) => {
  let n = 0;
  while (s[i + n] === "*") n++;
  return n;
};

// [text](url) at i: { text, href, end } or null when it isn't a safe, complete link.
function readLink(s, i) {
  const close = s.indexOf("](", i + 1);
  if (close < 0) return null;
  const text = s.slice(i + 1, close);
  if (!text || text.includes("[") || text.includes("\n")) return null;
  const end = s.indexOf(")", close + 2);
  if (end < 0) return null;
  const href = safeHref(s.slice(close + 2, end));
  if (!href) return null;
  return { text: unescape(text), href, end: end + 1 };
}

const unescape = (s) => s.replace(/\\([\\*_\[\]])/g, "$1");

function push(out, text, style) {
  if (!text) return;
  const run = { text };
  for (const k of STYLES) if (style[k]) run[k] = true;
  if (style.href) run.href = style.href;
  const last = out[out.length - 1];
  if (last && STYLES.every((k) => !!last[k] === !!run[k]) && last.href === run.href) last.text += text;
  else out.push(run);
}

// Parses s from i until `close` (a style name) or the end. Returns the index after the close, or -1
// when close was given and never found (the caller then treats the opening mark as text).
function parseSeq(s, i, close, style, out) {
  while (i < s.length) {
    const c = s[i];
    if (c === "\\" && ESCAPABLE.has(s[i + 1])) {
      push(out, s[i + 1], style);
      i += 2;
      continue;
    }
    if (c === "*") {
      const n = starRun(s, i);
      if (close === "italic" && n !== 2) return i + 1;
      if (close === "bold" && n >= 2) return i + 2;
      const kind = n >= 2 && !style.bold ? "bold" : !style.italic ? "italic" : null;
      if (kind && tryStyled(s, i, kind, style, out)) {
        i = tryStyled.end;
        continue;
      }
      push(out, "*".repeat(kind === "bold" ? 2 : 1), style);
      i += kind === "bold" ? 2 : 1;
      continue;
    }
    if (c === "_" && s[i + 1] === "_") {
      if (close === "underline") return i + 2;
      if (!style.underline && tryStyled(s, i, "underline", style, out)) {
        i = tryStyled.end;
        continue;
      }
      push(out, "__", style);
      i += 2;
      continue;
    }
    if (c === "[" && !style.href) {
      const link = readLink(s, i);
      if (link) {
        push(out, link.text, { ...style, href: link.href });
        i = link.end;
        continue;
      }
    }
    push(out, c, style);
    i++;
  }
  return close ? -1 : i;
}

// Opens `kind` at i and parses to its close; on success sets tryStyled.end and returns true.
function tryStyled(s, i, kind, style, out) {
  const inner = [];
  const end = parseSeq(s, i + OPEN[kind].length, kind, { ...style, [kind]: true }, inner);
  if (end < 0 || !inner.length) return false;
  for (const r of inner) push(out, r.text, r);
  tryStyled.end = end;
  return true;
}

export function parseMarks(s = "") {
  const out = [];
  parseSeq(String(s), 0, null, {}, out);
  return out;
}

export function escapeMarks(s = "") {
  return String(s).replace(/[\\*_\[\]]/g, "\\$&");
}

export const stripMarks = (s = "") => parseMarks(s).map((r) => r.text).join("");

const formatted = (s) => parseMarks(s).some((r) => r.bold || r.italic || r.underline || r.href);

// Bullets for a plain text box (the Career hub): plain ones as written, formatted ones in marks.
export const editableBullets = (list = []) => list.map((b) => (formatted(b) ? b : stripMarks(b)));

// Lines from that box back to bullets: a formatted bullet left as it was keeps its formatting;
// anything typed is literal (a star or underscore is never formatting).
export function bulletsFromEditable(lines = [], originals = []) {
  const keep = new Set(originals.filter(formatted));
  return lines.map((l) => (keep.has(l) ? l : escapeMarks(l)));
}

// Runs back to marks: styles open and close like a stack, so nesting comes out as **a *b* c**.
export function toMarks(runs = []) {
  let out = "";
  const open = [];
  const closeTo = (k) => {
    const reopen = [];
    while (open.length) {
      const top = open.pop();
      out += OPEN[top];
      if (top === k) break;
      reopen.unshift(top);
    }
    return reopen;
  };
  for (const r of runs) {
    for (const k of [...open].reverse()) {
      if (r[k] || !open.includes(k)) continue;
      for (const again of closeTo(k)) {
        out += OPEN[again];
        open.push(again);
      }
    }
    for (const k of STYLES) {
      if (r[k] && !open.includes(k)) {
        out += OPEN[k];
        open.push(k);
      }
    }
    const text = escapeMarks(r.text);
    out += r.href && safeHref(r.href) ? `[${text}](${r.href})` : text;
  }
  while (open.length) out += OPEN[open.pop()];
  return out;
}
