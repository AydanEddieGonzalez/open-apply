// Common questions: matching differently worded questions, learning answers from applications.
import { test } from "node:test";
import assert from "node:assert/strict";
import { findAnswer, mergeAnswers, withCommonQuestions, similarity, COMMON_QUESTIONS } from "../src/lib/answers.js";

const saved = [
  { q: "Are you willing to travel for work?", a: "Yes", kind: "yesno" },
  { q: "Do you have a valid driver's license?", a: "No", kind: "yesno" },
  { q: "What is your notice period?", a: "Two weeks", kind: "text" },
  { q: "Are you open to a hybrid schedule?", a: "", kind: "yesno" },
];

test("saved answers match the same question worded differently", () => {
  assert.equal(findAnswer("Are you open to travel?", saved), "Yes");
  assert.equal(findAnswer("Are you comfortable traveling for work? *", saved), "Yes");
  assert.equal(findAnswer("Do you possess a valid drivers licence?", saved), "No");
  assert.equal(findAnswer("Notice period", saved), "Two weeks");
});

test("unrelated or unanswered questions get nothing", () => {
  assert.equal(findAnswer("Are you open to a hybrid schedule?", saved), undefined, "blank answers aren't used");
  assert.equal(findAnswer("Why do you want to work here?", saved), undefined);
  assert.equal(findAnswer("Are you willing to relocate?", saved), undefined);
  assert.ok(similarity("Can you pass a background check?", "Can you pass a drug screening?") < 0.6);
});

test("answers from an application update saved ones or are added as learned", () => {
  const merged = mergeAnswers(saved, [
    { q: "Are you willing to travel for work? *", a: "No" },
    { q: "Are you comfortable working in a fast-paced startup?", a: "Yes" },
    { q: "Leave me out", a: "" },
    { q: "Essay", a: "x".repeat(400) },
  ], 123);
  assert.equal(merged.find((x) => x.q === "Are you willing to travel for work?").a, "No");
  const learned = merged.find((x) => /fast-paced/.test(x.q));
  assert.deepEqual(learned, { q: "Are you comfortable working in a fast-paced startup?", a: "Yes", kind: "yesno", learned: true, updatedAt: 123 });
  assert.equal(merged.length, saved.length + 1);
});

test("the tab lists built-in common questions the user hasn't saved", () => {
  const list = withCommonQuestions(saved);
  assert.ok(list.some((x) => /18 years old/.test(x.q) && x.a === ""));
  assert.equal(list.filter((x) => /travel/.test(x.q)).length, 1, "no duplicate of a saved question");
  assert.equal(withCommonQuestions([]).length, COMMON_QUESTIONS.length);
});

test("passwords and other secrets are never learned, shown, or reused", async () => {
  const { isSensitiveQuestion, withoutSensitive } = await import("../src/lib/answers.js");
  for (const q of ["Password", "Verify New Password *", "Enter your PIN", "Verification code", "Social Security Number", "Security question answer", "Credit card number"]) {
    assert.ok(isSensitiveQuestion(q), q);
  }
  for (const q of ["Are you willing to travel for work?", "Do you have a valid driver's license?", "Spinning up new teams: interested?"]) {
    assert.ok(!isSensitiveQuestion(q), q);
  }
  const stored = [{ q: "Password", a: "hunter2", learned: true }, { q: "What is your notice period?", a: "Two weeks" }];
  assert.deepEqual(withoutSensitive(stored).map((x) => x.q), ["What is your notice period?"]);
  const merged = mergeAnswers(stored, [{ q: "Verify New Password", a: "hunter2" }, { q: "Are you open to relocation?", a: "Yes" }]);
  assert.ok(!merged.some((x) => /password/i.test(x.q)), "old and new passwords dropped");
  assert.ok(merged.some((x) => /relocation/.test(x.q)));
  assert.equal(findAnswer("Password", stored), undefined);
  assert.ok(!withCommonQuestions(stored).some((x) => x.q === "Password"));
});

test("different countries or numbers are different questions", () => {
  const us = [{ q: "Are you willing to relocate to the US?", a: "Yes" }, { q: "Can you work in the office five days a week?", a: "No" }];
  assert.equal(findAnswer("Are you willing to relocate to the UK?", us), undefined);
  assert.equal(findAnswer("Are you willing to relocate to the United States?", us), "Yes");
  assert.equal(findAnswer("Can you work in the office two days a week?", us), undefined);
  assert.equal(findAnswer("Can you work in the office 5 days a week?", us), "No");
  assert.ok(similarity("Tell us about your US work authorization", "Tell us about your work authorization") === 0, "the country US counts, the pronoun doesn't");
  const merged = mergeAnswers(us, [{ q: "Can you work in the office two days a week?", a: "Yes" }]);
  assert.equal(merged.find((x) => /five/.test(x.q)).a, "No", "a two-day answer doesn't overwrite the five-day one");
  assert.equal(merged.length, 3);
});

