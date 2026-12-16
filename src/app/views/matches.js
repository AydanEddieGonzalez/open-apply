// Matches: one recommended job at a time, ranked from your job preferences.

import { h, icon, menu, setChildren, pageTitle } from "../ui.js";
import { store, jobs, go, multiProfile, profileName, searchPrefs, bestFitId, fitTag, degreeLevel } from "../app.js";
import { jobKey, logMatchView, STREAK_VIEWS, getJobAlerts, updateJobAlerts } from "../../lib/storage.js";
import { forYouList } from "../../lib/alerts.js";
import { appliedMatcher } from "../../lib/tracker.js";
import { renderJobDetail } from "./job-detail.js";

// profileFilter: "all", or a profile's id (jobs whose best fit is that profile; only with 2+ profiles).
const state = { mode: "foryou", index: 0, profileFilter: "all" };
let nav = null;
// Jobs the last job alert named: first in the list and tagged New on this visit (read once per visit;
// the stored list is cleared as the page opens).
let freshIds = new Set();
const isFresh = (j) => freshIds.has(j.id) || (j.openings || []).some((o) => freshIds.has(o.id));

document.addEventListener("keydown", (e) => {
  if (!nav || !location.hash.startsWith("#matches") || e.altKey || e.ctrlKey || e.metaKey) return;
  if (e.target.closest?.("input, textarea, select, [contenteditable], dialog, .menu")) return;
  if (e.key === "ArrowLeft") nav.prev();
  else if (e.key === "ArrowRight") nav.next();
});

// Filtering and ranking the whole cache is slow, so Next / Previous reuse the last list. It's built
// again when the jobs, tracker, hidden jobs, preferences, or mode change (the store replaces those
// objects when they change) and on every visit to the page.
let memo = null;
function list() {
  const deps = [store.jobsCache, store.tracker, store.hidden, store.profile, store.profile.preferences, store.profiles, store.base, state.mode, state.profileFilter];
  if (memo && memo.deps.every((d, i) => d === deps[i])) return memo.items;
  memo = { deps, items: buildList() };
  return memo.items;
}

function buildList() {
  const prefs = searchPrefs();
  const tracked = new Map(store.tracker.map((a) => [jobKey(a.url), a]));
  const hidden = new Set(store.hidden);
  // Also the same posting under another link, when you applied through the company's own page.
  const applied = appliedMatcher(store.tracker, jobKey);
  const all = store.jobsCache?.jobs || [];
  if (state.mode === "saved") return all.filter((j) => tracked.get(jobKey(j.url))?.status === "Saved" && !applied(j));
  // A role posted several times is one match (job-detail switches between its openings). Jobs the
  // last alert named come first, even outside the job type / category filters.
  // One profile picked: the jobs that fit it best, filtered before the list's cap.
  const one = multiProfile() && state.profileFilter !== "all" ? state.profileFilter : null;
  const items = forYouList(all, { prefs, skip: (j) => hidden.has(j.id) || tracked.has(jobKey(j.url)) || applied(j), isFresh: (j) => freshIds.has(j.id), degreeLevel: degreeLevel(), limit: one ? Infinity : 300 });
  return one ? items.filter((j) => bestFitId(j) === one).slice(0, 300) : items;
}

// One "Loading match…" card until the posting, requirements, and skills are in, then the whole match
// at once, rather than a card that fills in piece by piece. Flicking Next quickly only ever
// shows the match you land on.
let drawSeq = 0;
const READY_TIMEOUT_MS = 6000;
function matchCard(job, onHide) {
  const seq = ++drawSeq;
  const detail = renderJobDetail(job, { onHide });
  const loading = h("div", { class: "card job-card loading-card", role: "status" }, h("div", { class: "loading" }, "Loading match…"));
  Promise.race([detail.ready, new Promise((r) => setTimeout(r, READY_TIMEOUT_MS))]).then(() => {
    if (seq === drawSeq && loading.isConnected) loading.replaceWith(h("div", { class: "card job-card" }, detail));
  });
  return loading;
}

