// Outreach: people to write to about your jobs, inbox-style. Everyone on the left, grouped by where
// they stand (Follow up today, Not emailed yet, Emailed, Replied, No reply); the selected person's
// email on the right. People are found with the AI's web search, or added by name. OpenApply never
// sends email: Compose in Gmail opens a filled-in draft, and Mark as emailed records it. Contacts
// live on each job's tracker entry (app.contacts), changed only through background messages.

import { h, icon, send, toast, modal, field, pageTitle, timeAgo, busy, companyLogo } from "../ui.js";
import { slug } from "./home.js";
import { store } from "../app.js";
import { localNote } from "../local-ai-ui.js";
import { jobKey } from "../../lib/storage.js";
import { groupContacts, gmailComposeUrl, settleNoReply, afterSave, jobLabel } from "../../lib/outreach.js";
import { JOB_TYPES, typeFromTitle } from "../../lib/jobs.js";

const GROUPS = [
  ["due", "Follow up today"],
  ["notEmailed", "Not emailed yet"],
  ["emailed", "Emailed"],
  ["replied", "Replied"],
  ["noReply", "No reply"],
];

// The selected person, and what's typed but not saved yet (kept across re-renders: the page redraws
// whenever the tracker changes, and a redraw mustn't eat a half-written email).
// An email is only written when the user presses Write email or Rewrite: never on opening the tab
// or picking a person (each draft is a paid AI call, and a failed one must not retry by itself).
const state = { url: null, id: null, mode: "first", type: "all", job: "all" }; // type, job: the filters on the left (job is a jobKey)

// A tracked job's type (Internship, New grad, Full-time), from what was saved or else its title.
const jobType = (app) => (JOB_TYPES.includes(app.type) ? app.type : typeFromTitle(jobLabel(app)));
const typed = new Map(); // contactId -> { email?, subject?, body? }
const drafting = new Set(); // contactIds with a draft being written

const school = () => store.profile.school || store.profile.education?.[0]?.school || "";
function kindLabel(c) {
  if (c.kind === "alum") return school() ? `${school()} alum` : "Alum";
  return { recruiter: "Recruiter", "hiring-manager": "Hiring manager", team: "On the team" }[c.kind] || "";
}
const lastAt = (c) => (c.history || []).at(-1)?.at || 0;
function statusLine(c, due) {
  if (due) return `Emailed ${timeAgo(lastAt(c))}, follow up`;
  if (c.status === "Found") return c.composedAt ? "Draft opened in Gmail" : "Not emailed yet";
  return `${c.status} ${timeAgo(lastAt(c))}`;
}

