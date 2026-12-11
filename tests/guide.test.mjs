// Walkthrough steps, reminders, and side panel tips (src/lib/guide.js).
import { test } from "node:test";
import assert from "node:assert/strict";

globalThis.chrome = { storage: { local: { get: async () => ({}), set: async () => {} } } };
const { setupSteps, tourStep, nextTourStepId, isExperienced, reminders, panelTip, TOUR } = await import("../src/lib/guide.js");
const { STREAK_VIEWS, dayStr } = await import("../src/lib/storage.js");

const DAY = 86400000;
const NOW = new Date(2026, 11, 3, 12, 0).getTime(); // noon
const fresh = () => ({
  settings: { provider: "anthropic", keys: {} },
  profile: {},
  documents: [],
  tracker: [],
  activity: {},
  guide: { tour: "active", step: null, replay: false, dismissed: {}, used: {} },
});
const ids = (state, now = NOW) => reminders(state, now).map((r) => r.id.split(":")[0]);

test("a fresh install isn't experienced; a key, a document, or a tracker entry is", () => {
  assert.equal(isExperienced(fresh()), false);
  assert.equal(isExperienced({ ...fresh(), settings: { provider: "openai", keys: { openai: "sk" } } }), true);
  assert.equal(isExperienced({ ...fresh(), documents: [{ kind: "resume" }] }), true);
  assert.equal(isExperienced({ ...fresh(), tracker: [{ url: "x", status: "Saved" }] }), true);
});

test("the tour starts at the first step and skips steps already done", () => {
  const s = fresh();
  assert.equal(tourStep(s).id, "key");
  s.settings.keys.anthropic = "sk";
  assert.equal(tourStep(s).id, "resume");
  s.documents = [{ kind: "resume", isDefault: true }];
  s.guide.step = "resume";
  assert.equal(tourStep(s).id, "profile"); // resume done: moves on
});

test("a replay shows done steps instead of skipping them", () => {
  const s = fresh();
  s.settings.keys.anthropic = "sk";
  s.guide.replay = true;
  assert.equal(tourStep(s).id, "key");
  assert.equal(tourStep(s).done, true);
});

test("the last step always shows, even when done", () => {
  const s = fresh();
  s.guide.step = "explore";
  s.activity = { [dayStr(NOW)]: ["a"] };
  assert.equal(tourStep(s).id, "explore");
  assert.equal(nextTourStepId("explore"), null);
  assert.equal(nextTourStepId("key"), "resume");
  assert.equal(TOUR.length, 5);
});

test("setupSteps keeps Home's six steps", () => {
  assert.deepEqual(setupSteps(fresh()).map((s) => s.id), ["key", "resume", "profile", "prefs", "explore", "apply"]);
});

test("a refused key comes first and names the new error each time", () => {
  const s = fresh();
  s.settings.keys.anthropic = "sk";
  s.guide.keyError = { at: 5, message: "HTTP 401" };
  s.documents = [{ kind: "resume", isDefault: false }];
  assert.deepEqual(ids(s), ["key-error", "no-default-resume"]);
  s.guide.dismissed = { "key-error:5": 1 };
  assert.deepEqual(ids(s), ["no-default-resume"]);
  s.guide.keyError = { at: 9 };
  assert.equal(ids(s)[0], "key-error");
});

test("no key is only a reminder after the tour", () => {
  const s = fresh();
  assert.ok(!ids(s).includes("no-key"));
  s.guide.tour = "done";
  assert.ok(ids(s).includes("no-key"));
});

test("no key but Chrome's built-in AI is on: a softer reminder, and setup counts the step done", () => {
  const s = fresh();
  s.guide.tour = "done";
  s.aiLocal = { state: "available" };
  assert.ok(ids(s).includes("local-ai"));
  assert.ok(!ids(s).includes("no-key"));
  const r = reminders(s).find((x) => x.id === "local-ai");
  assert.equal(r.title, "Using Chrome's built-in AI");
  assert.equal(r.body, "Add a key for better results.");
  assert.equal(setupSteps(s).find((x) => x.id === "key").done, true);
  s.aiLocal = { state: "downloadable" };
  assert.ok(ids(s).includes("no-key"));
  assert.equal(setupSteps(s).find((x) => x.id === "key").done, false);
});

test("follow-ups group stale applications into one reminder that comes back weekly", () => {
  const s = fresh();
  const old = NOW - 20 * DAY;
  s.tracker = [
    { url: "a", company: "Acme", status: "Applied", appliedAt: old, updatedAt: old },
    { url: "b", company: "Beta", status: "Applied", appliedAt: old, updatedAt: old },
    { url: "c", company: "Cee", status: "Applied", appliedAt: NOW - 3 * DAY, updatedAt: NOW - 3 * DAY },
    { url: "d", company: "Dee", status: "Interviewing", appliedAt: old, updatedAt: old },
  ];
  s.guide.used = { tailor: true, coverLetter: true, autopilot: true };
  s.settings.inboxCheck = true;
  const r = reminders(s, NOW);
  assert.equal(r.length, 1);
  assert.equal(r[0].title, "2 applications haven't moved in 2 weeks");
  s.guide.dismissed = { [r[0].id]: NOW };
  assert.equal(reminders(s, NOW).length, 0);
  assert.equal(reminders(s, NOW + 7 * DAY).length, 1); // next week
  s.tracker = s.tracker.slice(1, 3);
  assert.equal(reminders(s, NOW + 7 * DAY)[0].title, "Heard back from Beta?");
});

