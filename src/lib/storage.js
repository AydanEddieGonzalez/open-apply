// Thin wrappers over chrome.storage.local. Everything stays on the user's machine.

import { STAGES, normalizeStatus, withHistory } from "./tracker.js";
import { LETTER_DEFAULTS } from "./letter-templates.js";
import { withCurrentModels } from "./models.js";

export const DEFAULT_SETTINGS = {
  provider: "anthropic", // anthropic | openai | gemini
  models: {
    anthropic: "claude-sonnet-5-5",
    openai: "gpt-6.2-sol",
    gemini: "gemini-4-hydrogen", // free tier
  },
  // Small, quick models for short jobs like the fit score. Empty = use the main model.
  fastModels: {
    anthropic: "claude-haiku-4-5",
    openai: "gpt-6-luna",
    gemini: "gemini-3.5-flash-lite", // free tier
  },
  keys: { anthropic: "", openai: "", gemini: "" },
  showLogos: true, // company icons from DuckDuckGo's icon service (it sees company names); off = initials
  autoFitScore: true, // score fit with AI automatically when a job is opened (once per job, cached)
  autoTailor: true, // Autopilot: tailor the resume before filling each queued job
  tailorOnFill: false, // manual fills (side panel Autofill, dashboard Apply, the shortcut): tailor first
  autoCoverLetter: false, // generate a cover letter when a field asks for one
  // Cover letter template and options, the last ones used (letter-templates.js). Autofill uses these.
  letter: { ...LETTER_DEFAULTS, header: { ...LETTER_DEFAULTS.header } },
  tailorFromCv: false, // build each tailored resume from the CV: the strongest entries, one full page
  autoSubmit: false, // review gate: stop at submit unless this is on
  queueMoveOn: false, // Autopilot: a job that needs the user stays open in its tab; the next opens in a new one
  answerCustomQuestions: true, // use AI for questions the rules don't cover
  inboxCheck: false, // opt-in: read Gmail's feed hourly and move tracked jobs when a reply arrives
  jobAlerts: true, // every 6 hours: a notification when new jobs match your roles or a followed company
  inboxAccount: null, // { index, address } of the Gmail account to check
  autoConsent: false, // never tick "I agree / I certify" boxes unless the user opts in
  // Public community job lists (JSON). Editable in Settings in case the repos move.
  jobFeeds: [
    {
      id: "internships",
      name: "Internships",
      type: "Internship",
      url: "https://raw.githubusercontent.com/SimplifyJobs/Summer2027-Internships/dev/.github/scripts/listings.json",
      enabled: true,
    },
    {
      id: "newgrad",
      name: "New grad",
      type: "New grad",
      url: "https://raw.githubusercontent.com/SimplifyJobs/New-Grad-Positions/dev/.github/scripts/listings.json",
      enabled: true,
    },
    // Another Summer 2027 list in Simplify's format: about 1,800 internships Simplify's doesn't have.
    {
      id: "vansh",
      name: "Internships (vanshb03)",
      type: "Internship",
      url: "https://raw.githubusercontent.com/vanshb03/Summer2027-Internships/dev/.github/scripts/listings.json",
      enabled: true,
    },
    // Read straight from company job boards; its own format.
    {
      id: "boardsweep",
      name: "Internships (Boardsweep)",
      type: "Internship",
      format: "boardsweep",
      url: "https://raw.githubusercontent.com/Boardsweep/summer-2027-internships/main/listings.json",
      enabled: true,
    },
    // General job boards: mostly full-time and remote, so off until the user turns them on.
    { id: "remotive", name: "Remote jobs (Remotive)", type: "Full-time", format: "remotive", url: "https://remotive.com/api/remote-jobs", enabled: false },
    { id: "arbeitnow", name: "Jobs (Arbeitnow)", type: "Full-time", format: "arbeitnow", url: "https://www.arbeitnow.com/api/job-board-api", enabled: false },
  ],
};

