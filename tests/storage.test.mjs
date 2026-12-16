// storage.js read-modify-writes against an in-memory chrome.storage.local whose reads and writes
// each wait a moment, so two unlocked updates that overlap would drop one another's change.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";

let store = {};
let writes = 0;
const tick = () => new Promise((r) => setTimeout(r, 1));
globalThis.chrome = {
  storage: {
    local: {
      get: async (k) => {
        await tick();
        if (k == null) return structuredClone(store);
        const keys = [k].flat();
        return Object.fromEntries(keys.filter((x) => x in store).map((x) => [x, structuredClone(store[x])]));
      },
      set: async (o) => {
        await tick();
        writes++;
        Object.assign(store, structuredClone(o));
      },
      remove: async (k) => {
        await tick();
        [k].flat().forEach((x) => delete store[x]);
      },
    },
  },
};

const S = await import("../src/lib/storage.js");

beforeEach(() => {
  store = {};
  writes = 0;
});

const DAY = 86400000;

test("match views logged together are all kept", async () => {
  await Promise.all(["a", "b", "c", "d", "e"].map((id) => S.logMatchView(id)));
  assert.deepEqual(store.activity[S.dayStr()].sort(), ["a", "b", "c", "d", "e"]);
});

test("hiding jobs from two places at once keeps both", async () => {
  store.hiddenJobs = ["x"];
  await Promise.all([S.updateHiddenJobs((h) => [...h, "a"]), S.updateHiddenJobs((h) => [...h, "b"])]);
  assert.deepEqual(store.hiddenJobs.sort(), ["a", "b", "x"]);
  await S.setHiddenJobs(["only"]);
  assert.deepEqual(await S.getHiddenJobs(), ["only"]);
});

test("document saves land in order, and the view's resume is the last one's default", async () => {
  const doc = (id, base64) => ({ id, kind: "resume", name: id + ".pdf", base64, isDefault: true });
  await Promise.all([S.saveDocuments([doc("one", "AAA")]), S.saveDocuments([doc("two", "BBB")])]);
  assert.equal(store.documents[0].id, "two");
  assert.deepEqual((await S.getProfile()).resumePdf, { name: "two.pdf", base64: "BBB" });
  assert.equal("resumePdf" in store.profile, false, "no mirror on the stored base");
});

test("the legacy resume migration never overwrites documents saved meanwhile", async () => {
  store.profile = { resumePdf: { name: "old.pdf", base64: "OLD" } };
  const saved = [{ id: "new", kind: "resume", name: "new.pdf", base64: "NEW", isDefault: true }];
  const [docs] = await Promise.all([S.getDocuments(), S.saveDocuments(saved)]);
  assert.equal(store.documents[0].id, "new", "the save wins");
  assert.ok(Array.isArray(docs));
  store = { profile: { resumePdf: { name: "old.pdf", base64: "OLD" } } };
  const migrated = await S.getDocuments();
  assert.equal(migrated[0].id, "doc-legacy");
  assert.equal(store.documents[0].base64, "OLD");
  // The profiles migration runs after it: the old PDF is the view's resume, and leaves the base.
  store = { profile: { firstName: "A", resumePdf: { name: "old.pdf", base64: "OLD" } } };
  const v = await S.getProfile();
  assert.deepEqual(v.resumePdf, { name: "old.pdf", base64: "OLD" });
  assert.equal(store.profiles.list[0].resumeDocId, "doc-legacy");
  assert.equal("resumePdf" in store.profile, false);
});

