// Dependency-free, one-page-oriented resume PDF writer.
// Renders the structured plain-text resume format from prompts.js into a clean,
// ATS-friendly PDF (real text, no images or tables) in a standard PDF font: Helvetica, Times, or
// Courier, picked to match the uploaded resume (see fonts.js).


import { templateOf } from "./letter-templates.js";
import { hasHeader } from "./letter.js";
import { parseMarks, escapeMarks } from "./marks.js";
import { readTtf, subsetTtf } from "./ttf.js";
import { resumeTemplate } from "./resume-templates.js";

// Glyph widths (1/1000 em) for WinAnsi codes 32..255, from the standard Adobe AFM files.
// Helvetica.
const HELV = [
  278, 278, 355, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278, 278, 556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 278, 278,
  584, 584, 584, 556, 1015, 667, 667, 722, 722, 667, 611, 778, 722, 278, 500, 667, 556, 833, 722, 778, 667, 778, 722, 667, 611, 722, 667, 944,
  667, 667, 611, 278, 278, 278, 469, 556, 333, 556, 556, 500, 556, 556, 278, 556, 556, 222, 222, 500, 222, 833, 556, 556, 556, 556, 333, 500,
  278, 556, 500, 722, 500, 500, 500, 334, 260, 334, 584, 350, 556, 350, 222, 556, 333, 1000, 556, 556, 333, 1000, 667, 333, 1000, 350, 611, 350,
  350, 222, 222, 333, 333, 350, 556, 1000, 333, 1000, 500, 333, 944, 350, 500, 667, 278, 333, 556, 556, 556, 556, 260, 556, 333, 737, 370, 556,
  584, 333, 737, 333, 400, 584, 333, 333, 333, 556, 537, 278, 333, 333, 365, 556, 834, 834, 834, 611, 667, 667, 667, 667, 667, 667, 1000, 722,
  667, 667, 667, 667, 278, 278, 278, 278, 722, 722, 778, 778, 778, 778, 778, 584, 778, 722, 722, 722, 722, 667, 667, 611, 556, 556, 556, 556,
  556, 556, 889, 500, 556, 556, 556, 556, 278, 278, 278, 278, 556, 556, 556, 556, 556, 556, 556, 584, 611, 556, 556, 556, 556, 500, 556, 500,
];
// Helvetica-Bold.
const HELV_B = [
  278, 333, 474, 556, 556, 889, 722, 238, 333, 333, 389, 584, 278, 333, 278, 278, 556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 333, 333,
  584, 584, 584, 611, 975, 722, 722, 722, 722, 667, 611, 778, 722, 278, 556, 722, 611, 833, 722, 778, 667, 778, 722, 667, 611, 722, 667, 944,
  667, 667, 611, 333, 278, 333, 584, 556, 333, 556, 611, 556, 611, 556, 333, 611, 611, 278, 278, 556, 278, 889, 611, 611, 611, 611, 389, 556,
  333, 611, 556, 778, 556, 556, 500, 389, 280, 389, 584, 350, 556, 350, 278, 556, 500, 1000, 556, 556, 333, 1000, 667, 333, 1000, 350, 611, 350,
  350, 278, 278, 500, 500, 350, 556, 1000, 333, 1000, 556, 333, 944, 350, 500, 667, 278, 333, 556, 556, 556, 556, 280, 556, 333, 737, 370, 556,
  584, 333, 737, 333, 400, 584, 333, 333, 333, 611, 556, 278, 333, 333, 365, 556, 834, 834, 834, 611, 722, 722, 722, 722, 722, 722, 1000, 722,
  667, 667, 667, 667, 278, 278, 278, 278, 722, 722, 778, 778, 778, 778, 778, 584, 778, 722, 722, 722, 722, 667, 667, 611, 556, 556, 556, 556,
  556, 556, 889, 556, 556, 556, 556, 556, 278, 278, 278, 278, 611, 611, 611, 611, 611, 611, 611, 584, 611, 611, 611, 611, 611, 556, 611, 556,
];
// Times-Roman.
const TIMES = [
  250, 333, 408, 500, 500, 833, 778, 180, 333, 333, 500, 564, 250, 333, 250, 278, 500, 500, 500, 500, 500, 500, 500, 500, 500, 500, 278, 278,
  564, 564, 564, 444, 921, 722, 667, 667, 722, 611, 556, 722, 722, 333, 389, 722, 611, 889, 722, 722, 556, 722, 667, 556, 611, 722, 722, 944,
  722, 722, 611, 333, 278, 333, 469, 500, 333, 444, 500, 444, 500, 444, 333, 500, 500, 278, 278, 500, 278, 778, 500, 500, 500, 500, 333, 389,
  278, 500, 500, 722, 500, 500, 444, 480, 200, 480, 541, 350, 500, 350, 333, 500, 444, 1000, 500, 500, 333, 1000, 556, 333, 889, 350, 611, 350,
  350, 333, 333, 444, 444, 350, 500, 1000, 333, 980, 389, 333, 722, 350, 444, 722, 250, 333, 500, 500, 500, 500, 200, 500, 333, 760, 276, 500,
  564, 333, 760, 333, 400, 564, 300, 300, 333, 500, 453, 250, 333, 300, 310, 500, 750, 750, 750, 444, 722, 722, 722, 722, 722, 722, 889, 667,
  611, 611, 611, 611, 333, 333, 333, 333, 722, 722, 722, 722, 722, 722, 722, 564, 722, 722, 722, 722, 722, 722, 556, 500, 444, 444, 444, 444,
  444, 444, 667, 444, 444, 444, 444, 444, 278, 278, 278, 278, 500, 500, 500, 500, 500, 500, 500, 564, 500, 500, 500, 500, 500, 500, 500, 500,
];
// Times-Bold.
const TIMES_B = [
  250, 333, 555, 500, 500, 1000, 833, 278, 333, 333, 500, 570, 250, 333, 250, 278, 500, 500, 500, 500, 500, 500, 500, 500, 500, 500, 333, 333,
  570, 570, 570, 500, 930, 722, 667, 722, 722, 667, 611, 778, 778, 389, 500, 778, 667, 944, 722, 778, 611, 778, 722, 556, 667, 722, 722, 1000,
  722, 722, 667, 333, 278, 333, 581, 500, 333, 500, 556, 444, 556, 444, 333, 500, 556, 278, 333, 556, 278, 833, 556, 500, 556, 556, 444, 389,
  333, 556, 500, 722, 500, 500, 444, 394, 220, 394, 520, 350, 500, 350, 333, 500, 500, 1000, 500, 500, 333, 1000, 556, 333, 1000, 350, 667, 350,
  350, 333, 333, 500, 500, 350, 500, 1000, 333, 1000, 389, 333, 722, 350, 444, 722, 250, 333, 500, 500, 500, 500, 220, 500, 333, 747, 300, 500,
  570, 333, 747, 333, 400, 570, 300, 300, 333, 556, 540, 250, 333, 300, 330, 500, 750, 750, 750, 500, 722, 722, 722, 722, 722, 722, 1000, 722,
  667, 667, 667, 667, 389, 389, 389, 389, 722, 722, 778, 778, 778, 778, 778, 570, 778, 722, 722, 722, 722, 722, 611, 556, 500, 500, 500, 500,
  500, 500, 722, 444, 444, 444, 444, 444, 278, 278, 278, 278, 500, 556, 500, 500, 500, 500, 500, 570, 500, 556, 556, 556, 556, 500, 556, 500,
];

