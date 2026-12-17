// Built resumes: a profile's resume is drawn from its entries and template (background.js
// builtResume), against an in-memory chrome.* like tests/background.test.mjs.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

let store = {};
let builtWrites = 0;
let messageListener;
globalThis.chrome = {
  runtime: {
    onInstalled: { addListener() {} },
    onStartup: { addListener() {} },
    onMessage: { addListener: (f) => (messageListener = f) },
    sendMessage: async () => {},
    getURL: (p) => "chrome-extension://x/" + p,
    getManifest: () => JSON.parse(fs.readFileSync("manifest.json", "utf8")),
  },
  sidePanel: { setPanelBehavior: async () => {}, setOptions: async () => {} },
  storage: {
    local: {
      get: async (k) => (k == null ? structuredClone(store) : typeof k === "string" ? (k in store ? { [k]: structuredClone(store[k]) } : {}) : Object.fromEntries(k.filter((x) => x in store).map((x) => [x, structuredClone(store[x])]))),
      set: async (o) => {
        builtWrites += Object.keys(o).filter((k) => k.startsWith("builtPdf:")).length;
        Object.assign(store, structuredClone(o));
      },
      remove: async (k) => [k].flat().forEach((x) => delete store[x]),
    },
    session: { get: async () => ({}), set: async () => {} },
  },
  tabs: { get: async () => ({}), create: async () => ({}), update: async () => ({}), onUpdated: { addListener() {} }, onRemoved: { addListener() {} } },
  permissions: { contains: async () => false, request: async () => false },
  alarms: { create: async () => {}, clear: async () => {}, get: async () => null, onAlarm: { addListener() {} } },
  notifications: { create: async () => {}, clear: async () => {}, onClicked: { addListener() {} }, onButtonClicked: { addListener() {} } },
  scripting: { insertCSS: async () => {}, executeScript: async () => {} },
};

await import("../src/background.js");
const { resumeToPdf, bytesToBase64 } = await import("../src/lib/pdf.js");
const { pdfText } = await import("../src/lib/pdftext.js");
const { updateProfile } = await import("../src/lib/storage.js");

function send(msg, sender = { url: "chrome-extension://x/src/app/app.html" }) {
  return new Promise((resolve, reject) => messageListener(msg, sender, (res) => (res.ok ? resolve(res.data) : reject(new Error(res.error)))));
}
const url = "https://boards.greenhouse.io/acme/jobs/9";
const page = { tab: { id: 4, url }, url };
const latin1 = (b64) => Buffer.from(b64, "base64").toString("latin1");
const textOf = async (b64) => (await pdfText(b64)).replace(/\s+/g, " ");
const TIMES = bytesToBase64(resumeToPdf("Jo Doe\n## Experience\n- Did things", { font: "times" }));

// A profile saved before profiles and templates: one flat profile, its resume a Times PDF.
const OLD = {
  firstName: "Jordan", lastName: "Rivera", email: "jordan@example.com",
  experience: [
    { title: "Data Intern", company: "Contoso", start: "2024", end: "2024", bullets: ["Built dashboards in SQL", "Wrote __init__ and *args [1] in C++"] },
    { title: "Tutor", company: "Northwind", start: "2023", end: "2023", bullets: ["Taught algebra to 30 students"] },
  ],
  education: [{ school: "Northwind University", degree: "B.S.", major: "Math", start: "2021", end: "2025", bullets: [] }],
  skills: [{ label: "", items: ["SQL", "Python"] }],
  preferences: { roles: [], companies: [] },
};

beforeEach(() => {
  store = { settings: { provider: "anthropic", keys: {} } };
  builtWrites = 0;
});

