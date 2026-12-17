// Tailoring that keeps the resume's structure (only Experience and Projects bullets change), and the
// CV mode that fills exactly one page with the strongest entries (src/lib/tailor.js).
import { test } from "node:test";
import assert from "node:assert/strict";

const { tailorEntries, applyBullets, lockedResume, lockedDoc, cvEntries, cvResume, cvDoc, cvHash } = await import("../src/lib/tailor.js");
const { resumeLayoutInfo } = await import("../src/lib/pdf.js");
const { profileToResumeText } = await import("../src/lib/resume.js");

const bullet = (n, len = 1) => `Built ${"and shipped a data pipeline in Python that cut processing time ".repeat(len).trim()} (item ${n})`;
const job = (i, bullets = 3, len = 1) => ({ title: `Engineer ${i}`, company: `Co ${i}`, location: "", start: "Jan 2025", end: "May 2025", bullets: Array.from({ length: bullets }, (_, b) => bullet(`${i}.${b}`, len)) });
const base = (exps = 2) => ({
  firstName: "Ann", lastName: "Lee", email: "ann@example.com", phone: "555-0100",
  education: [{ school: "UC Berkeley", degree: "B.A.", major: "Data Science", start: "2024", end: "2028", gpa: "", bullets: ["Coursework: ML"] }],
  experience: Array.from({ length: exps }, (_, i) => job(i)),
  projects: [{ name: "Drone", tech: "YOLO", start: "2025", end: "2025", bullets: ["Real-time detection at 30 FPS", "TensorRT on a Jetson Nano"] }],
  skills: [{ label: "Languages", items: ["Python", "Java"] }],
  other: [],
});
const withText = (p) => ({ ...p, resumeText: profileToResumeText(p) });

test("entries are the Experience and Projects bullets only", () => {
  const ids = tailorEntries(base(2)).map((e) => e.id);
  assert.deepEqual(ids, ["exp:0", "exp:1", "proj:0"]);
});

test("new bullets replace an entry's only when the count matches; everything else stays", () => {
  const p = base(2);
  const out = applyBullets(p, [
    { id: "exp:0", bullets: ["A", "B", "C"] },
    { id: "exp:1", bullets: ["only one"] },
    { id: "exp:9", bullets: ["ghost"] },
    { id: "proj:0", bullets: ["X", ""] },
  ]);
  assert.deepEqual(out.experience[0].bullets, ["A", "B", "C"]);
  assert.deepEqual(out.experience[1].bullets, p.experience[1].bullets, "count mismatch keeps the originals");
  assert.deepEqual(out.projects[0].bullets, p.projects[0].bullets, "an empty bullet keeps the originals");
  assert.deepEqual(out.education, p.education);
  assert.deepEqual(out.skills, p.skills);
  assert.equal(out.experience.length, 2);
  assert.deepEqual(p.experience[0].bullets, base(2).experience[0].bullets, "the profile itself isn't changed");
});

test("structure-locked tailoring never spills onto a second page", () => {
  let n = 2;
  while (resumeLayoutInfo(profileToResumeText(base(n)), { base: 8.5 }).remaining > 120) n++;
  const p = base(n);
  assert.equal(resumeLayoutInfo(profileToResumeText(p), { base: 8.5 }).pages, 1);
  const grown = [{ id: "exp:0", bullets: p.experience[0].bullets.map((_, i) => bullet(`g${i}`, 8)) }, { id: "exp:1", bullets: p.experience[1].bullets.map((b) => b + " fast") }];
  const { text, kept } = lockedResume(p, grown, {});
  assert.equal(resumeLayoutInfo(text, { base: 8.5 }).pages, 1);
  assert.deepEqual(kept, ["exp:0"], "the entry that grew most got its original bullets back");
  assert.ok(text.includes(" fast"), "the other entry's new bullets stay");
});

test("CV entries: experience, projects, and each other item", () => {
  const cv = { ...base(2), other: [{ heading: "Leadership", items: ["Club president", "TA for CS 61A"] }] };
  assert.deepEqual(cvEntries(cv).map((e) => e.id), ["exp:0", "exp:1", "proj:0", "other:0:0", "other:0:1"]);
});