test("updateProfile writes only real changes; the resume PDF is the document's, not the view's", async () => {
  store.profile = { ...structuredClone(S.DEFAULT_PROFILE), firstName: "A" };
  store.documents = [{ id: "d", kind: "resume", name: "r.pdf", base64: "X".repeat(100000), isDefault: true }];
  await S.getProfile(); // migrates
  writes = 0;
  await S.updateProfile((p) => p);
  await S.updateProfile((p) => ({ ...p }));
  await S.updateProfile((p) => ({ ...p, resumePdf: { ...p.resumePdf } }));
  await S.updateProfile((p) => ({ ...p, resumePdf: null }));
  assert.equal(writes, 0, "same profile: no write (resumePdf is read from Documents)");
  assert.equal((await S.getProfile()).resumePdf.name, "r.pdf");
  await S.updateProfile((p) => {
    p.firstName = "B"; // changed in place
    return p;
  });
  assert.equal(writes, 1, "a change made in place is still seen");
  assert.equal(store.profile.firstName, "B");
  await S.updateProfile((p) => {
    p.lastName = "C"; // changed in place, nothing returned
  });
  assert.equal(store.profile.lastName, "C");
  writes = 1;
  const v = await S.updateProfile((p) => ({ ...p, extraContext: "Notes" }));
  assert.equal(writes, 2);
  assert.equal(v.extraContext, "Notes", "the returned view is the saved one");
  assert.equal(store.profiles.list[0].notes, "Notes");
});

// ---- Profiles ----

// A Product profile (active) and a DS profile over one history, each with its own resume.
function twoProfiles() {
  const picks = (experience) => ({ education: [], experience, projects: [], other: [] });
  store.profile = {
    firstName: "Sam", email: "sam@example.com", answers: [],
    education: [], projects: [], other: [],
    experience: [
      { id: "x-1", title: "Analyst", company: "Acme", start: "2024", end: "Present", bullets: ["Shared wording"] },
      { id: "x-2", title: "Intern", company: "Globex", start: "2023", end: "2023", bullets: ["Wrote tests"] },
    ],
    skills: [{ label: "", items: ["SQL", "Figma"] }],
    preferences: { companies: [{ kind: "greenhouse", board: "acme", name: "Acme" }] },
  };
  store.profiles = {
    active: "p-a",
    list: [
      { id: "p-a", name: "Product", picks: picks(["x-1", "x-2"]), bullets: {}, skills: [{ label: "", items: ["Figma"] }], preferences: { roles: ["Product Manager"] }, letter: null, template: null, notes: "", resumeDocId: "d-a" },
      { id: "p-b", name: "DS", picks: picks(["x-1"]), bullets: { "x-2": ["DS wording"] }, skills: [{ label: "", items: ["SQL"] }], preferences: { roles: ["Data Scientist"] }, letter: null, template: null, notes: "" },
    ],
  };
  store.documents = [
    { id: "d-a", kind: "resume", name: "product.pdf", base64: "A", profileId: "p-a", isDefault: true },
    { id: "d-b", kind: "resume", name: "ds.pdf", base64: "B", profileId: "p-b", isDefault: true },
  ];
}

