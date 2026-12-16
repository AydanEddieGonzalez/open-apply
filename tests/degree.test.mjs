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

test("review: a high school next to an unread college degree isn't 'no degree'", () => {
  assert.equal(userDegreeLevel({ education: [{ school: "Lincoln High School" }, { school: "Harvard", degree: "A.B. Computer Science" }] }), 2);
  assert.equal(userDegreeLevel({ education: [{ school: "Lincoln High School" }, { school: "INSA Lyon", degree: "Diplome d'ingenieur" }] }), null);
  for (const d of ["BSN", "B.Com", "BSE", "BSEE", "BFA", "BArch", "BASc"]) assert.equal(degreeLevelOf(d), 2, d);
  for (const d of ["MSCS", "MSE", "MPH", "MFA", "MSW", "MEd", "MSEE"]) assert.equal(degreeLevelOf(d), 3, d);
  assert.equal(userDegreeLevel({ education: [{ degree: "BS" }, { degree: "MSCS" }] }), 3);
});

test("review: everyday words in a posting aren't a Master's or Bachelor's", () => {
  for (const t of ["Keep p99 latency under 50 ms.", "Partner with the Scrum Master.", "Experience with master data management.",
    "Use MS Visio and MS Windows Server.", "Report to Ms. Jones.", "Based in OXFORD, MS.", "Based in Starkville MS.",
    "We are masters of our craft.", "Partner with the BA team."]) assert.equal(degreeRequirement({}, t).min, null, t);
  assert.equal(degreeRequirement({}, "MS in Computer Science required.").min, 3);
  assert.equal(degreeRequirement({}, "Masters degree in Statistics.").min, 3);
  assert.equal(degreeRequirement({}, "BS, MS, or PhD in Physics.").min, 2);
});

test("review: a short bullet under Preferred stays preferred", () => {
  const t = "Preferred Qualifications\n- 3+ years of Python\n- Master's degree in Computer Science";
  assert.deepEqual(degreeRequirement({}, t), { min: null, preferred: 3, equivalent: false });
});

test("review: Associate's alone is an Associate degree", () => {
  assert.equal(degreeLevelOf("Associate's"), 1);
  assert.equal(degreeRequirement({ degrees: ["Associate's", "Bachelor's"] }).min, 1);
  assert.equal(degreeLevelOf("Associate Product Manager"), null);
});

// Profiles: a view holds only the schools its profile picks, and its flat degree is the latest-ending
// school's. The degree filter reads the whole history (the base) instead.
test("profiles: a profile that picks no school still filters by the history's degree", async () => {
  const { profileView, historyDegreeLevel } = await import("../src/lib/profiles.js");
  const { quickFit } = await import("../src/lib/fit.js");
  const { forYouList } = await import("../src/lib/alerts.js");
  const base = {
    education: [
      { id: "e1", school: "MIT", degree: "Master of Science", start: "2018", end: "2020", bullets: [] },
      { id: "e2", school: "Open University", degree: "Bachelor of Arts", start: "2024", end: "Present", bullets: [] },
    ],
    experience: [], projects: [], other: [], skills: [{ label: "", items: ["Python"] }],
  };
  const view = profileView(base, { id: "p", picks: { education: [], experience: [], projects: [], other: [] }, skills: [{ label: "", items: ["Python"] }], preferences: {} });
  assert.equal(view.education.length, 0, "the profile picks no school");
  assert.equal(userDegreeLevel(view), 2, "the view alone reads lower");
  const level = historyDegreeLevel(base);
  assert.equal(level, 3, "the history's highest degree");
  assert.equal(historyDegreeLevel({ degree: "BS", education: [] }), 2, "no history: the typed degree");
  const job = { id: "m", title: "Research Engineer", company: "Acme", url: "https://x.com/m", posted: Date.now(), locations: [], degrees: ["Master's"] };
  assert.deepEqual(forYouList([job], { degreeLevel: level }).map((j) => j.id), ["m"], "Matches keeps a Master's job");
  const text = "Python ".repeat(40) + "\nMaster's degree required.";
  const fit = quickFit(job, text, { ...view, resumeText: "Python" }, { degreeLevel: level });
  assert.ok(fit.strengths.some((s) => /Master's, which you have/.test(s)), fit.strengths.join("; "));
  assert.ok(!fit.gaps.some((g) => /Requires/.test(g)), fit.gaps.join("; "));
});