// Times-Italic.
const TIMES_I = [
  250, 333, 420, 500, 500, 833, 778, 214, 333, 333, 500, 675, 250, 333, 250, 278, 500, 500, 500, 500, 500, 500, 500, 500, 500, 500, 333, 333,
  675, 675, 675, 500, 920, 611, 611, 667, 722, 611, 611, 722, 722, 333, 444, 667, 556, 833, 667, 722, 611, 722, 611, 500, 556, 722, 611, 833,
  611, 556, 556, 389, 278, 389, 422, 500, 333, 500, 500, 444, 500, 444, 278, 500, 500, 278, 278, 444, 278, 722, 500, 500, 500, 500, 389, 389,
  278, 500, 444, 667, 444, 444, 389, 400, 275, 400, 541, 350, 500, 350, 333, 500, 556, 889, 500, 500, 333, 1000, 500, 333, 944, 350, 556, 350,
  350, 333, 333, 556, 556, 350, 500, 889, 333, 980, 389, 333, 667, 350, 389, 556, 250, 389, 500, 500, 500, 500, 275, 500, 333, 760, 276, 500,
  675, 333, 760, 333, 400, 675, 300, 300, 333, 500, 523, 250, 333, 300, 310, 500, 750, 750, 750, 500, 611, 611, 611, 611, 611, 611, 889, 667,
  611, 611, 611, 611, 333, 333, 333, 333, 722, 667, 722, 722, 722, 722, 722, 675, 722, 722, 722, 722, 722, 556, 611, 500, 500, 500, 500, 500,
  500, 500, 667, 444, 444, 444, 444, 444, 278, 278, 278, 278, 500, 500, 500, 500, 500, 500, 500, 675, 500, 500, 500, 500, 500, 444, 500, 444,
];
// Times-BoldItalic.
const TIMES_BI = [
  250, 389, 555, 500, 500, 833, 778, 278, 333, 333, 500, 570, 250, 333, 250, 278, 500, 500, 500, 500, 500, 500, 500, 500, 500, 500, 333, 333,
  570, 570, 570, 500, 832, 667, 667, 667, 722, 667, 667, 722, 778, 389, 500, 667, 611, 889, 722, 722, 611, 722, 667, 556, 611, 722, 667, 889,
  667, 611, 611, 333, 278, 333, 570, 500, 333, 500, 500, 444, 500, 444, 333, 500, 556, 278, 278, 500, 278, 778, 556, 500, 500, 500, 389, 389,
  278, 556, 444, 667, 500, 444, 389, 348, 220, 348, 570, 350, 500, 350, 333, 500, 500, 1000, 500, 500, 333, 1000, 556, 333, 944, 350, 611, 350,
  350, 333, 333, 500, 500, 350, 500, 1000, 333, 1000, 389, 333, 722, 350, 389, 611, 250, 389, 500, 500, 500, 500, 220, 500, 333, 747, 266, 500,
  606, 333, 747, 333, 400, 570, 300, 300, 333, 576, 500, 250, 333, 300, 300, 500, 750, 750, 750, 500, 667, 667, 667, 667, 667, 667, 944, 667,
  667, 667, 667, 667, 389, 389, 389, 389, 722, 722, 722, 722, 722, 722, 722, 570, 722, 722, 722, 722, 722, 611, 611, 500, 500, 500, 500, 500,
  500, 500, 722, 444, 444, 444, 444, 444, 278, 278, 278, 278, 500, 556, 500, 500, 500, 500, 500, 570, 500, 556, 556, 556, 556, 444, 500, 444,
];

// The standard PDF families a resume can be drawn in. Courier is fixed width (600 for every glyph).
const FONTS = {
  helvetica: { regular: "Helvetica", bold: "Helvetica-Bold", italic: "Helvetica-Oblique", boldItalic: "Helvetica-BoldOblique", widths: HELV, boldWidths: HELV_B, italicWidths: HELV, boldItalicWidths: HELV_B },
  times: { regular: "Times-Roman", bold: "Times-Bold", italic: "Times-Italic", boldItalic: "Times-BoldItalic", widths: TIMES, boldWidths: TIMES_B, italicWidths: TIMES_I, boldItalicWidths: TIMES_BI },
  courier: { regular: "Courier", bold: "Courier-Bold", italic: "Courier-Oblique", boldItalic: "Courier-BoldOblique", widths: null, boldWidths: null, italicWidths: null, boldItalicWidths: null },
};
const fontOf = (font) => FONTS[font] || FONTS.helvetica;

// Embedded TrueType families (registerFont): each style keeps its file and readTtf's info.
const STYLE_WIDTHS = { regular: "widths", bold: "boldWidths", italic: "italicWidths", boldItalic: "boldItalicWidths" };

/** Makes family usable wherever a font name is taken; style is regular, bold, italic or boldItalic. */
export function registerFont(family, style, bytes) {
  const info = readTtf(bytes);
  const fam = (FONTS[family] ||= { embedded: {} });
  fam[style] = info.postscriptName;
  fam[STYLE_WIDTHS[style]] = info.widths.slice(32);
  fam.embedded[style] = { bytes, info };
}

const BUNDLED = {
  cmu: { regular: "src/fonts/cmunrm.ttf", bold: "src/fonts/cmunbx.ttf", italic: "src/fonts/cmunti.ttf", boldItalic: "src/fonts/cmunbi.ttf" },
};
let bundled = null;

/** Registers the fonts shipped in src/fonts/ (CMU Serif as "cmu"); fetchBytes(path) -> Uint8Array. */
export function loadBundledFonts(fetchBytes) {
  bundled ||= (async () => {
    for (const [family, files] of Object.entries(BUNDLED)) {
      for (const [style, path] of Object.entries(files)) registerFont(family, style, await fetchBytes(path));
    }
  })().catch((e) => {
    bundled = null;
    throw e;
  });
  return bundled;
}

// Map common Unicode punctuation into WinAnsiEncoding bytes.
const WIN_ANSI = {
  "•": 0x95, // bullet
  "–": 0x96, // en dash
  "—": 0x97, // em dash
  "‘": 0x91,
  "’": 0x92,
  "“": 0x93,
  "”": 0x94,
  "…": 0x85,
  " ": 0x20,
};

// The rest of Windows-1252's 0x80-0x9F range.
Object.assign(WIN_ANSI, {
  "€": 0x80, "‚": 0x82, "ƒ": 0x83, "„": 0x84, "†": 0x86, "‡": 0x87, "ˆ": 0x88, "‰": 0x89, "Š": 0x8a, "‹": 0x8b,
  "Œ": 0x8c, "Ž": 0x8e, "˜": 0x98, "™": 0x99, "š": 0x9a, "›": 0x9b, "œ": 0x9c, "ž": 0x9e, "Ÿ": 0x9f,
});

// Letters with no accent to strip (so NFD can't reduce them) and common symbols, as plain text,
// instead of "?" in someone's name or bullet.
const TRANSLIT = {
  "ł": "l", "Ł": "L", "đ": "d", "Đ": "D", "ı": "i", "ŋ": "ng", "ħ": "h", "Ħ": "H", "ŧ": "t", "ĸ": "k",
  "→": "->", "←": "<-", "↔": "<->", "⇒": "=>", "≥": ">=", "≤": "<=", "≠": "!=", "≈": "~", "−": "-",
  "‐": "-", "‑": "-", "‒": "-", "―": "-", "′": "'", "″": "\"", "✓": "", "✔": "", "◦": "-", "▪": "-", "‣": "-",
};

// Chinese, Japanese, and Korean characters (Basic Multilingual Plane). Helvetica has none of them,
// so they're drawn with one of PDF's standard CJK fonts instead (see cjkFont below).
const CJK_RANGES = [
  [0x1100, 0x11ff], // Hangul Jamo
  [0x2e80, 0x2fdf], // CJK radicals
  [0x3000, 0x30ff], // CJK punctuation, Hiragana, Katakana
  [0x3100, 0x31ff], // Bopomofo, Hangul compatibility Jamo, Katakana extensions
  [0x3200, 0x33ff], // enclosed CJK, compatibility
  [0x3400, 0x4dbf], // CJK extension A
  [0x4e00, 0x9fff], // CJK unified ideographs
  [0xac00, 0xd7af], // Hangul syllables
  [0xf900, 0xfaff], // CJK compatibility ideographs
  [0xff00, 0xffef], // full- and half-width forms
];
export const isCJK = (code) => CJK_RANGES.some(([a, b]) => code >= a && code <= b);

