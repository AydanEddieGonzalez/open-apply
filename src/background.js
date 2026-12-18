import {
  getSettings,
  getProfile,
  getProfiles,
  getBase,
  updateProfile,
  updateBase,
  mergeResume,
  getJobArtifacts,
  saveJobArtifacts,
  getTracker,
  upsertApplication,
  applyTrackerChange,
  removeApplication,
  getQueue,
  updateQueue,
  withLock,
  jobKey,
  getActivity,
  computeStreak,
  dayStr,
  getHiddenJobs,
  getInboxState,
  updateInboxState,
  getGuide,
  updateGuide,
  getAllJobArtifacts,
  updateSettings,
  getJobArtifactsMany,
  getJobAlerts,
  updateJobAlerts,
} from "./lib/storage.js";
import { loadJobs, readAlertsSeen, writeAlertsSeen } from "./lib/jobs.js";
import { newAlertJobs, alertText, nextSeen } from "./lib/alerts.js";
import { relevance, matchesPrefs, fetchWorkdayPosting, fetchSmartRecruitersPosting, readJobsCache, degreeFits } from "./lib/jobs.js";
import { companyDomain, logoUrl } from "./lib/logos.js";
import { completeJSON, complete, aiBackend } from "./lib/llm.js";
import { TOO_LONG } from "./lib/localai.js";
import { pdfText, readable, UNREADABLE, resumeParts, mergeParsedParts } from "./lib/pdftext.js";
import { withoutGuessedEligibility, tailorResumePrompt, coverLetterPrompt, answerQuestionsPrompt, matchScorePrompt, parseResumePrompt, parseResumeTextPrompt, tailorBulletsPrompt, tailorFromCvPrompt, findPeoplePrompt, lookupPersonPrompt, outreachEmailPrompt } from "./lib/prompts.js";
import { STAGES_OUT, mergeFound, withContactStatus, guessEmail, undoContactReply } from "./lib/outreach.js";
import { resumeToPdf, letterToPdf, bytesToBase64, pdfFileName, unrenderableChars, renderResume, loadBundledFonts } from "./lib/pdf.js";
import { resumeDoc, docToText, docFromText } from "./lib/resume-doc.js";
import { escapeMarks, stripMarks } from "./lib/marks.js";
import { resumeTemplate, defaultTemplateFor } from "./lib/resume-templates.js";
import { getBuiltPdf, putBuiltPdf } from "./lib/pdf-store.js";
import { detectResumeFont, fontSignature } from "./lib/fonts.js";
import { pruneJobArtifacts, migrateJobKeys, mergeTrackerDuplicates } from "./lib/storage.js";
import { resumeHash, resumeBodyHash } from "./lib/fit.js";
import { cleanTailoredResume, resumeHead, withResumeHead, hasStructuredResume } from "./lib/resume.js";
import { tailorEntries, lockedDoc, cvEntries, cvDoc, cvHash } from "./lib/tailor.js";
import { assembleLetter, letterBody } from "./lib/letter.js";
import { letterOptions, savedLetterOptions, sidebarSkills } from "./lib/letter-templates.js";
import { createEntry, findForSite, listEntries, revealEntry, deleteEntry } from "./lib/vault.js";
import { findAccounts, runInboxCheck } from "./lib/inbox-run.js";
import { undoPatch } from "./lib/inbox.js";
import { findAnswer, mergeAnswers, withoutSensitive } from "./lib/answers.js";
import { appliedMatcher } from "./lib/tracker.js";
import { profileForJob, prefsList, historyDegreeLevel } from "./lib/profiles.js";

const fitInFlight = new Map(); // jobKey -> Promise of the AI fit score being computed
const tailorInFlight = new Map(); // jobKey -> Promise of the tailored resume being made

// One call per job at a time: a second ask while the first runs (autofill's auto-tailor and the
// side panel's Tailor, say) gets the same answer instead of paying for another AI call.
function shared(map, key, fn) {
  if (map.has(key)) return map.get(key);
  const run = fn().finally(() => map.get(key) === run && map.delete(key));
  map.set(key, run);
  return run;
}

const CONTENT_FILES = [
  "src/content/core.js",
  "src/content/sections.js",
  "src/content/adapters/greenhouse.js",
  "src/content/adapters/lever.js",
  "src/content/adapters/ashby.js",
  "src/content/adapters/workday.js",
  "src/content/adapters/smartrecruiters.js",
  "src/content/adapters/oracle.js",
  "src/content/adapters/successfactors.js",
  "src/content/adapters/bigtech.js",
  "src/content/adapters/generic.js",
  "src/content/submitted.js",
  "src/content/content.js",
];

// Per-job records and tracker rows saved under an older key of their job (its posting and its form
// were apart before posting ids) become one, then old records nobody needs go.
async function tidyJobRecords() {
  await migrateJobKeys().catch(() => {});
  const merged = await mergeTrackerDuplicates().catch(() => 0);
  if (merged) broadcast({ type: "trackerChanged" });
  await pruneJobArtifacts().catch(() => {});
}

chrome.runtime.onInstalled.addListener(async (details) => {
  await setupPanels();
  if (details.reason === "install") chrome.tabs.create({ url: chrome.runtime.getURL("src/app/app.html#home") });
  removeSensitiveAnswers();
  tidyJobRecords();
  backfillGuideUsage().catch(() => {});
  resumeInboxCheck();
  resumeJobAlerts();
});
chrome.runtime.onStartup.addListener(() => {
  setupPanels();
  removeSensitiveAnswers();
  tidyJobRecords();
  resumeInboxCheck();
  resumeJobAlerts();
});

// ---------------- Inbox check (opt-in) ----------------
const INBOX_ALARM = "inboxCheck";
const GMAIL_ORIGINS = { origins: ["https://mail.google.com/*"] };
const HOUR = 60 * 60 * 1000;

// Runs a check only when the Gmail host permission is granted (the user can revoke it in Chrome).
// Without it nothing is fetched and the problem is recorded for Settings to show.
async function checkInbox() {
  const allowed = await chrome.permissions?.contains?.(GMAIL_ORIGINS).catch(() => false);
  let result;
  if (!allowed) {
    result = { at: Date.now(), ok: false, found: 0, moved: 0, error: "Allow Gmail access in Settings." };
    const settings = await getSettings();
    if (settings.inboxCheck) await updateInboxState((s) => ({ ...s, lastCheck: result }));
    else result = { ...result, error: "Inbox check is off." };
    return result;
  }
  result = await runInboxCheck();
  if (result.moved || result.replies) {
    broadcast({ type: "trackerChanged" });
    broadcast({ type: "inboxChanged" });
  }
  return result;
}

// Install and browser start: bring the hourly alarm back, and catch up if the last check is stale.
async function resumeInboxCheck() {
  try {
    const settings = await getSettings();
    if (!settings.inboxCheck) return;
    await chrome.alarms?.create(INBOX_ALARM, { periodInMinutes: 60 });
    const { lastCheck } = await getInboxState();
    if (!lastCheck || Date.now() - lastCheck.at > HOUR) await checkInbox();
  } catch {}
}

chrome.alarms?.onAlarm.addListener((alarm) => {
  if (alarm.name === INBOX_ALARM) return checkInbox().catch(() => {});
  if (alarm.name === ALERTS_ALARM) return checkJobAlerts().catch(() => {});
});

// ---------------- Job alerts (on by default) ----------------
// Every 6 hours: load the same jobs the dashboard shows (sharing its cache), and show one notification
// for new jobs at followed companies or matching the user's roles (lib/alerts.js). The first check
// after install, or after alerts were off, only remembers what's there. The alarm always runs; a
// check with alerts off just forgets what it saw, so the setting stays a plain switch.
const ALERTS_ALARM = "jobAlerts";
const ALERTS_EVERY_MIN = 360;
const ALERTS_ID = "jobAlerts";
const FRESH_CAP = 500;
let alertsRunning = null;

export function checkJobAlerts(fetchJobs = ({ settings, profile }) => loadJobs({ settings, profile })) {
  alertsRunning ||= runJobAlerts(fetchJobs).finally(() => (alertsRunning = null));
  return alertsRunning;
}

async function runJobAlerts(fetchJobs) {
  const start = Date.now();
  const settings = await getSettings();
  if (!settings.jobAlerts) {
    await writeAlertsSeen({ keys: [], srcs: null });
    return { skipped: "off" };
  }
  // Every profile's preferences search; followed companies and the degree are shared (the base).
  const [base, profiles] = await Promise.all([getBase(), getProfiles()]);
  const companies = base.preferences?.companies || [];
  const cache = await fetchJobs({ settings, profile: base });
  // Offline, or every source failed and the last good list came back: nothing is known to be new.
  // One failing source (a dead company board) doesn't stop the check: its old rows are kept.
  const sources = (settings.jobFeeds || []).filter((f) => f.enabled !== false).length + companies.length;
  if (!cache?.jobs?.length || (cache.fetchedAt < start && (cache.errors?.length || 0) >= Math.max(1, sources))) return { skipped: "offline" };
  const jobs = cache.jobs;
  // A list's source includes its link, so a list that moved (the repos rename each season) is new.
  const srcOf = (j) => j.src && (cache.feedUrls?.[j.src] ? `${j.src}@${cache.feedUrls[j.src]}` : j.src);
  const srcs = [...new Set(jobs.map(srcOf).filter(Boolean))];
  const seen = await readAlertsSeen();
  if (!seen.keys.length) {
    await writeAlertsSeen({ keys: nextSeen([], jobs), srcs });
    await updateJobAlerts((s) => ({ ...s, lastCheck: { at: Date.now(), found: 0 } }));
    return { seeded: true, notified: 0 };
  }
  const [tracker, hidden] = await Promise.all([getTracker(), getHiddenJobs()]);
  const found = newAlertJobs({
    jobs,
    seen: new Set(seen.keys),
    prefs: prefsList(profiles),
    isApplied: appliedMatcher(tracker, jobKey),
    hidden: new Set(hidden),
    knownSrcs: seen.srcs ? new Set(seen.srcs) : null,
    srcOf,
    followedNames: companies.map((c) => c.name),
    degreeLevel: historyDegreeLevel(base),
  });
  const ids = [...found.followed, ...found.matches].map((j) => j.id);
  await writeAlertsSeen({ keys: nextSeen(seen.keys, jobs), srcs });
  await updateJobAlerts((s) => ({
    ...s,
    fresh: [...new Set([...ids, ...(s.fresh || [])])].slice(0, FRESH_CAP),
    lastCheck: { at: Date.now(), found: ids.length },
  }));
  const text = alertText(found);
  if (text) {
    await chrome.notifications?.create(ALERTS_ID, {
      type: "basic",
      iconUrl: chrome.runtime.getURL("src/icons/icon128.png"),
      title: text.title,
      message: text.message,
      buttons: [{ title: "See jobs" }, { title: "Turn off" }],
      priority: 0,
    });
  }
  return { notified: ids.length };
}

// Install and browser start: the alarm, plus a catch-up check when the last one is overdue.
async function resumeJobAlerts() {
  try {
    await chrome.alarms?.create(ALERTS_ALARM, { periodInMinutes: ALERTS_EVERY_MIN });
    const { lastCheck } = await getJobAlerts();
    if (!lastCheck || Date.now() - lastCheck.at > ALERTS_EVERY_MIN * 60 * 1000) await checkJobAlerts();
  } catch {}
}

async function openMatches() {
  const url = chrome.runtime.getURL("src/app/app.html#matches");
  try {
    const [tab] = (await chrome.tabs.query?.({ url: chrome.runtime.getURL("src/app/app.html") + "*" })) || [];
    if (tab) {
      await chrome.tabs.update(tab.id, { url, active: true });
      await chrome.windows?.update(tab.windowId, { focused: true });
      return;
    }
  } catch {}
  await chrome.tabs.create({ url });
}

chrome.notifications?.onClicked.addListener(async (id) => {
  if (id !== ALERTS_ID) return;
  await chrome.notifications.clear(ALERTS_ID);
  await openMatches();
});
chrome.notifications?.onButtonClicked.addListener(async (id, button) => {
  if (id !== ALERTS_ID) return;
  await chrome.notifications.clear(ALERTS_ID);
  if (button === 0) return openMatches();
  await updateSettings((s) => ({ ...s, jobAlerts: false }));
  await writeAlertsSeen({ keys: [], srcs: null });
});

// ---------------- Side panel, one per tab ----------------
// The panel belongs to the tab it was opened in, so it doesn't follow the user to other tabs.
// There's no window-wide panel: every tab gets its own (clicking the icon opens it there, and an
// unsupported site shows "not available here"). Leaving a job site in the same tab closes it.
const PANEL_PATH = "src/sidepanel/sidepanel.html";

function panelFor(tabId) {
  return chrome.sidePanel.setOptions?.({ tabId, path: `${PANEL_PATH}?tabId=${tabId}`, enabled: true })?.catch(() => {});
}

// Per-tab state in session storage, not in memory: the worker sleeps after ~30s idle and wakes up
// with nothing, but the tab is still where it was. jobTabs: tabId -> on a job site (top page or an
// embedded form); applyTabs: tabId -> when its Apply autofill expires.
async function getSessionMap(key) {
  return ((await chrome.storage.session?.get(key)) || {})[key] || {};
}
function updateSessionMap(key, fn) {
  return withLock("session:" + key, async () => {
    const map = await getSessionMap(key);
    fn(map);
    await chrome.storage.session?.set({ [key]: map });
  });
}
const setJobTab = (tabId, on) => updateSessionMap("jobTabs", (m) => (on ? (m[tabId] = true) : delete m[tabId]));
// pageFrames: tabId -> the frame ids OpenApply's content script has run in (each frame says
// contentReady once per page), newest last. The side panel's Submit asks each one on its own, so a
// press reaches only the frame with the form (an embedded Greenhouse form, not the company's page).
const MAX_FRAMES = 20;
const notePageFrame = (tabId, frameId) =>
  updateSessionMap("pageFrames", (m) => {
    m[tabId] = [...(m[tabId] || []).filter((id) => id !== frameId), frameId].slice(-MAX_FRAMES);
  });

