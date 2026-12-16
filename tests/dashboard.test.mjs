// Run with: node --test tests/
import { test } from "node:test";
import assert from "node:assert/strict";

globalThis.chrome = { storage: { local: { get: async () => ({}), set: async () => {} } } };
const { computeStreak, dayStr } = await import("../src/lib/storage.js");
const { extractSkills, keywordMatch } = await import("../src/lib/keywords.js");
const { profileToResumeText, syncDerived, mergeParsedResume } = await import("../src/lib/resume.js");
const { parseResume } = await import("../src/lib/pdf.js");
const jobs = await import("../src/lib/jobs.js");

test("extractSkills finds tools with word boundaries and skips false positives", () => {
  const s = extractSkills("Experience with Python, PyTorch, SQL and C++. Comfortable with R or MATLAB. Go to market with Java.");
  for (const k of ["Python", "PyTorch", "SQL", "C++", "R", "MATLAB", "Java"]) assert.ok(s.includes(k), k);
  assert.ok(!s.includes("Go"), "'Go to market' is not Golang");
  assert.ok(!s.includes("JavaScript"));
  assert.ok(!extractSkills("R&D team").includes("R"));
});

test("keywordMatch counts what the resume already has", () => {
  const profile = { resumeText: "Built models in Python and PyTorch", skills: [{ label: "Tools", items: ["Docker"] }] };
  const m = keywordMatch("We use Python, PyTorch, SQL, and Docker.", profile);
  assert.equal(m.total, 4);
  assert.equal(m.found, 3);
  assert.deepEqual(m.skills.filter((s) => !s.have).map((s) => s.name), ["SQL"]);
});

const PROFILE = {
  firstName: "Aydan", lastName: "Gonzalez", email: "a@b.co", phone: "555", city: "Berkeley", state: "CA",
  linkedin: "https://www.linkedin.com/in/aydan/",
  education: [{ school: "UC Berkeley", degree: "Bachelor of Arts", major: "Data Science", start: "Aug 2026", end: "May 2030", gpa: "3.9", bullets: [] }],
  experience: [
    { title: "ML Intern", company: "IPick.AI", start: "Sep 2026", end: "Present", bullets: ["Built a tool", "Shipped it"] },
    { title: "Tutor", company: "School", start: "2025", end: "2026", bullets: [] },
  ],
  projects: [{ name: "Ranker", tech: "PyTorch", bullets: ["Trained a model"] }],
  skills: [{ label: "Languages", items: ["Python", "Java"] }],
  other: [{ heading: "Awards", items: ["Dean's list"] }],
};

test("profileToResumeText produces the format the PDF writer reads", () => {
  const text = profileToResumeText(PROFILE);
  const blocks = parseResume(text);
  assert.equal(blocks[0].text, "Aydan Gonzalez");
  assert.match(blocks[1].text, /linkedin\.com\/in\/aydan/);
  assert.deepEqual(blocks.filter((b) => b.type === "section").map((b) => b.text), ["Education", "Experience", "Projects", "Skills", "Awards"]);
  assert.ok(text.includes("### Bachelor of Arts in Data Science | UC Berkeley | Aug 2026 - May 2030"));
  assert.ok(text.includes("### ML Intern | IPick.AI | Sep 2026 - Present"));
  assert.ok(text.includes("Languages: Python, Java"));
});

test("syncDerived fills flat autofill fields from sections", () => {
  const p = syncDerived(PROFILE);
  assert.equal(p.school, "UC Berkeley");
  assert.equal(p.gradYear, "2030");
  assert.equal(p.gradMonth, "May");
  assert.equal(p.currentCompany, "IPick.AI");
  assert.equal(p.currentTitle, "ML Intern");
  assert.ok(p.resumeText.startsWith("Aydan Gonzalez"));
});

test("mergeParsedResume keeps existing contact info and replaces sections", () => {
  const p = mergeParsedResume({ firstName: "Ay", email: "" }, { firstName: "Aydan", email: "x@y.z", experience: [{ title: "T", company: "C", bullets: ["b", " "] }], skills: ["Python"] });
  assert.equal(p.firstName, "Ay");
  assert.equal(p.email, "x@y.z");
  assert.deepEqual(p.experience[0].bullets, ["b"]);
  assert.deepEqual(p.skills, [{ label: "", items: ["Python"] }]);
  assert.deepEqual(p.education, []);
});

test("atsFromUrl recognizes the public job board APIs", () => {
  assert.deepEqual(jobs.atsFromUrl("https://job-boards.greenhouse.io/anthropic/jobs/5183051008?gh_src=x"), { kind: "greenhouse", board: "anthropic", id: "5183051008" });
  assert.deepEqual(jobs.atsFromUrl("https://boards.greenhouse.io/embed/job_app?for=acme&token=12"), { kind: "greenhouse", board: "acme", id: "12" });
  assert.deepEqual(jobs.atsFromUrl("https://jobs.lever.co/palantir/6ed7"), { kind: "lever", board: "palantir", id: "6ed7" });
  assert.deepEqual(jobs.atsFromUrl("https://jobs.ashbyhq.com/ramp/3441"), { kind: "ashby", board: "ramp", id: "3441" });
  assert.deepEqual(jobs.atsFromUrl("https://cbrands.wd5.myworkdayjobs.com/en-US/CBI_External_Careers/job/Rochester-New-York/Intern_R-41818"), {
    kind: "workday", host: "cbrands.wd5.myworkdayjobs.com", tenant: "cbrands", site: "CBI_External_Careers", path: "Rochester-New-York/Intern_R-41818",
  });
  assert.equal(jobs.atsFromUrl("https://wd3.myworkdaysite.com/en-US/recruiting/acme/Careers/job/NYC/X_1").tenant, "acme");
  assert.equal(jobs.atsFromUrl("https://example.com/jobs/1"), null);
});

