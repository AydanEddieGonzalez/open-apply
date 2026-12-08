// The generic adapter's safety rules. Content scripts are classic scripts on `window.OA`, so they
// load into a minimal fake window, as in fixes.test.mjs.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

globalThis.window = globalThis;
globalThis.document = { querySelector: () => null, querySelectorAll: () => [] };
globalThis.location = { host: "example.com", href: "https://example.com/" };
globalThis.chrome = { storage: { local: { get: async () => ({}), set: async () => {} } } };
new Function(fs.readFileSync("src/content/core.js", "utf8"))();
const OA = globalThis.OA;

test("Autopilot never auto-submits on the generic adapter", () => {
  assert.equal(OA.mayAutoSubmit("generic", { autoSubmit: true }), false);
  assert.equal(OA.mayAutoSubmit("greenhouse", { autoSubmit: true }), true);
  assert.equal(OA.mayAutoSubmit("greenhouse", { autoSubmit: false }), false);
});

test("submit, next, and decoy button words", () => {
  for (const t of ["Submit", "Submit application", "Send application", "Apply", "Apply now", "Complete application", "Finish", "Submit Application!"]) assert.ok(OA.SUBMIT_TEXT_RE.test(t), t);
  for (const t of ["Apply filters", "Submit a referral", "Next", "Subscribe"]) assert.ok(!OA.SUBMIT_TEXT_RE.test(t), t);
  assert.ok(OA.NEXT_TEXT_RE.test("Save and continue"));
  assert.ok(OA.DECOY_BUTTON_RE.test("Sign in"));
});
