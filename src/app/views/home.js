// Home: welcome band with the daily streak, a get-started checklist, and shortcuts.

import { h, icon, companyLogo, fmtDate, pageTitle, send, toast } from "../ui.js";
import { store, streak } from "../app.js";
import { STREAK_VIEWS } from "../../lib/storage.js";
import { hasStructuredResume } from "../../lib/resume.js";

function steps() {
  const s = store.settings;
  const p = store.profile;
  const prefs = p.preferences || {};
  return [
    { id: "key", ic: "key", title: "Add your AI key", desc: "Bring your own Anthropic, OpenAI, or Gemini key. It stays in your browser.", done: !!s.keys[s.provider], href: "#profile/settings" },
    { id: "resume", ic: "documents", title: "Upload your resume", desc: "OpenApply reads it and fills your profile for you.", done: store.documents.some((d) => d.kind === "resume"), href: "#documents" },
    { id: "profile", ic: "user", title: "Complete your profile", desc: "Add details to autofill more of every application.", done: !!(p.firstName && p.email && p.phone && hasStructuredResume(p)), href: "#profile" },
    { id: "prefs", ic: "target", title: "Set job preferences", desc: "Roles, job types, and locations shape your matches.", done: !!(prefs.roles?.length || prefs.jobTypes?.length), href: "#profile/preferences" },
    { id: "explore", ic: "list", title: "Explore your matches", desc: "Browse jobs picked for you from thousands of listings.", done: Object.keys(store.activity).length > 0, href: "#matches" },
    { id: "apply", ic: "autopilot", title: "Autofill your first application", desc: "Open a posting and let OpenApply fill it. You review and submit.", done: store.tracker.some((a) => a.filledAt || a.status !== "Saved"), href: "#jobs" },
  ];
}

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
    h("div", { class: "home-band" }, h("div", { class: "home-band-inner" }, pageTitle(p.firstName ? `Welcome, ${p.firstName}` : "Welcome to OpenApply", "Here's where your job search stands today."), streakCard)),
    h("div", { class: "home-body" },
      awayNode,
      doneCount < list.length
        ? h("div", { class: "card get-started" },
            h("div", { class: "gs-head" },
              h("div", {}, h("h2", {}, "Get started with OpenApply"), h("p", { class: "muted" }, "Complete a few steps to land your next job.")),
              h("div", { class: "grow" }),
              h("div", { class: "progress" }, h("i", { style: { width: `${(doneCount / list.length) * 100}%` } })),
              h("span", { class: "progress-label" }, `${doneCount}/${list.length}`)
            ),
            stepGrid
          )
        : null,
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