export async function render() {
  await jobs();
  memo = null;
  freshIds = new Set((await getJobAlerts().catch(() => ({ fresh: [] }))).fresh);
  // Cleared once For you has shown them (not from Saved, where there's no New tag).
  let freshShown = !freshIds.size;
  const page = h("div", { class: "page" });
  const draw = () => {
    if (!freshShown && state.mode === "foryou") {
      freshShown = true;
      updateJobAlerts((s) => ({ ...s, fresh: [] })).catch(() => {});
    }
    // A filter for a profile that was deleted shows every profile again.
    if (state.profileFilter !== "all" && !store.profiles?.list?.some((p) => p.id === state.profileFilter)) state.profileFilter = "all";
    const items = list();
    state.index = Math.max(0, Math.min(state.index, items.length - 1));
    const job = items[state.index];

    const modeBtn = h("button", { class: "mode-btn" }, state.mode === "foryou" ? "For you" : "Saved", icon("down", "sm"));
    modeBtn.onclick = () =>
      menu(modeBtn, [
        { label: "For you", onClick: () => ((state.mode = "foryou"), (state.index = 0), draw()) },
        { label: "Saved jobs", onClick: () => ((state.mode = "saved"), (state.index = 0), draw()) },
      ]);

    // With 2+ profiles: narrow For you to the jobs one profile fits best.
    const profileBtn = multiProfile() && state.mode === "foryou"
      ? h("button", { class: "sort-btn profile-filter", "aria-label": `Show matches for: ${state.profileFilter === "all" ? "All profiles" : profileName(state.profileFilter)}` }, state.profileFilter === "all" ? "All profiles" : profileName(state.profileFilter), icon("down", "sm"))
      : null;
    if (profileBtn)
      profileBtn.onclick = () =>
        menu(profileBtn, [
          { label: "All profiles", onClick: () => ((state.profileFilter = "all"), (state.index = 0), draw()) },
          ...store.profiles.list.map((p) => ({ label: p.name, onClick: () => ((state.profileFilter = p.id), (state.index = 0), draw()) })),
        ]);

    const step = (d) => {
      const i = Math.max(0, Math.min(items.length - 1, state.index + d));
      if (i === state.index) return;
      state.index = i;
      draw();
      scrollTo(0, 0);
    };
    const prev = () => step(-1);
    const next = () => step(1);
    nav = { prev, next };
    // A single floating pager; the left/right arrow keys do the same thing.
    const pager = () =>
      h("div", { class: "pager floating" },
        h("button", { class: "btn ghost", disabled: state.index === 0, onclick: prev, "aria-keyshortcuts": "ArrowLeft" }, icon("left", "sm"), "Previous"),
        h("span", { class: "pager-hint", "aria-hidden": "true" }, `${state.index + 1} / ${items.length}`),
        h("button", { class: "btn", disabled: state.index >= items.length - 1, onclick: next, "aria-keyshortcuts": "ArrowRight" }, "Next", icon("right", "sm"))
      );

    const prefs = searchPrefs();
    const none = (p) => !p.roles?.length && !p.jobTypes?.length && !p.categories?.length;
    const noPrefs = Array.isArray(prefs) ? prefs.every(none) : none(prefs);

    setChildren(page,
      pageTitle(modeBtn, items.length ? `Match ${state.index + 1} of ${items.length}` : null, ...(profileBtn ? [profileBtn] : [])),
      noPrefs && state.mode === "foryou"
        ? h("div", { class: "hint-bar" }, icon("target", "sm"), "Tell OpenApply what you're looking for to sharpen these matches.", h("a", { href: "#profile/preferences" }, "Set job preferences"))
        : null,
      job
        ? h("div", { "data-tour": "matches" }, state.mode === "foryou" && isFresh(job) ? h("span", { class: "new-tag" }, "New") : null, fitTag(job), matchCard(job, draw))
        : h("div", { class: "card empty-state", "data-tour": "matches" },
            icon("matches", "xl"),
            h("h2", {}, state.mode === "saved" ? "No saved jobs yet" : "No matches right now"),
            h("p", {}, state.mode === "saved" ? "Bookmark jobs from Matches or Jobs and they'll show up here." : "Widen your job preferences or follow more companies to see more."),
            h("button", { class: "btn primary", onclick: () => go(state.mode === "saved" ? "#jobs" : "#profile/preferences") }, state.mode === "saved" ? "Browse jobs" : "Edit preferences")
          ),
      job && items.length > 1 ? pager() : null
    );

    if (job && state.mode === "foryou") {
      logMatchView(job.id).then((a) => {
        store.activity = a;
        const n = a[Object.keys(a).sort().pop()]?.length || 0;
        if (n === STREAK_VIEWS) document.dispatchEvent(new CustomEvent("oa:streak"));
      });
    }
  };
  draw();
  return page;
}