test("companyFromLink accepts careers links and bare hosts", () => {
  assert.deepEqual(jobs.companyFromLink("https://boards.greenhouse.io/stripe"), { kind: "greenhouse", board: "stripe", name: "Stripe" });
  assert.deepEqual(jobs.companyFromLink("jobs.ashbyhq.com/open-ai"), { kind: "ashby", board: "open-ai", name: "Open Ai" });
  assert.equal(jobs.companyFromLink("https://cbrands.wd5.myworkdayjobs.com/x/job/y").board, "cbrands|x", "Workday boards can be followed now");
  assert.equal(jobs.companyFromLink("https://example.com/careers"), null);
});

test("community rows normalize and categorize", () => {
  const j = jobs.fromCommunity({ id: "1", company_name: "Acme", title: "Quant Trading Intern", url: "https://x.y/1", locations: ["NYC"], date_posted: 100, category: "Quant", sponsorship: "Other", terms: ["N/A", "Summer 2027"] }, "Internship");
  assert.equal(j.id, "c:1");
  assert.equal(j.posted, 100000);
  assert.equal(j.category, "Quant");
  assert.equal(j.sponsorship, "");
  assert.deepEqual(j.terms, ["Summer 2027"]);
  assert.equal(jobs.typeFromTitle("Software Engineer, New Grad"), "New grad");
  assert.equal(jobs.typeFromTitle("Co-op Engineer"), "Internship");
});

test("relevance prefers matching roles, types, and locations", () => {
  const now = Date.now();
  const base = { locations: ["San Francisco, CA"], posted: now, type: "Internship", category: "AI/ML/Data" };
  const prefs = { roles: ["Machine Learning"], jobTypes: ["Internship"], locations: ["San Francisco"] };
  const a = jobs.relevance({ ...base, title: "Machine Learning Intern" }, prefs);
  const b = jobs.relevance({ ...base, title: "Marketing Intern" }, prefs);
  const c = jobs.relevance({ ...base, title: "Machine Learning Intern", locations: ["Austin, TX"] }, prefs);
  assert.ok(a > b && a > c, `${a} ${b} ${c}`);
  assert.ok(!jobs.matchesPrefs({ ...base, type: "Full-time" }, prefs));
});

test("posting text helpers", () => {
  assert.equal(jobs.decodeEntities("&lt;p&gt;A &amp;amp; B&lt;/p&gt;"), "<p>A &amp; B</p>");
  assert.equal(jobs.sponsorshipFromText("We are unable to sponsor visas."), "Does not offer sponsorship");
  assert.deepEqual(jobs.degreesFromText("Pursuing a Bachelor's or Master's degree"), ["Bachelor's", "Master's"]);
});

test("computeStreak counts consecutive days with 5 views or an application", () => {
  const D = 86400000;
  const now = new Date(2026, 11, 10, 12).getTime();
  const five = ["a", "b", "c", "d", "e"];
  const activity = { [dayStr(now - D)]: five, [dayStr(now - 2 * D)]: five, [dayStr(now - 4 * D)]: five };
  assert.deepEqual(computeStreak(activity, [], now), { streak: 2, todayDone: false, todayViews: 0 });
  assert.equal(computeStreak({ ...activity, [dayStr(now)]: ["x"] }, [now - 3 * D], now).streak, 4);
  assert.equal(computeStreak({ [dayStr(now)]: five }, [], now).streak, 1);
  assert.equal(computeStreak({}, [], now).streak, 0);
});

test("section values: dates, current roles, and degree names", async () => {
  globalThis.window = globalThis;
  globalThis.OA = {};
  await import("../src/content/sections.js");
  assert.deepEqual(OA.parseResumeDate("Sep 2026"), { month: 9, year: "2026" });
  assert.deepEqual(OA.parseResumeDate("09/2026"), { month: 9, year: "2026" });
  assert.deepEqual(OA.parseResumeDate("Expected May 2030"), { month: 5, year: "2030" });
  assert.deepEqual(OA.parseResumeDate("Present"), { present: true });
  assert.deepEqual(OA.parseResumeDate("2024"), { year: "2024" });
  const exp = OA.entryValues("experience", { title: "ML Intern", company: "IPick.AI", start: "Sep 2026", end: "Present", bullets: ["Built it"] });
  assert.equal(exp.startMonth, "September");
  assert.equal(exp.startMonthNum, "09");
  assert.equal(exp.current, true);
  assert.equal(exp.endYear, "");
  assert.equal(exp.description, "• Built it");
  const edu = OA.entryValues("education", { school: "UC Berkeley", degree: "Bachelor of Arts", end: "May 2030" });
  assert.equal(edu.degree[0], "Bachelor of Arts");
  assert.ok(edu.degree.includes("Bachelor's Degree"));
  assert.equal(edu.endYear, "2030");
});

test("re-importing a resume keeps skills added by hand", () => {
  const before = { skills: [{ label: "Languages", items: ["Python", "Rust"] }, { label: "Tools", items: ["Figma"] }] };
  const p = mergeParsedResume(before, { skills: [{ label: "Languages", items: ["python", "Go"] }] });
  assert.deepEqual(p.skills, [{ label: "Languages", items: ["python", "Go", "Rust"] }, { label: "Tools", items: ["Figma"] }]);
});

test("Workday's legal entity name is cleaned up, and only used when it's the site's own company", () => {
  assert.equal(jobs.workdayCompany("T-Mobile USA, Inc.", "tmobile"), "T-Mobile");
  assert.equal(jobs.workdayCompany("NVIDIA Corporation", "nvidia"), "NVIDIA");
  assert.equal(jobs.workdayCompany("Capital One, N.A.", "capitalone"), "Capital One");
  assert.equal(jobs.workdayCompany("IL00 Mellanox Technologies, Ltd.", "nvidia"), "", "a subsidiary: the page's name stays");
  assert.equal(jobs.workdayCompany("", "acme"), "");
});

