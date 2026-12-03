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