const cvOf = (exps, bullets = 4, len = 1) => ({ ...base(0), experience: Array.from({ length: exps }, (_, i) => job(i, bullets, len)), skills: [{ label: "", items: ["Python", "Java", "SQL"] }] });
const rankAll = (cv) => cvEntries(cv).map((e) => ({ id: e.id, bullets: e.bullets })).reverse();

test("a CV-built resume is exactly one page, strongest first, and full", () => {
  const cv = cvOf(12);
  const profile = withText(base(1));
  const ranked = rankAll(cv);
  const { text, used } = cvResume({ profile, cv, ranked, skills: ["SQL", "Python", "Cobol"] });
  const info = resumeLayoutInfo(text);
  assert.equal(info.pages, 1);
  assert.ok(info.remaining < 40, `about full (${info.remaining}pt left)`);
  assert.equal(used[0], ranked[0].id, "strongest first");
  assert.ok(text.startsWith("Ann Lee\n"), "the resume's own header");
  assert.ok(/## Education[\s\S]*UC Berkeley/.test(text), "education always there");
  assert.match(text, /SQL, Python/);
  assert.ok(!/Cobol/.test(text), "skills only from the CV");
  const allowed = new Set([...ranked.flatMap((r) => r.bullets), ...cv.education.flatMap((e) => e.bullets), ...cv.projects.flatMap((e) => e.bullets)]);
  for (const line of text.split("\n").filter((l) => l.startsWith("- "))) assert.ok(allowed.has(line.slice(2)) || /^GPA/.test(line.slice(2)), `from the CV: ${line}`);
});

test("a short CV goes in whole, on one page", () => {
  const cv = cvOf(2, 2);
  const { text, used } = cvResume({ profile: withText(base(1)), cv, ranked: rankAll(cv), skills: [] });
  assert.equal(resumeLayoutInfo(text).pages, 1);
  assert.equal(used.length, rankAll(cv).length);
});

test("an entry too long for a page is trimmed, still one page", () => {
  const cv = cvOf(3, 60, 2);
  const { text } = cvResume({ profile: withText(base(1)), cv, ranked: rankAll(cv), skills: [] });
  assert.equal(resumeLayoutInfo(text).pages, 1);
  assert.match(text, /### Engineer 2/);
});

test("the CV hash changes with the CV", () => {
  const p = { ...withText(base(1)), cv: cvOf(2) };
  assert.equal(cvHash(p), cvHash({ ...p }));
  assert.notEqual(cvHash(p), cvHash({ ...p, cv: cvOf(3) }));
});

// ---------- Cover letters ----------
const { salutation, assembleLetter } = await import("../src/lib/letter.js");
const prompts = await import("../src/lib/prompts.js");
const JOB = { title: "ML Intern", company: "Acme", description: "You'll work with our hiring manager, Dana Wu, on ranking models." };

test("salutation: a known person, a name from the posting, the team, or the hiring manager", () => {
  const contacts = [{ name: "Sam Recruiter", kind: "recruiter" }, { name: "Jordan Lee", kind: "hiring-manager" }];
  assert.equal(salutation({ job: JOB, contacts }), "Dear Jordan Lee,");
  assert.equal(salutation({ job: JOB, contacts: [], salutationName: "Dana Wu" }), "Dear Dana Wu,");
  assert.equal(salutation({ job: JOB, contacts: [], salutationName: "Pat Invented" }), "Dear Acme Hiring Team,", "a name not in the posting isn't used");
  assert.equal(salutation({ job: { title: "Intern", description: "" }, contacts: [] }), "Dear Hiring Manager,");
});

test("the letter: the resume's header, the salutation, paragraphs, bullets, Best and the name", () => {
  const profile = { firstName: "Ann", lastName: "Lee", resumeText: "Ann Lee\nann@example.com | 555-0100 | linkedin.com/in/ann\n## Skills\nPython" };
  const now = new Date(2026, 8, 29).getTime();
  const { text, body } = assembleLetter({ profile, job: JOB, contacts: [], out: { paragraphs: ["Opening.", "Value one.", "Value two.", "Closing."], bullets: ["Cut time 40%", "Shipped X"] }, now });
  assert.ok(text.startsWith("Ann Lee\nann@example.com | 555-0100 | linkedin.com/in/ann\n\nSeptember 29, 2026\n\nAcme\n\nDear Acme Hiring Team,\n\nOpening.\n\nValue one.\n\n- Cut time 40%\n- Shipped X\n\nValue two."), text);
  assert.ok(text.endsWith("Closing.\n\nBest,\n\nAnn Lee"), "the name on its own line under Best,");
  assert.ok(body.startsWith("September 29, 2026"), "no header in the form's text box");
  // A known person: their name above the company, and in the greeting.
  const named = assembleLetter({ profile, job: JOB, contacts: [{ name: "Jordan Lee", kind: "hiring-manager" }], out: { paragraphs: ["Hi."] }, now }).text;
  assert.match(named, /\n\nJordan Lee\nAcme\n\nDear Jordan Lee,/);
});

test("prompts: truth rule and the shapes the code reads", () => {
  const profile = { firstName: "Ann", resumeText: "x", school: "UC Berkeley" };
  const b = prompts.tailorBulletsPrompt({ profile, job: JOB, entries: [{ id: "exp:0", heading: "Eng | Co", bullets: ["a"] }] });
  assert.match(b.system, /Never invent employers/);
  assert.match(b.prompt, /"entries"/);
  assert.match(b.stable, /exp:0/, "the entries are in the candidate block");
  const c = prompts.tailorFromCvPrompt({ profile, job: JOB, entries: [{ id: "exp:0", heading: "Eng", bullets: ["a"] }], skills: ["Python"] });
  assert.match(c.system, /Never invent employers/);
  assert.match(c.prompt, /"ranked"/);
  const l = prompts.coverLetterPrompt({ profile, job: JOB, resumeText: "x", contacts: [], foundVia: "a community internship list" });
  assert.match(l.system, /Never invent employers/);
  assert.match(l.prompt, /"paragraphs"/);
  assert.match(l.prompt, /community internship list/);
  assert.match(l.prompt, /hardworking/i, "tells it to skip generic fluff");
});

// ---------- Final review fixes ----------
test("final #1: CV mode never takes more bullets than the CV entry has (no added text)", () => {
  const cv = { ...base(0), experience: [job(0, 1)], other: [{ heading: "Awards", items: ["Dean's list"] }] };
  const ranked = [{ id: "exp:0", bullets: ["Rephrased first bullet", "INVENTED led a team of 50"] }, { id: "proj:0", bullets: ["Real-time detection at 30 FPS", "TensorRT on a Jetson Nano", "INVENTED extra"] }];
  const { text } = cvResume({ profile: withText(base(1)), cv, ranked, skills: [] });
  assert.match(text, /Rephrased first bullet/);
  assert.ok(!/INVENTED/.test(text), text);
});

test("final #2: a name in the posting must be a whole name, not part of a word", () => {
  assert.equal(salutation({ job: { company: "Acme", description: "We partner with Samsung." }, contacts: [], salutationName: "Sam" }), "Dear Acme Hiring Team,");
  assert.equal(salutation({ job: { company: "Acme", description: "Reach Sam Ortiz with questions." }, contacts: [], salutationName: "Sam Ortiz" }), "Dear Sam Ortiz,");
});

test("final #8: a greeting or sign-off the AI wrote anyway isn't doubled", () => {
  const profile = { firstName: "Ann", lastName: "Lee", resumeText: "" };
  const { text } = assembleLetter({ profile, job: { company: "Acme" }, contacts: [], out: { paragraphs: ["Dear Hiring Team,", "Opening.", "Closing.", "Best,\nAnn Lee"] } });
  assert.equal((text.match(/^Dear /gm) || []).length, 1);
  assert.equal((text.match(/^Best,/gm) || []).length, 1);
  assert.ok(text.includes("\n\nDear Acme Hiring Team,\n\nOpening."));
});

test("the CV hash ignores entry ids, so the update's ids don't make every CV-built resume stale", async () => {
  const p = { ...withText(base(1)), cv: cvOf(2) };
  const ids = (list) => list.map((e, i) => ({ id: "x-" + i, ...e }));
  const withIds = { ...p, cv: { ...p.cv, experience: ids(p.cv.experience), education: ids(p.cv.education || []), projects: ids(p.cv.projects || []) } };
  assert.equal(cvHash(withIds), cvHash(p));
  // A real change still counts.
  withIds.cv.experience[0] = { ...withIds.cv.experience[0], title: "Changed" };
  assert.notEqual(cvHash(withIds), cvHash(p));
});

test("a CV-built resume made before profiles keeps its hash after the migration (CV = resume entries + more)", async () => {
  const { migrateToProfiles, profileView } = await import("../src/lib/profiles.js");
  const exp = [{ title: "ML Intern", company: "IPick", start: "2025", end: "Present", bullets: ["Built a ranking model"] }];
  const old = withText({ ...base(0), experience: exp, projects: [] });
  old.cv = { education: old.education, experience: [...exp, { title: "RA", company: "Lab", start: "2024", end: "2024", bullets: ["Trained models"] }], projects: [], skills: old.skills, other: [] };
  const m = migrateToProfiles(old, {}, []);
  assert.equal(cvHash(profileView(m.base, m.profiles.list[0])), cvHash(old));
});

// ---------- Formatting through tailoring (resume docs) ----------

const marked = () => ({ ...base(1), experience: [{ ...job(0, 2), bullets: ["Built **churn** model", "Wrote *Python* jobs"] }] });

test("a bullet keeps its marks when the AI's rewrite keeps the marked words", () => {
  const out = applyBullets(marked(), [{ id: "exp:0", bullets: ["Built a churn model fast", "Wrote Python jobs"] }]);
  assert.deepEqual(out.experience[0].bullets, ["Built a **churn** model fast", "Wrote *Python* jobs"]);
});

test("a rewrite without the marked words comes back unformatted", () => {
  const out = applyBullets(marked(), [{ id: "exp:0", bullets: ["Built a retention model", "Wrote Go jobs"] }]);
  assert.deepEqual(out.experience[0].bullets, ["Built a retention model", "Wrote Go jobs"]);
});

test("the AI never adds formatting, and its plain text stays literal", () => {
  const out = applyBullets(marked(), [{ id: "exp:0", bullets: ["**Owned** the churn model", "Used C++ and __init__"] }]);
  assert.deepEqual(out.experience[0].bullets, ["Owned the **churn** model", "Used C++ and \\_\\_init\\_\\_"]);
});

test("the AI is shown bullets without marks", () => {
  assert.deepEqual(tailorEntries(marked())[0].bullets, ["Built churn model", "Wrote Python jobs"]);
});

test("lockedDoc keeps every entry's facts; only bullets change", () => {
  const p = base(2);
  const { doc } = lockedDoc(p, [{ id: "exp:0", bullets: ["A1", "A2", "A3"] }], { template: "modern" });
  const exp = doc.sections.find((sec) => sec.key === "experience").entries;
  assert.deepEqual(exp.map((e) => e.fields.title), ["Engineer 0", "Engineer 1"]);
  assert.deepEqual(exp[0].bullets, ["A1", "A2", "A3"]);
  assert.deepEqual(exp[1].bullets, p.experience[1].bullets);
});

test("cvDoc builds a one-page doc from the ranked CV entries", () => {
  const cv = { ...base(6), skills: [{ label: "", items: ["SQL", "Python"] }] };
  const ranked = cvEntries(cv).map((e) => ({ id: e.id, bullets: e.bullets }));
  const { doc, used } = cvDoc({ view: base(1), cv, ranked, skills: ["SQL"], template: "modern" });
  assert.ok(used.length > 0);
  assert.equal(doc.sections[0].key, "education");
  assert.equal(doc.sections.at(-1).key, "skills");
  assert.deepEqual(doc.sections.at(-1).items, ["SQL"]);
});

test("an unchanged rewrite of a literal bullet keeps it as written", () => {
  const p = { ...base(1), experience: [{ ...job(0, 1), bullets: ["Wrote \\_\\_init\\_\\_ and \\*args in C++"] }] };
  const out = applyBullets(p, [{ id: "exp:0", bullets: ["Wrote __init__ and *args in C++"] }]);
  assert.deepEqual(out.experience[0].bullets, ["Wrote \\_\\_init\\_\\_ and \\*args in C++"]);
});