test("SmartRecruiters posting from its public API, for the form and the posting page", async () => {
  const asked = [];
  const fake = async (url) => {
    asked.push(url);
    return {
      name: "Manufacturing Software Engineer Intern",
      company: { name: "Veolia Environnement SA", identifier: "VeoliaEnvironnementSA" },
      location: { fullLocation: "Boulder, CO, United States" },
      jobAd: { sections: { jobDescription: { text: "<p>Build <b>MES</b> tools.</p>" }, qualifications: { text: "<ul><li>Python</li></ul>" } } },
    };
  };
  const form = await jobs.fetchSmartRecruitersPosting("https://jobs.smartrecruiters.com/oneclick-ui/company/VeoliaEnvironnementSA/publication/3474fa2e-8338-4d77-bcbf-393744b2625d?dcr_ci=VeoliaEnvironnementSA", fake);
  assert.equal(asked[0], "https://api.smartrecruiters.com/v1/companies/VeoliaEnvironnementSA/postings/3474fa2e-8338-4d77-bcbf-393744b2625d");
  assert.equal(form.title, "Manufacturing Software Engineer Intern");
  assert.equal(form.company, "Veolia Environnement", "the legal suffix goes");
  assert.equal(form.location, "Boulder, CO, United States");
  assert.match(form.description, /Build MES tools\.[\s\S]*Python/);
  await jobs.fetchSmartRecruitersPosting("https://jobs.smartrecruiters.com/VeoliaEnvironnementSA/744000165849499-manufacturing-software-engineer-intern", fake);
  assert.equal(asked[1], "https://api.smartrecruiters.com/v1/companies/VeoliaEnvironnementSA/postings/744000165849499");
  assert.equal(await jobs.fetchSmartRecruitersPosting("https://jobs.smartrecruiters.com/VeoliaEnvironnementSA", fake), null, "a company page isn't a posting");
  assert.equal(await jobs.fetchSmartRecruitersPosting("https://jobs.lever.co/acme/1", fake), null);
});

// ---------- Same role posted several times ----------
const opening = (id, posted, extra = {}) => ({ id, url: `https://oclc.wd1.myworkdayjobs.com/en-US/OCLC_Careers/job/Dublin-OH--Hybrid/Software-Engineer-Intern_${id}`, title: "Software Engineer Intern", company: "OCLC", locations: ["Dublin, OH"], posted, ...extra });

test("one role posted several times is one row, the newest, with every opening on it", () => {
  const list = [
    opening("R1", 100),
    { id: "x", url: "https://jobs.lever.co/a/1", title: "Data Intern", company: "Acme", locations: ["NYC"], posted: 150 },
    opening("R3", 300),
    opening("R2", 200),
  ];
  const out = jobs.groupOpenings(list);
  assert.deepEqual(out.map((j) => j.id), ["R3", "x"], "the group keeps its first place in the list");
  assert.deepEqual(out[0].openings.map((j) => j.id), ["R3", "R2", "R1"], "newest first");
  assert.equal(out[1].openings, undefined, "a lone posting has no list");
  assert.equal(list[0].openings, undefined, "the cached jobs aren't changed");
});

test("openings group by company, title, and location, whatever the case and spacing", () => {
  const out = jobs.groupOpenings([
    opening("R1", 1),
    opening("R2", 2, { title: "software engineer  intern ", company: "oclc" }),
    opening("R3", 3, { locations: ["Columbus, OH"] }),
    opening("R4", 4, { company: "Other" }),
    opening("R5", 5, { title: "Test Engineer Intern" }),
  ]);
  assert.deepEqual(out.map((j) => j.openings?.length || 1), [2, 1, 1, 1]);
  // Locations in another order are the same place.
  const two = jobs.groupOpenings([opening("A", 1, { locations: ["SF", "NYC"] }), opening("B", 2, { locations: ["NYC", "SF"] })]);
  assert.equal(two.length, 1);
});

// ---------- Autopilot status words (shared by the dashboard and the side panel) ----------
test("queue status words: the dashboard's, Paused for the paused job, Left open for parked ones", async () => {
  const { statusLabel } = await import("../src/lib/queue-labels.js");
  const q = { items: [], currentIndex: 0, paused: false };
  const words = { pending: "Queued", running: "Filling", review: "Waiting for you", applied: "Applied", skipped: "Skipped", error: "Needs attention" };
  for (const [status, word] of Object.entries(words)) assert.equal(statusLabel({ status }, q), word, status);
  const paused = { items: [{ status: "review" }, { status: "pending" }], currentIndex: 0, paused: true };
  assert.equal(statusLabel(paused.items[0], paused), "Paused");
  assert.equal(statusLabel(paused.items[1], paused), "Queued", "only the current job is paused");
  assert.equal(statusLabel({ status: "review", parked: { tabId: 3 } }, q), "Left open for you");
  assert.equal(statusLabel({ status: "applied", parked: { tabId: 3 } }, q), "Applied");
});