// Install, update, and browser start: no window-wide panel, one per open tab. (Per-tab options live
// in the browser, so a worker waking up later doesn't need to redo this.)
async function setupPanels() {
  await chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});
  await chrome.sidePanel.setOptions?.({ enabled: false })?.catch(() => {});
  const tabs = (await chrome.tabs.query?.({}).catch(() => [])) || [];
  const jobTabs = {};
  for (const t of tabs) {
    panelFor(t.id);
    if (isSupportedHost(t.url || "")) jobTabs[t.id] = true;
    jobBadge(t.id, t.url);
  }
  await chrome.storage.session?.set({ jobTabs }).catch(() => {});
}

chrome.tabs.onCreated?.addListener((tab) => panelFor(tab.id));
chrome.tabs.onUpdated.addListener(async (tabId, info, tab) => {
  if (info.status === "complete" && tab?.url) jobBadge(tabId, tab.url); // navigation can reset the badge
  if (!info.url) return;
  await watchSubmitRedirect(tabId, info.url).catch(() => {});
  const supported = isSupportedHost(info.url);
  const was = !!(await getSessionMap("jobTabs"))[tabId];
  if (was !== supported) await setJobTab(tabId, supported);
  jobBadge(tabId, info.url);
  // Left a job site: close this tab's panel (turning it off closes it; back on so the icon still
  // works). Not while Apply is running: a posting can redirect to the company's own site with the
  // form embedded, and that page still fills.
  if (was && !supported && !(await isApplyTab(tabId)) && !(await isRunningQueueTab(tabId))) {
    chrome.sidePanel.setOptions?.({ tabId, enabled: false })?.then(() => panelFor(tabId)).catch(() => {});
  }
});
chrome.tabs.onRemoved.addListener((tabId) => {
  setJobTab(tabId, false);
  dropApplyTab(tabId);
  updateSessionMap("pageFrames", (m) => delete m[tabId]);
  updateSessionMap("pendingSubmits", (m) => delete m[tabId]);
});

// After Submit, some companies send you from the embedded form to a "thanks" page on their own site,
// where OpenApply's content script doesn't run (and the form's sessionStorage isn't readable). A
// tab with a recent submit that lands on such a page counts as submitted. Supported sites confirm
// themselves (their content script checks the page), so only other sites are read from the URL.
// The note lasts 3 minutes (the same page's own confirmation poll), and ends early once the tab goes
// to another site without a thank-you page: the submit didn't go through (a validation error), and a
// later visit to some "/customer-success" page must not count as applied.
const PENDING_TTL = 3 * 60 * 1000;
async function watchSubmitRedirect(tabId, url) {
  if (!/^https?:/.test(url)) return;
  const pending = (await getSessionMap("pendingSubmits"))[tabId];
  if (!pending) return;
  const drop = () => updateSessionMap("pendingSubmits", (m) => delete m[tabId]);
  if (Date.now() - pending.t > PENDING_TTL) return drop();
  if (isSupportedHost(url)) return;
  if (isThanksUrl(url)) return handlers.submitted({ url: pending.url, job: pending.job }, { tab: { id: tabId } });
  let host = "";
  try {
    host = new URL(url).host.replace(/^www\./, "");
  } catch {}
  // Same site (the company's careers page with the form embedded): its thank-you page may follow.
  if (pending.host && host !== pending.host) await drop();
}

// A thank-you page's address: a path part that says so ("/thank-you", "/application-received",
// "/confirmation") or a query flag ("?submitted=true"). A word inside a longer name doesn't count:
// "/customer-success" and "/confirm-email-settings" aren't confirmations.
const THANKS_PART_RE = /^(thanks?([-_]?you)?([-_][a-z0-9-_]*)?|confirmation|confirmed|success|submitted|complete|(application|apply|submission)[-_]?(received|complete|completed|submitted|success|successful|sent|thanks|confirmation))(\.[a-z]+)?$/i;
const THANKS_QUERY_RE = /^(thanks?|thank[-_]?you|submitted|success|applied|confirmation|application[-_]?(submitted|received|success))$/i;
export function isThanksUrl(url) {
  let u;
  try {
    u = new URL(url);
  } catch {
    return false;
  }
  if (u.pathname.split("/").some((part) => THANKS_PART_RE.test(decodeURIComponent(part)))) return true;
  for (const [k, v] of u.searchParams) {
    if (THANKS_QUERY_RE.test(k) && !/^(0|false|no)$/i.test(v)) return true;
    if (/^(status|result|state|step)$/i.test(k) && THANKS_QUERY_RE.test(v)) return true;
  }
  return /^#\/?(thank[-_]?you|thanks|submitted|confirmation)\b/i.test(u.hash);
}

// ---------------- Dashboard "Apply" tabs ----------------
// A tab the dashboard opened with Apply: its pages autofill on load (the posting page goes to the
// form, the form fills), like a one-job Autopilot run that never submits. Kept in session storage
// (the worker can restart mid-run) until the fill finishes or 30 minutes pass.
const APPLY_TTL = 30 * 60 * 1000; // as long as the sign-in wait (content.js waitForSignIn)
const markApplyTab = (tabId) => updateSessionMap("applyTabs", (m) => (m[tabId] = Date.now() + APPLY_TTL));
const dropApplyTab = (tabId) => updateSessionMap("applyTabs", (m) => delete m[tabId]);
async function isApplyTab(tabId) {
  const until = (await getSessionMap("applyTabs"))[tabId];
  return !!until && until > Date.now();
}

// The tab Autopilot is running in: its panel stays open (with Stop) on any site a job goes to.
async function isRunningQueueTab(tabId) {
  const q = await getQueue();
  return !!q.running && q.tabId === tabId;
}

// Keyboard shortcut (chrome://extensions/shortcuts): autofill the page in this tab and open its
// panel so the progress shows. If the fill moves to the form page, that page picks it up.
chrome.commands?.onCommand.addListener((command, tab) => {
  if (command !== "autofill" || !tab?.id) return;
  chrome.sidePanel.open({ tabId: tab.id }).catch(() => {}); // first, while the keypress still counts as a click
  if (!/^https?:/.test(tab.url || "")) return;
  markApplyTab(tab.id)
    .then(() => chrome.tabs.sendMessage(tab.id, { type: "oa:fill" }))
    .then((res) => !res?.navigating && dropApplyTab(tab.id))
    .catch(() => dropApplyTab(tab.id));
});

// Common questions learned before passwords were filtered out (e.g. Workday's account step) are deleted.
async function removeSensitiveAnswers() {
  await updateBase((b) => ({ ...b, answers: withoutSensitive(b.answers || []) }));
}

// ---------------- Message router ----------------

