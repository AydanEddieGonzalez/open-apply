// Autopilot: the application queue. Opens each job, tailors, fills, and stops for review
// (unless the user turned on auto-submit).

import { h, icon, companyLogo, send, toast, toggleSwitch, pageTitle } from "../ui.js";
import { store } from "../app.js";
import { jobKey, saveSettings } from "../../lib/storage.js";

// What's typed in the job-links box, kept across re-renders (a queue update redraws the page).
let draft = "";

const LABELS = { pending: "Queued", running: "Filling", review: "Waiting for you", applied: "Applied", skipped: "Skipped", error: "Needs attention" };

export async function render(ctx) {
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
    const added = (await send("queueSet", { urls }).catch((e) => ((draft = typed), Promise.reject(e)))).items.length - before;
    if (!added) {
      draft = typed;
      return toast("Those links are already queued or aren't valid job links.", "err");
    }
    input.value = "";
    toast(`Added ${added} job${added === 1 ? "" : "s"}.`);
  };

  const setSetting = async (k, v) => {
    store.settings = { ...store.settings, [k]: v };
    await saveSettings(store.settings);
    ctx.refresh();
  };

  return h("div", { class: "page" },
    pageTitle("Autopilot", "Queue jobs and OpenApply works through them one at a time in a new tab: tailor, fill, then stop for you.",
      q.running
        ? h("div", { class: "row" },
            h("button", { class: "btn", onclick: () => send("queueNext", { skip: true }) }, "Skip current"),
            h("button", { class: "btn", onclick: () => send("queueStop") }, "Pause")
          )
        : startable
          ? h("button", { class: "btn primary lg", onclick: () => send("queueStart") }, icon("autopilot", "sm"), `Start Autopilot (${startable})`)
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
              const current = q.running && idx === q.currentIndex;
              return h("li", { class: current ? "current" : "" },
                companyLogo(it.company || it.title || "?", "sm", { url: it.url, logo: !!it.company }),
                h("div", { class: "grow" },
                  h("a", { href: it.url, target: "_blank", rel: "noopener", class: "strong" }, it.title || it.url),
                  h("div", { class: "muted small" }, it.company || hostOf(it.url)),
                  it.error ? h("div", { class: "small err" }, it.error) : null,
                  it.note && it.status === "running" ? h("div", { class: "small need" }, it.note) : null,
                  it.summary?.missing?.length ? h("div", { class: "small need" }, "Needs you: " + it.summary.missing.slice(0, 3).join("; ")) : null
                ),
                h("span", { class: "status-pill q-" + it.status }, current && it.status === "review" ? LABELS.review : LABELS[it.status] || it.status),
                h("button", { class: "icon-btn", "aria-label": "Remove from queue", title: "Remove", onclick: () => send("queueRemove", { url: it.url }) }, icon("x"))
              );
            }))
          : h("div", { class: "empty-inline" }, icon("autopilot", "xl"), h("p", {}, "Your queue is empty. Add jobs from Matches or Jobs with \"Add to Autopilot\", or paste links."))
      ),
      h("div", { class: "stack" },
        h("div", { class: "card" },
          h("h2", {}, "Add jobs"),
          input,
          h("div", { class: "row" },
            h("button", { class: "btn primary", onclick: addLinks }, "Add links"),
            savedJobs.length
              ? h("button", { class: "btn", onclick: async () => {
                  await send("queueSet", { items: savedJobs.map((a) => ({ url: a.url, title: a.title, company: a.company })) });
                  toast(`Added ${savedJobs.length} saved job${savedJobs.length === 1 ? "" : "s"}.`);
                } }, `Add ${savedJobs.length} saved job${savedJobs.length === 1 ? "" : "s"}`)
              : null
          )
        ),
        h("div", { class: "card" },
          h("h2", {}, "How Autopilot behaves"),
          settingRow("Tailor my resume for each job", "Rewrites your resume for the posting before filling.", s.autoTailor, (v) => setSetting("autoTailor", v)),
          settingRow("Answer custom questions with AI", "Anything it can't answer truthfully is left for you.", s.answerCustomQuestions, (v) => setSetting("answerCustomQuestions", v)),
          settingRow("Submit when nothing is missing", "Off means Autopilot always stops at the submit button for your review.", s.autoSubmit, (v) => setSetting("autoSubmit", v), true)
        )
      )
    )
  );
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
