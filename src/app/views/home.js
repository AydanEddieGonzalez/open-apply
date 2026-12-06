// Home: welcome band with the daily streak, a get-started checklist, your pipeline in numbers,
// what to do next (the same reminders the corner card shows elsewhere), and shortcuts.

import { h, icon, companyLogo, fmtDate, pageTitle, send, toast, checkEmailButton } from "../ui.js";
import { store, streak } from "../app.js";
import { STREAK_VIEWS } from "../../lib/storage.js";
import { setupSteps } from "../../lib/guide.js";
import { pipelineStats, normalizeStatus } from "../../lib/tracker.js";
import { startTour, reminderCard, currentReminders } from "../guide-ui.js";

const steps = () => setupSteps(store);

// "While you were away": jobs the inbox check moved since the card was last dismissed.
// Everything in a row comes from an email, so it is only ever set as text.
async function awayCard(ctx) {
  let seenAt;
  try {
    seenAt = (await send("inboxState"))?.seenAt || 0;
  } catch {
    return null;
  }
  const moves = [];
  for (const a of store.tracker) {
    const checks = Array.isArray(a.aiChecks) ? a.aiChecks : [];
    checks.forEach((c, i) => {
      if (c && c.at > seenAt) moves.push({ a, c, last: i === checks.length - 1 });
    });
  }
  if (!moves.length) return null;
  moves.sort((x, y) => y.c.at - x.c.at);

  const undo = async (a, c) => {
    try {
      await send("inboxUndo", { url: a.url });
      toast(`Moved back to ${c.prevStatus || "the last stage"}.`);
      ctx.refresh();
    } catch (e) {
      toast(e.message || "Couldn't undo that.", "err");
    }
  };
  const card = h("div", { class: "card away-card" },
    h("div", { class: "card-head" }, h("h2", {}, "While you were away"), h("div", { class: "grow" }),
      h("button", {
        class: "btn small",
        onclick: () => {
          card.remove();
          send("inboxSeen").catch(() => {});
        },
      }, "Got it")
    ),
    h("ul", { class: "mini-list" }, moves.map(({ a, c, last }) =>
      h("li", {},
        companyLogo(a.company, "sm", { url: a.url }),
        h("div", { class: "grow" },
          h("div", { class: "strong" }, `${a.company || a.title || a.url} · ${c.status}`),
          c.reason ? h("div", { class: "muted small" }, c.reason) : null
        ),
        last ? h("button", { class: "btn small", onclick: () => undo(a, c) }, "Undo") : null
      )
    ))
  );
  return card;
}

export async function render(ctx) {
  const awayNode = await awayCard(ctx);
  const p = store.profile;
  const st = streak();
  const list = steps();
  const doneCount = list.filter((x) => x.done).length;
  const weekDay = Math.min(st.streak, 7);

  const streakCard = h("div", { class: "card streak-card" },
    h("div", { class: "streak-top" },
      h("div", { class: "streak-count " + (st.todayDone ? "lit" : "") }, icon("flame", "flame"), h("span", {}, `${st.streak} day streak`)),
      h("div", { class: "grow" }),
      h("a", { class: "btn", href: "#profile/preferences" }, icon("gear", "sm"), "Match preferences"),
      h("a", { class: "btn primary", href: "#matches" }, "Browse matches")
    ),
    h("div", { class: "streak-bottom" },
      h("div", { class: "streak-goal" }, icon("flame", "sm"),
        st.todayDone
          ? "You kept your streak going today. Nice."
          : `View ${STREAK_VIEWS - Math.min(st.todayViews, STREAK_VIEWS)} more match${STREAK_VIEWS - st.todayViews === 1 ? "" : "es"} or apply to a job to ${st.streak ? "keep" : "start"} your streak!`
      ),
      h("div", { class: "grow" }),
      h("div", { class: "progress", role: "progressbar", "aria-valuemin": "0", "aria-valuemax": "7", "aria-valuenow": String(weekDay) }, h("i", { style: { width: `${(weekDay / 7) * 100}%` } })),
      h("span", { class: "progress-label" }, `day ${weekDay}/7`)
    )
  );

  // Keep the natural order (done steps stay in place, checked off) so the list doesn't reshuffle as you go.
  const stepGrid = h("div", { class: "steps" },
    list.map((x) =>
      h("a", { class: "step " + (x.done ? "done" : ""), href: x.href },
        h("span", { class: "step-ic" }, icon(x.ic)),
        h("span", { class: "step-text" }, h("strong", {}, x.title), h("span", {}, x.desc)),
        x.done ? icon("checkCircle", "ok") : icon("right", "sm")
      )
    )
  );

  const recent = store.tracker.slice(0, 5);
  const queued = (store.queue?.items || []).filter((i) => i.status === "pending").length;

  return h("div", { class: "home" },
    h("div", { class: "home-band" }, h("div", { class: "home-band-inner" }, pageTitle(p.firstName ? `Welcome, ${p.firstName}` : "Welcome to OpenApply", "Here's where your job search stands today.", checkEmailButton(ctx)), streakCard)),
    h("div", { class: "home-body" },
      awayNode,
      doneCount < list.length
        ? h("div", { class: "card get-started" },
            h("div", { class: "gs-head" },
              h("div", {}, h("h2", {}, "Get started with OpenApply"), h("p", { class: "muted" }, "Complete a few steps to land your next job.")),
              h("div", { class: "grow" }),
              store.guide?.tour !== "active" ? h("button", { class: "btn small gs-tour", onclick: () => startTour() }, "Show me around") : null,
              h("div", { class: "progress" }, h("i", { style: { width: `${(doneCount / list.length) * 100}%` } })),
              h("span", { class: "progress-label" }, `${doneCount}/${list.length}`)
            ),
            stepGrid
          )
        : null,
      upNextCard(ctx),
      pipelineCard(),
      h("div", { class: "card split-card" },
        h("div", { class: "split-text" },
          h("h2", {}, "Let Autopilot fill applications for you"),
          h("p", { class: "muted" }, "Queue jobs and OpenApply opens each one, tailors your resume, answers questions truthfully, and fills the form. It stops for your review before anything is submitted."),
          h("div", { class: "row" }, h("a", { class: "btn primary", href: "#autopilot" }, queued ? `Open Autopilot (${queued} queued)` : "Open Autopilot"), h("a", { class: "btn", href: "#jobs" }, "Find jobs to queue"))
        ),
        h("div", { class: "split-visual", "aria-hidden": "true" },
          ["Software Engineer Intern", "Data Science Intern", "ML Engineer, New Grad"].map((t, i) =>
            h("div", { class: "mini-job" }, h("span", { class: "mini-check " + (i < 2 ? "on" : "") }, i < 2 ? icon("check", "sm") : null), h("span", { class: "mini-logo", style: { background: ["#2f6f5e", "#3b5f9e", "#9a3f62"][i] } }), h("span", { class: "mini-title" }, t), h("span", { class: "mini-pill" }, i === 0 ? "Filled" : i === 1 ? "Filling" : "Queued"))
          )
        )
      ),
      h("div", { class: "card" },
        h("div", { class: "card-head" }, h("h2", {}, "Recent applications"), h("a", { class: "link", href: "#tracker" }, "Open tracker")),
        recent.length
          ? h("ul", { class: "mini-list" }, recent.map((a) =>
              h("li", {}, companyLogo(a.company, "sm", { url: a.url }), h("div", { class: "grow" }, h("div", { class: "strong" }, a.title || a.url), h("div", { class: "muted small" }, a.company || "")), h("span", { class: "status-pill s-" + slug(a.status) }, a.status), h("span", { class: "muted small nowrap" }, fmtDate(a.appliedAt || a.updatedAt)))
            ))
          : h("p", { class: "muted" }, "Nothing yet. Jobs you save or apply to show up here.")
      )
    )
  );
}

