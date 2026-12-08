// Tracker stages, job paths through the pipeline, the flow chart's data, and the summary numbers.
import { test } from "node:test";
import assert from "node:assert/strict";
import { normalizeStatus, jobPath, flowData, pipelineStats, withHistory, GHOST_DAYS, appliedMatcher, postingId } from "../src/lib/tracker.js";

const NOW = Date.UTC(2026, 11, 1);
const DAY = 86400000;
const app = (status, extra = {}) => ({ url: "https://a.co/" + Math.random(), status, appliedAt: NOW - 5 * DAY, ...extra });

test("old statuses map onto the new stages", () => {
  assert.equal(normalizeStatus("OA / Assessment"), "Screen");
  assert.equal(normalizeStatus("In progress"), "Saved");
  assert.equal(normalizeStatus("Withdrawn"), "Archived");
  assert.equal(normalizeStatus("Interviewing"), "Interviewing");
});

test("a job's path follows its history, or is inferred from its status", () => {
  assert.deepEqual(jobPath(app("Saved", { appliedAt: undefined })), []);
  assert.deepEqual(jobPath(app("Applied"), NOW), ["Applied", "Waiting"]);
  assert.deepEqual(jobPath(app("Applied", { appliedAt: NOW - (GHOST_DAYS + 1) * DAY }), NOW), ["Applied", "Ghosted"]);
  assert.deepEqual(jobPath(app("Offer"), NOW), ["Applied", "Interviewing", "Offer"]);
  assert.deepEqual(jobPath(app("Rejected"), NOW), ["Applied", "Rejected"]);
  const h = [{ status: "Saved" }, { status: "Applied" }, { status: "Screen" }, { status: "Interviewing" }, { status: "Rejected" }];
  assert.deepEqual(jobPath(app("Rejected", { history: h }), NOW), ["Applied", "Screen", "Interviewing", "Rejected"]);
  const backAndForth = [{ status: "Applied" }, { status: "Interviewing" }, { status: "Applied" }, { status: "Interviewing" }];
  assert.deepEqual(jobPath(app("Interviewing", { history: backAndForth }), NOW), ["Applied", "Interviewing"]);
});

test("flow data counts every move between stages", () => {
  const apps = [
    app("Applied"),
    app("Applied", { appliedAt: NOW - 40 * DAY }),
    app("Rejected"),
    app("Interviewing"),
    app("Accepted"),
    app("Saved", { appliedAt: undefined }),
  ];
  const { nodes, links, total } = flowData(apps, NOW);
  assert.equal(total, 5);
  const link = (s, t) => links.find((l) => l.source === s && l.target === t)?.value;
  assert.equal(link("Applied", "Interviewing"), 2);
  assert.equal(link("Interviewing", "Offer"), 1);
  assert.equal(link("Offer", "Accepted"), 1);
  assert.equal(link("Applied", "Ghosted@Applied"), 1);
  assert.equal(link("Applied", "Waiting@Applied"), 1);
  assert.equal(link("Applied", "Rejected@Applied"), 1);
  const col = (id) => nodes.find((n) => n.id === id).column;
  assert.equal(col("Applied"), 0);
  assert.equal(col("Waiting@Applied"), 1, "an outcome sits right after the stage it came from");
  assert.equal(col("Interviewing"), 2);
  assert.equal(col("Accepted"), 4);
  assert.deepEqual(nodes.filter((n) => n.column === 1).map((n) => n.name), ["Waiting", "Ghosted", "Rejected"], "outcomes in a fixed order");
  assert.equal(nodes.find((n) => n.id === "Applied").value, 5);
  // A rejection after an interview is its own node, right after Interviewing.
  const two = flowData([app("Rejected"), app("Rejected", { history: [{ status: "Applied" }, { status: "Interviewing" }, { status: "Rejected" }] })], NOW);
  const rej = two.nodes.filter((n) => n.name === "Rejected");
  assert.deepEqual(rej.map((n) => n.id).sort(), ["Rejected@Applied", "Rejected@Interviewing"]);
  assert.ok(two.nodes.find((n) => n.id === "Rejected@Interviewing").column > two.nodes.find((n) => n.id === "Interviewing").column);
});

test("pipeline summary: response rate, interviews, offers, ghosted", () => {
  const s = pipelineStats([app("Applied"), app("Applied", { appliedAt: NOW - 60 * DAY }), app("Rejected"), app("Interviewing"), app("Offer")], NOW);
  assert.deepEqual(s, { applied: 5, heard: 3, interviews: 2, offers: 1, ghosted: 1, responseRate: 0.6 });
});

