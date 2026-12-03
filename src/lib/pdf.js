// Dependency-free, one-page-oriented resume PDF writer.
// Renders the structured plain-text resume format from prompts.js into a clean,
// ATS-friendly PDF (real text, standard Helvetica, no images or tables).

// Helvetica glyph widths (1/1000 em) for ASCII 32..126, from the standard AFM.
const HELV = [
  278, 278, 355, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278, 278, 556, 556, 556, 556, 556, 556, 556, 556,
  556, 556, 278, 278, 584, 584, 584, 556, 1015, 667, 667, 722, 722, 667, 611, 778, 722, 278, 500, 667, 556, 833, 722, 778,
  667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 278, 278, 278, 469, 556, 333, 556, 556, 500, 556, 556, 278, 556,
  556, 222, 222, 500, 222, 833, 556, 556, 556, 556, 333, 500, 278, 556, 500, 722, 500, 500, 500, 334, 260, 334, 584,
];
// Helvetica-Bold widths for ASCII 32..126.
const HELV_B = [
  278, 333, 474, 556, 556, 889, 722, 238, 333, 333, 389, 584, 278, 333, 278, 278, 556, 556, 556, 556, 556, 556, 556, 556,
  556, 556, 333, 333, 584, 584, 584, 611, 975, 722, 722, 722, 722, 667, 611, 778, 722, 278, 556, 722, 611, 833, 722, 778,
  667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 333, 278, 333, 584, 556, 333, 556, 611, 556, 611, 556, 333, 611,
  611, 278, 278, 556, 278, 889, 611, 611, 611, 611, 389, 556, 333, 611, 556, 778, 556, 556, 500, 389, 280, 389, 584,
];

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

function toWinAnsi(str) {
  let out = "";
  for (const ch of str.normalize("NFC")) {
    const code = ch.codePointAt(0);
    if (WIN_ANSI[ch] !== undefined) out += String.fromCharCode(WIN_ANSI[ch]);
    else if (code >= 32 && code <= 126) out += ch;
    else if (code >= 0xa0 && code <= 0xff) out += ch; // Latin-1 (é, ñ, á...) maps 1:1 in WinAnsi
    else if (code === 9) out += " ";
    else if (TRANSLIT[ch] !== undefined) out += TRANSLIT[ch];
    else if (code < 32) continue; // other control characters (e.g. form feeds from PDF text)
    else {
      // Strip accents from anything else, then fall back to "?"
      const base = ch.normalize("NFD").replace(/[̀-ͯ]/g, "");
      out += base.length === 1 && base.charCodeAt(0) < 127 ? base : "?";
    }
  }
  return out;
}

function charWidth(c, bold) {
  const code = c.charCodeAt(0);
  const table = bold ? HELV_B : HELV;
  if (code >= 32 && code <= 126) return table[code - 32];
  if (code === 0x95) return 350;
  if (code === 0x96) return 556;
  if (code === 0x97) return 1000;
  return 556;
}

export function textWidth(s, size, bold = false) {
  let w = 0;
  for (const c of s) w += charWidth(c, bold);
  return (w / 1000) * size;
}

// Splits a word wider than the line (a long URL) into pieces that fit.
function breakLongWord(word, size, maxWidth, bold) {
  if (textWidth(word, size, bold) <= maxWidth) return [word];
  const parts = [];
  let cur = "";
  for (const c of word) {
    if (cur && textWidth(cur + c, size, bold) > maxWidth) {
      parts.push(cur);
      cur = "";
    }
    cur += c;
  }
  if (cur) parts.push(cur);
  return parts;
}

function wrap(text, size, maxWidth, bold = false) {
  const words = text.split(/\s+/).filter(Boolean).flatMap((w) => breakLongWord(w, size, maxWidth, bold));
  const lines = [];
  let line = "";
  for (const word of words) {
    const candidate = line ? line + " " + word : word;
    if (textWidth(candidate, size, bold) <= maxWidth || !line) line = candidate;
    else {
      lines.push(line);
      line = word;
    }
  }
  if (line) lines.push(line);
  return lines;
}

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
    else blocks.push({ type: "text", text: t.replace(/\*\*/g, "") });
  }
  return blocks;
}

/**
 * Render resume text to a PDF. Returns Uint8Array.
 * Auto-shrinks font size (down to 8.5pt) to try to fit on one page; overflows to more pages if needed.
 */
export function resumeToPdf(text, { title = "Resume" } = {}) {
  const blocks = parseResume(text);
  for (let base = 10.5; base >= 8.5; base -= 0.5) {
    const pages = layout(blocks, base);
    if (pages.length === 1 || base <= 8.5) return buildPdf(pages, title);
  }
}

/** Render a plain-text letter (cover letter) to PDF. */
export function letterToPdf(text, { title = "Cover Letter" } = {}) {
  const blocks = text
    .split(/\n\s*\n/)
    .map((p) => ({ type: "para", text: p.replace(/\s*\n\s*/g, " ").trim() }))
    .filter((b) => b.text);
  return buildPdf(layout(blocks, 11), title);
}

const PAGE_W = 612;
const PAGE_H = 792;
const MARGIN_X = 50;
const MARGIN_TOP = 48;
const MARGIN_BOTTOM = 48;

function layout(blocks, base) {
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
      const lines = wrap(toWinAnsi(b.text), base, maxW - indent);
      lines.forEach((line, i) => {
        ensure(lh);
        if (i === 0) textOp(MARGIN_X + 2, y - base, base, false, "\x95");
        textOp(MARGIN_X + indent, y - base, base, false, line);
        y -= lh;
      });
    } else if (b.type === "text") {
      for (const line of wrap(toWinAnsi(b.text), base, maxW)) {
        ensure(lh);
        textOp(MARGIN_X, y - base, base, false, line);
        y -= lh;
      }
    } else if (b.type === "para") {
      for (const line of wrap(toWinAnsi(b.text), base, maxW)) {
        ensure(lh);
        textOp(MARGIN_X, y - base, base, false, line);
        y -= lh;
      }
      y -= lh * 0.7;
    }
  }
  return pages;
}

function buildPdf(pages, title) {
  const objs = [];
  const add = (s) => {
    objs.push(s);
    return objs.length;
  };
  const catalogId = add(null);
  const pagesId = add(null);
  const fontR = add("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>");
  const fontB = add("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>");
  const infoId = add(`<< /Title (${esc(toWinAnsi(title))}) /Producer (OpenApply) >>`);

  const pageIds = [];
  for (const ops of pages) {
    let stream = "";
    for (const op of ops) {
      if (op.kind === "text") {
        stream += `BT /${op.bold ? "F2" : "F1"} ${op.size.toFixed(2)} Tf ${op.x.toFixed(2)} ${op.y.toFixed(2)} Td (${esc(op.s)}) Tj ET\n`;
      } else if (op.kind === "line") {
        stream += `0.6 w 0.3 G ${op.x1} ${op.y.toFixed(2)} m ${op.x2} ${op.y.toFixed(2)} l S 0 G\n`;
      }
    }
    const contentId = add(`<< /Length ${stream.length} >>\nstream\n${stream}endstream`);
    pageIds.push(
      add(
        `<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 ${PAGE_W} ${PAGE_H}] ` +
          `/Resources << /Font << /F1 ${fontR} 0 R /F2 ${fontB} 0 R >> >> /Contents ${contentId} 0 R >>`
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
