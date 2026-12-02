// Thin wrappers over chrome.storage.local. Everything stays on the user's machine.

export const DEFAULT_SETTINGS = {
  provider: "anthropic", // anthropic | openai | gemini
  models: {
    anthropic: "claude-sonnet-5-5",
    openai: "gpt-5-mini",
    gemini: "gemini-2.5-flash",
  },
  keys: { anthropic: "", openai: "", gemini: "" },
  autoTailor: true, // tailor resume automatically before filling
  autoCoverLetter: false, // generate a cover letter when a field asks for one
  autoSubmit: false, // review gate: stop at submit unless this is on
  answerCustomQuestions: true, // use AI for questions the rules don't cover
  autoConsent: false, // never tick "I agree / I certify" boxes unless the user opts in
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
  workAuthorized: "Yes",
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
  resumeText: "", // plain-text master resume (source of truth for tailoring)
  resumePdf: null, // { name, base64 } original uploaded PDF
};

export async function getSettings() {
  const { settings } = await chrome.storage.local.get("settings");
  return deepMerge(structuredClone(DEFAULT_SETTINGS), settings || {});
}

export async function saveSettings(settings) {
  await chrome.storage.local.set({ settings });
}

export async function getProfile() {
  const { profile } = await chrome.storage.local.get("profile");
  return { ...DEFAULT_PROFILE, ...(profile || {}) };
}

export async function saveProfile(profile) {
  await chrome.storage.local.set({ profile });
}

// ---- Per-job artifacts (tailored resume, cover letter), keyed by job key ----

export function jobKey(url) {
  try {
    const u = new URL(url);
    // Strip query/hash and trailing "/apply" or "/application" so job page and form share a key.
    let path = u.pathname.replace(/\/(apply|application)(\/.*)?$/, "").replace(/\/$/, "");
    return u.host + path;
  } catch {
    return url;
  }
}

export async function getJobArtifacts(url) {
  const key = "job:" + jobKey(url);
  const res = await chrome.storage.local.get(key);
  return res[key] || {};
}

export async function saveJobArtifacts(url, patch) {
  const key = "job:" + jobKey(url);
  const current = (await chrome.storage.local.get(key))[key] || {};
  const next = { ...current, ...patch, updatedAt: Date.now() };
  await chrome.storage.local.set({ [key]: next });
  return next;
}

// ---- Tracker ----

export async function getTracker() {
  const { tracker } = await chrome.storage.local.get("tracker");
  return tracker || [];
}

export async function upsertApplication(app) {
  const tracker = await getTracker();
  const key = jobKey(app.url);
  const i = tracker.findIndex((a) => jobKey(a.url) === key);
  if (i >= 0) tracker[i] = { ...tracker[i], ...app, updatedAt: Date.now() };
  else tracker.unshift({ status: "Saved", createdAt: Date.now(), updatedAt: Date.now(), ...app });
  await chrome.storage.local.set({ tracker });
  return tracker;
}

export async function removeApplication(url) {
  const key = jobKey(url);
  const tracker = (await getTracker()).filter((a) => jobKey(a.url) !== key);
  await chrome.storage.local.set({ tracker });
  return tracker;
}

// ---- Queue ----

export async function getQueue() {
  const { queue } = await chrome.storage.local.get("queue");
  return queue || { items: [], running: false, currentIndex: -1, tabId: null };
}

export async function saveQueue(queue) {
  await chrome.storage.local.set({ queue });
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
