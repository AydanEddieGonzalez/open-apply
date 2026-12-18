// Job identity: one job, one key (jobKey), whichever of its addresses a page is at, so its fit score,
// tailored resume, and tracker row aren't made again when the page moves from the posting to the
// form or to the next step. Plus the clean-up of records and tracker rows saved per address before.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

globalThis.window = globalThis;
globalThis.document = { querySelector: () => null, querySelectorAll: () => [], getElementById: () => null };
globalThis.location = { host: "jobs.smartrecruiters.com", href: "https://jobs.smartrecruiters.com/", origin: "https://jobs.smartrecruiters.com", pathname: "/" };
const session = new Map();
globalThis.sessionStorage = { getItem: (k) => (session.has(k) ? session.get(k) : null), setItem: (k, v) => session.set(k, String(v)) };
globalThis.chrome = { storage: { local: { get: async () => ({}), set: async () => {} }, onChanged: { addListener() {} } }, runtime: {} };
for (const f of ["src/content/core.js", "src/content/sections.js", "src/content/adapters/smartrecruiters.js", "src/content/adapters/bigtech.js"]) new Function(fs.readFileSync(f, "utf8"))();
const OA = globalThis.OA;
const storage = await import("../src/lib/storage.js");
const { jobKey, pathJobKey } = storage;
const { mergeDuplicateApps, jobPath } = await import("../src/lib/tracker.js");
const { newAlertJobs } = await import("../src/lib/alerts.js");

const LEVER = "0b7e5d0e-1111-2222-3333-444455556666";
const ASHBY = "9c1d2e3f-aaaa-bbbb-cccc-ddddeeeeffff";
const SR_PUB = "3f2a1b4c-1111-2222-3333-444455556666";

const same = (urls, msg) => {
  const keys = urls.map(jobKey);
  assert.equal(new Set(keys).size, 1, `${msg}: ${keys.join(" | ")}`);
};
const apart = (a, b, msg) => assert.notEqual(jobKey(a), jobKey(b), msg);

test("a posting, its form, and its later steps are one job", () => {
  same([
    "https://acme.wd5.myworkdayjobs.com/en-US/Careers/job/Austin-TX/Software-Engineer_R123",
    "https://acme.wd5.myworkdayjobs.com/Careers/details/Software-Engineer_R123?q=eng",
    "https://acme.wd5.myworkdayjobs.com/en-US/Careers/job/Remote/Software-Engineer_R123/apply/applyManually",
  ], "Workday: /job/<place>/ and /details/ links");
  same([
    "https://acme.com/careers/job?gh_jid=123",
    "https://boards.greenhouse.io/embed/job_app?token=123",
    "https://boards.greenhouse.io/embed/job_app?for=acme&token=123",
    "https://job-boards.greenhouse.io/acme/jobs/123#app",
  ], "Greenhouse: the company's page, the embed, and the board");
  same([`https://jobs.lever.co/acme/${LEVER}`, `https://jobs.lever.co/Acme/${LEVER}/apply?lever-source=x`, `https://jobs.lever.co/acme/${LEVER}/thanks`], "Lever, whatever the case");
  same([`https://jobs.ashbyhq.com/acme/${ASHBY}`, `https://jobs.ashbyhq.com/acme/${ASHBY}/application`, `https://acme.com/careers?ashby_jid=${ASHBY}`], "Ashby and its embed");
  same([
    "https://x.fa.us2.oraclecloud.com/hcmUI/CandidateExperience/en/sites/CX/job/25000123",
    "https://x.fa.us2.oraclecloud.com/hcmUI/CandidateExperience/en/sites/CX/requisitions/preview/25000123?keyword=eng",
    "https://x.fa.us2.oraclecloud.com/hcmUI/CandidateExperience/sites/CX/job/25000123/apply/section/1",
  ], "Oracle");
  same(["https://careers-acme.icims.com/jobs/1234/software-engineer/job", "https://careers-acme.icims.com/jobs/1234/software-engineer/candidate?mode=apply"], "iCIMS");
  same([
    `https://jobs.smartrecruiters.com/oneclick-ui/company/Veolia/publication/${SR_PUB}`,
    `https://jobs.smartrecruiters.com/oneclick-ui/company/Veolia/publication/${SR_PUB}/screening`,
  ], "SmartRecruiters' form and its screening step");
  same([
    "https://www.google.com/about/careers/applications/jobs/results/111222333-data-science-intern",
    "https://www.google.com/about/careers/applications/jobs/results/111222333-data-science-intern?location=US",
    "https://www.google.com/about/careers/applications/jobs/results/111222333",
  ], "Google's posting, whatever slug or query follows its number");
});