// One character for the page: WinAnsi bytes as single characters, CJK characters kept as themselves
// (above 0xFF). null when the standard fonts can't draw it (Cyrillic, Greek, Arabic, Hebrew...).
function winAnsiChar(ch) {
  const code = ch.codePointAt(0);
  if (WIN_ANSI[ch] !== undefined) return String.fromCharCode(WIN_ANSI[ch]);
  if (code >= 32 && code <= 126) return ch;
  if (code >= 0xa0 && code <= 0xff) return ch; // Latin-1 (é, ñ, á...) maps 1:1 in WinAnsi
  if (code === 9) return " ";
  if (isCJK(code)) return ch;
  if (TRANSLIT[ch] !== undefined) return TRANSLIT[ch];
  if (code < 32) return ""; // other control characters (e.g. form feeds from PDF text)
  // Strip accents from anything else; what's left over can't be drawn.
  const base = ch.normalize("NFD").replace(/[̀-ͯ]/g, "");
  return base.length === 1 && base.charCodeAt(0) < 127 ? base : null;
}

function toWinAnsi(str) {
  let out = "";
  for (const ch of str.normalize("NFC")) out += winAnsiChar(ch) ?? "?";
  return out;
}

// How many characters of text would print as "?" (a name in Cyrillic or Greek, say).
export function unrenderableChars(text) {
  let n = 0;
  for (const ch of String(text || "").normalize("NFC")) if (winAnsiChar(ch) === null) n++;
  return n;
}

// A style is { bold, italic } (a run works too); the old boolean means bold.
const styleOf = (style) => (style === true ? { bold: true } : style || {});
function widthTable(f, st) {
  const table = st.bold ? (st.italic ? f.boldItalicWidths : f.boldWidths) : st.italic ? f.italicWidths : f.widths;
  return table === undefined ? (st.bold && f.boldWidths) || f.widths : table; // an embedded family missing a style
}

function charWidth(c, table) {
  const code = c.charCodeAt(0);
  if (code >= 0xff61 && code <= 0xffdc) return 500; // half-width forms
  if (code > 0xff) return 1000; // CJK: full width
  if (!table) return 600; // Courier
  return (code >= 32 && table[code - 32]) || table[0];
}

export function textWidth(s, size, style = false, font = "helvetica") {
  const table = widthTable(fontOf(font), styleOf(style));
  let w = 0;
  for (const c of s) w += charWidth(c, table);
  return (w / 1000) * size;
}

// Splits a word wider than the line (a long URL) into pieces that fit.
function breakLongWord(word, size, maxWidth, bold, font) {
  if (textWidth(word, size, bold, font) <= maxWidth) return [word];
  const parts = [];
  let cur = "";
  for (const c of word) {
    if (cur && textWidth(cur + c, size, bold, font) > maxWidth) {
      parts.push(cur);
      cur = "";
    }
    cur += c;
  }
  if (cur) parts.push(cur);
  return parts;
}

function wrap(text, size, maxWidth, bold = false, font = "helvetica") {
  const words = text.split(/\s+/).filter(Boolean).flatMap((w) => breakLongWord(w, size, maxWidth, bold, font));
  const lines = [];
  let line = "";
  for (const word of words) {
    const candidate = line ? line + " " + word : word;
    if (textWidth(candidate, size, bold, font) <= maxWidth || !line) line = candidate;
    else {
      lines.push(line);
      line = word;
    }
  }
  if (line) lines.push(line);
  return lines;
}

// Runs: { text, bold?, italic?, underline?, href? } (marks.js). Text in runs is already WinAnsi.
const STYLE_KEYS = ["bold", "italic", "underline", "href", "size"];
const sameStyle = (a, b) => STYLE_KEYS.every((k) => (a[k] || false) === (b[k] || false));
function pushSeg(segs, text, style) {
  if (!text) return;
  const last = segs[segs.length - 1];
  if (last && sameStyle(last, style)) last.text += text;
  else {
    const seg = { text };
    for (const k of STYLE_KEYS) if (style[k]) seg[k] = style[k];
    segs.push(seg);
  }
}

// Text with marks as runs ready to draw; base styles every run (a bold table head).
function markRuns(text, base = {}) {
  return parseMarks(String(text || "")).map((r) => ({ ...base, ...r, text: toWinAnsi(r.text) }));
}

export function runsWidth(runs, size, font = "helvetica") {
  return runs.reduce((w, r) => w + textWidth(r.text, r.size || size, r, font), 0);
}

// Splits a word (a list of runs) wider than the line into pieces that fit.
function breakLongRuns(word, size, maxWidth, font) {
  if (runsWidth(word, size, font) <= maxWidth) return [word];
  const parts = [];
  let cur = [];
  let w = 0;
  for (const r of word) {
    for (const c of r.text) {
      const cw = textWidth(c, r.size || size, r, font);
      if (cur.length && w + cw > maxWidth) {
        parts.push(cur);
        cur = [];
        w = 0;
      }
      pushSeg(cur, c, r);
      w += cw;
    }
  }
  if (cur.length) parts.push(cur);
  return parts;
}

/**
 * Wraps runs into lines (each a list of runs), breaking at whitespace like wrap(): runs of
 * whitespace become one space, which keeps the style it was written in (an underline goes on
 * under the space between two underlined words). firstWidth: a narrower first line.
 */
export function wrapRuns(runs, size, maxWidth, font = "helvetica", firstWidth = maxWidth) {
  const words = [];
  let cur = null;
  let space = [];
  for (const r of runs) {
    for (const piece of r.text.split(/(\s+)/)) {
      if (!piece) continue;
      if (/^\s+$/.test(piece)) {
        if (cur) {
          words.push(cur);
          cur = null;
        }
        if (words.length && !space.length) pushSeg(space, " ", r);
      } else {
        if (!cur) {
          cur = { space, word: [] };
          space = [];
        }
        pushSeg(cur.word, piece, r);
      }
    }
  }
  if (cur) words.push(cur);
  const lines = [];
  let line = [];
  let w = 0;
  for (const wd of words) {
    breakLongRuns(wd.word, size, maxWidth, font).forEach((part, i) => {
      const gap = i === 0 ? wd.space : [];
      const pw = runsWidth(part, size, font);
      const gw = runsWidth(gap, size, font);
      if (line.length && w + gw + pw > (lines.length ? maxWidth : firstWidth)) {
        lines.push(line);
        line = [];
        w = 0;
      }
      if (line.length) {
        for (const g of gap) pushSeg(line, g.text, g);
        w += gw;
      }
      for (const p of part) pushSeg(line, p.text, p);
      w += pw;
    });
  }
  if (line.length) lines.push(line);
  return lines;
}

// One line of runs as a page op: a plain line stays the old text op, so plain text draws as before.
function lineOp(x, y, size, runs, extra = {}) {
  const only = runs[0];
  if (runs.length === 1 && !only.italic && !only.underline && !only.href && !only.size) return { kind: "text", x, y, size, bold: !!only.bold, s: only.text, ...extra };
  return { kind: "runs", x, y, size, runs, ...extra };
}

// layout() shadows textWidth and wrap with versions bound to its font.
const textWidthIn = textWidth;
const wrapIn = wrap;

const latin1 = (bytes) => {
  let s = "";
  for (let i = 0; i < bytes.length; i += 8192) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 8192));
  return s;
};
// A subset font's name starts with six capital letters made from what it holds.
function subsetTag(key) {
  let h = 2166136261;
  for (let i = 0; i < key.length; i++) h = Math.imul(h ^ key.charCodeAt(i), 16777619) >>> 0;
  let tag = "";
  for (let i = 0; i < 6; i++) {
    tag += String.fromCharCode(65 + (h % 26));
    h = Math.floor(h / 26) || 0x9e3779b9 >>> i;
  }
  return tag;
}

