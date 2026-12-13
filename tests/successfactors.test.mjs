// SAP SuccessFactors: the job's key and posting id, its hosts, and the consent check on its
// "Acknowledgement" dropdown. The adapter's widgets are tested in e2e (tests/e2e.py, SF mock).
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

globalThis.window = globalThis;
globalThis.document = { querySelector: () => null, querySelectorAll: () => [], getElementById: () => null };
globalThis.location = { host: "example.com", href: "https://example.com/" };
globalThis.chrome = { storage: { local: { get: async () => ({}), set: async () => {} } } };
for (const f of ["src/content/core.js", "src/content/sections.js", "src/content/adapters/successfactors.js"]) new Function(fs.readFileSync(f, "utf8"))();
const OA = globalThis.OA;
const { jobKey } = await import("../src/lib/storage.js");
const { postingId } = await import("../src/lib/tracker.js");

const FORM = "https://career8.successfactors.com/portalcareer?company=NorthwindLive&lang=en_US&career_ns=job_application&career_job_req_id=4021&_s.crb=abc%253d";

test("every SuccessFactors job keeps its own record, whatever the path or session token", () => {
  assert.equal(jobKey(FORM), "career8.successfactors.com/northwindlive/jobs/4021");
  assert.equal(jobKey(FORM), jobKey("https://career8.successfactors.com/career?career_ns=job_listing&company=NorthwindLive&career_job_req_id=4021&_s.crb=zzz"));
  assert.notEqual(jobKey(FORM), jobKey(FORM.replace("4021", "4022")));
  assert.notEqual(jobKey(FORM), jobKey(FORM.replace("NorthwindLive", "ContosoP")));
  assert.equal(jobKey("https://acme.sapsf.eu/sfcareer?company=acme&career_job_req_id=7"), "acme.sapsf.eu/acme/jobs/7");
  // Without a job number nothing is invented (the adapter's jobUrl adds it from the form).
  assert.equal(jobKey("https://career8.successfactors.com/portalcareer?_s.crb=abc"), "career8.successfactors.com/portalcareer");
});

test("a SuccessFactors posting id is its company and job number", () => {
  assert.equal(postingId(FORM), "sf:northwindlive:4021");
  assert.equal(postingId("https://career8.successfactors.com/portalcareer?_s.crb=abc"), "");
});

test("the adapter runs on career portal pages only", () => {
  const sf = OA.adapters.find((a) => a.name === "successfactors");
  const at = (u) => sf.detect(new URL(u));
  assert.ok(at(FORM));
  assert.ok(at("https://career2.successfactors.eu/career?company=x"));
  assert.ok(at("https://acme.sapsf.com/sfcareer/jobreqcareer?jobId=1"));
  assert.ok(!at("https://www.successfactors.com/products.html"));
  assert.ok(!at("https://evilsuccessfactors.com/career"));
});

test('"Acknowledgement" is an attestation: left for the user unless auto-consent is on', () => {
  assert.ok(OA.isConsentField({ kind: "select", label: "Acknowledgement" }));
  assert.ok(OA.isConsentField({ kind: "select", label: "Acknowledgement", options: ["I acknowledge", "I do not acknowledge"] }));
  assert.equal(OA.consentAnswer({ kind: "select", label: "Acknowledgement", options: ["I do not acknowledge", "I acknowledge"] }), "I acknowledge");
  assert.equal(OA.consentAnswer({ kind: "select", label: "Acknowledgement", options: ["Acknowledged"] }), "Acknowledged");
  assert.ok(OA.isConsentField({ kind: "text", label: "Electronic Signature on Employment Application" }));
  assert.ok(OA.isConsentField({ kind: "select", label: "Acknowledgment" }), "the US spelling too");
  assert.ok(OA.isConsentField({ kind: "checkbox", label: "The applicant acknowledges the statement above" }));
  assert.ok(!OA.isConsentField({ kind: "select", label: "Knowledge of Python" }));
  assert.equal(OA.consentAnswer({ kind: "select", label: "Acknowledgement", options: ["No", "Acknowledgement"] }), "Acknowledgement");
});