test("different jobs keep different keys", () => {
  apart("https://acme.wd5.myworkdayjobs.com/Careers/job/NYC/SWE_R1", "https://acme.wd5.myworkdayjobs.com/Careers/job/NYC/SWE_R2", "Workday reqs");
  apart("https://acme.wd5.myworkdayjobs.com/Careers/job/NYC/SWE_R1", "https://beta.wd1.myworkdayjobs.com/Careers/job/NYC/SWE_R1", "Workday tenants");
  apart("https://careers-acme.icims.com/jobs/1/a/job", "https://careers-other.icims.com/jobs/1/a/job", "iCIMS sites");
  apart("https://acme.taleo.net/careersection/2/jobdetail.ftl?job=111", "https://acme.taleo.net/careersection/2/jobdetail.ftl?job=222", "Taleo's ?job=");
  apart("https://careers.acme.com/job?id=111", "https://careers.acme.com/job?id=222", "a careers page's ?id=");
  apart(`https://acme.com/careers?ashby_jid=${ASHBY}`, `https://acme.com/careers?ashby_jid=${LEVER}`, "Ashby embeds");
  apart("https://a.fa.oraclecloud.com/hcmUI/CandidateExperience/en/sites/CX/job/1", "https://b.fa.oraclecloud.com/hcmUI/CandidateExperience/en/sites/CX/job/1", "Oracle tenants");
});

test("a key read back as an address gives the same key", () => {
  for (const url of [
    "https://acme.wd5.myworkdayjobs.com/Careers/job/NYC/SWE_R1",
    "https://boards.greenhouse.io/acme/jobs/9",
    `https://jobs.lever.co/acme/${LEVER}`,
    `https://jobs.ashbyhq.com/acme/${ASHBY}`,
    `https://jobs.smartrecruiters.com/oneclick-ui/company/V/publication/${SR_PUB}`,
    "https://jobs.smartrecruiters.com/Veolia/744000012345678-engineer",
    "https://apply.workable.com/acme/j/ABC123/apply",
    "https://careers-acme.icims.com/jobs/1234/a/job",
    "https://x.fa.us2.oraclecloud.com/hcmUI/CandidateExperience/en/sites/CX/job/25000123",
    "https://careers.acme.com/job?id=1",
    "https://www.google.com/about/careers/applications/jobs/results/111222333-data-science-intern",
  ]) {
    const key = jobKey(url);
    assert.equal(jobKey("https://" + key), key, url);
  }
});

test("pathJobKey is the address key from before posting ids", () => {
  assert.equal(pathJobKey("https://job-boards.greenhouse.io/acme/jobs/9"), "boards.greenhouse.io/acme/jobs/9");
  assert.equal(jobKey("https://job-boards.greenhouse.io/acme/jobs/9"), "greenhouse.io/jobs/9");
});

test("a record saved on the posting is the one the form reads, and keeps the posting's address", async () => {
  const data = {};
  chrome.storage.local.get = async (k) => Object.fromEntries([k].flat().filter((x) => x in data).map((x) => [x, structuredClone(data[x])]));
  chrome.storage.local.set = async (o) => Object.assign(data, structuredClone(o));
  chrome.storage.local.remove = async (k) => [k].flat().forEach((x) => delete data[x]);
  const posting = "https://acme.wd5.myworkdayjobs.com/en-US/Careers/job/Austin-TX/SWE_R9";
  const form = "https://acme.wd5.myworkdayjobs.com/Careers/details/SWE_R9/apply/applyManually";
  await storage.saveJobArtifacts(posting, { match: { score: 77 } });
  assert.equal((await storage.getJobArtifacts(form)).match.score, 77, "no second fit score on the form");
  await storage.saveJobArtifacts(form, { tailoredText: "x" });
  const rec = await storage.getJobArtifacts(posting);
  assert.deepEqual([rec.match.score, rec.tailoredText, rec.pageUrl], [77, "x", posting]);
});

