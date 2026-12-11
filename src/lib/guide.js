// The walkthrough and reminders: which setup steps are done, which tour step comes next, and which
// reminder or side panel tip to show. Pure functions over plain state, shared by the dashboard,
// the side panel, and the tests.
//
// state: { settings, profile, documents, tracker, activity, guide, jobErrors }

import { hasStructuredResume } from "./resume.js";
import { computeStreak, dayStr, STREAK_VIEWS } from "./storage.js";
import { normalizeStatus } from "./tracker.js";
import { followUpDue } from "./outreach.js";

const DAY = 86400000;
export const FOLLOW_UP_DAYS = 14;
const STREAK_HOUR = 17; // the streak reminder shows from 5pm

// The get-started checklist on Home. The tour walks through the first five.
export function setupSteps({ settings, profile, documents = [], tracker = [], activity = {}, aiLocal = null }) {
  const p = profile || {};
  const prefs = p.preferences || {};
  return [
    { id: "key", ic: "key", title: "Add your AI key", desc: "Bring your own Anthropic, OpenAI, or Gemini key. It stays in your browser.", done: !!settings?.keys?.[settings.provider] || aiLocal?.state === "available", href: "#profile/settings" },
    { id: "resume", ic: "documents", title: "Upload your resume", desc: "OpenApply reads it and fills your profile for you.", done: documents.some((d) => d.kind === "resume"), href: "#documents" },
    { id: "profile", ic: "user", title: "Complete your profile", desc: "Add details to autofill more of every application.", done: !!(p.firstName && p.email && p.phone && hasStructuredResume(p)), href: "#profile" },
    { id: "prefs", ic: "target", title: "Set job preferences", desc: "Roles, job types, and locations shape your matches.", done: !!(prefs.roles?.length || prefs.jobTypes?.length), href: "#profile/preferences" },
    { id: "explore", ic: "list", title: "Explore your matches", desc: "Browse jobs picked for you from thousands of listings.", done: Object.keys(activity).length > 0, href: "#matches" },
    { id: "apply", ic: "autopilot", title: "Autofill your first application", desc: "Open a posting and let OpenApply fill it. You review and submit.", done: tracker.some((a) => a.filledAt || a.status !== "Saved"), href: "#jobs" },
  ];
}

// Tour steps: where each one goes, what it points at (a data-tour attribute), and what it says.
// auto: the step moves on by itself once its setup step is done.
export const TOUR = [
  // Not auto: Save would move on before they could press Test right next to it.
  // side: the pop-over sits beside its target, so the fields under it stay visible.
  { id: "key", route: "#profile/settings", anchor: "key", auto: false, side: true, title: "Add your AI key", body: "Pick a provider here and paste its key below, then click Save. Test checks that it works. The key stays in this browser. No key? Turn on Chrome's built-in AI below instead." },
  { id: "resume", route: "#documents", anchor: "new-resume", auto: true, title: "Upload your resume", body: "Pick your resume PDF. OpenApply reads it and fills in your profile for you." },
  { id: "profile", route: "#profile", anchor: "profile", auto: false, title: "Check your details", body: "This is what goes into every application. Fix anything the resume import got wrong, then click Next." },
  { id: "prefs", route: "#profile/preferences", anchor: "prefs", auto: true, title: "Tell it what you want", body: "Add the roles, job types, and places you're after. Your matches are picked from these." },
  { id: "explore", route: "#matches", anchor: "matches", auto: false, title: "Try your first application", body: "Open a job and click Apply. It opens in a new tab and the side panel fills the form. It stops at the submit button so you can check everything first." },
];

// Someone who used OpenApply before the walkthrough existed doesn't get it on update.
export function isExperienced({ settings, documents = [], tracker = [] }) {
  return !!(settings?.keys?.[settings.provider] || documents.length || tracker.length);
}