const handlers = {
  // A web page's content script gets the settings without the API keys: it never uses them, and the
  // page's renderer is the least trusted place they could be. OpenApply's own pages get them all.
  // (Settings and the profile are saved by the dashboard itself, through storage.js, never by message.)
  async getSettings(_msg, sender) {
    const settings = await getSettings();
    return isExtensionPage(sender) ? settings : { ...settings, keys: {}, hasKey: !!settings.keys?.[settings.provider] };
  },
  // Likewise the profile: a web page gets its job's profile (by the page's address and tab) without
  // the resume PDF (megabytes of base64; the form's file comes through getResumeFile), the CV, and the
  // saved answers (read through savedAnswers), none of which a content script reads.
  // OpenApply's pages get a profile by profileId, else the job's (url), else the active one.
  async getProfile(msg, sender) {
    const { url, profileId } = msg || {};
    if (isExtensionPage(sender)) {
      if (profileId) return getProfile({ profileId });
      return url ? profileForUrl(url, tabOf(msg, sender)) : getProfile();
    }
    // A content script names its job's address (an adapter's jobUrl(), like SuccessFactors' form
    // without its session token), which getArtifacts, tailor, and getResumeFile use too. Only one on
    // the page's own site counts.
    const page = contentUrl(sender);
    const { resumePdf, cv, answers, ...rest } = await profileForUrl(sameSite(url, page) ? url : page, sender.tab?.id);
    return plainView(rest);
  },
  // The profile a job uses, chosen on OpenApply's pages (the side panel's or job page's switcher).
  // From the side panel of Autopilot's tab (or a parked job's tab), the queue item's profile changes
  // too: it comes first there (resolveProfileId), so the switch would do nothing otherwise.
  async setJobProfile(msg, sender) {
    const { url, profileId } = msg;
    const { list } = await getProfiles();
    if (!list.some((p) => p.id === profileId)) throw new Error("That profile was deleted.");
    const tabId = tabOf(msg, sender);
    if (tabId != null) {
      const tab = { tab: { id: tabId } };
      let changed = false;
      await updateQueue((q) => {
        const item = (isQueueTab(q, tab) && q.items[q.currentIndex]) || parkedItem(q, tab);
        if (!item || item.profileId === profileId) return;
        item.profileId = profileId;
        item.profileSet = true;
        changed = true;
      });
      if (changed) broadcast({ type: "queueChanged" });
    }
    return saveJobArtifacts(url, { profileId });
  },
  // provider: test that provider's key (Settings' key box it was typed in), not the one picked now:
  // a key typed for one provider, then a click on another's tile, saved and tested both at once.
  async testKey({ provider } = {}) {
    let settings = await getSettings();
    if (provider && provider !== settings.provider) {
      if (!Object.hasOwn(settings.keys || {}, provider) && !Object.hasOwn(settings.models || {}, provider)) throw new Error("Unknown AI provider.");
      settings = { ...settings, provider };
    }
    // Chrome's built-in model would answer the ping, so "your key works" would be false.
    if (!settings.keys?.[settings.provider]) throw new Error("Add a key first, then test it.");
    const text = (await complete({ settings, system: "Reply with exactly: ok", prompt: "ping", maxTokens: 200, effort: "low" })).trim();
    // An empty answer isn't a working setup: autofill and tailoring would come back empty too.
    if (!text) throw new Error(`Your key connected, but ${settings.models?.[settings.provider]} returned an empty answer. Check the model name in Settings.`);
    return { ok: true, reply: text.slice(0, 50) };
  },

  // Reads an uploaded resume PDF with the user's AI provider. With a profile (profileId, or a new one
  // named newProfileName) the resume goes into the history and that profile (mergeResume: entries
  // already there are updated, never added twice) and its view comes back; without one (a CV), the
  // structured sections.
  async parseResume({ base64, name, profileId, newProfileName }) {
    const parsed = await readResume(base64, name);
    if (!profileId && !newProfileName) return parsed;
    const view = await mergeResume(parsed, { profileId, newProfileName });
    return parsed?.madeBy ? { ...view, madeBy: parsed.madeBy } : view;
  },

  // Job info is saved on the job page so the apply page (often a different URL) can reuse it.
  async saveJob({ url, job }) {
    return mergeJob(url, job);
  },
  async getJob({ url }) {
    return (await getJobArtifacts(url)).job || null;
  },
  // tailoredStale: the tailored resume was made from an older version of the profile's resume (a
  // skill or job added since). Autofill makes a new one, unless the user edited it by hand
  // (tailoredEdited): then the side panel says it's out of date and leaves the choice to them.
  // Only the sections count (tailoredBody). New contact lines (a new phone number) are put into the
  // tailored resume here, with a new PDF, and no AI call.
  async getArtifacts(msg, sender) {
    const { url } = msg;
    let [art, profile, settings] = await Promise.all([getJobArtifacts(url), profileForUrl(url, tabOf(msg, sender)), getSettings()]);
    // coverLetterStale: the letter was written for another profile than the job's now.
    if (letterForOtherProfile(art, profile, { evenEdited: true })) art = { ...art, coverLetterStale: true };
    if (!art.tailoredText) return art;
    // A tailored resume with no doc: read from its text once, so the editor can open it. Text written
    // with formatting marks (tailoredMarks) keeps them; older or whole-text resumes stay literal.
    if (!art.tailoredDoc) {
      const read = docFromText(art.tailoredText);
      art = await saveJobArtifacts(url, { tailoredDoc: art.tailoredMarks ? read : literalDoc(read) });
    }
    const made = art.tailoredMode || "resume";
    if (tailoredOutdated(art, profile, settings)) return { ...art, tailoredStale: true };
    if (made === "cv") return art; // its header is part of cvHash
    const body = resumeBodyHash(profile);
    // Made before tailoredBody was kept: if the whole resume still matches, so do its sections.
    if (!art.tailoredBody && art.tailoredFrom && art.tailoredFrom === resumeHash(profile)) art = await saveJobArtifacts(url, { tailoredBody: body });
    const tailoredStale = art.tailoredBody ? art.tailoredBody !== body : !!(art.tailoredFrom && art.tailoredFrom !== resumeHash(profile));
    const head = resumeHead(profile.resumeText);
    if (art.tailoredTemplate) {
      // Drawn from a doc: a new name or contact line goes into its header, in the same template.
      const header = resumeDoc(profile).header;
      if (!tailoredStale && !art.tailoredEdited && JSON.stringify(header) !== JSON.stringify(art.tailoredDoc.header)) {
        const doc = { ...art.tailoredDoc, header };
        const docFont = fontFor(profile, art.tailoredTemplate);
        await fontsFor(art.tailoredTemplate, docFont);
        const size = art.tailoredSize ?? null;
        const out = renderResume(doc, { template: art.tailoredTemplate, font: docFont, size, fit: size == null, title: await resumeTitle(profile) });
        art = await saveJobArtifacts(url, { tailoredDoc: doc, tailoredText: docToText(doc), tailoredPdf: bytesToBase64(out.bytes), tailoredFrom: resumeHash(profile) });
      }
    } else if (!tailoredStale && !art.tailoredEdited && head && resumeHead(art.tailoredText) !== head) {
      const tailoredText = withResumeHead(art.tailoredText, head);
      if (tailoredText !== art.tailoredText) {
        const font = await resumeFont(profile);
        const pdf = resumeToPdf(tailoredText, { title: await resumeTitle(profile), font, marks: !!art.tailoredMarks });
        art = await saveJobArtifacts(url, { tailoredText, tailoredPdf: bytesToBase64(pdf), tailoredFont: font, tailoredFrom: resumeHash(profile) });
      }
    }
    return tailoredStale ? { ...art, tailoredStale } : art;
  },
  async saveArtifacts(msg, sender) {
    const { url, patch } = msg;
    if (patch.tailoredDoc) {
      // The editor's copy of a tailored resume: its text and PDF follow it, in its own template.
      const [profile, art] = await Promise.all([profileForUrl(url, tabOf(msg, sender)), getJobArtifacts(url)]);
      const template = patch.tailoredTemplate || art.tailoredTemplate || (await templateFor(profile));
      const size = "tailoredSize" in patch ? patch.tailoredSize ?? null : art.tailoredSize ?? null;
      const docFont = fontFor(profile, template);
      await fontsFor(template, docFont);
      const out = renderResume(patch.tailoredDoc, { template, font: docFont, size, fit: size == null, title: await resumeTitle(profile) });
      Object.assign(patch, {
        tailoredText: docToText(patch.tailoredDoc),
        tailoredPdf: bytesToBase64(out.bytes),
        tailoredTemplate: template,
        tailoredSize: size,
        tailoredFrom: resumeHash(profile),
        tailoredBody: resumeBodyHash(profile),
        tailoredEdited: true,
        tailoredMarks: true,
      });
      return saveJobArtifacts(url, patch);
    }
    if (patch.tailoredText !== undefined || patch.coverLetter !== undefined) {
      const profile = await profileForUrl(url, tabOf(msg, sender));
      const font = await resumeFont(profile);
      if (patch.tailoredText !== undefined) {
        // Text edited by hand (the side panel's box). A resume written with formatting marks stays
        // one: its doc is read from the text with the marks, in its template. Older or whole-text
        // resumes are literal text, drawn as written.
        const art = await getJobArtifacts(url);
        if (art.tailoredMarks) {
          const doc = docFromText(patch.tailoredText);
          const template = art.tailoredTemplate || (await templateFor(profile));
          const size = art.tailoredSize ?? null;
          const docFont = fontFor(profile, template);
          await fontsFor(template, docFont);
          patch.tailoredDoc = doc;
          patch.tailoredTemplate = template;
          patch.tailoredPdf = bytesToBase64(renderResume(doc, { template, font: docFont, size, fit: size == null, title: await resumeTitle(profile) }).bytes);
        } else {
          patch.tailoredDoc = null;
          patch.tailoredTemplate = null;
          patch.tailoredPdf = bytesToBase64(resumeToPdf(patch.tailoredText, { title: await resumeTitle(profile), font, marks: false }));
        }
        patch.tailoredFont = font;
        patch.tailoredFrom = resumeHash(profile); // edited against the resume as it is now
        patch.tailoredBody = resumeBodyHash(profile);
        patch.tailoredEdited = true; // the user's own words: never replaced by an automatic re-tailor
      }
      if (patch.coverLetter !== undefined) {
        // In the letter's own template, so an edited letter keeps its look.
        const template = patch.coverLetterTemplate || (await getJobArtifacts(url)).coverLetterTemplate;
        patch.coverLetterPdf = await letterPdf(patch.coverLetter, profile, template);
        patch.coverLetterEdited = true; // the user's own words: attached whatever profile the job uses later
        patch.coverLetterProfileId = profile.profileId || null;
      }
    }
    return saveJobArtifacts(url, patch);
  },

  // Three ways, by what the user has:
  // - CV mode (setting on and a CV): the AI ranks the CV for the job; the resume is filled from it to
  //   exactly one page (tailor.js cvResume).
  // - A resume kept as sections: only Experience and Projects bullets are rewritten; the structure,
  //   entries, and bullet counts stay (lockedResume).
  // - Only pasted resume text: the AI rewrites the text as before.
  // A tailor already running for this job is shared, not started again.
  async tailor(msg, sender) {
    const { url, job } = msg;
    return shared(tailorInFlight, jobKey(url), () => tailorJob(url, job, tabOf(msg, sender)));
  },

  // The format is put together in code (letter.js) from the template (letter-templates.js): the
  // header, "Dear ...," (an Outreach contact on this job when there is one), the AI's body, the
  // tone's sign-off, and the name. options come from the letter form; without them (autofill) the
  // saved ones are used. Options from the form become the next defaults.
  // The options are the job's profile's: its saved defaults, and the form's become its next ones.
  async coverLetter(msg, sender) {
    let { url, job, options } = msg;
    const [settings, profile] = await Promise.all([getSettings(), profileForUrl(url, tabOf(msg, sender), { save: true, job })]);
    const opts = letterOptions(profile.letter ?? settings.letter, options);
    job = await mergeJob(url, job);
    const art = await getJobArtifacts(url);
    const contacts = (await trackedApp(url))?.contacts || [];
    const foundVia = job.source === "followed" ? "the careers page of a company I follow" : job.source ? "a community job list" : "";
    const out = await completeJSON({ settings, ...coverLetterPrompt({ profile, job, resumeText: art.tailoredText, contacts, foundVia, options: opts }), maxTokens: 4000, effort: "medium" });
    if (!Array.isArray(out?.paragraphs) || !out.paragraphs.some((p) => String(p || "").trim())) throw new Error("The AI didn't write the letter. Try again.");
    const { text } = assembleLetter({ profile, job, contacts, out, options: opts });
    const art2 = await saveJobArtifacts(url, { coverLetter: text, coverLetterPdf: await letterPdf(text, profile, opts.template), coverLetterTemplate: opts.template, coverLetterMadeBy: madeBy(settings), coverLetterProfileId: profile.profileId || null, coverLetterEdited: false });
    // A profile deleted meanwhile keeps nothing; the letter is saved all the same.
    if (options) await updateProfile((v) => ({ ...v, letter: savedLetterOptions(opts) }), { profileId: profile.profileId }).catch(() => {});
    return art2;
  },

  // AI fit score. Runs automatically when a job is opened, so: one call per job (cached until the
  // resume changes), concurrent requests for the same job share one call, and it uses the fast model.
  async matchScore(msg, sender) {
    let { url, job, force = false } = msg;
    const key = jobKey(url);
    if (!force && fitInFlight.has(key)) return fitInFlight.get(key);
    const run = (async () => {
      // profileId: an Autopilot row's own profile (the side panel's queue list), from OpenApply's pages only.
      const chosen = isExtensionPage(sender) ? msg.profileId : undefined;
      const [settings, profile] = await Promise.all([getSettings(), profileForUrl(url, tabOf(msg, sender), { save: true, job, profileId: chosen })]);
      const art = await getJobArtifacts(url);
      const hash = resumeHash(profile);
      // A score Chrome's built-in model made is redone once there's a key.
      const redo = art.match?.madeBy === "chrome" && !!settings.keys?.[settings.provider];
      if (!force && !redo && art.match?.score != null && art.match.resumeHash === hash) return art.match;
      job = await mergeJob(url, job);
      const raw = (await completeJSON({ settings, ...matchScorePrompt({ profile, job }), maxTokens: 800, fast: true })) || {};
      // Models sometimes return a single string instead of a list; never slice a string into characters.
      const list = (x) => (Array.isArray(x) ? x : x ? [x] : []).map(String).filter((s) => s.trim()).slice(0, 3);
      const match = {
        score: Math.max(0, Math.min(100, Math.round(Number(raw.score)))),
        verdict: ["apply", "stretch", "skip"].includes(raw.verdict) ? raw.verdict : undefined,
        strengths: list(raw.strengths),
        gaps: list(raw.gaps),
        source: "ai",
        ...(madeBy(settings) ? { madeBy: madeBy(settings) } : {}),
        resumeHash: hash,
      };
      if (!Number.isFinite(match.score)) throw new Error("The AI didn't return a score.");
      await saveJobArtifacts(url, { match });
      return match;
    })();
    fitInFlight.set(key, run);
    try {
      return await run;
    } finally {
      if (fitInFlight.get(key) === run) fitInFlight.delete(key);
    }
  },

  async answerQuestions(msg, sender) {
    let { url, job, questions } = msg;
    if (!questions?.length) return { answers: [] };
    const [settings, profile] = await Promise.all([getSettings(), profileForUrl(url, tabOf(msg, sender), { save: true, job })]);
    job = await mergeJob(url, job);
    const art = await getJobArtifacts(url);
    const res = await completeJSON({ settings, ...answerQuestionsPrompt({ profile, job, questions, resumeText: art.tailoredText }), maxTokens: 4000, effort: "low" });
    // Eligibility answers the AI made up are dropped: those are left for the user (prompts.js).
    const answers = withoutGuessedEligibility(Array.isArray(res?.answers) ? res.answers : [], questions);
    // Any answer from the built-in model, a pick for a saved answer included, holds the run's job.
    if (madeBy(settings) && answers.some((a) => a?.value !== undefined && a.value !== "")) await holdForLocalAI(sender);
    return { answers, madeBy: madeBy(settings) };
  },

  // Common questions: the user's saved answer for each form question, by field id.
  async savedAnswers({ questions = [] }) {
    const { answers = [] } = await getBase();
    const out = {};
    for (const { id, question } of questions) {
      const a = findAnswer(question, answers);
      if (a !== undefined) out[id] = a;
    }
    return { answers: out };
  },
  // Answers the user gave on an application (on submit / next step), kept for next time.
  async rememberAnswers({ answers = [] }) {
    if (!answers.length) return { ok: true };
    await updateBase((b) => ({ ...b, answers: mergeAnswers(b.answers || [], answers) }));
    return { ok: true };
  },

  // Files the content script uploads into <input type=file>.
  // A tailored resume made with another profile than the job's now (switched in the side panel or on
  // the job page) is out of date: that profile's own resume goes instead, with a note. Autofill would
  // tailor again first when tailoring is on; Re-add never tailors by itself. One the user edited by
  // hand stays theirs.
  // The resume a profile's autofill uploads, drawn from its entries (Documents' Preview and Download).
  // Extension pages only (not in CONTENT_MESSAGES). null with "Upload my own PDF instead" on.
  async builtResume({ profileId } = {}) {
    return builtResume(await getProfile({ profileId }));
  },
  async getResumeFile(msg, sender) {
    const { url } = msg;
    const [saved, profile] = await Promise.all([getJobArtifacts(url), profileForUrl(url, tabOf(msg, sender))]);
    const otherProfile = !!saved.tailoredPdf && !saved.tailoredEdited && !!saved.tailoredProfileId && saved.tailoredProfileId !== profile.profileId;
    const art = otherProfile ? {} : saved;
    const name = pdfFileName(profile.firstName, profile.lastName, "Resume");
    // The PDF fonts can't draw every script: a name (or many words) in Cyrillic, Greek, Arabic, Hebrew...
    // would print as "?". The resume the user uploaded shows them properly, so it goes instead.
    const text = art.tailoredPdf ? art.tailoredText || "" : "";
    if (text && profile.resumePdf?.base64 && (unrenderableChars(text.trim().split("\n")[0]) || unrenderableChars(text) > 5)) {
      const note = "Your uploaded resume was used: the tailored one has characters its PDF font can't show.";
      return { name: pdfFileName(profile.resumePdf.name), base64: profile.resumePdf.base64, tailored: false, note };
    }
    if (art.tailoredPdf) {
      // Made before the resume's font was known (or a different resume was uploaded since): redraw it.
      const font = await resumeFont(profile);
      // (A resume drawn from a doc keeps its template's font.)
      if (!art.tailoredTemplate && art.tailoredText && (art.tailoredFont || "helvetica") !== font) {
        const tailoredPdf = bytesToBase64(resumeToPdf(art.tailoredText, { title: await resumeTitle(profile), font, marks: !!art.tailoredMarks }));
        await saveJobArtifacts(url, { tailoredPdf, tailoredFont: font });
        return { name, base64: tailoredPdf, tailored: true };
      }
      return { name, base64: art.tailoredPdf, tailored: true };
    }
    const note = otherProfile ? { note: `The tailored resume was made for another profile, so ${profile.profileName ? profile.profileName + "'s" : "this profile's"} resume was used. Tailor again for this one.` } : {};
    const uploaded = profile.resumePdf?.base64 ? { name: pdfFileName(profile.resumePdf.name), base64: profile.resumePdf.base64, tailored: false } : null;
    // The user's own PDF: chosen ("Upload my own PDF instead"), or the profile has characters our fonts can't draw.
    if (uploaded && unrenderableProfile(profile)) return { ...uploaded, note: OWN_PDF_NOTE };
    if (uploaded && profile.ownPdf) return { ...uploaded, ...note };
    // A build that fails (a font that can't load) never leaves the form without a resume.
    const built = await builtResume(profile).catch((e) => (console.warn("OpenApply: built resume failed", e), null));
    if (built) return { name, base64: built.base64, tailored: false, ...note };
    // A resume kept only as pasted text: the uploaded PDF, else that text drawn.
    if (uploaded) return { ...uploaded, ...note };
    if (profile.resumeText) {
      return { name, base64: bytesToBase64(resumeToPdf(profile.resumeText, { font: await resumeFont(profile), marks: hasResumeEntries(profile) })), tailored: false, ...note };
    }
    return null;
  },
  async getCoverLetterFile(msg, sender) {
    const { url } = msg;
    const [art, profile] = await Promise.all([getJobArtifacts(url), profileForUrl(url, tabOf(msg, sender))]);
    // Written for another profile (the job's was switched since): not attached, like a tailored resume.
    // Autofill then writes a new one when it may; one the user edited stays theirs.
    if (!art.coverLetterPdf || letterForOtherProfile(art, profile)) return null;
    // A letter Chrome's built-in model wrote, about to go into the run's form: hold the job for review.
    if (art.coverLetterMadeBy === "chrome") await holdForLocalAI(sender);
    return {
      name: pdfFileName(profile.firstName, profile.lastName, "Cover_Letter"),
      base64: art.coverLetterPdf,
      text: String(art.coverLetter || "").split("\n").map(stripMarks).join("\n"), // plain text, no formatting marks
      body: letterBody(art.coverLetter), // for a cover letter text box: no header
      ...(art.coverLetterMadeBy === "chrome" ? { madeBy: "chrome" } : {}),
    };
  },

  // ---------- Tracker ----------
  async getTracker() {
    return getTracker();
  },
  async track({ app }) {
    // Moving a job to "Applied" from any UI dates it (unless it has a date), so the streak and tracker
    // dates line up; decided inside the tracker lock. A stage the user sets clears the "Checked by AI"
    // flag. (AI moves and undo skip this handler.)
    // The profile used is recorded once; a later stage change doesn't move it.
    const entry = (await getTracker()).find((a) => jobKey(a.url) === jobKey(app?.url || ""));
    if (app?.url && !app.profileId && !entry?.profileId) app = { ...app, profileId: await resolveProfileId({ url: app.url, job: app }) };
    return upsertApplication(app, { userMove: true, dateApplied: true });
  },
  async untrack({ url }) {
    return removeApplication(url);
  },

  // ---------- Inbox check ----------
  async inboxAccounts() {
    if (!(await chrome.permissions?.contains?.(GMAIL_ORIGINS))) throw new Error("Allow Gmail access first.");
    return findAccounts();
  },
  async inboxSetEnabled({ enabled, account }) {
    const next = await updateSettings((s) => ({ ...s, inboxCheck: !!enabled, inboxAccount: enabled ? account || s.inboxAccount : s.inboxAccount }));
    // The setting is saved now, so a failure past this point is recorded, never thrown: the toggle
    // must keep showing what's stored.
    try {
      if (enabled) {
        await chrome.alarms?.create(INBOX_ALARM, { periodInMinutes: 60 });
        await checkInbox();
      } else {
        await chrome.alarms?.clear(INBOX_ALARM);
      }
    } catch (e) {
      const lastCheck = { at: Date.now(), ok: false, found: 0, moved: 0, error: "Couldn't check your inbox: " + (e?.message || e) };
      await updateInboxState((s) => ({ ...s, lastCheck })).catch(() => {});
    }
    return next;
  },
  async inboxCheckNow() {
    return checkInbox();
  },
  async inboxState() {
    return getInboxState();
  },
  // ---------- Outreach ----------
  // People to write to about a job, kept on its tracker entry (app.contacts). Every change goes
  // through the tracker lock and patches only contacts: the job's stage and its "Checked by AI"
  // record are never touched. OpenApply never sends email (the user sends from Gmail).
  async outreachFind({ url, job }) {
    const [settings, profile] = await Promise.all([getSettings(), getProfile()]);
    let app = await trackedApp(url);
    if (!app) {
      const tracker = await upsertApplication({ url, ...jobNames(job), status: "Saved" });
      app = tracker.find((a) => jobKey(a.url) === jobKey(url)) || null;
      broadcast({ type: "trackerChanged" });
    }
    const saved = (await getJobArtifacts(url)).job || {};
    const full = { ...app, ...saved, ...(job || {}) };
    const school = profile.school || profile.education?.[0]?.school || "";
    const found = await completeJSON({ settings, ...findPeoplePrompt({ job: full, school, want: 5 }), maxTokens: 3000, webSearch: true, maxSearches: 3, effort: "low" });
    return saveFoundPeople(url, found, { school, app });
  },
  // "Add someone you know": one named person, looked up the same way. Without web search (or when
  // nothing turns up) a profile link the user gave stands as the source, on their word.
  async outreachAdd({ url, name, profileUrl = "" }) {
    const app = await trackedApp(url);
    if (!app) throw new Error("Pick one of your tracked jobs.");
    name = String(name || "").trim();
    if (!name) throw new Error("Add the person's name.");
    const settings = await getSettings();
    const saved = (await getJobArtifacts(url)).job || {};
    const ask = lookupPersonPrompt({ job: { ...app, ...saved }, name, profileUrl });
    let found = null;
    try {
      found = await completeJSON({ settings, ...ask, maxTokens: 1500, webSearch: true, maxSearches: 3, effort: "low" });
    } catch (e) {
      if (!profileUrl) throw e;
    }
    const people = peopleOf(found).slice(0, 1);
    const webLink = /^https?:\/\//i.test(profileUrl);
    // Found, but without a page to show for it: the user's own link stands as the source, on their word.
    if (people.length && !/^https?:\/\//i.test(String(people[0].source || "").trim())) {
      if (!webLink) throw new Error(`Couldn't find a page that shows ${name} at ${app.company || "that company"}. Add a link to their profile and try again.`);
      people[0].source = profileUrl;
    }
    if (!people.length) {
      if (!webLink) throw new Error(`Couldn't find ${name} at ${app.company || "that company"}. Add a link to their profile and try again.`);
      people.push({ name, title: "", kind: "other", source: profileUrl, profileUrl });
    } else if (profileUrl) people[0].profileUrl = profileUrl;
    const profile = await getProfile();
    return saveFoundPeople(url, { people, emailPattern: found?.emailPattern }, { school: profile.school || profile.education?.[0]?.school || "", app });
  },
  async outreachDraft({ url, contactId, followUp = false }) {
    const app = await trackedApp(url);
    const contact = app?.contacts?.find((c) => c.id === contactId);
    if (!contact) throw new Error("That person isn't on this job anymore.");
    const [settings, profile] = await Promise.all([getSettings(), profileForUrl(url)]);
    if (!profile.resumeText) throw new Error("Upload your resume in OpenApply first (Documents or Profile).");
    const saved = (await getJobArtifacts(url)).job || {};
    const out = await completeJSON({ settings, ...outreachEmailPrompt({ job: { ...app, ...saved }, profile, contact, followUp }), maxTokens: 2000, effort: "low" });
    const text = { subject: String(out?.subject || "").trim(), body: String(out?.body || "").trim(), ...(madeBy(settings) ? { madeBy: "chrome" } : {}) };
    // A keyed rewrite drops an older draft's built-in label.
    const unlabeled = ({ madeBy: _m, ...d } = {}) => d;
    if (!text.body) throw new Error("The AI didn't write an email. Try Rewrite.");
    return updateContact(url, contactId, (c) => ({ ...c, draft: followUp ? { ...(c.draft || {}), followUp: text } : { ...unlabeled(c.draft), ...text } }));
  },
  // action: "edit" (patch: email, name, title, draft) | "composed" | "emailed" | "followedUp" |
  // "status" (patch.status) | "delete" | "undoReply".
  async outreachUpdate({ url, contactId, action, patch = {} }) {
    const now = Date.now();
    return updateContact(url, contactId, (c) => {
      const { composedAt, ...rest } = c;
      switch (action) {
        case "edit": {
          const next = { ...c };
          for (const k of ["name", "title"]) if (typeof patch[k] === "string") next[k] = patch[k].trim();
          if (typeof patch.email === "string" && patch.email.trim() !== c.email) {
            next.email = patch.email.trim();
            next.emailGuessed = false; // typed by the user
          }
          if (patch.draft) next.draft = { ...(c.draft || {}), ...patch.draft };
          return next;
        }
        case "composed":
          return { ...c, composedAt: now };
        case "emailed":
          return withContactStatus(rest, "Emailed", now);
        case "followedUp":
          return withContactStatus(rest, "Followed up", now);
        case "status":
          if (!STAGES_OUT.includes(patch.status)) throw new Error("Unknown stage.");
          return withContactStatus(c, patch.status, now);
        case "delete":
          return null;
        case "undoReply": {
          const back = undoContactReply(c);
          if (!back) throw new Error("Nothing to undo.");
          return back;
        }
        default:
          throw new Error("Unknown action.");
      }
    });
  },
  async inboxUndo({ url }) {
    // Undone on the entry as it is in storage now, inside the tracker lock.
    const tracker = await applyTrackerChange(url, (app) => undoPatch(app));
    if (!tracker) throw new Error("Nothing to undo.");
    broadcast({ type: "trackerChanged" });
    return tracker;
  },
  async inboxSeen() {
    return updateInboxState((s) => ({ ...s, seenAt: Date.now() }));
  },

  // ---------- Content script lifecycle ----------
  async contentReady({ url }, sender) {
    const tabId = sender.tab?.id;
    // An embedded form (a Greenhouse iframe on the company's site) makes the tab a job page too.
    if (sender.frameId && tabId != null && isSupportedHost(url)) {
      frameBadge(tabId);
      await setJobTab(tabId, true);
    }
    // Only the job the queue is still working on auto-runs (not one already filled or submitted), and
    // only on that job's pages (claimPage). An embedded form is judged by the page it's on.
    const urls = sender.frameId ? [sender.tab?.url, url] : [url, sender.url];
    let inQueue = false;
    let parkedHere = false;
    let strayed = false;
    if (tabId != null) {
      const before = await getQueue();
      const mine = (q) => (q.running && q.tabId === tabId && q.currentIndex >= 0 && q.items[q.currentIndex]?.status === "running" ? q.items[q.currentIndex] : null);
      if (mine(before) || parkedItem(before, sender)) {
        await updateQueue((q) => {
          const current = mine(q);
          const parked = !current && parkedItem(q, sender);
          const item = current || parked;
          if (!item) return;
          if (claimPage(item, urls)) {
            inQueue = !!current;
            parkedHere = !!parked;
            if (current && item.strayed) {
              delete item.strayed;
              delete item.note;
            }
          } else if (current && !sender.frameId) {
            strayed = !item.strayed;
            item.strayed = true;
            item.note = "Autopilot's tab went to another page, so it isn't filling. Go back to the job, or press Skip.";
          }
        });
        if (strayed) broadcast({ type: "queueChanged" });
      }
    }
    // A tab opened with the dashboard's Apply fills too, but never submits ("apply" mode).
    const autoRun = inQueue || (tabId != null && (parkedHere || (await isApplyTab(tabId))) ? "apply" : false);
    return { autoRun };
  },
  // The dashboard's Apply: the tab was just created (at about:blank, so this mark lands before any
  // page asks "should I fill?"), then goes to the job.
  async applyTab({ tabId, url }) {
    if (!isJobUrl(url)) throw new Error("That job link doesn't look right.");
    await markApplyTab(tabId);
    await chrome.tabs.update(tabId, { url });
    ensureInjected(tabId, url);
    return { ok: true };
  },
  // The tracker entry for this job, if any (the side panel's "You already applied" note).
  // The frames of a tab OpenApply runs in (extension pages only), the top page always among them.
  // A frame gone since is in the list too: a message to it just fails.
  async pageFrames({ tabId }) {
    const ids = (await getSessionMap("pageFrames"))[tabId] || [];
    return ids.includes(0) ? ids : [0, ...ids];
  },
  async trackedJob({ url }) {
    return (await getTracker()).find((a) => jobKey(a.url) === jobKey(url)) || null;
  },
  // This tab is the current Autopilot job, still being worked on (running, or stopped for the user).
  // The side panel's Continue then resumes the run instead of filling one step by hand.
  // Asked right before each Next and Submit Autopilot presses (OA.clickInRun), so it's also the last
  // check that the page is the job's. click: that press is about to happen; a page it loads (the next
  // step, the site's thank-you page) is taken as the job's (openUntil).
  async queueRun({ click = false } = {}, sender) {
    const q = await getQueue();
    const item = q.running && isQueueTab(q, sender) && q.items[q.currentIndex];
    const ok = !!item && (item.status === "running" || item.status === "review") && onJobPage(item, [sender?.url, sender?.tab?.url]);
    if (ok && click) await expectPage(sender, OPEN_MS);
    return ok;
  },
  // The run (or a tab left open for the user) is about to move on to another page by itself: Apply
  // leading to the job site, or a sign-in the user is doing (sign: up to 30 minutes). That page is
  // taken as the job's even when its address shows another key.
  async queueExpect({ sign = false } = {}, sender) {
    await expectPage(sender, sign ? SIGN_IN_MS : OPEN_MS);
    return { ok: true };
  },
  // Chrome's built-in model (no key) answered something or wrote the cover letter for this tab's
  // queue job: the run never submits it by itself (content.js asks right before Submit). Recorded on
  // the queue item, so it holds whatever the page's job title turns out to be.
  async queueHold(_msg, sender) {
    return !!runItem(await getQueue(), sender)?.localAI;
  },
  // The user (or Autopilot) clicked Submit in this tab. Kept per tab so a confirmation on another
  // domain, where the form's page can't see its own note, still counts (see watchSubmitRedirect).
  async submitPending({ url, job }, sender) {
    if (sender.tab?.id == null) return { ok: false };
    let host = "";
    try {
      host = new URL(sender.tab.url || "").host.replace(/^www\./, "");
    } catch {}
    await updateSessionMap("pendingSubmits", (m) => (m[sender.tab.id] = { url, job, host, t: Date.now() }));
    return { ok: true };
  },
  async submitted({ url, job }, sender) {
    if (sender.tab?.id != null) await updateSessionMap("pendingSubmits", (m) => delete m[sender.tab.id]);
    const profileId = await resolveProfileId({ url, tabId: sender.tab?.id, job });
    await upsertApplication({ url, ...jobNames(job), status: "Applied", appliedAt: Date.now(), profileId }, { userMove: true });
    let queueChanged = false;
    // A submit for another job in the run's tab (or a tab left open) is tracked, but isn't the queued job's.
    let ours = false;
    const queue = await updateQueue((q) => {
      const item = runItem(q, sender, [url]);
      ours = isCurrent(q, sender, item);
      if (item) {
        item.status = "applied";
        delete item.note;
        queueChanged = true;
      }
      // Submitted by hand while paused: that job is done, so the run goes on.
      if (q.paused && ours) {
        q.paused = false;
        q.running = true;
        queueChanged = true;
      }
    });
    const inQueue = ours && isQueueTab(queue, sender);
    if (inQueue) {
      clearQueueBadge(sender.tab.id);
      setTimeout(() => advanceQueue(), 2500);
    }
    if (queueChanged) broadcast({ type: "queueChanged" }); // once; advanceQueue sends its own
    broadcast({ type: "trackerChanged" });
    // What the "Application sent" pop-up on the page shows. A failure here never fails the submit.
    const celebrate = await submittedSummary(url, job, inQueue).catch(() => null);
    return { ok: true, celebrate };
  },

  // ---------- "Application sent" pop-up actions ----------
  // Closes the tab the application was in. The last tab of a window shows the tracker instead,
  // since closing it would close the whole window.
  // ---------- Passwords (vault.js) ----------
  // A page's content script only ever gets the account for its own site; listing, revealing, and
  // deleting are for OpenApply's own pages (Settings).
  async vaultCreate({ email }, sender) {
    const url = contentUrl(sender);
    if (!url) throw new Error("Passwords are only made for job sites.");
    if (!String(email || "").includes("@")) throw new Error("Add your email to your profile first.");
    const { entry, password } = await createEntry({ url, email });
    return { password, email: entry.email, site: entry.site };
  },
  async vaultFind(_msg, sender) {
    const url = contentUrl(sender);
    return url ? findForSite(url) : null;
  },
  async vaultList(_msg, sender) {
    extensionPageOnly(sender);
    return listEntries();
  },
  async vaultReveal({ id }, sender) {
    extensionPageOnly(sender);
    return revealEntry(id);
  },
  async vaultDelete({ id }, sender) {
    extensionPageOnly(sender);
    await deleteEntry(id);
    return { ok: true };
  },

  async closeSubmittedTab(_msg, sender) {
    const tab = sender.tab;
    if (!tab) return { ok: false };
    const siblings = await chrome.tabs.query({ windowId: tab.windowId });
    if (siblings.length <= 1) await chrome.tabs.update(tab.id, { url: chrome.runtime.getURL("src/app/app.html#tracker") });
    else await chrome.tabs.remove(tab.id);
    return { ok: true };
  },
  // Opens the tracker with this job's details open, and closes the application's tab.
  async openTrackerFor({ url }, sender) {
    await chrome.tabs.create({ url: chrome.runtime.getURL("src/app/app.html#tracker/" + encodeURIComponent(url || "")), active: true, index: sender.tab ? sender.tab.index + 1 : undefined });
    if (sender.tab) await chrome.tabs.remove(sender.tab.id).catch(() => {});
    return { ok: true };
  },
  // Goes to the next job in the same tab.
  async openNextJob({ url }, sender) {
    if (!sender.tab || !isJobUrl(url)) return { ok: false };
    await chrome.tabs.update(sender.tab.id, { url });
    return { ok: true };
  },
  // continuing: an Autopilot run that is moving on to the next step by itself. The job stays
  // "running", so a page load between steps still picks it up; otherwise it waits for the user.
  // fieldsMissing: required fields left empty. summary.missing also lists notes that aren't fields
  // (an AI or cover letter failure), which don't stop a run.
  async filled({ url, job, summary, continuing = false, fieldsMissing }, sender) {
    // Filling never moves a job's stage, so no status is sent (read here, outside the tracker lock, it
    // could undo a move the inbox check made meanwhile); a new one starts as Saved (filledAt marks it
    // as worked on).
    const profileId = await resolveProfileId({ url, tabId: sender.tab?.id, job });
    await keepJobProfile(url, profileId);
    await upsertApplication({ url, ...jobNames(job), filledAt: Date.now(), profileId }, { userMove: true });
    // "Move on when a job needs me": a job left with required fields empty stays in its tab, and the
    // run goes on in a new one. Never one the run goes on with: it may still submit it.
    // A job held for the user because Chrome's built-in model answered (localHold) needs them too.
    const blocked = (fieldsMissing ?? summary?.missing?.length ?? 0) + (summary?.localHold ? 1 : 0);
    const moveOn = !continuing && blocked > 0 && (await getSettings()).queueMoveOn;
    let parked = false;
    const queue = await updateQueue((q) => {
      // Only the job's own pages: Autofill pressed on another job in the run's tab isn't the queued job.
      const item = runItem(q, sender, [url]);
      const current = isCurrent(q, sender, item) && item;
      if (item) {
        item.status = continuing ? "running" : "review";
        item.summary = summary;
        item.title = job?.title || item.title;
        item.company = job?.company || item.company;
        delete item.note;
      }
      if (current && moveOn) parked = park(q, current, sender, "Left open in its own tab. Finish it there.");
    });
    if (isQueueTab(queue, sender)) clearQueueBadge(sender.tab.id);
    if (parked) advanceQueue();
    if (sender.tab && !continuing) await dropApplyTab(sender.tab.id);
    broadcast({ type: "queueChanged" });
    broadcast({ type: "trackerChanged" });
    // The side panel redraws with this result (fills it didn't start: Apply, the shortcut, Autopilot).
    if (sender.tab) broadcast({ type: "fillDone", tabId: sender.tab.id });
    return { ok: true };
  },
  async autoRunError({ error }, sender) {
    if (sender.tab) await dropApplyTab(sender.tab.id);
    const moveOn = (await getSettings()).queueMoveOn;
    let parked = false;
    const queue = await updateQueue((q) => {
      const item = runItem(q, sender);
      const current = isCurrent(q, sender, item) && item;
      if (item) {
        item.status = "error";
        item.error = String(error).slice(0, 300);
        delete item.note;
      }
      if (current && moveOn) parked = park(q, current, sender);
    });
    if (isQueueTab(queue, sender)) clearQueueBadge(sender.tab.id);
    if (parked) advanceQueue();
    broadcast({ type: "queueChanged" });
    return { ok: true };
  },
  // The queue tab is waiting on the user for something OpenApply can't do (a sign-in it couldn't
  // finish). With "move on" on, that job stays in its tab and the run goes on in a new one.
  async queuePark({ note = "" }, sender) {
    if (!(await getSettings()).queueMoveOn) return { parked: false };
    let parked = false;
    await updateQueue((q) => {
      const item = runItem(q, sender);
      const current = isCurrent(q, sender, item) && item;
      if (current) {
        current.status = "review";
        parked = park(q, current, sender, note || "Left open in its own tab. Finish it there.");
      }
    });
    if (parked) {
      setBadge(sender.tab.id, "!");
      advanceQueue();
    }
    broadcast({ type: "queueChanged" });
    return { parked };
  },
  // Autopilot's "Open tab" on a job left open for the user. A closed tab puts the job back in line.
  async queueFocus({ url }) {
    const item = (await getQueue()).items.find((i) => i.url === url && i.parked);
    if (!item) throw new Error("That job isn't open in a tab.");
    try {
      const tab = await chrome.tabs.update(item.parked.tabId, { active: true });
      if (tab?.windowId != null) await chrome.windows?.update?.(tab.windowId, { focused: true })?.catch?.(() => {});
      return { ok: true };
    } catch {
      await updateQueue((q) => {
        const it = q.items.find((i) => i.url === url);
        if (it) {
          it.status = "pending";
          delete it.parked;
          delete it.note;
        }
      });
      broadcast({ type: "queueChanged" });
      throw new Error("That tab was closed, so the job is back in the queue. Start Autopilot to try it again.");
    }
  },
  // The queue tab is waiting on the user ("sign in to continue"). The job stays "running" so it
  // picks up on its own once they're through; the note shows in Autopilot and the side panel, and
  // the toolbar icon gets a "!" on that tab. An empty note clears it.
  async queueNote({ note = "" }, sender) {
    const queue = await updateQueue((q) => {
      const item = runItem(q, sender);
      if (!isCurrent(q, sender, item)) return;
      if (note) item.note = String(note).slice(0, 200);
      else delete item.note;
    });
    if (isQueueTab(queue, sender)) {
      if (note) setBadge(sender.tab.id, "!");
      else clearQueueBadge(sender.tab.id);
      broadcast({ type: "queueChanged" });
    }
    return { ok: true };
  },

  // ---------- Queue ----------
  // Every change goes through updateQueue (one at a time). advanceQueue takes the same lock, so it's
  // only called after a handler's own update has finished.
  async getQueue() {
    return getQueue();
  },
  // urls: plain links; items: [{ url, title, company }] when the dashboard already knows the job.
  // Jobs already applied to (in the tracker) are left out; alreadyApplied counts them.
  // An item may carry profileId (Add best matches: the profile it was scored with), shown on its row
  // until Start sets the run's choice (queueStart), as for any tag not picked by hand.
  async queueSet({ urls = [], items = [] }) {
    const [tracker, profiles] = await Promise.all([getTracker(), getProfiles()]);
    const applied = appliedMatcher(tracker, jobKey);
    const known = (id) => !!id && profiles.list.some((p) => p.id === id);
    let alreadyApplied = 0;
    const queue = await updateQueue((q) => {
      // By job key: the same posting with tracking params, or under both Greenhouse hosts, goes in once.
      const existing = new Set(q.items.map((i) => jobKey(i.url)));
      for (const it of [...urls.map((url) => ({ url })), ...items]) {
        if (!isJobUrl(it.url)) continue;
        const key = jobKey(it.url);
        if (existing.has(key)) continue;
        if (applied(it)) {
          alreadyApplied++;
          continue;
        }
        existing.add(key);
        q.items.push({ url: it.url, title: it.title, company: it.company, status: "pending", ...(known(it.profileId) ? { profileId: it.profileId } : {}) });
      }
    });
    broadcast({ type: "queueChanged" });
    return { ...queue, alreadyApplied };
  },
  // Takes jobs you already applied to out of the queue (the Autopilot page asks on each visit).
  async queuePrune() {
    const applied = appliedMatcher(await getTracker(), jobKey);
    let dropped = 0;
    const queue = await updateQueue((q) => {
      const before = q.items.length;
      dropApplied(q, applied);
      dropped = before - q.items.length;
    });
    if (dropped) broadcast({ type: "queueChanged" }); // the side panel's Autopilot tab redraws on this
    return queue;
  },
  async queueClear() {
    const old = await getQueue();
    const queue = await updateQueue(() => ({ items: [], running: false, currentIndex: -1, tabId: null }));
    clearQueueBadge(old.tabId);
    broadcast({ type: "queueChanged" });
    return queue;
  },
  async queueRemove({ url }) {
    let removedCurrent = false;
    await updateQueue((queue) => {
      const idx = queue.items.findIndex((i) => i.url === url);
      if (idx < 0) return;
      queue.items.splice(idx, 1);
      // Keep currentIndex pointing at the same job. Removing the job being worked on moves to the next one.
      removedCurrent = queue.running && idx === queue.currentIndex;
      if (queue.paused && idx === queue.currentIndex) queue.paused = false; // nothing left to resume
      if (idx <= queue.currentIndex) queue.currentIndex--;
    });
    if (removedCurrent) await advanceQueue();
    broadcast({ type: "queueChanged" });
    return getQueue();
  },
  // tabId: a tab the Start click just made (with its side panel open); the first job loads there.
  // profileChoice: "best" (each job's best-fit profile: the job's own choice, else profileForJob) or a
  // profile's id. It's saved on every pending job, earlier tags included, except one picked by hand
  // for that row (queueSetProfile's profileSet). An id that's gone counts as "best".
  async queueStart({ tabId, profileChoice = "best" } = {}) {
    let started = false;
    const [tracker, profiles, before] = await Promise.all([getTracker(), getProfiles(), getQueue()]);
    const applied = appliedMatcher(tracker, jobKey);
    const known = (id) => !!id && profiles.list.some((p) => p.id === id);
    const arts = await getJobArtifactsMany(before.items.map((i) => i.url));
    const bestFor = (item) => {
      const art = arts[item.url] || {};
      if (known(art.profileId)) return art.profileId;
      return profileForJob({ ...(art.job || {}), title: item.title || art.job?.title || "" }, profiles);
    };
    const queue = await updateQueue((q) => {
      if (q.running || q.paused) return; // a paused run is resumed, never started over
      started = true;
      dropApplied(q, applied);
      // Jobs left mid-run (paused, or the worker restarted) and jobs that hit an error get another try.
      for (const item of q.items) {
        if (item.status === "running" || item.status === "error") {
          item.status = "pending";
          delete item.error;
          delete item.parked;
        }
        delete item.note;
        if (item.status === "pending" && !(item.profileSet && known(item.profileId))) item.profileId = known(profileChoice) ? profileChoice : bestFor(item);
      }
      q.running = true;
      q.currentIndex = -1;
      // A new run gets its own tab: the last run's tab may be one the user is now using for something else.
      q.tabId = Number.isInteger(tabId) ? tabId : null;
    });
    if (!started) return queue.paused ? queue : { ...queue, alreadyRunning: true };
    await advanceQueue();
    return getQueue();
  },
  // One job's profile, picked from Autopilot's list: Start keeps it (profileSet: picked by hand).
  async queueSetProfile({ url, profileId }) {
    const { list } = await getProfiles();
    if (!list.some((p) => p.id === profileId)) throw new Error("That profile was deleted.");
    let found = false;
    const queue = await updateQueue((q) => {
      const item = q.items.find((i) => i.url === url);
      if (!item) return;
      found = true;
      item.profileId = profileId;
      item.profileSet = true;
    });
    if (!found) throw new Error("That job isn't in the queue anymore.");
    broadcast({ type: "queueChanged" });
    return queue;
  },
  // Pause: the job stays where it is, in its tab, with what's filled and anything the user fixed.
  // Resume carries on there (queueResume); Start never starts a paused run over.
  async queueStop() {
    const before = await getQueue();
    const pausedUrl = before.tabId != null ? (await chrome.tabs.get(before.tabId).catch(() => null))?.url || "" : "";
    const queue = await updateQueue((q) => {
      if (!q.running) return;
      q.running = false;
      q.paused = true;
      q.pausedUrl = pausedUrl; // Resume checks the tab is still on this job
      const item = q.items[q.currentIndex];
      if (item) delete item.note;
    });
    // A fill under way (a long skills list, a work history section) stops where it is.
    if (queue.paused && queue.tabId != null) chrome.tabs.sendMessage?.(queue.tabId, { type: "oa:pause" })?.catch?.(() => {});
    clearQueueBadge(queue.tabId);
    broadcast({ type: "queueChanged" });
    return queue;
  },
  // Resume a paused run on the page it stopped on: the tab fills on in place (oa:resume), with no
  // reload. A closed tab opens the job again (nothing to continue); a tab that's left the form keeps
  // the pause and says so.
  async queueResume() {
    const paused = await getQueue();
    if (!paused.paused) return paused;
    const tabAlive = paused.tabId != null && !!(await chrome.tabs.get(paused.tabId).catch(() => null));
    if (!tabAlive) {
      await updateQueue((q) => {
        q.paused = false;
        q.running = true;
        q.tabId = null;
        const item = q.items[q.currentIndex];
        if (item && (item.status === "running" || item.status === "review")) {
          item.status = "pending";
          q.currentIndex--; // advanceQueue takes it again
        }
      });
      await advanceQueue();
      broadcast({ type: "queueChanged" });
      return getQueue();
    }
    // The tab moved on to another job meanwhile: never fill that one as if it were queued.
    const tabUrl = (await chrome.tabs.get(paused.tabId).catch(() => null))?.url;
    if (tabUrl && !sameJob(tabUrl, [paused.items[paused.currentIndex]?.url, paused.pausedUrl])) {
      throw new Error("That tab has moved to another page. Go back to the job's form, then Resume.");
    }
    const setPaused = (on) => updateQueue((q) => {
      q.paused = on;
      q.running = !on;
    });
    await setPaused(false);
    try {
      // A page without OpenApply on it answers nothing (or never hears it): not the job's form.
      if (!(await chrome.tabs.sendMessage(paused.tabId, { type: "oa:resume" }))?.ok) throw new Error("no answer");
    } catch {
      await setPaused(true);
      broadcast({ type: "queueChanged" });
      throw new Error("That tab isn't on the job's form anymore. Go back to it, then Resume.");
    }
    broadcast({ type: "queueChanged" });
    return getQueue();
  },
  // A job clicked in the queue list (one skipped before, say): it becomes the job the run works on,
  // in the run's tab, and the job that was current goes back in line. With no run going, the run
  // starts at it in tabId (the tab the click made, like Start).
  async queueGoTo({ url, tabId }) {
    const before = await getQueue();
    const wasActive = !!(before.running || before.paused);
    let problem = "";
    await updateQueue((q) => {
      const idx = q.items.findIndex((i) => i.url === url);
      if (idx < 0) return void (problem = "That job isn't in the queue anymore.");
      const item = q.items[idx];
      if (item.status === "applied") return void (problem = "You already applied to that one.");
      const current = q.items[q.currentIndex];
      if (wasActive && current && current !== item && (current.status === "running" || current.status === "review")) current.status = "pending";
      item.status = "pending";
      for (const k of ["error", "note", "parked", "summary"]) delete item[k];
      q.currentIndex = idx - 1; // advanceQueue takes it next
      q.running = true;
      q.paused = false;
      if (!wasActive) q.tabId = Number.isInteger(tabId) ? tabId : null;
    });
    if (problem) throw new Error(problem);
    // Whatever was still filling on the page being left stops.
    if (wasActive && before.tabId != null) chrome.tabs.sendMessage?.(before.tabId, { type: "oa:pause" })?.catch?.(() => {});
    await advanceQueue();
    broadcast({ type: "queueChanged" });
    return getQueue();
  },
  // The AI fit score of each queued job that has one, by url (the Autopilot tab's rows).
  async queueScores() {
    const urls = (await getQueue()).items.map((i) => i.url);
    const arts = await getJobArtifactsMany(urls); // one storage read for the whole list
    const out = {};
    for (const url of urls) {
      const score = arts[url]?.match?.score;
      if (score != null) out[url] = score;
    }
    return out;
  },
  async queueNext({ skip }) {
    const queue = await updateQueue((q) => {
      const item = q.items[q.currentIndex];
      if (item && skip && item.status !== "applied") item.status = "skipped";
      if (item) delete item.note;
      // Skip on a paused run moves on: the next job is the run's again.
      if (q.paused) {
        q.paused = false;
        q.running = true;
      }
    });
    clearQueueBadge(queue.tabId);
    await advanceQueue();
    return getQueue();
  },

  // ---------- Generic sites ----------
  // Only OpenApply's own pages may name the tab (the router refuses web pages); one that gets here
  // from a web page anyway only ever reaches its own tab.
  async injectInto({ tabId }, sender) {
    if (!isExtensionPage(sender)) tabId = sender.tab?.id;
    if (tabId == null) throw new Error("No tab to try it on.");
    await chrome.scripting.insertCSS({ target: { tabId, allFrames: true }, files: ["src/content/content.css"] });
    await chrome.scripting.executeScript({ target: { tabId, allFrames: true }, files: CONTENT_FILES });
    return { ok: true };
  },
};