test("profiles: an old profile migrates once, losslessly", async () => {
  const letter = { ...structuredClone(S.DEFAULT_SETTINGS.letter), template: "t-format" };
  const old = {
    ...structuredClone(S.DEFAULT_PROFILE),
    firstName: "Sam",
    experience: [{ title: "Analyst", company: "Acme", location: "", start: "2024", end: "Present", bullets: ["Built dashboards"] }],
    education: [{ school: "State", degree: "BS", major: "Math", start: "2020", end: "2024", gpa: "", bullets: [] }],
    skills: [{ label: "Languages", items: ["Python", "SQL"] }],
    preferences: { ...S.DEFAULT_PROFILE.preferences, roles: ["Data Analyst"], companies: [{ kind: "greenhouse", board: "acme", name: "Acme" }] },
    extraContext: "Open to relocation",
    cv: { education: [], experience: [{ title: "Tutor", company: "Lab", location: "", start: "2022", end: "2023", bullets: [] }], projects: [], skills: [], other: [] },
    resumePdf: { name: "r.pdf", base64: "PDF" },
  };
  store = { profile: structuredClone(old), settings: { letter }, documents: [{ id: "d1", kind: "resume", name: "r.pdf", base64: "PDF", isDefault: true }] };
  const noId = (list) => list.map(({ id, ...e }) => e);
  const [v] = await Promise.all([S.getProfile(), S.getProfile(), S.getProfiles()]);
  assert.equal(writes, 1, "two reads at once migrate once");
  assert.deepEqual(noId(v.experience), old.experience);
  assert.deepEqual(noId(v.education), old.education);
  assert.deepEqual(v.skills, old.skills);
  assert.deepEqual(v.preferences.roles, ["Data Analyst"]);
  assert.deepEqual(v.preferences.companies, old.preferences.companies);
  assert.equal(v.extraContext, "Open to relocation");
  assert.equal(v.resumePdf.base64, "PDF");
  assert.deepEqual(v.letter, letter);
  assert.equal(v.school, "State");
  assert.equal(v.currentCompany, "Acme");
  assert.ok(v.cv.experience.some((e) => e.company === "Lab"), "the CV's entry joins the history");
  assert.ok(!v.experience.some((e) => e.company === "Lab"), "unpicked");
  assert.equal((await S.getProfiles()).list.length, 1);
  await S.getProfile();
  assert.equal(writes, 1, "read again: no second migration");
  for (const k of ["cv", "extraContext", "resumePdf"]) assert.equal(k in store.profile, false, k + " leaves the base");
  // A fresh install gets one empty profile with the defaults.
  store = {};
  const fresh = await S.getProfile();
  assert.equal(fresh.country, "United States");
  assert.equal(fresh.preferences.remote, true);
  assert.deepEqual(fresh.preferences.roles, []);
  assert.deepEqual(fresh.experience, []);
  assert.equal(fresh.resumePdf, null);
  assert.equal(store.profiles.list[0].name, "My profile");
});

test("profiles: a view edit and a learned answer at once both land", async () => {
  twoProfiles();
  await Promise.all([
    S.updateProfile((v) => {
      v.experience[0].bullets = ["Trained churn models"];
      return v;
    }, { profileId: "p-b" }),
    S.updateBase((b) => ({ ...b, answers: [...b.answers, { q: "Willing to travel?", a: "Yes" }] })),
  ]);
  assert.deepEqual(store.profile.answers, [{ q: "Willing to travel?", a: "Yes" }]);
  assert.deepEqual(store.profiles.list[1].bullets["x-1"], ["Trained churn models"], "B's own wording");
  assert.deepEqual(store.profile.experience[0].bullets, ["Shared wording"], "the history keeps its wording");
  assert.deepEqual((await S.getProfile()).experience[0].bullets, ["Shared wording"], "A still sees the shared wording");
  // With one profile, a bullet edit is the history's.
  await S.deleteProfile("p-b");
  await S.updateProfile((v) => {
    v.experience[1].bullets = ["Wrote unit tests"];
    return v;
  });
  assert.deepEqual(store.profile.experience[1].bullets, ["Wrote unit tests"]);
  assert.deepEqual(store.profiles.list[0].bullets, {});
});

test("profiles: getProfile per id; resume per profile", async () => {
  twoProfiles();
  const a = await S.getProfile();
  const b = await S.getProfile({ profileId: "p-b" });
  assert.equal(a.resumePdf.name, "product.pdf");
  assert.equal(b.resumePdf.name, "ds.pdf");
  assert.equal(a.profileId, "p-a");
  assert.equal(b.profileName, "DS");
  assert.deepEqual(b.experience.map((e) => e.id), ["x-1"]);
  assert.deepEqual(b.preferences.companies, store.profile.preferences.companies);
  assert.deepEqual(b.preferences.jobTypes, [], "the default preferences fill in");
  assert.equal((await S.getProfile({ profileId: "p-gone" })).profileId, "p-a", "an unknown id reads the active profile");
  // A resume with no profileId is the resume of any profile without one of its own.
  store.documents = [
    { id: "d-a", kind: "resume", name: "product.pdf", base64: "A", profileId: "p-a", isDefault: true },
    { id: "d-old", kind: "resume", name: "old.pdf", base64: "O", isDefault: true },
  ];
  assert.equal((await S.getProfile({ profileId: "p-b" })).resumePdf.name, "old.pdf");
  assert.equal((await S.getProfile()).resumePdf.name, "product.pdf");
  // resumeDocId pointing at a deleted document falls back to the profile's own default.
  store.documents = [{ id: "d-a2", kind: "resume", name: "product2.pdf", base64: "A2", profileId: "p-a", isDefault: true }];
  assert.equal((await S.getProfile()).resumePdf.name, "product2.pdf");
  assert.equal((await S.getProfile({ profileId: "p-b" })).resumePdf, null);
});