test("tracker rows of one job become one row: the furthest stage leads, nothing is lost", () => {
  const rows = [
    { url: "https://boards.greenhouse.io/embed/job_app?token=5", status: "Applied", appliedAt: 300, createdAt: 200, updatedAt: 300, history: [{ status: "Applied", at: 300 }], profileId: "p2" },
    { url: "https://other.com/jobs/1", status: "Saved", createdAt: 50, updatedAt: 50 },
    { url: "https://acme.com/careers?gh_jid=5", company: "Acme", title: "Engineer", status: "Saved", createdAt: 100, updatedAt: 250, notes: "Referral from Sam", contacts: [{ id: "c1" }], history: [{ status: "Saved", at: 100 }], profileId: "p1" },
  ];
  const merged = mergeDuplicateApps(rows, jobKey);
  assert.equal(merged.length, 2);
  const a = merged[0];
  assert.equal(a.status, "Applied");
  assert.equal(a.profileId, "p2", "the lead row's profile");
  assert.deepEqual([a.company, a.title, a.notes], ["Acme", "Engineer", "Referral from Sam"], "the other row fills what it lacks");
  assert.equal(a.url, "https://acme.com/careers?gh_jid=5", "the first row's address");
  assert.deepEqual([a.createdAt, a.appliedAt], [100, 300]);
  assert.deepEqual(a.history.map((h) => h.status), ["Saved", "Applied"]);
  assert.deepEqual(a.contacts, [{ id: "c1" }]);
  assert.equal(mergeDuplicateApps([rows[1]], jobKey), null, "nothing to merge");
});

test("the row that got furthest leads, never an archived duplicate or a refilled Applied row", () => {
  const gh = (q) => `https://boards.greenhouse.io/embed/job_app?token=8${q}`;
  const interviewing = { url: gh(""), status: "Interviewing", appliedAt: 100, createdAt: 50, updatedAt: 400,
    history: [{ status: "Applied", at: 100 }, { status: "Interviewing", at: 300 }], aiChecks: [{ at: 300, from: "Applied", to: "Interviewing" }] };
  const archived = { url: "https://acme.com/careers?gh_jid=8", status: "Archived", createdAt: 10, updatedAt: 900, history: [{ status: "Saved", at: 10 }, { status: "Archived", at: 900 }] };
  const refilled = { url: "https://job-boards.greenhouse.io/acme/jobs/8", status: "Applied", appliedAt: 120, createdAt: 60, updatedAt: 1000, filledAt: 1000, history: [{ status: "Applied", at: 120 }], aiChecks: [{ at: 999 }] };
  const [a] = mergeDuplicateApps([archived, refilled, interviewing], jobKey);
  assert.equal(a.status, "Interviewing", "a later stage beats a newer change and an archived copy");
  assert.deepEqual(a.history.map((h) => h.status), ["Saved", "Applied", "Interviewing"], "the lead's history, after the posting's Saved");
  assert.deepEqual(a.aiChecks, interviewing.aiChecks, "only the lead's AI checks, so Undo still finds its entry");
  assert.deepEqual([a.appliedAt, a.filledAt, a.url], [100, 1000, archived.url]);
  assert.deepEqual(jobPath(a), ["Applied", "Interviewing"]);
  const [b] = mergeDuplicateApps([archived, { url: gh(""), status: "Saved", createdAt: 20, updatedAt: 30 }], jobKey);
  assert.equal(b.status, "Saved", "an archived copy doesn't lead a row that's still saved");
});

test("a job's scraped info is merged field by field: a form's empty description never wipes the posting's", async () => {
  const data = {
    "job:boards.greenhouse.io/acme/jobs/4": { job: { title: "Engineer", description: "A long posting about the role." }, updatedAt: 1 },
    "job:greenhouse.io/jobs/4": { job: { title: "Engineer II", description: "" }, updatedAt: 2 },
  };
  chrome.storage.local.get = async (k) => Object.fromEntries([k].flat().filter((x) => x in data).map((x) => [x, structuredClone(data[x])]));
  const rec = await storage.getJobArtifacts("https://boards.greenhouse.io/acme/jobs/4");
  assert.deepEqual(rec.job, { title: "Engineer II", description: "A long posting about the role." });
});

