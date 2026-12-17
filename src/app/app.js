// OpenApply dashboard: Home, Matches, Jobs, Autopilot, Tracker, Documents, Profile.
// Hash router; each view module exports render(ctx, params) -> Node.

import { getSettings, getProfile, getProfiles, getBase, getTracker, getQueue, getDocuments, getActivity, getHiddenJobs, getGuide, getAiLocal, computeStreak } from "../lib/storage.js";
import { refreshAiLocal } from "./local-ai-ui.js";
import { loadJobs } from "../lib/jobs.js";
import { prefsList, profileForJob, historyDegreeLevel } from "../lib/profiles.js";
import { h, icon, logoMark, initials, menu, send } from "./ui.js";

const VIEWS = {
  home: () => import("./views/home.js"),
  matches: () => import("./views/matches.js"),
  jobs: () => import("./views/jobs.js"),
  autopilot: () => import("./views/autopilot.js"),
  outreach: () => import("./views/outreach.js"),
  tracker: () => import("./views/tracker.js"),
  documents: () => import("./views/documents.js"),
  profile: () => import("./views/profile.js"),
  edit: () => import("./views/edit.js"),
};

const NAV = [
  ["matches", "Matches"],
  ["jobs", "Jobs"],
  ["autopilot", "Autopilot"],
  ["outreach", "Outreach"],
  ["tracker", "Tracker"],
  ["documents", "Documents"],
];

// ---------- Shared state ----------
export const store = {
  settings: null,
  profile: null,
  profiles: { active: null, list: [] }, // every profile ({ active, list }); tags and filters show with 2+
  base: {}, // the shared fields and the whole history (the degree filter reads its education)
  tracker: [],
  queue: null,
  documents: [],
  activity: {},
  hidden: [],
  guide: null,
  aiLocal: null, // Chrome's built-in AI as last checked ({ state }): AI works without a key when "available"
  jobsCache: null,
  jobsPromise: null,
};

async function loadAll() {
  [store.settings, store.profile, store.profiles, store.base, store.tracker, store.queue, store.documents, store.activity, store.hidden, store.guide, store.aiLocal] = await Promise.all([
    getSettings(),
    getProfile(),
    getProfiles(),
    getBase(),
    getTracker(),
    getQueue(),
    getDocuments(),
    getActivity(),
    getHiddenJobs(),
    getGuide(),
    getAiLocal(),
  ]);
}

// Job list is loaded once per session (and cached in storage for 6 hours).
export function jobs({ force = false } = {}) {
  if (force || !store.jobsPromise) {
    store.jobsPromise = loadJobs({ settings: store.settings, profile: store.profile, force }).then((c) => (store.jobsCache = c));
    store.jobsPromise.catch(() => (store.jobsPromise = null));
  }
  return store.jobsPromise;
}

// Every application counts toward its day, whatever stage it has moved on to since.
export const streak = () => computeStreak(store.activity, store.tracker.map((a) => a.appliedAt));

// More than one profile: the views show profile tags, filters, and pickers.
export const multiProfile = () => (store.profiles?.list?.length || 0) > 1;
export const profileName = (id) => store.profiles?.list?.find((p) => p.id === id)?.name || "";
// The profiles and the base read again, and with view the profile shown too (after a change to them).
export async function reloadProfiles({ view = false } = {}) {
  [store.profiles, store.base] = await Promise.all([getProfiles(), getBase()]);
  if (view) store.profile = await getProfile();
}
// AI is there: a key for the chosen provider, or Chrome's built-in model.
export const hasAi = () => !!store.settings.keys?.[store.settings.provider] || store.aiLocal?.state === "available";
// The preferences Matches, Jobs, and Add best matches search with: every profile's (a job fits when
// any profile's do, ranked by its best), or with one profile exactly what it has always been.
export const searchPrefs = () => (multiProfile() ? prefsList(store.profiles) : store.profile?.preferences || {});
// The id of the profile that fits a job best ("" with one profile: no tags then).
export const bestFitId = (job) => (multiProfile() ? profileForJob(job, store.profiles) || "" : "");
// The user's highest degree, from the whole history: every profile shares one education, and a
// profile's view only holds the schools it picks (design: "The degree filter uses the history's").
export const degreeLevel = () => historyDegreeLevel(store.base || {});
// A profile tag for a job: its best fit's name, or null with one profile.
export function fitTag(job) {
  const name = profileName(bestFitId(job));
  return name ? h("span", { class: "profile-tag", title: "The profile that fits this job best" }, name) : null;
}

