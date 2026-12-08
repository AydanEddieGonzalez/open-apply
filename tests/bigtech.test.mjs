// Amazon, Google, and Microsoft career sites: one record per job across posting and form, posting ids
// for "already applied", and no auto-submit while their forms are handled the generic way.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

globalThis.window = globalThis;
globalThis.document = { querySelector: () => null, querySelectorAll: () => [] };
globalThis.location = { host: "example.com", href: "https://example.com/", pathname: "/" };
globalThis.chrome = { storage: { local: { get: async () => ({}), set: async () => {} } } };
new Function(fs.readFileSync("src/content/core.js", "utf8"))();
new Function(fs.readFileSync("src/content/adapters/bigtech.js", "utf8"))();
const OA = globalThis.OA;
const { jobKey } = await import("../src/lib/storage.js");
const { postingId } = await import("../src/lib/tracker.js");

const at = (url) => {
  const u = new URL(url);
  return { host: u.host, pathname: u.pathname, search: u.search };
};

test("each site is picked by its own adapter, and only on its careers pages", () => {
  const pick = (url) => OA.adapters.find((a) => a.detect(at(url)))?.name;
  assert.equal(pick("https://www.amazon.jobs/en/jobs/10534303/software-dev-engineer"), "amazon");
  assert.equal(pick("https://account.amazon.jobs/jobs/10534303/apply"), "amazon");
  assert.equal(pick("https://www.google.com/about/careers/applications/jobs/results/75184274717713094-swe"), "google");
  assert.equal(pick("https://www.google.com/about/careers/applications/apply?jobId=abc"), "google");
  assert.equal(pick("https://www.google.com/search?q=jobs"), undefined);
  assert.equal(pick("https://apply.careers.microsoft.com/careers/job/1970393556621450"), "microsoft");
  assert.equal(pick("https://www.microsoft.com/en-us/"), undefined);
});

test("Autopilot never auto-submits on these sites yet", () => {
  for (const name of ["amazon", "google", "microsoft"]) assert.equal(OA.mayAutoSubmit(name, { autoSubmit: true }), false, name);
  assert.equal(OA.mayAutoSubmit("greenhouse", { autoSubmit: true }), true);
});

test("a posting and its form share one record", () => {
  const amazon = jobKey("https://www.amazon.jobs/en/jobs/10534303/software-dev-engineer");
  assert.equal(amazon, "amazon.jobs/jobs/10534303");
  assert.equal(jobKey("https://www.amazon.jobs/applicant/jobs/10534303/apply"), amazon);
  assert.equal(jobKey("https://account.amazon.jobs/jobs/10534303/apply?cmpid=x"), amazon);
  assert.notEqual(jobKey("https://www.amazon.jobs/en/jobs/10534304/other"), amazon);
  const ms = jobKey("https://apply.careers.microsoft.com/careers/job/1970393556621450");
  assert.equal(jobKey("https://apply.careers.microsoft.com/careers/apply?pid=1970393556621450&domain=microsoft.com"), ms);
  assert.equal(jobKey("https://jobs.careers.microsoft.com/careers/job/1970393556621450"), ms);
  // Google's form has its own job token, kept so two forms are two records.
  assert.notEqual(jobKey("https://www.google.com/about/careers/applications/apply?jobId=A"), jobKey("https://www.google.com/about/careers/applications/apply?jobId=B"));
});

test("posting ids for already-applied matching", () => {
  assert.equal(postingId("https://www.amazon.jobs/en/jobs/10534303/x"), "amazon:10534303");
  assert.equal(postingId("https://account.amazon.jobs/jobs/10534303/apply"), "amazon:10534303");
  assert.equal(postingId("https://www.google.com/about/careers/applications/jobs/results/75184274717713094-swe?q=x"), "google:75184274717713094");
  assert.equal(postingId("https://apply.careers.microsoft.com/careers?pid=1970393556621450"), "ms:1970393556621450");
  assert.equal(postingId("https://apply.careers.microsoft.com/careers/job/1970393556621450"), "ms:1970393556621450");
  assert.equal(postingId("https://www.google.com/search?q=x"), "");
});