// What a content script (a job site's page) may ask for: the messages src/content/*.js sends, and
// nothing else. The rest (the queue's controls, the tracker, the inbox, Outreach's paid searches,
// injecting into a tab) is only for OpenApply's own pages, so a hostile page can't reach it.
// A new OA.send(...) in a content script needs its type added here.
export const CONTENT_MESSAGES = new Set([
  // content.js: settings, profile, the job, files, AI answers, and reporting back
  "getSettings",
  "getProfile",
  "saveJob",
  "getArtifacts",
  "getResumeFile",
  "getCoverLetterFile",
  "tailor",
  "coverLetter",
  "answerQuestions",
  "queueHold",
  "savedAnswers",
  "rememberAnswers",
  "contentReady",
  "filled",
  "autoRunError",
  "submitPending",
  "submitted",
  // Autopilot, about the content script's own tab only
  "queueRun",
  "queueNote",
  "queuePark",
  "queueExpect",
  // Job-site accounts, for the page's own site only
  "vaultCreate",
  "vaultFind",
  // submitted.js: the "Application sent" pop-up's buttons, on its own tab
  "closeSubmittedTab",
  "openTrackerFor",
  "openNextJob",
]);

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  const handler = handlers[msg?.type];
  if (!handler) return false;
  // Every frame's content script says contentReady once per page: noted for the side panel's Submit.
  if (msg.type === "contentReady" && sender?.tab?.id != null && Number.isInteger(sender.frameId)) notePageFrame(sender.tab.id, sender.frameId).catch(() => {});
  if (!CONTENT_MESSAGES.has(msg.type) && !isExtensionPage(sender)) {
    sendResponse({ ok: false, error: "Not allowed here." });
    return false;
  }
  Promise.resolve(handler(msg, sender))
    .then((data) => {
      sendResponse({ ok: true, data });
      noteForGuide(msg.type, null).catch(() => {});
    })
    .catch((err) => {
      sendResponse({ ok: false, error: err?.message || String(err) });
      noteForGuide(msg.type, err).catch(() => {});
    });
  return true; // async response
});

