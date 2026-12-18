// Thin wrappers over chrome.storage.local. Everything stays on the user's machine.

import { STAGES, normalizeStatus, withHistory, postingId, mergeDuplicateApps } from "./tracker.js";
import { LETTER_DEFAULTS } from "./letter-templates.js";
import { withCurrentModels } from "./models.js";
import { KINDS, profileView, applyViewEdit, migrateToProfiles, mergeResumeIntoHistory, newId, escapeHistoryMarks } from "./profiles.js";
import { unrenderableChars } from "./pdf.js";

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

// The profile object readers get (getProfile: a profile's view, see profiles.js) and its defaults.
// Stored in two keys: `profile` is the base (shared fields and the shared history: every entry, each
// with an id), `profiles` the profiles that pick from it ({ active, list }). Fields marked "per profile"
// live on the profile; "view" ones are made when it's read and never stored.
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
  school: "", // school .. currentTitle: view, read from the whole history (typed values while it has none)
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
  extraContext: "", // per profile (its notes): anything the AI may use when answering questions
  answers: [], // common questions: [{ q, a, kind, learned? }] (Career hub -> Common questions; learned on submit)
  resumeText: "", // view: plain text generated from the sections below; what the AI tailors from
  resumePdf: null, // view: { name, base64 } the profile's resume document (resumeDocId, else its default)
  // Structured resume, filled from an uploaded PDF and editable on the Profile page: the entries the
  // profile picks from the history, in its order, with its own bullets where it has them.
  education: [], // [{ school, degree, major, start, end, gpa, bullets[] }]
  experience: [], // [{ title, company, location, start, end, bullets[] }]
  projects: [], // [{ name, tech, start, end, bullets[] }]
  skills: [], // per profile: [{ label, items[] }] (the base keeps every profile's, the history's list)
  other: [], // [{ heading, items[] }] awards, leadership, etc.
  // view: the whole history (everything the user has done) in the same section shapes. With
  // settings.tailorFromCv on, tailored resumes are built from it (lib/tailor.js).
  cv: { education: [], experience: [], projects: [], skills: [], other: [] },
  jobSearchStatus: "Actively looking",
  preferences: {
    // per profile, except companies (shared)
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
  if (merged.tailorFromCv && (await cvSettingOff(settings))) merged.tailorFromCv = false;
  return merged;
}

