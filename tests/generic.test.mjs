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

test("what counts as a label", () => {
  for (const t of ["*", "Required", "(required) *", "", "Optional", "optional *"]) assert.equal(OA.isRealLabel(t), false, t);
  assert.equal(OA.isRealLabel("x".repeat(121)), false);
  assert.equal(OA.isRealLabel("Phone *"), true);
});

test("section heading only for generic words outside the applicant's own section", () => {
  assert.equal(OA.withSection("Name", "Education"), "Education · Name");
  assert.equal(OA.withSection("Name *", "Emergency contact"), "Emergency contact · Name *");
  assert.equal(OA.withSection("Start date:", "Education"), "Education · Start date:");
  assert.equal(OA.withSection("Name", "Personal Information"), "Name");
  assert.equal(OA.withSection("Email", "Candidate Profile"), "Email");
  assert.equal(OA.withSection("Why do you want this job?", "Questions"), "Why do you want this job?");
  assert.equal(OA.withSection("Name", ""), "Name");
  assert.equal(OA.withSection("", "Education"), "");
});

test("other-person names never get the user's name", () => {
  assert.equal(OA.ruleValue({ label: "Emergency contact · Name", name: "" }, { firstName: "A", lastName: "G" }), undefined);
  assert.equal(OA.ruleValue({ label: "Referrer name", name: "" }, { firstName: "A", lastName: "G" }), undefined);
});

test("another person's section never gets the user's email or phone", () => {
  assert.equal(OA.ruleValue({ label: "References · Email", name: "" }, { email: "a@x.com" }), undefined);
  assert.equal(OA.ruleValue({ label: "Supervisor · Phone", name: "" }, { phone: "555" }), undefined);
  assert.equal(OA.ruleValue({ label: "Emergency contact · Phone", name: "" }, { phone: "555" }), undefined);
  assert.equal(OA.ruleValue({ label: "Education · School", name: "" }, { school: "UC Berkeley" }), "UC Berkeley");
});

test("a recruiter's, a manager's, or an employer's details never get the user's", () => {
  const p = { firstName: "A", lastName: "G", email: "a@x.com", phone: "555" };
  for (const label of ["Hiring Manager · Email", "Recruiter · Email", "Manager's details · Phone", "Manager’s details · Phone", "Employment history · Phone", "Education · Email", "Work experience · Name"]) {
    assert.equal(OA.ruleValue({ label, name: "" }, p), undefined, label);
  }
  assert.equal(OA.ruleValue({ label: "Engineering Manager, Payments · Phone", name: "" }, p), "555");
  assert.equal(OA.ruleValue({ label: "Contact information · Email", name: "" }, p), "a@x.com");
  assert.equal(OA.ruleValue({ label: "Email", name: "" }, p), "a@x.com");
  assert.equal(OA.ruleValue({ label: "Phone", name: "" }, p), "555");
  assert.equal(OA.ruleValue({ label: "First name", name: "" }, p), "A");
  assert.equal(OA.ruleValue({ label: "Education · School", name: "" }, { school: "UC Berkeley" }), "UC Berkeley");
});

test("a section's dates aren't the user's start date", () => {
  assert.equal(OA.ruleValue({ label: "Education · Start date", name: "" }, { startDate: "2027-06-01" }), undefined);
  assert.equal(OA.ruleValue({ label: "Work experience · End date", name: "" }, { startDate: "2027-06-01" }), undefined);
  assert.equal(OA.ruleValue({ label: "Available start date", name: "" }, { startDate: "2027-06-01" }), "2027-06-01");
});

test("a job title heading never hides the applicant's own fields", () => {
  const p = { firstName: "A", lastName: "G", email: "a@x.com", phone: "555", startDate: "2027-06-01" };
  assert.equal(OA.ruleValue({ label: OA.withSection("Email", "Apply: Product Manager"), name: "" }, p), "a@x.com");
  assert.equal(OA.ruleValue({ label: "Engineering Manager, Payments · Phone", name: "" }, p), "555");
  assert.equal(OA.ruleValue({ label: "Work experience · Start date", name: "" }, p), undefined);
  // A job title in the area's leading heading is a title, not a section ("Developer Experience").
  const job = "Senior Engineer, Developer Experience";
  assert.equal(OA.isTitleHeading(job, job), true);
  assert.equal(OA.isTitleHeading("Apply for Product Manager", job), true);
  assert.equal(OA.isTitleHeading("Apply: Product Manager", ""), true);
  assert.equal(OA.isTitleHeading("Education", job), false);
  assert.equal(OA.isTitleHeading("Work experience", ""), false);
  assert.equal(OA.isTitleHeading("Applicant details", ""), false);
});