// The dashboard's reminders: features tried for the first time, and an AI key that's being refused
// (cleared by the next AI request that works). Reads first, so most messages never take the lock.
const AI_HANDLERS = new Set(["tailor", "coverLetter", "matchScore", "answerQuestions", "parseResume", "testKey", "outreachFind", "outreachAdd", "outreachDraft"]);
const FEATURE_OF = { tailor: "tailor", coverLetter: "coverLetter", queueStart: "autopilot" };
const KEY_REFUSED_RE = /HTTP 40[13]\b|invalid.{0,20}(api.?)?key|incorrect api key|api key not valid|authenticat|permission_denied/i;
// Features used before OpenApply kept track (on update): a tailored resume, a cover letter, or a
// queued job anywhere means it's been tried, so the reminders don't suggest it.
export async function backfillGuideUsage() {
  const [arts, queue] = await Promise.all([getAllJobArtifacts(), getQueue()]);
  const list = Object.values(arts);
  const found = {
    tailor: list.some((a) => a?.tailoredText),
    coverLetter: list.some((a) => a?.coverLetter),
    autopilot: !!queue.items?.length,
  };
  await updateGuide((g) => {
    for (const [k, v] of Object.entries(found)) if (v && !g.used[k]) g.used = { ...g.used, [k]: true };
  });
}