test("profiles: a new default resume becomes the profile's resume", async () => {
  twoProfiles();
  // Before resumes carry a profileId: a newly default document is the resume of every profile without its own.
  store.documents = [{ id: "d-1", kind: "resume", name: "one.pdf", base64: "1", isDefault: true }];
  store.profiles.list.forEach((p) => (p.resumeDocId = "d-1"));
  await S.saveDocuments([
    { id: "d-1", kind: "resume", name: "one.pdf", base64: "1", isDefault: false },
    { id: "d-2", kind: "resume", name: "two.pdf", base64: "2", isDefault: true },
  ]);
  assert.equal((await S.getProfile()).resumePdf.name, "two.pdf");
  assert.equal((await S.getProfile({ profileId: "p-b" })).resumePdf.name, "two.pdf");
  // One with a profileId is only that profile's.
  await S.saveDocuments([...store.documents, { id: "d-3", kind: "resume", name: "ds.pdf", base64: "3", profileId: "p-b", isDefault: true }]);
  assert.equal((await S.getProfile({ profileId: "p-b" })).resumePdf.name, "ds.pdf");
  assert.equal((await S.getProfile()).resumePdf.name, "two.pdf");
});

test("profiles: create a copy, rename, switch", async () => {
  twoProfiles();
  const id = await S.createProfile({ name: "Product 2", copyOf: "p-a" });
  let { active, list } = await S.getProfiles();
  assert.equal(active, "p-a", "a new profile isn't active until switched to");
  const copy = list.find((p) => p.id === id);
  const src = list.find((p) => p.id === "p-a");
  assert.equal(copy.name, "Product 2");
  for (const k of ["picks", "bullets", "skills", "preferences", "letter", "notes", "resumeDocId"]) assert.deepEqual(copy[k], src[k], k);
  const blank = await S.createProfile({ name: "Blank" });
  const bv = await S.getProfile({ profileId: blank });
  assert.deepEqual(bv.experience, []);
  assert.deepEqual(bv.preferences.roles, []);
  assert.equal(bv.email, "sam@example.com", "shared fields show on every profile");
  await S.renameProfile(id, "Growth");
  await S.setActiveProfile(id);
  ({ active, list } = await S.getProfiles());
  assert.equal(active, id);
  assert.equal(list.find((p) => p.id === id).name, "Growth");
  assert.equal((await S.getProfile()).profileName, "Growth");
  await S.setActiveProfile("p-nope");
  assert.equal((await S.getProfiles()).active, id, "an unknown id is ignored");
});

test("profiles: delete refuses the last profile and keeps history and documents", async () => {
  twoProfiles();
  const history = structuredClone(store.profile);
  const docs = structuredClone(store.documents);
  await S.deleteProfile("p-a");
  const { active, list } = await S.getProfiles();
  assert.deepEqual(list.map((p) => p.id), ["p-b"]);
  assert.equal(active, "p-b", "active moves to the first one left");
  await assert.rejects(S.deleteProfile("p-b"));
  assert.equal((await S.getProfiles()).list.length, 1);
  assert.deepEqual(store.profile, history);
  assert.deepEqual(store.documents, docs);
  // An edit for the deleted profile (a page that still shows it) never lands on another one.
  const before = structuredClone({ profile: store.profile, profiles: store.profiles });
  await assert.rejects(S.updateProfile((v) => ({ ...v, experience: [], extraContext: "x" }), { profileId: "p-a" }), /deleted/);
  assert.deepEqual({ profile: store.profile, profiles: store.profiles }, before);
});