test("a profile from before the update gets a built one-page resume in its font's template", async () => {
  store.profile = structuredClone(OLD);
  store.documents = [{ id: "d1", kind: "resume", name: "jordan.pdf", base64: TIMES, isDefault: true }];
  const file = await send({ type: "getResumeFile", url }, page);
  assert.notEqual(file.base64, TIMES);
  assert.equal(store.profiles.list[0].template, "classic");
  assert.match(latin1(file.base64), /\/Count 1\b/);
  const text = await textOf(file.base64);
  for (const w of ["Jordan Rivera", "Data Intern", "Built dashboards in SQL", "Tutor", "Taught algebra to 30 students", "Northwind University"]) assert.ok(text.includes(w), `${w} in ${text}`);
});

test("literal stars, underscores and brackets in old bullets print as written", async () => {
  store.profile = structuredClone(OLD);
  const file = await send({ type: "getResumeFile", url }, page);
  assert.ok((await textOf(file.base64)).includes("Wrote __init__ and *args [1] in C++"));
  assert.doesNotMatch(latin1(file.base64), /Oblique|Italic/);
});

test("a name our PDF fonts can't draw keeps the uploaded resume, with a note", async () => {
  const own = Buffer.from("%PDF-1.7 own").toString("base64");
  store.profile = { ...structuredClone(OLD), firstName: "Иван", lastName: "Петров" };
  store.documents = [{ id: "d1", kind: "resume", name: "ivan.pdf", base64: own, isDefault: true }];
  const file = await send({ type: "getResumeFile", url }, page);
  assert.equal(store.profiles.list[0].ownPdf, true);
  assert.equal(file.base64, own);
  assert.equal(file.note, "Your resume uses characters our PDF fonts can't draw, so we'll keep uploading your own PDF.");
});

test("a pasted-only resume uploads its PDF, or today's text render without one", async () => {
  const own = Buffer.from("%PDF-1.7 own").toString("base64");
  store.profile = { firstName: "Sam", lastName: "Lee", resumeText: "Sam Lee\n## Experience\n- Kept the books" };
  store.documents = [{ id: "d1", kind: "resume", name: "sam.pdf", base64: own, isDefault: true }];
  assert.equal((await send({ type: "getResumeFile", url }, page)).base64, own);
  store = { settings: store.settings, profile: { firstName: "Sam", lastName: "Lee", resumeText: "Sam Lee\n## Experience\n- Kept the books" } };
  assert.match(await textOf((await send({ type: "getResumeFile", url }, page)).base64), /Kept the books/);
});

test("an edited bullet rebuilds the resume; an unrelated change doesn't", async () => {
  store.profile = structuredClone(OLD);
  const first = await send({ type: "getResumeFile", url }, page);
  assert.equal(builtWrites, 1);
  store.settings = { ...store.settings, autoSubmit: true };
  assert.equal((await send({ type: "getResumeFile", url }, page)).base64, first.base64);
  assert.equal(builtWrites, 1, "nothing rebuilt");
  await updateProfile((v) => {
    v.experience[0].bullets[0] = "Built dashboards in SQL for 4 teams";
    return v;
  });
  const second = await send({ type: "getResumeFile", url }, page);
  assert.notEqual(second.base64, first.base64);
  assert.ok((await textOf(second.base64)).includes("for 4 teams"));
});

test("a web page's profile carries no built PDF", async () => {
  store.profile = structuredClone(OLD);
  await send({ type: "getResumeFile", url }, page);
  const view = await send({ type: "getProfile" }, page);
  assert.ok(!("builtPdf" in view));
  assert.doesNotMatch(JSON.stringify(view), /JVBERi/);
});

// ---------- Final review fixes ----------
const { saveJobArtifacts, getJobArtifacts } = await import("../src/lib/storage.js");

test("a location-only edit draws the resume again (the cache key covers every drawn field)", async () => {
  store.profile = structuredClone(OLD);
  store.profile.experience[0].location = "Austin, TX";
  const first = await send({ type: "getResumeFile", url }, page);
  await updateProfile((v) => {
    v.experience[0].location = "Denver, CO";
    return v;
  });
  const second = await send({ type: "getResumeFile", url }, page);
  assert.notEqual(second.base64, first.base64);
  assert.ok((await textOf(second.base64)).includes("Denver"));
});

