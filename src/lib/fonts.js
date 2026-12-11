// Finds the font an uploaded resume PDF uses, so tailored resumes come out in the same style.
// pdf.js can only draw PDF's standard fonts (no font files to embed), so the result is the closest
// family: "times" for serif fonts, "courier" for monospace, "helvetica" for everything else.

// Icon and symbol fonts (bullets, phone and email icons) never decide the resume's font.
const SKIP_RE = /symbol|dingbat|wingding|webding|fontawesome|awesome|icon|emoji|marlett|cmsy|cmmi|cmex|msam|msbm/i;
const MONO_RE = /courier|consol|mono|menlo|inconsolata|cmtt|lmmono|typewriter|lucidaconsole/i;
const SERIF_RE =
  /times|garamond|georgia|cambria|bookantiqua|bookman|palatino|baskerville|caslon|didot|bodoni|minion|charter|century|constantia|sabon|merriweather|crimson|librebaskerville|ptserif|sourceserif|notoserif|dejavuserif|liberationserif|tinos|playfair|lora|^cmr|cmbx|cmti|lmroman|^sfrm|nimbusrom|utopia|goudy|cochin|hoefler|bembo|perpetua|rockwell|serif(?!.*sans)/i;
const SANS_RE = /sans|gothic|grotesk|arial|helvetica|calibri|carlito|verdana|tahoma|segoe|roboto|lato|opensans|montserrat|inter|futura|avenir|gill|franklin|trebuchet|candara|corbel|aptos|nunito|raleway|poppins|sourcesans|ptsans|ubuntu/i;

// "/ABCDEF+Times#20New#20Roman,Bold" -> "TimesNewRoman"
function cleanName(raw) {
  return raw
    .replace(/#([0-9a-f]{2})/gi, (_, h) => String.fromCharCode(parseInt(h, 16)))
    .replace(/^[A-Z]{6}\+/, "")
    .replace(/[,-].*$/, "")
    .replace(/(PS)?(MT)?$/, "")
    .replace(/\s+/g, "");
}

function familyOfName(name) {
  if (MONO_RE.test(name)) return "courier";
  if (SANS_RE.test(name)) return "helvetica";
  if (SERIF_RE.test(name)) return "times";
  return null;
}

export const latin1 = (bytes) => {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return s;
};

export async function inflate(bytes) {
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("deflate"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

// Font dictionaries are often packed into compressed object streams (/Type /ObjStm), so those are
// inflated and searched too. A stream that fails to inflate is skipped.
async function objectText(bytes) {
  const raw = latin1(bytes);
  let text = raw;
  const re = /<<((?:(?!>>\s*stream|endobj|endstream)[\s\S]){0,2000})>>\s*stream\r?\n/g;
  let m;
  while ((m = re.exec(raw))) {
    const dict = m[1];
    if (!/\/Type\s*\/ObjStm/.test(dict) || !/\/FlateDecode/.test(dict)) continue;
    const start = m.index + m[0].length;
    const len = /\/Length\s+(\d+)(?!\s+\d+\s+R)/.exec(dict);
    let end = len ? start + Number(len[1]) : raw.indexOf("endstream", start);
    if (end < start) continue;
    try {
      text += "\n" + latin1(await inflate(bytes.subarray(start, end)));
    } catch {
      // A wrong /Length or trailing bytes: retry up to the endstream keyword, minus the line break.
      try {
        end = raw.indexOf("endstream", start);
        while (end > start && (raw[end - 1] === "\n" || raw[end - 1] === "\r")) end--;
        text += "\n" + latin1(await inflate(bytes.subarray(start, end)));
      } catch {}
    }
  }
  return text;
}

/**
 * The closest standard font family for a resume PDF (base64): "helvetica", "times", or "courier".
 * Returns { family, name } where name is the most used font's own name ("" if none was found).
 */
export async function detectResumeFont(base64) {
  const fallback = { family: "helvetica", name: "" };
  if (!base64) return fallback;
  let text;
  try {
    const bin = atob(base64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    text = await objectText(bytes);
  } catch {
    return fallback;
  }
  // Count each family by how many font dictionaries name it (regular, bold, and italic each count).
  const votes = { helvetica: 0, times: 0, courier: 0 };
  const names = {}; // name -> { family, count }
  for (const m of text.matchAll(/\/BaseFont\s*\/([^\s/<>\[\]()]+)/g)) {
    const name = cleanName(m[1]);
    if (!name || SKIP_RE.test(name)) continue;
    const family = familyOfName(name) || flagsFamily(text, m[1]);
    if (!family) continue;
    votes[family]++;
    names[name] = { family, count: (names[name]?.count || 0) + 1 };
  }
  const [family, n] = Object.entries(votes).sort((a, b) => b[1] - a[1])[0];
  if (!n) return fallback;
  const name = Object.entries(names).filter(([, v]) => v.family === family).sort((a, b) => b[1].count - a[1].count)[0][0];
  return { family, name };
}

// A font name we don't know: its FontDescriptor's /Flags say whether it's fixed pitch (bit 1) or
// serif (bit 2). Without a descriptor it isn't counted.
function flagsFamily(text, raw) {
  const at = text.indexOf("/FontName /" + raw);
  const i = at >= 0 ? at : text.indexOf("/FontName/" + raw);
  if (i < 0) return null;
  const dictStart = text.lastIndexOf("<<", i);
  const flags = /\/Flags\s+(\d+)/.exec(text.slice(dictStart, text.indexOf(">>", i) + 2));
  if (!flags) return null;
  const f = Number(flags[1]);
  if (f & 1) return "courier";
  if (f & 2) return "times";
  return "helvetica";
}

// A cheap stand-in for "the same PDF" (the detected family is saved with it): the base64's length
// plus an FNV-1a hash of its first and last 4 KB. Hashing all of it would cost about what detection saves.
export function fontSignature(base64 = "") {
  const s = String(base64);
  const part = s.length > 8192 ? s.slice(0, 4096) + s.slice(-4096) : s;
  let h = 0x811c9dc5;
  for (let i = 0; i < part.length; i++) {
    h ^= part.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return s.length + ":" + h.toString(16);
}
