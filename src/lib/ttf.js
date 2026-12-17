// TrueType fonts for the PDF writer, without dependencies: readTtf reads what a PDF needs (metrics,
// WinAnsi widths, glyph ids) and subsetTtf keeps only the glyphs a document draws, so a resume
// embeds a few dozen kilobytes instead of the whole font file. The font file itself ships unchanged
// (its license reserves the name for modified versions; a subset inside a document is allowed).

// WinAnsi codes 0x80-0x9F as Unicode (the rest of 0-255 is Latin-1).
const WIN_ANSI_HIGH = {
  0x80: 0x20ac, 0x82: 0x201a, 0x83: 0x0192, 0x84: 0x201e, 0x85: 0x2026, 0x86: 0x2020, 0x87: 0x2021,
  0x88: 0x02c6, 0x89: 0x2030, 0x8a: 0x0160, 0x8b: 0x2039, 0x8c: 0x0152, 0x8e: 0x017d, 0x91: 0x2018,
  0x92: 0x2019, 0x93: 0x201c, 0x94: 0x201d, 0x95: 0x2022, 0x96: 0x2013, 0x97: 0x2014, 0x98: 0x02dc,
  0x99: 0x2122, 0x9a: 0x0161, 0x9b: 0x203a, 0x9c: 0x0153, 0x9e: 0x017e, 0x9f: 0x0178,
};
const winAnsiUnicode = (code) => (code >= 0x80 && code <= 0x9f ? WIN_ANSI_HIGH[code] : code);

function tables(bytes) {
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const tag = (o) => String.fromCharCode(bytes[o], bytes[o + 1], bytes[o + 2], bytes[o + 3]);
  const version = v.getUint32(0);
  if (tag(0) === "OTTO" || (version !== 0x00010000 && tag(0) !== "true")) throw new Error("not TrueType");
  const out = {};
  const n = v.getUint16(4);
  for (let i = 0; i < n; i++) {
    const r = 12 + i * 16;
    out[tag(r)] = { offset: v.getUint32(r + 8), length: v.getUint32(r + 12) };
  }
  return { v, t: out };
}

// cmap format 4 from the Windows Unicode (3,1) or a Unicode (0,x) subtable: code point -> glyph id.
function cmapLookup(v, cmap) {
  const n = v.getUint16(cmap + 2);
  let sub = -1;
  for (let i = 0; i < n; i++) {
    const r = cmap + 4 + i * 8;
    const platform = v.getUint16(r);
    const encoding = v.getUint16(r + 2);
    const at = cmap + v.getUint32(r + 4);
    if (v.getUint16(at) !== 4) continue;
    if (platform === 3 && encoding === 1) {
      sub = at;
      break;
    }
    if (platform === 0 && sub < 0) sub = at;
  }
  if (sub < 0) return () => 0;
  const segs = v.getUint16(sub + 6) / 2;
  const ends = sub + 14;
  const starts = ends + segs * 2 + 2;
  const deltas = starts + segs * 2;
  const ranges = deltas + segs * 2;
  return (cp) => {
    for (let i = 0; i < segs; i++) {
      if (cp > v.getUint16(ends + i * 2)) continue;
      const start = v.getUint16(starts + i * 2);
      if (cp < start) return 0;
      const delta = v.getInt16(deltas + i * 2);
      const ro = v.getUint16(ranges + i * 2);
      if (!ro) return (cp + delta) & 0xffff;
      const g = v.getUint16(ranges + i * 2 + ro + (cp - start) * 2);
      return g ? (g + delta) & 0xffff : 0;
    }
    return 0;
  };
}

function postscriptName(v, bytes, name) {
  const count = v.getUint16(name + 2);
  const strings = name + v.getUint16(name + 4);
  for (let i = 0; i < count; i++) {
    const r = name + 6 + i * 12;
    if (v.getUint16(r + 6) !== 6) continue;
    const platform = v.getUint16(r);
    const len = v.getUint16(r + 8);
    const at = strings + v.getUint16(r + 10);
    let s = "";
    if (platform === 3 || platform === 0) for (let j = 0; j < len; j += 2) s += String.fromCharCode(v.getUint16(at + j));
    else for (let j = 0; j < len; j++) s += String.fromCharCode(bytes[at + j]);
    if (s) return s.replace(/[^\x21-\x7e]|[[\]()<>{}/%]/g, "");
  }
  return "Embedded";
}

/**
 * What a PDF needs from a TrueType font. Metrics are in 1/1000 em; widths and gids are per
 * WinAnsi code 0-255 (gid 0, .notdef, for a character the font doesn't have).
 */
export function readTtf(bytes) {
  const { v, t } = tables(bytes);
  for (const k of ["head", "hhea", "hmtx", "maxp", "cmap"]) if (!t[k]) throw new Error("not TrueType");
  const head = t.head.offset;
  const upm = v.getUint16(head + 18);
  const k = (x) => Math.round((x * 1000) / upm);
  const hhea = t.hhea.offset;
  const numGlyphs = v.getUint16(t.maxp.offset + 4);
  const metrics = v.getUint16(hhea + 34);
  const advance = (g) => v.getUint16(t.hmtx.offset + 4 * Math.min(g, metrics - 1));
  const lookup = cmapLookup(v, t.cmap.offset);
  const gids = [];
  const widths = [];
  for (let code = 0; code < 256; code++) {
    const cp = winAnsiUnicode(code);
    const g = cp == null ? 0 : lookup(cp);
    gids.push(g < numGlyphs ? g : 0);
    widths.push(k(advance(gids[code])));
  }
  const post = t.post?.offset;
  const os2 = t["OS/2"]?.offset;
  const italicAngle = post != null ? v.getInt32(post + 4) / 65536 : 0;
  const ascent = k(v.getInt16(hhea + 4));
  return {
    postscriptName: t.name ? postscriptName(v, bytes, t.name.offset) : "Embedded",
    unitsPerEm: upm,
    ascent,
    descent: k(v.getInt16(hhea + 6)),
    capHeight: os2 != null && v.getUint16(os2) >= 2 && t["OS/2"].length >= 90 ? k(v.getInt16(os2 + 88)) : ascent,
    italicAngle,
    flags: 32 | (italicAngle ? 64 : 0), // nonsymbolic, italic
    bbox: [36, 38, 40, 42].map((o) => k(v.getInt16(head + o))),
    underlinePosition: post != null ? k(v.getInt16(post + 8)) : -100,
    underlineThickness: post != null ? k(v.getInt16(post + 10)) : 50,
    widths,
    gids,
  };
}