async function noteForGuide(type, err) {
  const feature = !err && FEATURE_OF[type];
  const ai = AI_HANDLERS.has(type);
  if (!feature && !ai) return;
  const guide = await getGuide();
  const refused = ai && err && KEY_REFUSED_RE.test(err.message || "");
  const fixed = ai && !err && guide.keyError;
  if (!refused && !fixed && !(feature && !guide.used[feature])) return;
  await updateGuide((g) => {
    if (feature) g.used = { ...g.used, [feature]: true };
    if (refused) g.keyError = { at: Date.now(), message: String(err.message).slice(0, 200) };
    if (fixed) g.keyError = null;
  });
}

// ---------------- Queue runner ----------------

// Moves the run to the next pending job. It holds the queue lock the whole way, so it must not be
// called while that lock is held (handlers finish their own updateQueue first).
function advanceQueue() {
  return withLock("queue", advanceQueueLocked);
}

async function advanceQueueLocked() {
  const write = (queue) => chrome.storage.local.set({ queue }); // already holding the lock
  const queue = await getQueue();
  if (!queue.running) return;
  // Applied to since it was queued (by hand, or in a tab left open): never opened again.
  dropApplied(queue, appliedMatcher(await getTracker(), jobKey));
  let next = queue.currentIndex + 1;
  while (next < queue.items.length && queue.items[next].status !== "pending") next++;
  if (next >= queue.items.length) {
    queue.running = false;
    queue.currentIndex = -1;
    await write(queue);
    broadcast({ type: "queueChanged" });
    return;
  }
  queue.currentIndex = next;
  queue.items[next].status = "running";
  const url = queue.items[next].url;
  // Its pages start with its link; whatever that link redirects to in the next minute is its too.
  queue.items[next].pages = [jobKey(url)];
  queue.items[next].openUntil = Date.now() + OPEN_MS;
  delete queue.items[next].strayed;

  let tabId = queue.tabId;
  let tabAlive = false;
  if (tabId != null) {
    try {
      await chrome.tabs.get(tabId);
      tabAlive = true;
    } catch {}
  }
  if (!tabAlive) {
    // Create the tab first and record its id before navigating, so the content script's
    // "am I in the queue?" check can't race ahead of us.
    const tab = await chrome.tabs.create({ url: "about:blank", active: true });
    tabId = tab.id;
  }
  queue.tabId = tabId;
  await write(queue);
  await chrome.tabs.update(tabId, { url, active: true });
  broadcast({ type: "queueChanged" });

  // Supported ATS pages get content scripts from the manifest. For other sites, inject
  // after load if the user granted broad host permission.
  ensureInjected(tabId, url);
}

async function ensureInjected(tabId, url) {
  if (isSupportedHost(url)) return;
  const has = await chrome.permissions.contains({ origins: ["<all_urls>"] });
  if (!has) return;
  // The tab starts at about:blank, whose own "complete" can arrive first. Wait for the job page.
  const listener = async (id, info, tab) => {
    if (id !== tabId || info.status !== "complete" || !/^https?:/.test(tab?.url || "")) return;
    chrome.tabs.onUpdated.removeListener(listener);
    clearTimeout(giveUp);
    try {
      await handlers.injectInto({ tabId });
    } catch {}
  };
  chrome.tabs.onUpdated.addListener(listener);
  const giveUp = setTimeout(() => chrome.tabs.onUpdated.removeListener(listener), 120000);
}

// True when the manifest's content scripts already run on this URL. Read from the manifest itself
// so it can't drift from the "matches" list. Matched like Chrome does: a "*." host is that domain or
// any subdomain (never a "*" that runs on into the path), and "*" in the path is anything.
let contentMatchers = null;
const escapeRe = (s) => s.replace(/[.+?^${}()|[\]\\]/g, "\\$&");
function matchPattern(pattern) {
  const parts = pattern.match(/^([^:]+):\/\/([^/]*)(\/.*)$/);
  if (!parts) return /^$/; // "<all_urls>" and the like: no job site is recognized by it
  const [, scheme, host, path] = parts;
  const hostRe = host === "*" ? "[^/]+" : host.startsWith("*.") ? "([^/]+\\.)?" + escapeRe(host.slice(2)) : escapeRe(host);
  return new RegExp("^" + escapeRe(scheme) + ":\\/\\/" + hostRe + path.split("*").map(escapeRe).join(".*") + "$");
}
export function isSupportedHost(url) {
  contentMatchers ||= chrome.runtime
    .getManifest()
    .content_scripts.flatMap((c) => c.matches)
    .map(matchPattern);
  return contentMatchers.some((re) => re.test(url));
}

// If the queue tab is closed, stop the run. A paused job loses its page with the tab, so it goes back
// in line and the pause ends (Start opens it again).
chrome.tabs.onRemoved.addListener(async (tabId) => {
  let paused = false;
  await updateQueue((queue) => {
    if (!(queue.running || queue.paused) || queue.tabId !== tabId) return;
    paused = true;
    const wasPaused = queue.paused;
    queue.running = false;
    queue.paused = false;
    const item = queue.items[queue.currentIndex];
    if (item && (item.status === "running" || (wasPaused && item.status === "review"))) item.status = "pending";
    if (item) delete item.note;
  });
  if (paused) broadcast({ type: "queueChanged" });
});

// ---------------- helpers ----------------

// Takes jobs you already applied to (applied(item) from appliedMatcher) out of the queue, except the
// one being worked on now and the run's own results. Keeps currentIndex on the same job.
export function dropApplied(q, applied) {
  for (let i = q.items.length - 1; i >= 0; i--) {
    const it = q.items[i];
    if (i === q.currentIndex || !["pending", "skipped", "error"].includes(it.status) || it.parked || !applied(it)) continue;
    q.items.splice(i, 1);
    if (i < q.currentIndex) q.currentIndex--;
  }
}

// The message came from the tab the running queue is working in.
// A paused run's tab is still the run's (a submit made there counts); queueRun needs it running.
const isQueueTab = (queue, sender) => !!(queue.running || queue.paused) && queue.tabId != null && queue.tabId === sender?.tab?.id;
// The page is the same job as one of refs (its posting, its form, or a later step of the form).
function sameJob(url, refs) {
  return keyMatches(jobKey(url), refs.filter(Boolean).map(jobKey));
}
function keyMatches(key, keys) {
  return keys.some((r) => key === r || key.startsWith(r + "/") || r.startsWith(key + "/"));
}