export const DEFAULT_PROFILE = {
  firstName: "",
  lastName: "",
  preferredName: "",
  email: "",
  phone: "",
  city: "",
  state: "",
  country: "United States",
  zip: "",
  address: "",
  linkedin: "",
  github: "",
  website: "",
  school: "",
  degree: "",
  major: "",
  gradMonth: "",
  gradYear: "",
  gpa: "",
  currentCompany: "",
  currentTitle: "",
  authCountry: "United States", // the country workAuthorized and needsSponsorship are about
  workAuthorized: "Yes",
  over18: "", // "" = not set: an age question is left for the user
  needsSponsorship: "No",
  willingToRelocate: "Yes",
  pronouns: "",
  gender: "Decline to self-identify",
  race: "Decline to self-identify",
  hispanic: "Decline to self-identify",
  veteran: "I am not a protected veteran",
  disability: "I do not want to answer",
  howHeard: "Company website",
  salaryExpectation: "",
  startDate: "",
  extraContext: "", // free text: anything the AI may use when answering questions
  answers: [], // common questions: [{ q, a, kind, learned? }] (Career hub -> Common questions; learned on submit)
  resumeText: "", // plain text generated from the sections below; what the AI tailors from
  resumePdf: null, // { name, base64 } default resume PDF (mirrors the default document)
  // Structured resume, filled from an uploaded PDF and editable on the Profile page.
  education: [], // [{ school, degree, major, start, end, gpa, bullets[] }]
  experience: [], // [{ title, company, location, start, end, bullets[] }]
  projects: [], // [{ name, tech, start, end, bullets[] }]
  skills: [], // [{ label, items[] }]
  other: [], // [{ heading, items[] }] awards, leadership, etc.
  // The CV: everything the user has done, in the same section shapes, read from an uploaded CV
  // (Documents). With settings.tailorFromCv on, tailored resumes are built from it (lib/tailor.js).
  cv: { education: [], experience: [], projects: [], skills: [], other: [] },
  jobSearchStatus: "Actively looking",
  preferences: {
    roles: [], // e.g. ["Software Engineer", "Data Science"]
    jobTypes: [], // Internship | New grad | Full-time
    categories: [], // Software | AI/ML/Data | Hardware | Product | Quant | Other
    locations: [],
    remote: true,
    companies: [], // followed: [{ kind: greenhouse|lever|ashby, board, name }]
  },
};

export async function getSettings() {
  const { settings } = await chrome.storage.local.get("settings");
  // A model its provider has retired is read as the replacement (models.js).
  const merged = withCurrentModels(deepMerge(structuredClone(DEFAULT_SETTINGS), settings || {}));
  // autoTailor used to cover every fill: an older setup keeps that for manual fills too.
  if (settings && !Object.hasOwn(settings, "tailorOnFill")) merged.tailorOnFill = merged.autoTailor;
  merged.jobFeeds = withNewDefaultFeeds(merged.jobFeeds);
  return merged;
}

// Saved settings keep their own job lists (a link or on/off the user changed), and any list added to
// the defaults since is appended, so an older setup gets new lists too. (Settings can switch a list
// off or change its link, not remove it.)
export function withNewDefaultFeeds(saved = []) {
  const have = new Set(saved.map((f) => f.id));
  return [...saved, ...DEFAULT_SETTINGS.jobFeeds.filter((f) => !have.has(f.id)).map((f) => ({ ...f }))];
}

export async function saveSettings(settings) {
  await chrome.storage.local.set({ settings });
}

// Read-modify-write for settings the background changes on its own (the last cover letter options).
export function updateSettings(fn) {
  return withLock("settings", async () => {
    const next = fn(await getSettings());
    await saveSettings(next);
    return next;
  });
}

export async function getProfile() {
  const { profile } = await chrome.storage.local.get("profile");
  const p = { ...structuredClone(DEFAULT_PROFILE), ...(profile || {}) };
  p.preferences = { ...DEFAULT_PROFILE.preferences, ...(profile?.preferences || {}) };
  return p;
}

// Read-modify-write updates to one key run one at a time. Without this, two saves that overlap
// (the fit score and tailoring finishing together, two answers learned a moment apart) each read
// the old record and the second write drops the first one's changes. The Web Locks API is shared
// by every extension page and the service worker (one origin), so the dashboard's saves and the
// background's queue up behind each other too. Never take a lock while holding the same one.
const locks = new Map();
export function withLock(name, fn) {
  if (globalThis.navigator?.locks?.request) return navigator.locks.request("oa:" + name, () => fn());
  const run = (locks.get(name) || Promise.resolve()).then(fn, fn);
  const tail = run.catch(() => {});
  locks.set(name, tail);
  tail.then(() => locks.get(name) === tail && locks.delete(name));
  return run;
}