test("a recently edited application isn't nagged about", () => {
  const s = fresh();
  s.tracker = [{ url: "a", status: "Applied", appliedAt: NOW - 30 * DAY, updatedAt: NOW - DAY }];
  assert.ok(!ids(s).includes("follow-up"));
});

test("the streak reminder shows late in the day when today isn't done", () => {
  const s = fresh();
  const evening = new Date(2026, 11, 3, 19, 0).getTime();
  s.activity = { [dayStr(evening - DAY)]: Array(STREAK_VIEWS).fill(0).map((_, i) => "j" + i), [dayStr(evening)]: ["x"] };
  assert.ok(!ids(s, NOW).includes("streak")); // noon: too early
  const r = reminders(s, evening).find((x) => x.id.startsWith("streak"));
  assert.equal(r.title, "Keep your 1 day streak");
  assert.equal(r.body, `View ${STREAK_VIEWS - 1} more matches or apply to a job today.`);
  s.activity[dayStr(evening)] = Array(STREAK_VIEWS).fill(0).map((_, i) => "k" + i);
  assert.ok(!ids(s, evening).includes("streak")); // done today
});

test("feature tips wait for a first application and drop off once used or dismissed", () => {
  const s = fresh();
  assert.deepEqual(ids(s), []);
  s.tracker = [{ url: "a", status: "Saved", filledAt: NOW }];
  assert.deepEqual(ids(s), ["try-tailor", "try-cover", "try-autopilot", "try-inbox"]);
  s.guide.used = { tailor: true };
  s.guide.dismissed = { "try-cover": 1 };
  s.settings.inboxCheck = true;
  assert.deepEqual(ids(s), ["try-autopilot"]);
});

test("job list failures show for the day", () => {
  const s = fresh();
  s.jobErrors = ["SimplifyJobs: HTTP 404"];
  assert.equal(reminders(s, NOW)[0].id, `job-lists:${dayStr(NOW)}`);
});

test("side panel: fill tip, then the colors card, then tips; nothing during a queue run", () => {
  const guide = { dismissed: {}, used: {} };
  assert.equal(panelTip({ guide, onJobPage: true, hasFill: false }).id, "panel-fill");
  assert.equal(panelTip({ guide, onJobPage: true, hasFill: true }).id, "panel-colors");
  assert.equal(panelTip({ guide, onJobPage: true, hasFill: true, queueRun: true }), null);
  assert.equal(panelTip({ guide, onJobPage: false, hasFill: false }), null);
  guide.dismissed = { "panel-colors": 1 };
  assert.equal(panelTip({ guide, onJobPage: true, hasFill: true }).id, "panel-tailor");
  guide.used = { tailor: true };
  assert.equal(panelTip({ guide, onJobPage: true, hasFill: true, appliedCount: 1 }), null);
  assert.equal(panelTip({ guide, onJobPage: true, hasFill: true, appliedCount: 3 }).id, "panel-queue");
});

test("side panel: people who applied before the walkthrough skip the first-application tips", () => {
  const guide = { dismissed: {}, used: { tailor: true } };
  assert.equal(panelTip({ guide, onJobPage: true, hasFill: false, experienced: true }), null);
  assert.equal(panelTip({ guide, onJobPage: true, hasFill: true, experienced: true }), null);
});

test("panel copy never promises OpenApply won't submit (Autopilot can, when turned on)", () => {
  const guide = { dismissed: {}, used: {} };
  for (const hasFill of [false, true]) {
    const t = panelTip({ guide, onJobPage: true, hasFill });
    assert.doesNotMatch(t.body, /never submit/i);
    assert.doesNotMatch(t.body, /—/);
  }
});

test("outreach follow-ups: one reminder for everyone due", async () => {
  const { reminders } = await import("../src/lib/guide.js");
  const now = Date.UTC(2026, 11, 10);
  const emailed = (name, daysAgo) => ({ id: name, name, status: "Emailed", history: [{ status: "Found", at: 0 }, { status: "Emailed", at: now - daysAgo * 86400000 }] });
  const state = (contacts) => ({ settings: { keys: { anthropic: "k" }, provider: "anthropic" }, guide: { tour: "done", used: { tailor: true, coverLetter: true, autopilot: true } }, tracker: [{ url: "https://jobs.lever.co/acme/1", status: "Applied", contacts }] });
  const find = (list) => list.find((r) => r.id.startsWith("outreach-follow-up:"));
  const one = find(reminders(state([emailed("Priya Shah", 7), emailed("Dan Ortiz", 3)]), now));
  assert.equal(one.title, "Follow up with Priya Shah?");
  assert.equal(one.action.href, "#outreach");
  assert.equal(one.kind, "follow-up");
  assert.equal(find(reminders(state([emailed("Priya Shah", 7), emailed("Dan Ortiz", 9)]), now)).title, "2 people are due a follow-up");
  assert.equal(find(reminders(state([emailed("Dan Ortiz", 3)]), now)), undefined);
});