test("a page looks like a job by its address or title, never its search query", () => {
  assert.equal(jobs.looksLikeJob("https://careers.acme.com/opening/42", ""), true);
  // Never by the title: a job email's subject or a search for jobs isn't a job page.
  assert.equal(jobs.looksLikeJob("https://mail.google.com/mail/u/0/#inbox/FMfcg", "Your application to Acme - me@gmail.com - Gmail"), false);
  assert.equal(jobs.looksLikeJob("https://www.google.com/search?q=data+jobs", "data jobs - Google Search"), false);
  assert.equal(jobs.looksLikeJob("https://news.example.com/business/hiring-freeze", "Hiring freeze spreads"), false);
  assert.equal(jobs.looksLikeJob("https://acme.wd1.example.com/en/requisition/77", "Acme"), true);
  assert.equal(jobs.looksLikeJob("https://news.example.com/story/123", "Markets rally"), false);
  assert.equal(jobs.looksLikeJob("https://www.google.com/search?q=jobs", "Google"), false);
  assert.equal(jobs.looksLikeJob("https://shop.example.com/cart#apply", "Your cart"), false);
  assert.equal(jobs.looksLikeJob("not a url", ""), false);
  assert.equal(jobs.looksLikeJob("https://acme.com/careers/%E0", ""), true, "a malformed path still reads");
});

// ---------- More job sources: feed formats, new default lists, one copy per job ----------
test("each list format becomes the same job shape; a list that isn't a list gives nothing", () => {
  const bs = jobs.rowsFromFeed([{ company: "Acme", title: "ML Intern", location: "NYC, NY", url: "https://jobs.lever.co/acme/1", date_posted: new Date().toISOString(), no_sponsorship: true, tracks: ["aiml"] }], { format: "boardsweep", type: "Internship" });
  assert.equal(bs.length, 1);
  assert.deepEqual(bs[0].locations, ["NYC, NY"]);
  assert.equal(bs[0].company, "Acme");
  assert.equal(bs[0].type, "Internship");
  assert.equal(bs[0].category, "AI/ML/Data");
  assert.equal(bs[0].sponsorship, "Does Not Offer Sponsorship");
  assert.ok(bs[0].posted > Date.now() - 60000);
  assert.equal(jobs.rowsFromFeed([{ company: "A", title: "T", location: ["SF", "NYC"], url: "https://a.co/1", date_posted: new Date().toISOString() }], { format: "boardsweep" })[0].locations.length, 2, "a list of places");

  const rm = jobs.rowsFromFeed({ jobs: [{ id: 7, url: "https://remotive.com/remote-jobs/x-7", title: "Data Engineer", company_name: "Globex", candidate_required_location: "USA", publication_date: new Date().toISOString(), job_type: "full_time" }] }, { format: "remotive", type: "Full-time" });
  assert.equal(rm[0].id, "rm:7");
  assert.equal(rm[0].via, "Remotive");
  assert.equal(rm[0].remote, true);
  assert.deepEqual(rm[0].locations, ["USA"]);

  const an = jobs.rowsFromFeed({ data: [{ slug: "dev-berlin", url: "https://www.arbeitnow.com/jobs/companies/x/dev-berlin", title: "Werkstudent Data", company_name: "Initech", location: "Berlin", remote: false, created_at: Math.floor(Date.now() / 1000) }] }, { format: "arbeitnow", type: "Full-time" });
  assert.equal(an[0].id, "an:dev-berlin");
  assert.deepEqual(an[0].locations, ["Berlin"]);

  const sim = jobs.rowsFromFeed([{ id: "x1", url: "https://jobs.lever.co/a/1", title: "SWE Intern", company_name: "A", locations: ["SF"], active: true, date_posted: Math.floor(Date.now() / 1000) }], { type: "Internship" });
  assert.equal(sim[0].id, "c:x1", "no format: the Simplify reader, as before");

  assert.deepEqual(jobs.rowsFromFeed({ error: "rate limited" }, { format: "boardsweep" }), []);
  assert.deepEqual(jobs.rowsFromFeed("<html>not json</html>", {}), []);
  assert.deepEqual(jobs.rowsFromFeed(null, { format: "remotive" }), []);
});

test("saved settings from before get the new lists once, keeping their own edits", async () => {
  const { withNewDefaultFeeds } = await import("../src/lib/storage.js");
  const saved = [{ id: "internships", name: "Internships", url: "https://x/own.json", enabled: false }];
  const once = withNewDefaultFeeds(saved);
  assert.deepEqual(once[0], saved[0], "the user's edited list stays as it was");
  assert.deepEqual(once.map((f) => f.id), ["internships", "newgrad", "vansh", "boardsweep", "remotive", "arbeitnow"]);
  assert.deepEqual(withNewDefaultFeeds(once).map((f) => f.id), once.map((f) => f.id), "nothing added twice");
  assert.equal(once.find((f) => f.id === "remotive").enabled, false, "job boards start off");
  assert.equal(once.find((f) => f.id === "vansh").enabled, true);
});

test("a job in two lists shows once (the first list's copy); openings within one list stay separate", () => {
  const A = { id: "c:1", url: "https://jobs.lever.co/acme/1", title: "ML Intern", company: "Acme", locations: ["NYC"] };
  const A2 = { ...A, id: "bs:9", url: "https://acme.wd1.myworkdayjobs.com/en-US/careers/job/ML-Intern_R9" };
  assert.deepEqual(jobs.dedupeAcrossFeeds([[A], [A2]]).map((j) => j.id), ["c:1"]);
  assert.deepEqual(jobs.dedupeAcrossFeeds([[A, A2]]).map((j) => j.id), ["c:1", "bs:9"], "one list's two openings");
  assert.deepEqual(jobs.dedupeAcrossFeeds([[A], [{ ...A, id: "c:dup" }]]).map((j) => j.id), ["c:1"], "the same link twice");
});