export async function render(ctx, params = []) {
  const now = Date.now();
  if (params[0] && params[1]) {
    const url = store.tracker.find((a) => jobKey(a.url) === params[0])?.url;
    if (url && (state.url !== url || state.id !== params[1])) Object.assign(state, { url, id: params[1], mode: "first" });
  }
  settleAll(now);
  const allGroups = groupContacts(store.tracker, now);
  const everyone = GROUPS.flatMap(([k]) => allGroups[k]);
  // The job type filter: counts per type, and only types someone is filed under.
  const typeCounts = Object.fromEntries(JOB_TYPES.map((t) => [t, everyone.filter((r) => jobType(r.app) === t).length]));
  if (state.type !== "all" && !typeCounts[state.type]) state.type = "all";
  const ofType = (r) => state.type === "all" || jobType(r.app) === state.type;
  // The job filter: each job with people of the picked type, most people first.
  const jobs = [];
  for (const r of everyone.filter(ofType)) {
    const key = jobKey(r.app.url);
    const j = jobs.find((x) => x.key === key);
    if (j) j.n++;
    else jobs.push({ key, app: r.app, n: 1 });
  }
  jobs.sort((a, b) => b.n - a.n || String(a.app.company || "").localeCompare(String(b.app.company || "")));
  if (state.job !== "all" && !jobs.some((j) => j.key === state.job)) state.job = "all";
  const keep = (r) => ofType(r) && (state.job === "all" || jobKey(r.app.url) === state.job);
  const groups = Object.fromEntries(GROUPS.map(([k]) => [k, allGroups[k].filter(keep)]));
  const total = GROUPS.reduce((n, [k]) => n + groups[k].length, 0);
  const all = GROUPS.flatMap(([k]) => groups[k].map((r) => ({ ...r, due: k === "due" })));
  let sel = all.find((r) => r.contact.id === state.id && r.app.url === state.url) || null;
  if (!sel && all.length && (!state.id || !all.some((r) => r.contact.id === state.id))) {
    sel = all[0];
  }
  if (sel) {
    state.url = sel.app.url;
    state.id = sel.contact.id;
  }

  const findBtn = h("button", { class: "btn primary" }, icon("plus", "sm"), "Find people for a job");
  findBtn.onclick = () => findDialog(findBtn, ctx);
  const addBtn = h("button", { class: "btn" }, icon("user", "sm"), "Add someone you know");
  addBtn.onclick = () => addDialog(addBtn, ctx);

  const jobPick = h("select", { id: "out-job", "aria-label": "Filter by job", value: state.job, onchange: (e) => ((state.job = e.target.value), ctx.refresh()) },
    h("option", { value: "all" }, `All jobs (${jobs.reduce((n, j) => n + j.n, 0)})`),
    jobs.map((j) => h("option", { value: j.key }, `${[j.app.company, jobLabel(j.app)].filter(Boolean).join(" · ")} (${j.n})`)));
  const filter = everyone.length
    ? h("div", { class: "out-filters" },
        h("div", { class: "out-filter", role: "group", "aria-label": "Filter by job type" },
          [["all", "All", everyone.length], ...JOB_TYPES.filter((t) => typeCounts[t]).map((t) => [t, t, typeCounts[t]])].map(([id, label, n]) =>
            h("button", { type: "button", class: "filter-pill" + (state.type === id ? " on" : ""), "aria-pressed": String(state.type === id), onclick: () => ((state.type = id), ctx.refresh()) },
              label, h("span", { class: "count-badge" }, n)))),
        jobs.length > 1 || state.job !== "all" ? jobPick : null)
    : null;
  const list = total
    ? h("div", { class: "out-list" },
        GROUPS.filter(([k]) => groups[k].length).map(([k, label]) =>
          h("section", { class: "out-group", "data-group": k },
            h("h3", {}, label, h("span", { class: "count" }, groups[k].length)),
            groups[k].map(({ app, contact }) => row(app, contact, k === "due", ctx))
          )
        )
      )
    : h("div", { class: "card empty-state out-empty" },
        h("h2", {}, "No one to write to yet"),
        h("p", { class: "muted" }, "Pick a job you're tracking and OpenApply finds a recruiter, the likely hiring manager, someone on the team, and alumni of your school, each with the page they were found on.")
      );

  return h("div", { class: "page wide outreach-page" },
    pageTitle("Outreach", "People to write to about your jobs. You review and send every email yourself.", addBtn, findBtn),
    h("div", { class: "out-grid" }, h("div", { class: "out-side" }, filter, list), h("div", { class: "card out-pane" }, sel ? pane(sel.app, sel.contact, sel.due, ctx) : emptyPane(total)))
  );
}

// Followed up a week ago with no answer: No reply (saved, so the tracker shows it too).
function settleAll(now) {
  for (const app of store.tracker) {
    for (const c of app.contacts || []) {
      if (settleNoReply(c, now) !== c) send("outreachUpdate", { url: app.url, contactId: c.id, action: "status", patch: { status: "No reply" } }).catch(() => {});
    }
  }
}

function row(app, c, due, ctx) {
  const on = c.id === state.id && app.url === state.url;
  const badge = kindLabel(c);
  return h("button", {
    class: "out-row" + (on ? " on" : ""),
    "aria-current": on ? "true" : null,
    onclick: () => {
      Object.assign(state, { url: app.url, id: c.id, mode: "first" });
      ctx.refresh();
    },
  },
    h("span", { class: "out-row-top" }, h("strong", {}, c.name), c.title ? h("span", { class: "muted" }, ` · ${c.title}`) : null),
    h("span", { class: "out-row-mid" }, badge ? h("span", { class: "out-badge" }, badge) : null, h("span", { class: "muted small" }, [app.company, jobLabel(app)].filter(Boolean).join(" · "))),
    h("span", { class: "muted small" }, statusLine(c, due))
  );
}

