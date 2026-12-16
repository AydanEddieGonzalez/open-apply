// Autopilot: the application queue. Opens each job, tailors, fills, and stops for review
// (unless the user turned on auto-submit).

import { h, icon, companyLogo, send, toast, toggleSwitch, pageTitle, modal, menu } from "../ui.js";
import { store, jobs as loadJobs, multiProfile, profileName, searchPrefs, bestFitId, fitTag, degreeLevel } from "../app.js";
import { jobKey, updateSettings, getProfile } from "../../lib/storage.js";
import { fetchJobDetails, degreeFits } from "../../lib/jobs.js";
import { quickFit } from "../../lib/fit.js";
import { candidates, poolSize, pickBest } from "../../lib/autopick.js";
import { startAutopilot } from "../autopilot-start.js";
import { statusLabel } from "../../lib/queue-labels.js";

// What's typed in the job-links box, kept across re-renders (a queue update redraws the page).
let draft = "";


export async function render(ctx) {
  // Jobs applied to since they were queued drop out (the queue's change redraws this page).
  send("queuePrune").catch(() => {});
  const q = store.queue || { items: [] };
  const s = store.settings;
  const counts = q.items.reduce((m, i) => ((m[i.status] = (m[i.status] || 0) + 1), m), {});
  const done = (counts.applied || 0) + (counts.skipped || 0);
  // Start also retries jobs that errored or were interrupted.
  const startable = (counts.pending || 0) + (counts.error || 0) + (counts.running || 0);
  const savedJobs = store.tracker.filter((a) => a.status === "Saved" && !q.items.some((i) => jobKey(i.url) === jobKey(a.url)));

  const input = h("textarea", { id: "queue-links", rows: 4, placeholder: "Paste job links, one per line", "aria-label": "Job links", value: draft, oninput: () => (draft = input.value) });
  const addLinks = async () => {
    const urls = input.value.split(/\s+/).map((x) => x.trim()).filter((x) => /^https?:\/\//.test(x));
    if (!urls.length) return toast("Paste at least one job link.", "err");
    const before = q.items.length;
    // Cleared before the queue changes: that change redraws the page from the draft.
    const typed = draft;
    draft = "";
    const res = await send("queueSet", { urls }).catch((e) => ((draft = typed), Promise.reject(e)));
    const added = res.items.length - before;
    const applied = res.alreadyApplied ? ` Left out ${res.alreadyApplied} you already applied to.` : "";
    if (!added) {
      draft = typed;
      return toast(res.alreadyApplied ? "You already applied to those jobs." : "Those links are already queued or aren't valid job links.", "err");
    }
    input.value = "";
    toast(`Added ${added} job${added === 1 ? "" : "s"}.${applied}`);
  };

  const setSetting = async (k, v) => {
    store.settings = await updateSettings((s) => ({ ...s, [k]: v }));
    ctx.refresh();
  };

  return h("div", { class: "page" },
    pageTitle("Autopilot", "Queue jobs and OpenApply works through them one at a time in a new tab: tailor, fill, then stop for you.",
      q.running
        ? h("div", { class: "row" },
            h("button", { class: "btn", onclick: () => send("queueNext", { skip: true }) }, "Skip current"),
            h("button", { class: "btn", onclick: () => send("queueStop") }, "Pause")
          )
        : q.paused
          ? h("div", { class: "row" },
              h("button", { class: "btn", onclick: () => send("queueNext", { skip: true }) }, "Skip current"),
              h("button", { class: "btn primary lg", onclick: () => send("queueResume").catch((e) => toast(e.message, "err")) }, icon("autopilot", "sm"), "Resume")
            )
        : startable
          ? h("button", { class: "btn primary lg", "aria-haspopup": multiProfile() ? "menu" : null, onclick: (e) => startWithProfile(e.currentTarget) }, icon("autopilot", "sm"), `Start Autopilot (${startable})`)
          : h("button", { class: "btn lg", disabled: true, title: "Add jobs to the queue first" }, icon("autopilot", "sm"), "Add jobs to start")
    ),
    h("div", { class: "ap-grid" },
      h("div", { class: "card" },
        h("div", { class: "card-head" },
          h("h2", {}, "Queue"),
          h("span", { class: "muted" }, q.items.length ? `${done} of ${q.items.length} done` : ""),
          h("div", { class: "grow" }),
          q.items.length ? h("button", { class: "link danger", onclick: () => confirm("Clear the whole queue?") && send("queueClear") }, "Clear queue") : null
        ),
        q.items.length ? h("div", { class: "progress wide" }, h("i", { style: { width: `${(done / q.items.length) * 100}%` } })) : null,
        q.items.length
          ? h("ul", { class: "queue" }, q.items.map((it, idx) => {
              const current = (q.running || q.paused) && idx === q.currentIndex;
              const parked = it.parked && it.status !== "applied";
              return h("li", { class: current ? "current" : "" },
                companyLogo(it.company || it.title || "?", "sm", { url: it.url, logo: !!it.company }),
                h("div", { class: "grow" },
                  h("a", { href: it.url, target: "_blank", rel: "noopener", class: "strong" }, it.title || it.url),
                  h("div", { class: "muted small" }, it.company || hostOf(it.url)),
                  multiProfile() ? queueProfileTag(it) : null,
                  it.error ? h("div", { class: "small err" }, it.error) : null,
                  it.note && it.status === "running" ? h("div", { class: "small need" }, it.note) : null,
                  it.summary?.missing?.length ? h("div", { class: "small need" }, "Needs you: " + it.summary.missing.slice(0, 3).join("; ")) : null
                ),
                parked ? h("button", { class: "btn small", onclick: () => send("queueFocus", { url: it.url }).catch((e) => toast(e.message, "err")) }, "Open tab") : null,
                h("span", { class: "status-pill q-" + it.status }, statusLabel(it, q)),
                multiProfile() && !current && it.status !== "applied" ? rowMenu(it) : null,
                h("button", { class: "icon-btn", "aria-label": "Remove from queue", title: "Remove", onclick: () => send("queueRemove", { url: it.url }) }, icon("x"))
              );
            }))
          : h("div", { class: "empty-inline" }, icon("autopilot", "xl"), h("p", {}, "Your queue is empty. Add jobs from Matches or Jobs with \"Add to Autopilot\", or paste links."))
      ),
      h("div", { class: "stack" },
        h("div", { class: "card" },
          h("h2", {}, "Add jobs"),
          h("button", { class: "btn primary block ap-best", onclick: () => bestMatchesDialog() }, icon("target", "sm"), "Add best matches"),
          h("p", { class: "muted small ap-or" }, "Picks your best-fitting matches by fit score. Or paste links:"),
          input,
          h("div", { class: "row" },
            h("button", { class: "btn", onclick: addLinks }, "Add links"),
            savedJobs.length
              ? h("button", { class: "btn", onclick: async () => {
                  const before = q.items.length;
                  const added = (await send("queueSet", { items: savedJobs.map((a) => ({ url: a.url, title: a.title, company: a.company })) })).items.length - before;
                  toast(`Added ${added} saved job${added === 1 ? "" : "s"}.`);
                } }, `Add ${savedJobs.length} saved job${savedJobs.length === 1 ? "" : "s"}`)
              : null
          )
        ),
        h("div", { class: "card" },
          h("h2", {}, "How Autopilot behaves"),
          settingRow("Tailor in Autopilot", "Rewrites your resume for each queued job before filling.", s.autoTailor, (v) => setSetting("autoTailor", v)),
          settingRow("Answer custom questions with AI", "Anything it can't answer truthfully is left for you.", s.answerCustomQuestions, (v) => setSetting("answerCustomQuestions", v)),
          settingRow("Move on when a job needs me", "A job it can't finish (a sign-in, a required answer) stays open in its own tab for later, and the next job opens in a new tab.", s.queueMoveOn, (v) => setSetting("queueMoveOn", v)),
          settingRow("Submit when nothing is missing", "Off means Autopilot always stops at the submit button for your review.", s.autoSubmit, (v) => setSetting("autoSubmit", v), true)
        )
      )
    )
  );
}

// Start: with one profile it starts at once. With more, it asks which profile first, and the click on
// the pick starts the run (that click has to make the run's tab and open its side panel).
function startWithProfile(btn) {
  const start = (profileChoice) => startAutopilot(send, { profileChoice, onError: (m) => toast(m, "err") });
  if (!multiProfile()) return start("best");
  menu(btn, [
    { label: "Best fit for each job", onClick: () => start("best") },
    ...store.profiles.list.map((p) => ({ label: p.name, onClick: () => start(p.id) })),
  ], { heading: "Use:" });
}

// A queued job's profile (2+ profiles). Before Start, a job with none yet gets its best fit then.
function queueProfileTag(it) {
  const name = profileName(it.profileId);
  return h("span", { class: "profile-tag", title: "Profile for this job" }, name || "Best fit");
}

// The row's menu: Change profile lists the profiles; the pick sticks even when Start picks another.
function rowMenu(it) {
  const label = `More for ${it.title || "this job"}`;
  const btn = h("button", { class: "icon-btn", "aria-label": label, "aria-haspopup": "menu", title: "More" }, icon("kebab"));
  const setProfile = (profileId) =>
    send("queueSetProfile", { url: it.url, profileId })
      .then(() => toast(`Using ${profileName(profileId)} for this job.`, "ok"))
      .catch((e) => toast(e.message, "err"));
  btn.onclick = () =>
    menu(btn, [{ label: "Change profile", onClick: () =>
      menu(btn, store.profiles.list.map((p) => ({ label: (p.id === it.profileId ? "✓ " : "") + p.name, onClick: () => setProfile(p.id) })), { heading: "Use for this job:" }),
    }]);
  return btn;
}

function hostOf(url) {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

function settingRow(title, desc, on, onChange, warn = false) {
  return h("div", { class: "setting-row " + (warn && on ? "warn" : "") }, h("div", { class: "grow" }, h("strong", {}, title), h("div", { class: "muted small" }, desc)), toggleSwitch(on, onChange, title));
}

// ---------- Add best matches ----------
// Scores your top matches (a saved AI fit score when there is one, else the instant estimate from
// the posting) and adds the best ones to the queue after you check the list.
const pick = { n: 10, min: 60 };

const htmlText = (html) => (html ? new DOMParser().parseFromString(html, "text/html").body.textContent || "" : "");

// Runs fn over items, a few at a time (each fetches a posting).
async function inBatches(items, size, fn) {
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(size, items.length) }, async () => {
    while (i < items.length) await fn(items[i++]);
  }));
}

