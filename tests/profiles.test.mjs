// Multiple profiles over one shared history: views, edits, resume merges, migration, best fit.
import { test } from "node:test";
import assert from "node:assert/strict";
const P = await import("../src/lib/profiles.js");
const { matchesPrefs, relevance } = await import("../src/lib/jobs.js");

// Two jobs (one current), two schools, skills, a followed company. A picks both jobs; B only the past one.
function fixture() {
  const base = {
    firstName: "Sam", lastName: "Lee", email: "sam@example.com", phone: "555-0100",
    school: "", degree: "", major: "", gpa: "", gradMonth: "", gradYear: "", currentCompany: "", currentTitle: "",
    answers: [{ q: "Pronouns", a: "they/them" }],
    resumeText: "",
    education: [
      { id: "e-1", school: "State College", degree: "BS", major: "Math", start: "2020", end: "May 2024", gpa: "3.5", bullets: [] },
      { id: "e-2", school: "Tech University", degree: "MS", major: "Computer Science", start: "2025", end: "May 2027", gpa: "3.9", bullets: [] },
    ],
    experience: [
      { id: "x-1", title: "Data Analyst", company: "Acme", location: "Remote", start: "Jan 2025", end: "Present", bullets: ["Built dashboards", "Cut costs 10%"] },
      { id: "x-2", title: "Software Intern", company: "Globex", location: "Austin", start: "Jun 2024", end: "Aug 2024", bullets: ["Wrote tests"] },
    ],
    projects: [],
    other: [],
    skills: [{ label: "Languages", items: ["Python", "SQL", "Go"] }],
    preferences: { companies: [{ kind: "greenhouse", board: "acme", name: "Acme" }] },
  };
  const picks = (education, experience) => ({ education, experience, projects: [], other: [] });
  const A = {
    id: "p-a", name: "Data", picks: picks(["e-2", "e-1"], ["x-1", "x-2"]), bullets: {},
    skills: [{ label: "Languages", items: ["Python", "SQL"] }],
    preferences: { roles: ["Data Analyst"], jobTypes: ["Full-time"], categories: [], locations: [], remote: true },
    notes: "Moving into data", letter: { template: "modern" }, template: null,
  };
  const B = {
    id: "p-b", name: "Engineering", picks: picks(["e-2"], ["x-2"]), bullets: { "x-2": ["Wrote unit tests in Python"] },
    skills: [{ label: "", items: ["Python", "Go"] }],
    preferences: { roles: ["Software Engineer"], jobTypes: ["Internship"], categories: [], locations: [], remote: true },
    notes: "", letter: { template: "t-format" }, template: null,
  };
  return { base, A, B };
}

const edit = (base, profile, fn, opts = {}) => {
  const prev = P.profileView(base, profile, opts);
  const next = fn(structuredClone(prev));
  return P.applyViewEdit(base, profile, prev, next, opts);
};

