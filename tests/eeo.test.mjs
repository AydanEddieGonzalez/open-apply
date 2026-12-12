// Autofill accuracy: self-identification (EEO) answers picked from the field's own options, option
// matching that respects "not", and profile rules that stay off questions that only look like theirs.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { withoutGuessedEligibility, answerQuestionsPrompt } from "../src/lib/prompts.js";

globalThis.window = globalThis;
globalThis.document = { querySelector: () => null, querySelectorAll: () => [] };
globalThis.location = { host: "example.com", href: "https://example.com/" };
globalThis.chrome = { storage: { local: { get: async () => ({}), set: async () => {} } } };
for (const f of ["src/content/core.js", "src/content/sections.js"]) new Function(fs.readFileSync(f, "utf8"))();
const OA = globalThis.OA;

const pick = (options, value) => {
  const i = OA.matchOption(options, value);
  return i < 0 ? null : options[i];
};
const ask = (label, options, profile, kind = "select") => OA.ruleValue({ label, name: "", kind, options }, profile);

const DECLINE = "Decline to self-identify";
const HISPANIC_ME = { hispanic: "Yes", race: DECLINE, gender: "Male", veteran: "I am not a protected veteran", disability: "No, I do not have a disability" };
const RACES = ["American Indian or Alaska Native", "Asian", "Black or African American", "Hispanic or Latino", "Native Hawaiian or Other Pacific Islander", "White", "Two or More Races", "Decline to self-identify"];
const RACES_NOT_HISP = ["Hispanic or Latino", "White (Not Hispanic or Latino)", "Black or African American (Not Hispanic or Latino)", "Asian (Not Hispanic or Latino)", "Two or More Races (Not Hispanic or Latino)", "I don't wish to answer"];

test("1. combined Race/Ethnicity list: Hispanic = Yes picks Hispanic or Latino, not Decline (the reported bug)", () => {
  assert.equal(ask("Race/Ethnicity", RACES, HISPANIC_ME), "Hispanic or Latino");
  assert.equal(ask("What is your race?", RACES, HISPANIC_ME), "Hispanic or Latino");
});

test("2. an Ethnicity label over a list of races is the combined question", () => {
  assert.equal(ask("Ethnicity", RACES, HISPANIC_ME), "Hispanic or Latino");
  // Hispanic first even when a race is set too (EEO-1 counts Hispanic first).
  assert.equal(ask("Ethnicity", RACES, { ...HISPANIC_ME, race: "White" }), "Hispanic or Latino");
});

test("3-4. a two-way Hispanic list gets the Hispanic answer's meaning", () => {
  const two = ["Hispanic or Latino", "Not Hispanic or Latino", "Decline to self-identify"];
  assert.equal(ask("Are you Hispanic/Latino?", two, HISPANIC_ME), "Hispanic or Latino");
  assert.equal(ask("Are you Hispanic/Latino?", two, { ...HISPANIC_ME, hispanic: "No" }), "Not Hispanic or Latino");
  assert.equal(ask("Are you Hispanic/Latino?", two, { ...HISPANIC_ME, hispanic: DECLINE }), "Decline to self-identify");
  // Labelled "Ethnicity" (no race options): the Hispanic question too.
  assert.equal(ask("Ethnicity", two, { ...HISPANIC_ME, hispanic: "No" }), "Not Hispanic or Latino");
  // Plain Yes / No still works.
  assert.equal(ask("Are you Hispanic or Latino?", ["Yes", "No", "Decline to self-identify"], HISPANIC_ME), "Yes");
});

test("5. Hispanic never lands on a 'White (Not Hispanic or Latino)' option", () => {
  assert.equal(ask("Race/Ethnicity", RACES_NOT_HISP, HISPANIC_ME), "Hispanic or Latino");
  assert.equal(pick(["White (Not Hispanic or Latino)", "Hispanic or Latino"], "Hispanic or Latino"), "Hispanic or Latino");
  assert.equal(pick(["White (Not Hispanic or Latino)", "Black (Not Hispanic or Latino)"], "Hispanic or Latino"), null);
});