test("profiles: deleteHistoryEntry removes it from every profile", async () => {
  twoProfiles();
  await S.deleteHistoryEntry("experience", "x-2");
  assert.deepEqual(store.profile.experience.map((e) => e.id), ["x-1"]);
  for (const p of store.profiles.list) {
    assert.ok(!p.picks.experience.includes("x-2"), p.name);
    assert.ok(!("x-2" in (p.bullets || {})), p.name);
  }
  assert.deepEqual((await S.getProfile()).experience.map((e) => e.id), ["x-1"]);
});

test("old per-job records go; tracked, queued, and recent ones stay", async () => {
  const now = Date.UTC(2026, 11, 10);
  const old = now - 50 * DAY;
  store = {
    "job:boards.greenhouse.io/acme/jobs/1": { updatedAt: old }, // tracked (under job-boards.)
    "job:jobs.lever.co/acme/2": { updatedAt: old }, // queued
    "job:jobs.lever.co/acme/3": { updatedAt: old }, // neither: goes
    "job:jobs.lever.co/acme/4": { updatedAt: now - 10 * DAY }, // recent: stays
    "job:jobs.lever.co/acme/5": {}, // no date: stays
    "job:acme.wd1.myworkdayjobs.com/en-US/careers/job/x_1": { updatedAt: old }, // old-style key of a tracked job
    tracker: [
      { url: "https://job-boards.greenhouse.io/acme/jobs/1", status: "Applied" },
      { url: "https://acme.wd1.myworkdayjobs.com/careers/job/x_1", status: "Saved" },
    ],
    queue: { items: [{ url: "https://jobs.lever.co/acme/2/apply", status: "pending" }], running: false, currentIndex: -1, tabId: null },
  };
  const removed = await S.pruneJobArtifacts({ now });
  assert.deepEqual(removed, ["job:jobs.lever.co/acme/3"]);
  assert.ok(!("job:jobs.lever.co/acme/3" in store));
  for (const k of ["job:boards.greenhouse.io/acme/jobs/1", "job:jobs.lever.co/acme/2", "job:jobs.lever.co/acme/4", "job:jobs.lever.co/acme/5", "job:acme.wd1.myworkdayjobs.com/en-US/careers/job/x_1"]) {
    assert.ok(k in store, k + " stays");
  }
  assert.deepEqual(await S.pruneJobArtifacts({ now }), [], "nothing more to remove");
});

test("a record saved while pruning runs is kept", async () => {
  const now = Date.now();
  store = { "job:jobs.lever.co/acme/9": { updatedAt: now - 60 * DAY } };
  const [removed] = await Promise.all([S.pruneJobArtifacts({ now }), S.saveJobArtifacts("https://jobs.lever.co/acme/9", { matchScore: 80 })]);
  assert.deepEqual(removed, []);
  assert.equal(store["job:jobs.lever.co/acme/9"].matchScore, 80);
});

test("tailorOnFill: new installs start off, Autopilot on", async () => {
  store = {};
  const s = await S.getSettings();
  assert.equal(s.autoTailor, true);
  assert.equal(s.tailorOnFill, false);
});

test("tailorOnFill: an older setup keeps what autoTailor said", async () => {
  store = { settings: { autoTailor: true } };
  assert.equal((await S.getSettings()).tailorOnFill, true);
  store = { settings: { autoTailor: false } };
  const s = await S.getSettings();
  assert.equal(s.autoTailor, false);
  assert.equal(s.tailorOnFill, false);
});

test("tailorOnFill: a saved choice is kept", async () => {
  store = { settings: { autoTailor: true, tailorOnFill: false } };
  assert.equal((await S.getSettings()).tailorOnFill, false);
});

test("profiles: editing an entry keeps its id, so it changes in place and autofill follows", async () => {
  twoProfiles();
  await S.deleteProfile("p-b"); // one profile, as every current user has
  // The Career hub's edit: the form's fields plus the entry's id.
  const v = await S.updateProfile((p) => {
    const cur = p.experience[0];
    p.experience[0] = { id: cur.id, title: "Senior Analyst", company: "Acme Corp", location: "", start: "2024", end: "Present", bullets: ["Shared wording"] };
    return p;
  });
  assert.equal(store.profile.experience.length, 2, "no copy left behind in the history");
  assert.equal(v.currentCompany, "Acme Corp");
  assert.equal(v.currentTitle, "Senior Analyst");
});

