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
import { resumeToPdf, letterToPdf, bytesToBase64 } from "./lib/pdf.js";
import { resumeHash } from "./lib/fit.js";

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
});
chrome.runtime.onStartup.addListener(() => {
  chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});
});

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
    const text = await complete({ settings, system: "Reply with exactly: ok", prompt: "ping", maxTokens: 20 });
    return { ok: true, reply: text.trim().slice(0, 50) };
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
    const [resumePart, notesPart = ""] = out.split("=== NOTES ===");
    const tailoredText = resumePart.trim();
    const pdf = resumeToPdf(tailoredText, { title: await resumeTitle(profile) });
    return saveJobArtifacts(url, {
      tailoredText,
      tailoredNotes: notesPart.trim(),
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
      const match = {
        score: Math.max(0, Math.min(100, Math.round(Number(raw.score)))),
        verdict: raw.verdict,
        strengths: (raw.strengths || []).slice(0, 3),
        gaps: (raw.gaps || []).slice(0, 3),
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

  // Files the content script uploads into <input type=file>.
  async getResumeFile({ url }) {
    const [art, profile] = await Promise.all([getJobArtifacts(url), getProfile()]);
    const name = `${fileSafe(profile.firstName)}_${fileSafe(profile.lastName)}_Resume.pdf`.replace(/^_+/, "");
    if (art.tailoredPdf) return { name: name || "Resume.pdf", base64: art.tailoredPdf, tailored: true };
    if (profile.resumePdf?.base64) return { name: profile.resumePdf.name, base64: profile.resumePdf.base64, tailored: false };
    if (profile.resumeText) {
      return { name: name || "Resume.pdf", base64: bytesToBase64(resumeToPdf(profile.resumeText)), tailored: false };
    }
    return null;
  },
  async getCoverLetterFile({ url }) {
    const [art, profile] = await Promise.all([getJobArtifacts(url), getProfile()]);
    if (!art.coverLetterPdf) return null;
    return {
      name: `${fileSafe(profile.firstName)}_${fileSafe(profile.lastName)}_Cover_Letter.pdf`.replace(/^_+/, ""),
      base64: art.coverLetterPdf,
      text: art.coverLetter,
    };
  },

  // ---------- Tracker ----------
  async getTracker() {
    return getTracker();
  },
  async track({ app }) {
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
    // Filling never moves a job backwards (e.g. Applied -> In progress).
    const existing = (await getTracker()).find((a) => jobKey(a.url) === jobKey(url));
    const status = !existing || existing.status === "Saved" ? "In progress" : existing.status;
    await upsertApplication({ url, title: job?.title, company: job?.company, status });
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
      if (!it.url || existing.has(it.url)) continue;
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
    queue.items = queue.items.filter((i) => i.url !== url);
    await saveQueue(queue);
    broadcast({ type: "queueChanged" });
    return queue;
  },
  async queueStart() {
    const queue = await getQueue();
    queue.running = true;
    queue.currentIndex = -1;
    await saveQueue(queue);
    await advanceQueue();
    return getQueue();
  },
  async queueStop() {
    const queue = await getQueue();
    queue.running = false;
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
  const listener = async (id, info) => {
    if (id !== tabId || info.status !== "complete") return;
    chrome.tabs.onUpdated.removeListener(listener);
    try {
      await handlers.injectInto({ tabId });
    } catch {}
  };
  chrome.tabs.onUpdated.addListener(listener);
}

function isSupportedHost(url) {
  try {
    const h = new URL(url).host;
    return /(^|\.)greenhouse\.io$|^jobs\.lever\.co$|^jobs\.ashbyhq\.com$|\.myworkdayjobs\.com$|\.myworkdaysite\.com$/.test(h);
  } catch {
    return false;
  }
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

function fileSafe(s) {
  return (s || "").replace(/[^A-Za-z0-9-]+/g, "_");
}

function broadcast(msg) {
  chrome.runtime.sendMessage(msg).catch(() => {});
}

export { jobKey };