test("status changes are recorded in the history", () => {
  const a = withHistory(null, { url: "u", status: "Saved" }, 1);
  const b = withHistory(a, { url: "u", status: "OA / Assessment" }, 2);
  const c = withHistory(b, { url: "u", notes: "called" }, 3);
  assert.deepEqual(b.history, [{ status: "Saved", at: 1 }, { status: "Screen", at: 2 }]);
  assert.equal(b.status, "Screen");
  assert.equal(c.history.length, 2, "a note doesn't add a history entry");
});

test("a job moved back to Saved doesn't count as applied", () => {
  const back = { url: "u", status: "Saved", appliedAt: NOW - DAY, history: [{ status: "Saved", at: 1 }, { status: "Applied", at: 2 }, { status: "Saved", at: 3 }] };
  assert.deepEqual(jobPath(back, NOW), []);
  assert.equal(pipelineStats([back], NOW).applied, 0);
  assert.equal(flowData([back], NOW).total, 0);
});

test("ghosted counts from when it was applied to, not the last edit", () => {
  const appliedLongAgo = NOW - (GHOST_DAYS + 5) * DAY;
  const noDate = { url: "u", status: "Applied", createdAt: appliedLongAgo - DAY, updatedAt: NOW, history: [{ status: "Applied", at: appliedLongAgo }] };
  assert.deepEqual(jobPath(noDate, NOW), ["Applied", "Ghosted"], "editing notes (updatedAt) doesn't reset it");
  const noHistory = { url: "u", status: "Applied", createdAt: appliedLongAgo, updatedAt: NOW };
  assert.deepEqual(jobPath(noHistory, NOW), ["Applied", "Ghosted"]);
});

test("an undone AI move leaves no stage behind", () => {
  const history = [{ status: "Applied", at: NOW - 3 * DAY }, { status: "Interviewing", at: NOW - 2 * DAY, ai: true, undone: true }, { status: "Applied", at: NOW - DAY }];
  const a = app("Applied", { history });
  assert.ok(!jobPath(a, NOW).includes("Interviewing"));
  assert.deepEqual(jobPath(a, NOW), ["Applied", "Waiting"]);
  const s = pipelineStats([a], NOW);
  assert.equal(s.interviews, 0);
  assert.equal(s.heard, 0);
  assert.ok(!flowData([a], NOW).nodes.some((n) => n.id === "Interviewing"));
});

test("applied jobs are matched by link, or by company and title under another link", () => {
  const key = (u) => u.split("?")[0];
  const applied = appliedMatcher([
    { url: "https://boards.greenhouse.io/acme/jobs/1", title: "Data Intern", company: "Acme", status: "Applied" },
    { url: "https://jobs.lever.co/globex/2", title: "ML Intern", company: "Globex, Inc.", status: "Rejected" },
    { url: "https://jobs.lever.co/initech/3", title: "SWE Intern", company: "Initech", status: "Archived", appliedAt: NOW },
    { url: "https://jobs.lever.co/hooli/4", title: "PM Intern", company: "Hooli", status: "Saved" },
  ], key);
  assert.ok(applied({ url: "https://boards.greenhouse.io/acme/jobs/1?gh_src=x" }), "same link");
  assert.ok(applied({ url: "https://globex.com/careers/ml", title: "ml intern", company: "Globex Inc" }), "same company and title, another link");
  assert.ok(applied({ url: "https://jobs.lever.co/initech/3" }), "archived after applying");
  assert.ok(!applied({ url: "https://jobs.lever.co/hooli/4", title: "PM Intern", company: "Hooli" }), "only saved");
  assert.ok(!applied({ url: "https://x.co/1", title: "Data Intern", company: "" }), "a title alone isn't enough");
  assert.ok(!applied(null));
});