function emptyPane(total) {
  return h("div", { class: "out-pane-empty muted" }, total ? "Pick someone on the left to write to them." : "People you find show up here, with an email written for each.");
}

function pane(app, c, due, ctx) {
  const followUp = state.mode === "followUp" || (c.status === "Emailed" && due && c.draft?.followUp);
  const d = (followUp ? c.draft?.followUp : c.draft) || {};
  const t = typed.get(c.id) || {};
  const keep = (k, v) => typed.set(c.id, { ...(typed.get(c.id) || {}), [k]: v });
  const save = () => {
    const now = typed.get(c.id);
    if (!now) return;
    const patch = {};
    if (now.email !== undefined) patch.email = now.email;
    const text = {};
    if (now.subject !== undefined) text.subject = now.subject;
    if (now.body !== undefined) text.body = now.body;
    if (Object.keys(text).length) patch.draft = followUp ? { followUp: { ...(c.draft?.followUp || {}), ...text } } : text;
    const sent = { ...now };
    send("outreachUpdate", { url: app.url, contactId: c.id, action: "edit", patch })
      .then(() => {
        // Only what was sent is saved; anything typed meanwhile (the next box) stays.
        const left = afterSave(typed.get(c.id), sent);
        if (left) typed.set(c.id, left);
        else typed.delete(c.id);
      })
      .catch((e) => toast(e.message, "err"));
  };

  const email = h("input", { id: "out-email", type: "email", value: t.email ?? c.email ?? "", placeholder: "name@company.com", "aria-label": "Email address" });
  email.oninput = () => keep("email", email.value);
  email.onblur = save;
  const subject = h("input", { id: "out-subject", value: t.subject ?? d.subject ?? "", placeholder: "Subject", "aria-label": "Subject" });
  subject.oninput = () => keep("subject", subject.value);
  subject.onblur = save;
  const body = h("textarea", { id: "out-body", rows: 11, value: t.body ?? d.body ?? "", placeholder: drafting.has(c.id) ? "Writing…" : "Your email", "aria-label": "Email" });
  body.oninput = () => keep("body", body.value);
  body.onblur = save;

  // No email yet for this person (or this follow-up): Write email writes one.
  const writeBtn = !d.body && !drafting.has(c.id) ? h("button", { class: "btn primary" }, icon("sparkle", "sm"), "Write email") : null;
  if (writeBtn) writeBtn.onclick = () => draft(app, c, followUp, ctx);

  const current = () => ({ to: email.value.trim(), subject: subject.value.trim(), body: body.value });
  const compose = h("button", { class: "btn primary" }, icon("mail", "sm"), "Compose in Gmail");
  compose.onclick = () => {
    const m = current();
    if (!m.body.trim()) return toast("Write the email first.", "err");
    save();
    const url = gmailComposeUrl({ ...m, accountIndex: store.settings.inboxAccount?.index || 0 });
    window.open(url, "_blank");
    // Gmail drops very long links, so a long email is shortened in the link.
    if (decodeURIComponent(url.split("&body=")[1] || "").length < m.body.length) toast("The email was too long for a Gmail link, so it was shortened. Use Copy for the full text.", "", 7000);
    send("outreachUpdate", { url: app.url, contactId: c.id, action: "composed" }).catch(() => {});
  };
  const copy = h("button", { class: "btn" }, "Copy");
  copy.onclick = async () => {
    const m = current();
    try {
      await navigator.clipboard.writeText(`${m.subject ? `Subject: ${m.subject}\n\n` : ""}${m.body}`);
      toast("Copied.", "ok");
    } catch {
      toast("Couldn't copy. Select the text and copy it yourself.", "err");
    }
  };
  const rewrite = h("button", { class: "btn" }, "Rewrite");
  rewrite.onclick = () => {
    typed.delete(c.id);
    busy(rewrite, "Writing…", () => send("outreachDraft", { url: app.url, contactId: c.id, followUp: !!followUp }));
  };
  const act = (action, label) => {
    const b = h("button", { class: "btn" }, label);
    b.onclick = () => {
      save();
      busy(b, "Saving…", async () => {
        await send("outreachUpdate", { url: app.url, contactId: c.id, action });
        state.mode = "first";
      });
    };
    return b;
  };
  const main =
    c.status === "Found" ? act("emailed", "Mark as emailed")
    : followUp && c.status === "Emailed" ? act("followedUp", "Mark followed up")
    : null;
  // A reply that came another way (a call, LinkedIn, Inbox check off): recorded by hand, so the
  // person doesn't drift to No reply.
  const replied = ["Emailed", "Followed up", "No reply"].includes(c.status) ? h("button", { class: "btn" }, "Mark replied") : null;
  if (replied) replied.onclick = () => busy(replied, "Saving…", () => send("outreachUpdate", { url: app.url, contactId: c.id, action: "status", patch: { status: "Replied" } }));
  const writeFollowUp = c.status === "Emailed" && !followUp ? h("button", { class: "btn" }, "Write follow-up") : null;
  if (writeFollowUp) writeFollowUp.onclick = () => ((state.mode = "followUp"), ctx.refresh());
  const last = (c.history || []).at(-1);
  const undo = last?.ai && !last.undone ? h("button", { class: "btn" }, "Undo") : null;
  if (undo) undo.onclick = () => busy(undo, "Undoing…", async () => (await send("outreachUpdate", { url: app.url, contactId: c.id, action: "undoReply" }), toast("Moved back.", "ok")));
  const remove = h("button", { class: "btn ghost danger" }, "Remove");
  remove.onclick = () =>
    send("outreachUpdate", { url: app.url, contactId: c.id, action: "delete" })
      .then(() => ((state.id = null), toast(`Removed ${c.name}.`)))
      .catch((e) => toast(e.message, "err"));

  return h("div", { class: "out-person" },
    h("div", { class: "out-head" },
      h("div", {},
        h("h2", {}, c.name),
        h("div", { class: "muted" }, [c.title, app.company].filter(Boolean).join(" at ")),
        h("div", { class: "small" },
          kindLabel(c) ? h("span", { class: "out-badge" }, kindLabel(c)) : null,
          c.source ? h("a", { href: c.source, target: "_blank", rel: "noopener noreferrer", class: "out-source" }, "Where they were found ", icon("external", "sm")) : null,
          h("span", { class: "muted" }, ` · For ${jobLabel(app)}`)
        )
      ),
      h("span", { class: "out-status" }, c.status)
    ),
    c.repliedBy ? h("div", { class: "out-note ok" }, `Replied: "${c.repliedBy.subject || "(no subject)"}". Checked by your inbox.`) : null,
    c.composedAt && (c.status === "Found" || (followUp && c.status === "Emailed")) ? h("div", { class: "out-note" }, `Did you send it? Opened in Gmail ${timeAgo(c.composedAt)}. Press ${c.status === "Found" ? "Mark as emailed" : "Mark followed up"} once it's sent.`) : null,
    followUp ? h("div", { class: "out-note" }, "Follow-up: a short nudge on your first email.") : null,
    field("To", h("div", { class: "out-to" }, email, c.emailGuessed ? h("span", { class: "muted small" }, "unverified guess") : null)),
    field("Subject", subject),
    field("Email", body),
    d.madeBy === "chrome" && d.body ? localNote() : null,
    h("div", { class: "out-actions" }, writeBtn || compose, writeBtn ? null : copy, writeBtn ? null : rewrite, main, replied, writeFollowUp, undo, h("span", { class: "grow" }), remove)
  );
}