export const trackerEntry = (url, jobKeyFn) => store.tracker.find((a) => jobKeyFn(a.url) === jobKeyFn(url));

// ---------- Router ----------
let renderSeq = 0;

// A malformed escape in the hash ("#jobs/%") would throw and leave the page on "Loading…".
const safeDecode = (s) => {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
};

export function go(hash) {
  if (location.hash === hash) route();
  else location.hash = hash;
}

async function route() {
  const [name, ...params] = (location.hash.slice(1) || "home").split("/");
  const view = VIEWS[name] ? name : "home";
  const seq = ++renderSeq;
  renderNav(view);
  const mod = await VIEWS[view]();
  const root = document.getElementById("view");
  const changed = root.dataset.view !== view;
  // Only show a placeholder when a different view is slow to load; same-view refreshes swap in place.
  const slow = changed ? setTimeout(() => seq === renderSeq && root.replaceChildren(h("div", { class: "loading" }, "Loading…")), 120) : null;
  let node;
  try {
    node = await mod.render({ store, go, refresh: route }, params.map(safeDecode));
  } catch (e) {
    console.error(e);
    node = h("div", { class: "page" }, h("div", { class: "card empty-state" }, h("h2", {}, "Something went wrong"), h("p", {}, e.message)));
  }
  clearTimeout(slow);
  if (seq !== renderSeq) return; // a newer navigation won
  const y = scrollY;
  root.replaceChildren(node);
  root.dataset.view = view;
  if (changed) scrollTo(0, 0);
  else scrollTo(0, y);
  document.title = view === "home" ? "OpenApply" : `${view[0].toUpperCase() + view.slice(1)} | OpenApply`;
  // The walkthrough re-finds what it points at on the new page (guide-ui.js).
  document.dispatchEvent(new CustomEvent("oa:routed", { detail: { view } }));
}

function renderNav(active) {
  const s = streak();
  const p = store.profile;
  const avatar = h("button", { class: "avatar-btn", "aria-label": "Account menu" }, h("span", { class: "avatar" }, initials(p).toUpperCase()), icon("down", "sm"));
  avatar.onclick = () =>
    menu(avatar, [
      { label: "Profile", onClick: () => go("#profile") },
      { label: "Job preferences", onClick: () => go("#profile/preferences") },
      { label: "Settings", onClick: () => go("#profile/settings") },
    ]);
  document.getElementById("topnav").replaceChildren(
    h("div", { class: "topnav-inner" },
      h("a", { class: "brand", href: "#home", "aria-label": "OpenApply home" }, logoMark(), h("span", {}, "OpenApply")),
      h("nav", { class: "mainnav", "aria-label": "Main" },
        h("span", { class: "nav-lens", "aria-hidden": "true" }),
        NAV.map(([id, label]) =>
          h("a", { href: "#" + id, class: active === id ? "active" : "", "aria-current": active === id ? "page" : null }, icon(id), h("span", {}, label))
        )
      ),
      h("div", { class: "nav-right" },
        h("a", { class: "streak-pill " + (s.todayDone ? "lit" : ""), href: "#home", title: `${s.streak} day streak` }, icon("flame"), h("span", {}, s.streak)),
        h("a", { class: "icon-btn", href: "#profile/settings", title: "Settings", "aria-label": "Settings" }, icon("gear")),
        avatar
      )
    )
  );
  placeLens(document.querySelector(".mainnav"), NAV.findIndex(([id]) => id === active));
}