async function scoreJob(job, profile) {
  try {
    const art = await send("getArtifacts", { url: job.url });
    if (art?.match?.score != null) return { job, score: art.match.score, ai: true };
  } catch {}
  try {
    const d = await fetchJobDetails(job);
    const text = htmlText(d?.html || "");
    // The list row had no description: now that the posting is read, check the degree again.
    const level = degreeLevel();
    if (!degreeFits(job, level, text)) return { job, score: null, ai: false, aboveLevel: true };
    const q = quickFit(job, text, profile, { degreeLevel: level });
    return { job, score: q?.score ?? null, ai: false };
  } catch {
    return { job, score: null, ai: false };
  }
}

function bestMatchesDialog() {
  const profile = store.profile;
  const count = h("select", { id: "ap-pick-n", value: String(pick.n), onchange: (e) => (pick.n = +e.target.value) }, [5, 10, 15, 20, 25].map((n) => h("option", { value: n }, `${n} jobs`)));
  const min = h("select", { id: "ap-pick-min", value: String(pick.min), onchange: (e) => (pick.min = +e.target.value) },
    [[0, "Any fit"], [50, "50 or higher"], [60, "60 or higher"], [70, "70 or higher (strong)"], [80, "80 or higher"]].map(([v, t]) => h("option", { value: v }, t)));
  const status = h("p", { class: "muted small ap-pick-status", role: "status" });
  const results = h("div", { class: "ap-pick-results" });
  const find = h("button", { class: "btn primary" }, "Find matches");
  const add = h("button", { class: "btn primary", hidden: true }, "Add to Autopilot");
  let picks = [];

  find.onclick = async () => {
    if (!profile.resumeText && !profile.skills?.length) return (status.textContent = "Upload your resume first, so your fit can be scored.");
    find.disabled = true;
    add.hidden = true;
    results.replaceChildren();
    try {
      status.textContent = "Loading your matches…";
      const cache = await loadJobs();
      const pool = candidates({ jobs: cache?.jobs || [], tracker: store.tracker, hidden: store.hidden, queue: store.queue?.items || [], prefs: searchPrefs(), limit: poolSize(pick.n), degreeLevel: degreeLevel() });
      if (!pool.length) return (status.textContent = "No new matches to add. Check your job preferences, or refresh jobs in Settings.");
      let done = 0;
      const scored = [];
      status.textContent = `Scoring ${pool.length} jobs…`;
      // With 2+ profiles each job is scored with its best-fit profile's view, and queued with it.
      const views = new Map();
      const viewOf = (id) => {
        if (!views.has(id)) views.set(id, getProfile({ profileId: id }).catch(() => profile));
        return views.get(id);
      };
      await inBatches(pool, 6, async (job) => {
        const profileId = multiProfile() ? bestFitId(job) : "";
        const s = await scoreJob(job, profileId ? await viewOf(profileId) : profile);
        scored.push(profileId ? { ...s, profileId } : s);
        status.textContent = `Scoring ${pool.length} jobs… ${++done} done`;
      });
      picks = pickBest(scored, pick);
      // Postings that turned out to require a higher degree than yours were dropped, not unreadable.
      const above = scored.filter((s) => s.aboveLevel).length;
      const aboveNote = above ? ` ${above} needed a higher degree than yours.` : "";
      if (!picks.length) return (status.textContent = (pick.min ? `None of your top ${pool.length} matches scored ${pick.min} or higher. Try a lower fit.` : above ? `None of your top ${pool.length} matches fit.` : `None of your top ${pool.length} matches could be scored: their postings couldn't be read.`) + aboveNote);
      status.textContent = picks.length < pick.n
        ? (pick.min ? `${picks.length} of your top ${pool.length} matches scored ${pick.min} or higher.` : `${picks.length} of your top ${pool.length} matches could be scored (the rest have no posting to read).`)
        : `Your ${picks.length} best fits. Uncheck any you don't want.`;
      if (picks.length < pick.n) status.textContent += aboveNote;
      results.replaceChildren(h("ul", { class: "ap-picks" }, picks.map((p, i) =>
        h("li", {},
          h("input", { type: "checkbox", id: `ap-pick-${i}`, checked: true, onchange: (e) => ((p.off = !e.target.checked), sync()) }),
          h("label", { for: `ap-pick-${i}` },
            companyLogo(p.job.company || "?", "sm", { url: p.job.url }),
            h("span", { class: "grow ap-pick-text" }, h("strong", {}, p.job.title), h("span", { class: "muted small" }, p.job.company), p.profileId ? fitTag(p.job) : null),
            h("span", { class: "ap-score" + (p.score >= 70 ? " good" : p.score >= 45 ? " ok" : ""), title: p.ai ? "AI fit score" : "Instant fit estimate" }, p.score)))
      )));
      sync();
    } catch (e) {
      status.textContent = e.message;
    } finally {
      find.disabled = false;
      find.textContent = "Find again";
    }
  };
  function sync() {
    const n = picks.filter((p) => !p.off).length;
    add.hidden = !picks.length;
    add.disabled = !n;
    add.textContent = `Add ${n} to Autopilot`;
  }
  add.onclick = async () => {
    const chosen = picks.filter((p) => !p.off);
    add.disabled = true;
    try {
      await send("queueSet", { items: chosen.map((p) => ({ url: p.job.url, title: p.job.title, company: p.job.company, ...(p.profileId ? { profileId: p.profileId } : {}) })) });
      toast(`Added ${chosen.length} job${chosen.length === 1 ? "" : "s"} to Autopilot.`, "ok");
      body.closest("dialog")?.close();
    } catch (e) {
      status.textContent = e.message;
      add.disabled = false;
    }
  };
  const body = h("div", { class: "ap-pick" },
    h("p", { class: "muted small" }, "Scores your top matches against your resume and picks the best fits. A job you've opened uses its AI fit score; the rest use the instant estimate."),
    h("div", { class: "ap-pick-fields" },
      h("label", { class: "field" }, h("span", {}, "How many"), count),
      h("label", { class: "field" }, h("span", {}, "Fit"), min)),
    h("div", { class: "row" }, find),
    status,
    results,
    h("div", { class: "row end" }, add));
  modal("Add best matches", body);
}
