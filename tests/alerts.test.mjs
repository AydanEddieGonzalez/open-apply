// Job alerts: which new jobs are worth a notification, its text, and the seen list.
import { test } from "node:test";
import assert from "node:assert/strict";
import { newAlertJobs, alertText, nextSeen, forYouList } from "../src/lib/alerts.js";

const job = (id, title, company, extra = {}) => ({ id, title, company, url: `https://x.com/${id}`, posted: Date.now(), locations: [], type: "Internship", category: "Software", ...extra });
const run = (jobs, { seen = [], prefs = {}, applied = () => false, hidden = [], ...rest } = {}) =>
  newAlertJobs({ jobs, seen: new Set(seen), prefs, isApplied: applied, hidden: new Set(hidden), ...rest });

test("followed always alert", () => {
  const r = run([job("a", "Designer", "Stripe", { source: "followed" })]);
  assert.equal(r.followed.length, 1);
  assert.equal(r.matches.length, 0);
});

test("matches need a role match and filters", () => {
  const prefs = { roles: ["Software Engineer"], jobTypes: ["Internship"] };
  const r = run([
    job("a", "Software Engineer Intern", "A"),
    job("b", "Software Engineer", "B", { type: "Full-time" }),
    job("c", "Product Designer", "C"),
  ], { prefs });
  assert.deepEqual(r.matches.map((j) => j.id), ["a"]);
});

test("no roles, no matches", () => {
  assert.equal(run([job("a", "Software Engineer Intern", "A")]).matches.length, 0);
});

test("whole-word roles", () => {
  assert.equal(run([job("a", "Maintenance Technician", "A")], { prefs: { roles: ["AI"] } }).matches.length, 0);
  assert.equal(run([job("a", "AI Research Intern", "A")], { prefs: { roles: ["AI"] } }).matches.length, 1);
});

test("seen, applied, hidden excluded", () => {
  const prefs = { roles: ["Engineer"] };
  const jobs = [job("a", "Engineer", "A"), job("b", "Engineer", "B"), job("c", "Engineer", "C"), job("d", "Engineer", "D")];
  const r = run(jobs, { prefs, seen: nextSeen([], [jobs[0]]), applied: (j) => j.id === "b", hidden: ["c"] });
  assert.deepEqual(r.matches.map((j) => j.id), ["d"]);
});

test("openings count once", () => {
  const r = run([job("a", "Engineer", "A", { locations: ["NYC"] }), job("b", "Engineer", "A", { locations: ["NYC"] })], { prefs: { roles: ["Engineer"] } });
  assert.equal(r.matches.length, 1);
});

test("text", () => {
  const f = (id, company) => job(id, "Designer", company, { source: "followed" });
  const m = (id) => job(id, "Engineer", "M" + id);
  assert.equal(alertText({ followed: [f("a", "Stripe"), f("b", "Ramp")], matches: [] }).title, "2 new jobs at companies you follow");
  assert.deepEqual(alertText({ followed: [], matches: [m("1")] }), { title: "1 new match", message: "Engineer · M1" });
  assert.deepEqual(alertText({ followed: [f("a", "Stripe")], matches: [m("1"), m("2"), m("3"), m("4")] }), {
    title: "5 new matches, incl. 1 at Stripe (followed)",
    message: "Designer · Stripe, and 4 more",
  });
  assert.equal(alertText({ followed: [f("a", "Stripe"), f("b", "Ramp")], matches: [m("1")] }).title, "3 new matches, incl. 2 from companies you follow");
  assert.equal(alertText({ followed: [f("a", "Stripe")], matches: [] }).title, "1 new job at a company you follow");
  assert.equal(alertText({ followed: [], matches: [] }), null);
});

test("seen cap", () => {
  const now = Date.now();
  const jobs = Array.from({ length: 20005 }, (_, i) => ({ id: "j" + i, posted: now - i }));
  const seen = nextSeen([], jobs);
  assert.equal(seen.length, 20000);
  assert.ok(seen.includes("j0") && !seen.includes("j20004"));
});

test("a job seen under another id isn't new", () => {
  const seen = nextSeen([], [job("gh:acme:1", "Designer", "Stripe", { source: "followed", url: "https://boards.greenhouse.io/stripe/jobs/1" })]);
  const r = run([job("c:uuid", "Designer", "Stripe", { source: "list", url: "https://boards.greenhouse.io/stripe/jobs/1" })], { seen, followedNames: ["Stripe"] });
  assert.equal(r.followed.length + r.matches.length, 0);
});

test("a followed company's job from a list still alerts as followed", () => {
  const r = run([job("c:1", "Designer", "Stripe", { source: "list" })], { followedNames: ["stripe"] });
  assert.equal(r.followed.length, 1);
});

test("a source the last check didn't have is remembered, not alerted", () => {
  const jobs = [job("a", "Designer", "Acme", { source: "followed", src: "co:greenhouse:acme" }), job("b", "Designer", "Stripe", { source: "followed", src: "co:greenhouse:stripe" })];
  const r = run(jobs, { knownSrcs: new Set(["co:greenhouse:stripe"]) });
  assert.deepEqual(r.followed.map((j) => j.id), ["b"]);
});

test("For you: a just-alerted job leads even outside the job type filter", () => {
  const prefs = { roles: ["Engineer"], jobTypes: ["Internship"] };
  const all = [job("a", "Engineer Intern", "A"), job("b", "Designer", "Stripe", { type: "Full-time", source: "followed" }), job("c", "Engineer", "C", { type: "Full-time" })];
  const ids = forYouList(all, { prefs, isFresh: (j) => j.id === "b" }).map((j) => j.id);
  assert.deepEqual(ids, ["b", "a"]);
  assert.deepEqual(forYouList(all, { prefs, skip: (j) => j.id === "b", isFresh: (j) => j.id === "b" }).map((j) => j.id), ["a"]);
});

test("jobs above your degree level never alert, even from a followed company", () => {
  const phd = job("p", "Research Scientist", "Stripe", { source: "followed", degrees: ["PhD"] });
  const r = run([phd, job("b", "Software Engineer", "Acme", { degrees: ["Bachelor's"] })], { prefs: { roles: ["Software Engineer"] }, degreeLevel: 2 });
  assert.equal(r.followed.length, 0);
  assert.deepEqual(r.matches.map((j) => j.id), ["b"]);
});

test("For you leaves out jobs above your degree level, alerted ones too", () => {
  const phd = job("p", "Research Scientist", "Stripe", { degrees: ["PhD"] });
  const list = forYouList([phd, job("b", "Engineer", "Acme")], { isFresh: (j) => j.id === "p", degreeLevel: 2 });
  assert.deepEqual(list.map((j) => j.id), ["b"]);
});

test("For you with several profiles keeps a job only the second profile matches", () => {
  const a = { jobTypes: ["Full-time"], categories: ["Software"] };
  const b = { jobTypes: ["Internship"], categories: ["Data Science"] };
  const all = [job("ds", "Data Science Intern", "Acme", { category: "Data Science" }), job("x", "Chef", "Acme", { type: "Part-time", category: "Hospitality" })];
  assert.deepEqual(forYouList(all, { prefs: [a, b] }).map((j) => j.id), ["ds"]);
  assert.deepEqual(forYouList(all, { prefs: a }).map((j) => j.id), [], "the first profile alone doesn't match it");
});