test("sections named with another word first still count", () => {
  const p = { email: "a@x.com", phone: "555", startDate: "2027-06-01" };
  assert.equal(OA.ruleValue({ label: "Professional references · Email", name: "" }, p), undefined);
  assert.equal(OA.ruleValue({ label: "Your references · Phone", name: "" }, p), undefined);
  assert.equal(OA.ruleValue({ label: "Professional experience · Start date", name: "" }, p), undefined);
  assert.equal(OA.ruleValue({ label: "Previous employment · Start date", name: "" }, p), undefined);
  assert.equal(OA.ruleValue({ label: "Your education · Start date", name: "" }, p), undefined);
});

test("ARIA checkboxes go through the consent check", () => {
  assert.equal(OA.isConsentField({ kind: "checkbox", single: true, label: "I agree to the privacy policy", options: ["Yes", "No"] }), true);
});

test("date parts and ISO values", () => {
  assert.deepEqual(OA.dateParts("06/01/2027"), { y: 2027, m: 6, d: 1 });
  assert.deepEqual(OA.dateParts("May 2030"), { y: 2030, m: 5, d: null });
  assert.equal(OA.isoDate("2027-06-01", "date"), "2027-06-01");
  assert.equal(OA.isoDate("June 2027", "date"), "2027-06-01");
  assert.equal(OA.isoDate("June 2027", "month"), "2027-06");
  for (const bad of ["ASAP", "Summer 2027", "", "13/40/2027"]) assert.equal(OA.dateParts(bad), null, bad);
});

test("every accepted date format, and impossible dates", () => {
  assert.deepEqual(OA.dateParts("2027-06-01"), { y: 2027, m: 6, d: 1 });
  assert.deepEqual(OA.dateParts("2027-06"), { y: 2027, m: 6, d: null });
  assert.deepEqual(OA.dateParts("6/2027"), { y: 2027, m: 6, d: null });
  assert.deepEqual(OA.dateParts("June 2027"), { y: 2027, m: 6, d: null });
  assert.deepEqual(OA.dateParts("Jun 1, 2027"), { y: 2027, m: 6, d: 1 });
  assert.deepEqual(OA.dateParts(" Sept. 30, 2027 "), { y: 2027, m: 9, d: 30 });
  for (const bad of ["2027-13-01", "2027-02-30", "02/30/2027", "0/2027", "Next week", "Ju 2027", "1 2027", null, undefined]) assert.equal(OA.dateParts(bad), null, String(bad));
  assert.equal(OA.isoDate("6/2027", "month"), "2027-06");
  assert.equal(OA.isoDate("Jun 1, 2027", "date"), "2027-06-01");
  assert.equal(OA.isoDate("ASAP", "date"), null);
});

test("thank-you wording on unknown sites", () => {
  for (const t of ["Your application has been received.", "We have received your application", "You have successfully applied!", "Thanks for your interest in Northwind. Your application was received.", "Thanks for your interest in Northwind Labs. We got everything you submitted."]) assert.ok(OA.GENERIC_THANKS_RE.test(t), t);
  for (const t of ["Thanks for your interest in Northwind Labs.", "Apply now", "Interested? Submit your application below."]) assert.ok(!OA.GENERIC_THANKS_RE.test(t), t);
});

