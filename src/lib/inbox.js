// Inbox check: parsing for Gmail's Atom feed and printable thread view.
// Regex/string code only: this runs in the service worker and in Node tests, and Gmail blocks DOMParser.

import { companyDomain } from "./logos.js";
import { normalizeStatus } from "./tracker.js";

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

// ---- Matching emails to tracked jobs, and the rules for moving them ----

export const ATS_SENDERS = [
  "greenhouse.io", "greenhouse-mail.io", "lever.co", "hire.lever.co", "ashbyhq.com",
  "myworkday.com", "myworkdayjobs.com", "smartrecruiters.com", "icims.com",
];

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const hostMatches = (host, domain) => host === domain || host.endsWith("." + domain);

// A company's own domain sends plenty that isn't about an application (security alerts, receipts),
// so a sender on the company domain also needs one of these in the subject, the snippet, or its address.
const HIRING_TEXT = /applica|candida|interview|recruit|position|\brole\b|offer|assessment|talent|career|hiring|next step|opportunit|your interest/i;
const HIRING_SENDER = /recruit|talent|career|jobs|hiring|hr|people|noreply-?jobs/i;
export function hasHiringSignal(entry) {
  const local = String(entry.fromEmail || "").split("@")[0] || "";
  return HIRING_TEXT.test(`${entry.subject || ""}\n${entry.snippet || ""}`) || HIRING_SENDER.test(local);
}

// Tracked apps (not Archived) this email could be about: the sender is on the company's own domain
// (subdomains count) and it looks like hiring mail, or it came through an ATS and the company name
// appears as a whole word.
export function matchEntry(entry, tracker) {
  const host = String(entry.fromEmail || "").split("@")[1]?.trim().toLowerCase() || "";
  if (!host) return [];
  const viaAts = ATS_SENDERS.some((d) => hostMatches(host, d));
  const signal = viaAts || hasHiringSignal(entry);
  const text = `${entry.fromName || ""}\n${entry.subject || ""}`;
  return (tracker || []).filter((app) => {
    if (normalizeStatus(app.status) === "Archived") return false;
    const domain = companyDomain(app.company || "", app.url || "");
    if (domain && hostMatches(host, domain) && signal) return true;
    const name = String(app.company || "").trim();
    return viaAts && name.length > 0 && new RegExp(`(?<![\\p{L}\\p{N}])${escapeRe(name)}(?![\\p{L}\\p{N}])`, "iu").test(text);
  });
}

const FORWARD = ["Saved", "Applied", "Screen", "Interviewing", "Offer"];
const MOVE_TARGETS = ["Screen", "Interviewing", "Offer", "Rejected"];
const FROZEN = ["Accepted", "Archived", "Rejected"];

// Applies the move rules to the AI's answer. Returns { app, status } or null (no move).
// The AI must name the job by its exact url, even when there's only one candidate.
export function decideMove(candidates, result) {
  if (!result || result.confidence !== "high" || !MOVE_TARGETS.includes(result.stage)) return null;
  const list = candidates || [];
  const app = result.jobUrl ? list.find((a) => a.url === result.jobUrl) : null;
  if (!app) return null;
  const from = normalizeStatus(app.status);
  if (FROZEN.includes(from) || from === result.stage) return null;
  if (result.stage !== "Rejected" && FORWARD.indexOf(result.stage) <= FORWARD.indexOf(from)) return null;
  return { app, status: result.stage };
}

// Patch for upsertApplication: the new status plus a log of what the AI saw, so it can be shown and undone.
export function aiMovePatch(app, { status, entry, reason, accountIndex = 0, now = Date.now() }) {
  const check = {
    from: entry.fromName ? `${entry.fromName} <${entry.fromEmail}>` : entry.fromEmail,
    subject: entry.subject,
    date: entry.issued,
    reason,
    prevStatus: normalizeStatus(app.status),
    status,
    threadUrl: `https://mail.google.com/mail/u/${accountIndex}/#all/${encodeURIComponent(entry.id)}`,
    at: now,
  };
  return { url: app.url, status, aiChecks: [...(app.aiChecks || []), check] };
}

// Pops the last AI move and restores the status it replaced. null when there is nothing to undo.
// The move's history entry is marked undone, so the stage it added drops out of the job's path.
export function undoPatch(app) {
  const checks = app.aiChecks || [];
  if (!checks.length) return null;
  const last = checks[checks.length - 1];
  const patch = { url: app.url, status: last.prevStatus, aiChecks: checks.slice(0, -1) };
  if (!Array.isArray(app.history)) return patch;
  const history = app.history.map((h) => ({ ...h }));
  const live = (h) => h.ai && !h.undone && normalizeStatus(h.status) === normalizeStatus(last.status);
  let i = history.findLastIndex((h) => live(h) && h.at === last.at);
  if (i < 0) i = history.findLastIndex(live);
  if (i >= 0) history[i].undone = true;
  return { ...patch, history };
}