test("a posting's id is the same whichever link leads to it", () => {
  const same = (a, b) => {
    assert.ok(postingId(a), a);
    assert.equal(postingId(a), postingId(b), `${a} vs ${b}`);
  };
  // Workday: with or without the locale, another location in the path, the apply steps.
  same("https://acme.wd5.myworkdayjobs.com/AcmeCareers/job/US-CA-Santa-Clara/Software-Engineer-Intern---Summer-2027_JR2030447?utm_source=x",
    "https://acme.wd5.myworkdayjobs.com/en-US/AcmeCareers/job/Remote/Software-Engineering-Intern--AI---Summer-2027_JR2030447/apply/applyManually");
  same("https://acme.wd1.myworkdayjobs.com/en-US/ext_us/job/Intern--Software-Engineer_R26-5303-2/apply", "https://acme.wd1.myworkdayjobs.com/ext_us/details/Intern--Software-Engineer_R26-5303-2");
  same("https://wd5.myworkdaysite.com/en-US/recruiting/acme/External/job/Austin/Intern_R123", "https://wd5.myworkdaysite.com/recruiting/acme/External/job/Remote/Intern_R123/apply");
  assert.notEqual(postingId("https://acme.wd5.myworkdayjobs.com/X/job/A/Intern_R1"), postingId("https://globex.wd5.myworkdayjobs.com/X/job/A/Intern_R1"), "another employer");
  assert.equal(postingId("https://acme.wd5.myworkdayjobs.com/en-US/ext_us/userHome"), "");
  assert.equal(postingId("https://acme.wd5.myworkdayjobs.com/Careers_2/job/Remote/Intern"), "", "no req id");
  // Greenhouse: both boards, the embed, and the company's own page.
  same("https://boards.greenhouse.io/acme/jobs/8414448", "https://job-boards.greenhouse.io/acme/jobs/8414448?gh_src=a");
  same("https://job-boards.greenhouse.io/embed/job_app?for=acme&token=8209421003", "https://acme.com/careers/open?gh_jid=8209421003");
  assert.notEqual(postingId("https://job-boards.greenhouse.io/embed/job_app?token=1"), postingId("https://job-boards.greenhouse.io/embed/job_app?token=2"));
  // Lever, Ashby, and others.
  same("https://jobs.lever.co/acme/f7aff57b-db01-4101-8c13-354cb17def1b", "https://jobs.lever.co/acme/F7AFF57B-db01-4101-8c13-354cb17def1b/apply");
  same("https://jobs.ashbyhq.com/acme/bd05ed91-5452-4e83-8698-f1445aa50912", "https://jobs.ashbyhq.com/acme/bd05ed91-5452-4e83-8698-f1445aa50912/application?embed=true");
  same("https://acme.icims.com/jobs/3289/job?mobile=true", "https://acme.icims.com/jobs/3289/intern/job");
  same("https://apply.workable.com/acme/j/C5EDC22A89/", "https://apply.workable.com/acme/j/C5EDC22A89/apply");
  same("https://jobs.smartrecruiters.com/Acme/744000164668929", "https://jobs.smartrecruiters.com/Acme/744000164668929-software-intern");
  assert.equal(postingId("https://acme.com/careers/1"), "");
  assert.equal(postingId("not a link"), "");
});

test("an applied job is found under another link, even when its saved title and company are a page's junk", () => {
  const applied = appliedMatcher([
    { url: "https://acme.wd5.myworkdayjobs.com/en-US/AcmeCareers/job/Remote/X_JR2028999-1/apply", title: "CAREERS AT ACME", company: "acme", status: "Applied" },
    { url: "https://job-boards.greenhouse.io/embed/job_app?token=555", title: "Intern", company: "embed", status: "Applied" },
  ], (u) => u.split("?")[0]);
  assert.ok(applied({ url: "https://acme.wd5.myworkdayjobs.com/AcmeCareers/job/US-CA-Santa-Clara/Deep-Learning-Intern_JR2028999-1", title: "Deep Learning Intern", company: "Acme" }));
  assert.ok(applied({ url: "https://boards.greenhouse.io/globex/jobs/555" }));
  assert.ok(!applied({ url: "https://job-boards.greenhouse.io/embed/job_app?token=556" }), "another embed isn't the same job");
});

test("the same title at the same company is another job when both postings show their own id", () => {
  const applied = appliedMatcher([
    { url: "https://boards.greenhouse.io/acme/jobs/1", title: "Software Engineer", company: "Acme", status: "Applied" },
    { url: "https://acme.com/careers/x", title: "Data Intern", company: "Acme", status: "Applied" },
    { url: "https://globex.wd5.myworkdayjobs.com/G/job/A/X_R1/apply", title: "Careers at Globex", company: "Globex", status: "Applied" },
  ], (u) => u.split("?")[0]);
  assert.ok(!applied({ url: "https://boards.greenhouse.io/acme/jobs/2", title: "Software Engineer", company: "Acme" }), "another req with the same title");
  assert.ok(applied({ url: "https://acme.com/jobs/se", title: "Software Engineer", company: "Acme" }), "a link without an id still matches by name");
  assert.ok(applied({ url: "https://boards.greenhouse.io/acme/jobs/9", title: "Data Intern", company: "Acme" }), "the applied one had no id: the name decides");
  assert.ok(!applied({ url: "https://globex.com/careers/y", title: "Careers at Globex", company: "Globex" }), "a careers banner isn't a title");
  // Real titles that start like a banner word still match by name.
  const real = appliedMatcher([{ url: "https://x.co/1", title: "Application Engineer", company: "Acme", status: "Applied" }, { url: "https://x.co/2", title: "Career Advisor", company: "Acme", status: "Applied" }], (u) => u);
  assert.ok(real({ url: "https://acme.com/a", title: "Application Engineer", company: "Acme" }));
  assert.ok(real({ url: "https://acme.com/b", title: "Career Advisor", company: "Acme" }));
});
