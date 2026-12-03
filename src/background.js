import {
  getSettings,
  saveSettings,
  getProfile,
  saveProfile,
  getJobArtifacts,
  saveJobArtifacts,
  getTracker,
  upsertApplication,
  removeApplication,
  getQueue,
  saveQueue,
  jobKey,
} from "./lib/storage.js";
import { completeJSON, complete } from "./lib/llm.js";
import { tailorResumePrompt, coverLetterPrompt, answerQuestionsPrompt, matchScorePrompt, parseResumePrompt } from "./lib/prompts.js";
import { resumeToPdf, letterToPdf, bytesToBase64, pdfFileName } from "./lib/pdf.js";
import { resumeHash } from "./lib/fit.js";
import { cleanTailoredResume } from "./lib/resume.js";
import { findAnswer, mergeAnswers, withoutSensitive } from "./lib/answers.js";

const fitInFlight = new Map(); // jobKey -> Promise of the AI fit score being computed

const CONTENT_FILES = [
  "src/content/core.js",
  "src/content/sections.js",
  "src/content/adapters/greenhouse.js",
  "src/content/adapters/lever.js",
  "src/content/adapters/ashby.js",
  "src/content/adapters/workday.js",
  "src/content/adapters/generic.js",
  "src/content/content.js",
];

chrome.runtime.onInstalled.addListener(async (details) => {
  await chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});
  if (details.reason === "install") chrome.tabs.create({ url: chrome.runtime.getURL("src/app/app.html#home") });
  removeSensitiveAnswers();
});
chrome.runtime.onStartup.addListener(() => {
  chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});
  removeSensitiveAnswers();
});

// Common questions learned before passwords were filtered out (e.g. Workday's account step) are deleted.
async function removeSensitiveAnswers() {
  const profile = await getProfile();
  const kept = withoutSensitive(profile.answers || []);
  if (kept.length !== (profile.answers || []).length) await saveProfile({ ...profile, answers: kept });
}

// ---------------- Message router ----------------