// The pages an Autopilot job may run on. The run's tab is the run's, but not every page in it is the
// job's: a "similar jobs" link clicked there, or another posting opened in it, must never be filled
// (let alone submitted) as the queued job. Nor may a tab left open for the user fill whatever they
// browse to next in it.
// item.pages: the job keys of the pages this job has been on, its queued link first. item.openUntil:
// until then a page with another key is taken as the job's too, for the moves the run makes itself
// (the link redirecting, Apply leading to the job site, a sign-in coming back to the form). Once such
// a page is taken, the window closes soon after (each hop of a redirect chain gets HOP_MS), so a page
// opened later isn't.
const OPEN_MS = 60000;
const HOP_MS = 15000;
const SIGN_IN_MS = 30 * 60 * 1000;
const MAX_PAGES = 20;
const pagesOf = (item) => (item.pages?.length ? item.pages : [jobKey(item.url)]);
export function onJobPage(item, urls) {
  const keys = pagesOf(item);
  return urls.some((u) => /^https?:/.test(u || "") && keyMatches(jobKey(u), keys));
}
// Inside updateQueue: takes this page as the job's (and remembers it), or says it isn't the job's.
export function claimPage(item, urls, now = Date.now()) {
  const list = urls.filter((u) => /^https?:/.test(u || ""));
  if (!list.length) return false;
  const known = onJobPage(item, list);
  if (!known && !(item.openUntil > now)) return false;
  if (!known) item.openUntil = Math.min(item.openUntil, now + HOP_MS);
  const [first, ...rest] = [...new Set([...pagesOf(item), ...list.map(jobKey)])];
  item.pages = [first, ...rest.slice(-(MAX_PAGES - 1))];
  return true;
}
// The Autopilot job a message from a page is about: the run's current job in its tab, or the job left
// open in that tab, and only while the page is that job's. urls: the page's addresses.
function runItem(q, sender, urls = []) {
  const item = (isQueueTab(q, sender) && q.items[q.currentIndex]) || parkedItem(q, sender);
  return item && onJobPage(item, [...urls, sender?.url, sender?.tab?.url]) ? item : null;
}
const isCurrent = (q, sender, item) => !!item && isQueueTab(q, sender) && item === q.items[q.currentIndex];
// A job left open in its own tab ("move on when a job needs me") that this tab belongs to.
// The queue job in this tab used Chrome's built-in model: hold it for review (queueHold).
async function holdForLocalAI(sender) {
  if (sender?.tab?.id == null) return;
  await updateQueue((q) => {
    const item = runItem(q, sender);
    if (item) item.localAI = true;
  });
}
// queueRun / queueExpect: the page asking is this job's, and it's about to move to another page by
// itself (ms: how long that page may take to load).
async function expectPage(sender, ms) {
  if (sender?.tab?.id == null) return;
  await updateQueue((q) => {
    const item = runItem(q, sender);
    if (item) item.openUntil = Math.max(item.openUntil || 0, Date.now() + ms);
  });
}
const parkedItem = (queue, sender) => (sender?.tab?.id == null ? null : queue.items.find((i) => i.parked?.tabId === sender.tab.id && i.status !== "applied") || null);
// Leaves the current job in its tab and frees the run to open the next job in a new one. Called
// inside updateQueue; the caller runs advanceQueue after.
export function park(q, item, sender, note = "") {
  item.parked = { tabId: sender.tab.id, at: Date.now() };
  if (note) item.note = note;
  q.tabId = null;
  return true;
}

function setBadge(tabId, text) {
  if (tabId == null || !chrome.action?.setBadgeText) return;
  try {
    chrome.action.setBadgeText({ tabId, text }).catch(() => {});
  } catch {}
}
// The toolbar icon's badge for a tab: a green dot on job sites OpenApply works on. The queue's "!"
// (waiting on the user) takes its place while it's up; clearing it puts the dot back.
const JOB_DOT = " ";
async function jobBadge(tabId, url) {
  if (tabId == null || !chrome.action?.setBadgeText) return;
  if (url === undefined) url = (await chrome.tabs.get(tabId).catch(() => null))?.url || "";
  const queue = await getQueue().catch(() => null);
  if (queue?.running && queue.tabId === tabId && queue.items[queue.currentIndex]?.note) return; // "!" stays
  const on = isSupportedHost(url);
  if (on) chrome.action.setBadgeBackgroundColor?.({ tabId, color: "#17804f" })?.catch(() => {});
  setBadge(tabId, on ? JOB_DOT : "");
}
// A job page inside another site (an embedded Greenhouse form) only shows up from its frame.
function frameBadge(tabId) {
  if (tabId == null || !chrome.action?.setBadgeText) return;
  chrome.action.setBadgeBackgroundColor?.({ tabId, color: "#17804f" })?.catch(() => {});
  setBadge(tabId, JOB_DOT);
}
const clearQueueBadge = (tabId) => jobBadge(tabId);

// Only real web links go in the queue ("https://" alone, "javascript:", or a typo would break the run).
function isJobUrl(url) {
  try {
    const u = new URL(url);
    return /^https?:$/.test(u.protocol) && u.hostname.includes(".");
  } catch {
    return false;
  }
}

// The "Application sent" pop-up: the job, its logo, today's count, the streak, and what's next.
// In an Autopilot run the queue opens the next job itself, so there's no "next" or closing.
async function submittedSummary(url, job, inQueue) {
  const [tracker, activity, settings, art] = await Promise.all([getTracker(), getActivity(), getSettings(), getJobArtifacts(url)]);
  const saved = art.job || {};
  const title = job?.title || saved.title || "";
  const company = job?.company || saved.company || "";
  const appliedTimes = tracker.map((a) => a.appliedAt).filter(Boolean);
  const today = dayStr();
  const [logo, next] = await Promise.all([settings.showLogos !== false ? logoData(company, url) : null, inQueue ? null : nextMatch(url, tracker)]);
  return {
    url,
    title,
    company,
    logo,
    today: appliedTimes.filter((t) => dayStr(t) === today).length,
    streak: computeStreak(activity, appliedTimes).streak,
    queue: inQueue,
    next,
  };
}

// The company's icon as a data URL. Fetched here (the manifest allows the icon host) because the
// job site's own security policy usually blocks images from other sites on its page.
async function logoData(company, url) {
  const domain = companyDomain(company, url);
  if (!domain) return null;
  try {
    const res = await fetch(logoUrl(domain), { signal: AbortSignal.timeout(2500) });
    if (!res.ok) return null; // unknown domains get a 404 with a grey placeholder
    const blob = await res.blob();
    if (blob.size < 100) return null;
    return `data:${blob.type || "image/x-icon"};base64,${bytesToBase64(new Uint8Array(await blob.arrayBuffer()))}`;
  } catch {
    return null;
  }
}

// Your top match you haven't saved, applied to, or hidden (the same ranking as Matches), nudged by
// a saved AI fit score so it agrees better with Autopilot's Add best matches. Runs on every submit,
// so it stays cheap: hidden rows and the preference filter go first, job links are only parsed for
// the best candidates by relevance, and the scores of the top few come from one storage read.
// Nothing is fetched.
const NEXT_SCORED = 20; // candidates whose saved fit score counts
const fitBonus = (score) => (score == null ? 0 : (score - 50) / 5); // -10 to +10 next to relevance's 0 to 100
async function nextMatch(currentUrl, tracker) {
  const [cache, hidden, profiles, base] = await Promise.all([readJobsCache(), getHiddenJobs(), getProfiles(), getBase()]);
  const jobs = cache?.jobs || [];
  if (!jobs.length) return null;
  const hiddenIds = new Set(hidden);
  const prefs = prefsList(profiles); // a match for any profile
  const level = historyDegreeLevel(base);
  const ranked = [];
  for (const j of jobs) {
    if (hiddenIds.has(j.id) || !matchesPrefs(j, prefs) || !degreeFits(j, level)) continue;
    ranked.push({ j, r: relevance(j, prefs) });
  }
  ranked.sort((a, b) => b.r - a.r || (b.j.posted || 0) - (a.j.posted || 0));
  const skip = new Set([...tracker.map((a) => jobKey(a.url)), jobKey(currentUrl)]);
  const top = [];
  for (const c of ranked) {
    if (top.length >= NEXT_SCORED) break;
    if (isJobUrl(c.j.url) && !skip.has(jobKey(c.j.url))) top.push(c);
  }
  if (!top.length) return null;
  const arts = await getJobArtifactsMany(top.map((c) => c.j.url)).catch(() => ({}));
  let best = null;
  let bestScore = -Infinity;
  for (const c of top) {
    const s = c.r + fitBonus(arts[c.j.url]?.match?.score);
    if (s > bestScore || (s === bestScore && (c.j.posted || 0) > (best.posted || 0))) {
      best = c.j;
      bestScore = s;
    }
  }
  return best && { url: best.url, title: best.title || "", company: best.company || "" };
}

// Workday's own job endpoint is the source of truth for its postings: the application steps have no
// description, their h1 is the careers site's banner, and the host is only a tenant id ("tmobile").
// Its fields replace what the page gave, which also repairs records saved with the banner as title.
// SmartRecruiters' application form is the same: no description, and no company name on the page.
// Fetched once per job (fromApi), and at most once per worker run when it fails.
const apiTried = new Set();
async function atsPosting(url, saved = {}) {
  const fetcher = /\.myworkday(jobs|site)\.com\//.test(url) ? fetchWorkdayPosting : /^https:\/\/jobs\.smartrecruiters\.com\//.test(url) ? fetchSmartRecruitersPosting : null;
  if (saved.fromApi || !fetcher) return {};
  const key = jobKey(url);
  if (apiTried.has(key)) return {};
  apiTried.add(key);
  try {
    const p = await fetcher(url);
    if (!p?.title) return {};
    const out = { fromApi: true, title: p.title };
    if (p.company) out.company = p.company;
    if (p.location) out.location = p.location;
    if (p.description) out.description = p.description;
    await repairSavedJob(url, out).catch(() => {});
    return out;
  } catch {
    return {};
  }
}

// The tracker row and Autopilot item keep their own copy of the title and company. Ones saved with
// the careers banner ("T-MOBILE CAREERS") get the real ones. Only existing entries: nothing is added.
async function repairSavedJob(url, { title, company }) {
  const key = jobKey(url);
  const patch = (e) => {
    const p = {};
    if (title && e.title !== title) p.title = title;
    if (company && e.company !== company) p.company = company;
    return Object.keys(p).length ? p : null;
  };
  const tracker = await applyTrackerChange(url, patch);
  let queueChanged = false;
  await updateQueue((q) => {
    for (const item of q.items || []) {
      const p = jobKey(item.url) === key && patch(item);
      if (p) {
        Object.assign(item, p);
        queueChanged = true;
      }
    }
  });
  if (tracker) broadcast({ type: "trackerChanged" });
  if (queueChanged) broadcast({ type: "queueChanged" });
}

// A resume PDF read into structured sections by the user's AI provider.
async function readResume(base64, name) {
  const settings = await getSettings();
  // No key: read the text here, and Chrome's built-in model sorts it (it can't take a PDF). A long
  // resume that doesn't fit is sorted in parts.
  if ((await aiBackend(settings)) === "chrome") {
    const text = await pdfText(base64);
    if (!readable(text)) throw new Error(UNREADABLE);
    try {
      return { ...(await completeJSON({ settings, ...parseResumeTextPrompt(text), maxTokens: 16000 })), madeBy: "chrome" };
    } catch (e) {
      if (e.message !== TOO_LONG) throw e;
      const parts = [];
      for (const part of resumeParts(text)) parts.push(await completeJSON({ settings, ...parseResumeTextPrompt(part), maxTokens: 16000 }));
      return { ...mergeParsedParts(parts), madeBy: "chrome" };
    }
  }
  const { system, prompt } = parseResumePrompt();
  return completeJSON({ settings, system, prompt, maxTokens: 16000, files: [{ base64, mime: "application/pdf", name }], effort: "low" });
}

// ---------- Which profile a job uses ----------
// In this order (design: "Which profile a request uses"): the Autopilot item's profile, when the tab
// is the run's tab or the item's parked tab; the job's own choice (artifacts.profileId); the best fit
// for the job's info (profileForJob: what's saved, with what the page sent where nothing is saved); the
// active profile. An id no longer in the list is skipped.
// The queue item is found by tab, not by address: a form's address often isn't the queued posting's.
export async function resolveProfileId({ url, tabId, job, profileId } = {}) {
  const [profiles, art, queue] = await Promise.all([getProfiles(), url ? getJobArtifacts(url) : {}, tabId != null ? getQueue() : null]);
  const known = (id) => !!id && profiles.list.some((p) => p.id === id);
  // A queue item's choice named by the page asking (its row in the side panel): like 1. below.
  if (known(profileId)) return profileId;
  if (queue) {
    const sender = { tab: { id: tabId } };
    const item = (isQueueTab(queue, sender) && queue.items[queue.currentIndex]) || parkedItem(queue, sender);
    if (known(item?.profileId)) return item.profileId;
  }
  if (known(art.profileId)) return art.profileId;
  const info = { ...(art.job || {}) };
  for (const [k, v] of Object.entries(job || {})) if (v && !info[k]) info[k] = v;
  return profileForJob(info, profiles);
}

// The view of the profile a job uses. save: the first tailor, fill, score, letter, or AI answers for a
// job keeps that choice on the job (artifacts.profileId), so a change of preferences later can't move
// Tailor and Autofill onto different profiles. A saved choice is never replaced (one for a deleted
// profile is).
async function profileForUrl(url, tabId, { save = false, job, profileId: chosen } = {}) {
  const profileId = await resolveProfileId({ url, tabId, job, profileId: chosen });
  if (save) await keepJobProfile(url, profileId);
  return getProfile({ profileId });
}
async function keepJobProfile(url, profileId) {
  if (!url) return;
  const [art, { list }] = await Promise.all([getJobArtifacts(url), getProfiles()]);
  if (!list.some((p) => p.id === art.profileId)) await saveJobArtifacts(url, { profileId });
}
// The tab a request is about: a content script's own; one of OpenApply's pages may name it (the side
// panel belongs to one tab).
const tabOf = (msg, sender) => sender?.tab?.id ?? (isExtensionPage(sender) && Number.isInteger(msg?.tabId) ? msg.tabId : undefined);