test("6. a Hispanic label over a list of races gets the race logic, not a bare Yes", () => {
  assert.equal(ask("Race / Ethnicity (select Hispanic or Latino if it applies)", RACES, HISPANIC_ME), "Hispanic or Latino");
  assert.equal(ask("Race / Ethnicity (select Hispanic or Latino if it applies)", RACES, { ...HISPANIC_ME, hispanic: "No", race: "Asian" }), "Asian");
});

test("7. Race = Hispanic or Latino in the profile counts as Hispanic = Yes", () => {
  const p = { ...HISPANIC_ME, hispanic: DECLINE, race: "Hispanic or Latino" };
  assert.equal(ask("Are you Hispanic or Latino?", ["Yes", "No"], p), "Yes");
  assert.equal(ask("Race", RACES, p), "Hispanic or Latino");
});

test("8. a check-all-that-apply race list gets Hispanic and the race", () => {
  const p = { ...HISPANIC_ME, race: "White" };
  assert.deepEqual(ask("Race (check all that apply)", RACES, p, "checkbox"), ["Hispanic or Latino", "White"]);
  assert.deepEqual(ask("Race (check all that apply)", RACES, { ...HISPANIC_ME, hispanic: "No", race: "Asian" }, "checkbox"), ["Asian"]);
  assert.deepEqual(ask("Race (check all that apply)", RACES, { ...HISPANIC_ME, hispanic: DECLINE }, "checkbox"), ["Decline to self-identify"]);
});

test("9. Race without a Hispanic option (Greenhouse asks it separately) gets the race", () => {
  const races = RACES.filter((o) => o !== "Hispanic or Latino");
  assert.equal(ask("Race", races, { ...HISPANIC_ME, race: "White" }), "White");
  assert.equal(ask("Race", races, HISPANIC_ME), "Decline to self-identify");
  // No options known (a text box): the race, else Hispanic for a Hispanic user.
  assert.equal(OA.ruleValue({ label: "Race/Ethnicity", name: "" }, HISPANIC_ME), "Hispanic or Latino");
  assert.equal(OA.ruleValue({ label: "Race", name: "" }, { ...HISPANIC_ME, race: "Asian" }), "Asian");
});

test("10. a long disclaimer naming several categories is answered from what its options ask", () => {
  const several = "If you are applying for a job outside of the U.S. and do not wish to participate, please select Decline to Self-Identify. We do not discriminate on the basis of race, religion, color, gender, gender identity, veteran status, or disability, and the information you give is voluntary.";
  const vets = ["I am a protected veteran", "I am not a protected veteran", "I don't wish to answer"];
  assert.equal(ask(several, vets, HISPANIC_ME), "I am not a protected veteran");
  assert.equal(ask(several, RACES, HISPANIC_ME), "Hispanic or Latino");
  assert.equal(ask(several, ["Yes", "No"], HISPANIC_ME), undefined);
});

test("11. gender words: Male finds Man, Female finds Woman, Non-binary finds Nonbinary", () => {
  const g = ["Man", "Woman", "Nonbinary", "I prefer not to say"];
  assert.equal(ask("Gender", g, HISPANIC_ME), "Man");
  assert.equal(ask("Gender", g, { gender: "Female" }), "Woman");
  assert.equal(ask("Gender identity", g, { gender: "Non-binary" }), "Nonbinary");
  assert.equal(ask("Gender", ["Male", "Female"], { gender: "Male" }), "Male");
  assert.equal(ask("Gender", g, { gender: DECLINE }), "I prefer not to say");
});

test("12-13. the gender rule stays off transgender, sexual orientation, and sex offender questions", () => {
  const p = { gender: "Male" };
  assert.equal(ask("Is your gender identity the same as the sex you were assigned at birth?", ["Yes", "No"], p), undefined);
  assert.equal(ask("Do you identify as transgender?", ["Yes", "No"], p), undefined);
  assert.equal(ask("Sexual orientation", ["Heterosexual", "Gay", "Bisexual"], p), undefined);
  assert.equal(ask("Are you a registered sex offender?", ["Yes", "No"], p), undefined);
  assert.equal(ask("Sex", ["Male", "Female"], p), "Male");
});

