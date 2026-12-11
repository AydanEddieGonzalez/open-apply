// A PDF's text, read without AI: for resume import when there's no API key (the built-in model
// can't take a PDF). Best effort and dependency-free: content streams (FlateDecode or plain), also
// inside object streams; text operators (Tj, TJ, ', ") inside BT..ET; glyphs through each font's
// ToUnicode map (bfchar, bfrange) when there is one, else WinAnsi. A scanned or image-only resume has
// no text, and the caller says so (UNREADABLE) rather than sending the model garbage.

import { inflate, latin1 } from "./fonts.js";

export const UNREADABLE = "Couldn't read the text in this PDF. Add an API key, or fill in your profile by hand.";

// WinAnsi's 0x80-0x9F differ from Latin-1.
const WINANSI = { 0x80: "€", 0x82: "‚", 0x84: "„", 0x85: "…", 0x91: "‘", 0x92: "’", 0x93: "“", 0x94: "”", 0x95: "•", 0x96: "–", 0x97: "—", 0x99: "™" };

function fromBase64(base64) {
  const bin = atob(base64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

// Every stream with its object number (when it's an object of its own) and dictionary.
async function readStreams(bytes) {
  const raw = latin1(bytes);
  const out = [];
  const re = /(?:(\d+)\s+\d+\s+obj\s*)?<<((?:(?!>>\s*stream|endobj|endstream)[\s\S]){0,4000})>>\s*stream\r?\n/g;
  let m;
  while ((m = re.exec(raw))) {
    const dict = m[2];
    const start = m.index + m[0].length;
    const len = /\/Length\s+(\d+)(?!\s+\d+\s+R)/.exec(dict);
    let end = len ? start + Number(len[1]) : raw.indexOf("endstream", start);
    if (end < start || end > raw.length) end = raw.indexOf("endstream", start);
    if (end < start) continue;
    let data = null;
    if (/\/FlateDecode/.test(dict)) {
      try {
        data = latin1(await inflate(bytes.subarray(start, end)));
      } catch {
        try {
          end = raw.indexOf("endstream", start);
          while (end > start && (raw[end - 1] === "\n" || raw[end - 1] === "\r")) end--;
          data = latin1(await inflate(bytes.subarray(start, end)));
        } catch {}
      }
    } else if (!/\/Filter/.test(dict)) data = raw.slice(start, end);
    if (data != null) out.push({ num: m[1] ? Number(m[1]) : null, dict, data });
    re.lastIndex = end;
  }
  return { raw, streams: out };
}

// Object number -> its text, from the file and from object streams (/Type /ObjStm).
function objectTable(raw, streams) {
  const objs = new Map();
  const re = /(\d+)\s+\d+\s+obj\b([\s\S]*?)endobj/g;
  let m;
  while ((m = re.exec(raw))) objs.set(Number(m[1]), m[2]);
  for (const s of streams) {
    if (!/\/Type\s*\/ObjStm/.test(s.dict)) continue;
    const first = Number(/\/First\s+(\d+)/.exec(s.dict)?.[1]);
    const n = Number(/\/N\s+(\d+)/.exec(s.dict)?.[1]);
    if (!Number.isFinite(first) || !Number.isFinite(n)) continue;
    const head = s.data.slice(0, first).trim().split(/\s+/).map(Number);
    for (let i = 0; i < n; i++) {
      const num = head[2 * i];
      const from = first + head[2 * i + 1];
      const to = i + 1 < n ? first + head[2 * i + 3] : s.data.length;
      if (!objs.has(num)) objs.set(num, s.data.slice(from, to));
    }
  }
  return objs;
}

const hexBytes = (hex) => {
  const h = hex.replace(/[^0-9a-f]/gi, "");
  const out = [];
  for (let i = 0; i < h.length; i += 2) out.push(parseInt(h.slice(i, i + 2).padEnd(2, "0"), 16));
  return out;
};
const utf16 = (hex) => {
  const b = hexBytes(hex);
  let s = "";
  for (let i = 0; i + 1 < b.length; i += 2) s += String.fromCharCode((b[i] << 8) | b[i + 1]);
  return s;
};

// A ToUnicode CMap: { width (code bytes), map: code -> text }.
function parseCMap(text) {
  const map = new Map();
  let width = 1;
  for (const block of text.matchAll(/begincodespacerange([\s\S]*?)endcodespacerange/g)) {
    const first = /<([0-9a-f]+)>/i.exec(block[1]);
    if (first) width = Math.max(1, first[1].length / 2);
  }
  for (const block of text.matchAll(/beginbfchar([\s\S]*?)endbfchar/g)) {
    for (const p of block[1].matchAll(/<([0-9a-f]+)>\s*<([0-9a-f]*)>/gi)) map.set(parseInt(p[1], 16), utf16(p[2]));
  }
  for (const block of text.matchAll(/beginbfrange([\s\S]*?)endbfrange/g)) {
    for (const p of block[1].matchAll(/<([0-9a-f]+)>\s*<([0-9a-f]+)>\s*(<[0-9a-f]*>|\[[^\]]*\])/gi)) {
      const lo = parseInt(p[1], 16);
      const hi = parseInt(p[2], 16);
      if (hi - lo > 65535) continue;
      if (p[3].startsWith("[")) {
        [...p[3].matchAll(/<([0-9a-f]*)>/gi)].forEach((d, i) => map.set(lo + i, utf16(d[1])));
      } else {
        const base = utf16(p[3].slice(1, -1));
        const last = base.charCodeAt(base.length - 1);
        for (let c = lo; c <= hi; c++) map.set(c, base.slice(0, -1) + String.fromCharCode(last + (c - lo)));
      }
    }
  }
  return { width, map };
}

// Font resource name (F1) -> its ToUnicode map, from every /Font resource dictionary. Names can
// repeat across pages for different fonts; the last one wins (best effort).
function fontMaps(objs, streamsByNum) {
  const out = new Map();
  const deref = (s) => {
    const r = /^\s*(\d+)\s+\d+\s+R/.exec(s);
    return r ? objs.get(Number(r[1])) || "" : s;
  };
  for (const body of objs.values()) {
    const res = /\/Font\s*(<<[\s\S]*?>>|\d+\s+\d+\s+R)/.exec(body);
    if (!res) continue;
    const dict = res[1].startsWith("<<") ? res[1] : deref(res[1]);
    for (const f of dict.matchAll(/\/([^\s/<>[\]()]+)\s+(\d+)\s+\d+\s+R/g)) {
      const font = objs.get(Number(f[2])) || "";
      const tu = /\/ToUnicode\s+(\d+)\s+\d+\s+R/.exec(font);
      const cmap = tu && streamsByNum.get(Number(tu[1]));
      if (cmap) out.set(f[1], parseCMap(cmap));
      // A composite font (Type0, Identity encoding) without a map shows glyph ids, not letters:
      // read as WinAnsi they'd be cipher text, so its text is skipped.
      else if (/\/Subtype\s*\/Type0|\/Encoding\s*\/Identity/.test(font)) out.set(f[1], { unmappable: true });
      else if (!out.has(f[1])) out.set(f[1], null);
    }
  }
  return out;
}

// One literal string's bytes: escapes and nested parentheses.
function literal(src, i) {
  const bytes = [];
  let depth = 1;
  for (i++; i < src.length; i++) {
    const c = src[i];
    if (c === "\\") {
      const n = src[++i];
      const esc = { n: 10, r: 13, t: 9, b: 8, f: 12 }[n];
      if (esc !== undefined) bytes.push(esc);
      else if (/[0-7]/.test(n)) {
        let o = n;
        while (o.length < 3 && /[0-7]/.test(src[i + 1])) o += src[++i];
        bytes.push(parseInt(o, 8) & 255);
      } else if (n === "\r" || n === "\n") {
        if (n === "\r" && src[i + 1] === "\n") i++;
      } else bytes.push(n.charCodeAt(0));
    } else if (c === "(") depth++, bytes.push(40);
    else if (c === ")") {
      if (--depth === 0) break;
      bytes.push(41);
    } else bytes.push(c.charCodeAt(0));
  }
  return { bytes, end: i + 1 };
}

function tokens(src) {
  const out = [];
  let i = 0;
  while (i < src.length) {
    const c = src[i];
    if (/\s/.test(c)) i++;
    else if (c === "%") while (i < src.length && src[i] !== "\n" && src[i] !== "\r") i++;
    else if (c === "(") {
      const l = literal(src, i);
      out.push({ str: l.bytes });
      i = l.end;
    } else if (c === "<" && src[i + 1] === "<") (out.push({ op: "<<" }), (i += 2));
    else if (c === ">" && src[i + 1] === ">") (out.push({ op: ">>" }), (i += 2));
    else if (c === "<") {
      const end = src.indexOf(">", i);
      out.push({ str: hexBytes(src.slice(i + 1, end < 0 ? src.length : end)) });
      i = end < 0 ? src.length : end + 1;
    } else if (c === "[" || c === "]") (out.push({ op: c }), i++);
    else if (c === "/") {
      const m = /^\/[^\s/<>[\]()%{}]*/.exec(src.slice(i, i + 200));
      out.push({ name: m[0].slice(1) });
      i += m[0].length;
    } else {
      const m = /^[^\s/<>[\]()%{}]+/.exec(src.slice(i, i + 200));
      if (!m) {
        i++;
        continue;
      }
      const n = Number(m[0]);
      out.push(Number.isFinite(n) && /^[-+.\d]/.test(m[0]) ? { num: n } : { op: m[0] });
      i += m[0].length;
    }
  }
  return out;
}

function decode(bytes, font) {
  if (font?.unmappable) return "";
  if (font?.map?.size) {
    let s = "";
    for (let i = 0; i + font.width <= bytes.length; i += font.width) {
      let code = 0;
      for (let k = 0; k < font.width; k++) code = (code << 8) | bytes[i + k];
      s += font.map.get(code) ?? "";
    }
    return s;
  }
  return bytes.map((b) => WINANSI[b] || (b >= 32 || b === 9 ? String.fromCharCode(b) : "")).join("");
}

// The text of one content stream, a line per baseline.
function streamText(src, fonts) {
  let out = "";
  let font = null;
  let lineY = 0;
  let lastY = null;
  let leading = 0;
  let moved = false; // the pen moved along the line since the last text
  const stack = [];
  const emit = (s) => {
    if (!s) return;
    if (lastY !== null && Math.abs(lineY - lastY) > 1) out = out.replace(/[ \t]+$/, "") + "\n";
    else if (moved && out && !/\s$/.test(out) && !/^\s/.test(s)) out += " ";
    out += s;
    lastY = lineY;
    moved = false;
  };
  for (const t of tokens(src)) {
    if (!t.op) {
      stack.push(t);
      continue;
    }
    const nums = stack.filter((x) => x.num !== undefined).map((x) => x.num);
    switch (t.op) {
      case "BT": // the text matrix starts over: the next Td or Tm is from the page's origin
        lineY = 0;
        break;
      case "Tf": {
        const name = [...stack].reverse().find((x) => x.name)?.name;
        if (name !== undefined) font = fonts.get(name) || null;
        break;
      }
      case "TL":
        leading = nums.at(-1) || 0;
        break;
      case "Td":
      case "TD":
        if (nums.length >= 2) {
          const [tx, ty] = nums.slice(-2);
          if (t.op === "TD") leading = -ty;
          if (ty) lineY += ty;
          if (tx) moved = true;
        }
        break;
      case "Tm":
        if (nums.length >= 6) {
          if (Math.abs(nums.at(-1) - lineY) > 1) lineY = nums.at(-1);
          else moved = true;
        }
        break;
      case "T*":
        lineY -= leading || 12;
        break;
      case "Tj":
        emit(decode(stack.findLast((x) => x.str)?.str || [], font));
        break;
      case "'":
      case '"':
        lineY -= leading || 12;
        emit(decode(stack.findLast((x) => x.str)?.str || [], font));
        break;
      case "TJ": {
        let s = "";
        const open = stack.findLastIndex((x) => x.op === "[");
        for (const x of stack.slice(open + 1)) {
          if (x.str) s += decode(x.str, font);
          else if (x.num !== undefined && x.num < -200 && !/\s$/.test(s)) s += " ";
        }
        emit(s);
        break;
      }
      case "[":
        stack.push(t);
        continue;
      case "]":
        continue;
    }
    stack.length = 0;
  }
  return out;
}

// Enough letters to be a resume (a scanned page reads as nothing or a few stray marks), in words
// rather than runs of shifted glyph codes (a font with no letter map read as if it had one).
export function readable(text) {
  const s = String(text);
  if ((s.match(/\p{L}/gu) || []).length < 200) return false;
  const words = s.split(/\s+/).filter((w) => /\p{L}/u.test(w));
  if (words.length < 30) return false;
  const avg = words.reduce((n, w) => n + w.length, 0) / words.length;
  const vowels = words.filter((w) => /[aeiouyáéíóúàèìòùäëïöü]/i.test(w) || !/[a-z]/i.test(w)).length / words.length;
  return avg <= 14 && vowels >= 0.6;
}

// A resume too long for the built-in model, in three parts sorted one at a time: the header and
// education, experience, and the rest (projects, skills, other). Split at section headings.
const HEADING_RE = /^\s*(work\s+)?(experience|employment|work history|professional experience|education|projects?|skills|technical skills|leadership|activities|awards|honors|certifications?|publications|volunteer(ing)?|interests)\s*:?\s*$/i;
export function resumeParts(text) {
  const parts = { head: [], experience: [], rest: [] };
  let at = "head";
  for (const line of String(text).split("\n")) {
    const m = HEADING_RE.exec(line);
    if (m) at = /experience|employment|work history/i.test(m[0]) ? "experience" : /education/i.test(m[0]) ? "head" : "rest";
    parts[at].push(line);
  }
  return Object.values(parts).map((p) => p.join("\n").trim()).filter(Boolean);
}

// Merged answers from the parts: the first non-empty value of each field, lists joined.
export function mergeParsedParts(list) {
  const out = {};
  for (const p of list) {
    for (const [k, v] of Object.entries(p || {})) {
      if (Array.isArray(v)) out[k] = [...(out[k] || []), ...v];
      else if (v && !out[k]) out[k] = v;
    }
  }
  return out;
}

export async function pdfText(base64) {
  try {
    const bytes = fromBase64(base64 || "");
    if (latin1(bytes.subarray(0, 1024)).indexOf("%PDF") < 0) return "";
    const { raw, streams } = await readStreams(bytes);
    const objs = objectTable(raw, streams);
    const byNum = new Map(streams.filter((s) => s.num != null).map((s) => [s.num, s.data]));
    const fonts = fontMaps(objs, byNum);
    const content = streams.filter((s) => !/\/Type\s*\/(ObjStm|XRef|XObject|Metadata)|\/Subtype\s*\/(Image|Type1C|CIDFontType0C|OpenType)|\/Length1/.test(s.dict) && /\bBT\b/.test(s.data) && /\bET\b/.test(s.data));
    return content
      .map((s) => streamText(s.data, fonts))
      .filter((t) => t.trim())
      .join("\n")
      .replace(/[ \t]+\n/g, "\n")
      .replace(/\n{3,}/g, "\n\n")
      .trim();
  } catch {
    return "";
  }
}