// ---------- Tailoring helpers ----------
// The tailor handler's work (see its comment): the AI call, the resume, its PDF, saved for the job.
async function tailorJob(url, job, tabId) {
  const [settings, profile] = await Promise.all([getSettings(), profileForUrl(url, tabId, { save: true, job })]);
  if (!profile.resumeText) throw new Error("Upload your resume in OpenApply first (Documents or Profile).");
  job = await mergeJob(url, job);
  const font = await resumeFont(profile);
  const mode = tailorMode(settings, profile);
  let tailoredText;
  let notes;
  let doc = null;
  const extra = {};
  // Resumes kept as entries are tailored as docs, drawn in the profile's template.
  const template = hasStructuredResume(profile) || mode === "cv" ? await templateFor(profile) : null;
  const size = profile.resumeSize ?? null;
  if (mode === "cv") {
    const entries = cvEntries(profile.cv);
    const skills = (profile.cv.skills || []).flatMap((g) => (typeof g === "string" ? [g] : g.items || []));
    const out = await completeJSON({ settings, ...tailorFromCvPrompt({ profile, job, entries, skills }), maxTokens: 8000, effort: "medium" });
    await fontsFor(template);
    const built = cvDoc({ view: profile, cv: profile.cv, ranked: out?.ranked, skills: out?.skills, template });
    if (!built.used.length) throw new Error("The AI's ranking of your CV came back empty, so your base resume is used instead.");
    doc = built.doc;
    notes = noteLines(out?.notes);
    extra.tailoredCvHash = cvHash(profile);
  } else if (hasStructuredResume(profile)) {
    const out = await completeJSON({ settings, ...tailorBulletsPrompt({ profile, job, entries: tailorEntries(profile) }), maxTokens: 6000, effort: "medium" });
    await fontsFor(template);
    doc = lockedDoc(profile, out?.entries, { template, size }).doc;
    notes = noteLines(out?.notes);
  } else {
    const out = await complete({ settings, ...tailorResumePrompt({ profile, job }), maxTokens: 6000, effort: "medium" });
    ({ text: tailoredText, notes } = cleanTailoredResume(out, profile.resumeText));
  }
  const title = await resumeTitle(profile);
  if (doc) tailoredText = docToText(doc);
  const docFont = doc ? fontFor(profile, template) : null;
  if (doc) await fontsFor(template, docFont);
  const pdf = doc ? renderResume(doc, { template, size, fit: size == null, title, font: docFont }).bytes : resumeToPdf(tailoredText, { title, font, marks: false });
  return saveJobArtifacts(url, {
    tailoredText,
    tailoredDoc: doc,
    tailoredMarks: !!doc,
    tailoredTemplate: template,
    tailoredSize: doc ? size : null,
    tailoredNotes: notes,
    tailoredPdf: bytesToBase64(pdf),
    tailoredFont: font,
    tailoredFrom: resumeHash(profile),
    tailoredBody: resumeBodyHash(profile),
    tailoredMode: mode,
    tailoredProfileId: profile.profileId || null,
    tailoredCvHash: extra.tailoredCvHash || null,
    tailoredEdited: false,
    tailoredMadeBy: madeBy(settings),
  });
}
// A tailored resume that no longer fits how it would be made now: made the other way (the CV setting
// changed since), from a CV that changed, or with another profile than the job's now. (The resume
// mode's body check is in getArtifacts.)
function tailoredOutdated(art, profile, settings) {
  const made = art.tailoredMode || "resume";
  if (made !== tailorMode(settings, profile) || (made === "cv" && art.tailoredCvHash !== cvHash(profile))) return true;
  return !!art.tailoredProfileId && !!profile.profileId && art.tailoredProfileId !== profile.profileId;
}
// A cover letter written with another profile than the job's now. Letters from before profiles were
// recorded (no coverLetterProfileId) aren't. evenEdited: count a hand-edited one too (for the outdated
// flag; it's still attached).
function letterForOtherProfile(art, profile, { evenEdited = false } = {}) {
  if (!art.coverLetter && !art.coverLetterPdf) return false;
  if (art.coverLetterEdited && !evenEdited) return false;
  return !!art.coverLetterProfileId && !!profile.profileId && art.coverLetterProfileId !== profile.profileId;
}
const hasCv = (profile) => !!(profile.cv && (profile.cv.experience?.length || profile.cv.projects?.length || profile.cv.other?.length));
// Which way a resume is tailored now: from the CV when the setting is on and there is one.
const tailorMode = (settings, profile) => (settings.tailorFromCv && hasCv(profile) ? "cv" : "resume");
// What made an AI result that just came back: "chrome" without a key (complete() used Chrome's
// built-in model; without it the call would have failed), else null. Shown as the "less accurate" note.
const madeBy = (settings) => (settings.keys?.[settings.provider] ? null : "chrome");
const noteLines = (notes) => (Array.isArray(notes) ? notes.map((n) => String(n || "").trim()).filter(Boolean).map((n) => "- " + n.replace(/^[-•]\s*/, "")).join("\n") : "");

// ---------- Outreach helpers ----------
const trackedApp = async (url) => (await getTracker()).find((a) => jobKey(a.url) === jobKey(url)) || null;
const PEOPLE_KINDS = new Set(["recruiter", "hiring-manager", "team", "alum"]);
const peopleOf = (found) => (Array.isArray(found?.people) ? found.people : Array.isArray(found) ? found : []).filter((p) => p && typeof p === "object");

// Search results onto the job's contacts: a guessed address (marked as a guess) for anyone the
// pages didn't give one for, people without a source dropped (mergeFound), at most 5 per search.
// app: the job's tracker entry when the caller has just read it (its company and link only).
async function saveFoundPeople(url, found, { school = "", app } = {}) {
  if (app === undefined) app = await trackedApp(url);
  const domain = companyDomain(app?.company || "", app?.url || url);
  const pattern = typeof found?.emailPattern === "string" ? found.emailPattern : "";
  const people = peopleOf(found).slice(0, 5).map((p) => {
    const email = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(p.email || "").trim()) ? String(p.email).trim() : "";
    return {
      name: String(p.name || "").trim(),
      title: String(p.title || "").trim(),
      // "alum" only means something next to the user's own school; without one it can't be claimed.
      kind: PEOPLE_KINDS.has(p.kind) && (p.kind !== "alum" || school) ? p.kind : "other",
      source: String(p.source || "").trim(),
      sourceNote: String(p.sourceNote || "").slice(0, 600),
      profileUrl: p.profileUrl || "",
      email: email || guessEmail(p.name, domain, pattern || "first.last"),
      emailGuessed: !email,
    };
  });
  const now = Date.now();
  const tracker = await applyTrackerChange(url, (a) => ({ contacts: mergeFound(a.contacts || [], people, now) }));
  broadcast({ type: "trackerChanged" });
  return (tracker || (await getTracker())).find((a) => jobKey(a.url) === jobKey(url));
}

// One contact changed (fn returns the new contact, or null to remove it). Returns the job's entry.
async function updateContact(url, contactId, fn) {
  let missing = false;
  const tracker = await applyTrackerChange(url, (a) => {
    const i = (a.contacts || []).findIndex((c) => c.id === contactId);
    if (i < 0) return (missing = true), null;
    const next = fn(a.contacts[i]);
    const contacts = [...a.contacts];
    if (next) contacts[i] = next;
    else contacts.splice(i, 1);
    return { contacts };
  });
  if (missing || !tracker) throw new Error("That person isn't on this job anymore.");
  broadcast({ type: "trackerChanged" });
  return tracker.find((a) => jobKey(a.url) === jobKey(url));
}

async function mergeJob(url, job) {
  const saved = (await getJobArtifacts(url)).job || {};
  const merged = { ...saved };
  for (const [k, v] of Object.entries(job || {})) {
    if (v && (!merged[k] || (k === "description" && v.length > (merged[k] || "").length))) merged[k] = v;
  }
  Object.assign(merged, await atsPosting(url, merged));
  // Every page load and side panel look asks: only new info is written (the record holds the PDFs).
  if (JSON.stringify(merged) !== JSON.stringify(saved)) await saveJobArtifacts(url, { job: merged });
  return merged;
}

// A job's title and company for a tracker entry, only the ones known: an empty one would replace a
// name the entry already has.
function jobNames(job) {
  const out = {};
  if (job?.title) out.title = job.title;
  if (job?.company) out.company = job.company;
  return out;
}

const OWN_PDF_NOTE = "Your resume uses characters our PDF fonts can't draw, so we'll keep uploading your own PDF.";
const unrenderableProfile = (view) => !!(unrenderableChars([view.firstName, view.lastName].filter(Boolean).join(" ")) || unrenderableChars(view.resumeText) > 5);

// The bundled fonts (CMU Serif for Jake's), read once per worker start, only when a template needs them.
const fontsReady = () => loadBundledFonts((p) => fetch(chrome.runtime.getURL(p)).then((r) => r.arrayBuffer()).then((b) => new Uint8Array(b)));
const fontsFor = async (template, font = null) => {
  if ((font || resumeTemplate(template).look.font) === "cmu") await fontsReady();
};
// The profile's font when the template offers it, else the template's own.
const fontFor = (view, template) => {
  const { look } = resumeTemplate(template);
  return view.resumeFont && look.fonts.includes(view.resumeFont) ? view.resumeFont : look.font;
};
// A doc read from text written before formatting existed: its words stay literal.
function literalDoc(doc) {
  const esc = (xs) => (xs || []).map(escapeMarks);
  return {
    ...doc,
    summary: escapeMarks(doc.summary || ""),
    sections: doc.sections.map((s) => ({
      ...s,
      ...(s.entries ? { entries: s.entries.map((e) => ({ ...e, bullets: esc(e.bullets) })) } : {}),
      ...(s.items && s.bulleted ? { items: esc(s.items) } : {}),
    })),
  };
}
const RENDER_VERSION = 2; // bump when a template's drawing changes, so built PDFs are redrawn

async function sha1(text) {
  const d = await crypto.subtle.digest("SHA-1", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(d), (b) => b.toString(16).padStart(2, "0")).join("");
}

// A profile with no template yet (from before templates) gets the one matching its uploaded
// resume's font, saved so it doesn't change when another resume is uploaded later.
async function templateFor(view) {
  if (view.template) return view.template;
  const template = defaultTemplateFor(await resumeFont(view));
  await updateProfile((v) => ({ ...v, template: v.template || template }), { profileId: view.profileId }).catch(() => {});
  return template;
}

/**
 * The profile's resume drawn from its entries in its template: { base64, pages, hash }, cached in
 * IndexedDB under the profile until what it's drawn from changes. null for a resume kept only as
 * pasted text (no entries) and for a profile that uploads its own PDF.
 */
// Entries to build a resume from (skills alone are not a resume: that PDF was never read).
const hasResumeEntries = (v) => ["education", "experience", "projects", "other"].some((k) => v[k]?.length);

// A profile for a job site: bullets, items and the summary as plain text (formatting is for PDFs).
function plainView(view) {
  const out = { ...view };
  for (const k of ["education", "experience", "projects"]) if (Array.isArray(out[k])) out[k] = out[k].map((e) => ({ ...e, bullets: (e.bullets || []).map(stripMarks) }));
  if (Array.isArray(out.other)) out.other = out.other.map((s) => ({ ...s, items: (s.items || []).map(stripMarks) }));
  if (out.summary) out.summary = stripMarks(out.summary);
  if (out.resumeText && hasResumeEntries(view)) out.resumeText = out.resumeText.split("\n").map(stripMarks).join("\n");
  return out;
}

export async function builtResume(view) {
  if (view.ownPdf || !hasResumeEntries(view)) return null;
  const template = await templateFor(view);
  const doc = resumeDoc(view);
  const font = fontFor(view, template);
  const hash = await sha1(JSON.stringify([RENDER_VERSION, doc, template, font, view.resumeSize ?? "fit"]));
  const key = "profile:" + view.profileId;
  const cached = await getBuiltPdf(key).catch(() => null);
  if (cached?.hash === hash) return cached;
  await fontsFor(template, font);
  const out = renderResume(doc, { template, font, size: view.resumeSize ?? null, fit: view.resumeSize == null, title: await resumeTitle(view) });
  const built = { hash, base64: bytesToBase64(out.bytes), pages: out.pages };
  await putBuiltPdf(key, built).catch(() => {});
  return built;
}

// The font family of the user's uploaded resume, so the PDFs OpenApply makes match it.
// Cached for the current default resume (detection inflates the PDF's object streams): in memory,
// and in storage ("resumeFont": { family, sig }) since the service worker's memory goes after every
// idle spell. sig is fontSignature(base64), so a new resume is detected again.
let fontCache = { base64: null, family: "helvetica" };
export async function resumeFont(profile) {
  const base64 = profile.resumePdf?.base64;
  if (!base64) return "helvetica";
  if (fontCache.base64 === base64) return fontCache.family;
  const sig = fontSignature(base64);
  const { resumeFont: saved } = await chrome.storage.local.get("resumeFont");
  let family = saved?.sig === sig ? saved.family : null;
  if (!family) {
    family = (await detectResumeFont(base64)).family;
    await chrome.storage.local.set({ resumeFont: { family, sig } }).catch(() => {});
  }
  fontCache = { base64, family };
  return family;
}

// The web page a content script is running on (its frame's URL), or "" for anything else.
export function contentUrl(sender = {}) {
  const url = sender.url || sender.tab?.url || "";
  return sender.tab && /^https:\/\//.test(url) ? url : "";
}
// url is https and on the same origin as page (a content script's own address).
function sameSite(url, page) {
  try {
    return !!page && /^https:\/\//.test(url) && new URL(url).origin === new URL(page).origin;
  } catch {
    return false;
  }
}
// The message comes from one of OpenApply's own pages (the dashboard, side panel), not a web page.
const isExtensionPage = (sender = {}) => String(sender.url || "").startsWith(chrome.runtime.getURL("")) || (!sender.tab && !sender.url);
// Throws unless the message comes from one of OpenApply's own pages (the dashboard, side panel).
export function extensionPageOnly(sender = {}) {
  const origin = chrome.runtime.getURL("");
  if (!String(sender.url || "").startsWith(origin)) throw new Error("Not allowed here.");
}

// A letter's PDF (base64) in its template's look: the template's font, or the resume's.
async function letterPdf(text, profile, template) {
  return bytesToBase64(letterToPdf(text, { font: await resumeFont(profile), template, skills: sidebarSkills(profile) }));
}

async function resumeTitle(profile) {
  profile = profile || (await getProfile());
  return `${profile.firstName} ${profile.lastName} Resume`.trim();
}

function broadcast(msg) {
  chrome.runtime.sendMessage(msg).catch(() => {});
}

export { jobKey };