// "Tailor from my whole history" was "Tailor from my CV" before profiles. Without a CV it did nothing
// (resumes were tailored from the resume); after the update everyone has a whole history, so it would
// switch them to the other way and make every tailored resume stale. Until the profiles migration has
// run, a setup with it on but no CV (no CV entries on the profile, no CV document) has it turned off
// and saved. Checked here, not in the migration, because the first reads after the update may read
// the settings before the migration runs. With a CV it stays on.
async function cvSettingOff(settings) {
  const { profiles } = await chrome.storage.local.get("profiles");
  if (profiles?.list?.length) return false;
  const { profile, documents } = await chrome.storage.local.get(["profile", "documents"]);
  const cv = profile?.cv || {};
  const hadCv = ["experience", "projects", "other", "education"].some((k) => cv[k]?.length) || (documents || []).some((d) => d?.kind === "cv");
  if (hadCv) return false;
  // Saved as stored (not through updateSettings, which reads settings through here).
  if (settings?.tailorFromCv) await chrome.storage.local.set({ settings: { ...settings, tailorFromCv: false } });
  return true;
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

// ---- Profiles (one shared history, several profiles; see profiles.js) ----
// Both keys, `profile` (the base) and `profiles`, are written under the "profile" lock, in one write
// when both change. Code holding that lock never takes the "documents" lock (it reads documents
// directly): saveDocuments takes "documents", then "profile".

const PREF_DEFAULTS = (() => {
  const { companies, ...prefs } = DEFAULT_PROFILE.preferences;
  return prefs;
})();
// Fields the base no longer keeps: they're the profile's, or made when the view is read.
const NOT_BASE = new Set(["skills", "extraContext", "resumePdf", "cv", "preferences"]);
const BASE_DEFAULTS = Object.fromEntries(Object.entries(DEFAULT_PROFILE).filter(([k]) => !NOT_BASE.has(k)));

const clone = (x) => (x == null ? x : structuredClone(x));
const sameJSON = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

// The stored base with the defaults under it (as getProfile always read it).
function baseOf(stored) {
  const b = { ...structuredClone(BASE_DEFAULTS), ...(stored || {}) };
  b.preferences = { companies: [], ...(stored?.preferences || {}) };
  return b;
}

// A stored profile with the default preferences under its own.
function normProfile(p) {
  return { ...p, picks: p.picks || {}, preferences: { ...structuredClone(PREF_DEFAULTS), ...(p.preferences || {}) } };
}

function normProfiles(profiles) {
  const list = (profiles?.list || []).map(normProfile);
  const active = list.some((p) => p.id === profiles?.active) ? profiles.active : list[0]?.id;
  return profiles?.marksVersion ? { marksVersion: profiles.marksVersion, active, list } : { active, list };
}

// The profile with this id, else the active one.
function profileById(profiles, id) {
  return profiles.list.find((p) => p.id === id) || profiles.list.find((p) => p.id === profiles.active) || profiles.list[0];
}

// A profile's resume: its resumeDocId document, else its own default resume, else (resumes from
// before they belonged to a profile) the default resume no profile owns. onlyProfile (one profile):
// every resume is its, whatever profileId it carries.
export function resumeDocFor(documents, profile, { onlyProfile = false } = {}) {
  const resumes = (documents || []).filter((d) => d?.kind === "resume");
  const picked = profile?.resumeDocId && resumes.find((d) => d.id === profile.resumeDocId);
  if (picked) return picked;
  const own = resumes.filter((d) => d.profileId && d.profileId === profile?.id);
  const pool = onlyProfile ? resumes : own.length ? own : resumes.filter((d) => !d.profileId);
  return pool.find((d) => d.isDefault) || pool[0] || null;
}

function viewOf(base, profiles, profile, documents) {
  const doc = resumeDocFor(documents, profile, { onlyProfile: profiles.list.length === 1 });
  const resumePdf = doc ? { name: doc.name, base64: doc.base64 } : null;
  return profileView(base, profile, { resumePdf, onlyProfile: profiles.list.length === 1 });
}

// Base and profiles as stored now (documents too with docs: every PDF, so only when a view needs its
// resume). Only for code that holds the "profile" lock, or that only reads. null profiles: not migrated yet.
async function readState({ docs = false } = {}) {
  const got = await chrome.storage.local.get(docs ? ["profile", "profiles", "documents"] : ["profile", "profiles"]);
  const profiles = got.profiles?.list?.length ? normProfiles(got.profiles) : null;
  return { stored: got.profile, base: baseOf(got.profile), profiles, documents: got.documents || [] };
}

// The first read after the update: the old profile becomes the base plus one profile (profiles.js).
// getDocuments first: its own older migration reads the old profile's resumePdf.
async function ensureProfiles() {
  const { profiles } = await chrome.storage.local.get("profiles");
  if (profiles?.list?.length) {
    if (profiles.marksVersion !== MARKS_VERSION) await ensureMarks();
    return;
  }
  await getDocuments();
  const settings = await getSettings();
  await withLock("profile", async () => {
    const { stored, profiles: again, documents } = await readState({ docs: true });
    if (again) return; // migrated meanwhile
    const old = { ...(stored || {}), preferences: { ...structuredClone(DEFAULT_PROFILE.preferences), ...(stored?.preferences || {}) } };
    const m = migrateToProfiles(old, settings, documents);
    const done = withMarks(m.base, normProfiles(m.profiles), documents);
    await chrome.storage.local.set({ profile: done.base, profiles: done.profiles });
  });
}

// Resumes became built from entries, with formatting marks (marks.js). Once per profiles object
// (an import of an older export runs it again for its own entries):
// - text written before marks existed is made literal, so "*", "__" and "[" print as typed;
// - a profile whose name or resume our PDF fonts can't draw keeps uploading the user's own PDF;
// - profiles with entries show the one-time "now built from your profile" note.
const MARKS_VERSION = 1;
function withMarks(stored, profiles, documents) {
  const esc = escapeHistoryMarks(stored || {}, profiles.list);
  const base = baseOf(esc.base);
  const list = esc.list.map((p) => {
    const view = viewOf(base, { ...profiles, list: esc.list }, p, documents);
    const name = [view.firstName, view.lastName].filter(Boolean).join(" ");
    const next = { ...p };
    if (unrenderableChars(name) || unrenderableChars(view.resumeText) > 5) next.ownPdf = true;
    if (KINDS.some((k) => p.picks?.[k]?.length) && p.builtNoteSeen == null) next.builtNoteSeen = false;
    return next;
  });
  return { base: esc.base, profiles: { marksVersion: MARKS_VERSION, active: profiles.active, list } };
}
async function ensureMarks() {
  await withLock("profile", async () => {
    const { stored, profiles, documents } = await readState({ docs: true });
    if (!profiles || profiles.marksVersion === MARKS_VERSION) return;
    const done = withMarks(stored, profiles, documents);
    await chrome.storage.local.set({ profile: done.base, profiles: done.profiles });
  });
}

// { active, list }: every profile (stored, with default preferences filled in).
export async function getProfiles() {
  await ensureProfiles();
  return (await readState()).profiles;
}

// A profile's view (profiles.js): what every reader of "the profile" gets. An unknown or missing id
// reads the active profile.
export async function getProfile({ profileId } = {}) {
  await ensureProfiles();
  const { base, profiles, documents } = await readState({ docs: true });
  return viewOf(base, profiles, profileById(profiles, profileId), documents);
}

// The base as stored (shared fields and the history), with the defaults under it.
export async function getBase() {
  await ensureProfiles();
  return (await readState()).base;
}

// Replaces the whole profile (import). With profiles (an export from version 3 on) both keys are
// written as they are. Without (an older export: one flat profile), it's migrated like an old
// profile at update and replaces the profiles there are now, so the active profile picks the
// imported entries (writing only the base would leave the old picks pointing at ids that are gone).
export async function saveProfile(base, profiles = null) {
  await getDocuments();
  const settings = await getSettings();
  return withLock("profile", async () => {
    if (profiles?.list?.length) return chrome.storage.local.set({ profile: base, profiles });
    const { documents } = await readState({ docs: true });
    const old = { ...(base || {}), preferences: { ...structuredClone(DEFAULT_PROFILE.preferences), ...(base?.preferences || {}) } };
    const m = migrateToProfiles(old, settings, documents);
    await chrome.storage.local.set({ profile: m.base, profiles: m.profiles });
  });
}

// Export: what Back up your data saves. The base and the profiles as stored (not a view: a view
// carries the resume PDF and facts made from the history), the tracker, and the documents. Never the
// settings (API keys) or the vault (job site passwords).
export async function exportData() {
  const [profile, profiles, tracker, documents] = await Promise.all([getBase(), getProfiles(), getTracker(), getDocuments()]);
  return { version: 3, profile, profiles, tracker, documents };
}

// Import: the documents first (a migrated profile's resume is found among them), then the profile.
// An older export without documents but with the old profile's resume PDF keeps it as a document.
// prepare(old): the page's clean-up of an older export's flat profile (syncDerived).
export async function importData(data, { prepare = (p) => p } = {}) {
  if (!data || typeof data !== "object") throw new Error("That file isn't an OpenApply export.");
  // An export from before posting ids may hold one job as several rows: they become one here.
  if (Array.isArray(data.tracker)) await chrome.storage.local.set({ tracker: mergeDuplicateApps(data.tracker, jobKey) || data.tracker });
  if (Array.isArray(data.documents)) await chrome.storage.local.set({ documents: data.documents });
  else if (data.profile?.resumePdf?.base64) {
    const docs = (await getDocuments()).map((d) => (d.kind === "resume" ? { ...d, isDefault: false } : d));
    const { name, base64 } = data.profile.resumePdf;
    await chrome.storage.local.set({ documents: [{ id: newId("doc"), kind: "resume", name: name || "Resume", base64, createdAt: Date.now(), isDefault: true }, ...docs] });
  }
  if (!data.profile) return;
  const profiles = Number(data.version) >= 3 && data.profiles?.list?.length ? data.profiles : null;
  await saveProfile(profiles ? data.profile : prepare({ ...DEFAULT_PROFILE, ...data.profile }), profiles);
}

// Writes what changed: the base, the profiles, or both in one write. Nothing when nothing changed (a
// write of an older copy could undo a change made meanwhile).
async function writeState(before, { base, profiles }) {
  const out = {};
  // The migration flag stays with the profiles whoever rebuilt the object.
  if (profiles && before.profiles?.marksVersion && !profiles.marksVersion) profiles = { marksVersion: before.profiles.marksVersion, ...profiles };
  if (base && !sameJSON(base, before.base)) out.profile = base;
  if (profiles && !sameJSON(profiles, before.profiles)) out.profiles = profiles;
  if (Object.keys(out).length) await chrome.storage.local.set(out);
}

// Changes a profile's view as it is in storage right now: fn gets the latest view and returns the next
// one. Shared fields and entry facts go to the base, the rest to the profile (applyViewEdit). Returns
// the saved view. Fields made from other data (resumeText, cv, resumePdf, the flat facts while there's
// a history) aren't written. No profileId: the active profile. An id that's gone (deleted on another
// page) is refused: its edit must never land on another profile.
export async function updateProfile(fn, { profileId } = {}) {
  await ensureProfiles();
  return withLock("profile", async () => {
    const state = await readState({ docs: true });
    const { base, profiles, documents } = state;
    if (profileId && !profiles.list.some((p) => p.id === profileId)) throw new Error("That profile was deleted.");
    const profile = profileById(profiles, profileId);
    // Two copies: fn may change its own in place.
    const prev = viewOf(base, profiles, profile, documents);
    const draft = viewOf(base, profiles, profile, documents);
    const next = (await fn(draft)) || draft;
    const out = applyViewEdit(base, profile, prev, next, { onlyProfile: profiles.list.length === 1 });
    const list = profiles.list.map((p) => (p.id === profile.id ? out.profile : p));
    const nextProfiles = { active: profiles.active, list };
    await writeState(state, { base: out.base, profiles: nextProfiles });
    return viewOf(out.base, nextProfiles, out.profile, documents);
  });
}

// Changes the base as it is in storage right now (answers learned, contact fields). fn gets the base
// and returns the next one (or changes it in place and returns nothing).
export async function updateBase(fn) {
  await ensureProfiles();
  return withLock("profile", async () => {
    const state = await readState();
    const base = clone(state.base);
    const next = (await fn(base)) || base;
    await writeState(state, { base: next });
    return next;
  });
}

// Changes the profiles list as it is in storage right now. fn may change it in place or return a new one.
export async function updateProfiles(fn) {
  await ensureProfiles();
  return withLock("profile", async () => {
    const state = await readState();
    const draft = clone(state.profiles);
    const next = normProfiles((await fn(draft)) || draft);
    if (!next.list.length) throw new Error("Keep at least one profile.");
    await writeState(state, { profiles: next });
    return next;
  });
}

// A new profile: empty, or a copy of another's picks, wording, skills, preferences, letter, notes, and
// resume. It isn't active until setActiveProfile. Returns its id.
export async function createProfile({ name, copyOf = null } = {}) {
  const id = newId("p");
  await updateProfiles((profiles) => {
    const src = copyOf ? profiles.list.find((p) => p.id === copyOf) : null;
    const profile = src ? { ...clone(src), id, name: String(name || "").trim() || src.name, createdAt: Date.now() } : blankProfile(id, name);
    profiles.list.push(profile);
  });
  return id;
}

function blankProfile(id, name) {
  return {
    id,
    name: String(name || "").trim() || "New profile",
    picks: Object.fromEntries(KINDS.map((k) => [k, []])),
    bullets: {},
    skills: [],
    preferences: structuredClone(PREF_DEFAULTS),
    letter: structuredClone(DEFAULT_SETTINGS.letter),
    template: null,
    notes: "",
    createdAt: Date.now(),
  };
}

// A resume just read (parsed) goes into the history and a profile in one write (mergeResumeIntoHistory:
// matched entries are updated, not added again, and the profile picks the resume's entries): profileId's
// profile, else a new one named newProfileName (not made active), else the active one. Returns that
// profile's view. A profile deleted meanwhile is refused, like updateProfile.
// With one profile the new resume replaces the old one: entries the profile used that the new resume
// doesn't have leave the history (a past "Present" job must not keep filling Current employer, or feed
// CV tailoring). Entries it never used (read from a CV) stay. With more profiles they stay, unpicked:
// another profile may use them.
export async function mergeResume(parsed, { profileId, newProfileName } = {}) {
  await ensureProfiles();
  return withLock("profile", async () => {
    const state = await readState({ docs: true });
    const { base, profiles, documents } = state;
    let list = profiles.list;
    let profile;
    if (newProfileName) {
      profile = blankProfile(newId("p"), newProfileName);
      list = [...list, profile];
    } else {
      if (profileId && !list.some((p) => p.id === profileId)) throw new Error("That profile was deleted.");
      profile = profileById(profiles, profileId);
    }
    const out = mergeResumeIntoHistory(base, profile, parsed, { onlyProfile: list.length === 1 });
    if (list.length === 1) {
      for (const kind of KINDS) {
        const kept = new Set(out.profile.picks?.[kind] || []);
        const dropped = new Set((profile.picks?.[kind] || []).filter((id) => !kept.has(id)));
        if (!dropped.size) continue;
        out.base[kind] = (out.base[kind] || []).filter((e) => !dropped.has(e.id));
        if (out.profile.bullets) for (const id of dropped) delete out.profile.bullets[id];
      }
    }
    const nextProfiles = { active: profiles.active, list: list.map((p) => (p.id === profile.id ? out.profile : p)) };
    await writeState(state, { base: out.base, profiles: nextProfiles });
    return viewOf(out.base, nextProfiles, out.profile, documents);
  });
}

export function renameProfile(id, name) {
  const n = String(name || "").trim();
  return updateProfiles((profiles) => {
    const p = profiles.list.find((x) => x.id === id);
    if (p && n) p.name = n;
  });
}

// Removes a profile, never the last one. The history and the documents stay as they are; a deleted
// active profile hands over to the first one left.
export function deleteProfile(id) {
  return updateProfiles((profiles) => {
    if (!profiles.list.some((p) => p.id === id)) return;
    if (profiles.list.length < 2) throw new Error("Keep at least one profile.");
    profiles.list = profiles.list.filter((p) => p.id !== id);
    if (profiles.active === id) profiles.active = profiles.list[0].id;
  });
}

export function setActiveProfile(id) {
  return updateProfiles((profiles) => {
    if (profiles.list.some((p) => p.id === id)) profiles.active = id;
  });
}

// The Career hub's Delete on an entry. With one profile the entry is deleted from the history (it
// would otherwise stay there unseen, still filling Current employer and the CV). With more, it's only
// taken off this profile: the others may use it.
export async function removeEntry(kind, id, { profileId } = {}) {
  const { list } = await getProfiles();
  if (list.length === 1) return deleteHistoryEntry(kind, id);
  return updateProfile((v) => ({ ...v, [kind]: (v[kind] || []).filter((e) => e.id !== id) }), { profileId });
}

// Deletes a history entry everywhere: from the history, every profile's picks, and their own wording.
export async function deleteHistoryEntry(kind, id) {
  await ensureProfiles();
  return withLock("profile", async () => {
    const state = await readState();
    const base = clone(state.base);
    base[kind] = (base[kind] || []).filter((e) => e.id !== id);
    const list = state.profiles.list.map((p) => {
      const next = { ...p, picks: { ...p.picks, [kind]: (p.picks?.[kind] || []).filter((x) => x !== id) } };
      if (p.bullets && id in p.bullets) {
        const { [id]: _, ...rest } = p.bullets;
        next.bullets = rest;
      }
      return next;
    });
    await writeState(state, { base, profiles: { active: state.profiles.active, list } });
  });
}

// ---- Per-job artifacts (tailored resume, cover letter), keyed by job key ----

// Query params that identify the job itself (everything else, like utm_*, is dropped).
// "job" (Taleo's jobdetail.ftl?job=) and "id" (many careers pages) were missing, so every job on such
// a page shared one key, and one job's fit score and tailored resume showed for another.
const JOB_PARAMS = ["gh_jid", "jobid", "job_id", "jid", "jk", "pid", "posting_id", "req", "reqid", "requisitionid", "job", "id", "req_id", "job_req_id"];

// One job, one key, whichever of its addresses a page is at: the posting, its form, a later step,
// boards. or job-boards. on Greenhouse, Workday's /job/<place>/ or /details/ links, an embed on the
// company's own site. Where the address shows the posting's own id on its site (postingId), the key
// is built from that id; otherwise from the address (host, path without /apply, and id params).
// Everything kept per job (fit score, tailored resume, letter, tracker row) goes by this key.
export function jobKey(url) {
  return keyOf(url, true, true);
}

// The key before posting ids (Dec 2026): records saved under it are still read, and moved on save.
export function pathJobKey(url) {
  return keyOf(url, true, false);
}

// The key before hosts and locales were merged. Records saved under it are still read.
function legacyJobKey(url) {
  return keyOf(url, false, false);
}

// The keys a job's record may be saved under, newest first.
function jobKeys(url) {
  return [...new Set([jobKey(url), pathJobKey(url), legacyJobKey(url)])].map((k) => "job:" + k);
}

// Keys built from a posting id use the job site's bare domain, which no job page is ever at, so a
// key read back as an address ("https://" + key) gives the same key.
const ID_KEY_HOST_RE = /^(greenhouse\.io|lever\.co|ashbyhq\.com|myworkdayjobs\.com|smartrecruiters\.com|workable\.com)$/;
const SR_FORM_RE = /^\/oneclick-ui\/company\/[^/]+\/publication\/([0-9a-f-]{36})/i;

// postingId's ids as keys. Amazon, Microsoft, and SuccessFactors keep their own keys below.
function idKey(u) {
  const host = u.hostname.toLowerCase();
  if (ID_KEY_HOST_RE.test(host)) return host + u.pathname.replace(/\/$/, "");
  // SmartRecruiters' form (and its /screening step) shows only its publication's id. The adapter
  // gives the posting's address when the tab came from it (its jobUrl), so this is the fallback.
  const sr = host === "jobs.smartrecruiters.com" && u.pathname.match(SR_FORM_RE)?.[1];
  if (sr) return "smartrecruiters.com/publication/" + sr.toLowerCase();
  const id = postingId(u.href);
  const [site, a, b] = id.split(":");
  if (site === "gh") return "greenhouse.io/jobs/" + a;
  if (site === "lever") return "lever.co/" + a;
  if (site === "ashby") return "ashbyhq.com/" + a;
  if (site === "wd") return `myworkdayjobs.com/${a}/${b}`;
  if (site === "sr") return "smartrecruiters.com/" + a;
  if (site === "workable") return "workable.com/j/" + a;
  if (site === "icims") return `${a}/jobs/${b}`;
  if (site === "oracle") return `${a}/hcmUI/CandidateExperience/job/${b}`;
  // Google: the posting's number, whatever slug or query follows it. Its form has no number of its
  // own (apply?jobId=<token>): the adapter gives the posting's address there (its jobUrl).
  if (site === "google") return "www.google.com/about/careers/applications/jobs/results/" + a;
  return "";
}

function keyOf(url, merge, byId) {
  try {
    const u = new URL(url);
    const id = byId && idKey(u);
    if (id) return id;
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

// One job's records saved under different keys (its posting and its form before posting ids, or
// before hosts were merged) as one: the newest record's fields win, and the others fill what it lacks
// (a fit score saved on the posting, a tailored resume made on the form). pageUrl stays the first one.
export function mergeJobRecords(records) {
  const list = records.filter(Boolean);
  if (list.length <= 1) return list[0] || {};
  const byTime = [...list].sort((a, b) => (a.updatedAt || 0) - (b.updatedAt || 0));
  const merged = Object.assign({}, ...byTime);
  const pageUrl = list.map((r) => r.pageUrl).find(Boolean);
  if (pageUrl) merged.pageUrl = pageUrl;
  const job = mergeJobInfo(byTime.map((r) => r.job));
  if (job) merged.job = job;
  return merged;
}

// The scraped job info field by field, like background's mergeJob: a form page's empty description
// never wipes the posting's (tailoring and the fit score need it). Non-empty values win, newer over
// older, the longest description is kept, and what the job site's API said (fromApi) wins over pages.
function mergeJobInfo(jobs) {
  const list = jobs.filter((j) => j && typeof j === "object");
  if (list.length <= 1) return list[0] || null;
  const out = {};
  for (const j of list) {
    for (const [k, v] of Object.entries(j)) {
      if (!v) continue;
      if (k === "description" && String(v).length <= String(out.description || "").length) continue;
      out[k] = v;
    }
  }
  const api = list.filter((j) => j.fromApi).pop();
  if (api) for (const k of ["title", "company", "location", "description"]) if (api[k]) out[k] = api[k];
  return out;
}

// The job's record: the one under its key, merged with any saved under its older keys.
async function readArtifacts(url) {
  const keys = jobKeys(url);
  const res = await chrome.storage.local.get(keys.length === 1 ? keys[0] : keys);
  return mergeJobRecords(keys.map((k) => res[k]));
}

export async function getJobArtifacts(url) {
  return readArtifacts(url);
}

// A record found under an old key moves to the new one, and the old keys are removed (otherwise
// lists of every record, like Documents' "Tailored for jobs", show the job twice).
// pageUrl: the first real address the job was saved from (its posting, usually). The key itself
// may not be one (greenhouse.io/jobs/123), so Documents' "Open job posting" uses this.
export function saveJobArtifacts(url, patch) {
  const [key, ...old] = jobKeys(url);
  return withLock(key, async () => {
    const current = await readArtifacts(url);
    const next = { ...current, ...patch, updatedAt: Date.now() };
    if (!next.pageUrl && isPageUrl(url)) next.pageUrl = url;
    await chrome.storage.local.set({ [key]: next });
    if (old.length) await chrome.storage.local.remove(old);
    return next;
  });
}

// An address a person can open (not a key read back as one).
function isPageUrl(url) {
  try {
    const u = new URL(url);
    return /^https?:$/.test(u.protocol) && !ID_KEY_HOST_RE.test(u.hostname.toLowerCase());
  } catch {
    return false;
  }
}

async function readAllJobRecords() {
  const area = chrome.storage.local;
  if (typeof area.getKeys !== "function") {
    const all = await area.get(null);
    return Object.fromEntries(Object.entries(all).filter(([k]) => k.startsWith("job:")));
  }
  const keys = (await area.getKeys()).filter((k) => k.startsWith("job:"));
  return keys.length ? area.get(keys) : {};
}

// Stored keys by the key their job has now: { "job:<key>": ["job:<stored key>", ...] }.
function groupJobRecords(records) {
  const groups = new Map();
  for (const k of Object.keys(records)) {
    const key = "job:" + jobKey("https://" + k.slice(4));
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(k);
  }
  return groups;
}

// Every per-job record, as { "job:<key>": artifacts }. Reads only those keys: a plain get(null)
// would also load the multi-megabyte jobs cache. getKeys() needs Chrome 130; older versions read everything.
// A job saved under several keys (old ones from before hosts were merged or posting ids were used)
// is listed once, under its key now, merged the way getJobArtifacts reads it.
export async function getAllJobArtifacts() {
  const records = await readAllJobRecords();
  const out = {};
  for (const [key, stored] of groupJobRecords(records)) out[key] = mergeJobRecords(stored.map((k) => records[k]));
  return out;
}

// On install and startup: records saved under old keys move to the key their job has now, merged
// (a posting's record and its form's become one), each under its own lock. Their old key, read back
// as an address, becomes pageUrl when they had none. Returns how many records moved.
export async function migrateJobKeys() {
  const area = chrome.storage.local;
  let moved = 0;
  for (const [key, stored] of groupJobRecords(await readAllJobRecords())) {
    if (stored.length === 1 && stored[0] === key) continue;
    await withLock(key, async () => {
      const keys = [...new Set([key, ...stored])];
      const res = await area.get(keys);
      const recs = keys.filter((k) => res[k]).map((k) => (res[k].pageUrl || k === key ? res[k] : { ...res[k], pageUrl: "https://" + k.slice(4) }));
      if (!recs.length) return;
      await area.set({ [key]: mergeJobRecords(recs) });
      const old = keys.filter((k) => k !== key && res[k]);
      if (old.length) await area.remove(old);
      moved += old.length;
    });
  }
  return moved;
}

// Tracker rows that turn out to be one job under the key it has now (its posting saved, its form
// filled, and its last step submitted, each under its own address before) become one row.
export function mergeTrackerDuplicates() {
  return withLock("tracker", async () => {
    const merged = mergeDuplicateApps(await getTracker(), jobKey);
    if (!merged) return 0;
    const { tracker } = await chrome.storage.local.get("tracker");
    await chrome.storage.local.set({ tracker: merged });
    return (tracker || []).length - merged.length;
  });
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
    for (const k of jobKeys(url)) keep.add(k);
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

// Writes take the "documents" lock (its own: saveDocuments then takes the "profile" lock, never the
// other way round), so two saves land in order.
// A resume belongs to a profile (profileId) and isDefault is per profile; a resume without profileId
// (from before profiles) is the resume of every profile that has none of its own (resumeDocFor).
export async function getDocuments() {
  const { documents } = await chrome.storage.local.get("documents");
  if (documents) return documents;
  // First run after upgrading: adopt the old single resume PDF. Checked again inside the lock, so a
  // save made meanwhile is never overwritten by the migration. Reads the stored profile itself: the
  // profiles migration runs after this one and needs it done.
  return withLock("documents", async () => {
    const { documents: saved, profile } = await chrome.storage.local.get(["documents", "profile"]);
    if (saved) return saved;
    const docs = profile?.resumePdf?.base64
      ? [{ id: "doc-legacy", kind: "resume", name: profile.resumePdf.name, base64: profile.resumePdf.base64, createdAt: Date.now(), isDefault: true }]
      : [];
    await chrome.storage.local.set({ documents: docs });
    return docs;
  });
}

// A resume made default here becomes its profile's resume (resumeDocId); one without a profileId,
// the resume of every profile that has none of its own.
export function saveDocuments(documents) {
  return withLock("documents", async () => {
    const { documents: before = [] } = await chrome.storage.local.get("documents");
    await chrome.storage.local.set({ documents });
    const wasDefault = new Set(before.filter((d) => d.isDefault).map((d) => d.id));
    const made = documents.filter((d) => d.kind === "resume" && d.isDefault && !wasDefault.has(d.id));
    if (!made.length) return;
    const { profiles } = await chrome.storage.local.get("profiles");
    if (!profiles?.list?.length) return; // not migrated yet: the migration reads the default
    await updateProfiles((ps) => {
      // One profile: every resume is its own, tagged or not.
      const only = ps.list.length === 1;
      for (const p of ps.list) {
        const owns = documents.some((d) => d.kind === "resume" && d.profileId === p.id);
        const doc = only ? made[0] : made.find((d) => (owns ? d.profileId === p.id : !d.profileId));
        if (doc) p.resumeDocId = doc.id;
      }
    });
  });
}

// Resumes that share one default: one profile's, or (no profileId) the ones from before profiles.
// With one profile (onlyProfile) every resume is in one group, whatever profileId it carries.
export function sameResumeGroup(a, b, { onlyProfile = false } = {}) {
  return onlyProfile || (a?.profileId || "") === (b?.profileId || "");
}

// documents with id as its group's default (one star per group); other kinds keep theirs.
export function withDefaultDocument(documents, id, { onlyProfile = false } = {}) {
  const d = documents.find((x) => x.id === id);
  if (!d) return documents;
  return documents.map((x) => (x.kind === d.kind && (d.kind !== "resume" || sameResumeGroup(x, d, { onlyProfile })) ? { ...x, isDefault: x.id === id } : x));
}

// documents without id. A deleted default hands its star to the next one of its kind (a resume's, in
// its group).
export function withoutDocument(documents, id, { onlyProfile = false } = {}) {
  const d = documents.find((x) => x.id === id);
  let docs = documents.filter((x) => x.id !== id);
  if (d?.isDefault) {
    const next = docs.find((x) => x.kind === d.kind && (d.kind !== "resume" || sameResumeGroup(x, d, { onlyProfile })));
    if (next) docs = docs.map((x) => (x.id === next.id ? { ...x, isDefault: true } : x));
  }
  return docs;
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
  const keys = new Map(urls.map((url) => [url, jobKeys(url)]));
  const wanted = [...new Set([...keys.values()].flat())];
  const res = wanted.length ? await chrome.storage.local.get(wanted) : {};
  const out = {};
  for (const [url, ks] of keys) out[url] = mergeJobRecords(ks.map((k) => res[k]));
  return out;
}