const handlers = {
  async getSettings() {
    return getSettings();
  },
  async saveSettings({ settings }) {
    await saveSettings(settings);
    return { ok: true };
  },
  async getProfile() {
    return getProfile();
  },
  async saveProfile({ profile }) {
    await saveProfile(profile);
    return { ok: true };
  },
  async testKey() {
    const settings = await getSettings();
    const text = (await complete({ settings, system: "Reply with exactly: ok", prompt: "ping", maxTokens: 50 })).trim();
    // An empty answer isn't a working setup: autofill and tailoring would come back empty too.
    if (!text) throw new Error(`Your key connected, but ${settings.models?.[settings.provider]} returned an empty answer. Check the model name in Settings.`);
    return { ok: true, reply: text.slice(0, 50) };
  },

  // Reads an uploaded resume PDF with the user's AI provider and returns structured sections.
  async parseResume({ base64, name }) {
    const settings = await getSettings();
    const { system, prompt } = parseResumePrompt();
    return completeJSON({ settings, system, prompt, maxTokens: 8000, files: [{ base64, mime: "application/pdf", name }] });
  },

  // Job info is saved on the job page so the apply page (often a different URL) can reuse it.
  async saveJob({ url, job }) {
    const current = await getJobArtifacts(url);
    const merged = { ...(current.job || {}) };
    for (const [k, v] of Object.entries(job || {})) {
      if (v && (!merged[k] || (k === "description" && v.length > (merged[k] || "").length))) merged[k] = v;
    }
    await saveJobArtifacts(url, { job: merged });
    return merged;
  },
  async getJob({ url }) {
    return (await getJobArtifacts(url)).job || null;
  },
  async getArtifacts({ url }) {
    return getJobArtifacts(url);
  },
  async saveArtifacts({ url, patch }) {
    if (patch.tailoredText !== undefined) {
      patch.tailoredPdf = bytesToBase64(resumeToPdf(patch.tailoredText, { title: await resumeTitle() }));
    }
    if (patch.coverLetter !== undefined) {
      patch.coverLetterPdf = bytesToBase64(letterToPdf(patch.coverLetter));
    }
    return saveJobArtifacts(url, patch);
  },

  async tailor({ url, job }) {
    const [settings, profile] = await Promise.all([getSettings(), getProfile()]);
    if (!profile.resumeText) throw new Error("Upload your resume in OpenApply first (Documents or Profile).");
    job = await mergeJob(url, job);
    const { system, prompt } = tailorResumePrompt({ profile, job });
    const out = await complete({ settings, system, prompt, maxTokens: 4000 });
    const { text: tailoredText, notes } = cleanTailoredResume(out, profile.resumeText);
    const pdf = resumeToPdf(tailoredText, { title: await resumeTitle(profile) });
    return saveJobArtifacts(url, {
      tailoredText,
      tailoredNotes: notes,
      tailoredPdf: bytesToBase64(pdf),
    });
  },

  async coverLetter({ url, job }) {
    const [settings, profile] = await Promise.all([getSettings(), getProfile()]);
    job = await mergeJob(url, job);
    const art = await getJobArtifacts(url);
    const { system, prompt } = coverLetterPrompt({ profile, job, resumeText: art.tailoredText });
    const text = (await complete({ settings, system, prompt, maxTokens: 1500 })).trim();
    return saveJobArtifacts(url, { coverLetter: text, coverLetterPdf: bytesToBase64(letterToPdf(text)) });
  },

  // AI fit score. Runs automatically when a job is opened, so: one call per job (cached until the
  // resume changes), concurrent requests for the same job share one call, and it uses the fast model.
  async matchScore({ url, job, force = false }) {
    const key = jobKey(url);
    if (!force && fitInFlight.has(key)) return fitInFlight.get(key);
    const run = (async () => {
      const [settings, profile, art] = await Promise.all([getSettings(), getProfile(), getJobArtifacts(url)]);
      const hash = resumeHash(profile);
      if (!force && art.match?.score != null && art.match.resumeHash === hash) return art.match;
      job = await mergeJob(url, job);
      const { system, prompt } = matchScorePrompt({ profile, job });
      const raw = await completeJSON({ settings, system, prompt, maxTokens: 400, fast: true });
      // Models sometimes return a single string instead of a list; never slice a string into characters.
      const list = (x) => (Array.isArray(x) ? x : x ? [x] : []).map(String).filter((s) => s.trim()).slice(0, 3);
      const match = {
        score: Math.max(0, Math.min(100, Math.round(Number(raw.score)))),
        verdict: ["apply", "stretch", "skip"].includes(raw.verdict) ? raw.verdict : undefined,
        strengths: list(raw.strengths),
        gaps: list(raw.gaps),
        source: "ai",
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

  async answerQuestions({ url, job, questions }) {
    const [settings, profile] = await Promise.all([getSettings(), getProfile()]);
    if (!questions?.length) return { answers: [] };
    job = await mergeJob(url, job);
    const art = await getJobArtifacts(url);
    const { system, prompt } = answerQuestionsPrompt({ profile, job, questions, resumeText: art.tailoredText });
    const res = await completeJSON({ settings, system, prompt, maxTokens: 4000 });
    return { answers: Array.isArray(res.answers) ? res.answers : [] };
  },

  // Common questions: the user's saved answer for each form question, by field id.
  async savedAnswers({ questions = [] }) {
    const { answers = [] } = await getProfile();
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
    const profile = await getProfile();
    await saveProfile({ ...profile, answers: mergeAnswers(profile.answers || [], answers) });
    return { ok: true };
  },

  // Files the content script uploads into <input type=file>.
  async getResumeFile({ url }) {
    const [art, profile] = await Promise.all([getJobArtifacts(url), getProfile()]);
    const name = pdfFileName(profile.firstName, profile.lastName, "Resume");
    if (art.tailoredPdf) return { name, base64: art.tailoredPdf, tailored: true };
    if (profile.resumePdf?.base64) return { name: pdfFileName(profile.resumePdf.name), base64: profile.resumePdf.base64, tailored: false };
    if (profile.resumeText) {
      return { name, base64: bytesToBase64(resumeToPdf(profile.resumeText)), tailored: false };
    }
    return null;
  },
  async getCoverLetterFile({ url }) {
    const [art, profile] = await Promise.all([getJobArtifacts(url), getProfile()]);
    if (!art.coverLetterPdf) return null;
    return {
      name: pdfFileName(profile.firstName, profile.lastName, "Cover_Letter"),
      base64: art.coverLetterPdf,
      text: art.coverLetter,
    };
  },

  // ---------- Tracker ----------
  async getTracker() {
    return getTracker();
  },
  async track({ app }) {
    // Moving a job to "Applied" from any UI dates it, so the streak and tracker dates line up.
    if (app.status === "Applied" && !app.appliedAt) {
      const existing = (await getTracker()).find((a) => jobKey(a.url) === jobKey(app.url));
      if (!existing?.appliedAt) app = { ...app, appliedAt: Date.now() };
    }
    return upsertApplication(app);
  },
  async untrack({ url }) {
    return removeApplication(url);
  },

  // ---------- Content script lifecycle ----------
  async contentReady({ url }, sender) {
    const queue = await getQueue();
    const tabId = sender.tab?.id;
    // Only the job the queue is still working on auto-runs (not one already filled or submitted).
    const inQueue = queue.running && queue.tabId === tabId && queue.currentIndex >= 0 && queue.items[queue.currentIndex]?.status === "running";
    return { autoRun: inQueue, settings: await getSettings() };
  },
  async submitted({ url, job }, sender) {
    await upsertApplication({ url, title: job?.title, company: job?.company, status: "Applied", appliedAt: Date.now() });
    const queue = await getQueue();
    if (queue.running && queue.tabId === sender.tab?.id) {
      const item = queue.items[queue.currentIndex];
      if (item) item.status = "applied";
      await saveQueue(queue);
      setTimeout(() => advanceQueue(), 2500);
    }
    broadcast({ type: "trackerChanged" });
    return { ok: true };
  },
  async filled({ url, job, summary }, sender) {
    const existing = (await getTracker()).find((a) => jobKey(a.url) === jobKey(url));
    // Filling never moves a job's stage; a new one starts as Saved (filledAt marks it as worked on).
    const status = existing?.status || "Saved";
    await upsertApplication({ url, title: job?.title, company: job?.company, status, filledAt: Date.now() });
    const queue = await getQueue();
    if (queue.running && queue.tabId === sender.tab?.id) {
      const item = queue.items[queue.currentIndex];
      if (item) {
        item.status = "review";
        item.summary = summary;
        item.title = job?.title || item.title;
        item.company = job?.company || item.company;
      }
      await saveQueue(queue);
    }
    broadcast({ type: "queueChanged" });
    broadcast({ type: "trackerChanged" });
    return { ok: true };
  },
  async autoRunError({ error }, sender) {
    const queue = await getQueue();
    if (queue.running && queue.tabId === sender.tab?.id) {
      const item = queue.items[queue.currentIndex];
      if (item) {
        item.status = "error";
        item.error = String(error).slice(0, 300);
      }
      await saveQueue(queue);
      broadcast({ type: "queueChanged" });
    }
    return { ok: true };
  },

  // ---------- Queue ----------
  async getQueue() {
    return getQueue();
  },
  // urls: plain links; items: [{ url, title, company }] when the dashboard already knows the job.
  async queueSet({ urls = [], items = [] }) {
    const queue = await getQueue();
    const existing = new Set(queue.items.map((i) => i.url));
    for (const it of [...urls.map((url) => ({ url })), ...items]) {
      if (!isJobUrl(it.url) || existing.has(it.url)) continue;
      existing.add(it.url);
      queue.items.push({ url: it.url, title: it.title, company: it.company, status: "pending" });
    }
    await saveQueue(queue);
    broadcast({ type: "queueChanged" });
    return queue;
  },
  async queueClear() {
    const queue = { items: [], running: false, currentIndex: -1, tabId: null };
    await saveQueue(queue);
    broadcast({ type: "queueChanged" });
    return queue;
  },
  async queueRemove({ url }) {
    const queue = await getQueue();
    const idx = queue.items.findIndex((i) => i.url === url);
    if (idx < 0) return queue;
    queue.items.splice(idx, 1);
    // Keep currentIndex pointing at the same job. Removing the job being worked on moves to the next one.
    const removedCurrent = queue.running && idx === queue.currentIndex;
    if (idx <= queue.currentIndex) queue.currentIndex--;
    await saveQueue(queue);
    if (removedCurrent) await advanceQueue();
    broadcast({ type: "queueChanged" });
    return getQueue();
  },
  async queueStart() {
    const queue = await getQueue();
    if (queue.running) return queue;
    // Jobs left mid-run (paused, or the worker restarted) and jobs that hit an error get another try.
    for (const item of queue.items) {
      if (item.status === "running" || item.status === "error") {
        item.status = "pending";
        delete item.error;
      }
    }
    queue.running = true;
    queue.currentIndex = -1;
    // A new run gets its own tab: the last run's tab may be one the user is now using for something else.
    queue.tabId = null;
    await saveQueue(queue);
    await advanceQueue();
    return getQueue();
  },
  async queueStop() {
    const queue = await getQueue();
    queue.running = false;
    const item = queue.items[queue.currentIndex];
    if (item?.status === "running") item.status = "pending"; // picked up again on the next Start
    await saveQueue(queue);
    broadcast({ type: "queueChanged" });
    return queue;
  },
  async queueNext({ skip }) {
    const queue = await getQueue();
    const item = queue.items[queue.currentIndex];
    if (item && skip && item.status !== "applied") item.status = "skipped";
    await saveQueue(queue);
    await advanceQueue();
    return getQueue();
  },

  // ---------- Generic sites ----------
  async injectInto({ tabId }) {
    await chrome.scripting.insertCSS({ target: { tabId, allFrames: true }, files: ["src/content/content.css"] });
    await chrome.scripting.executeScript({ target: { tabId, allFrames: true }, files: CONTENT_FILES });
    return { ok: true };
  },
};

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  const handler = handlers[msg?.type];
  if (!handler) return false;
  Promise.resolve(handler(msg, sender))
    .then((data) => sendResponse({ ok: true, data }))
    .catch((err) => sendResponse({ ok: false, error: err?.message || String(err) }));
  return true; // async response
});

// ---------------- Queue runner ----------------

async function advanceQueue() {
  const queue = await getQueue();
  if (!queue.running) return;
  let next = queue.currentIndex + 1;
  while (next < queue.items.length && queue.items[next].status !== "pending") next++;
  if (next >= queue.items.length) {
    queue.running = false;
    queue.currentIndex = -1;
    await saveQueue(queue);
    broadcast({ type: "queueChanged" });
    return;
  }
  queue.currentIndex = next;
  queue.items[next].status = "running";
  const url = queue.items[next].url;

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
  await saveQueue(queue);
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
// so it can't drift from the "matches" list.
let contentMatchers = null;
function isSupportedHost(url) {
  contentMatchers ||= chrome.runtime
    .getManifest()
    .content_scripts.flatMap((c) => c.matches)
    .map((m) => new RegExp("^" + m.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*") + "$"));
  return contentMatchers.some((re) => re.test(url));
}

// If the queue tab is closed, pause the queue.
chrome.tabs.onRemoved.addListener(async (tabId) => {
  const queue = await getQueue();
  if (queue.running && queue.tabId === tabId) {
    queue.running = false;
    const item = queue.items[queue.currentIndex];
    if (item && item.status === "running") item.status = "pending";
    await saveQueue(queue);
    broadcast({ type: "queueChanged" });
  }
});

// ---------------- helpers ----------------

// Only real web links go in the queue ("https://" alone, "javascript:", or a typo would break the run).
function isJobUrl(url) {
  try {
    const u = new URL(url);
    return /^https?:$/.test(u.protocol) && u.hostname.includes(".");
  } catch {
    return false;
  }
}

async function mergeJob(url, job) {
  const saved = (await getJobArtifacts(url)).job || {};
  const merged = { ...saved };
  for (const [k, v] of Object.entries(job || {})) {
    if (v && (!merged[k] || (k === "description" && v.length > (merged[k] || "").length))) merged[k] = v;
  }
  if (Object.keys(merged).length) await saveJobArtifacts(url, { job: merged });
  return merged;
}

async function resumeTitle(profile) {
  profile = profile || (await getProfile());
  return `${profile.firstName} ${profile.lastName} Resume`.trim();
}

function broadcast(msg) {
  chrome.runtime.sendMessage(msg).catch(() => {});
}

export { jobKey };