// Replaces the whole profile (import, tests). Prefer updateProfile for changes.
export function saveProfile(profile) {
  return withLock("profile", () => chrome.storage.local.set({ profile }));
}

// Changes the profile as it is in storage right now: fn gets the latest profile and returns the new one.
export function updateProfile(fn) {
  return withLock("profile", async () => {
    // Nothing is written when nothing changed: a write of an older copy could undo a change made meanwhile.
    const current = await getProfile();
    const before = profileState(current);
    const next = await fn(current);
    if (!sameProfileState(profileState(next), before)) await chrome.storage.local.set({ profile: next });
    return next;
  });
}

// The change check, without stringifying the resume PDF (megabytes of base64) twice per update:
// the rest of the profile as text, and the PDF's own fields kept aside, compared one by one (the
// same base64 string is the same reference, so an unchanged PDF costs nothing). Same answer as
// comparing the whole profile's JSON.
function profileState(p) {
  const { resumePdf, ...rest } = p || {};
  return { rest: JSON.stringify(rest), pdf: resumePdf && typeof resumePdf === "object" ? { ...resumePdf } : resumePdf };
}
function sameProfileState(a, b) {
  if (a.rest !== b.rest) return false;
  if (!a.pdf || !b.pdf || typeof a.pdf !== "object" || typeof b.pdf !== "object") return JSON.stringify(a.pdf) === JSON.stringify(b.pdf);
  const ka = Object.keys(a.pdf);
  const kb = Object.keys(b.pdf);
  return ka.length === kb.length && ka.every((k, i) => k === kb[i] && (a.pdf[k] === b.pdf[k] || JSON.stringify(a.pdf[k]) === JSON.stringify(b.pdf[k])));
}

// ---- Per-job artifacts (tailored resume, cover letter), keyed by job key ----

// Query params that identify the job itself (everything else, like utm_*, is dropped).
const JOB_PARAMS = ["gh_jid", "jobid", "job_id", "jid", "jk", "pid", "posting_id", "req", "reqid", "requisitionid"];

// One job can be reached at several addresses: Greenhouse serves the same board from boards. and
// job-boards. (and redirects between them), and Workday adds a locale ("/en-US/") to some links but
// not others. Each such pair gets one key, so the tracker row saved from one address is the row a
// submit on the other moves.
export function jobKey(url) {
  return keyOf(url, true);
}

// The key before hosts and locales were merged. Records saved under it are still read.
function legacyJobKey(url) {
  return keyOf(url, false);
}

function keyOf(url, merge) {
  try {
    const u = new URL(url);
    const params = new Map([...u.searchParams].map(([k, v]) => [k.toLowerCase(), v]));
    const host = merge ? u.host.replace(/^job-boards\.((eu\.)?greenhouse\.io)$/, "boards.$1") : u.host;
    // Greenhouse embeds (/embed/job_app?for=acme&token=123) are the same job as /acme/jobs/123.
    if (/(^|\.)greenhouse\.io$/.test(u.host) && params.get("token") && params.get("for")) {
      return `${host}/${params.get("for")}/jobs/${params.get("token")}`;
    }
    // Without for= the token is still the job: kept in the key (both old and new), or every embed
    // would share one record.
    if (/(^|\.)greenhouse\.io$/.test(u.host) && /^\d+$/.test(params.get("token") || "")) {
      return `${host}${u.pathname.replace(/\/$/, "")}?token=${params.get("token")}`;
    }
    // Amazon: the posting (www.amazon.jobs/en/jobs/<id>/<slug>) and its form (/applicant/jobs/<id>/apply,
    // account.amazon.jobs/jobs/<id>/apply) are one job.
    const amazon = merge && /(^|\.)amazon\.jobs$/.test(u.host) && u.pathname.match(/\/jobs\/(\d+)(\/|$)/);
    if (amazon) return `amazon.jobs/jobs/${amazon[1]}`;
    // Microsoft: /careers/job/<id> and any page with ?pid=<id> (the posting and its form) are one job.
    const ms = merge && /^(apply|jobs)\.careers\.microsoft\.com$/.test(u.host) && (params.get("pid") || u.pathname.match(/\/job\/(\d+)(\/|$)/)?.[1]);
    if (ms && /^\d+$/.test(ms)) return `apply.careers.microsoft.com/careers/job/${ms}`;
    // SuccessFactors: one job per company and job number, whatever the path (/career, /portalcareer) or
    // the session token (_s.crb) in the address. Without the job number every job there shared a key.
    if (/(^|\.)(successfactors|sapsf)\.(com|eu)$/.test(u.host) && params.get("career_job_req_id")) {
      return `${host}/${(params.get("company") || "").toLowerCase()}/jobs/${params.get("career_job_req_id")}`;
    }
    let pathname = u.pathname;
    if (merge && /\.myworkday(jobs|site)\.com$/.test(u.host)) pathname = pathname.replace(/^\/[a-z]{2}-[A-Z]{2}(?=\/)/, "");
    // Strip hash and trailing "/apply" or "/application" so job page and form share a key.
    const path = pathname.replace(/\/(apply|application)(\/.*)?$/, "").replace(/\/$/, "");
    const ids = JOB_PARAMS.filter((k) => params.get(k)).map((k) => `${k}=${params.get(k)}`);
    return host + path + (ids.length ? "?" + ids.join("&") : "");
  } catch {
    return url;
  }
}

