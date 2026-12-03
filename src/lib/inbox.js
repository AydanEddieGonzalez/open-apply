// Inbox check: parsing for Gmail's Atom feed and printable thread view.
// Regex/string code only: this runs in the service worker and in Node tests, and Gmail blocks DOMParser.

const NAMED_ENTITIES = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };

// Decodes the common named entities plus decimal and hex numeric ones. "&amp;" goes through the same
// single pass, so "&amp;lt;" correctly becomes "&lt;" and not "<".
export function decodeEntities(s) {
  return String(s ?? "").replace(/&(?:#(\d+)|#x([0-9a-f]+)|([a-z]+));/gi, (m, dec, hex, name) => {
    if (name) return NAMED_ENTITIES[name.toLowerCase()] ?? m;
    const code = dec ? parseInt(dec, 10) : parseInt(hex, 16);
    try {
      return String.fromCodePoint(code);
    } catch {
      return m;
    }
  });
}

// Text of the first <tag>...</tag> in a chunk, entity-decoded and trimmed ("" when absent).
function tagText(chunk, tag) {
  const m = chunk.match(new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</${tag}>`, "i"));
  return m ? decodeEntities(m[1]).trim() : "";
}

// Returns { address, entries } for a Gmail Atom feed, or null if the text isn't one
// (for example a sign-in page served when the user is logged out).
export function parseFeed(xml) {
  const text = String(xml ?? "");
  if (!/<feed[\s>]/i.test(text)) return null;
  const firstEntry = text.search(/<entry[\s>]/i);
  // <title> appears at feed level and inside every entry, so read the address from the feed header only.
  const header = firstEntry < 0 ? text : text.slice(0, firstEntry);
  const addr = tagText(header, "title").match(/Inbox for\s+(\S+@\S+)/i);
  const entries = [];
  const re = /<entry[\s>][\s\S]*?<\/entry>/gi;
  let m;
  while ((m = re.exec(text))) {
    const chunk = m[0];
    const href = decodeEntities((chunk.match(/<link\b[^>]*\bhref="([^"]*)"/i) || [])[1] || "");
    const author = (chunk.match(/<author>([\s\S]*?)<\/author>/i) || [])[1] || "";
    entries.push({
      id: (href.match(/[?&]message_id=([^&]+)/) || [])[1] || tagText(chunk, "id"),
      fromName: tagText(author, "name"),
      fromEmail: tagText(author, "email"),
      subject: tagText(chunk, "title"),
      snippet: tagText(chunk, "summary"),
      issued: tagText(chunk, "issued"),
    });
  }
  return { address: addr ? addr[1] : null, entries };
}

// Plain text of Gmail's printable thread HTML: no styles or scripts, tags stripped,
// entities decoded, whitespace collapsed.
export function printViewToText(html) {
  const stripped = String(html ?? "")
    .replace(/<(style|script)\b[\s\S]*?<\/\1\s*>/gi, " ")
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<[^>]*>/g, " ");
  return decodeEntities(stripped).replace(/\s+/g, " ").trim();
}
