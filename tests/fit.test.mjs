// Run with: node --test tests/
import { test } from "node:test";
import assert from "node:assert/strict";

globalThis.chrome = { storage: { local: { get: async () => ({}), set: async () => {} } } };
const { quickFit, degreeOk, resumeHash } = await import("../src/lib/fit.js");
const { focusDescription, matchScorePrompt } = await import("../src/lib/prompts.js");

const filler = "We are a fast-growing company building tools for everyone. ".repeat(4);
const POSTING = `${filler}\nRequirements\n- Python and PyTorch\n- SQL\n- Pursuing a Bachelor's degree`;
const profile = (extra = {}) => ({
  resumeText: "## Skills\nPython, PyTorch, Java\n## Education\n### UC Berkeley | Bachelor of Arts",
  degree: "Bachelor of Arts",
  needsSponsorship: "No",
  experience: [{ title: "ML Intern" }],
  preferences: { jobTypes: ["Internship"] },
  ...extra,
});

test("quickFit scores skill overlap and explains it", () => {
  const f = quickFit({ title: "ML Intern", type: "Internship" }, POSTING, profile());
  assert.equal(f.source, "quick");
  assert.ok(f.score >= 70, `score ${f.score}`);
  assert.equal(f.verdict, "apply");
  assert.match(f.strengths.join(" "), /2 of 3 listed skills/);
  assert.match(f.gaps.join(" "), /Not on your resume: SQL/);
});

test("quickFit flags sponsorship blockers and senior roles", () => {
  const text = POSTING + "\nWe do not sponsor visas.";
  const f = quickFit({ title: "Senior ML Engineer", type: "Full-time" }, text, profile({ needsSponsorship: "Yes" }));
  assert.ok(f.score < 45, `score ${f.score}`);
  assert.equal(f.verdict, "skip");
  assert.equal(f.gaps[0], "Does not offer sponsorship");
});

test("quickFit returns null when there's nothing to score", () => {
  assert.equal(quickFit({ title: "x" }, "short", profile()), null);
  assert.equal(quickFit({ title: "x" }, POSTING, { preferences: {} }), null);
});

test("degreeOk", () => {
  assert.equal(degreeOk(["Bachelor's"], { degree: "B.S. Computer Science" }), true);
  assert.equal(degreeOk(["PhD"], { degree: "Bachelor of Arts" }), false);
  assert.equal(degreeOk(["PhD"], {}), null);
});

test("resumeHash changes with the resume", () => {
  assert.equal(resumeHash({ resumeText: "a" }), resumeHash({ resumeText: "a" }));
  assert.notEqual(resumeHash({ resumeText: "a" }), resumeHash({ resumeText: "b" }));
});

test("focusDescription keeps requirement sections ahead of boilerplate", () => {
  const about = Array.from({ length: 40 }, (_, i) => `We love our customers and our culture, point ${i}.`).join("\n");
  const text = `About us\n${about}\nWhat you'll need\n- Python and PyTorch\n- Train ranking models`;
  const out = focusDescription(text, 400);
  assert.ok(out.length <= 400);
  assert.match(out, /Python and PyTorch/);
  assert.match(out, /Train ranking models/, "bullets under a requirements heading are kept");
  assert.equal(focusDescription("short", 400), "short");
  const oneLine = "We build things. ".repeat(60) + "You must know Python and SQL.";
  assert.match(focusDescription(oneLine, 300), /must know Python/, "splits on sentences when there are no line breaks");
  assert.equal(focusDescription("y".repeat(900), 300).length, 300, "falls back to a plain cut");
});

test("fit prompt stays small and keeps the truth rule", () => {
  const big = "x".repeat(50000);
  const { system, prompt } = matchScorePrompt({ profile: { resumeText: big, needsSponsorship: "No" }, job: { title: "T", company: "C", description: big } });
  assert.match(system, /Never invent/);
  assert.ok(prompt.length < 10000, `prompt ${prompt.length} chars`);
});

test("quickFit: a preferred degree is no gap; a required one above yours is", () => {
  const pref = quickFit({ title: "ML Intern", type: "Internship" }, `${filler}\nPython. Bachelor's degree required. Master's degree preferred.`, profile({ degree: "BS" }));
  assert.ok(!pref.gaps.some((g) => /degree|master|bachelor/i.test(g)), pref.gaps.join("; "));
  const req = quickFit({ title: "ML Intern", type: "Internship" }, `${filler}\nPython. Master's degree required.`, profile({ degree: "BS" }));
  assert.ok(req.gaps.includes("Requires a Master's"), req.gaps.join("; "));
});