// A link's address as printable ASCII (anything else percent-encoded) for a PDF string.
const uriAscii = (u) => u.replace(/[^\x20-\x7e]/g, (c) => encodeURIComponent(c));

function esc(s) {
  return s.replace(/\\/g, "\\\\").replace(/\(/g, "\\(").replace(/\)/g, "\\)");
}

// Parse the plain-text resume into blocks.
export function parseResume(text) {
  const raw = text.split("=== NOTES ===")[0];
  const lines = raw.split(/\r?\n/).map((l) => l.replace(/\s+$/, ""));
  const nonEmpty = lines.filter((l) => l.trim());
  const blocks = [];
  let idx = 0;
  // Header: first line = name, second line (if not a section) = contact.
  if (nonEmpty[0] && !nonEmpty[0].startsWith("#")) {
    blocks.push({ type: "name", text: nonEmpty[0].replace(/^\*+|\*+$/g, "").trim() });
    idx = 1;
    if (nonEmpty[1] && !nonEmpty[1].startsWith("#")) {
      blocks.push({ type: "contact", text: nonEmpty[1].trim() });
      idx = 2;
    }
  }
  for (const l of nonEmpty.slice(idx)) {
    const t = l.trim();
    if (t.startsWith("### ")) {
      const parts = t.slice(4).split("|").map((p) => p.trim()).filter(Boolean);
      blocks.push({ type: "entry", parts });
    } else if (t.startsWith("## ")) blocks.push({ type: "section", text: t.slice(3).trim() });
    else if (/^[-*•]\s+/.test(t)) blocks.push({ type: "bullet", text: t.replace(/^[-*•]\s+/, "") });
    else blocks.push({ type: "text", text: t });
  }
  return blocks;
}

/**
 * Render resume text to a PDF. Returns Uint8Array.
 * Auto-shrinks font size (down to 8.5pt) to try to fit on one page; overflows to more pages if needed.
 * font: "helvetica" (default), "times", or "courier".
 */
export function resumeToPdf(text, { title = "Resume", font = "helvetica", marks = true } = {}) {
  // marks: false for text written without formatting marks (pasted, whole-text tailoring, older
  // resumes): its stars and underscores print as written.
  const blocks = parseResume(text).map((b) => (!marks && (b.type === "bullet" || b.type === "text") ? { ...b, text: escapeMarks(b.text) } : b));
  for (let base = 10.5; base >= 8.5; base -= 0.5) {
    const pages = layout(blocks, base, font);
    if (pages.length === 1 || base <= 8.5) return buildPdf(pages, title, font);
  }
}

/**
 * How a resume lays out at one size, without building the PDF: the page count and the points left
 * on the last page. Tailoring uses it to fill exactly one page.
 */
export function resumeLayoutInfo(text, { font = "helvetica", base = 10.5 } = {}) {
  const pages = layout(parseResume(text), base, font);
  return { pages: pages.length, remaining: pages.remaining };
}

/**
 * Render a plain-text letter (cover letter) to PDF in a template's look (letter-templates.js).
 * The first block is the header when hasHeader() says so (name, then contact items joined by " | ").
 * Lines starting with "- " are bullets; other blocks are paragraphs, kept line by line. The template
 * also reads a T-format table, project blocks, and bold lead-ins back from the text (see letter.js).
 * font: the resume's family, used unless the template sets its own. skills: the sidebar's list.
 */
export function letterToPdf(text, { title = "Cover Letter", font = "helvetica", template = "modern", skills = [] } = {}) {
  const t = templateOf(template);
  const parts = String(text || "").split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean);
  let header = null;
  if (hasHeader(parts)) {
    const head = parts.shift().split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    header = { name: head[0], contact: head.slice(1).flatMap((l) => l.split(" | ")).map((x) => x.trim()).filter(Boolean) };
  }
  const family = t.look.font || font;
  return buildPdf(layoutLetter(header, parts, family, t, skills), title, family);
}

const LETTER_X = 72;
const SIGN_OFF_RE = /^(best|sincerely|regards|best regards|kind regards|thanks|thank you|warmly|cheers),$/i;
const SIDEBAR_W = 140; // the sidebar column, from LETTER_X - 18
const LEAD_RE = /^([^:.\n]{2,40}):\s+(.+)$/s;
const LINK_RE = /^(https?:\/\/)?[\w-]+(\.[\w-]+)+(\/\S*)?$/;