function draft(app, c, followUp, ctx) {
  drafting.add(c.id);
  send("outreachDraft", { url: app.url, contactId: c.id, followUp: !!followUp })
    .catch((e) => toast(e.message, "err"))
    .finally(() => {
      drafting.delete(c.id);
      ctx.refresh();
    });
}

// The job picker in both dialogs: your tracked jobs, newest first, as the dashboard's own rows
// (company tile, title, company, stage) with a search box, instead of a plain dropdown.
// pick.value is the selected job's url.
function jobPicker() {
  const jobs = [...store.tracker].sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  const pick = { value: jobs[0]?.url || "" };
  const search = h("input", { type: "search", class: "jp-search", placeholder: "Search your jobs", "aria-label": "Search your jobs" });
  const list = h("div", { class: "jp-list", role: "listbox", "aria-label": "Job" });
  const draw = () => {
    const q = search.value.trim().toLowerCase();
    const shown = jobs.filter((a) => !q || `${jobLabel(a)} ${a.company || ""}`.toLowerCase().includes(q));
    list.replaceChildren(
      ...(shown.length
        ? shown.map((a) => {
            const on = a.url === pick.value;
            const people = (a.contacts || []).length;
            return h("button", {
              type: "button",
              class: "jp-row" + (on ? " on" : ""),
              role: "option",
              "aria-selected": String(on),
              "data-url": a.url,
              onclick: () => ((pick.value = a.url), draw()),
            },
              companyLogo(a.company || jobLabel(a), "sm", { url: a.url, logo: !!a.company }),
              h("span", { class: "jp-text" },
                h("strong", {}, jobLabel(a)),
                h("span", { class: "muted small" }, [a.company, people ? `${people} ${people === 1 ? "person" : "people"}` : ""].filter(Boolean).join(" · "))
              ),
              h("span", { class: "jp-stage" }, h("span", { class: "stage-dot s-" + slug(a.status), "aria-hidden": "true" }), a.status),
              on ? icon("check", "sm") : null
            );
          })
        : [h("div", { class: "muted small jp-empty" }, "No jobs match.")])
    );
  };
  search.oninput = draw;
  draw();
  pick.el = h("div", { class: "jp" }, search, list);
  return pick;
}

