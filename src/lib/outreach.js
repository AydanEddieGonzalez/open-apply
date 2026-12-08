// Outreach: people at a company the user writes to about a job, kept on that job's tracker entry
// (app.contacts). Pure rules only: stages and follow-up timing, email guesses, merging search
// results, grouping for the Outreach tab, Gmail compose links, and replies from the Inbox check.
// Nothing here sends email: the user always sends from Gmail.

export const STAGES_OUT = ["Found", "Emailed", "Followed up", "Replied", "No reply"];
export const FOLLOW_UP_DAYS_OUT = 7;
const DAY = 24 * 60 * 60 * 1000;

const randomId = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);

// A person found by a search or added by the user. A source URL is required (see mergeFound).
export function newContact({ name = "", title = "", kind = "other", source = "", sourceNote = "", email = "", emailGuessed = false, profileUrl = "" } = {}, now = Date.now()) {
  return {
    id: randomId(),
    name: String(name).trim(),
    title: String(title || "").trim(),
    kind,
    source,
    sourceNote: String(sourceNote || "").trim(),
    email: String(email || "").trim(),
    emailGuessed: !!emailGuessed,
    profileUrl: profileUrl || "",
    status: "Found",
    history: [{ status: "Found", at: now }],
  };
}

// The contact at a new stage, recorded in its history (only when the stage changes). extra goes on
// the history entry ({ ai: true } for the Inbox check).
export function withContactStatus(contact, status, now = Date.now(), extra = {}) {
  if (contact.status === status) return contact;
  return { ...contact, status, history: [...(contact.history || []), { status, at: now, ...extra }] };
}

// When the contact last entered this stage (the newest history entry for it that isn't undone).
function since(contact, status) {
  const h = [...(contact.history || [])].reverse().find((e) => e.status === status && !e.undone);
  return h ? h.at : 0;
}

// Emailed a week ago and no answer: time for the one follow-up.
export function followUpDue(contact, now = Date.now()) {
  return contact.status === "Emailed" && now - since(contact, "Emailed") >= FOLLOW_UP_DAYS_OUT * DAY;
}

// A week after the follow-up with no answer, the contact moves to No reply.
export function settleNoReply(contact, now = Date.now()) {
  if (contact.status !== "Followed up" || now - since(contact, "Followed up") < FOLLOW_UP_DAYS_OUT * DAY) return contact;
  return withContactStatus(contact, "No reply", now);
}

// Name parts as they'd appear in an address: plain lowercase letters, digits, and hyphens.
const namePart = (s) =>
  String(s || "")
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9-]/g, "");

// A best guess at someone's work address from the company's usual pattern. Always shown as
// "unverified guess" (emailGuessed). "" when there's no domain or no usable first name.
const NAME_TITLE_RE = /^(dr|mr|mrs|ms|mx|prof|professor)\.?$/i;
const NAME_SUFFIX_RE = /^(jr|sr|ii|iii|iv|phd|md|mba|esq|cpa)\.?$/i;
export function guessEmail(name, domain, pattern = "first.last") {
  // Titles before the name and suffixes after it ("Dr.", ", PhD", "Jr.") aren't part of an address.
  const words = String(name || "")
    .split(",")[0]
    .trim()
    .split(/\s+/)
    .filter((w, i, all) => !(i === 0 && all.length > 1 && NAME_TITLE_RE.test(w)) && !(i > 0 && NAME_SUFFIX_RE.test(w)))
    .map(namePart)
    .filter(Boolean);
  const host = String(domain || "").trim().toLowerCase().replace(/^@/, "");
  if (!words.length || !host) return "";
  const first = words[0];
  const last = words.length > 1 ? words[words.length - 1] : "";
  if (!last) return `${first}@${host}`;
  const local = {
    "first.last": `${first}.${last}`,
    first: first,
    flast: `${first[0]}${last}`,
    firstlast: `${first}${last}`,
    first_last: `${first}_${last}`,
  }[pattern] || `${first}.${last}`;
  return `${local}@${host}`;
}