test("profiles: removing an entry deletes it with one profile, only unpicks it with more", async () => {
  twoProfiles();
  await S.removeEntry("experience", "x-1", { profileId: "p-b" });
  assert.deepEqual(store.profiles.list[1].picks.experience, []);
  assert.ok(store.profile.experience.some((e) => e.id === "x-1"), "Product still uses it");
  assert.equal((await S.getProfile()).currentCompany, "Acme");
  await S.deleteProfile("p-b");
  await S.removeEntry("experience", "x-1");
  assert.ok(!store.profile.experience.some((e) => e.id === "x-1"), "gone from the history");
  assert.deepEqual(store.profiles.list[0].picks.experience, ["x-2"]);
  const v = await S.getProfile();
  assert.equal(v.currentCompany, "", "a deleted current job never fills Current employer");
  assert.ok(!v.cv.experience.some((e) => e.id === "x-1"));
});

test("profiles: with one profile, a new resume replaces the entries it used; CV-only entries stay", async () => {
  twoProfiles();
  await S.deleteProfile("p-b");
  // An entry the profile never picked (read from a CV).
  store.profile.experience.push({ id: "x-cv", title: "Volunteer", company: "Food Bank", start: "2022", end: "2022", bullets: ["Sorted food"] });
  // The new resume has Intern (matched) and a new job; Analyst (the old "Present" job) is gone from it.
  const parsed = { experience: [{ title: "Intern", company: "Globex", start: "2023", end: "2023", bullets: ["Wrote tests"] }, { title: "Engineer", company: "Initech", start: "2025", end: "Present", bullets: ["Built APIs"] }], education: [], projects: [], skills: ["SQL"] };
  const v = await S.mergeResume(parsed);
  const ids = store.profile.experience.map((e) => e.id);
  assert.ok(!ids.includes("x-1"), "the dropped job is gone from the history");
  assert.ok(ids.includes("x-2") && ids.includes("x-cv"), "the matched job and the CV-only one stay");
  assert.equal(store.profile.experience.length, 3);
  assert.equal(v.currentCompany, "Initech", "Current employer follows the new resume");
  assert.ok(!v.cv.experience.some((e) => e.id === "x-1"), "and CV tailoring no longer sees it");
});

test("profiles: with two profiles, a new resume leaves the entries it dropped in the history", async () => {
  twoProfiles();
  const parsed = { experience: [{ title: "Intern", company: "Globex", start: "2023", end: "2023", bullets: ["Wrote tests"] }], education: [], projects: [], skills: [] };
  await S.mergeResume(parsed, { profileId: "p-a" });
  assert.ok(store.profile.experience.some((e) => e.id === "x-1"), "DS still uses it");
  assert.deepEqual(store.profiles.list[0].picks.experience, ["x-2"]);
  assert.deepEqual(store.profiles.list[1].picks.experience, ["x-1"]);
});

// One profile (migrated from an old single profile) with an older untagged default resume.
async function oneProfileWithOldResume() {
  store.profile = { firstName: "Sam", email: "sam@example.com", answers: [], education: [], projects: [], other: [], experience: [] };
  store.documents = [{ id: "d-old", kind: "resume", name: "old.pdf", base64: "O", isDefault: true }];
  const { list } = await S.getProfiles();
  assert.equal(list.length, 1);
  assert.equal(list[0].resumeDocId, "d-old");
  return list[0].id;
}
const stars = () => store.documents.filter((d) => d.kind === "resume" && d.isDefault).map((d) => d.id);