// The step to show: the saved one, unless it's done (and not a replay), then the next one that isn't.
// Returns null when there's nothing left (the tour is over).
export function tourStep(state) {
  const { guide } = state;
  const done = Object.fromEntries(setupSteps(state).map((s) => [s.id, s.done]));
  let i = Math.max(0, TOUR.findIndex((s) => s.id === guide.step));
  for (; i < TOUR.length; i++) {
    const s = TOUR[i];
    // A done step is skipped, except the last (there's nothing after it) and on a replay.
    if (guide.replay || !done[s.id] || i === TOUR.length - 1) return { ...s, index: i, done: done[s.id] };
  }
  return null;
}

export const nextTourStepId = (id) => TOUR[TOUR.findIndex((s) => s.id === id) + 1]?.id || null;

const appliedSince = (a) => a.appliedAt || (a.history || []).find((h) => normalizeStatus(h.status) === "Applied")?.at || 0;

// Reminders, most important first, without the dismissed ones. Each has an id (dismissing it hides
// that id for good; ids that should come back later carry a day or week), a title, a body, and an
// action { label, href }.
export function reminders(state, now = Date.now()) {
  const { settings = {}, profile = {}, documents = [], tracker = [], activity = {}, guide = {}, jobErrors = [], aiLocal = null } = state;
  const out = [];
  const today = dayStr(now);
  const week = Math.floor(now / (7 * DAY));
  const keySet = !!settings.keys?.[settings.provider];

  // Something's broken.
  if (keySet && guide.keyError) {
    out.push({ id: `key-error:${guide.keyError.at}`, kind: "problem", title: "Your AI key isn't working", body: "The last AI request was refused. Check the key and the model in Settings.", action: { label: "Open Settings", href: "#profile/settings" } });
  }
  if (!keySet && guide.tour === "done" && aiLocal?.state === "available") {
    out.push({ id: "local-ai", kind: "feature", title: "Using Chrome's built-in AI", body: "Add a key for better results.", action: { label: "Add a key", href: "#profile/settings" } });
  } else if (!keySet && guide.tour === "done") {
    out.push({ id: "no-key", kind: "problem", title: "Add your AI key", body: "Tailoring, answers, and fit scores need a key from Anthropic, OpenAI, or Google.", action: { label: "Add a key", href: "#profile/settings" } });
  }
  const resumes = documents.filter((d) => d.kind === "resume");
  if (resumes.length && !resumes.some((d) => d.isDefault)) {
    out.push({ id: "no-default-resume", kind: "problem", title: "Pick a default resume", body: "Autofill uploads your default resume. None of yours is set as the default.", action: { label: "Open Documents", href: "#documents" } });
  }
  if (jobErrors.length) {
    out.push({ id: `job-lists:${today}`, kind: "problem", title: "Some job lists didn't load", body: `${jobErrors.length} source${jobErrors.length === 1 ? "" : "s"} failed. Their links may have moved for the new season.`, action: { label: "Check job lists", href: "#profile/settings" } });
  }

  // Applications with no news for two weeks: one reminder for all of them, back each week.
  const stale = tracker.filter((a) => normalizeStatus(a.status) === "Applied" && appliedSince(a) && now - appliedSince(a) >= FOLLOW_UP_DAYS * DAY && now - (a.updatedAt || 0) >= FOLLOW_UP_DAYS * DAY);
  if (stale.length) {
    const one = stale.length === 1 ? stale[0].company || stale[0].title : "";
    out.push({
      id: `follow-up:${week}`,
      kind: "follow-up",
      title: one ? `Heard back from ${one}?` : `${stale.length} applications haven't moved in 2 weeks`,
      body: one ? "It's been two weeks. Update it in the tracker if anything changed." : "Heard back from any of them? Update them in the tracker.",
      action: { label: "Open tracker", href: "#tracker" },
    });
  }

  // Outreach: people emailed a week ago with no answer yet. One reminder for all, back each week.
  const due = tracker.flatMap((a) => (a.contacts || []).filter((c) => followUpDue(c, now)));
  if (due.length) {
    out.push({
      id: `outreach-follow-up:${week}`,
      kind: "follow-up",
      title: due.length === 1 ? `Follow up with ${due[0].name}?` : `${due.length} people are due a follow-up`,
      body: due.length === 1 ? "You emailed a week ago. A short follow-up often gets the reply." : "You emailed them a week ago. A short follow-up often gets the reply.",
      action: { label: "Open Outreach", href: "#outreach" },
    });
  }

  // Streak at risk: late in the day and nothing done today.
  const st = computeStreak(activity, tracker.map((a) => a.appliedAt), now);
  if (st.streak > 0 && !st.todayDone && new Date(now).getHours() >= STREAK_HOUR) {
    const left = STREAK_VIEWS - Math.min(st.todayViews, STREAK_VIEWS);
    out.push({ id: `streak:${today}`, kind: "streak", title: `Keep your ${st.streak} day streak`, body: `View ${left} more match${left === 1 ? "" : "es"} or apply to a job today.`, action: { label: "Browse matches", href: "#matches" } });
  }

  // Features they haven't tried, once they've filled an application.
  if (tracker.some((a) => a.filledAt || a.appliedAt)) {
    const used = guide.used || {};
    if (!used.tailor) out.push({ id: "try-tailor", kind: "feature", title: "Tailor your resume to a job", body: "OpenApply rewrites your resume for each job, using only what's true, and uploads it for you.", action: { label: "Find a job", href: "#matches" } });
    if (!used.coverLetter) out.push({ id: "try-cover", kind: "feature", title: "Write a cover letter in one click", body: "Open a job and click Cover letter. It's written from your resume and the job post.", action: { label: "Find a job", href: "#matches" } });
    if (!used.autopilot) out.push({ id: "try-autopilot", kind: "feature", title: "Line up jobs with Autopilot", body: "Queue jobs and OpenApply fills them one after another. You still review each one.", action: { label: "Open Autopilot", href: "#autopilot" } });
    if (!settings.inboxCheck) out.push({ id: "try-inbox", kind: "feature", title: "Let your inbox update the tracker", body: "Inbox check reads replies from companies you applied to and moves those jobs forward.", action: { label: "Turn it on", href: "#profile/settings" } });
  }
  const dismissed = guide.dismissed || {};
  return out.filter((r) => !dismissed[r.id]);
}

