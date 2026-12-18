// The side panel's Submit: which frame's form gets the confirming press (pickSubmitFrame).
import { test } from "node:test";
import assert from "node:assert/strict";
import { pickSubmitFrame, MANY_FORMS } from "../src/lib/submit-frame.js";

const notForm = (frameId) => ({ frameId, ok: false, error: "This isn't the application form. Autofill it first." });

test("the one frame whose form is ready gets the press", () => {
  const r = pickSubmitFrame([notForm(0), null, { frameId: 7, ok: true, ready: true, company: "Acme" }]);
  assert.equal(r.frame.frameId, 7);
});

test("two ready forms: the site with an adapter wins over a form read the generic way", () => {
  const r = pickSubmitFrame([{ frameId: 0, ok: true, ready: true, generic: true }, { frameId: 4, ok: true, ready: true, generic: false }]);
  assert.equal(r.frame.frameId, 4);
});

test("two ready forms of the same kind: nothing is pressed", () => {
  const r = pickSubmitFrame([{ frameId: 0, ok: true, ready: true, generic: true }, { frameId: 4, ok: true, ready: true, generic: true }]);
  assert.equal(r.frame, undefined);
  assert.equal(r.error, MANY_FORMS);
});

test("none ready: the reply that says the most", () => {
  const missing = { frameId: 3, ok: false, missing: ["Phone"], error: "Fill these in first: Phone" };
  assert.deepEqual(pickSubmitFrame([notForm(0), missing]), { error: missing.error, missing: ["Phone"] });
  const signIn = { frameId: 3, ok: false, error: "Sign in first." };
  assert.equal(pickSubmitFrame([notForm(0), signIn]).error, "Sign in first.", "a frame with the form beats 'not the form'");
  assert.match(pickSubmitFrame([notForm(0)]).error, /isn't the application form/);
  assert.equal(pickSubmitFrame([null, null]).error, "Couldn't submit this application.");
});
