// Matches: one recommended job at a time, ranked from your job preferences.

import { h, icon, menu } from "../ui.js";
import { store, jobs, go } from "../app.js";
import { jobKey, logMatchView, STREAK_VIEWS } from "../../lib/storage.js";
import { relevance, matchesPrefs } from "../../lib/jobs.js";
import { renderJobDetail } from "./job-detail.js";

const state = { mode: "foryou", index: 0 };

function list() {
  const prefs = store.profile.preferences || {};
  const tracked = new Map(store.tracker.map((a) => [jobKey(a.url), a]));
  const hidden = new Set(store.hidden);
  const all = store.jobsCache?.jobs || [];
  if (state.mode === "saved") return all.filter((j) => tracked.get(jobKey(j.url))?.status === "Saved");
  return all
    .filter((j) => !hidden.has(j.id) && !tracked.has(jobKey(j.url)) && matchesPrefs(j, prefs))
    .map((j) => ({ j, s: relevance(j, prefs) }))
    .sort((a, b) => b.s - a.s || b.j.posted - a.j.posted)
    .slice(0, 300)
    .map((x) => x.j);
}

export async function render() {
  await jobs();
  const page = h("div", { class: "page" });
  const draw = () => {
    const items = list();
    state.index = Math.max(0, Math.min(state.index, items.length - 1));
    const job = items[state.index];

    const modeBtn = h("button", { class: "mode-btn" }, state.mode === "foryou" ? "For You" : "Saved", icon("down", "sm"));
    modeBtn.onclick = () =>
      menu(modeBtn, [
        { label: "For You", onClick: () => ((state.mode = "foryou"), (state.index = 0), draw()) },
        { label: "Saved jobs", onClick: () => ((state.mode = "saved"), (state.index = 0), draw()) },
      ]);

    const prev = () => ((state.index = Math.max(0, state.index - 1)), draw(), scrollTo(0, 0));
    const next = () => ((state.index = Math.min(items.length - 1, state.index + 1)), draw(), scrollTo(0, 0));
    const pager = (cls) =>
      h("div", { class: "pager " + cls },
        h("button", { class: "btn ghost", disabled: state.index === 0, onclick: prev }, icon("left", "sm"), "Previous"),
        h("button", { class: "btn", disabled: state.index >= items.length - 1, onclick: next }, "Next", icon("right", "sm"))
      );

    const prefs = store.profile.preferences || {};
    const noPrefs = !prefs.roles?.length && !prefs.jobTypes?.length && !prefs.categories?.length;

    page.replaceChildren(
      h("div", { class: "page-head" }, modeBtn, items.length ? h("span", { class: "muted count" }, `${state.index + 1} of ${items.length}`) : null, h("div", { class: "grow" }), items.length ? pager("") : null),
      noPrefs && state.mode === "foryou"
        ? h("div", { class: "hint-bar" }, icon("target", "sm"), "Tell OpenApply what you're looking for to sharpen these matches.", h("a", { href: "#profile/preferences" }, "Set job preferences"))
        : null,
      job
        ? h("div", { class: "card job-card" }, renderJobDetail(job, { onHide: draw }))
        : h("div", { class: "card empty-state" },
            icon("matches", "xl"),
            h("h2", {}, state.mode === "saved" ? "No saved jobs yet" : "No matches right now"),
            h("p", {}, state.mode === "saved" ? "Bookmark jobs from Matches or Jobs and they'll show up here." : "Widen your job preferences or follow more companies to see more."),
            h("button", { class: "btn primary", onclick: () => go(state.mode === "saved" ? "#jobs" : "#profile/preferences") }, state.mode === "saved" ? "Browse jobs" : "Edit preferences")
          ),
      job ? pager("floating") : null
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
