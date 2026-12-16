// Degree levels: a job's minimum degree (required, not preferred) and the user's highest degree.
import { test } from "node:test";
import assert from "node:assert/strict";
const { degreeLevelOf, userDegreeLevel, degreeRequirement, degreeFits } = await import("../src/lib/jobs.js");

test("degreeLevelOf", () => {
  assert.equal(degreeLevelOf("B.S. Computer Science"), 2);
  assert.equal(degreeLevelOf("Bachelor of Arts"), 2);
  assert.equal(degreeLevelOf("Master of Business Administration (MBA)"), 3);
  assert.equal(degreeLevelOf("M.Eng"), 3);
  assert.equal(degreeLevelOf("Ph.D. Statistics"), 4);
  assert.equal(degreeLevelOf("High School Diploma"), 0);
  assert.equal(degreeLevelOf("Associate of Arts"), 1);
  assert.equal(degreeLevelOf("MS Excel"), null);
  assert.equal(degreeLevelOf(""), null);
});

test("userDegreeLevel: highest, in-progress counts, empty means unknown", () => {
  assert.equal(userDegreeLevel({ degree: "BS", education: [{ degree: "M.S. Data Science", end: "May 2030" }] }), 3);
  assert.equal(userDegreeLevel({ education: [{ school: "Lincoln High School", degree: "" }] }), 0);
  assert.equal(userDegreeLevel({}), null);
  assert.equal(userDegreeLevel({ degree: "", education: [] }), null);
});

test("degreeRequirement: required vs preferred", () => {
  assert.deepEqual(degreeRequirement({}, "Requirements:\nBachelor's degree in CS.\nPreferred:\nMaster's degree."), { min: 2, preferred: 3, equivalent: false });
  assert.equal(degreeRequirement({}, "Master's degree preferred. Bachelor's required.").min, 2);
  assert.equal(degreeRequirement({}, "PhD in Machine Learning is a plus.").min, null);
  assert.equal(degreeRequirement({}, "BS/MS/PhD in Computer Science.").min, 2);
  assert.equal(degreeRequirement({}, "Bachelor's degree or higher in a related field.").min, 2);
  assert.equal(degreeRequirement({}, "Master's or above required.").min, 3);
  assert.equal(degreeRequirement({}, "Proficiency in MS Excel required.").min, null);
});

test("degreeRequirement: equivalent experience, lists, titles", () => {
  assert.equal(degreeRequirement({}, "PhD or equivalent practical experience.").equivalent, true);
  assert.equal(degreeRequirement({ degrees: ["Master's", "PhD"] }, "").min, 3);
  assert.equal(degreeRequirement({ title: "Research Scientist Intern, PhD" }, "").min, 4);
  assert.equal(degreeRequirement({ title: "Software Engineer" }, "").min, null);
});

test("degreeFits: every level, not just PhD", () => {
  assert.equal(degreeFits({}, 2, "Master's degree required."), false);
  assert.equal(degreeFits({}, 3, "Master's degree required."), true);
  assert.equal(degreeFits({}, 0, "Bachelor's degree required."), false);
  assert.equal(degreeFits({}, null, "Bachelor's degree required."), true);
  assert.equal(degreeFits({}, 2, "PhD or equivalent experience."), true);
  assert.equal(degreeFits({}, 2, "Bachelor's required. Master's preferred."), true);
  assert.equal(degreeFits({ degrees: ["PhD"] }, 2), false);
});

test("degreeRequirement: state abbreviations aren't degrees", () => {
  assert.equal(degreeRequirement({}, "Location: Jackson, MS.").min, null);
  assert.equal(degreeRequirement({}, "Offices in Boston, MA and Starkville, MS.").min, null);
  assert.equal(degreeRequirement({}, "BS in Computer Science required.").min, 2);
  assert.equal(degreeRequirement({}, "BS or MS in a quantitative field.").min, 2);
});