// The record under the current key, or the one saved under the old key before hosts were merged.
async function readArtifacts(url) {
  const key = "job:" + jobKey(url);
  const old = "job:" + legacyJobKey(url);
  const res = await chrome.storage.local.get(old === key ? key : [key, old]);
  return res[key] || res[old] || {};
}

export async function getJobArtifacts(url) {
  return readArtifacts(url);
}

// A record found under the old key moves to the new one, and the old key is removed (otherwise
// lists of every record, like Documents' "Tailored for jobs", show the job twice).
export function saveJobArtifacts(url, patch) {
  const key = "job:" + jobKey(url);
  const old = "job:" + legacyJobKey(url);
  return withLock(key, async () => {
    const current = await readArtifacts(url);
    const next = { ...current, ...patch, updatedAt: Date.now() };
    await chrome.storage.local.set({ [key]: next });
    if (old !== key) await chrome.storage.local.remove(old);
    return next;
  });
}

// Every per-job record, as { "job:<key>": artifacts }. Reads only those keys: a plain get(null)
// would also load the multi-megabyte jobs cache. getKeys() needs Chrome 130; older versions read everything.
// A job saved under both its old and new key (moved before old keys were removed) is listed once,
// under the new key, which is the record getJobArtifacts reads. The leftover old copy is removed.
export async function getAllJobArtifacts() {
  const area = chrome.storage.local;
  let records;
  if (typeof area.getKeys !== "function") {
    const all = await area.get(null);
    records = Object.fromEntries(Object.entries(all).filter(([k]) => k.startsWith("job:")));
  } else {
    const keys = (await area.getKeys()).filter((k) => k.startsWith("job:"));
    records = keys.length ? await area.get(keys) : {};
  }
  const out = {};
  const leftovers = [];
  for (const [k, v] of Object.entries(records)) {
    const key = "job:" + jobKey("https://" + k.slice(4));
    if (key === k) out[k] = v;
    else if (key in records) leftovers.push(k);
    else out[key] = out[key] || v;
  }
  if (leftovers.length) await area.remove(leftovers).catch(() => {});
  return out;
}