test("a thank-you counts on an unknown site only once the form is gone, and stays gone", () => {
  if (!OA.adapters.some((a) => a.name === "generic")) new Function(fs.readFileSync("src/content/adapters/generic.js", "utf8"))();
  const gen = OA.adapters.find((a) => a.name === "generic");
  const realNow = Date.now;
  let now = 1_000_000;
  Date.now = () => now;
  // A page with an application area (5 fields and a Submit) that can be disabled, hidden, or removed.
  const page = () => {
    const body = { tagName: "BODY", isConnected: true, innerText: "" };
    const area = { tagName: "DIV", parentElement: body, isConnected: true, contains: () => true };
    const node = (props) => ({ parentElement: area, isConnected: true, getBoundingClientRect: () => (props.hidden ? { width: 0, height: 0 } : { width: 10, height: 10 }), matches: () => false, ...props });
    const fields = Array.from({ length: 5 }, () => node({ tagName: "INPUT", type: "text" }));
    const submit = node({ tagName: "BUTTON", innerText: "Submit application" });
    const pick = (s) => (s.startsWith("button") ? [submit] : s.startsWith("input:not") ? fields : []);
    area.querySelectorAll = pick;
    const p = {
      body, area, fields, submit,
      doc: { body, querySelector: () => null, querySelectorAll: (s) => (area.isConnected ? pick(s) : []) },
      text: (t) => (body.innerText = t),
      set: (props) => [...fields, submit].forEach((e) => Object.assign(e, props)),
      remove: () => [area, ...fields, submit].forEach((e) => (e.isConnected = false)),
    };
    globalThis.document = p.doc;
    now += 5000; // past the area cache's max age, and the last look (no MutationObserver here)
    return p;
  };
  const later = (ms = 1100) => (now += ms);
  // Both checks, about a second apart (the poll's pace), must agree.
  const twice = () => [gen.isConfirmation(), (later(), gen.isConfirmation())];
  globalThis.getComputedStyle = (el) => ({ display: el.hidden ? "none" : "block", visibility: "visible" });
  try {
    let p = page();
    p.text("Thanks for your interest in Northwind Labs. Thank you for applying!");
    gen.bestArea();
    assert.deepEqual(twice(), [false, false], "a posting that thanks you, beside the form");
    p.set({ disabled: true }); // the site disables the form while it sends
    assert.deepEqual(twice(), [false, false], "the form disabled while sending, under thanking posting text");
    p.set({ disabled: false, hidden: true }); // one step hidden before the next shows
    assert.deepEqual(twice(), [false, false], "a step hidden between steps, under thanking posting text");
    p.set({ hidden: false });
    p.text("Thanks for your interest. Once received, we review every application.");
    later(3000);
    gen.bestArea();
    p.set({ disabled: true });
    assert.deepEqual(twice(), [false, false], "posting text seen with the form isn't new");

    p = page();
    p.text("Senior Engineer. Apply below.");
    gen.bestArea();
    p.remove();
    assert.equal(gen.isConfirmation(), false, "no thank-you words: not a confirmation");
    p.text("You have successfully applied!");
    assert.deepEqual(twice(), [false, true], "the form gone and a new thank-you: true on the second look");

    p = page();
    p.text("Data Analyst. Apply below.");
    gen.bestArea();
    p.remove();
    p.text("Your application was submitted.");
    assert.equal(gen.isConfirmation(), false);
    later(300);
    assert.equal(gen.isConfirmation(), false, "less than a second later is too soon");
    later(10000);
    assert.equal(gen.isConfirmation(), false, "a look long after the last one starts over");
    [p.area, ...p.fields, p.submit].forEach((e) => (e.isConnected = true)); // the form comes back (a send that failed)
    later();
    assert.equal(gen.isConfirmation(), false, "the form came back: not a confirmation");

    p = page();
    p.text("QA Analyst. Apply below.");
    gen.bestArea();
    p.submit.isConnected = false; // the area stays, its Submit is gone
    p.area.querySelectorAll = (s) => (s.startsWith("button") ? [] : s.startsWith("input:not") ? p.fields : []);
    globalThis.document = { ...p.doc, querySelectorAll: (s) => p.area.querySelectorAll(s) };
    p.text("We have received your application. QA Analyst.");
    assert.deepEqual(twice(), [false, true], "no Submit left and a new thank-you");
  } finally {
    Date.now = realNow;
    globalThis.document = { querySelector: () => null, querySelectorAll: () => [] };
    delete globalThis.getComputedStyle;
  }
});

test("a long disclaimer naming several EEO categories gets no profile answer; one naming one still does", () => {
  const p = { race: "Asian", gender: "Male", veteran: "I am not a protected veteran", disability: "No" };
  const several = "If you are applying for a job outside of the U.S. and do not wish to participate, please select Decline to Self-Identify. We do not discriminate on the basis of race, religion, color, gender, gender identity, veteran status, or disability, and the information you give is voluntary.";
  assert.equal(OA.ruleValue({ label: several, name: "" }, p), undefined);
  const one = "Are you a protected veteran? Please choose the option that applies to you from the list below, as defined under VEVRAA and the related regulations of the Department of Labor, if you wish to answer.";
  assert.equal(OA.ruleValue({ label: one, name: "" }, p), "I am not a protected veteran");
});