// The tables a PDF viewer reads from an embedded TrueType font; layout tables (GSUB, GPOS, kern)
// aren't used by a PDF's text and are left out.
const KEEP = ["OS/2", "cmap", "cvt ", "fpgm", "gasp", "glyf", "head", "hhea", "hmtx", "loca", "maxp", "name", "post", "prep"];

/**
 * The font with only the given glyphs drawn (plus .notdef and the parts of composite glyphs):
 * every other glyph stays in place but empty, so glyph ids, cmap and widths are unchanged.
 */
export function subsetTtf(bytes, keepGids) {
  const { v, t } = tables(bytes);
  const head = t.head.offset;
  const longLoca = v.getInt16(head + 50) === 1;
  const numGlyphs = v.getUint16(t.maxp.offset + 4);
  const loca = (g) => (longLoca ? v.getUint32(t.loca.offset + g * 4) : v.getUint16(t.loca.offset + g * 2) * 2);
  const glyf = t.glyf.offset;

  const keep = new Set([0]);
  const queue = [...keepGids].filter((g) => g >= 0 && g < numGlyphs);
  while (queue.length) {
    const g = queue.pop();
    if (keep.has(g) && g !== 0) continue;
    keep.add(g);
    const start = loca(g);
    if (loca(g + 1) <= start || v.getInt16(glyf + start) >= 0) continue;
    // A composite glyph: its parts are other glyphs.
    let p = glyf + start + 10;
    for (;;) {
      const flags = v.getUint16(p);
      const part = v.getUint16(p + 2);
      if (!keep.has(part)) queue.push(part);
      p += 4 + (flags & 1 ? 4 : 2) + (flags & 8 ? 2 : flags & 0x40 ? 4 : flags & 0x80 ? 8 : 0);
      if (!(flags & 0x20)) break;
    }
  }

  const pieces = [];
  const offsets = [];
  let size = 0;
  for (let g = 0; g < numGlyphs; g++) {
    offsets.push(size);
    if (!keep.has(g)) continue;
    const a = loca(g);
    const len = loca(g + 1) - a;
    if (len <= 0) continue;
    const padded = (len + 3) & ~3;
    const piece = new Uint8Array(padded);
    piece.set(bytes.subarray(glyf + a, glyf + a + len));
    pieces.push(piece);
    size += padded;
  }
  offsets.push(size);
  const newGlyf = new Uint8Array(size);
  let at = 0;
  for (const p of pieces) {
    newGlyf.set(p, at);
    at += p.length;
  }
  const newLoca = new Uint8Array(offsets.length * 4);
  const lv = new DataView(newLoca.buffer);
  offsets.forEach((o, i) => lv.setUint32(i * 4, o));

  const copy = (name) => bytes.slice(t[name].offset, t[name].offset + t[name].length);
  const out = {};
  for (const name of KEEP) {
    if (!t[name]) continue;
    if (name === "glyf") out.glyf = newGlyf;
    else if (name === "loca") out.loca = newLoca;
    else out[name] = copy(name);
  }
  const hv = new DataView(out.head.buffer);
  hv.setUint32(8, 0); // checkSumAdjustment: not needed by PDF viewers
  hv.setInt16(50, 1); // long loca
  if (out.post && out.post.length >= 32) {
    // post format 3: no glyph names (format 2's names are most of the table).
    out.post = out.post.slice(0, 32);
    new DataView(out.post.buffer).setUint32(0, 0x00030000);
  }
  return writeFont(out);
}

function checksum(data) {
  let sum = 0;
  const padded = new Uint8Array((data.length + 3) & ~3);
  padded.set(data);
  const dv = new DataView(padded.buffer);
  for (let i = 0; i < padded.length; i += 4) sum = (sum + dv.getUint32(i)) >>> 0;
  return sum;
}

function writeFont(tablesOut) {
  const names = Object.keys(tablesOut).sort();
  const n = names.length;
  let pow = 1;
  let log = 0;
  while (pow * 2 <= n) {
    pow *= 2;
    log++;
  }
  let size = 12 + n * 16;
  const placed = names.map((name) => {
    const data = tablesOut[name];
    const offset = size;
    size += (data.length + 3) & ~3;
    return { name, data, offset };
  });
  const out = new Uint8Array(size);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, 0x00010000);
  dv.setUint16(4, n);
  dv.setUint16(6, pow * 16);
  dv.setUint16(8, log);
  dv.setUint16(10, n * 16 - pow * 16);
  placed.forEach(({ name, data, offset }, i) => {
    const r = 12 + i * 16;
    for (let j = 0; j < 4; j++) out[r + j] = name.charCodeAt(j);
    dv.setUint32(r + 4, checksum(data));
    dv.setUint32(r + 8, offset);
    dv.setUint32(r + 12, data.length);
    out.set(data, offset);
  });
  return out;
}