// ---------- Following companies on Workday, SmartRecruiters, and Workable ----------
test("careers links on Workday, SmartRecruiters, and Workable can be followed", () => {
  const wd = jobs.companyFromLink("https://oclc.wd1.myworkdayjobs.com/en-US/OCLC_Careers/job/Dublin-OH--Hybrid/X_R1");
  assert.deepEqual([wd.kind, wd.board, wd.host], ["workday", "oclc|OCLC_Careers", "oclc.wd1.myworkdayjobs.com"]);
  assert.equal(jobs.companyFromLink("https://nvidia.wd5.myworkdayjobs.com/NVIDIAExternalCareerSite").board, "nvidia|NVIDIAExternalCareerSite");
  const site = jobs.companyFromLink("https://wd3.myworkdaysite.com/en-US/recruiting/acme/External/job/X_R1");
  assert.deepEqual([site.kind, site.board, site.host], ["workday", "acme|External", "wd3.myworkdaysite.com"]);
  const sr = jobs.companyFromLink("https://jobs.smartrecruiters.com/Visa/744000067890-intern");
  assert.deepEqual([sr.kind, sr.board], ["smartrecruiters", "Visa"]);
  assert.equal(jobs.companyFromLink("https://jobs.smartrecruiters.com/oneclick-ui/company/Veolia/publication/2b0c1f3e-1111-4a1a-9a1a-123456789abc").board, "Veolia");
  const wk = jobs.companyFromLink("https://apply.workable.com/huggingface/j/ABC123/");
  assert.deepEqual([wk.kind, wk.board], ["workable", "huggingface"]);
  assert.equal(jobs.companyFromLink("https://apply.workable.com/j/ABC123"), null, "a short job link names no company");
});

test("Workday's 'Posted N Days Ago' is read as a date", () => {
  const now = Date.UTC(2026, 11, 10, 12);
  const DAY = 86400000;
  assert.equal(jobs.workdayPostedOn("Posted Today", now), now);
  assert.equal(jobs.workdayPostedOn("Posted Yesterday", now), now - DAY);
  assert.equal(jobs.workdayPostedOn("Posted 6 Days Ago", now), now - 6 * DAY);
  assert.equal(jobs.workdayPostedOn("Posted 30+ Days Ago", now), now - 30 * DAY);
  assert.equal(jobs.workdayPostedOn("", now), 0);
});

test("a followed company's jobs are read from Workday, SmartRecruiters, and Workable, page by page", async () => {
  const calls = [];
  const wdRow = (i) => ({ title: `Intern ${i}`, externalPath: `/job/Remote/Intern_R${i}`, locationsText: "Dublin, OH", postedOn: "Posted Today", bulletFields: [`R${i}`] });
  const fake = async (url, opts = {}) => {
    calls.push([url, opts.method || "GET", opts.body ? JSON.parse(opts.body).offset : null]);
    if (url.includes("/wday/cxs/")) {
      const offset = JSON.parse(opts.body).offset;
      return { total: 25, jobPostings: offset === 0 ? Array.from({ length: 20 }, (_, i) => wdRow(i)) : Array.from({ length: 5 }, (_, i) => wdRow(20 + i)) };
    }
    if (url.includes("api.smartrecruiters.com")) {
      const offset = Number(new URL(url).searchParams.get("offset"));
      return { totalFound: 2, content: offset === 0 ? [{ id: "744000001", name: "Data Intern", releasedDate: "2026-12-01T10:00:00.000Z", location: { city: "Austin", region: "TX", country: "us" }, company: { name: "Visa Inc." } }, { id: "744000002", name: "SWE Intern", releasedDate: "2026-12-02T10:00:00.000Z", location: { fullLocation: "Remote" } }] : [] };
    }
    if (url.includes("apply.workable.com")) return { name: "Hugging Face", jobs: [{ title: "ML Intern", shortcode: "ABC123", published_on: "2026-12-05", city: "Paris", country: "France", description: "<p>Train models</p>" }] };
    throw new Error("unexpected " + url);
  };
  const wd = await jobs.fetchCompanyJobs({ kind: "workday", board: "oclc|OCLC_Careers", host: "oclc.wd1.myworkdayjobs.com", name: "OCLC" }, fake);
  assert.equal(wd.length, 25);
  assert.equal(wd[0].url, "https://oclc.wd1.myworkdayjobs.com/en-US/OCLC_Careers/job/Remote/Intern_R0");
  assert.equal(wd[0].company, "OCLC");
  assert.equal(wd[0].source, "followed");
  assert.deepEqual(calls.filter((c) => c[0].includes("wday")).map((c) => [c[1], c[2]]), [["POST", 0], ["POST", 20]]);
  const sr = await jobs.fetchCompanyJobs({ kind: "smartrecruiters", board: "Visa", name: "Visa" }, fake);
  assert.deepEqual(sr.map((j) => j.url), ["https://jobs.smartrecruiters.com/Visa/744000001", "https://jobs.smartrecruiters.com/Visa/744000002"]);
  assert.deepEqual(sr[0].locations, ["Austin, TX"]);
  const wk = await jobs.fetchCompanyJobs({ kind: "workable", board: "huggingface", name: "" }, fake);
  assert.equal(wk[0].url, "https://apply.workable.com/huggingface/j/ABC123/");
  assert.equal(wk[0].company, "Hugging Face", "the board's own name");
  assert.equal(wk[0].descriptionHtml, "<p>Train models</p>");
  assert.deepEqual(wk[0].locations, ["Paris, France"]);
});

test("a followed board's name is guessed from its link, capitalized", () => {
  assert.equal(jobs.companyFromLink("https://apply.workable.com/hugging-face/").name, "Hugging Face");
  assert.equal(jobs.companyFromLink("https://oclc.wd1.myworkdayjobs.com/OCLC_Careers").name, "Oclc");
});