test("personal ID questions are never learned", async () => {
  const { isSensitiveQuestion } = await import("../src/lib/answers.js");
  for (const q of ["Passport number", "Driver's license number", "Date of birth", "DOB", "Tax ID", "National ID number", "National Insurance number", "Username", "What is your mother's maiden name?", "Name of your first pet"]) {
    assert.ok(isSensitiveQuestion(q), q);
  }
  for (const q of ["Are you at least 18 years old?", "Do you have a valid driver's license?", "Are you willing to relocate?", "How did you hear about us?"]) {
    assert.ok(!isSensitiveQuestion(q), q);
  }
});

test("a deleted learned answer isn't learned or shown again", async () => {
  const { answersAfterEdit } = await import("../src/lib/answers.js");
  const learned = { q: "Do you know Rust?", a: "No", learned: true };
  const after = answersAfterEdit([saved[0]], [saved[0], learned], [learned]);
  assert.deepEqual(after.find((x) => x.ignored), { q: "Do you know Rust?", a: "", ignored: true });
  assert.ok(!withCommonQuestions(after).some((x) => x.q === "Do you know Rust?"), "hidden from the tab");
  assert.equal(findAnswer("Do you know Rust?", after), undefined);
  const again = mergeAnswers(after, [{ q: "Do you know Rust?", a: "Yes" }]);
  assert.ok(!again.some((x) => x.q === "Do you know Rust?" && !x.ignored), "not learned again");
  const readded = answersAfterEdit([{ q: "Do you know Rust?", a: "Yes" }], after, []);
  assert.ok(!readded.some((x) => x.ignored), "adding it back yourself clears the marker");
});

test("a question about one company or place isn't the same question about another", () => {
  const saved = [
    { q: "Do you know anyone who currently works at Stripe?", a: "Yes" },
    { q: "Have you previously worked at Google before?", a: "Yes" },
    { q: "Are you willing to relocate to New York?", a: "Yes" },
  ];
  assert.equal(findAnswer("Do you know anyone who currently works at Airbnb?", saved), undefined);
  assert.equal(findAnswer("Have you previously worked at Meta before?", saved), undefined);
  assert.equal(findAnswer("Are you willing to relocate to Austin?", saved), undefined);
  // The same company or place still matches, and so do Title Case labels.
  assert.equal(findAnswer("Do you know anyone who works at Stripe currently?", saved), "Yes");
  assert.equal(findAnswer("Are You Willing To Relocate To New York?", saved), "Yes");
  assert.equal(findAnswer("Are You Willing To Travel For Work?", [{ q: "Are you willing to travel for work?", a: "No" }]), "No");
});

test("questions about this employer (worked for us, applied here before, relatives here) are never learned or reused", () => {
  const employerQs = [
    "Have you previously worked for us?",
    "Have you applied to this company in the last 12 months?",
    "Are you a current or former employee?",
    "Do you have relatives who work here?",
    "Have you ever been employed by our company?",
    "Do you know anyone who works at our organization?",
  ];
  const learned = mergeAnswers([], employerQs.map((q) => ({ q, a: "Yes" })));
  assert.deepEqual(learned, [], "not learned");
  // Saved by hand earlier, or learned before this rule: not reused on another application.
  for (const q of employerQs) assert.equal(findAnswer(q, [{ q, a: "Yes", learned: true }]), undefined, q);
  // Ordinary questions still are.
  assert.equal(findAnswer("Are you willing to work here on-site?", [{ q: "Are you willing to work on-site?", a: "Yes" }]), "Yes");
  assert.equal(mergeAnswers([], [{ q: "Are you willing to travel?", a: "Yes" }]).length, 1);
});

test("the nonimmigrant visa question matches an employer's long wording, not a sponsorship question", () => {
  const saved = [{ q: "Do you currently hold a nonimmigrant visa (H, L, E, J, or F)?", a: "No" }];
  const ti = "U.S. Immigration Form: Do you currently hold an H, L, E, J, or F nonimmigrant visa (examples: H-1B, H-2B, H-4, L-1, L-2, E-1, E-2, J-1, J-2, F-1, etc.)?";
  assert.equal(findAnswer(ti, saved), "No");
  assert.equal(findAnswer("Are you currently on an F-1 student visa?", saved), "No");
  assert.equal(findAnswer("Will you require sponsorship for an H-1B visa?", saved), undefined);
  assert.equal(findAnswer("Do you have a valid driver's license?", saved), undefined);
  assert.ok(withCommonQuestions([]).every((x) => !("match" in x)), "the matcher isn't saved with the rows");
});