test("14. the veteran rule stays off a spouse's service", () => {
  assert.equal(ask("Are you the spouse of an active duty military member or veteran?", ["Yes", "No"], HISPANIC_ME), undefined);
});

test("15. the disability rule stays off accommodation requests", () => {
  assert.equal(ask("Do you need a reasonable accommodation for a disability during the interview process?", ["Yes", "No"], HISPANIC_ME), undefined);
  assert.equal(ask("Disability status", ["Yes, I have a disability", "No, I do not have a disability", "I do not want to answer"], HISPANIC_ME), "No, I do not have a disability");
});

test("16. 'I identify as one or more ... protected veteran' answers Yes on a Yes/No list", () => {
  const p = { veteran: "I identify as one or more of the classifications of protected veteran" };
  assert.equal(ask("Are you a protected veteran?", ["Yes", "No", "Prefer not to say"], p), "Yes");
  assert.equal(ask("Are you a protected veteran?", ["Yes", "No", "Prefer not to say"], HISPANIC_ME), "No");
});

test("17. a negative answer never matches the positive option that contains its words", () => {
  assert.equal(pick(["Protected veteran", "Not a protected veteran", "Prefer not to say"], "I am not a protected veteran"), "Not a protected veteran");
  assert.equal(ask("Veteran status", ["Protected veteran", "Not a protected veteran", "Prefer not to say"], HISPANIC_ME), "Not a protected veteran");
  assert.equal(pick(["I have a disability", "I don't have a disability"], "No, I don't have a disability"), "I don't have a disability");
});

test("18. a negative answer never falls through to Yes", () => {
  assert.equal(pick(["Yes", "Prefer not to say"], "I am not a protected veteran"), null);
  assert.equal(pick(["Yes, I am a veteran", "Decline"], "I am not a veteran"), null);
  assert.equal(pick(["Yes", "No"], "I am"), "Yes");
});

test("19. more ways of declining are understood", () => {
  for (const o of ["Not specified", "Undisclosed", "I wish not to answer", "I choose not to disclose", "Prefer not to say"]) {
    assert.equal(pick(["Male", "Female", o], DECLINE), o, o);
    assert.equal(OA.isDeclineText(o), true, o);
  }
  assert.equal(OA.isDeclineText("Male"), false);
});

test("20. the closest containing option wins, not the first", () => {
  assert.equal(pick(["Other", "Native Hawaiian or Other Pacific Islander"], "Native Hawaiian or Other Pacific Islander (US)"), "Native Hawaiian or Other Pacific Islander");
});

test("21. a race still matches an option qualified '(Not Hispanic or Latino)'", () => {
  assert.equal(pick(["Hispanic or Latino", "Caucasian / White (Not Hispanic or Latino)"], "White"), "Caucasian / White (Not Hispanic or Latino)");
  assert.equal(ask("Race", RACES_NOT_HISP, { ...HISPANIC_ME, hispanic: "No", race: "Asian" }), "Asian (Not Hispanic or Latino)");
});

const P = { firstName: "A", lastName: "G", email: "a@b.co", phone: "555-0100", linkedin: "https://linkedin.com/in/ag", school: "UC Berkeley", salaryExpectation: "$120,000", country: "United States", city: "Berkeley", state: "CA", zip: "94704" };

test("22. Yes/No questions never get a URL, an email, a phone, or a school's name", () => {
  assert.equal(ask("Do you have a LinkedIn profile?", ["Yes", "No"], P, "radio"), undefined);
  assert.equal(ask("May we contact you by email about future roles?", ["Yes", "No"], P, "radio"), undefined);
  assert.equal(ask("Can we text your mobile phone?", ["Yes", "No"], P, "radio"), undefined);
  assert.equal(ask("Did you attend college?", ["Yes", "No"], P, "select"), undefined);
  // The text boxes still are.
  assert.equal(OA.ruleValue({ label: "LinkedIn profile", name: "", kind: "text" }, P), P.linkedin);
  assert.equal(OA.ruleValue({ label: "School", name: "", kind: "text" }, P), "UC Berkeley");
});