for (const tagged of [false, true]) {
  test(`one profile: a new upload (${tagged ? "tagged, from this branch" : "untagged"}), then Set as default on the old one: one star, and autofill uploads it`, async () => {
    const pid = await oneProfileWithOldResume();
    const onlyProfile = true;
    // The upload: the new resume is the default (Documents' uploadDocument / the Career hub's).
    const up = { id: "d-new", kind: "resume", name: "new.pdf", base64: "N", isDefault: true, ...(tagged ? { profileId: pid } : {}) };
    await S.saveDocuments(S.withDefaultDocument([up, ...store.documents], "d-new", { onlyProfile }));
    assert.deepEqual(stars(), ["d-new"]);
    assert.equal((await S.getProfiles()).list[0].resumeDocId, "d-new");
    assert.equal((await S.getProfile()).resumePdf.name, "new.pdf");
    // Set as default on the old one.
    await S.saveDocuments(S.withDefaultDocument(store.documents, "d-old", { onlyProfile }));
    assert.deepEqual(stars(), ["d-old"], "exactly one star");
    assert.equal((await S.getProfiles()).list[0].resumeDocId, "d-old");
    assert.equal((await S.getProfile()).resumePdf.name, "old.pdf", "autofill uploads the starred resume");
    // Deleting the starred resume hands the star to the next one in the same (single) group.
    await S.saveDocuments(S.withoutDocument(store.documents, "d-old", { onlyProfile }));
    assert.deepEqual(stars(), ["d-new"]);
    assert.equal((await S.getProfile()).resumePdf.name, "new.pdf");
  });
}

test("one profile: a resume tagged with a profile id still counts as the profile's when resumeDocId is gone", async () => {
  const pid = await oneProfileWithOldResume();
  store.documents = [
    { id: "d-t", kind: "resume", name: "tagged.pdf", base64: "T", profileId: pid, isDefault: true },
    { id: "d-u", kind: "resume", name: "untagged.pdf", base64: "U", isDefault: false },
  ];
  store.profiles.list[0].resumeDocId = "gone";
  assert.equal((await S.getProfile()).resumePdf.name, "tagged.pdf");
  assert.equal(S.resumeDocFor(store.documents, store.profiles.list[0], { onlyProfile: true }).id, "d-t");
});

test("two profiles: Set as default and delete stay in the resume's own group", () => {
  const docs = [
    { id: "a1", kind: "resume", profileId: "p-a", isDefault: true },
    { id: "a2", kind: "resume", profileId: "p-a", isDefault: false },
    { id: "b1", kind: "resume", profileId: "p-b", isDefault: true },
    { id: "c1", kind: "cover", isDefault: true },
  ];
  const set = S.withDefaultDocument(docs, "a2");
  assert.deepEqual(set.filter((d) => d.isDefault).map((d) => d.id), ["a2", "b1", "c1"]);
  const del = S.withoutDocument(docs, "b1");
  assert.deepEqual(del.filter((d) => d.isDefault).map((d) => d.id), ["a1", "c1"], "b's group had no other resume");
  assert.deepEqual(S.withoutDocument(docs, "a1").filter((d) => d.isDefault).map((d) => d.id), ["a2", "b1", "c1"]);
});

test("import: an older export with profiles present is migrated, so the active profile shows its entries", async () => {
  twoProfiles();
  const old = {
    version: 2,
    profile: {
      firstName: "Riley", email: "riley@example.com",
      experience: [{ title: "Barista", company: "Bean Co", start: "2022", end: "2023", bullets: ["Made coffee"] }],
      skills: [{ label: "", items: ["Latte art"] }],
      preferences: { roles: ["Barista"], companies: [] },
      extraContext: "Morning shifts",
    },
    tracker: [{ url: "https://x.test/1", title: "Barista", status: "Applied" }],
    documents: [{ id: "d-old", kind: "resume", name: "riley.pdf", base64: "R", isDefault: true }],
  };
  await S.importData(old);
  const view = await S.getProfile();
  assert.deepEqual(view.experience.map((e) => e.company), ["Bean Co"]);
  assert.ok(view.experience[0].id, "entries get ids");
  assert.deepEqual(view.skills, [{ label: "", items: ["Latte art"] }]);
  assert.deepEqual(view.preferences.roles, ["Barista"]);
  assert.equal(view.extraContext, "Morning shifts");
  assert.equal(view.resumePdf.name, "riley.pdf");
  const { list } = await S.getProfiles();
  assert.equal(list.length, 1, "the imported profile replaces the ones there were");
  assert.equal("skills" in store.profiles.list[0], true);
  assert.equal("extraContext" in store.profile, false, "the base is migrated");
  assert.deepEqual(store.tracker, old.tracker);
});