// ---------- Final review fixes ----------
test("a Workday board is read past its first pages (later pages say total 0, as live Workday does)", async () => {
  const row = (i) => ({ title: `Role ${i}`, externalPath: `/job/X/Role_R${i}`, locationsText: "Remote", postedOn: "Posted Today", bulletFields: [`R${i}`] });
  const fake = async (_url, opts) => {
    const offset = JSON.parse(opts.body).offset;
    const n = offset < 40 ? 20 : offset === 40 ? 5 : 0;
    return { total: offset === 0 ? 45 : 0, jobPostings: Array.from({ length: n }, (_, i) => row(offset + i)) };
  };
  const out = await jobs.fetchCompanyJobs({ kind: "workday", board: "acme|External", host: "acme.wd1.myworkdayjobs.com", name: "Acme" }, fake);
  assert.equal(out.length, 45);
});

test("a followed myworkdaysite.com board links each job to its real page", async () => {
  const fake = async () => ({ total: 1, jobPostings: [{ title: "Intern", externalPath: "/job/Remote/Intern_R1", postedOn: "Posted Today", bulletFields: ["R1"] }] });
  const c = jobs.companyFromLink("https://wd3.myworkdaysite.com/en-US/recruiting/acme/External");
  const [j] = await jobs.fetchCompanyJobs(c, fake);
  assert.equal(j.url, "https://wd3.myworkdaysite.com/en-US/recruiting/acme/External/job/Remote/Intern_R1");
  assert.equal(jobs.atsFromUrl(j.url)?.kind, "workday", "its description can be read");
});

test("a followed company is named with its system and board, never 'undefined'", () => {
  assert.equal(jobs.followedLabel({ kind: "greenhouse", board: "stripe" }), "Greenhouse · stripe");
  assert.equal(jobs.followedLabel({ kind: "workday", board: "oclc|OCLC_Careers" }), "Workday · OCLC_Careers");
  assert.equal(jobs.followedLabel({ kind: "smartrecruiters", board: "Visa" }), "SmartRecruiters · Visa");
  assert.equal(jobs.followedLabel({ kind: "workable", board: "huggingface" }), "Workable · huggingface");
});

test("following a company keeps all its openings, even when a list has one of them", () => {
  const base = { title: "Software Engineer Intern", company: "OCLC", locations: ["Dublin, OH"] };
  const listed = { ...base, id: "c:1", url: "https://oclc.wd1.myworkdayjobs.com/en-US/OCLC_Careers/job/X/SWE_R1", source: "list" };
  const followed = [1, 2, 3].map((n) => ({ ...base, id: `wd:${n}`, url: `https://oclc.wd1.myworkdayjobs.com/en-US/OCLC_Careers/job/X/SWE_R${n}`, source: "followed" }));
  const out = jobs.dedupeAcrossFeeds([[listed], followed]);
  assert.deepEqual(out.map((j) => j.id), ["c:1", "wd:2", "wd:3"], "the same link once; the other openings kept");
});

// ---------- Jobs cache, fetch timeouts, paging, and scoring ----------
// An in-memory chrome.storage.local (node has no IndexedDB, so the cache falls back to it).
function memoryStorage(data = {}) {
  const local = {
    get: async (k) => Object.fromEntries([k].flat().filter((x) => x in data).map((x) => [x, structuredClone(data[x])])),
    set: async (o) => Object.assign(data, structuredClone(o)),
    remove: async (k) => [k].flat().forEach((x) => delete data[x]),
  };
  return { data, local };
}

test("the jobs cache reads and writes chrome.storage.local when there's no IndexedDB", async () => {
  const saved = globalThis.chrome;
  const { data, local } = memoryStorage();
  globalThis.chrome = { storage: { local } };
  try {
    assert.equal(await jobs.readJobsCache(), null);
    await jobs.writeJobsCache({ jobs: [{ id: "a" }], fetchedAt: 1 });
    assert.deepEqual(data.jobsCache, { jobs: [{ id: "a" }], fetchedAt: 1 });
    assert.deepEqual(await jobs.readJobsCache(), { jobs: [{ id: "a" }], fetchedAt: 1 });
  } finally {
    globalThis.chrome = saved;
  }
});

const recent = new Date().toISOString();
const bsRow = (n, title = "SWE Intern") => ({ company: `Co${n}`, title, location: "NYC", url: `https://jobs.lever.co/co${n}/${n}`, date_posted: recent });
const FEEDS = [
  { id: "a", name: "List A", format: "boardsweep", type: "Internship", url: "https://a.example/list.json" },
  { id: "b", name: "List B", format: "boardsweep", type: "Internship", url: "https://b.example/list.json" },
];