// Per-job records pile up (one per posting opened, tailored, or scored), so old ones go: a record
// is removed when its job is neither tracked nor in the queue and it hasn't changed in 45 days.
// A record with no updatedAt is kept (every save sets one). Returns the removed keys.
export const JOB_RECORD_DAYS = 45;
export async function pruneJobArtifacts({ now = Date.now() } = {}) {
  const area = chrome.storage.local;
  let keys;
  let records = null;
  if (typeof area.getKeys === "function") keys = (await area.getKeys()).filter((k) => k.startsWith("job:"));
  else {
    const all = await area.get(null);
    records = Object.fromEntries(Object.entries(all).filter(([k]) => k.startsWith("job:")));
    keys = Object.keys(records);
  }
  if (!keys.length) return [];
  const [tracker, queue] = await Promise.all([getTracker(), getQueue()]);
  const keep = new Set();
  for (const url of [...tracker.map((a) => a.url), ...(queue.items || []).map((i) => i.url)]) {
    if (!url) continue;
    keep.add("job:" + jobKey(url));
    keep.add("job:" + legacyJobKey(url));
  }
  records = records || (await area.get(keys));
  const cutoff = now - JOB_RECORD_DAYS * 86400000;
  const stale = keys.filter((k) => {
    if (keep.has(k) || keep.has("job:" + jobKey("https://" + k.slice(4)))) return false;
    const at = records[k]?.updatedAt;
    return typeof at === "number" && at < cutoff;
  });
  // Each removal takes the record's own lock, so a save under way finishes first and a record saved
  // meanwhile (newer updatedAt) stays.
  const removed = [];
  for (const k of stale) {
    await withLock(k, async () => {
      const { [k]: rec } = await area.get(k);
      if (!rec || !(typeof rec.updatedAt === "number" && rec.updatedAt < cutoff)) return;
      await area.remove(k);
      removed.push(k);
    });
  }
  return removed;
}

// ---- Tracker ----

// Older entries may carry statuses from before the Simplify-style stages; read them as the new ones.
export async function getTracker() {
  const { tracker } = await chrome.storage.local.get("tracker");
  return (tracker || []).map((a) => (STAGES.includes(a.status) ? a : { ...a, status: normalizeStatus(a.status) }));
}

// userMove: the change comes from the user (a stage they set, their own submit), so a stage change
// clears the "Checked by AI" flag. AI moves and undo leave it to their own aiChecks.
// dateApplied: a move to "Applied" gets today's date unless the entry already has one. Decided here,
// inside the tracker lock, so a submit or another move landing meanwhile can't be read stale.
export function upsertApplication(app, { userMove = false, dateApplied = false, now = Date.now() } = {}) {
  return withLock("tracker", async () => {
    const tracker = await getTracker();
    const key = jobKey(app.url);
    const i = tracker.findIndex((a) => jobKey(a.url) === key);
    if (dateApplied && app.status === "Applied" && !app.appliedAt && !tracker[i]?.appliedAt) app = { ...app, appliedAt: now };
    if (userMove && i >= 0 && app.status && normalizeStatus(app.status) !== tracker[i].status) app = { ...app, aiChecks: [] };
    // Status changes are recorded (app.history), which the tracker's flow chart reads.
    if (i >= 0) tracker[i] = { ...tracker[i], ...withHistory(tracker[i], app), updatedAt: Date.now() };
    else tracker.unshift({ createdAt: Date.now(), updatedAt: Date.now(), ...withHistory(null, { status: "Saved", ...app }) });
    await chrome.storage.local.set({ tracker });
    return tracker;
  });
}

// Changes one tracked job as it is in storage right now: fn gets the latest entry and returns a patch
// (or null for no change). The patch is applied like upsertApplication's, history and historyExtra
// included; a patch.history replaces the history the new entry is added to. Returns the tracker,
// or null when the job isn't tracked or fn changed nothing. Takes the tracker lock, so fn must not.
export function applyTrackerChange(url, fn, now = Date.now()) {
  return withLock("tracker", async () => {
    const tracker = await getTracker();
    const key = jobKey(url);
    const i = tracker.findIndex((a) => jobKey(a.url) === key);
    if (i < 0) return null;
    const patch = await fn(tracker[i]);
    if (!patch) return null;
    const prev = patch.history ? { ...tracker[i], history: patch.history } : tracker[i];
    tracker[i] = { ...tracker[i], ...withHistory(prev, patch, now), updatedAt: Date.now() };
    await chrome.storage.local.set({ tracker });
    return tracker;
  });
}

export function removeApplication(url) {
  return withLock("tracker", async () => {
    const key = jobKey(url);
    const tracker = (await getTracker()).filter((a) => jobKey(a.url) !== key);
    await chrome.storage.local.set({ tracker });
    return tracker;
  });
}

// ---- Inbox check state ----

