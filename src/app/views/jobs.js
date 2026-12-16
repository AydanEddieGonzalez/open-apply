// Jobs: search + filters, results list on the left, full job on the right.

import { h, icon, companyLogo, timeAgo, locationLabel, menu, toast, pageTitle } from "../ui.js";
import { store, jobs, searchPrefs, fitTag } from "../app.js";
import { jobKey } from "../../lib/storage.js";
import { relevance, groupOpenings, JOB_TYPES, CATEGORIES, splitByDegree, userDegreeLevel } from "../../lib/jobs.js";
import { appliedMatcher } from "../../lib/tracker.js";
import { renderJobDetail, trackPayload } from "./job-detail.js";
import { send } from "../ui.js";


const DATE_OPTS = [
  ["any", "Any time"],
  ["1", "Past 24 hours"],
  ["7", "Past week"],
  ["30", "Past month"],
];

// Kept at module level so filters survive switching tabs.
const state = {
  q: "",
  locations: [],
  types: [],
  categories: [],
  date: "any",
  sort: "relevant",
  savedOnly: false,
  selected: null,
  shown: 40,
  showAboveLevel: false, // jobs that require a higher degree than yours, shown on request
};
let aboveLevel = 0; // how many of filtered()'s jobs require a higher degree (hidden unless showAboveLevel)

function filtered() {
  const prefs = searchPrefs();
  const hidden = new Set(store.hidden);
  const saved = new Set(store.tracker.map((a) => jobKey(a.url)));
  const applied = appliedMatcher(store.tracker, jobKey);
  const q = state.q.toLowerCase().trim();
  const words = q.split(/\s+/).filter(Boolean);
  const maxAge = state.date === "any" ? Infinity : Number(state.date) * 86400000;
  const locs = state.locations.map((l) => l.toLowerCase());
  let out = (store.jobsCache?.jobs || []).filter((j) => {
    if (hidden.has(j.id) || applied(j)) return false;
    if (state.savedOnly && !saved.has(jobKey(j.url))) return false;
    if (state.types.length && !state.types.includes(j.type)) return false;
    if (state.categories.length && !state.categories.includes(j.category)) return false;
    if (Date.now() - j.posted > maxAge) return false;
    if (locs.length) {
      const jl = j.locations.join(" ").toLowerCase() + (j.remote ? " remote" : "");
      if (!locs.some((l) => jl.includes(l))) return false;
    }
    if (words.length) {
      const hay = `${j.title} ${j.company}`.toLowerCase();
      if (!words.every((w) => hay.includes(w))) return false;
    }
    return true;
  });
  // Jobs that require a higher degree than yours sit behind a link (Matches leaves them out).
  const split = splitByDegree(out, userDegreeLevel(store.profile));
  aboveLevel = split.hidden.length;
  if (!state.showAboveLevel) out = split.shown;
  // After the filters, so a hidden or applied posting leaves its group, not the whole role.
  out = groupOpenings(out);
  if (state.sort === "relevant") {
    out = out.map((j) => ({ j, s: relevance(j, prefs) })).sort((a, b) => b.s - a.s || b.j.posted - a.j.posted).map((x) => x.j);
  }
  return out;
}