function findDialog(btn, ctx) {
  if (!store.tracker.length) return toast("Track a job first: save one from Jobs or Matches, or add it in the Tracker.", "err");
  const pick = jobPicker();
  const body = h("div", { class: "stack" },
    h("p", { class: "muted" }, "Your AI searches the web for a recruiter, the likely hiring manager, someone on the team, and alumni of your school. Each person comes with the page they were found on. Emails are a best guess until you confirm them."),
    h("div", { class: "field" }, h("span", {}, "Job"), pick.el)
  );
  modal("Find people for a job", body, [
    {
      label: "Find people",
      primary: true,
      onClick: () => {
        const url = pick.value;
        const app = store.tracker.find((a) => a.url === url);
        busy(btn, "Finding people…", async () => {
          const before = (app?.contacts || []).length;
          const next = await send("outreachFind", { url, job: { title: app?.title, company: app?.company } });
          const added = (next?.contacts || []).length - before;
          toast(added ? `Found ${added} ${added === 1 ? "person" : "people"}.` : "No new people found for that job. Try adding someone you know.", added ? "ok" : "");
          const first = next?.contacts?.[before];
          if (first) Object.assign(state, { url, id: first.id, mode: "first" });
          ctx.refresh();
        });
      },
    },
  ]);
}

function addDialog(btn, ctx) {
  if (!store.tracker.length) return toast("Track a job first: save one from Jobs or Matches, or add it in the Tracker.", "err");
  const pick = jobPicker();
  const name = h("input", { name: "name", placeholder: "Full name", "aria-label": "Name" });
  const link = h("input", { name: "link", type: "url", placeholder: "https://… (optional)", "aria-label": "Profile link" });
  const body = h("div", { class: "stack" },
    h("p", { class: "muted" }, "Someone you already know of at the company. Your AI looks up their role; a profile link helps."),
    h("div", { class: "field" }, h("span", {}, "Job"), pick.el),
    field("Name", name),
    field("Profile link", link)
  );
  modal("Add someone you know", body, [
    {
      label: "Add",
      primary: true,
      onClick: () => {
        if (!name.value.trim()) {
          toast("Add their name.", "err");
          return false;
        }
        const url = pick.value;
        busy(btn, "Looking them up…", async () => {
          const before = (store.tracker.find((a) => a.url === url)?.contacts || []).length;
          const next = await send("outreachAdd", { url, name: name.value.trim(), profileUrl: link.value.trim() });
          const first = next?.contacts?.[before];
          if (first) Object.assign(state, { url, id: first.id, mode: "first" });
          else toast("They're already on your list for that job.");
          ctx.refresh();
        });
      },
    },
  ]);
}