test("a list that fails keeps its jobs from the last load, and the cache retries soon", async () => {
  const saved = globalThis.chrome;
  const { data, local } = memoryStorage();
  globalThis.chrome = { storage: { local } };
  try {
    const ok = async (url) => (url.includes("a.example") ? [bsRow(1)] : [bsRow(2)]);
    const first = await jobs.loadJobs({ settings: { jobFeeds: FEEDS }, profile: {}, fetchJSON: ok });
    assert.deepEqual(first.jobs.map((j) => j.company).sort(), ["Co1", "Co2"]);
    assert.deepEqual(first.errors, []);
    assert.equal(first.ttl, 6 * 3600 * 1000);
    assert.ok(first.jobs.every((j) => j.src), "each row knows its source");

    const bDown = async (url) => {
      if (url.includes("b.example")) throw new Error("HTTP 503 from b.example");
      return [bsRow(1), bsRow(3)];
    };
    const second = await jobs.loadJobs({ settings: { jobFeeds: FEEDS }, profile: {}, force: true, fetchJSON: bDown });
    assert.deepEqual(second.jobs.map((j) => j.company).sort(), ["Co1", "Co2", "Co3"], "List B's job is still there");
    assert.deepEqual(second.errors, ["List B: HTTP 503 from b.example"]);
    assert.equal(second.ttl, 15 * 60 * 1000, "tried again in 15 minutes");
    assert.equal(data.jobsCache.ttl, 15 * 60 * 1000);

    // Not forced: within its 15 minutes the saved cache is used; after them it loads again.
    let calls = 0;
    const counting = async (url) => (calls++, ok(url));
    await jobs.loadJobs({ settings: { jobFeeds: FEEDS }, profile: {}, fetchJSON: counting });
    assert.equal(calls, 0);
    data.jobsCache.fetchedAt -= 16 * 60 * 1000;
    const third = await jobs.loadJobs({ settings: { jobFeeds: FEEDS }, profile: {}, fetchJSON: counting });
    assert.equal(calls, 2);
    assert.deepEqual(third.errors, []);

    // A list whose link changed doesn't bring back the old link's jobs when the new one fails.
    const moved = [FEEDS[0], { ...FEEDS[1], url: "https://b.example/new.json" }];
    const fifth = await jobs.loadJobs({ settings: { jobFeeds: moved }, profile: {}, force: true, fetchJSON: bDown });
    assert.deepEqual(fifth.jobs.map((j) => j.company).sort(), ["Co1", "Co3"]);
    // Kept rows still age out.
    await jobs.loadJobs({ settings: { jobFeeds: FEEDS }, profile: {}, force: true, fetchJSON: ok });
    data.jobsCache.jobs.forEach((j) => (j.posted = Date.now() - 200 * 86400000));
    const aged = await jobs.loadJobs({ settings: { jobFeeds: FEEDS }, profile: {}, force: true, fetchJSON: bDown });
    assert.ok(!aged.jobs.some((j) => j.company === "Co2"), "a list's old rows past 120 days are dropped");

    // A followed company that fails keeps its jobs too.
    const gh = { kind: "greenhouse", board: "acme", name: "Acme" };
    const ghJobs = { jobs: [{ id: 5, title: "ML Intern", absolute_url: "https://boards.greenhouse.io/acme/jobs/5", location: { name: "SF" }, first_published: recent }] };
    const withGh = async (url) => (url.includes("greenhouse") ? ghJobs : ok(url));
    await jobs.loadJobs({ settings: { jobFeeds: FEEDS }, profile: { preferences: { companies: [gh] } }, force: true, fetchJSON: withGh });
    const ghDown = async (url) => {
      if (url.includes("greenhouse")) throw new Error("offline");
      return ok(url);
    };
    const fourth = await jobs.loadJobs({ settings: { jobFeeds: FEEDS }, profile: { preferences: { companies: [gh] } }, force: true, fetchJSON: ghDown });
    assert.ok(fourth.jobs.some((j) => j.id === "gh:acme:5"), "the company's job is kept");
    assert.deepEqual(fourth.errors, ["Acme: offline"]);
  } finally {
    globalThis.chrome = saved;
  }
});