test("view: picks in order, profile bullets, shared facts", () => {
  const { base, A, B } = fixture();
  const before = structuredClone({ base, B });
  const v = P.profileView(base, B);
  assert.equal(v.experience.length, 1);
  assert.equal(v.experience[0].id, "x-2");
  assert.deepEqual(v.experience[0].bullets, B.bullets["x-2"]);
  assert.equal(v.email, base.email);
  assert.deepEqual(v.answers, base.answers);
  assert.deepEqual(v.skills, B.skills);
  assert.deepEqual(v.preferences.roles, ["Software Engineer"]);
  assert.deepEqual(v.preferences.companies, base.preferences.companies);
  assert.equal(v.profileId, "p-b");
  assert.equal(v.profileName, "Engineering");
  assert.equal(v.resumeMismatch, false);
  assert.match(v.resumeText, /## Experience\n### Software Intern \| Globex/);
  assert.doesNotMatch(v.resumeText, /Acme/);
  assert.equal(v.cv.experience.length, 2);
  assert.deepEqual(v.cv.skills, base.skills);
  assert.deepEqual({ base, B }, before, "inputs are not changed");

  const a = P.profileView(base, A, { resumePdf: { name: "a.pdf", base64: "x" } });
  assert.deepEqual(a.education.map((e) => e.id), ["e-2", "e-1"]);
  assert.deepEqual(a.experience[0].bullets, ["Built dashboards", "Cut costs 10%"]);
  assert.equal(a.extraContext, "Moving into data");
  assert.equal(a.letter.template, "modern");
  assert.equal(a.resumePdf.name, "a.pdf");
});

test("view: hiding the current job keeps Current employer", () => {
  const { base, B } = fixture();
  const v = P.profileView(base, B);
  assert.equal(v.currentCompany, "Acme");
  assert.equal(v.currentTitle, "Data Analyst");
  assert.deepEqual(P.historyFacts({ experience: [{ company: "Globex", end: "Aug 2024" }] }).currentCompany, "");
});

test("view: flat school is the latest-ending school", () => {
  const { base, A } = fixture();
  const v = P.profileView(base, A);
  assert.equal(v.school, "Tech University");
  assert.equal(v.degree, "MS");
  assert.equal(v.gradYear, "2027");
  assert.equal(v.gradMonth, "May");
  // A school still under way beats one that ended; with no history the base's own values stay.
  const f = P.historyFacts({ education: [{ school: "Old", end: "2019" }, { school: "Now", end: "Present" }] });
  assert.equal(f.school, "Now");
  // Flat facts never mix in another school's stale values from the base.
  const stale = P.profileView({ gpa: "3.5", gradYear: "2024", education: [{ id: "e-9", school: "Grad School", end: "Present" }] }, { picks: {} });
  assert.equal(stale.gpa, "");
  assert.equal(stale.gradYear, "");
  const bare = P.profileView({ school: "Typed U", education: [], experience: [] }, { id: "p", name: "x", picks: {} });
  assert.equal(bare.school, "Typed U");
});

test("edit: facts go to the history for every profile", () => {
  const { base, A, B } = fixture();
  const out = edit(base, B, (v) => {
    v.experience[0].end = "Sep 2024";
    return v;
  });
  assert.equal(base.experience[1].end, "Aug 2024", "the old base is not changed");
  assert.equal(P.profileView(out.base, A).experience[1].end, "Sep 2024");
  assert.equal(P.profileView(out.base, out.profile).experience[0].end, "Sep 2024");
});

test("edit: bullets become B's own; equal to shared drops the override", () => {
  const { base, A, B } = fixture();
  // A has no override: new wording becomes A's own; the history keeps its bullets.
  const out = edit(base, A, (v) => {
    v.experience[0].bullets = ["Built Tableau dashboards"];
    return v;
  });
  assert.deepEqual(out.profile.bullets["x-1"], ["Built Tableau dashboards"]);
  assert.deepEqual(out.base.experience[0].bullets, ["Built dashboards", "Cut costs 10%"]);
  // B's override set back to the shared wording is dropped.
  const back = edit(base, B, (v) => {
    v.experience[0].bullets = ["Wrote tests"];
    return v;
  });
  assert.equal("x-2" in back.profile.bullets, false);
  assert.deepEqual(back.base.experience[1].bullets, ["Wrote tests"]);
});

test("edit: one profile writes bullets to the history", () => {
  const { base, A } = fixture();
  delete A.bullets;
  const out = edit(base, A, (v) => {
    v.experience[0].bullets = ["Built Tableau dashboards"];
    return v;
  }, { onlyProfile: true });
  assert.deepEqual(out.base.experience[0].bullets, ["Built Tableau dashboards"]);
  assert.equal(out.profile.bullets?.["x-1"], undefined);
});

test("edit: a new entry gets an id and is picked; a removed one is only unpicked", () => {
  const { base, A } = fixture();
  const out = edit(base, A, (v) => {
    v.experience = [v.experience[1], { title: "Tutor", company: "Library", start: "2023", end: "2024", bullets: ["Taught math"] }];
    return v;
  });
  assert.equal(out.base.experience.length, 3);
  const added = out.base.experience[2];
  assert.match(added.id, /^e-[a-z0-9]+$/);
  assert.deepEqual(added.bullets, ["Taught math"]);
  assert.deepEqual(out.profile.picks.experience, ["x-2", added.id]);
  assert.ok(out.base.experience.some((e) => e.id === "x-1"), "the removed job stays in the history");
});

test("edit: companies stay shared; roles are the profile's", () => {
  const { base, A } = fixture();
  const out = edit(base, A, (v) => {
    v.preferences = { ...v.preferences, roles: ["Analyst"], companies: [...v.preferences.companies, { kind: "lever", board: "globex", name: "Globex" }] };
    v.skills = [{ label: "Languages", items: ["Python", "SQL", "R"] }];
    v.extraContext = "Data only";
    v.phone = "555-0199";
    v.letter = { template: "t-format" };
    v.resumeText = "ignored";
    v.currentCompany = "ignored";
    return v;
  });
  assert.deepEqual(out.profile.preferences.roles, ["Analyst"]);
  assert.equal("companies" in out.profile.preferences, false);
  assert.equal(out.base.preferences.companies.length, 2);
  assert.equal(out.base.preferences.roles, undefined);
  assert.deepEqual(out.profile.skills, [{ label: "Languages", items: ["Python", "SQL", "R"] }]);
  assert.deepEqual(out.base.skills, [{ label: "Languages", items: ["Python", "SQL", "Go", "R"] }]);
  assert.equal(out.profile.notes, "Data only");
  assert.equal(out.base.extraContext, undefined);
  assert.equal(out.base.phone, "555-0199");
  assert.equal(out.profile.letter.template, "t-format");
  assert.equal(out.base.resumeText, "");
  assert.equal(out.base.currentCompany, "");
  assert.equal(out.base.profileId, undefined);
});

test("merge: the resume wins on facts, picks follow the resume, leftovers stay", () => {
  const { base, B } = fixture();
  const parsed = {
    phone: "555-0123", firstName: "Samuel",
    experience: [
      { title: "Software Engineer", company: "Initech", start: "Sep 2026", end: "Present", bullets: ["Shipped APIs"] },
      { title: "software intern", company: "Globex!", start: "Jun 2024", end: "Sep 2024", bullets: ["Wrote tests"] },
    ],
    education: [{ school: "Tech University", degree: "MS", end: "May 2027" }],
    skills: [{ label: "Languages", items: ["Python", "Rust"] }],
  };
  const out = P.mergeResumeIntoHistory({ ...base, phone: "" }, B, parsed, { onlyProfile: false });
  assert.equal(out.base.experience.length, 3);
  const globex = out.base.experience.find((e) => e.id === "x-2");
  assert.equal(globex.end, "Sep 2024");
  const initech = out.base.experience.find((e) => e.company === "Initech");
  assert.deepEqual(out.profile.picks.experience, [initech.id, "x-2"]);
  assert.ok(out.base.experience.some((e) => e.id === "x-1"), "Acme stays in the history, unpicked");
  assert.deepEqual(out.profile.picks.education, ["e-2"]);
  // A fact the resume leaves out (major, GPA) stays in the shared history.
  const tech = out.base.education.find((e) => e.id === "e-2");
  assert.equal(tech.major, "Computer Science");
  assert.equal(tech.gpa, "3.9");
  // Bullets equal to the history's drop B's override.
  assert.equal("x-2" in out.profile.bullets, false);
  // Skills: the resume's plus B's own; new ones join the history's.
  assert.deepEqual(out.profile.skills.flatMap((g) => g.items).sort(), ["Go", "Python", "Rust"]);
  assert.ok(out.base.skills.flatMap((g) => g.items).includes("Rust"));
  // Empty contact fields are filled; filled ones are kept.
  assert.equal(out.base.phone, "555-0123");
  assert.equal(out.base.firstName, "Sam");
  assert.equal(out.profile.resumeSnapshot, P.snapshotOf(out.profile));
  assert.equal(P.profileView(out.base, out.profile).resumeMismatch, false);
  const moved = { ...out.profile, picks: { ...out.profile.picks, experience: ["x-2"] } };
  assert.equal(P.profileView(out.base, moved).resumeMismatch, true);
});

test("merge: one profile puts the resume's bullets in the history", () => {
  const { base, A } = fixture();
  const parsed = { experience: [{ title: "Data Analyst", company: "Acme", end: "Present", bullets: ["Built Looker dashboards"] }] };
  const out = P.mergeResumeIntoHistory(base, A, parsed, { onlyProfile: true });
  assert.deepEqual(out.base.experience[0].bullets, ["Built Looker dashboards"]);
  assert.equal(out.profile.bullets?.["x-1"], undefined);
});

test("migrate: one profile picks everything; cv merges unpicked; letter moves", () => {
  const { base } = fixture();
  const old = {
    ...base,
    experience: base.experience.map(({ id, ...e }) => e),
    education: base.education.map(({ id, ...e }) => e),
    extraContext: "Notes for the AI",
    resumePdf: { name: "r.pdf", base64: "x" },
    preferences: { roles: ["Data Analyst"], jobTypes: [], categories: [], locations: [], remote: true, companies: base.preferences.companies },
    cv: {
      education: [],
      experience: [
        { title: "Data Analyst", company: "ACME", end: "Present", bullets: ["CV wording"] },
        { title: "Barista", company: "Cafe", end: "2019", bullets: ["Made coffee"] },
      ],
      projects: [],
      skills: [{ label: "Tools", items: ["Excel"] }],
      other: [],
    },
  };
  const docs = [
    { id: "doc-1", kind: "resume", isDefault: false },
    { id: "doc-2", kind: "resume", isDefault: true },
    { id: "doc-3", kind: "cv", isDefault: true },
  ];
  const { base: b, profiles } = P.migrateToProfiles(old, { letter: { template: "t-format" } }, docs);
  assert.equal(profiles.list.length, 1);
  const p = profiles.list[0];
  assert.equal(profiles.active, p.id);
  assert.equal(p.name, "My profile");
  assert.equal(p.letter.template, "t-format");
  assert.equal(p.resumeDocId, "doc-2");
  assert.equal(p.notes, "Notes for the AI");
  assert.deepEqual(p.preferences.roles, ["Data Analyst"]);
  assert.equal("companies" in p.preferences, false);
  assert.deepEqual(p.skills, base.skills);
  assert.equal(b.experience.length, 3);
  assert.ok(b.experience.every((e) => e.id));
  assert.deepEqual(b.experience[0].bullets, ["Built dashboards", "Cut costs 10%"], "the history wins on a match");
  assert.deepEqual(p.picks.experience, [b.experience[0].id, b.experience[1].id]);
  assert.equal(p.picks.experience.includes(b.experience[2].id), false);
  assert.equal(p.picks.education.length, 2);
  assert.equal("cv" in b, false);
  assert.equal("extraContext" in b, false);
  assert.equal("resumePdf" in b, false);
  assert.deepEqual(b.preferences, { companies: base.preferences.companies });
  assert.ok(b.skills.flatMap((g) => g.items).includes("Excel"));
  // The migrated profile shows what it showed before.
  const v = P.profileView(b, p);
  assert.deepEqual(v.experience.map((e) => e.company), ["Acme", "Globex"]);
});

test("profileForJob: role title wins, then relevance, then active", () => {
  const { A, B } = fixture();
  const profiles = { active: "p-b", list: [A, B] };
  const job = (title, type = "Full-time") => ({ title, type, category: "Software", locations: [], posted: Date.now() });
  assert.equal(P.profileForJob(job("Senior Data Analyst"), profiles), "p-a");
  assert.equal(P.profileForJob(job("Software Engineer II"), profiles), "p-b");
  // Two role matches: the first profile in the list, even when another is active.
  const both = { active: "p-b", list: [{ ...A, preferences: { roles: ["Engineer"] } }, B] };
  assert.equal(P.profileForJob(job("Software Engineer"), both), "p-a");
  // No role in the title: A wants Full-time, B Internship.
  assert.equal(P.profileForJob(job("Platform Developer", "Internship"), profiles), "p-b");
  assert.equal(P.profileForJob(job("Platform Developer", "Full-time"), profiles), "p-a");
  // A tie goes to the active profile; so does a job with no info.
  assert.equal(P.profileForJob(job("Platform Developer", "Contract"), profiles), "p-b");
  assert.equal(P.profileForJob({}, profiles), "p-b");
  assert.equal(P.profileForJob(job("Data Analyst"), { active: "p-a", list: [] }), "p-a");
  assert.deepEqual(P.prefsList(profiles), [A.preferences, B.preferences]);
});

test("prefs arrays: any passes, best relevance", () => {
  const job = { title: "Data Intern", type: "Internship", category: "AI/ML/Data", locations: ["Austin"], posted: Date.now() };
  const a = { roles: ["Engineer"], jobTypes: ["Full-time"] };
  const b = { roles: ["Data"], jobTypes: ["Internship"], locations: ["Austin"] };
  assert.equal(matchesPrefs(job, [{ jobTypes: ["Full-time"] }, { jobTypes: ["Internship"] }]), true);
  assert.equal(matchesPrefs(job, [{ jobTypes: ["Full-time"] }]), false);
  assert.equal(relevance(job, [a, b]), Math.max(relevance(job, a), relevance(job, b)));
  assert.ok(relevance(job, [a, b]) > relevance(job, a));
});

test("ids: given once, never changed; matchEntry ignores case and punctuation", () => {
  assert.match(P.newId("p"), /^p-[a-z0-9]+$/);
  const b = P.withIds({ experience: [{ id: "x-1", title: "A" }, { title: "B" }], education: [], projects: [], other: [{ heading: "Awards", items: ["Dean's list"] }] });
  assert.equal(b.experience[0].id, "x-1");
  assert.ok(b.experience[1].id);
  assert.ok(b.other[0].id);
  assert.equal(P.matchEntry(b.experience, "experience", { title: "b", company: "" }), b.experience[1].id);
  assert.equal(P.matchEntry(b.other, "other", { heading: "AWARDS", items: ["Deans List"] }), b.other[0].id);
  assert.equal(P.matchEntry(b.experience, "experience", { title: "C" }), null);
});

test("view: a school with no end date is the one under way", () => {
  // A student whose current school has no end date keeps it as the flat school.
  const f = P.historyFacts({ education: [{ school: "Community College", degree: "AS", end: "May 2024" }, { school: "State University", degree: "BS", end: "" }] });
  assert.equal(f.school, "State University");
  assert.equal(f.degree, "BS");
  assert.equal(f.gradYear, "");
  assert.equal(P.historyFacts({ education: [{ school: "Old", end: "2019" }, { school: "Now", end: "  " }] }).school, "Now");
});

test("edit: an entry deleted everywhere meanwhile is not added back", () => {
  const { base, A } = fixture();
  const prev = P.profileView(base, A);
  const next = structuredClone(prev);
  // Another page deleted x-2 from the history after this view was read.
  const latest = { ...base, experience: base.experience.filter((e) => e.id !== "x-2") };
  next.experience[0].title = "Senior Data Analyst";
  const out = P.applyViewEdit(latest, A, prev, next);
  assert.deepEqual(out.base.experience.map((e) => e.id), ["x-1"]);
  assert.equal(out.base.experience[0].title, "Senior Data Analyst");
  assert.deepEqual(out.profile.picks.experience, ["x-1"]);
  // An entry with no id is still a new one.
  next.experience.push({ title: "Tutor", company: "Lab", bullets: [] });
  const added = P.applyViewEdit(latest, A, prev, next);
  assert.equal(added.base.experience.length, 2);
  assert.equal(added.profile.picks.experience.length, 2);
});

test("other sections: a save keeps each section's id, by heading, else by position", () => {
  const prev = [
    { id: "o-1", heading: "Awards", items: ["Dean's list"] },
    { id: "o-2", heading: "Leadership", items: ["Club president"] },
  ];
  const next = [
    { heading: "Leadership", items: ["Club president", "Mentor"] },
    { heading: "Honors", items: ["Dean's list"] }, // renamed in place
    { heading: "Languages", items: ["Spanish"] }, // new
  ];
  const out = P.keepSectionIds(prev, next);
  assert.equal(out[0].id, "o-2");
  assert.equal(out[1].id, "o-1");
  assert.equal(out[2].id, undefined);
  assert.deepEqual(out[0].items, ["Club president", "Mentor"]);
  const base = { other: prev };
  const profile = { id: "p", picks: { other: ["o-1", "o-2"] } };
  const v = P.profileView(base, profile);
  const res = P.applyViewEdit(base, profile, v, { ...v, other: out }, { onlyProfile: true });
  assert.equal(res.base.other.length, 3, "only the new section is added");
  assert.equal(res.base.other.find((s) => s.id === "o-1").heading, "Honors");
});

test("addToHistory: a CV adds only what the history lacks, unpicked; reading it again adds nothing", () => {
  const { base } = fixture();
  const cv = {
    experience: [
      { title: "data analyst", company: "ACME", start: "", end: "", bullets: ["Other wording"] },
      { title: "Research Assistant", company: "Lab", start: "2023", end: "2024", bullets: ["Ran studies"] },
    ],
    projects: [{ name: "Ranker", tech: "PyTorch", bullets: [] }],
    skills: [{ label: "Tools", items: ["Docker", "python"] }],
  };
  const once = P.addToHistory(base, cv);
  assert.equal(once.added, 2);
  assert.equal(once.base.experience.length, 3);
  // The history's own entry wins on a match.
  assert.deepEqual(once.base.experience[0], base.experience[0]);
  assert.ok(once.base.experience[2].id && once.base.experience[2].company === "Lab");
  assert.ok(once.base.skills.flatMap((g) => g.items).includes("Docker"));
  assert.equal(once.base.skills.flatMap((g) => g.items).filter((s) => s.toLowerCase() === "python").length, 1);
  const twice = P.addToHistory(once.base, cv);
  assert.equal(twice.added, 0);
  assert.deepEqual(twice.base, once.base);
});

test("a blank school (just added) never blanks the school facts", () => {
  const f = P.historyFacts({ education: [{ school: "State University", degree: "BS", major: "Math", end: "May 2026" }, { school: "", degree: "", end: "" }] });
  assert.equal(f.school, "State University");
  assert.equal(f.major, "Math");
});