// The nav lens. The nav is rebuilt on every route, so the new lens starts where the old one was
// and slides over; pages outside the nav fade it out in place.
let lensIndex = -1;
function placeLens(nav, i) {
  const links = nav.querySelectorAll("a");
  const from = lensIndex;
  lensIndex = i;
  const put = (j) => {
    nav.style.setProperty("--x", `${links[j].offsetLeft}px`);
    nav.style.setProperty("--w", `${links[j].offsetWidth}px`);
  };
  if (from < 0 && i < 0) return;
  nav.classList.add("lens-still");
  put(from >= 0 ? from : i);
  if (from >= 0) nav.classList.add("lens-on");
  requestAnimationFrame(() => requestAnimationFrame(() => {
    if (i < 0) return nav.classList.remove("lens-still", "lens-on");
    nav.classList.add("lens-on");
    if (from < 0 || from === i) return;
    nav.classList.remove("lens-still");
    put(i);
  }));
}


// ---------- Live updates ----------
chrome.storage.onChanged.addListener(async (changes, area) => {
  if (area !== "local") return;
  const keys = Object.keys(changes);
  if (keys.includes("settings")) store.settings = await getSettings();
  // The view is made from the base (profile), the profiles, and the resume documents.
  if (keys.some((k) => ["profile", "profiles", "documents"].includes(k))) {
    [store.profile, store.profiles, store.base] = await Promise.all([getProfile(), getProfiles(), getBase()]);
  }
  if (keys.includes("tracker")) store.tracker = await getTracker();
  if (keys.includes("queue")) store.queue = await getQueue();
  if (keys.includes("documents")) store.documents = await getDocuments();
  if (keys.includes("activity")) store.activity = await getActivity();
  if (keys.includes("hiddenJobs")) store.hidden = await getHiddenJobs();
  if (keys.includes("guide")) store.guide = await getGuide();
  if (keys.includes("aiLocal")) store.aiLocal = await getAiLocal();
  const view = (location.hash.slice(1) || "home").split("/")[0];
  // The nav shows the streak (activity, tracker) and the avatar (profile). Per-job saves, logo
  // misses, and the jobs cache write often and don't change it.
  if (keys.some((k) => ["profile", "profiles", "activity", "tracker"].includes(k))) renderNav(VIEWS[view] ? view : "home");
  document.dispatchEvent(new CustomEvent("oa:store", { detail: keys }));
  // Views that mirror background state re-render themselves when it changes elsewhere.
  // A focused button, like the queue's remove ×, must not hold it up: that left removed jobs on screen.
  if ((keys.includes("queue") && view === "autopilot") || (keys.includes("tracker") && (view === "tracker" || view === "outreach"))) refreshAroundTyping();
});

// Re-renders the view without eating what the user is typing. A field with an id whose view keeps
// its draft (Autopilot's job links) re-renders right away and gets its focus and cursor back, so
// queue updates show while the user types. Any other field skips the re-render (a redraw would eat
// the text). Holding it until focus leaves isn't safe: the tracker drawer's notes save as you type,
// and a late redraw replaced the card the drawer hands focus back to.
function refreshAroundTyping() {
  const el = document.activeElement;
  const typing = el?.matches?.("input:not([type=checkbox]):not([type=radio]), textarea, select, [contenteditable]");
  if (!typing) return route();
  if (!el.id) return;
  const { id, selectionStart, selectionEnd } = el;
  return route().then(() => {
    const again = document.getElementById(id);
    if (!again || again === el) return;
    again.focus();
    try {
      again.setSelectionRange(selectionStart, selectionEnd);
    } catch {}
  });
}

window.addEventListener("hashchange", route);
loadAll().then(async () => {
  // The built-in model's state can change by itself (downloaded, or removed when the disk fills).
  refreshAiLocal().catch(() => {});
  await route();
  (await import("./guide-ui.js")).startGuide();
});

export { send };