// Chrome's built-in AI as last seen by an OpenApply page ({ state, checkedAt }; state is
// LanguageModel.availability()'s answer). Pages read it to know whether AI works without a key.
export async function getAiLocal() {
  const { aiLocal } = await chrome.storage.local.get("aiLocal");
  return { state: "unavailable", checkedAt: 0, ...(aiLocal || {}) };
}
export async function setAiLocal(state) {
  const prev = await getAiLocal();
  if (prev.state === state && Date.now() - prev.checkedAt < 60000) return prev;
  const next = { state, checkedAt: Date.now() };
  await chrome.storage.local.set({ aiLocal: next });
  return next;
}

// Job alerts: fresh (alerted ids, shown as New in Matches until it's opened), lastCheck { at, found }.
// The seen list is kept apart, with the jobs cache (readAlertsSeen in jobs.js): it's large.
export async function getJobAlerts() {
  const { jobAlerts } = await chrome.storage.local.get("jobAlerts");
  const { seen, ...rest } = jobAlerts || {};
  return { fresh: [], lastCheck: null, ...rest };
}

export function updateJobAlerts(fn) {
  return withLock("jobAlerts", async () => {
    const state = await getJobAlerts();
    const next = (await fn(state)) || state;
    await chrome.storage.local.set({ jobAlerts: next });
    return next;
  });
}

export async function getInboxState() {
  const { inbox } = await chrome.storage.local.get("inbox");
  return { processed: [], lastCheck: null, seenAt: 0, ...(inbox || {}) };
}

// Read-modify-write: fn gets the state and returns the new one (or mutates it and returns nothing).
export function updateInboxState(fn) {
  return withLock("inbox-state", async () => {
    const state = await getInboxState();
    const next = (await fn(state)) || state;
    await chrome.storage.local.set({ inbox: next });
    return next;
  });
}

// ---- Guide (walkthrough and reminders) ----
// tour: null (not decided yet), "new" (show the welcome), "active", or "done". step: the tour step
// shown. replay: the tour was started again from Settings (steps already done still show).
// dismissed: reminder id -> when. used: features tried (tailor, coverLetter, autopilot).
// keyError: { at, message } while the AI key is being refused.

export async function getGuide() {
  const { guide } = await chrome.storage.local.get("guide");
  return { tour: null, step: null, replay: false, dismissed: {}, used: {}, keyError: null, ...(guide || {}) };
}

// Read-modify-write: fn gets the state and returns the new one (or mutates it and returns nothing).
// Its own lock: never call it from inside another update (updateProfile, updateQueue).
export function updateGuide(fn) {
  return withLock("guide", async () => {
    const guide = await getGuide();
    const before = JSON.stringify(guide);
    const next = (await fn(guide)) || guide;
    if (JSON.stringify(next) !== before) await chrome.storage.local.set({ guide: next });
    return next;
  });
}

// ---- Queue ----

export async function getQueue() {
  const { queue } = await chrome.storage.local.get("queue");
  return queue || { items: [], running: false, currentIndex: -1, tabId: null };
}

export function saveQueue(queue) {
  return withLock("queue", () => chrome.storage.local.set({ queue }));
}

// Changes the queue as it is in storage right now. fn may change it in place or return a new one.
export function updateQueue(fn) {
  return withLock("queue", async () => {
    const queue = await getQueue();
    const before = JSON.stringify(queue);
    const next = (await fn(queue)) || queue;
    if (JSON.stringify(next) !== before) await chrome.storage.local.set({ queue: next }); // only real changes
    return next;
  });
}

function deepMerge(target, src) {
  for (const [k, v] of Object.entries(src)) {
    if (v && typeof v === "object" && !Array.isArray(v) && typeof target[k] === "object" && target[k] !== null) {
      target[k] = deepMerge(target[k], v);
    } else {
      target[k] = v;
    }
  }
  return target;
}

// ---- Documents (uploaded resumes and cover letters) ----
// [{ id, kind: "resume" | "cover", name, base64, createdAt, isDefault }]