const normName = (s) => namePart(String(s || "").replace(/\s+/g, " ").split(" ").join("")) || "";
const isWebUrl = (u) => /^https?:\/\/\S+$/i.test(String(u || "").trim());
const normUrl = (u) => String(u || "").trim().replace(/[#?].*$/, "").replace(/\/+$/, "").toLowerCase();

// A page about one person (a profile), as opposed to a team page or article naming several.
const isProfileUrl = (u) => /linkedin\.com\/in\/[^/?#]+/i.test(String(u || ""));

// Search results added to the contacts a job already has. A person without a web source is never
// kept (no invented people); one already there (same name, or the same profile page) isn't added
// twice. Two people cited from one team page or article are two people.
export function mergeFound(existing = [], people = [], now = Date.now()) {
  const out = [...existing];
  for (const p of people || []) {
    if (!p || !String(p.name || "").trim() || !isWebUrl(p.source)) continue;
    const samePage = (a, b) => isProfileUrl(a) && normUrl(a) === normUrl(b);
    const dup = out.some((c) => normName(c.name) === normName(p.name) || samePage(c.source, p.source) || (c.profileUrl && samePage(c.profileUrl, p.source)));
    if (dup) continue;
    out.push(newContact({ ...p, source: String(p.source).trim() }, now));
  }
  return out;
}

// The Outreach tab's left list: every contact on every tracked job, grouped, newest change first.
export function groupContacts(tracker = [], now = Date.now()) {
  const groups = { due: [], notEmailed: [], emailed: [], replied: [], noReply: [] };
  for (const app of tracker) {
    for (const contact of app.contacts || []) {
      const row = { app, contact };
      if (followUpDue(contact, now)) groups.due.push(row);
      else if (contact.status === "Found") groups.notEmailed.push(row);
      else if (contact.status === "Emailed" || contact.status === "Followed up") groups.emailed.push(row);
      else if (contact.status === "Replied") groups.replied.push(row);
      else if (contact.status === "No reply") groups.noReply.push(row);
    }
  }
  const lastAt = (r) => (r.contact.history || []).at(-1)?.at || 0;
  for (const k of Object.keys(groups)) groups[k].sort((a, b) => lastAt(b) - lastAt(a));
  return groups;
}

// A job's name for a picker. Some tracker rows hold the posting's link as their title (saved before
// the page's title could be read); the link's last path part is the title in slug form
// ("XMLNAME-2027-Software-Engineering-Intern---Chandler_R1021"), so it's turned back into words.
// No title at all: the site's host, as the tracker shows it.
export function jobLabel(app = {}) {
  const t = String(app.title || "").trim();
  if (t && !/^https?:\/\//i.test(t)) return t;
  try {
    const u = new URL(t || app.url);
    if (t) {
      const skip = /^(apply|applymanually|application|job|jobs|[a-z]{2}-[a-z]{2})$/i;
      const seg = u.pathname.split("/").filter((s) => s && !skip.test(s)).pop() || "";
      const words = decodeURIComponent(seg).replace(/^XMLNAME-/i, "").replace(/_(JR|REQ|R)?\d{3,}[^/]*$/i, "").replace(/[-_]+/g, " ").trim();
      if (words) return words;
    }
    return u.host.replace(/^www\./, "");
  } catch {
    return "Untitled job";
  }
}

// A Gmail compose window, filled in, for the user to send. Gmail drops links much longer than
// ~2000 characters, so the body is trimmed to fit (Copy has the full text).
// The cut is measured on the encoded text (an accented letter, CJK, or emoji takes 6-12 encoded
// characters) and falls between whole characters (never inside an emoji's surrogate pair).
const MAX_URL = 1800;
export function gmailComposeUrl({ to = "", subject = "", body = "", accountIndex = 0 } = {}) {
  const head = `https://mail.google.com/mail/u/${Number(accountIndex) || 0}/?view=cm&fs=1&to=${encodeURIComponent(to)}&su=${encodeURIComponent(subject)}&body=`;
  const chars = Array.from(String(body));
  const fits = (n) => head.length + encodeURIComponent(chars.slice(0, n).join("")).length <= MAX_URL;
  if (fits(chars.length)) return head + encodeURIComponent(chars.join(""));
  let lo = 0;
  let hi = chars.length;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (fits(mid)) lo = mid;
    else hi = mid - 1;
  }
  return head + encodeURIComponent(chars.slice(0, lo).join(""));
}

// What's still unsaved after a save: keys typed since what was sent (blur-save is async, and the
// user may already be typing in the next box). null when nothing is left.
export function afterSave(typedNow = {}, sent = {}) {
  const left = Object.fromEntries(Object.entries(typedNow || {}).filter(([k, v]) => sent[k] !== v));
  return Object.keys(left).length ? left : null;
}

// Contacts an Inbox email came from (its sender is their address). Ones already Replied are left
// alone, so a second email doesn't add a second entry, and so is a contact this same email already
// marked once (history entryId), even if the user undid it: an email left unprocessed for the job
// step is read again every check, and the undo must stick.
export const repliedFromEntry = (c, entryId) => !!entryId && (c.history || []).some((h) => h.entryId === entryId);
export function contactReplies(entry, tracker = []) {
  const from = String(entry?.fromEmail || "").trim().toLowerCase();
  if (!from) return [];
  const out = [];
  for (const app of tracker) {
    for (const c of app.contacts || []) {
      if (c.status !== "Replied" && !repliedFromEntry(c, entry.id) && String(c.email || "").trim().toLowerCase() === from) out.push({ url: app.url, contactId: c.id });
    }
  }
  return out;
}

// Undoes the Inbox check's last change to this contact: its history entry is kept but marked
// undone, and the stage before it comes back. null when the last change wasn't the Inbox check's.
export function undoContactReply(contact) {
  const history = [...(contact.history || [])];
  const i = history.findLastIndex((e) => !e.undone);
  if (i < 0 || !history[i].ai) return null;
  history[i] = { ...history[i], undone: true };
  const prev = history.slice(0, i).reverse().find((e) => !e.undone);
  const { repliedBy, ...rest } = contact;
  return { ...rest, status: prev ? prev.status : "Found", history };
}