test("mergeTrackerDuplicates writes the merged tracker once", async () => {
  const data = {
    tracker: [
      { url: `https://jobs.lever.co/acme/${LEVER}/apply`, status: "Applied", updatedAt: 2 },
      { url: `https://jobs.lever.co/Acme/${LEVER}`, status: "Saved", updatedAt: 1 },
    ],
  };
  chrome.storage.local.get = async (k) => Object.fromEntries([k].flat().filter((x) => x in data).map((x) => [x, structuredClone(data[x])]));
  chrome.storage.local.set = async (o) => Object.assign(data, structuredClone(o));
  assert.equal(await storage.mergeTrackerDuplicates(), 1);
  assert.equal(data.tracker.length, 1);
  assert.equal(data.tracker[0].status, "Applied");
  assert.equal(await storage.mergeTrackerDuplicates(), 0);
});

test("a job seen under the old address key doesn't alert again", () => {
  const url = "https://job-boards.greenhouse.io/acme/jobs/77";
  const jobs = [{ id: "a", url, title: "Engineer", company: "Acme", source: "followed" }];
  assert.equal(newAlertJobs({ jobs, seen: new Set([pathJobKey(url)]) }).followed.length, 0);
  assert.equal(newAlertJobs({ jobs, seen: new Set(["something-else"]) }).followed.length, 1);
});

test("SmartRecruiters: the form is kept under the posting it was opened from", () => {
  const sr = OA.adapters.find((a) => a.name === "smartrecruiters");
  const posting = "/Veolia/744000012345678-engineer";
  Object.assign(location, { pathname: posting, href: location.origin + posting });
  document.querySelector = (sel) => (sel.includes("oneclick-ui") ? { getAttribute: () => `/oneclick-ui/company/Veolia/publication/${SR_PUB}`, href: "" } : null);
  assert.equal(sr.jobUrl(), "", "the posting page is its own address");
  const form = `/oneclick-ui/company/Veolia/publication/${SR_PUB}/screening`;
  Object.assign(location, { pathname: form, href: location.origin + form });
  document.querySelector = () => null;
  assert.equal(sr.jobUrl(), location.origin + posting, "the form and its step give the posting's address");
  assert.equal(jobKey(sr.jobUrl()), jobKey(location.origin + posting));
  session.clear();
  assert.equal(sr.jobUrl(), "", "a form opened some other way keeps its own address");
});

test("Google: the form is kept under the posting it was opened from", () => {
  const google = OA.adapters.find((a) => a.name === "google");
  const saved = { ...location };
  const posting = "/about/careers/applications/jobs/results/111222333-data-science-intern";
  Object.assign(location, { host: "www.google.com", origin: "https://www.google.com", pathname: posting, href: "https://www.google.com" + posting, search: "" });
  const link = { getAttribute: () => "./apply?jobId=CiUAL2Fck_TEST&loc=US&title=Data+Science+Intern" };
  document.querySelector = (sel) => (sel.includes("apply-action-button") ? link : null);
  assert.equal(google.jobUrl(), "", "the posting page is its own address");
  Object.assign(location, { pathname: "/about/careers/applications/apply", search: "?jobId=CiUAL2Fck_TEST&loc=US", href: "https://www.google.com/about/careers/applications/apply?jobId=CiUAL2Fck_TEST&loc=US" });
  document.querySelector = () => null;
  assert.equal(google.jobUrl(), "https://www.google.com" + posting, "the form gives the posting's address");
  assert.equal(jobKey(google.jobUrl()), jobKey("https://www.google.com" + posting));
  Object.assign(location, { search: "?jobId=OTHER", href: "https://www.google.com/about/careers/applications/apply?jobId=OTHER" });
  assert.equal(google.jobUrl(), "", "another job's form keeps its own address");
  Object.assign(location, saved);
});