test("23. a current salary isn't filled with the expected one", () => {
  assert.equal(OA.ruleValue({ label: "Current salary", name: "" }, P), undefined);
  assert.equal(OA.ruleValue({ label: "What is your previous base salary?", name: "" }, P), undefined);
  assert.equal(OA.ruleValue({ label: "Salary expectations", name: "" }, P), "$120,000");
});

test("24-25. citizenship and birthplace aren't where the user lives", () => {
  assert.equal(OA.ruleValue({ label: "Country of citizenship", name: "" }, P), undefined);
  assert.equal(OA.ruleValue({ label: "Nationality (country)", name: "" }, P), undefined);
  assert.equal(OA.ruleValue({ label: "Country of birth", name: "" }, P), undefined);
  assert.equal(OA.ruleValue({ label: "City of birth", name: "" }, P), undefined);
  assert.equal(OA.ruleValue({ label: "Country", name: "" }, P), "United States");
  assert.equal(OA.ruleValue({ label: "City", name: "" }, P), "Berkeley");
});

test("26. 'Please state why...' isn't the State field", () => {
  assert.equal(OA.ruleValue({ label: "Please state why you are interested in this role", name: "" }, P), undefined);
  assert.equal(OA.ruleValue({ label: "State", name: "" }, P), "CA");
  assert.equal(OA.ruleValue({ label: "State/Province", name: "" }, P), "CA");
});

test("27. 'Postal address' isn't the ZIP code", () => {
  assert.notEqual(OA.ruleValue({ label: "Postal address", name: "" }, { ...P, address: "1 Main St" }), "94704");
  assert.equal(OA.ruleValue({ label: "Postal code", name: "" }, P), "94704");
  assert.equal(OA.ruleValue({ label: "ZIP", name: "" }, P), "94704");
});

test("28. a preferred work location isn't the home city", () => {
  assert.equal(OA.ruleValue({ label: "Preferred work location", name: "" }, P), undefined);
  assert.equal(OA.ruleValue({ label: "Which of our office locations would you like to work in?", name: "" }, P), undefined);
  assert.equal(OA.ruleValue({ label: "Current location", name: "" }, P), "Berkeley, CA");
});

test("29. a high school isn't the college", () => {
  assert.equal(OA.ruleValue({ label: "High school name", name: "" }, P), undefined);
  assert.equal(OA.ruleValue({ label: "University", name: "" }, P), "UC Berkeley");
});

test("30. the AI's demographic guesses are dropped unless the user gave the answer", () => {
  const questions = [
    { id: "a", type: "select", question: "Sexual orientation", options: ["Heterosexual", "Gay", "Prefer not to say"] },
    { id: "b", type: "select", question: "Race", options: RACES, savedAnswer: "Hispanic or Latino" },
    { id: "c", type: "radio", question: "Do you identify as transgender?", options: ["Yes", "No"] },
    { id: "d", type: "textarea", question: "Tell us how you would contribute to a team where people differ in race, gender, background, and experience, and give an example from your own work." },
  ];
  const out = withoutGuessedEligibility(
    [{ id: "a", value: "Heterosexual" }, { id: "b", value: "Hispanic or Latino" }, { id: "c", value: "No" }, { id: "d", value: "At my last job..." }],
    questions
  );
  assert.deepEqual(out.map((a) => a.value), ["", "Hispanic or Latino", "", "At my last job..."]);
});

test("31. the AI prompt says never to infer demographics", () => {
  const { prompt } = answerQuestionsPrompt({ profile: {}, job: {}, questions: [] });
  assert.match(prompt, /Demographic questions .* Never infer them from the candidate's name/);
});

test("EEO fields are recognized so their options are read first", () => {
  assert.equal(OA.isEeoField({ label: "Race/Ethnicity" }), true);
  assert.equal(OA.isEeoField({ label: "Are you Hispanic or Latino?" }), true);
  assert.equal(OA.isEeoField({ label: "Do you need an accommodation for a disability?" }), false);
  assert.equal(OA.isEeoField({ label: "First name" }), false);
});