test("a request that stalls gives up with a readable error", async () => {
  const savedFetch = globalThis.fetch;
  globalThis.fetch = (url, opts) => new Promise((_, reject) => opts.signal.addEventListener("abort", () => reject(opts.signal.reason)));
  try {
    await assert.rejects(jobs.getJSON("https://slow.example/list.json", { timeout: 30 }), /slow\.example didn't answer in 0s/);
    // A caller's own signal is kept.
    const own = new AbortController();
    const p = jobs.getJSON("https://slow.example/x", { signal: own.signal });
    own.abort();
    await assert.rejects(p, /slow\.example didn't answer in time/);
    // A site that answers quickly but sends a big list slowly isn't cut off at `timeout`.
    globalThis.fetch = async (url, opts) => ({
      ok: true,
      json: () => new Promise((resolve, reject) => {
        const t = setTimeout(() => resolve([1, 2]), 80);
        opts.signal.addEventListener("abort", () => (clearTimeout(t), reject(opts.signal.reason)));
      }),
    });
    assert.deepEqual(await jobs.getJSON("https://big.example/list.json", { timeout: 30 }), [1, 2]);
  } finally {
    globalThis.fetch = savedFetch;
  }
});

test("Arbeitnow's pages are followed (up to 5)", async () => {
  const now = Math.floor(Date.now() / 1000);
  const row = (n) => ({ slug: `j${n}`, url: `https://www.arbeitnow.com/jobs/companies/x/j${n}`, title: "Backend Developer", company_name: "Initech", location: "Berlin", created_at: now });
  const asked = [];
  const fake = async (url) => {
    asked.push(url);
    const page = Number(new URL(url).searchParams.get("page") || 1);
    return { data: [row(page)], links: { next: `https://www.arbeitnow.com/api/job-board-api?page=${page + 1}` } };
  };
  const feed = { id: "arbeitnow", format: "arbeitnow", type: "Full-time", url: "https://www.arbeitnow.com/api/job-board-api" };
  const out = await jobs.fetchFeed(feed, fake);
  assert.equal(asked.length, 5);
  assert.deepEqual(out.map((j) => j.id), ["an:j1", "an:j2", "an:j3", "an:j4", "an:j5"]);

  // A later page that fails keeps the earlier ones; a link to another site isn't followed.
  let n = 0;
  const flaky = async () => {
    if (++n === 3) throw new Error("HTTP 429");
    return { data: [row(n)], links: { next: `https://www.arbeitnow.com/api/job-board-api?page=${n + 1}` } };
  };
  assert.equal((await jobs.fetchFeed(feed, flaky)).length, 2);
  const away = async () => ({ data: [row(1)], links: { next: "https://evil.example/next" } });
  assert.equal((await jobs.fetchFeed(feed, away)).length, 1);
  await assert.rejects(jobs.fetchFeed(feed, async () => { throw new Error("down"); }), /down/);
});

test("job boards that say Full-time for everything still read interns and new grads from the title", () => {
  const now = new Date().toISOString();
  const rm = (title) => jobs.rowsFromFeed({ jobs: [{ id: 1, url: "https://remotive.com/x-1", title, company_name: "A", publication_date: now, job_type: "full_time" }] }, { format: "remotive", type: "Full-time" })[0].type;
  assert.equal(rm("Software Engineering Intern"), "Internship");
  assert.equal(rm("Junior Backend Developer"), "New grad");
  assert.equal(rm("Senior Backend Developer"), "Full-time");
  const an = (title) => jobs.rowsFromFeed({ data: [{ slug: "s", url: "https://www.arbeitnow.com/jobs/s", title, company_name: "A", created_at: Math.floor(Date.now() / 1000) }] }, { format: "arbeitnow", type: "Full-time" })[0].type;
  assert.equal(an("Graduate Data Analyst"), "New grad");
  assert.equal(an("Werkstudent Data"), "Internship");
  assert.equal(an("Platform Engineer"), "Full-time");
});

test("categories: data science and analytics are AI/ML/Data; computer science and data centers aren't", () => {
  const cat = (title, c) => jobs.fromCommunity({ id: 1, title, category: c }, "Full-time").category;
  assert.equal(cat("Data Scientist Intern"), "AI/ML/Data");
  assert.equal(cat("Data Science Intern"), "AI/ML/Data");
  assert.equal(cat("Data Engineer"), "AI/ML/Data");
  assert.equal(cat("Data Analyst"), "AI/ML/Data");
  assert.equal(cat("Marketing Analytics Intern"), "AI/ML/Data");
  assert.equal(cat("Research Scientist"), "AI/ML/Data");
  assert.equal(cat("Intern", "Data Science, AI & Machine Learning"), "AI/ML/Data");
  assert.equal(cat("Computer Science Intern"), "Other");
  assert.equal(cat("Software Engineer Intern, Computer Science"), "Software");
  assert.equal(cat("Data Center Technician"), "Other");
  assert.equal(cat("Data Centre Hardware Engineer"), "Hardware");
  assert.equal(cat("Data Entry Clerk"), "Other");
});

// The scoring as it was before the role patterns were built once per preferences.
function oldRelevance(job, prefs = {}) {
  let s = 0;
  const title = job.title.toLowerCase();
  const roles = (prefs.roles || []).map((r) => r.toLowerCase().trim()).filter(Boolean);
  if (roles.length) {
    const hasWord = (w) => new RegExp(`(^|[^a-z0-9])${w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}($|[^a-z0-9])`).test(title);
    if (roles.some(hasWord)) s += 40;
    else if (roles.some((r) => r.split(/\s+/).filter((w) => w.length > 2).some(hasWord))) s += 20;
  } else s += 15;
  const types = prefs.jobTypes || [];
  if (!types.length || types.includes(job.type)) s += 15;
  const cats = prefs.categories || [];
  if (!cats.length || cats.includes(job.category)) s += 15;
  const locs = (prefs.locations || []).map((l) => l.toLowerCase().trim()).filter(Boolean);
  const jobLocs = job.locations.join(" ").toLowerCase();
  if (!locs.length) s += 10;
  else if (locs.some((l) => jobLocs.includes(l))) s += 15;
  if (prefs.remote && (job.remote || /remote/.test(jobLocs))) s += 5;
  const ageDays = (Date.now() - job.posted) / 86400000;
  s += Math.max(0, 15 - ageDays / 2);
  return Math.round(Math.min(100, s));
}

test("relevance scores the same with its patterns built once", () => {
  const posted = Date.now() - 40 * 86400000; // past the recency bonus, so a tick can't change it
  const titles = ["C++ Developer", "Senior C# Engineer", ".NET Developer", "Machine Learning Intern", "AI Engineer", "Maintenance Technician", "HTML Email Developer", "Data Scientist, ML", "Product Manager"];
  const prefSets = [
    {},
    { roles: [] },
    { roles: ["  ", ""] },
    { roles: ["C++", "C#", ".NET"] },
    { roles: ["Machine Learning Engineer", "AI"], jobTypes: ["Internship"], categories: ["AI/ML/Data"], locations: ["San Francisco"], remote: true },
    { roles: ["data scientist"], locations: ["nyc", "remote"] },
  ];
  for (const prefs of prefSets) for (const title of titles) {
    const job = { title, locations: ["San Francisco, CA", "Remote"], posted, type: "Internship", category: "Software", remote: false };
    assert.equal(jobs.relevance(job, prefs), oldRelevance(job, prefs), `${title} / ${JSON.stringify(prefs)}`);
  }
  // Roles changed in place on the same object are picked up.
  const prefs = { roles: ["AI"] };
  const job = { title: "Product Manager", locations: [], posted, type: "", category: "" };
  const before = jobs.relevance(job, prefs);
  prefs.roles = ["Product Manager"];
  assert.equal(jobs.relevance(job, prefs), before + 40);
});

test("CSV cells: a formula after spaces is caught too", async () => {
  const { csvCell, CSV_BOM } = await import("../src/lib/csv.js");
  assert.equal(csvCell("  =1+1"), `"'  =1+1"`);
  assert.equal(csvCell("\n-2"), `"'\n-2"`);
  assert.equal(csvCell("Café Müller"), `"Café Müller"`);
  assert.equal(csvCell("a=b"), `"a=b"`);
  assert.equal(CSV_BOM, "\uFEFF");
});

test("splitByDegree hides only jobs above your level", async () => {
  const { splitByDegree } = await import("../src/lib/jobs.js");
  const r = splitByDegree([{ id: "p", degrees: ["PhD"] }, { id: "b", degrees: ["Bachelor's"] }, { id: "x" }], 2);
  assert.deepEqual(r.shown.map((j) => j.id), ["b", "x"]);
  assert.deepEqual(r.hidden.map((j) => j.id), ["p"]);
  assert.equal(splitByDegree([{ degrees: ["PhD"] }], null).hidden.length, 0);
});