// Writes take the "documents" lock (its own: saveDocuments then takes the "profile" lock for the
// mirror, never the other way round), so two saves land in order and the profile's resumePdf is the
// last save's default resume.
export async function getDocuments() {
  const { documents } = await chrome.storage.local.get("documents");
  if (documents) return documents;
  // First run after upgrading: adopt the old single resume PDF. Checked again inside the lock, so a
  // save made meanwhile is never overwritten by the migration.
  return withLock("documents", async () => {
    const { documents: saved } = await chrome.storage.local.get("documents");
    if (saved) return saved;
    const profile = await getProfile();
    const docs = profile.resumePdf?.base64
      ? [{ id: "doc-legacy", kind: "resume", name: profile.resumePdf.name, base64: profile.resumePdf.base64, createdAt: Date.now(), isDefault: true }]
      : [];
    await chrome.storage.local.set({ documents: docs });
    return docs;
  });
}

export function saveDocuments(documents) {
  return withLock("documents", async () => {
    await chrome.storage.local.set({ documents });
    // Autofill uploads the default resume, so mirror it onto the profile.
    const def = documents.find((d) => d.kind === "resume" && d.isDefault) || documents.find((d) => d.kind === "resume");
    await updateProfile((p) => ({ ...p, resumePdf: def ? { name: def.name, base64: def.base64 } : null }));
  });
}

// ---- Activity (for the daily streak) ----

export const dayStr = (t = Date.now()) => {
  const d = new Date(t);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

export async function getActivity() {
  const { activity } = await chrome.storage.local.get("activity");
  return activity || {};
}

// Records that a match was viewed today. Keeps 60 days.
// Locked: two match views a moment apart (two dashboard tabs) would each drop the other's.
export function logMatchView(jobId) {
  return withLock("activity", async () => {
    const activity = await getActivity();
    const today = dayStr();
    const views = new Set(activity[today] || []);
    views.add(jobId);
    activity[today] = [...views];
    for (const k of Object.keys(activity).sort().slice(0, -60)) delete activity[k];
    await chrome.storage.local.set({ activity });
    return activity;
  });
}

export const STREAK_VIEWS = 5;

// A day counts when you viewed 5 matches or applied somewhere. The streak survives
// until the end of today, so it counts back from yesterday if today isn't done yet.
export function computeStreak(activity, appliedTimes = [], now = Date.now()) {
  const applied = new Set(appliedTimes.filter(Boolean).map((t) => dayStr(t)));
  const done = (d) => (activity[d]?.length || 0) >= STREAK_VIEWS || applied.has(d);
  const today = dayStr(now);
  let streak = 0;
  // Step back by calendar day from noon: subtracting 24 hours skips a day across a DST change.
  const d = new Date(now);
  d.setHours(12, 0, 0, 0);
  if (!done(today)) d.setDate(d.getDate() - 1);
  while (done(dayStr(d.getTime()))) {
    streak++;
    d.setDate(d.getDate() - 1);
  }
  return { streak, todayDone: done(today), todayViews: activity[today]?.length || 0 };
}

// ---- Hidden jobs ("Not interested") ----

export async function getHiddenJobs() {
  const { hiddenJobs } = await chrome.storage.local.get("hiddenJobs");
  return hiddenJobs || [];
}

// Changes the list as it is in storage right now: fn gets the latest list and returns the new one.
export function updateHiddenJobs(fn) {
  return withLock("hiddenJobs", async () => {
    const next = (await fn(await getHiddenJobs())) || [];
    await chrome.storage.local.set({ hiddenJobs: next });
    return next;
  });
}

// Replaces the whole list. Prefer updateHiddenJobs for changes.
export function setHiddenJobs(hiddenJobs) {
  return withLock("hiddenJobs", () => chrome.storage.local.set({ hiddenJobs }));
}

// ---- Batched reads and the tracker's "Applied" date ----

// The per-job records of several jobs in one storage read, as { url: artifacts } (an empty object
// for a job with none). Like getJobArtifacts: the record under the current key first, else the one
// saved under the old key.
export async function getJobArtifactsMany(urls = []) {
  const keys = new Map(urls.map((url) => [url, ["job:" + jobKey(url), "job:" + legacyJobKey(url)]]));
  const wanted = [...new Set([...keys.values()].flat())];
  const res = wanted.length ? await chrome.storage.local.get(wanted) : {};
  const out = {};
  for (const [url, [key, old]] of keys) out[url] = res[key] || res[old] || {};
  return out;
}
