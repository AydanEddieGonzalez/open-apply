// Autopilot's "Add best matches": which jobs get scored, and which are picked.
import { test } from "node:test";
import assert from "node:assert/strict";
import { candidates, poolSize, pickBest } from "../src/lib/autopick.js";

const job = (id, extra = {}) => ({ id, url: `https://boards.greenhouse.io/acme/jobs/${id}`, title: "Software Engineer Intern", company: "Acme", type: "Internship", category: "Software", locations: ["Remote"], posted: 1000 + Number(id), ...extra });

test("candidates skip tracked, queued, and hidden jobs, and stop at the limit", () => {
  const jobs = ["1", "2", "3", "4", "5"].map((id) => job(id));
  const out = candidates({
    jobs,
    tracker: [{ url: "https://boards.greenhouse.io/acme/jobs/1?gh_src=x" }],
    queue: [{ url: "https://boards.greenhouse.io/acme/jobs/2" }],
    hidden: ["3"],
    prefs: {},
    limit: 1,
  });
  assert.deepEqual(out.map((j) => j.id), ["5"], "the newest remaining, one of them");
  assert.equal(candidates({ jobs, prefs: { jobTypes: ["Full-time"] } }).length, 0, "only jobs that fit the preferences");
});

test("candidates skip a job you applied to through another link", () => {
  const jobs = [job("1"), job("2", { title: "Data Intern" })];
  const out = candidates({ jobs, tracker: [{ url: "https://acme.com/careers/swe", title: "Software Engineer Intern", company: "Acme", status: "Applied" }], prefs: {} });
  assert.deepEqual(out.map((j) => j.id), ["2"]);
});

test("pool size gives enough to choose from without fetching hundreds", () => {
  assert.equal(poolSize(5), 20);
  assert.equal(poolSize(10), 30);
  assert.equal(poolSize(25), 60);
});

test("the best n at or above the minimum fit, best first; unscored jobs are left out", () => {
  const s = (id, score, ai = false) => ({ job: job(id), score, ai });
  const scored = [s("1", 55), s("2", 82), s("3", null), s("4", 71, true), s("5", 71), s("6", 40)];
  assert.deepEqual(pickBest(scored, { n: 3, min: 50 }).map((p) => p.job.id), ["2", "4", "5"], "a tie goes to the AI score");
  assert.deepEqual(pickBest(scored, { n: 10, min: 70 }).map((p) => p.job.id), ["2", "4", "5"]);
  assert.deepEqual(pickBest(scored, { n: 10, min: 90 }), []);
});

test("a role posted several times takes one place in the pool, not one per posting", () => {
  const same = (id, posted) => ({ id, url: `https://jobs.lever.co/acme/${id}`, title: "Software Engineer Intern", company: "Acme", locations: ["NYC"], type: "Internship", category: "Software", posted });
  const pool = candidates({ jobs: [same("1", 1), same("2", 3), same("3", 2)], limit: 10 });
  assert.deepEqual(pool.map((j) => j.id), ["2"], "the newest posting");
});

test("candidates leave out jobs above your degree level", () => {
  const jobs = [job("1", { title: "Data Scientist", degrees: ["Master's"] }), job("2", { degrees: ["Bachelor's"] })];
  assert.deepEqual(candidates({ jobs, degreeLevel: 2 }).map((j) => j.id), ["2"]);
  assert.equal(candidates({ jobs, degreeLevel: null }).length, 2);
});

test("candidates with several profiles keep a job only the second profile matches", () => {
  const a = { jobTypes: ["Full-time"] };
  const b = { jobTypes: ["Internship"], categories: ["Data Science"] };
  const jobs = [job("1", { title: "Data Science Intern", category: "Data Science" }), job("2", { type: "Part-time" })];
  assert.deepEqual(candidates({ jobs, prefs: [a, b] }).map((j) => j.id), ["1"]);
  assert.equal(candidates({ jobs, prefs: a }).length, 0, "the first profile alone doesn't match it");
});