export async function render() {
  const page = h("div", { class: "page wide jobs-page" });
  page.append(h("div", { class: "loading" }, "Loading jobs…"));
  const cache = await jobs();
  if (cache.errors?.length) toast("Some job sources didn't load: " + cache.errors.join("; "), "err");

  const search = h("input", { type: "search", placeholder: "Find your dream role", value: state.q, "aria-label": "Search jobs" });
  let t;
  search.oninput = () => {
    clearTimeout(t);
    t = setTimeout(() => ((state.q = search.value), (state.shown = 40), drawList()), 150);
  };

  const filtersBar = h("div", { class: "filters" });
  const listCol = h("section", { class: "results", "aria-label": "Job results" });
  const detailCol = h("section", { class: "detail card", "aria-label": "Job details" });

  function pill(label, count, onClick) {
    const b = h("button", { class: "filter-pill " + (count ? "on" : "") }, label, count ? h("span", { class: "count-badge" }, count) : icon("down", "sm"));
    b.onclick = () => onClick(b);
    return b;
  }

  function checklist(anchor, options, selected, onChange, extra) {
    document.querySelector(".menu")?.remove();
    const m = h("div", { class: "menu checks", role: "dialog" },
      extra,
      options.map(([value, label]) =>
        h("label", { class: "check-row" },
          h("input", { type: "checkbox", checked: selected.includes(value), onchange: (e) => {
            const set = new Set(selected);
            e.target.checked ? set.add(value) : set.delete(value);
            selected.splice(0, selected.length, ...set);
            onChange();
          } }),
          label
        )
      )
    );
    document.body.append(m);
    const r = anchor.getBoundingClientRect();
    m.style.top = `${r.bottom + scrollY + 6}px`;
    m.style.left = `${Math.min(r.left, innerWidth - m.offsetWidth - 8) + scrollX}px`;
    const close = (e) => {
      if (!m.contains(e.target) && !anchor.contains(e.target)) (m.remove(), document.removeEventListener("mousedown", close));
    };
    setTimeout(() => document.addEventListener("mousedown", close));
  }

  function topLocations() {
    const counts = new Map();
    for (const j of store.jobsCache?.jobs || []) for (const l of j.locations) {
      const city = l.trim();
      if (city) counts.set(city, (counts.get(city) || 0) + 1);
    }
    return [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 14).map(([l]) => [l, l]);
  }

  function drawFilters() {
    const changed = () => ((state.shown = 40), drawFilters(), drawList());
    const locInput = h("input", { placeholder: "Add a city, state, or Remote", class: "menu-input" });
    locInput.onkeydown = (e) => {
      if (e.key === "Enter" && locInput.value.trim()) {
        state.locations.push(locInput.value.trim());
        document.querySelector(".menu")?.remove();
        changed();
      }
    };
    const anyFilter = state.locations.length || state.types.length || state.categories.length || state.date !== "any" || state.savedOnly || state.q;
    filtersBar.replaceChildren(
      pill("Location", state.locations.length, (b) => checklist(b, [["Remote", "Remote"], ...topLocations(), ...state.locations.filter((l) => l !== "Remote").map((l) => [l, l])].filter((x, i, a) => a.findIndex((y) => y[0] === x[0]) === i), state.locations, changed, locInput)),
      pill("Job type", state.types.length, (b) => checklist(b, JOB_TYPES.map((x) => [x, x]), state.types, changed)),
      pill("Category", state.categories.length, (b) => checklist(b, CATEGORIES.map((x) => [x, x]), state.categories, changed)),
      pill("Date posted", state.date === "any" ? 0 : 1, (b) => menu(b, DATE_OPTS.map(([v, l]) => ({ label: l, onClick: () => ((state.date = v), changed()) })))),
      h("span", { class: "divider-v" }),
      h("button", { class: "icon-btn lg " + (state.savedOnly ? "on" : ""), title: "Saved jobs only", "aria-pressed": String(state.savedOnly), onclick: () => ((state.savedOnly = !state.savedOnly), changed()) }, icon("bookmark")),
      h("button", { class: "icon-btn lg", title: "Clear filters", "aria-label": "Clear filters", disabled: !anyFilter, onclick: () => {
        Object.assign(state, { q: "", locations: [], types: [], categories: [], date: "any", savedOnly: false });
        search.value = "";
        changed();
      } }, icon("x"))
    );
  }

  function drawDetail(job) {
    if (!job) {
      detailCol.replaceChildren(h("div", { class: "empty-state" }, icon("jobs", "xl"), h("h2", {}, "No jobs match"), h("p", {}, "Try fewer filters or a different search.")));
      return;
    }
    detailCol.replaceChildren(renderJobDetail(job, { onHide: () => ((state.selected = null), drawList()) }));
    detailCol.scrollTop = 0;
  }

  function drawList({ keepDetail = false } = {}) {
    const items = filtered();
    if (!items.find((j) => j.id === state.selected)) state.selected = items[0]?.id || null;
    const sortBtn = h("button", { class: "sort-btn" }, state.sort === "relevant" ? "Most relevant" : "Most recent", icon("down", "sm"));
    sortBtn.onclick = () =>
      menu(sortBtn, [
        { label: "Most relevant", onClick: () => ((state.sort = "relevant"), drawList()) },
        { label: "Most recent", onClick: () => ((state.sort = "recent"), drawList()) },
      ]);
    const saved = new Map(store.tracker.map((a) => [jobKey(a.url), a]));
    const ul = h("ul", { class: "job-list" });
    for (const j of items.slice(0, state.shown)) {
      const entry = saved.get(jobKey(j.url));
      const bm = h("button", { class: "icon-btn " + (entry ? "on" : ""), title: entry ? "Saved" : "Save job", "aria-label": "Save job" }, icon("bookmark"));
      bm.onclick = async (e) => {
        e.stopPropagation();
        if (entry && entry.status !== "Saved") return toast(`Already in your tracker as ${entry.status}.`);
        if (entry) await send("untrack", { url: j.url });
        else await send("track", { app: trackPayload(j, "Saved") });
      };
      const li = h("li", { class: "job-row " + (j.id === state.selected ? "selected" : ""), tabindex: "0" },
        companyLogo(j.company, "", { url: j.url }),
        h("div", { class: "jr-body" },
          h("div", { class: "jr-title" }, j.title),
          h("div", { class: "jr-company" }, j.company),
          h("div", { class: "jr-meta" }, [locationLabel(j.locations), j.type].filter(Boolean).join(" · ")),
          fitTag(j),
          h("div", { class: "jr-meta small" }, [entry && entry.status !== "Saved" ? entry.status : "", j.posted ? `Posted ${timeAgo(j.posted)}` : "", j.openings ? `${j.openings.length} openings` : ""].filter(Boolean).join(" · "))
        ),
        bm
      );
      const pick = () => {
        state.selected = j.id;
        ul.querySelectorAll(".selected").forEach((x) => x.classList.remove("selected"));
        li.classList.add("selected");
        drawDetail(j);
        page.classList.add("show-detail");
      };
      li.onclick = pick;
      li.onkeydown = (e) => (e.key === "Enter" || e.key === " ") && (e.preventDefault(), pick());
      ul.append(li);
    }
    const sentinel = h("div", { class: "sentinel" });
    if (items.length > state.shown) {
      new IntersectionObserver((entries, obs) => {
        if (entries[0].isIntersecting) {
          obs.disconnect();
          state.shown += 40;
          const y = listCol.scrollTop;
          drawList({ keepDetail: true });
          listCol.scrollTop = y;
        }
      }, { root: listCol }).observe(sentinel);
    }
    const degreeLink = aboveLevel
      ? h("button", { class: "link degree-link", onclick: () => ((state.showAboveLevel = !state.showAboveLevel), (state.shown = 40), drawList()) },
        state.showAboveLevel ? "Hide jobs that require a higher degree" : `${aboveLevel.toLocaleString()} hidden: require a higher degree`)
      : null;
    listCol.replaceChildren(
      h("div", { class: "results-head" }, h("span", { class: "muted" }, `Found ${items.length.toLocaleString()} job${items.length === 1 ? "" : "s"}`), sortBtn),
      degreeLink,
      ul,
      sentinel
    );
    if (!keepDetail) drawDetail(items.find((j) => j.id === state.selected));
  }

  drawFilters();
  drawList();
  page.replaceChildren(
    pageTitle("Jobs", `${(cache.jobs || []).length.toLocaleString()} open roles from community lists and companies you follow.`),
    h("div", { class: "jobs-top" }, h("label", { class: "search" }, icon("jobs", "sm"), search), filtersBar),
    h("div", { class: "jobs-split" },
      listCol,
      h("div", { class: "detail-wrap" }, h("button", { class: "btn ghost back-btn", onclick: () => page.classList.remove("show-detail") }, icon("left", "sm"), "All jobs"), detailCol)
    )
  );
  // Re-render rows when bookmarks change elsewhere.
  const onStore = (e) => (e.detail.includes("tracker") || e.detail.includes("hiddenJobs")) && drawList({ keepDetail: true });
  document.addEventListener("oa:store", onStore);
  addEventListener("hashchange", () => document.removeEventListener("oa:store", onStore), { once: true });
  return page;
}