function layoutLetter(header, parts, font, t, skills = []) {
  const size = t.look.size || 11;
  const lh = size * (t.look.leading || 1.3);
  const sidebar = t.look.header === "sidebar" && header;
  const left = sidebar ? LETTER_X - 18 + SIDEBAR_W + 26 : LETTER_X;
  const right = PAGE_W - (sidebar ? 60 : LETTER_X);
  const maxW = right - left;
  const top = PAGE_H - 72;
  const pages = [[]];
  let y = top;
  const page = () => pages[pages.length - 1];
  const ensure = (h) => {
    if (y - h < 60) {
      pages.push([]);
      y = top;
    }
  };
  // Text is converted to WinAnsi once, in lines(); width() and text() take converted text (a second
  // toWinAnsi would turn curly quotes and dashes into "?").
  const width = (s, sz, bold = false) => textWidthIn(s, sz, bold, font);
  const text = (s, sz, { x = left, gray, spacing, bold = false } = {}) => page().push({ kind: "text", x, y: y - sz, size: sz, bold, s, gray, spacing });
  const lines = (s, sz, w = maxW, bold = false) => wrapIn(toWinAnsi(s), sz, w, bold, font);
  const rule = (x1 = left, x2 = right, gray = 0.78) => page().push({ kind: "line", x1, x2, y, gray });
  // Body text keeps its marks: runLines wraps them, runs() draws one line.
  const runLines = (s, sz, w = maxW, bold = false, first = w) => wrapRuns(markRuns(s, bold ? { bold: true } : {}), sz, w, font, first);
  const runs = (line, sz, { x = left, gray } = {}) => page().push(lineOp(x, y - sz, sz, line, { gray }));

  if (header) drawHeader();

  let signed = false;
  for (const p of parts) {
    const rows = p.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    if (signed) y -= lh; // room to sign between the sign-off and the name
    if (rows.every((l) => /^[-•]\s+/.test(l))) bulletBlock(rows);
    else if (t.content.rows && rows.length >= 2 && rows.every((l) => l.split(" | ").length === 2)) tableBlock(rows);
    else if (t.content.projects && rows.length >= 2 && rows[0].length <= 70 && !/[.!?]$/.test(rows[0])) projectBlock(rows);
    else if (t.content.leadIns && rows.length === 1 && LEAD_RE.test(rows[0])) leadBlock(rows[0]);
    else for (const row of rows) para(row);
    y -= lh * 0.6;
    signed = rows.length === 1 && SIGN_OFF_RE.test(rows[0]);
  }
  return pages;

  function para(row, sz = size, opts = {}) {
    const rowLines = opts.plain ? lines(row, sz, maxW, opts.bold).map((l) => [{ text: l, bold: opts.bold }]) : runLines(row, sz, maxW, opts.bold);
    for (const l of rowLines) {
      const step = sz === size ? lh : sz * 1.3;
      ensure(step);
      if (opts.plain) text(l[0].text, sz, opts);
      else runs(l, sz, opts);
      y -= step;
    }
  }
  function bulletBlock(rows) {
    for (const row of rows) {
      runLines(row.replace(/^[-•]\s+/, ""), size, maxW - 14).forEach((l, i) => {
        ensure(lh);
        if (i === 0) text("\x95", size, { x: left + 2 });
        runs(l, size, { x: left + 14 });
        y -= lh;
      });
    }
  }
  // "What you need | What I bring": the first row is the head, each row ruled under.
  function tableBlock(rows) {
    const gap = 14;
    const w1 = Math.round(maxW * 0.36);
    const w2 = maxW - w1 - gap;
    y -= 2;
    rows.forEach((row, i) => {
      const [a, b] = row.split(" | ");
      const head = i === 0;
      const sz = head ? size - 1.5 : size;
      const gray = head ? 0.4 : undefined;
      const la = runLines(a, sz, w1, true);
      const lb = runLines(b, sz, w2, head);
      const h = Math.max(la.length, lb.length) * sz * 1.3;
      ensure(h + 8);
      const y0 = y;
      for (const l of la) {
        runs(l, sz, { gray });
        y -= sz * 1.3;
      }
      y = y0;
      for (const l of lb) {
        runs(l, sz, { x: left + w1 + gap, gray });
        y -= sz * 1.3;
      }
      y = y0 - h - 3;
      rule(left, right, head ? 0.55 : 0.86);
      y -= 7;
    });
  }
  // A project: its name in bold, a link line in gray, then what it shows.
  function projectBlock(rows) {
    para(rows[0], size, { bold: true });
    let rest = rows.slice(1);
    if (rest[0] && LINK_RE.test(rest[0])) {
      para(rest[0], size - 1.5, { gray: 0.4 });
      y -= 2;
      rest = rest.slice(1);
    }
    for (const r of rest) para(r);
  }
  // "Lead-in: text" with the lead-in in bold, on the paragraph's first line.
  function leadBlock(row) {
    const [, lead, rest] = row.match(LEAD_RE);
    const prefix = toWinAnsi(lead + ": ");
    const pw = width(prefix, size, true);
    const [first, ...more] = runLines(rest, size, maxW, false, maxW - pw);
    ensure(lh);
    text(prefix, size, { bold: true });
    if (first) runs(first, size, { x: left + pw });
    y -= lh;
    for (const l of more) {
      ensure(lh);
      runs(l, size);
      y -= lh;
    }
  }

  function drawHeader() {
    const style = t.look.header;
    const contactLine = header.contact.join("  |  ");
    if (style === "centered") {
      const nameSize = 20;
      for (const l of lines(header.name, nameSize)) {
        text(l, nameSize, { x: (PAGE_W - width(l, nameSize) - (l.length - 1)) / 2, spacing: 1 });
        y -= nameSize * 1.25;
      }
      for (const l of lines(contactLine, 9.5)) {
        text(l, 9.5, { x: (PAGE_W - width(l, 9.5)) / 2, gray: 0.35 });
        y -= 9.5 * 1.35;
      }
      y -= 8;
      if (t.look.rule !== false) rule(LETTER_X, PAGE_W - LETTER_X);
      y -= 22;
    } else if (style === "split") {
      // The name on the left, each contact item on its own line on the right.
      const nameSize = 20;
      const nameW = maxW * 0.55;
      const y0 = y;
      for (const l of lines(header.name, nameSize, nameW, true)) {
        text(l, nameSize, { bold: true });
        y -= nameSize * 1.2;
      }
      const yName = y;
      y = y0 + 1;
      for (const c of header.contact) {
        const l = lines(c, 9, maxW - nameW - 12)[0] || "";
        text(l, 9, { x: right - width(l, 9), gray: 0.35 });
        y -= 9 * 1.35;
      }
      y = Math.min(y, yName) - 8;
      rule();
      y -= 22;
    } else if (style === "minimal") {
      para(header.name, 13, { bold: true, plain: true });
      for (const l of lines(contactLine, 9.5)) {
        text(l, 9.5, { gray: 0.4 });
        y -= 9.5 * 1.35;
      }
      y -= 22;
    } else if (style === "sidebar") {
      // A left column: the name, contact items, and top skills, with a thin rule beside it.
      const x = LETTER_X - 18;
      const w = SIDEBAR_W;
      for (const l of lines(header.name, 16, w, true)) {
        text(l, 16, { x, bold: true });
        y -= 16 * 1.2;
      }
      y -= 10;
      const label = (s) => {
        text(s.toUpperCase(), 7.5, { x, gray: 0.45, spacing: 0.8, bold: true });
        y -= 7.5 * 1.3 + 4;
      };
      const item = (s) => {
        for (const l of lines(s, 9, w)) {
          text(l, 9, { x, gray: 0.25 });
          y -= 9 * 1.4;
        }
        y -= 2;
      };
      if (header.contact.length) {
        label("Contact");
        header.contact.forEach(item);
        y -= 10;
      }
      if (skills.length) {
        label("Skills");
        skills.forEach(item);
      }
      page().push({ kind: "vline", x: x + w + 12, y1: top + 4, y2: 72, gray: 0.82 });
      y = top;
    } else {
      // "left": the name large, "Cover Letter" under it, a light rule, the contact line in gray.
      const nameSize = 22;
      for (const l of lines(header.name, nameSize)) {
        ensure(nameSize);
        text(l, nameSize, { spacing: 1 });
        y -= nameSize * 1.2;
      }
      text("Cover Letter", 10, { gray: 0.45 });
      y -= 10 * 1.3 + 12;
      rule();
      y -= 13;
      for (const c of lines(header.contact.join(" | "), 9.5)) {
        ensure(12);
        text(c, 9.5, { gray: 0.35 });
        y -= 9.5 * 1.35;
      }
      y -= 16;
    }
  }
}

const PAGE_W = 612;
const PAGE_H = 792;
const MARGIN_X = 50;
const MARGIN_TOP = 48;
const MARGIN_BOTTOM = 48;

function layout(blocks, base, font) {
  const textWidth = (s, size, bold = false) => textWidthIn(s, size, bold, font);
  const wrap = (t, size, maxWidth, bold = false) => wrapIn(t, size, maxWidth, bold, font);
  const pages = [[]];
  let y = PAGE_H - MARGIN_TOP;
  const maxW = PAGE_W - MARGIN_X * 2;
  const lh = base * 1.28;

  const page = () => pages[pages.length - 1];
  const ensure = (h) => {
    if (y - h < MARGIN_BOTTOM) {
      pages.push([]);
      y = PAGE_H - MARGIN_TOP;
    }
  };
  const textOp = (x, yy, size, bold, s) => page().push({ kind: "text", x, y: yy, size, bold, s });
  const runLines = (text, maxWidth) => wrapRuns(markRuns(text), base, maxWidth, font);

  for (const b of blocks) {
    if (b.type === "name") {
      const size = base * 1.9;
      const s = toWinAnsi(b.text);
      ensure(size);
      textOp((PAGE_W - textWidth(s, size, true)) / 2, y - size, size, true, s);
      y -= size * 1.25;
    } else if (b.type === "contact") {
      const s = toWinAnsi(b.text);
      for (const line of wrap(s, base * 0.92, maxW)) {
        ensure(lh);
        textOp((PAGE_W - textWidth(line, base * 0.92)) / 2, y - base, base * 0.92, false, line);
        y -= lh;
      }
      y -= base * 0.3;
    } else if (b.type === "section") {
      const size = base * 1.12;
      y -= base * 0.55;
      ensure(size + 6);
      textOp(MARGIN_X, y - size, size, true, toWinAnsi(b.text.toUpperCase()));
      y -= size + 3;
      page().push({ kind: "line", x1: MARGIN_X, x2: PAGE_W - MARGIN_X, y });
      y -= base * 0.45;
    } else if (b.type === "entry") {
      const parts = b.parts.map(toWinAnsi);
      let right = "";
      let left = parts;
      if (parts.length >= 3) {
        right = parts[parts.length - 1];
        left = parts.slice(0, -1);
      }
      ensure(lh);
      const rightW = right ? textWidth(right, base) : 0;
      const leftText = left.join(", ");
      const leftLines = wrap(leftText, base, maxW - rightW - 12, true);
      leftLines.forEach((line, i) => {
        ensure(lh);
        textOp(MARGIN_X, y - base, base, true, line);
        if (i === 0 && right) textOp(PAGE_W - MARGIN_X - rightW, y - base, base, false, right);
        y -= lh;
      });
    } else if (b.type === "bullet") {
      const indent = 12;
      runLines(b.text, maxW - indent).forEach((line, i) => {
        ensure(lh);
        if (i === 0) textOp(MARGIN_X + 2, y - base, base, false, "\x95");
        page().push(lineOp(MARGIN_X + indent, y - base, base, line));
        y -= lh;
      });
    } else if (b.type === "text") {
      for (const line of runLines(b.text, maxW)) {
        ensure(lh);
        page().push(lineOp(MARGIN_X, y - base, base, line));
        y -= lh;
      }
    } else if (b.type === "para") {
      for (const line of runLines(b.text, maxW)) {
        ensure(lh);
        page().push(lineOp(MARGIN_X, y - base, base, line));
        y -= lh;
      }
      y -= lh * 0.7;
    } else if (b.type === "gap") {
      y -= lh * 0.7;
    }
  }
  pages.remaining = Math.max(0, y - MARGIN_BOTTOM); // room left on the last page
  return pages;
}