export const slug = (s) => (s || "").toLowerCase().replace(/[^a-z]+/g, "-");

// What to do next: the reminders (problems first, then follow-ups, streak, things to try).
// Hidden during the tour, which is already saying what to do.
function upNextCard(ctx) {
  if (store.guide?.tour === "active") return null;
  const list = currentReminders().slice(0, 3);
  if (!list.length) return null;
  const card = h("div", { class: "card" },
    h("div", { class: "card-head" }, h("h2", {}, "Up next")),
    h("div", {}, list.map((r) => reminderCard(r, { onDone: () => ctx.refresh() })))
  );
  return card;
}

// Your search in numbers, once there's something to count.
const STAGE_COLORS = { Saved: "var(--line-strong)", Applied: "var(--brand)", Screen: "var(--info-ink)", Interviewing: "var(--ai)", Offer: "var(--need)", Accepted: "var(--brand-ink)", Rejected: "var(--danger)", Archived: "var(--muted)" };
function pipelineCard() {
  const apps = store.tracker;
  if (!apps.length) return null;
  const s = pipelineStats(apps);
  const counts = {};
  for (const a of apps) counts[normalizeStatus(a.status)] = (counts[normalizeStatus(a.status)] || 0) + 1;
  const stages = Object.keys(STAGE_COLORS).filter((k) => counts[k]);
  const week = Date.now() - 7 * 86400000;
  const thisWeek = apps.filter((a) => a.appliedAt >= week).length;
  const tile = (label, value) => h("div", { class: "stat" }, h("div", { class: "stat-n" }, value), h("div", { class: "stat-label" }, label));
  return h("div", { class: "card" },
    h("div", { class: "card-head" }, h("h2", {}, "Your search"), h("div", { class: "grow" }), h("a", { class: "link", href: "#tracker" }, "Open tracker")),
    h("div", { class: "home-stats" },
      tile("Applied", s.applied),
      tile("This week", thisWeek),
      tile("Response rate", s.applied ? `${Math.round(s.responseRate * 100)}%` : "–"),
      tile("Interviews", s.interviews)
    ),
    h("div", { class: "stage-bar", role: "img", "aria-label": stages.map((k) => `${counts[k]} ${k}`).join(", ") },
      stages.map((k) => h("i", { style: { flex: String(counts[k]), background: STAGE_COLORS[k] } }))
    ),
    h("div", { class: "stage-legend" }, stages.map((k) => h("span", {}, h("i", { style: { background: STAGE_COLORS[k] } }), h("b", {}, counts[k]), k)))
  );
}