test("a profile with only skills (its PDF never read) keeps uploading that PDF", async () => {
  const own = Buffer.from("%PDF-1.7 own").toString("base64");
  store.profile = { firstName: "Sam", lastName: "Lee", skills: [{ label: "", items: ["SQL"] }] };
  store.documents = [{ id: "d1", kind: "resume", name: "sam.pdf", base64: own, isDefault: true }];
  assert.equal((await send({ type: "getResumeFile", url }, page)).base64, own);
});

test("a built resume that fails to draw falls back to the uploaded PDF", async () => {
  const own = Buffer.from("%PDF-1.7 own").toString("base64");
  store.profile = structuredClone(OLD);
  store.documents = [{ id: "d1", kind: "resume", name: "jordan.pdf", base64: own, isDefault: true }];
  await send({ type: "getResumeFile", url }, page);
  // Jake's needs the bundled font, which can't be fetched here: the build throws.
  await updateProfile((v) => ({ ...v, template: "jakes" }));
  const file = await send({ type: "getResumeFile", url }, page);
  assert.equal(file.base64, own);
});

test("a job site's profile has plain bullets: no marks or escapes reach form fields", async () => {
  store.profile = structuredClone(OLD);
  await updateProfile((v) => {
    v.experience[0].bullets[0] = "**Built** dashboards in [SQL](https://x.io)";
    v.summary = "*Curious* analyst";
    return v;
  });
  const view = await send({ type: "getProfile" }, page);
  assert.deepEqual(view.experience[0].bullets, ["Built dashboards in SQL", "Wrote __init__ and *args [1] in C++"]);
  assert.equal(view.summary, "Curious analyst");
  assert.doesNotMatch(view.resumeText, /\\[_*[\]]|\*\*/);
});

test("pasted resume text prints as written: __init__ isn't underlined", async () => {
  store.profile = { firstName: "Sam", lastName: "Lee", resumeText: "Sam Lee\n## Experience\n- Wrote __init__ and *args files" };
  const file = await send({ type: "getResumeFile", url }, page);
  assert.ok((await textOf(file.base64)).includes("Wrote __init__ and *args files"));
});

test("a tailored resume edited as text keeps its formatting; an old one stays literal", async () => {
  store.profile = structuredClone(OLD);
  await send({ type: "getResumeFile", url }, page);
  const marked = "https://boards.greenhouse.io/acme/jobs/11";
  await saveJobArtifacts(marked, { tailoredText: "Jordan Rivera\n## Experience\n### Data Intern | Contoso | 2024\n- Old", tailoredMarks: true, tailoredTemplate: "modern", tailoredPdf: "JVBERi0=" });
  await send({ type: "saveArtifacts", url: marked, patch: { tailoredText: "Jordan Rivera\n## Experience\n### Data Intern | Contoso | 2024\n- **Led** the \\_\\_init\\_\\_ work" } });
  const art = await send({ type: "getArtifacts", url: marked });
  assert.equal(art.tailoredDoc.sections[0].entries[0].bullets[0], "**Led** the \\_\\_init\\_\\_ work");
  assert.equal(art.tailoredMarks, true);
  const old = "https://boards.greenhouse.io/acme/jobs/12";
  await saveJobArtifacts(old, { tailoredText: "Jordan Rivera\n## Experience\n### Data Intern | Contoso | 2024\n- Wrote __init__", tailoredPdf: "JVBERi0=" });
  const oldArt = await send({ type: "getArtifacts", url: old });
  assert.equal(oldArt.tailoredDoc.sections[0].entries[0].bullets[0], "Wrote \\_\\_init\\_\\_");
  assert.equal((await getJobArtifacts(old)).tailoredMarks, undefined);
});