// Capitals at full size and lower-case letters as capitals at 80%, as one line of runs.
function smallCaps(text, size, bold = false) {
  const runs = [];
  for (const part of String(text || "").match(/\p{Ll}+|[^\p{Ll}]+/gu) || []) {
    const lower = /^\p{Ll}/u.test(part);
    pushSeg(runs, toWinAnsi(lower ? part.toUpperCase() : part), { size: lower ? size * 0.8 : size, bold });
  }
  return runs;
}

// An entry's heading parts for the templates: what leads, what follows, dates, location.
export function headingOf(e) {
  const f = e.fields || {};
  const dates = [f.start, f.end].filter(Boolean).join(" - ");
  if (e.heading) {
    const parts = e.heading.length >= 3 ? e.heading.slice(0, -1) : e.heading;
    return { primary: parts[0] || "", secondary: parts.slice(1).join(", "), dates: e.heading.length >= 3 ? e.heading[e.heading.length - 1] : "", location: "", parts };
  }
  if (e.kind === "education") {
    const degree = [f.degree, f.major && (f.degree ? `in ${f.major}` : f.major)].filter(Boolean).join(" ");
    return { primary: f.school || degree, secondary: f.school ? degree : "", dates, location: f.location, parts: [degree || f.school, degree ? f.school : ""].filter(Boolean) };
  }
  if (e.kind === "projects") return { primary: f.name, secondary: f.tech, dates, location: "", parts: [f.name, f.tech].filter(Boolean) };
  return { primary: f.title, secondary: f.company, dates, location: f.location, parts: [f.title, f.company].filter(Boolean) };
}

const LABEL_RE = /^([^:]{1,40}):\s+(.+)$/;

function layoutDoc(doc, look, base, font) {
  const m = look.margins;
  const left = m.x;
  const right = PAGE_W - m.x;
  const maxW = right - left;
  const lh = base * (look.leading || 1.28);
  const top = PAGE_H - m.top;
  const pages = [[]];
  let y = top;
  const page = () => pages[pages.length - 1];
  const ensure = (h) => {
    if (y - h < m.bottom) {
      pages.push([]);
      y = top;
    }
  };
  const W = toWinAnsi;
  const width = (runs, size) => runsWidth(runs, size, font);
  const linkStyle = (r) => (r.href && look.linkStyle === "underline" ? { ...r, underline: true } : r);
  const put = (x, size, runs, extra) => runs.length && page().push(lineOp(x, y - size, size, runs.map(linkStyle), extra));
  const rule = () => page().push({ kind: "line", x1: left, x2: right, y });
  const centered = look.name !== "left";

  // A line with runs on the left (wrapped) and runs on the right of its first line.
  const row = (l, r, size) => {
    const rw = r.length ? width(r, size) : 0;
    const lines = wrapRuns(l, size, maxW - (rw ? rw + 12 : 0), font);
    if (!lines.length) lines.push([]);
    lines.forEach((line, i) => {
      ensure(lh);
      put(left, size, line);
      if (i === 0 && rw) put(right - rw, size, r);
      y -= lh;
    });
  };
  const bullet = (text) => {
    const indent = 12;
    wrapRuns(markRuns(text), base, maxW - indent, font).forEach((line, i) => {
      ensure(lh);
      if (i === 0) put(left + 2, base, [{ text: "\x95" }]);
      put(left + indent, base, line);
      y -= lh;
    });
    y -= look.bulletGap || 0;
  };
  const para = (runs, size = base) => {
    for (const line of wrapRuns(runs, size, maxW, font)) {
      ensure(lh);
      put(left, size, line);
      y -= lh;
    }
  };

  const { name = "", contact = [] } = doc.header || {};
  if (name) {
    const size = look.name === "centered-caps" ? base * 2.3 : base * (centered ? 1.9 : 2);
    const runs = look.name === "centered-caps" ? smallCaps(name, size, true) : [{ text: W(name), bold: true }];
    ensure(size);
    put(centered ? (PAGE_W - width(runs, size)) / 2 : left, size, runs);
    y -= size * 1.25;
  }
  if (contact.length) {
    const size = base * 0.92;
    const runs = [];
    contact.forEach((c, i) => {
      if (i) runs.push({ text: " | " });
      runs.push(c.href ? { text: W(c.text), href: c.href } : { text: W(c.text) });
    });
    for (const line of wrapRuns(runs, size, maxW, font)) {
      ensure(lh);
      put(centered ? (PAGE_W - width(line, size)) / 2 : left, size, line);
      y -= lh;
    }
    y -= base * 0.3;
  }
  if (doc.summary) {
    y -= base * 0.2;
    para(markRuns(doc.summary));
    y -= base * 0.2;
  }

  for (const s of doc.sections || []) {
    y -= base * 0.55;
    const style = look.sectionTitle;
    if (style === "smallcaps-rule") {
      const size = base * 1.2;
      ensure(size + 6 + lh * 2);
      put(left, size, smallCaps(s.title, size));
      y -= size + 2;
      rule();
      y -= base * 0.4;
    } else if (style === "light") {
      const size = base * 0.95;
      ensure(size + 6 + lh * 2);
      put(left, size, [{ text: W(s.title.toUpperCase()), bold: true }], { gray: 0.45, spacing: 1.2 });
      y -= size + 6;
    } else {
      const caps = style === "rule";
      const size = base * (caps ? 1.12 : 1.15);
      ensure(size + 6 + lh * 2);
      put(left, size, [{ text: W(caps ? s.title.toUpperCase() : s.title), bold: true }]);
      y -= size + 3;
      if (look.rule) {
        rule();
        y -= base * 0.45;
      } else y -= base * 0.25;
    }

    for (const e of s.entries || []) {
      const h = headingOf(e);
      const dates = h.dates ? [{ text: W(h.dates) }] : [];
      if (look.heading === "two-line") {
        if (e.kind === "projects" && !e.heading) {
          const l = [{ text: W(h.primary), bold: true }];
          if (h.secondary) l.push({ text: W(" | " + h.secondary), italic: true });
          row(l, dates, base);
        } else {
          row([{ text: W(h.primary), bold: true }], dates, base);
          if (h.secondary || h.location) row(h.secondary ? [{ text: W(h.secondary), italic: true }] : [], h.location ? [{ text: W(h.location), italic: true }] : [], base);
        }
      } else {
        const l = [{ text: W(h.parts.join(", ")), bold: true }];
        if (h.location) l.push({ text: W(", " + h.location) });
        row(l, dates, base);
      }
      if (e.fields?.gpa && !e.heading) bullet(`GPA: ${e.fields.gpa}`);
      for (const b of e.bullets || []) bullet(b);
      y -= look.entryGap || 0;
    }
    for (const it of s.items || []) {
      if (s.bulleted) bullet(it);
      else {
        const label = it.match(LABEL_RE);
        // Skills lines are plain text (they're also what autofill and keyword matching read), never marks.
        para(label ? [{ text: W(label[1] + ": "), bold: true }, { text: W(label[2]) }] : [{ text: W(it) }]);
      }
    }
  }
  pages.remaining = Math.max(0, y - m.bottom);
  return pages;
}