test("export and import: version 3 keeps both profiles; keys and passwords never go in", async () => {
  twoProfiles();
  store.settings = { provider: "anthropic", keys: { anthropic: "sk-ant-secret" } };
  store.vault = { "acme.wd5": { password: "enc-secret" } };
  store.tracker = [{ url: "https://x.test/2", title: "PM", status: "Saved", profileId: "p-a" }];
  const data = await S.exportData();
  assert.equal(data.version, 3);
  assert.deepEqual(Object.keys(data).sort(), ["documents", "profile", "profiles", "tracker", "version"]);
  const text = JSON.stringify(data);
  assert.ok(!text.includes("sk-ant-secret") && !text.includes("enc-secret"), "no API keys or passwords");
  assert.equal("resumePdf" in data.profile, false, "the base, not a view");
  const before = structuredClone({ profile: store.profile, profiles: store.profiles, documents: store.documents });
  store.profile = { firstName: "Changed" };
  store.profiles = { active: "p-z", list: [{ id: "p-z", name: "Other", picks: {} }] };
  await S.importData(JSON.parse(text));
  assert.deepEqual(store.profiles.list.map((p) => p.name), ["Product", "DS"]);
  assert.equal(store.profile.firstName, "Sam");
  assert.deepEqual(store.documents, before.documents);
  assert.equal((await S.getProfile({ profileId: "p-b" })).resumePdf.name, "ds.pdf");
  assert.deepEqual((await S.getProfile({ profileId: "p-b" })).experience.map((e) => e.id), ["x-1"]);
});

test("import: a first-version export's resume PDF becomes the default resume", async () => {
  twoProfiles();
  await S.importData({ profile: { firstName: "Lee", resumePdf: { name: "lee.pdf", base64: "L" } } });
  assert.equal((await S.getProfile()).resumePdf.name, "lee.pdf");
  assert.equal(store.documents.filter((d) => d.isDefault).length, 1);
});

// "Tailor from my whole history" (tailorFromCv) meant "from my CV" before profiles. Someone who had it
// on but never uploaded a CV tailored from their resume; after the update the whole history exists for
// everyone, so the migration turns it off for them. With a CV it stays on.
test("migration: tailorFromCv is turned off when there was no CV, kept with one", async () => {
  const old = { ...structuredClone(S.DEFAULT_PROFILE), firstName: "Sam", experience: [{ title: "Analyst", company: "Acme", start: "2024", end: "Present", bullets: ["x"] }] };
  store = { profile: structuredClone(old), settings: { tailorFromCv: true }, documents: [{ id: "d1", kind: "resume", name: "r.pdf", base64: "PDF", isDefault: true }] };
  await S.getProfile();
  assert.equal((await S.getSettings()).tailorFromCv, false, "no CV: off");
  // A CV read into profile.cv: kept on.
  store = { profile: { ...structuredClone(old), cv: { experience: [{ title: "Tutor", company: "Lab", bullets: [] }], education: [], projects: [], other: [], skills: [] } }, settings: { tailorFromCv: true }, documents: [] };
  await S.getProfile();
  assert.equal((await S.getSettings()).tailorFromCv, true, "a CV: on");
  // A CV document (not read yet): kept on.
  store = { profile: structuredClone(old), settings: { tailorFromCv: true }, documents: [{ id: "c1", kind: "cv", name: "cv.pdf", base64: "CV", isDefault: true }] };
  await S.getProfile();
  assert.equal((await S.getSettings()).tailorFromCv, true, "a CV document: on");
  // Off stays off; an already-migrated install is never touched.
  store = { profile: structuredClone(old), settings: { tailorFromCv: false }, documents: [] };
  await S.getProfile();
  assert.equal((await S.getSettings()).tailorFromCv, false);
});