// The one tip the side panel shows, or null. Never during a queue run (it fills on its own).
// hasFill: the page shows a fill result. experienced: they used OpenApply before the walkthrough
// existed (no tour state yet, but a tracker), so the first-application tips are skipped.
export function panelTip({ guide = {}, onJobPage, hasFill, queueRun, experienced, appliedCount = 0 }) {
  if (queueRun || !onJobPage) return null;
  const dismissed = guide.dismissed || {};
  const used = guide.used || {};
  const tips = [];
  if (!experienced) {
    if (hasFill) tips.push({ id: "panel-colors", title: "Here's what OpenApply filled", body: "Green fields came from your profile. Purple ones were answered by AI, so read those. Yellow ones need you. Check everything, then press Submit application below, or Submit on the page." });
    else tips.push({ id: "panel-fill", title: "Fill this application", body: "Click the button at the bottom. OpenApply fills what it can and stops at the submit button so you can review." });
  }
  if (hasFill && !used.tailor) tips.push({ id: "panel-tailor", title: "Tip: tailor your resume", body: "Tailor resume rewrites your resume for this job, using only what's true, and puts it in the form." });
  if (hasFill && !used.autopilot && appliedCount >= 3) tips.push({ id: "panel-queue", title: "Tip: line up more jobs", body: "Paste job links into the Autopilot tab and OpenApply fills them one after another." });
  return tips.find((t) => !dismissed[t.id]) || null;
}

// Replaying the tour shows the side panel's first-application tips again too.
export const REPLAY_RESET = ["panel-fill", "panel-colors"];