/**
 * A resume doc (resume-doc.js) drawn in a template (resume-templates.js). With fit, the size steps
 * down by 0.5 from the template's size (or the given one) to its floor until it's one page.
 * font: one of the template's fonts, instead of its own. Returns { bytes, pages, size }.
 */
export function renderResume(doc, { template, size = null, fit = true, title = "Resume", font = null } = {}) {
  const { pages, size: s, family } = fitDoc(doc, { template, size, fit, font });
  return { bytes: buildPdf(pages, title, family), pages: pages.length, size: s };
}

/** How a doc lays out in a template, without building the PDF: { pages, size, remaining }. */
export function resumeDocInfo(doc, opts = {}) {
  const { pages, size } = fitDoc(doc, opts);
  return { pages: pages.length, size, remaining: pages.remaining };
}

/** A resume doc's pages as drawing ops (what renderResume builds the PDF from): { pages, size, family }. */
export function resumePages(doc, opts = {}) {
  return fitDoc(doc, opts);
}

/** A letter's pages as drawing ops, as letterToPdf lays them out: { pages, family }. */
export function letterPages(text, { font = "helvetica", template = "modern", skills = [] } = {}) {
  const t = templateOf(template);
  const parts = String(text || "").split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean);
  let header = null;
  if (hasHeader(parts)) {
    const head = parts.shift().split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    header = { name: head[0], contact: head.slice(1).flatMap((l) => l.split(" | ")).map((x) => x.trim()).filter(Boolean) };
  }
  const family = t.look.font || font;
  return { pages: layoutLetter(header, parts, family, t, skills), family };
}

// WinAnsi text (as ops hold it) back to Unicode, for drawing it on a page.
const FROM_WIN_ANSI = Object.fromEntries(Object.entries(WIN_ANSI).filter(([, code]) => code >= 0x80 && code <= 0x9f).map(([ch, code]) => [String.fromCharCode(code), ch]));
export const fromWinAnsi = (s = "") => [...s].map((c) => FROM_WIN_ANSI[c] ?? c).join("");
export const PAGE_SIZE = { w: 612, h: 792 };

function fitDoc(doc, { template, size = null, fit = true, font = null } = {}) {
  const { look } = resumeTemplate(template);
  const family = font || look.font;
  let s = size ?? look.size;
  let pages = layoutDoc(doc, look, s, family);
  while (fit && pages.length > 1 && s - 0.5 >= look.floor) {
    s = Math.round((s - 0.5) * 2) / 2;
    pages = layoutDoc(doc, look, s, family);
  }
  return { pages, size: s, family };
}

function buildPdf(pages, title, font) {
  const objs = [];
  const add = (s) => {
    objs.push(s);
    return objs.length;
  };
  const catalogId = add(null);
  const pagesId = add(null);
  const fam = fontOf(font);
  const infoId = add(`<< /Title ${pdfTextString(title)} /Producer (OpenApply) >>`);
  const allRuns = pages.flatMap((ops) => ops.filter((o) => o.kind === "runs").flatMap((o) => o.runs));
  const resOf = (r) => (r.italic ? (r.bold ? "FBI" : "FI") : r.bold ? "F2" : "F1");
  // The characters each font resource draws (an embedded font keeps only those glyphs).
  const used = { F1: new Set(), F2: new Set(), FI: new Set(), FBI: new Set() };
  for (const ops of pages) {
    for (const o of ops) {
      if (o.kind === "text") for (const c of o.s) used[o.bold ? "F2" : "F1"].add(c.charCodeAt(0));
      if (o.kind === "runs") for (const r of o.runs) for (const c of r.text) used[resOf(r)].add(c.charCodeAt(0));
    }
  }
  const STYLE_OF = { F1: "regular", F2: "bold", FI: "italic", FBI: "boldItalic" };
  const type1 = (name) => add(`<< /Type /Font /Subtype /Type1 /BaseFont /${name} /Encoding /WinAnsiEncoding >>`);
  const embed = (res) => {
    const style = STYLE_OF[res];
    const e = fam.embedded[style] || (style === "boldItalic" && fam.embedded.bold) || fam.embedded.regular;
    const gids = new Set([...used[res]].filter((c) => c <= 0xff).map((c) => e.info.gids[c]));
    const sub = subsetTtf(e.bytes, gids);
    const name = `${subsetTag([...gids].sort((a, b) => a - b).join(",") + res)}+${e.info.postscriptName}`;
    const i = e.info;
    const file = add(`<< /Length ${sub.length} /Length1 ${sub.length} >>\nstream\n${latin1(sub)}\nendstream`);
    const desc = add(`<< /Type /FontDescriptor /FontName /${name} /Flags ${i.flags} /FontBBox [${i.bbox.join(" ")}] /ItalicAngle ${i.italicAngle} /Ascent ${i.ascent} /Descent ${i.descent} /CapHeight ${i.capHeight} /StemV 80 /FontFile2 ${file} 0 R >>`);
    return add(`<< /Type /Font /Subtype /TrueType /BaseFont /${name} /FirstChar 32 /LastChar 255 /Widths [${i.widths.slice(32).join(" ")}] /Encoding /WinAnsiEncoding /FontDescriptor ${desc} 0 R >>`);
  };
  // Standard fonts: regular and bold always, italics only when used. Embedded: only what's used.
  let baseRes = "";
  for (const res of ["F1", "F2", "FI", "FBI"]) {
    const needed = used[res].size > 0 || (!fam.embedded && (res === "F1" || res === "F2"));
    if (needed) baseRes += ` /${res} ${fam.embedded ? embed(res) : type1(fam[STYLE_OF[res]])} 0 R`;
  }

  // CJK text (a name in Chinese, Japanese, or Korean) uses PDF's standard CJK fonts, added only
  // when the document has some. Each run gets the font for its script (see cjkFamily).
  const allText = pages.flatMap((ops) => ops.filter((o) => o.kind === "text").map((o) => o.s)).join("") + allRuns.map((r) => r.text).join("");
  const hasKana = KANA_RE.test(allText);
  const cjkFonts = new Map(); // family -> { res: "F3" | "F4" | "F5", codes: Set }
  const runsOf = (s) => s.match(/[\u0000-ÿ]+|[ᄀ-ᇿ㄰-㆏가-힯]+|[^\u0000-ÿᄀ-ᇿ㄰-㆏가-힯]+/g) || [];
  for (const run of runsOf(allText)) {
    if (run.charCodeAt(0) <= 0xff) continue;
    const fam = cjkFamily(run, hasKana);
    if (!cjkFonts.has(fam)) cjkFonts.set(fam, { res: "F" + (3 + cjkFonts.size), codes: new Set() });
    for (const c of run) cjkFonts.get(fam).codes.add(c.charCodeAt(0));
  }
  for (const [fam, entry] of cjkFonts) {
    const f = CJK_FONTS[fam];
    const desc = add(`<< /Type /FontDescriptor /FontName /${f.name} /Flags 6 /FontBBox [-25 -254 1000 880] /ItalicAngle 0 /Ascent 880 /Descent -120 /CapHeight 880 /StemV 93 >>`);
    const cid = add(`<< /Type /Font /Subtype /CIDFontType0 /BaseFont /${f.name} /CIDSystemInfo << /Registry (Adobe) /Ordering (${f.ordering}) /Supplement ${f.supplement} >> /FontDescriptor ${desc} 0 R /DW 1000 >>`);
    const cmap = toUnicodeCMap([...entry.codes]);
    const toUni = add(`<< /Length ${cmap.length} >>\nstream\n${cmap}endstream`);
    entry.id = add(`<< /Type /Font /Subtype /Type0 /BaseFont /${f.name} /Encoding /${f.encoding} /DescendantFonts [${cid} 0 R] /ToUnicode ${toUni} 0 R >>`);
  }
  const fontRes = baseRes + [...cjkFonts.values()].map((e) => ` /${e.res} ${e.id} 0 R`).join("");
  const shownRun = (s, res, size) => {
    let out = "";
    for (const run of runsOf(s)) {
      out += run.charCodeAt(0) > 0xff
        ? `/${cjkFonts.get(cjkFamily(run, hasKana)).res} ${size.toFixed(2)} Tf <${utf16Hex(run)}> Tj `
        : `/${res} ${size.toFixed(2)} Tf (${esc(run)}) Tj `;
    }
    return out;
  };

  const pageIds = [];
  for (const ops of pages) {
    let stream = "";
    const annots = [];
    for (const op of ops) {
      if (op.kind === "text" || op.kind === "runs") {
        // One text object; runs (Latin, CJK, each style) follow each other (each Tj moves the pen along).
        let shown = "";
        let deco = "";
        if (op.kind === "text") shown = shownRun(op.s, op.bold ? "F2" : "F1", op.size);
        else {
          let x = op.x;
          for (const r of op.runs) {
            shown += shownRun(r.text, resOf(r), r.size || op.size);
            const w = textWidth(r.text, r.size || op.size, r, font);
            if (r.underline) {
              const uy = (op.y - op.size * 0.12).toFixed(2);
              deco += `${(op.size * 0.05).toFixed(2)} w ${op.gray ?? 0} G ${x.toFixed(2)} ${uy} m ${(x + w).toFixed(2)} ${uy} l S 0 G\n`;
            }
            if (r.href) annots.push(`<< /Type /Annot /Subtype /Link /Rect [${x.toFixed(2)} ${(op.y - op.size * 0.25).toFixed(2)} ${(x + w).toFixed(2)} ${(op.y + op.size * 0.85).toFixed(2)}] /Border [0 0 0] /A << /S /URI /URI (${esc(uriAscii(r.href))}) >> >>`);
            x += w;
          }
        }
        // Optional gray text (0 black .. 1 white) and letter spacing, reset at the end of the object.
        const pre = (op.gray != null ? `${op.gray} g ` : "") + (op.spacing ? `${op.spacing} Tc ` : "");
        const post = (op.spacing ? "0 Tc " : "") + (op.gray != null ? "0 g " : "");
        stream += `BT ${pre}${op.x.toFixed(2)} ${op.y.toFixed(2)} Td ${shown}${post}ET\n${deco}`;
      } else if (op.kind === "line") {
        stream += `0.6 w ${op.gray ?? 0.3} G ${op.x1} ${op.y.toFixed(2)} m ${op.x2} ${op.y.toFixed(2)} l S 0 G\n`;
      } else if (op.kind === "vline") {
        stream += `0.6 w ${op.gray ?? 0.3} G ${op.x} ${op.y1.toFixed(2)} m ${op.x} ${op.y2.toFixed(2)} l S 0 G\n`;
      }
    }
    const contentId = add(`<< /Length ${stream.length} >>\nstream\n${stream}endstream`);
    pageIds.push(
      add(
        `<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 ${PAGE_W} ${PAGE_H}] ` +
          `/Resources << /Font <<${fontRes} >> >> /Contents ${contentId} 0 R` +
          (annots.length ? ` /Annots [${annots.join(" ")}]` : "") +
          " >>"
      )
    );
  }
  objs[catalogId - 1] = `<< /Type /Catalog /Pages ${pagesId} 0 R >>`;
  objs[pagesId - 1] = `<< /Type /Pages /Kids [${pageIds.map((i) => `${i} 0 R`).join(" ")}] /Count ${pageIds.length} >>`;

  let out = "%PDF-1.4\n%\xE2\xE3\xCF\xD3\n";
  const offsets = [];
  objs.forEach((o, i) => {
    offsets.push(out.length);
    out += `${i + 1} 0 obj\n${o}\nendobj\n`;
  });
  const xref = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`;
  for (const off of offsets) out += `${String(off).padStart(10, "0")} 00000 n \n`;
  out += `trailer\n<< /Size ${objs.length + 1} /Root ${catalogId} 0 R /Info ${infoId} 0 R >>\nstartxref\n${xref}\n%%EOF\n`;

  const bytes = new Uint8Array(out.length);
  for (let i = 0; i < out.length; i++) bytes[i] = out.charCodeAt(i) & 0xff;
  return bytes;
}

// PDF's standard CJK fonts aren't embedded (no font file to ship): the viewer supplies a matching
// system font (checked in Chrome's viewer; Acrobat may ask to install its Asian font pack). The Unicode encodings (Uni*-UCS2-H) take
// the characters' own codes. Each font only has its own language's characters (the Korean one has
// no simplified Chinese), so a run's script picks its font: Hangul -> Korean; Chinese characters and
// kana -> Japanese in a document with kana, otherwise Chinese (which also covers traditional forms).
const CJK_FONTS = {
  ko: { name: "HYSMyeongJo-Medium", ordering: "Korea1", supplement: 1, encoding: "UniKS-UCS2-H" },
  ja: { name: "HeiseiMin-W3", ordering: "Japan1", supplement: 2, encoding: "UniJIS-UCS2-H" },
  zh: { name: "STSong-Light", ordering: "GB1", supplement: 2, encoding: "UniGB-UCS2-H" },
};
const KANA_RE = /[぀-ヿㇰ-ㇿｦ-ﾟ]/;
const cjkFamily = (run, hasKana) => (/^[ᄀ-ᇿ㄰-㆏가-힯]/.test(run) ? "ko" : hasKana ? "ja" : "zh");

const hex4 = (n) => n.toString(16).toUpperCase().padStart(4, "0");
const utf16Hex = (s) => [...s].map((c) => hex4(c.charCodeAt(0))).join("");

// Maps each 2-byte code back to its Unicode character, so the text copies and parses (ATS resume
// parsers read it) as the real characters. A bfrange may only vary its last byte, hence one per block.
function toUnicodeCMap(codes) {
  const blocks = [...new Set(codes.map((c) => c >> 8))].sort((a, b) => a - b);
  const ranges = blocks.map((b) => `<${hex4(b << 8)}> <${hex4((b << 8) | 0xff)}> <${hex4(b << 8)}>`);
  const chunks = [];
  for (let i = 0; i < ranges.length; i += 100) chunks.push(`${ranges.slice(i, i + 100).length} beginbfrange\n${ranges.slice(i, i + 100).join("\n")}\nendbfrange\n`);
  return (
    "/CIDInit /ProcSet findresource begin\n12 dict begin\nbegincmap\n" +
    "/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def\n/CMapName /OpenApply-UCS2 def\n/CMapType 2 def\n" +
    "1 begincodespacerange\n<0000> <FFFF>\nendcodespacerange\n" +
    chunks.join("") +
    "endcmap\nCMapName currentdict /CMap defineresource pop\nend\nend\n"
  );
}

// A PDF text string for the document info (title): plain when it's Latin-1, UTF-16 otherwise.
function pdfTextString(s) {
  const str = String(s || "").normalize("NFC");
  if (/^[\u0000-ÿ]*$/.test(str)) return `(${esc(toWinAnsi(str))})`;
  return `<FEFF${[...str].map((c) => {
    const cp = c.codePointAt(0);
    if (cp <= 0xffff) return hex4(cp);
    const v = cp - 0x10000;
    return hex4(0xd800 + (v >> 10)) + hex4(0xdc00 + (v & 0x3ff));
  }).join("")}>`;
}

// A safe upload file name that always ends in ".pdf" (ATS uploaders check the extension).
// Accents are stripped rather than replaced, so "José" stays readable as "Jose".
export function pdfFileName(...parts) {
  const name = parts
    .map((p) => String(p || "").normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/\.pdf$/i, "").replace(/[^A-Za-z0-9-]+/g, "_").replace(/^_+|_+$/g, ""))
    .filter(Boolean)
    .join("_");
  return (name || "Resume") + ".pdf";
}

export function bytesToBase64(bytes) {
  let bin = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) bin += String.fromCharCode(...bytes.subarray(i, i + chunk));
  return btoa(bin);
}
