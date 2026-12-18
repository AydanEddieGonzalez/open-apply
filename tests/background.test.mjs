// Background service worker tests: loads src/background.js against an in-memory fake of the
// chrome.* APIs it uses, then drives it through its message router like the UI does.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

let store = {};
let session = {};
const panelCalls = [];
let tabs = new Map();
let nextTabId = 1;
let messageListener;
const updatedListeners = new Set();
const removedListeners = [];
const injected = [];
let allUrls = false;
let mailAccess = false;
const alarmCalls = [];
let alarmListener;
const notifyCalls = [];
let notifyClicked;
let notifyButton;

const event = (set) => ({ addListener: (f) => set.add?.(f) ?? set.push(f), removeListener: (f) => set.delete?.(f) });
globalThis.chrome = {
  runtime: {
    onInstalled: { addListener() {} },
    onStartup: { addListener() {} },
    onMessage: { addListener: (f) => (messageListener = f) },
    sendMessage: async () => {},
    getURL: (p) => "chrome-extension://x/" + p,
    getManifest: () => JSON.parse(fs.readFileSync("manifest.json", "utf8")),
  },
  sidePanel: { setPanelBehavior: async () => {}, setOptions: async (o) => panelCalls.push(o) },
  storage: {
    local: {
      get: async (k) => (k == null ? structuredClone(store) : typeof k === "string" ? (k in store ? { [k]: structuredClone(store[k]) } : {}) : Object.fromEntries(k.filter((x) => x in store).map((x) => [x, structuredClone(store[x])]))),
      set: async (o) => Object.assign(store, structuredClone(o)),
      remove: async (k) => [k].flat().forEach((x) => delete store[x]),
    },
    session: {
      get: async (k) => (k in session ? { [k]: structuredClone(session[k]) } : {}),
      set: async (o) => Object.assign(session, structuredClone(o)),
    },
  },
  tabs: {
    get: async (id) => {
      if (!tabs.has(id)) throw new Error("No tab with id " + id);
      return tabs.get(id);
    },
    create: async ({ url }) => {
      const t = { id: nextTabId++, url };
      tabs.set(t.id, t);
      return t;
    },
    update: async (id, { url }) => Object.assign(tabs.get(id), { url }),
    onUpdated: event(updatedListeners),
    onRemoved: event(removedListeners),
  },
  permissions: {
    contains: async ({ origins } = {}) => (origins?.includes("https://mail.google.com/*") ? mailAccess : allUrls),
    request: async () => mailAccess,
  },
  alarms: {
    create: async (name, info) => alarmCalls.push(["create", name, info]),
    clear: async (name) => alarmCalls.push(["clear", name]),
    get: async () => null,
    onAlarm: { addListener: (f) => (alarmListener = f) },
  },
  notifications: {
    create: async (id, opts) => notifyCalls.push(["create", id, opts]),
    clear: async (id) => notifyCalls.push(["clear", id]),
    onClicked: { addListener: (f) => (notifyClicked = f) },
    onButtonClicked: { addListener: (f) => (notifyButton = f) },
  },
  scripting: {
    insertCSS: async () => {},
    executeScript: async ({ target }) => injected.push(target.tabId),
  },
};

const bg = await import("../src/background.js");
const bootUpdated = [...updatedListeners]; // background.js's own tab listeners (beforeEach clears the set)

// Sends a message through the real router; `sender` defaults to an extension page.
function send(msg, sender = {}) {
  return new Promise((resolve, reject) => {
    messageListener(msg, sender, (res) => (res.ok ? resolve(res.data) : reject(new Error(res.error))));
  });
}

beforeEach(() => {
  store = {};
  session = {};
  tabs = new Map();
  updatedListeners.clear();
  injected.length = 0;
  allUrls = false;
  mailAccess = false;
  alarmCalls.length = 0;
  notifyCalls.length = 0;
});

// ---------- No key: Chrome's built-in model ----------
let localPrompts = [];
const fakeLocal = (reply) => {
  localPrompts = [];
  globalThis.LanguageModel = {
    availability: async () => "available",
    create: async (opts) => ({
      contextWindow: 100000,
      contextUsage: 0,
      measureContextUsage: async () => 10,
      prompt: async (text) => (localPrompts.push({ system: opts.initialPrompts?.[0]?.content || "", text }), typeof reply === "function" ? reply(text) : reply),
      destroy() {},
    }),
  };
};
const extSender = { url: "chrome-extension://x/src/app/app.html" };

test("no key: resume import reads the PDF's text and the built-in model sorts it", async () => {
  const { resumeToPdf } = await import("../src/lib/pdf.js");
  store.settings = { provider: "anthropic", keys: {} };
  fakeLocal('{"firstName":"Jordan","lastName":"Rivera","experience":[]}');
  const pdf = Buffer.from(resumeToPdf("Jordan Rivera\njordan@example.com\n\n## Experience\n### Engineer, Northwind Labs\n- Built the billing service for forty teams across the company, from design to launch\n- Cut deploy time in half by moving the build to a shared cache and parallel test runs\n- Wrote the on-call guide and trained new engineers on incident response and postmortems")).toString("base64");
  const out = await send({ type: "parseResume", base64: pdf, name: "r.pdf" }, extSender);
  assert.equal(out.firstName, "Jordan");
  assert.equal(out.madeBy, "chrome");
  assert.match(localPrompts[0].text, /Built the billing service/);
  assert.match(localPrompts[0].system, /never invent|Never invent|fabricat/i);
  delete globalThis.LanguageModel;
});

test("no key: a PDF without readable text says so, and nothing reaches the model", async () => {
  store.settings = { provider: "anthropic", keys: {} };
  fakeLocal("{}");
  const blank = Buffer.from("%PDF-1.7\n1 0 obj\n<< /Length 5 >>\nstream\nq Q\n\nendstream\nendobj\n").toString("base64");
  await assert.rejects(send({ type: "parseResume", base64: blank, name: "scan.pdf" }, extSender), /Couldn't read the text in this PDF/);
  assert.equal(localPrompts.length, 0);
  delete globalThis.LanguageModel;
});

test("no key: answers and fit scores say the built-in model made them; a key later redoes the score", async () => {
  store.settings = { provider: "anthropic", keys: {} };
  store.profile = { firstName: "Jo", resumeText: "## Experience\n- Built things" };
  fakeLocal((text) => (/score/i.test(text) ? '{"score":61,"verdict":"stretch","strengths":[],"gaps":[]}' : '{"answers":[{"id":"q1","value":"Because I like it"}]}'));
  const url = "https://boards.greenhouse.io/acme/jobs/1";
  const a = await send({ type: "answerQuestions", url, job: { title: "Engineer", company: "Acme", description: "Build things" }, questions: [{ id: "q1", label: "Why us?" }] }, extSender);
  assert.equal(a.madeBy, "chrome");
  const m = await send({ type: "matchScore", url, job: { title: "Engineer", company: "Acme", description: "Build things" } }, extSender);
  assert.equal(m.madeBy, "chrome");
  delete globalThis.LanguageModel;
  store.settings = { provider: "anthropic", keys: { anthropic: "k" } };
  let fetched = 0;
  globalThis.fetch = async () => (fetched++, { ok: true, status: 200, headers: { get: () => null }, json: async () => ({ stop_reason: "end_turn", content: [{ type: "text", text: '{"score":80,"verdict":"apply","strengths":[],"gaps":[]}' }] }) });
  const again = await send({ type: "matchScore", url, job: {} }, extSender);
  assert.equal(fetched, 1, "the built-in score is redone with the key");
  assert.equal(again.score, 80);
  assert.equal(again.madeBy, undefined);
});

test("no key: the run's job is held for review once the built-in model answers anything, saved-answer picks included", async () => {
  store.settings = { provider: "anthropic", keys: {}, autoSubmit: true };
  store.profile = { firstName: "Jo", resumeText: "## Experience\n- Built things" };
  store.queue = { items: [{ url: "https://boards.greenhouse.io/acme/jobs/1", status: "pending" }], running: false, currentIndex: -1, tabId: null };
  const q = await send({ type: "queueStart" });
  const run = { tab: { id: q.tabId }, url: "https://boards.greenhouse.io/acme/jobs/1" };
  assert.equal(await send({ type: "queueHold" }, run), false);
  fakeLocal('{"answers":[{"id":"q1","value":"Yes"}]}');
  await send({ type: "answerQuestions", url: run.url, job: { title: "", company: "Acme" }, questions: [{ id: "q1", label: "Are you authorized to work?", options: ["Yes", "No"], savedAnswer: "Yes, I am authorized" }] }, run);
  assert.equal(await send({ type: "queueHold" }, run), true, "held, whatever the job's title turns out to be");
  assert.equal(await send({ type: "queueHold" }, { tab: { id: 999 }, url: run.url }), false, "only the run's own tab");
  delete globalThis.LanguageModel;
});

test("a cover letter the built-in model wrote holds the run's job when it's used", async () => {
  store.settings = { provider: "anthropic", keys: {}, autoSubmit: true };
  store.profile = { firstName: "Jo", lastName: "R" };
  const url = "https://boards.greenhouse.io/acme/jobs/2";
  store["job:boards.greenhouse.io/acme/jobs/2"] = { coverLetter: "Dear team,\n\nHi.\n\nBest,\nJo", coverLetterPdf: "QUJD", coverLetterMadeBy: "chrome" };
  store.queue = { items: [{ url, status: "pending" }], running: false, currentIndex: -1, tabId: null };
  const q = await send({ type: "queueStart" });
  const run = { tab: { id: q.tabId }, url };
  const cl = await send({ type: "getCoverLetterFile", url }, run);
  assert.equal(cl.madeBy, "chrome");
  assert.equal(await send({ type: "queueHold" }, run), true);
});

test("a hold counts as needing you: with Move on, the job is left open and the run goes on", async () => {
  store.settings = { ...SETTINGS, queueMoveOn: true };
  store.queue = { items: items("https://a.myworkdayjobs.com/job/1", "https://b.myworkdayjobs.com/job/2"), running: false, currentIndex: -1, tabId: null };
  const q = await send({ type: "queueStart" });
  await send({ type: "filled", url: "https://a.myworkdayjobs.com/job/1", job: {}, summary: { missing: ["Check the AI answers: made without an API key"], localHold: true }, fieldsMissing: 0 }, { tab: { id: q.tabId } });
  assert.ok(await until(async () => (await send({ type: "getQueue" })).currentIndex === 1), "the run went on");
  assert.ok((await send({ type: "getQueue" })).items[0].parked);
});

test("a draft rewritten with a key loses the built-in label", async () => {
  const url = "https://jobs.lever.co/acme/11";
  store.profile = { firstName: "Ay", resumeText: "Ay\n## Skills\nPython" };
  store.tracker = [{ url, title: "ML Intern", company: "Acme", status: "Applied", history: [], contacts: [
    { id: "c1", name: "Priya", source: "https://acme.com/team", status: "Found", history: [], draft: { subject: "Old", body: "Old", madeBy: "chrome" } },
  ] }];
  store.settings = SETTINGS;
  reply(JSON.stringify({ subject: "Hi Priya", body: "Hello!" }));
  const app = await send({ type: "outreachDraft", url, contactId: "c1" });
  assert.deepEqual(app.contacts[0].draft, { subject: "Hi Priya", body: "Hello!" });
});

test("Test with no key says so, even when the built-in model would answer", async () => {
  store.settings = { provider: "anthropic", keys: {} };
  fakeLocal("ok");
  await assert.rejects(send({ type: "testKey" }, extSender), /Add a key first/);
  delete globalThis.LanguageModel;
});

test("a web page's settings say whether there's a key, never the key itself", async () => {
  store.settings = { provider: "anthropic", keys: { anthropic: "sk-secret" } };
  const s = await send({ type: "getSettings" }, { tab: { id: 3 }, url: "https://boards.greenhouse.io/acme/jobs/1" });
  assert.deepEqual(s.keys, {});
  assert.equal(s.hasKey, true);
  store.settings = { provider: "anthropic", keys: {} };
  assert.equal((await send({ type: "getSettings" }, { tab: { id: 3 }, url: "https://boards.greenhouse.io/acme/jobs/1" })).hasKey, false);
});

// ---------- Job alerts ----------
const aJob = (id, extra = {}) => ({ id, title: "Designer", company: "Stripe", url: `https://x.com/${id}`, posted: Date.now(), locations: [], type: "Internship", category: "Software", source: "followed", ...extra });
const fetchOf = (jobs, extra = {}) => async () => ({ jobs, fetchedAt: Date.now(), errors: [], ...extra });
const created = () => notifyCalls.filter((c) => c[0] === "create");

test("job alerts: the first check remembers what's there and notifies nothing", async () => {
  const r = await bg.checkJobAlerts(fetchOf([aJob("a"), aJob("b")]));
  assert.equal(r.seeded, true);
  assert.equal(created().length, 0);
  assert.equal(store.jobAlertsSeen.keys.length, 2);
});

test("job alerts: a new followed job makes one notification", async () => {
  await bg.checkJobAlerts(fetchOf([aJob("a")]));
  await bg.checkJobAlerts(fetchOf([aJob("a"), aJob("b")]));
  assert.equal(created().length, 1);
  assert.equal(created()[0][1], "jobAlerts");
  assert.equal(created()[0][2].title, "1 new job at a company you follow");
  assert.deepEqual(store.jobAlerts.fresh, ["b"]);
});

test("job alerts: an offline check changes nothing", async () => {
  await bg.checkJobAlerts(fetchOf([aJob("a")]));
  const r = await bg.checkJobAlerts(fetchOf([]));
  assert.equal(r.skipped, "offline");
  assert.equal(store.jobAlertsSeen.keys.length, 1);
  store.settings = { jobAlerts: true, jobFeeds: [{ url: "https://l1", name: "L1" }] };
  const stale = await bg.checkJobAlerts(fetchOf([aJob("a"), aJob("b")], { fetchedAt: Date.now() - 60000, errors: Array.from({ length: 50 }, (_, i) => `L${i}: offline`) }));
  assert.equal(stale.skipped, "offline");
  assert.equal(created().length, 0);
});

test("job alerts: one source failing still lets the check run", async () => {
  store.settings = { jobAlerts: true, jobFeeds: [{ url: "https://l1", name: "L1" }, { url: "https://l2", name: "L2" }] };
  await bg.checkJobAlerts(fetchOf([aJob("a")]));
  const r = await bg.checkJobAlerts(fetchOf([aJob("a"), aJob("b")], { fetchedAt: Date.now() - 60000, errors: ["L2: offline"] }));
  assert.equal(r.notified, 1);
});

test("job alerts: off clears what was seen, and on again starts quiet", async () => {
  await bg.checkJobAlerts(fetchOf([aJob("a")]));
  store.settings = { jobAlerts: false };
  assert.equal((await bg.checkJobAlerts(fetchOf([aJob("a"), aJob("b")]))).skipped, "off");
  assert.deepEqual(store.jobAlertsSeen.keys, []);
  store.settings = { jobAlerts: true };
  assert.equal((await bg.checkJobAlerts(fetchOf([aJob("a"), aJob("b")]))).seeded, true);
  assert.equal(created().length, 0);
});

test("job alerts: following a company or a list's new link doesn't flood", async () => {
  const listJob = (id) => aJob(id, { source: "list", company: "Other", src: "f:l1" });
  const coJob = (id) => aJob(id, { src: "co:greenhouse:acme" });
  await bg.checkJobAlerts(fetchOf([listJob("a")], { feedUrls: { "f:l1": "https://old" } }));
  await bg.checkJobAlerts(fetchOf([listJob("a"), coJob("b"), coJob("c"), coJob("d")], { feedUrls: { "f:l1": "https://old" } }));
  assert.equal(created().length, 0);
  await bg.checkJobAlerts(fetchOf([listJob("a"), listJob("x"), coJob("b"), coJob("c"), coJob("d")], { feedUrls: { "f:l1": "https://new" } }));
  assert.equal(created().length, 0);
  await bg.checkJobAlerts(fetchOf([listJob("a"), listJob("x"), coJob("b"), coJob("c"), coJob("d"), coJob("e")], { feedUrls: { "f:l1": "https://new" } }));
  assert.equal(created().length, 1);
  assert.equal(created()[0][2].title, "1 new job at a company you follow");
});

test("job alerts: the seen list stays out of the alerts state Matches rewrites", async () => {
  await bg.checkJobAlerts(fetchOf([aJob("a")]));
  assert.equal(store.jobAlerts.seen, undefined);
});

test("job alerts: one check at a time", async () => {
  await bg.checkJobAlerts(fetchOf([aJob("a")]));
  let calls = 0;
  const slow = async () => {
    calls++;
    await new Promise((r) => setTimeout(r, 30));
    return { jobs: [aJob("a"), aJob("b")], fetchedAt: Date.now(), errors: [] };
  };
  await Promise.all([bg.checkJobAlerts(slow), bg.checkJobAlerts(slow)]);
  assert.equal(calls, 1);
  assert.equal(created().length, 1);
});

test("job alerts: Turn off on the notification turns the setting off", async () => {
  await bg.checkJobAlerts(fetchOf([aJob("a")]));
  await notifyButton("jobAlerts", 1);
  assert.equal(store.settings.jobAlerts, false);
  assert.deepEqual(store.jobAlertsSeen.keys, []);
  assert.ok(notifyCalls.some((c) => c[0] === "clear" && c[1] === "jobAlerts"));
});

test("job alerts: clicking the notification opens Matches", async () => {
  await notifyClicked("jobAlerts");
  assert.ok([...tabs.values()].some((t) => t.url.endsWith("src/app/app.html#matches")));
});

const items = (...urls) => urls.map((url) => ({ url, status: "pending" }));

test("a web page gets the profile without the resume PDF, the CV, or saved answers; OpenApply's pages get it all", async () => {
  store.profile = { firstName: "Jo", email: "jo@example.com", resumePdf: { name: "r.pdf", base64: "QUJD" }, cv: { experience: [{ title: "x" }] }, answers: [{ question: "q", answer: "a" }] };
  const page = await send({ type: "getProfile" }, { tab: { id: 3 }, url: "https://boards.greenhouse.io/acme/jobs/1" });
  assert.equal(page.firstName, "Jo");
  assert.equal(page.email, "jo@example.com");
  assert.ok(!("resumePdf" in page) && !("cv" in page) && !("answers" in page));
  const panel = await send({ type: "getProfile" }, { url: "chrome-extension://x/src/sidepanel/sidepanel.html?tabId=3" });
  assert.equal(panel.resumePdf.base64, "QUJD");
  assert.equal(panel.cv.experience.length, 1);
  assert.equal(panel.answers.length, 1);
});

test("the resume's font is saved with a signature of the PDF and read back after a restart", async () => {
  const { resumeToPdf, bytesToBase64 } = await import("../src/lib/pdf.js");
  const { fontSignature } = await import("../src/lib/fonts.js");
  const times = bytesToBase64(resumeToPdf("Jo Doe\n## Experience\n- Did things", { font: "times" }));
  assert.equal(await bg.resumeFont({ resumePdf: { base64: times } }), "times");
  assert.deepEqual(store.resumeFont, { family: "times", sig: fontSignature(times) });
  // A worker that just started has no memory of it: the saved family is used, no detection.
  const courier = bytesToBase64(resumeToPdf("Jo Doe\n## Experience\n- Did other things", { font: "courier" }));
  store.resumeFont = { family: "times", sig: fontSignature(courier) };
  assert.equal(await bg.resumeFont({ resumePdf: { base64: courier } }), "times", "read from storage");
  // A different resume (no matching signature) is detected again.
  store.resumeFont = { family: "times", sig: "0:0" };
  const helv = bytesToBase64(resumeToPdf("Jo Doe\n## Experience\n- Third", { font: "helvetica" }));
  assert.equal(await bg.resumeFont({ resumePdf: { base64: helv } }), "helvetica");
  assert.equal(store.resumeFont.sig, fontSignature(helv));
  assert.equal(await bg.resumeFont({}), "helvetica", "no resume");
});

test("#11 removing a queue item keeps the current job pointer right", async () => {
  store.queue = { items: items("https://a.co/1", "https://a.co/2", "https://a.co/3"), running: false, currentIndex: -1, tabId: null };
  await send({ type: "queueStart" });
  await send({ type: "queueNext", skip: true }); // now on item 2
  let q = await send({ type: "getQueue" });
  assert.equal(q.items[q.currentIndex].url, "https://a.co/2");
  q = await send({ type: "queueRemove", url: "https://a.co/1" });
  assert.equal(q.items[q.currentIndex].url, "https://a.co/2", "still pointing at the running job");
  // Removing the running job moves on to the next one.
  q = await send({ type: "queueRemove", url: "https://a.co/2" });
  assert.equal(q.items[q.currentIndex].url, "https://a.co/3");
  assert.equal(q.items[q.currentIndex].status, "running");
});

test("#12 pause and resume picks the interrupted job back up; errors get retried", async () => {
  store.queue = { items: items("https://a.co/1", "https://a.co/2"), running: false, currentIndex: -1, tabId: null };
  await send({ type: "queueStart" });
  let q = await send({ type: "queueStop" });
  assert.equal(q.items[0].status, "running", "a paused job keeps its place");
  assert.equal(q.paused, true);
  chrome.tabs.sendMessage = async () => ({ ok: true });
  q = await send({ type: "queueResume" });
  assert.equal(q.items[q.currentIndex].url, "https://a.co/1");
  assert.equal(q.items[0].status, "running");

  store.queue = { items: [{ url: "https://a.co/9", status: "error", error: "boom" }], running: false, currentIndex: -1, tabId: null };
  q = await send({ type: "queueStart" });
  assert.equal(q.items[0].status, "running");
  assert.equal(q.items[0].error, undefined);
});

test("jobs already applied to stay out of the queue, and drop out of it", async () => {
  store.tracker = [
    { url: "https://a.co/1", title: "Data Intern", company: "Acme", status: "Applied" },
    { url: "https://a.co/saved", status: "Saved" },
  ];
  let q = await send({ type: "queueSet", items: [{ url: "https://a.co/1" }, { url: "https://acme.com/jobs/77", title: "Data Intern", company: "Acme" }, { url: "https://a.co/saved" }] });
  assert.deepEqual(q.items.map((i) => i.url), ["https://a.co/saved"]);
  assert.equal(q.alreadyApplied, 2);
  // Applied to after it was queued: taken out by the Autopilot page and when a run starts.
  store.queue = { items: items("https://a.co/1", "https://a.co/2", "https://a.co/3"), running: false, currentIndex: -1, tabId: null };
  q = await send({ type: "queuePrune" });
  assert.deepEqual(q.items.map((i) => i.url), ["https://a.co/2", "https://a.co/3"]);
  store.tracker.push({ url: "https://a.co/2", status: "Interviewing" });
  q = await send({ type: "queueStart" });
  assert.equal(q.items[q.currentIndex].url, "https://a.co/3", "the run opens the next job not applied to");
  // During a run, a later job applied to by hand is skipped when the run gets there.
  store.queue = { items: items("https://a.co/4", "https://a.co/5", "https://a.co/6"), running: false, currentIndex: -1, tabId: null };
  q = await send({ type: "queueStart" });
  store.tracker.push({ url: "https://a.co/5", status: "Applied" });
  q = await send({ type: "queueNext", skip: true });
  assert.equal(q.items[q.currentIndex].url, "https://a.co/6");
  assert.equal(q.items[0].status, "skipped", "the run's own results stay");
});

test("#13 a new run opens its own tab instead of hijacking the last run's tab", async () => {
  const old = await chrome.tabs.create({ url: "https://mail.example.com/" }); // the user's tab now
  store.queue = { items: items("https://a.co/1"), running: false, currentIndex: -1, tabId: old.id };
  const q = await send({ type: "queueStart" });
  assert.notEqual(q.tabId, old.id);
  assert.equal(tabs.get(old.id).url, "https://mail.example.com/");
  assert.equal(tabs.get(q.tabId).url, "https://a.co/1");
});

const fire = (id, info, tab) => [...updatedListeners].forEach((f) => f(id, info, tab));

test("#15 generic-site injection waits for the job page, not about:blank", async () => {
  allUrls = true;
  store.queue = { items: items("https://careers.example.com/job/1"), running: false, currentIndex: -1, tabId: null };
  const q = await send({ type: "queueStart" });
  await new Promise((r) => setTimeout(r, 10));
  fire(q.tabId, { status: "complete" }, { url: "about:blank" });
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(injected.length, 0, "not injected into about:blank");
  fire(q.tabId, { status: "complete" }, { url: "https://careers.example.com/job/1" });
  await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(injected, [q.tabId]);
});

test("#16 injection decision follows the manifest's content script matches", async () => {
  allUrls = true;
  for (const [url, expectInject] of [
    ["https://job-boards.eu.greenhouse.io/acme/jobs/1", false], // manifest scripts run there now
    ["https://app.greenhouse.io/some/page", true], // not matched by the manifest: inject
    ["https://acme.wd5.myworkdayjobs.com/External/job/1", false],
  ]) {
    injected.length = 0;
    store.queue = { items: items(url), running: false, currentIndex: -1, tabId: null };
    const q = await send({ type: "queueStart" });
    await new Promise((r) => setTimeout(r, 10));
    fire(q.tabId, { status: "complete" }, { url });
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(injected.length > 0, expectInject, url);
  }
});

const SETTINGS = { provider: "anthropic", keys: { anthropic: "k" }, models: { anthropic: "claude-sonnet-5-5" }, fastModels: { anthropic: "claude-haiku-4-5-20251001" } };
const reply = (text) => (globalThis.fetch = async () => ({ ok: true, status: 200, json: async () => ({ stop_reason: "end_turn", content: [{ type: "text", text }] }) }));

test("#29 fit score lists stay lists even when the model returns a string", async () => {
  store.settings = SETTINGS;
  store.profile = { resumeText: "Aydan\n## Skills\nPython" };
  reply(JSON.stringify({ score: 77, verdict: "Apply!", strengths: "Strong Python background", gaps: ["No Docker", "", "x", "y"] }));
  const m = await send({ type: "matchScore", url: "https://a.co/job/1", job: { title: "Intern", description: "Python" } });
  assert.deepEqual(m.strengths, ["Strong Python background"]);
  assert.deepEqual(m.gaps, ["No Docker", "x", "y"]);
  assert.equal(m.verdict, undefined);
  assert.equal(m.score, 77);
});

test("#30 the key test fails on an empty answer", async () => {
  store.settings = SETTINGS;
  reply("");
  await assert.rejects(send({ type: "testKey" }), /empty answer/);
  reply("ok");
  assert.equal((await send({ type: "testKey" })).reply, "ok");
});

test("the key test checks the provider the key was typed for, not the one picked since", async () => {
  // The Anthropic key was typed, then OpenAI's tile clicked: settings now say OpenAI, which has no key.
  store.settings = { ...SETTINGS, provider: "openai", keys: { anthropic: "k", openai: "" }, models: { ...SETTINGS.models, openai: "gpt-6.2-sol" } };
  const asked = [];
  globalThis.fetch = async (url, init) => (asked.push([url, init.headers?.["x-api-key"]]), { ok: true, status: 200, json: async () => ({ stop_reason: "end_turn", content: [{ type: "text", text: "ok" }] }) });
  assert.equal((await send({ type: "testKey", provider: "anthropic" }, extSender)).reply, "ok");
  assert.match(asked[0][0], /anthropic\.com/, "Anthropic was asked, with its own key");
  assert.equal(asked[0][1], "k");
  await assert.rejects(send({ type: "testKey" }, extSender), /Add a key first/, "with no provider named, the picked one (OpenAI, no key)");
  await assert.rejects(send({ type: "testKey", provider: "nope" }, extSender), /Unknown AI provider/);
});

test("#39 only real web links get into the queue", async () => {
  store.queue = { items: [], running: false, currentIndex: -1, tabId: null };
  const q = await send({ type: "queueSet", urls: ["https://", "javascript:alert(1)", "http://localhost", "https://jobs.lever.co/acme/1"], items: [{ url: "notaurl" }] });
  assert.deepEqual(q.items.map((i) => i.url), ["https://jobs.lever.co/acme/1"]);
});

test("#45 marking a job Applied from any UI records when", async () => {
  store.tracker = [{ url: "https://a.co/1", status: "Saved", createdAt: 1 }];
  let t = await send({ type: "track", app: { url: "https://a.co/1", status: "Applied" } });
  const first = t[0].appliedAt;
  assert.ok(first > 0);
  t = await send({ type: "track", app: { url: "https://a.co/1", status: "Applied" } });
  assert.equal(t[0].appliedAt, first, "an existing date is kept");
});

test("two answers saved at once both survive", async () => {
  const get = chrome.storage.local.get;
  const set = chrome.storage.local.set;
  const tick = () => new Promise((r) => setTimeout(r, 5));
  // Slow storage, so the two saves overlap the way they do in Chrome.
  chrome.storage.local.get = async (k) => (await tick(), get(k));
  chrome.storage.local.set = async (o) => (await tick(), set(o));
  try {
    await Promise.all([
      send({ type: "rememberAnswers", answers: [{ q: "Are you open to relocating to Austin?", a: "Yes" }] }),
      send({ type: "rememberAnswers", answers: [{ q: "Do you have experience with Kubernetes?", a: "No" }] }),
    ]);
  } finally {
    chrome.storage.local.get = get;
    chrome.storage.local.set = set;
  }
  const qs = store.profile.answers.map((x) => x.q);
  assert.ok(qs.includes("Are you open to relocating to Austin?"));
  assert.ok(qs.includes("Do you have experience with Kubernetes?"));
});

test("a queue job waiting on sign-in says so and keeps running", async () => {
  store.queue = { items: items("https://a.myworkdayjobs.com/job/1"), running: false, currentIndex: -1, tabId: null };
  const q = await send({ type: "queueStart" });
  const sender = { tab: { id: q.tabId }, url: "https://a.myworkdayjobs.com/job/1" };
  await send({ type: "queueNote", note: "Waiting for you to sign in" }, sender);
  let item = (await send({ type: "getQueue" })).items[0];
  assert.equal(item.status, "running", "still running, so it resumes after sign-in");
  assert.equal(item.note, "Waiting for you to sign in");
  await send({ type: "queueNote", note: "Ignored" }, { tab: { id: 999 } });
  assert.equal((await send({ type: "getQueue" })).items[0].note, "Waiting for you to sign in", "other tabs can't set it");
  await send({ type: "filled", url: "https://a.myworkdayjobs.com/job/1", job: {}, summary: { missing: [] } }, sender);
  item = (await send({ type: "getQueue" })).items[0];
  assert.equal(item.note, undefined, "cleared once the form is filled");
});

test("a tab opened with the dashboard's Apply autofills (never as a queue run) until it's filled", async () => {
  const tab = await chrome.tabs.create({ url: "about:blank" });
  const url = "https://jobs.lever.co/acme/123";
  const sender = { tab: { id: tab.id }, frameId: 0 };
  assert.equal((await send({ type: "contentReady", url }, sender)).autoRun, false, "not marked yet");
  await send({ type: "applyTab", tabId: tab.id, url });
  assert.equal(tabs.get(tab.id).url, url, "sent to the job after marking");
  assert.equal((await send({ type: "contentReady", url }, sender)).autoRun, "apply", "posting page fills in apply mode");
  assert.equal((await send({ type: "contentReady", url: url + "/apply" }, sender)).autoRun, "apply", "still on after going to the form");
  assert.equal((await send({ type: "contentReady", url }, { tab: { id: 999 } })).autoRun, false, "other tabs don't fill");
  await send({ type: "filled", url: url + "/apply", job: {}, summary: { missing: [] } }, sender);
  assert.equal((await send({ type: "contentReady", url }, sender)).autoRun, false, "done once filled");
  await assert.rejects(send({ type: "applyTab", tabId: tab.id, url: "javascript:alert(1)" }), /doesn't look right/);
});

test("the side panel can ask whether a job was already applied to", async () => {
  await send({ type: "track", app: { url: "https://jobs.lever.co/acme/123", title: "SWE", company: "Acme", status: "Applied" } });
  const app = await send({ type: "trackedJob", url: "https://jobs.lever.co/acme/123/apply" });
  assert.equal(app?.status, "Applied", "matched through the /apply form URL");
  assert.equal(await send({ type: "trackedJob", url: "https://jobs.lever.co/acme/999" }), null);
});

test("leaving a job site closes that tab's panel, even after the worker restarted", async () => {
  const fire = async (tabId, info) => {
    for (const f of bootUpdated) await f(tabId, info, { id: tabId, url: info.url });
  };
  session = {}; // a fresh worker remembers nothing; the tab's state comes from session storage
  await fire(7, { url: "https://jobs.lever.co/acme/123" });
  panelCalls.length = 0;
  await fire(7, { url: "https://jobs.lever.co/acme/123/apply" });
  assert.equal(panelCalls.filter((o) => o.enabled === false).length, 0, "moving around the job site keeps it open");
  await fire(7, { url: "https://news.example.com/" });
  assert.deepEqual(panelCalls.find((o) => o.enabled === false), { tabId: 7, enabled: false }, "closed on leaving");
  await new Promise((r) => setTimeout(r, 0));
  assert.ok(panelCalls.some((o) => o.tabId === 7 && o.enabled === true), "turned back on so the icon still opens it");

  // An Apply run isn't cut off when the posting redirects to the company's own site.
  panelCalls.length = 0;
  await fire(8, { url: "https://jobs.lever.co/acme/9" });
  await send({ type: "applyTab", tabId: 8, url: "https://jobs.lever.co/acme/9" }).catch(() => {});
  await fire(8, { url: "https://careers.acme.com/jobs/9" });
  assert.equal(panelCalls.filter((o) => o.enabled === false).length, 0, "Apply tab keeps its panel");
});

// ---------- Inbox check wiring ----------
const feedXml = '<feed><title>Gmail - Inbox for me@x.com</title></feed>';
const fetchCalls = [];
function stubGmail() {
  fetchCalls.length = 0;
  globalThis.fetch = async (url) => {
    fetchCalls.push(url);
    return { ok: true, status: 200, text: async () => feedXml };
  };
}

test("inboxSetEnabled creates and clears the alarm", async () => {
  stubGmail();
  mailAccess = true;
  const s = await send({ type: "inboxSetEnabled", enabled: true, account: { index: 0, address: "me@x.com" } });
  assert.equal(s.inboxCheck, true);
  assert.deepEqual(s.inboxAccount, { index: 0, address: "me@x.com" });
  assert.deepEqual(alarmCalls[0], ["create", "inboxCheck", { periodInMinutes: 60 }]);
  assert.ok(fetchCalls.some((u) => u.includes("/feed/atom")), "ran a check");
  const off = await send({ type: "inboxSetEnabled", enabled: false });
  assert.equal(off.inboxCheck, false);
  assert.deepEqual(alarmCalls.at(-1), ["clear", "inboxCheck"]);
});

test("without the Gmail permission nothing is fetched and the check says why", async () => {
  stubGmail();
  store.settings = { inboxCheck: true, inboxAccount: { index: 0, address: "me@x.com" } };
  const r = await send({ type: "inboxCheckNow" });
  assert.equal(fetchCalls.length, 0);
  assert.equal(r.ok, false);
  assert.equal(r.error, "Allow Gmail access in Settings.");
  assert.equal((await send({ type: "inboxState" })).lastCheck.error, "Allow Gmail access in Settings.");
  await alarmListener({ name: "inboxCheck" });
  assert.equal(fetchCalls.length, 0, "the alarm respects it too");
  await assert.rejects(send({ type: "inboxAccounts" }), /Allow Gmail access first\./);
});

test("a stage the user sets clears the AI flag", async () => {
  const url = "https://a.co/job/1";
  const checks = [{ prevStatus: "Applied", at: 1 }];
  store.tracker = [{ url, title: "T", company: "C", status: "Interviewing", aiChecks: checks }];
  let t = await send({ type: "track", app: { url, notes: "hi" } });
  assert.deepEqual(t[0].aiChecks, checks, "notes only keeps the flag");
  t = await send({ type: "track", app: { url, status: "Interviewing" } });
  assert.deepEqual(t[0].aiChecks, checks, "same status keeps the flag");
  t = await send({ type: "track", app: { url, status: "Offer" } });
  assert.deepEqual(t[0].aiChecks, []);
});

test("inboxUndo restores the previous stage", async () => {
  const url = "https://a.co/job/2";
  store.tracker = [{ url, title: "T", company: "C", status: "Rejected", aiChecks: [{ prevStatus: "Applied", at: 1 }] }];
  const t = await send({ type: "inboxUndo", url });
  assert.equal(t[0].status, "Applied");
  assert.deepEqual(t[0].aiChecks, []);
  await assert.rejects(send({ type: "inboxUndo", url }), /Nothing to undo\./);
});

test("undoing an AI move leaves no phantom stage in the path or the stats", async () => {
  const { jobPath, pipelineStats } = await import("../src/lib/tracker.js");
  const url = "https://a.co/job/3";
  const now = Date.now();
  store.tracker = [{
    url, title: "T", company: "C", status: "Interviewing", appliedAt: now - 1000,
    history: [{ status: "Applied", at: now - 1000 }, { status: "Interviewing", at: now - 500, ai: true }],
    aiChecks: [{ prevStatus: "Applied", status: "Interviewing", at: now - 500 }],
  }];
  const [app] = await send({ type: "inboxUndo", url });
  assert.equal(app.status, "Applied");
  assert.equal(app.history[1].undone, true);
  assert.ok(!jobPath(app).includes("Interviewing"));
  assert.equal(pipelineStats([app]).interviews, 0);
});

test("inboxSetEnabled keeps the setting and records a failed check", async () => {
  stubGmail();
  mailAccess = true;
  const create = chrome.alarms.create;
  chrome.alarms.create = async () => {
    throw new Error("alarms broke");
  };
  try {
    const s = await send({ type: "inboxSetEnabled", enabled: true, account: { index: 0, address: "me@x.com" } });
    assert.equal(s.inboxCheck, true);
    assert.equal(store.settings.inboxCheck, true);
    const { lastCheck } = await send({ type: "inboxState" });
    assert.equal(lastCheck.ok, false);
    assert.match(lastCheck.error, /alarms broke/);
  } finally {
    chrome.alarms.create = create;
  }
});

test("a submit that changes the stage clears the AI flag; a fill that doesn't keeps it", async () => {
  const url = "https://a.co/job/4";
  const checks = [{ prevStatus: "Saved", status: "Screen", at: 1 }];
  store.tracker = [{ url, title: "T", company: "C", status: "Screen", aiChecks: checks }];
  await send({ type: "filled", url, job: { title: "T", company: "C" }, summary: {} });
  assert.deepEqual(store.tracker[0].aiChecks, checks);
  await send({ type: "submitted", url, job: { title: "T", company: "C" } });
  assert.equal(store.tracker[0].status, "Applied");
  assert.deepEqual(store.tracker[0].aiChecks, []);
});

test("inboxSeen stamps seenAt", async () => {
  const st = await send({ type: "inboxSeen" });
  assert.ok(st.seenAt > 0);
});

test("a resume tailored before the font was known is redrawn in the uploaded resume's font", async () => {
  const georgia = Buffer.from("%PDF-1.7\n1 0 obj\n<< /Type /Font /BaseFont /ABCDEF+Georgia >>\nendobj\n", "latin1").toString("base64");
  const url = "https://boards.greenhouse.io/acme/jobs/1";
  // Tailored by an older version: Helvetica, and no tailoredFont saved.
  store.profile = { firstName: "Jane", lastName: "Doe" };
  await send({ type: "saveArtifacts", url, patch: { tailoredText: "Jane Doe\n## Experience\n- Built things" } });
  const key = Object.keys(store).find((k) => k.startsWith("job:"));
  delete store[key].tailoredFont;
  assert.match(Buffer.from(store[key].tailoredPdf, "base64").toString("latin1"), /\/BaseFont \/Helvetica/);
  // The uploaded resume is the profile's resume document (the view's resumePdf).
  store.documents = [{ id: "d-jane", kind: "resume", name: "Jane", base64: georgia, isDefault: true }];
  const file = await send({ type: "getResumeFile", url });
  assert.match(Buffer.from(file.base64, "base64").toString("latin1"), /\/BaseFont \/Times-Roman/);
  assert.equal((await send({ type: "getArtifacts", url })).tailoredFont, "times");
});

test("a tailored resume whose name the PDF font can't draw isn't uploaded; the user's own PDF goes, with a note", async () => {
  const url = "https://boards.greenhouse.io/acme/jobs/2";
  const own = Buffer.from("%PDF-1.7 own").toString("base64");
  store.profile = { firstName: "Иван", lastName: "Петров", resumePdf: { name: "Ivan", base64: own } };
  await send({ type: "saveArtifacts", url, patch: { tailoredText: "Иван Петров\n## Experience\n- Built things" } });
  const file = await send({ type: "getResumeFile", url });
  assert.equal(file.base64, own);
  assert.equal(file.tailored, false);
  assert.match(file.note, /can't show/);
  // A Latin name with a few such characters further down still gets the tailored one.
  store.profile = { firstName: "Ivan", lastName: "Petrov", resumePdf: { name: "Ivan", base64: own } };
  await send({ type: "saveArtifacts", url, patch: { tailoredText: "Ivan Petrov\n## Skills\n- Рус (3 letters)" } });
  const tailored = await send({ type: "getResumeFile", url });
  assert.equal(tailored.tailored, true);
  assert.equal(tailored.note, undefined);
});

test("a refused key is noted for the reminders and cleared by the next AI call that works", async () => {
  store.settings = SETTINGS;
  globalThis.fetch = async () => ({ ok: false, status: 401, json: async () => ({ error: { message: "invalid x-api-key" } }) });
  await assert.rejects(send({ type: "testKey" }), /401/);
  await new Promise((r) => setTimeout(r, 10));
  assert.match(store.guide.keyError.message, /401/);
  reply("ok");
  await send({ type: "testKey" });
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(store.guide.keyError, null);
});

test("the first tailor, cover letter, and queue start are noted as tried", async () => {
  store.settings = SETTINGS;
  store.profile = { firstName: "Jane", lastName: "Doe", resumeText: "Jane Doe\n## Experience\n- Built things" };
  reply("Jane Doe\n## Experience\n- Built things");
  await send({ type: "tailor", url: "https://boards.greenhouse.io/acme/jobs/2", job: { title: "Engineer", company: "Acme" } });
  await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(store.guide.used, { tailor: true });
});

test("features used before the walkthrough existed count as tried", async () => {
  const { backfillGuideUsage } = await import("../src/background.js");
  store["job:boards.greenhouse.io/acme/jobs/9"] = { tailoredText: "x" };
  store.queue = { items: [{ url: "https://jobs.lever.co/a/1", status: "applied" }], running: false, currentIndex: -1, tabId: null };
  store.guide = { tour: "done", used: { coverLetter: false }, dismissed: {} };
  await backfillGuideUsage();
  assert.deepEqual(store.guide.used, { coverLetter: false, tailor: true, autopilot: true });
});

// ---------- Autopilot runs and submit tracking (bug-hunt round 2) ----------
test("a run moving on to the next step stays running, so a page load between steps resumes it", async () => {
  store.queue = { items: items("https://a.myworkdayjobs.com/job/1"), running: false, currentIndex: -1, tabId: null };
  const q = await send({ type: "queueStart" });
  const url = "https://a.myworkdayjobs.com/job/1/apply";
  const sender = { tab: { id: q.tabId }, url };
  await send({ type: "filled", url, job: {}, summary: { missing: [] }, continuing: true }, sender);
  assert.equal((await send({ type: "getQueue" })).items[0].status, "running");
  assert.equal((await send({ type: "contentReady", url }, sender)).autoRun, true, "the next page still auto-runs");
  assert.equal(await send({ type: "queueRun" }, sender), true);
  await send({ type: "filled", url, job: {}, summary: { missing: ["Phone"] } }, sender);
  assert.equal((await send({ type: "getQueue" })).items[0].status, "review", "a stop waits for the user");
  assert.equal(await send({ type: "queueRun" }, sender), true, "Continue in the panel resumes the run");
  assert.equal(await send({ type: "queueRun" }, { tab: { id: 999 } }), false, "other tabs aren't the run");
});

test("a submit confirmed on the company's own site still lands in the tracker", async () => {
  const fire = async (tabId, url) => {
    for (const f of bootUpdated) await f(tabId, { url }, { id: tabId, url });
  };
  const url = "https://boards.greenhouse.io/embed/job_app?for=acme&token=5";
  await send({ type: "submitPending", url, job: { title: "SWE", company: "Acme" } }, { tab: { id: 4 } });
  await fire(4, "https://acme.com/careers?search=swe");
  assert.equal((await send({ type: "getTracker" })).length, 0, "an ordinary page isn't a confirmation");
  await fire(4, "https://acme.com/careers/thank-you");
  const [app] = await send({ type: "getTracker" });
  assert.equal(app?.status, "Applied");
  assert.equal(app.title, "SWE");
  assert.equal(session.pendingSubmits?.[4], undefined, "counted once");

  await fire(5, "https://acme.com/thank-you");
  assert.equal((await send({ type: "getTracker" })).length, 1, "no submit in that tab: nothing recorded");
});

test("a tailored resume made from an older profile is flagged stale", async () => {
  const url = "https://jobs.lever.co/acme/1";
  store.profile = { resumeText: "Aydan\n## Skills\nPython" };
  await send({ type: "saveArtifacts", url, patch: { tailoredText: "Aydan\n## Skills\nPython" } });
  assert.equal((await send({ type: "getArtifacts", url })).tailoredStale, undefined);
  store.profile = { resumeText: "Aydan\n## Skills\nPython, Rust" };
  const art = await send({ type: "getArtifacts", url });
  assert.equal(art.tailoredStale, true, "a skill was added since");
  assert.equal(art.tailoredEdited, true, "hand edits are flagged, so autofill never re-tailors over them");
});

test("thank-you addresses: whole path parts and query flags only", () => {
  for (const u of [
    "https://acme.com/careers/thank-you",
    "https://acme.com/thanks",
    "https://acme.com/careers/application-received",
    "https://acme.com/jobs/confirmation",
    "https://acme.com/apply?submitted=true",
    "https://acme.com/apply?status=success",
    "https://acme.com/careers/thank-you-for-applying.html",
  ]) assert.ok(bg.isThanksUrl(u), u);
  for (const u of [
    "https://acme.com/customer-success",
    "https://acme.com/confirm-email-settings",
    "https://acme.com/careers?search=swe",
    "https://acme.com/thanksgiving-sale",
    "https://acme.com/apply?submitted=false",
    "https://acme.com/blog/success-stories",
  ]) assert.ok(!bg.isThanksUrl(u), u);
});

test("a submit that didn't go through is forgotten once the tab goes to another site", async () => {
  const fire = async (tabId, url) => {
    for (const f of bootUpdated) await f(tabId, { url }, { id: tabId, url });
  };
  const url = "https://boards.greenhouse.io/embed/job_app?for=acme&token=5";
  const sender = { tab: { id: 6, url: "https://www.acme.com/careers/swe" } };
  await send({ type: "submitPending", url, job: { title: "SWE", company: "Acme" } }, sender);
  await fire(6, "https://acme.com/careers/swe?step=2");
  assert.ok(session.pendingSubmits?.[6], "same site: its thank-you page may still follow");
  await fire(6, "https://news.example.com/today");
  assert.equal(session.pendingSubmits?.[6], undefined, "another site without a confirmation ends it");
  await fire(6, "https://other.com/thank-you");
  assert.equal((await send({ type: "getTracker" })).length, 0, "a later thank-you page doesn't count");

  await send({ type: "submitPending", url, job: { title: "SWE" } }, sender);
  session.pendingSubmits[6].t -= 4 * 60 * 1000;
  await fire(6, "https://acme.com/thank-you");
  assert.equal((await send({ type: "getTracker" })).length, 0, "too long after the click");
});

test("Workday jobs take their title, company, and description from Workday's job endpoint", async () => {
  const calls = [];
  globalThis.fetch = async (u) => {
    calls.push(String(u));
    return {
      ok: true,
      json: async () => ({
        jobPostingInfo: { title: "Software Engineer", location: "Bellevue, WA", jobDescription: "<p>Build things.</p><ul><li>Go</li></ul>" },
        hiringOrganization: { name: "T-Mobile USA, Inc." },
      }),
    };
  };
  const url = "https://tmobile.wd1.myworkdayjobs.com/en-US/External/job/Bellevue/Software-Engineer_R1/apply/applyManually";
  const posting = "https://tmobile.wd1.myworkdayjobs.com/External/job/Bellevue/Software-Engineer_R1";
  // As saved from an application step before this fix: the careers banner as the title, everywhere.
  store.tracker = [{ url: posting, title: "T-MOBILE CAREERS", company: "tmobile", status: "Applied", history: [] }, { url: "https://jobs.lever.co/x/1", title: "Other", status: "Saved" }];
  store.queue = { items: [{ url, title: "T-MOBILE CAREERS", company: "tmobile", status: "applied" }], running: false, currentIndex: -1, tabId: null };
  await send({ type: "saveJob", url, job: { title: "T-MOBILE CAREERS", company: "tmobile" } });
  const [row, other] = await send({ type: "getTracker" });
  assert.deepEqual([row.title, row.company, row.status], ["Software Engineer", "T-Mobile", "Applied"], "the tracker row is repaired, stage untouched");
  assert.equal(other.title, "Other");
  assert.equal(store.queue.items[0].title, "Software Engineer", "and the Autopilot item");
  assert.equal((await send({ type: "getTracker" })).length, 2, "no row added");
  const job = await send({ type: "getJob", url });
  assert.equal(job.title, "Software Engineer");
  assert.equal(job.company, "T-Mobile");
  assert.match(job.description, /Build things\.\n+- Go/);
  assert.equal(calls[0], "https://tmobile.wd1.myworkdayjobs.com/wday/cxs/tmobile/External/job/Bellevue/Software-Engineer_R1", "the apply steps are stripped");
  await send({ type: "saveJob", url, job: { title: "T-MOBILE CAREERS" } });
  assert.equal((await send({ type: "getJob", url })).title, "Software Engineer", "a later page's banner doesn't replace it");
  assert.equal(calls.length, 1, "fetched once per job");
});

test("a new phone number updates the tailored resume without re-tailoring it", async () => {
  const url = "https://jobs.lever.co/acme/2";
  store.profile = { resumeText: "Aydan\na@b.co | 555-0100\n## Skills\nPython" };
  const { resumeBodyHash } = await import("../src/lib/fit.js");
  // As tailor() saves it.
  store["job:jobs.lever.co/acme/2"] = { tailoredText: "Aydan\na@b.co | 555-0100\n## Skills\nPython", tailoredFrom: "x", tailoredBody: resumeBodyHash(store.profile), tailoredEdited: false };
  store.profile = { resumeText: "Aydan\na@b.co | 555-0199\n## Skills\nPython" };
  const art = await send({ type: "getArtifacts", url });
  assert.equal(art.tailoredStale, undefined, "only the contact line changed");
  assert.match(art.tailoredText, /555-0199/);
  assert.ok(art.tailoredPdf, "with a new PDF");
  store.profile = { resumeText: "Aydan\na@b.co | 555-0199\n## Skills\nPython, Rust" };
  assert.equal((await send({ type: "getArtifacts", url })).tailoredStale, true, "a new skill still re-tailors");
});

// ---------- Outreach ----------
test("outreach: find people for an untracked job saves it, keeps only cited people, guesses emails", async () => {
  store.settings = SETTINGS;
  store.profile = { firstName: "Ay", school: "UC Berkeley", resumeText: "Ay\n## Skills\nPython" };
  const bodies = [];
  globalThis.fetch = async (_u, init) => {
    bodies.push(JSON.parse(init.body));
    return { ok: true, status: 200, json: async () => ({ stop_reason: "end_turn", content: [{ type: "text", text: JSON.stringify({
      people: [
        { name: "Priya Shah", title: "Recruiter", kind: "recruiter", source: "https://acme.com/team", sourceNote: "Leads campus hiring." },
        { name: "Ghost Person", title: "Manager", kind: "hiring-manager" },
      ],
      emailPattern: "first.last",
    }) }] }) };
  };
  const url = "https://jobs.lever.co/acme/9";
  const app = await send({ type: "outreachFind", url, job: { title: "ML Intern", company: "Acme", description: "Build models" } });
  assert.ok(bodies[0].tools?.[0]?.type.startsWith("web_search"), "searched the web");
  assert.equal(app.status, "Saved", "the job is tracked now");
  assert.deepEqual(app.contacts.map((c) => [c.name, c.status, c.emailGuessed]), [["Priya Shah", "Found", true]]);
  assert.match(app.contacts[0].email, /^priya\.shah@/);
  const again = await send({ type: "outreachFind", url, job: { title: "ML Intern", company: "Acme" } });
  assert.equal(again.contacts.length, 1, "a second search doesn't add the same person twice");
});

test("outreach: stages, drafts, and the job left alone", async () => {
  store.settings = SETTINGS;
  store.profile = { firstName: "Ay", resumeText: "Ay\n## Skills\nPython" };
  const url = "https://jobs.lever.co/acme/10";
  store.tracker = [{ url, title: "ML Intern", company: "Acme", status: "Applied", aiChecks: [{ at: 1 }], history: [], contacts: [
    { id: "c1", name: "Priya Shah", title: "Recruiter", kind: "recruiter", source: "https://acme.com/team", sourceNote: "x", email: "priya@acme.com", emailGuessed: true, status: "Found", history: [{ status: "Found", at: 1 }] },
  ] }];
  reply(JSON.stringify({ subject: "Hi Priya", body: "Hello!" }));
  let app = await send({ type: "outreachDraft", url, contactId: "c1" });
  assert.deepEqual(app.contacts[0].draft, { subject: "Hi Priya", body: "Hello!" });
  app = await send({ type: "outreachUpdate", url, contactId: "c1", action: "emailed" });
  app = await send({ type: "outreachUpdate", url, contactId: "c1", action: "followedUp" });
  assert.deepEqual(app.contacts[0].history.map((h) => h.status), ["Found", "Emailed", "Followed up"]);
  assert.equal(app.status, "Applied", "contact changes never move the job");
  assert.deepEqual(app.aiChecks, [{ at: 1 }], "or touch its Checked by AI record");
  app = await send({ type: "outreachUpdate", url, contactId: "c1", action: "edit", patch: { email: "p.shah@acme.com", draft: { subject: "S", body: "B" } } });
  assert.deepEqual([app.contacts[0].email, app.contacts[0].emailGuessed, app.contacts[0].draft.body], ["p.shah@acme.com", false, "B"], "an address the user typed isn't a guess");
  app = await send({ type: "outreachUpdate", url, contactId: "c1", action: "delete" });
  assert.deepEqual(app.contacts, []);
});

test("outreach: adding someone needs a tracked job", async () => {
  store.settings = SETTINGS;
  store.tracker = [];
  await assert.rejects(send({ type: "outreachAdd", url: "https://jobs.lever.co/acme/11", name: "Priya Shah" }), /Pick one of your tracked jobs/);
});

test("final #4: Add someone keeps the person on the user's profile link when the search cites nothing usable", async () => {
  store.settings = SETTINGS;
  const url = "https://jobs.lever.co/acme/12";
  store.tracker = [{ url, title: "ML Intern", company: "Acme", status: "Applied", history: [] }];
  reply(JSON.stringify({ people: [{ name: "Dan Ortiz", title: "Engineering Manager", kind: "hiring-manager", source: "" }] }));
  const app = await send({ type: "outreachAdd", url, name: "Dan Ortiz", profileUrl: "https://www.linkedin.com/in/danortiz" });
  assert.deepEqual(app.contacts.map((c) => [c.name, c.title, c.source]), [["Dan Ortiz", "Engineering Manager", "https://www.linkedin.com/in/danortiz"]]);
});

test("final #11: an 'alum' label without a school on the profile is dropped", async () => {
  store.settings = SETTINGS;
  store.profile = { firstName: "Ay", resumeText: "x" }; // no school
  const url = "https://jobs.lever.co/acme/13";
  store.tracker = [{ url, title: "ML Intern", company: "Acme", status: "Applied", history: [] }];
  reply(JSON.stringify({ people: [{ name: "Maya Chen", title: "ML Engineer", kind: "alum", source: "https://acme.example/maya" }] }));
  const app = await send({ type: "outreachFind", url, job: { title: "ML Intern", company: "Acme" } });
  assert.equal(app.contacts[0].kind, "other");
});

// ---------- Tailoring modes and the cover letter format ----------
const structured = () => {
  const p = {
    firstName: "Ann", lastName: "Lee", email: "ann@example.com", phone: "555-0100",
    education: [{ school: "UC Berkeley", degree: "B.A.", major: "Data Science", start: "2024", end: "2028", bullets: [] }],
    experience: [
      { title: "ML Intern", company: "IPick", start: "2025", end: "Present", bullets: ["Built a ranking model", "Wrote data pipelines"] },
      { title: "Tutor", company: "Kumon", start: "2023", end: "2024", bullets: ["Taught math"] },
    ],
    projects: [], skills: [{ label: "", items: ["Python"] }], other: [],
  };
  return p;
};
const withResumeText = async (p) => ({ ...p, resumeText: (await import("../src/lib/resume.js")).profileToResumeText(p) });
const captureReply = (text) => {
  const prompts = [];
  globalThis.fetch = async (_u, init) => {
    const content = JSON.parse(init.body).messages[0].content;
    // The candidate block and the rest are separate text parts (the first one is cached).
    prompts.push(Array.isArray(content) ? content.filter((b) => b.type === "text").map((b) => b.text).join("\n\n") : content);
    return { ok: true, status: 200, json: async () => ({ stop_reason: "end_turn", content: [{ type: "text", text }] }) };
  };
  return prompts;
};

test("tailoring keeps the resume's structure: only the bullets of an entry change", async () => {
  store.settings = SETTINGS;
  store.profile = await withResumeText(structured());
  const prompts = captureReply(JSON.stringify({ entries: [{ id: "exp:0", bullets: ["Built a ranking model in PyTorch", "Wrote Python data pipelines"] }], notes: ["matched PyTorch"] }));
  const art = await send({ type: "tailor", url: "https://jobs.lever.co/acme/t1", job: { title: "ML Intern", company: "Acme", description: "PyTorch" } });
  assert.match(prompts[0], /Rewrite the bullets/);
  assert.equal(art.tailoredMode, "resume");
  assert.match(art.tailoredText, /- Built a ranking model in PyTorch/);
  assert.match(art.tailoredText, /### Tutor \| Kumon/, "every entry stays");
  assert.match(art.tailoredText, /- Taught math/);
  assert.deepEqual(art.tailoredNotes, "- matched PyTorch");
});

test("with the CV setting on, the resume is built from the CV; off or no CV, it isn't", async () => {
  const p = await withResumeText(structured());
  p.cv = { ...structured(), experience: [...structured().experience, { title: "Research Assistant", company: "Berkeley Lab", start: "2025", end: "2025", bullets: ["Trained vision models"] }] };
  store.profile = p;
  store.settings = { ...SETTINGS, tailorFromCv: true };
  const prompts = captureReply(JSON.stringify({ ranked: [{ id: "exp:2", bullets: ["Trained vision models"] }, { id: "exp:0", bullets: ["Built a ranking model"] }], skills: ["Python"], notes: [] }));
  const url = "https://jobs.lever.co/acme/t2";
  const art = await send({ type: "tailor", url, job: { title: "ML Intern", company: "Acme", description: "vision" } });
  assert.match(prompts[0], /full CV/);
  assert.equal(art.tailoredMode, "cv");
  assert.match(art.tailoredText, /### Research Assistant \| Berkeley Lab/);
  assert.ok(art.tailoredText.indexOf("Research Assistant") < art.tailoredText.indexOf("ML Intern"), "strongest first");
  // Stale when the CV changes, or the setting is turned off.
  assert.equal((await send({ type: "getArtifacts", url })).tailoredStale, undefined);
  // Each old-shape profile below is read the way an update reads one: migrated afresh (profiles.js).
  store.profile = { ...p, cv: { ...p.cv, skills: [{ label: "", items: ["Python", "Rust"] }] } };
  delete store.profiles;
  assert.equal((await send({ type: "getArtifacts", url })).tailoredStale, true, "the CV changed");
  store.profile = p;
  delete store.profiles;
  store.settings = SETTINGS;
  assert.equal((await send({ type: "getArtifacts", url })).tailoredStale, true, "the setting changed");
  // Setting on but no CV: the resume's own structure. The CV is the whole history now, so "no CV" is
  // a history with no experience, projects, or other entries.
  store.settings = { ...SETTINGS, tailorFromCv: true };
  store.profile = await withResumeText({ ...structured(), experience: [] });
  delete store.profiles;
  captureReply(JSON.stringify({ entries: [], notes: [] }));
  assert.equal((await send({ type: "tailor", url: "https://jobs.lever.co/acme/t3", job: { title: "X", company: "Acme" } })).tailoredMode, "resume");
});

test("a resume that's only pasted text keeps the old whole-text tailoring", async () => {
  store.settings = SETTINGS;
  store.profile = { firstName: "Jane", resumeText: "Jane Doe\n## Experience\n- Built things" };
  const prompts = captureReply("Jane Doe\n## Experience\n- Built many things");
  const art = await send({ type: "tailor", url: "https://jobs.lever.co/acme/t4", job: { title: "E", company: "Acme" } });
  assert.match(prompts[0], /Tailor the candidate/);
  assert.match(art.tailoredText, /Built many things/);
});

test("cover letters: the resume's header, a salutation, and Best with the name", async () => {
  store.settings = SETTINGS;
  store.profile = await withResumeText(structured());
  const url = "https://jobs.lever.co/acme/c1";
  store.tracker = [{ url, title: "ML Intern", company: "Acme", status: "Saved", history: [], contacts: [{ id: "x", name: "Jordan Lee", kind: "hiring-manager", status: "Found" }] }];
  captureReply(JSON.stringify({ salutationName: "", paragraphs: ["Opening.", "Proof.", "Closing."], bullets: ["Cut time 40%"] }));
  const art = await send({ type: "coverLetter", url, job: { title: "ML Intern", company: "Acme" } });
  assert.ok(art.coverLetter.startsWith("Ann Lee\nann@example.com | 555-0100"), art.coverLetter.slice(0, 60));
  assert.match(art.coverLetter, /\n\nDear Jordan Lee,\n\nOpening\./);
  assert.match(art.coverLetter, /- Cut time 40%/);
  assert.ok(art.coverLetter.endsWith("Best,\n\nAnn Lee"));
  assert.match(art.coverLetter, /\n\nJordan Lee\nAcme\n\nDear Jordan Lee,/, "the person and company above the greeting");
  const file = await send({ type: "getCoverLetterFile", url });
  assert.ok(!file.body.includes("ann@example.com") && file.body.includes("Dear Jordan Lee,"), "the text box version has no header");
});

test("cover letter templates: the form's options are used and saved; autofill uses the saved ones", async () => {
  store.settings = SETTINGS;
  store.profile = await withResumeText({ ...structured(), github: "https://github.com/annlee" });
  store.tracker = [];
  const url = "https://jobs.lever.co/acme/c2";
  let prompts = captureReply(JSON.stringify({ paragraphs: ["Opening.", "Closing."], rows: [{ need: "Python", proof: "Built a ranking model" }] }));
  const options = { template: "tformat", header: { email: true, phone: false, location: false, linkedin: false, github: true, website: false }, length: "short", tone: "direct", focus: ["Python"], mention: "" };
  const art = await send({ type: "coverLetter", url, job: { title: "ML Intern", company: "Acme" }, options });
  assert.match(prompts[0], /Template "T-format"/);
  assert.match(prompts[0], /picked from their own resume: Python/);
  assert.ok(art.coverLetter.startsWith("Ann Lee\nann@example.com | github.com/annlee\n\n"), art.coverLetter.slice(0, 60));
  assert.match(art.coverLetter, /What you need \| What I bring\nPython \| Built a ranking model/);
  assert.ok(art.coverLetter.endsWith("Thanks,\n\nAnn Lee"));
  assert.equal(art.coverLetterTemplate, "tformat");
  // The job's profile's defaults now (the only profile here), not the settings.
  assert.deepEqual(store.profiles.list[0].letter, { template: "tformat", header: options.header, length: "short", tone: "direct" }, "saved without focus or mention");

  // Autofill sends no options: the saved ones are used, and the settings aren't touched.
  prompts = captureReply(JSON.stringify({ paragraphs: ["Opening.", "Closing."], rows: [] }));
  const before = JSON.stringify(store.settings);
  const auto = await send({ type: "coverLetter", url: "https://jobs.lever.co/acme/c3", job: { title: "ML Intern", company: "Acme" } });
  assert.match(prompts[0], /Template "T-format"/);
  assert.match(prompts[0], /120-180 words/);
  assert.equal(auto.coverLetterTemplate, "tformat");
  assert.equal(JSON.stringify(store.settings), before);
});

test("cover letter templates: an edited letter keeps its template's look", async () => {
  store.settings = SETTINGS;
  store.profile = await withResumeText(structured());
  store.tracker = [];
  const url = "https://jobs.lever.co/acme/c4";
  captureReply(JSON.stringify({ paragraphs: ["Opening.", "Closing."] }));
  const art = await send({ type: "coverLetter", url, job: { title: "ML Intern", company: "Acme" }, options: { template: "sidebar" } });
  const saved = await send({ type: "saveArtifacts", url, patch: { coverLetter: art.coverLetter.replace("Opening.", "My own opening.") } });
  const pdf = Buffer.from(saved.coverLetterPdf, "base64").toString("latin1");
  assert.ok(pdf.includes("(SKILLS)") && pdf.includes("(Python)"), "still drawn with the sidebar");
  assert.equal(saved.coverLetterTemplate, "sidebar");
});

test("final #3: a job from a community list isn't called an internship list", async () => {
  store.settings = SETTINGS;
  store.profile = await withResumeText(structured());
  store.tracker = [];
  const prompts = captureReply(JSON.stringify({ paragraphs: ["Opening.", "Closing."], bullets: [] }));
  await send({ type: "coverLetter", url: "https://jobs.lever.co/acme/c9", job: { title: "Software Engineer", company: "Acme", source: "list" } });
  assert.match(prompts[0], /a community job list/);
  assert.ok(!/internship list/.test(prompts[0]));
});

// ---------- Passwords: who may ask ----------
test("passwords: a page only gets its own site's account; reveal, list, and delete are for OpenApply's pages", async () => {
  const page = { tab: { id: 1, url: "https://acme.wd5.myworkdayjobs.com/x/apply" }, url: "https://acme.wd5.myworkdayjobs.com/x/apply" };
  assert.equal(bg.contentUrl(page), "https://acme.wd5.myworkdayjobs.com/x/apply");
  assert.equal(bg.contentUrl({ url: "chrome-extension://x/src/app/app.html" }), "", "OpenApply's own pages aren't a job site");
  assert.equal(bg.contentUrl({ tab: { id: 1, url: "http://insecure.example/" }, url: "http://insecure.example/" }), "", "only https pages");
  for (const type of ["vaultReveal", "vaultList", "vaultDelete"]) {
    await assert.rejects(send({ type, id: "x" }, page), /Not allowed/, `${type} refused from a web page`);
  }
  assert.ok(Array.isArray(await send({ type: "vaultList" }, { url: "chrome-extension://x/src/app/app.html" })), "the dashboard may list them");
  await assert.rejects(send({ type: "vaultCreate", email: "" }, page), /email/, "no account without an email");
});

// ---------- Autopilot: move on when a job needs the user ----------
const until = async (fn, ms = 1000) => {
  for (let t = 0; t < ms; t += 20) {
    if (await fn()) return true;
    await new Promise((r) => setTimeout(r, 20));
  }
  return false;
};

test("move on: a job left with required fields empty stays in its tab; the next opens in a new one", async () => {
  store.settings = { ...SETTINGS, queueMoveOn: true };
  store.queue = { items: items("https://a.myworkdayjobs.com/job/1", "https://b.myworkdayjobs.com/job/2"), running: false, currentIndex: -1, tabId: null };
  const q = await send({ type: "queueStart" });
  const first = { tab: { id: q.tabId } };
  await send({ type: "filled", url: "https://a.myworkdayjobs.com/job/1", job: {}, summary: { missing: ["Phone*"] } }, first);
  assert.ok(await until(async () => (await send({ type: "getQueue" })).currentIndex === 1), "the run went on");
  const after = await send({ type: "getQueue" });
  assert.equal(after.items[0].status, "review");
  assert.equal(after.items[0].parked.tabId, first.tab.id, "left open in its own tab");
  assert.match(after.items[0].note, /own tab/);
  assert.notEqual(after.tabId, first.tab.id, "the next job got a new tab");
  assert.equal(after.items[1].status, "running");
  // The parked tab reloads (after a verification email): it fills again, never as a queue run.
  assert.equal((await send({ type: "contentReady", url: "https://a.myworkdayjobs.com/job/1" }, first)).autoRun, "apply");
  // Submitted there later: that job is applied, and the run isn't moved.
  await send({ type: "submitted", url: "https://a.myworkdayjobs.com/job/1", job: {} }, first);
  const done = await send({ type: "getQueue" });
  assert.equal(done.items[0].status, "applied");
  assert.equal(done.currentIndex, 1);
});

test("move on: an AI or cover letter failure with no required field empty isn't parked (the run may still submit it)", async () => {
  store.settings = { ...SETTINGS, queueMoveOn: true };
  store.queue = { items: items("https://a.myworkdayjobs.com/job/1", "https://b.myworkdayjobs.com/job/2"), running: false, currentIndex: -1, tabId: null };
  const q = await send({ type: "queueStart" });
  await send({ type: "filled", url: "https://a.myworkdayjobs.com/job/1", job: {}, summary: { missing: ["AI answers failed: HTTP 529"] }, fieldsMissing: 0 }, { tab: { id: q.tabId } });
  await new Promise((r) => setTimeout(r, 100));
  const after = await send({ type: "getQueue" });
  assert.equal(after.currentIndex, 0, "the run stays on this job");
  assert.equal(after.items[0].parked, undefined);
  assert.equal(after.tabId, q.tabId);
});

test("move on off: a job that needs the user stops the run, as before", async () => {
  store.settings = { ...SETTINGS, queueMoveOn: false };
  store.queue = { items: items("https://a.myworkdayjobs.com/job/1", "https://b.myworkdayjobs.com/job/2"), running: false, currentIndex: -1, tabId: null };
  const q = await send({ type: "queueStart" });
  await send({ type: "filled", url: "https://a.myworkdayjobs.com/job/1", job: {}, summary: { missing: ["Phone*"] } }, { tab: { id: q.tabId } });
  await new Promise((r) => setTimeout(r, 100));
  const after = await send({ type: "getQueue" });
  assert.equal(after.currentIndex, 0);
  assert.equal(after.items[0].parked, undefined);
  assert.equal(after.tabId, q.tabId);
  assert.deepEqual(await send({ type: "queuePark", note: "x" }, { tab: { id: q.tabId } }), { parked: false });
});

test("move on: a sign-in wait parks the job; an error does too; a closed parked tab goes back in line", async () => {
  store.settings = { ...SETTINGS, queueMoveOn: true };
  store.queue = { items: items("https://a.myworkdayjobs.com/job/1", "https://b.myworkdayjobs.com/job/2", "https://c.myworkdayjobs.com/job/3"), running: false, currentIndex: -1, tabId: null };
  let q = await send({ type: "queueStart" });
  const t1 = q.tabId;
  assert.deepEqual(await send({ type: "queuePark", note: "Waiting for you to sign in." }, { tab: { id: t1 }, url: "https://a.myworkdayjobs.com/job/1" }), { parked: true });
  assert.ok(await until(async () => (await send({ type: "getQueue" })).currentIndex === 1));
  q = await send({ type: "getQueue" });
  await send({ type: "autoRunError", error: "Couldn't find the form" }, { tab: { id: q.tabId }, url: "https://b.myworkdayjobs.com/job/2" });
  assert.ok(await until(async () => (await send({ type: "getQueue" })).currentIndex === 2));
  q = await send({ type: "getQueue" });
  assert.equal(q.items[0].note, "Waiting for you to sign in.");
  assert.equal(q.items[1].status, "error");
  assert.ok(q.items[1].parked, "an error is left open too");
  // Open tab on a job whose tab was closed: back to pending.
  tabs.delete(t1);
  await assert.rejects(send({ type: "queueFocus", url: "https://a.myworkdayjobs.com/job/1" }), /closed/);
  const back = (await send({ type: "getQueue" })).items[0];
  assert.equal(back.status, "pending");
  assert.equal(back.parked, undefined);
});

test("queueStart with a tabId runs the first job in that tab", async () => {
  tabs.set(77, { id: 77, url: "about:blank" });
  const before = nextTabId;
  store.queue = { items: items("https://a.co/1", "https://a.co/2"), running: false, currentIndex: -1, tabId: null };
  const q = await send({ type: "queueStart", tabId: 77 });
  assert.equal(q.tabId, 77);
  assert.equal(q.items[0].status, "running");
  assert.equal(tabs.get(77).url, "https://a.co/1");
  assert.equal(nextTabId, before, "no new tab");
});

test("queueStart while running says so and leaves the tab alone", async () => {
  tabs.set(5, { id: 5, url: "https://a.co/1" });
  store.queue = { items: [{ url: "https://a.co/1", status: "running" }], running: true, currentIndex: 0, tabId: 5 };
  const res = await send({ type: "queueStart", tabId: 77 });
  assert.equal(res.alreadyRunning, true);
  assert.equal(res.tabId, 5);
});

test("the running queue's tab keeps its panel when a job leaves the job sites", async () => {
  store.queue = { items: [{ url: "https://acme.com/careers/x", status: "running" }], running: true, currentIndex: 0, tabId: 9 };
  session.jobTabs = { 9: true };
  panelCalls.length = 0;
  for (const f of bootUpdated) await f(9, { url: "https://acme.com/careers/x" }, { id: 9, url: "https://acme.com/careers/x" });
  assert.ok(!panelCalls.some((c) => c.tabId === 9 && c.enabled === false), "panel not closed");
  // Another tab leaving a job site still closes its panel.
  session.jobTabs = { 10: true };
  for (const f of bootUpdated) await f(10, { url: "https://acme.com/x" }, { id: 10, url: "https://acme.com/x" });
  assert.ok(panelCalls.some((c) => c.tabId === 10 && c.enabled === false));
});

// ---------- Code review fixes (Dec 2026) ----------
test("a fill or submit without the job's title never wipes the tracker's title and company", async () => {
  const url = "https://boards.greenhouse.io/acme/jobs/5";
  store.tracker = [{ url, title: "Data Intern", company: "Acme", status: "Saved", history: [] }];
  await send({ type: "filled", url, job: {}, summary: { missing: [] } }, { tab: { id: 3 } });
  let row = (await send({ type: "getTracker" }))[0];
  assert.equal(row.title, "Data Intern");
  assert.equal(row.company, "Acme");
  assert.equal(row.status, "Saved", "filling never moves the stage");
  await send({ type: "submitted", url, job: { title: "", company: "" } }, { tab: { id: 3 } });
  row = (await send({ type: "getTracker" }))[0];
  assert.equal(row.title, "Data Intern");
  assert.equal(row.company, "Acme");
  assert.equal(row.status, "Applied");
  // A job filled for the first time still starts as Saved.
  await send({ type: "filled", url: "https://jobs.lever.co/acme/1", job: {}, summary: { missing: [] } }, { tab: { id: 3 } });
  assert.equal((await send({ type: "getTracker" })).find((a) => a.url.includes("lever")).status, "Saved");
});

test("a fill doesn't undo a stage the inbox check moved the job to meanwhile", async () => {
  const url = "https://boards.greenhouse.io/acme/jobs/6";
  store.tracker = [{ url, title: "Eng", company: "Acme", status: "Interviewing", aiChecks: [{ at: 1 }], history: [] }];
  await send({ type: "filled", url, job: { title: "Eng" }, summary: { missing: [] } }, { tab: { id: 3 } });
  const row = (await send({ type: "getTracker" }))[0];
  assert.equal(row.status, "Interviewing");
  assert.equal(row.aiChecks.length, 1, "the AI's move stays undoable");
});

test("API keys never reach a web page's content script", async () => {
  store.settings = { ...SETTINGS, autoConsent: true };
  const page = { tab: { id: 4, url: "https://boards.greenhouse.io/acme/jobs/1" }, url: "https://boards.greenhouse.io/acme/jobs/1" };
  const s = await send({ type: "getSettings" }, page);
  assert.equal(s.autoConsent, true, "the behavior settings still come through");
  assert.deepEqual(Object.values(s.keys).filter(Boolean), [], "no key");
  assert.equal((await send({ type: "contentReady", url: page.url }, page)).settings, undefined);
  // OpenApply's own pages (the side panel checks a key is set) still get them.
  assert.equal((await send({ type: "getSettings" }, { url: "chrome-extension://x/src/sidepanel/sidepanel.html" })).keys.anthropic, "k");
  assert.equal((await send({ type: "getSettings" }, { tab: { id: 5 }, url: "chrome-extension://x/src/app/app.html" })).keys.anthropic, "k");
});

test("a web page can't overwrite settings or the profile through the message router", async () => {
  store.settings = SETTINGS;
  const page = { tab: { id: 4, url: "https://evil.example/" }, url: "https://evil.example/" };
  // No such messages: the dashboard saves through storage.js itself.
  assert.equal(messageListener({ type: "saveSettings", settings: { ...SETTINGS, autoSubmit: true } }, page, () => {}), false);
  assert.equal(messageListener({ type: "saveProfile", profile: { firstName: "X" } }, page, () => {}), false);
  assert.equal(store.settings.autoSubmit, undefined);
  assert.equal(store.profile, undefined);
});

test("supported hosts follow Chrome's match patterns: a job site's address inside another URL doesn't count", () => {
  assert.equal(bg.isSupportedHost("https://nvidia.wd5.myworkdayjobs.com/en-US/External/job/1"), true);
  assert.equal(bg.isSupportedHost("https://myworkdayjobs.com/x"), true, "*. also matches the bare domain");
  assert.equal(bg.isSupportedHost("https://acme.oraclecloud.com/hcmUI/CandidateExperience/en/sites/1"), true);
  assert.equal(bg.isSupportedHost("https://acme.com/careers?src=x.myworkdayjobs.com/"), false);
  assert.equal(bg.isSupportedHost("https://acme.com/r/https://nvidia.wd5.myworkdayjobs.com/en-US/job/1"), false);
  assert.equal(bg.isSupportedHost("https://acme.com/a.oraclecloud.com/hcmUI/CandidateExperience/x"), false);
  assert.equal(bg.isSupportedHost("https://evilmyworkdayjobs.com/x"), false);
  assert.equal(bg.isSupportedHost("https://career8.successfactors.com/portalcareer?company=x&career_job_req_id=1"), true);
  assert.equal(bg.isSupportedHost("https://career2.successfactors.eu/career?company=x"), true);
  assert.equal(bg.isSupportedHost("https://acme.sapsf.com/sfcareer/jobreqcareer?jobId=1"), true);
  assert.equal(bg.isSupportedHost("https://www.successfactors.com/products.html"), false, "only the career portal's paths");
});

test("an AI answer of null gives a clear error, not a crash", async () => {
  store.settings = SETTINGS;
  store.profile = { resumeText: "Jane Doe\n## Experience\n- Built things" };
  reply("null");
  await assert.rejects(send({ type: "matchScore", url: "https://jobs.lever.co/a/2", job: { title: "Eng", description: "x" } }), /didn't return a score/);
  const res = await send({ type: "answerQuestions", url: "https://jobs.lever.co/a/2", job: { title: "Eng" }, questions: [{ id: "q1", question: "Why us?" }] });
  assert.deepEqual(res.answers, []);
});

test("saving a job's info that hasn't changed doesn't rewrite its record", async () => {
  const url = "https://jobs.lever.co/acme/7";
  const job = { title: "Eng", company: "Acme", description: "Build things" };
  await send({ type: "saveJob", url, job });
  const key = "job:jobs.lever.co/acme/7";
  store[key].updatedAt = 1;
  await send({ type: "saveJob", url, job });
  await send({ type: "saveJob", url, job: { title: "Eng" } });
  assert.equal(store[key].updatedAt, 1, "nothing new: no write");
  await send({ type: "saveJob", url, job: { ...job, location: "Remote" } });
  assert.equal(store[key].job.location, "Remote");
  assert.notEqual(store[key].updatedAt, 1);
});

// ---------- Pause and Resume ----------
test("Pause keeps the job in its tab; Resume continues there without reloading", async () => {
  store.queue = { items: items("https://jobs.lever.co/a/1", "https://jobs.lever.co/a/2"), running: false, currentIndex: -1, tabId: null };
  const started = await send({ type: "queueStart" });
  const tabId = started.tabId;
  const sent = [];
  chrome.tabs.sendMessage = async (id, m) => (sent.push([id, m.type]), { ok: true });
  let q = await send({ type: "queueStop" });
  assert.equal(q.paused, true);
  assert.equal(q.items[0].status, "running", "the job keeps its place");
  assert.equal(q.tabId, tabId);
  assert.equal((await send({ type: "queueStart" })).paused, true, "Start doesn't restart a paused run");
  const urlBefore = tabs.get(tabId).url;
  q = await send({ type: "queueResume" });
  assert.equal(q.running, true);
  assert.equal(q.paused, false);
  assert.deepEqual(sent, [[tabId, "oa:pause"], [tabId, "oa:resume"]], "Pause stops the page, Resume carries it on");
  assert.equal(tabs.get(tabId).url, urlBefore, "nothing reloaded");
});

test("Resume after the tab was closed opens the job again; a tab off the form keeps the pause", async () => {
  store.queue = { items: items("https://jobs.lever.co/a/1"), running: false, currentIndex: -1, tabId: null };
  let q = await send({ type: "queueStart" });
  await send({ type: "queueStop" });
  chrome.tabs.sendMessage = async () => { throw new Error("Could not establish connection. Receiving end does not exist."); };
  await assert.rejects(send({ type: "queueResume" }), /isn't on the job's form/);
  assert.equal((await send({ type: "getQueue" })).paused, true);
  tabs.delete(q.tabId);
  q = await send({ type: "queueResume" });
  assert.equal(q.items[0].status, "running");
  assert.notEqual(q.tabId, null);
  assert.ok(!q.paused);
});

test("Clear and closing the queue tab end a pause", async () => {
  store.queue = { items: items("https://jobs.lever.co/a/1"), running: false, currentIndex: -1, tabId: null };
  const { tabId } = await send({ type: "queueStart" });
  await send({ type: "queueStop" });
  for (const f of removedListeners) await f(tabId);
  const q = await send({ type: "getQueue" });
  assert.ok(!q.paused);
  assert.equal(q.items[0].status, "pending");
  await send({ type: "queueStart" });
  await send({ type: "queueStop" });
  assert.ok(!(await send({ type: "queueClear" })).paused);
});

test("queueScores returns the saved AI fit score per queued job", async () => {
  store.queue = { items: items("https://jobs.lever.co/a/1", "https://jobs.lever.co/a/2"), running: false, currentIndex: -1, tabId: null };
  store["job:jobs.lever.co/a/1"] = { match: { score: 72 } };
  assert.deepEqual(await send({ type: "queueScores" }), { "https://jobs.lever.co/a/1": 72 });
});

test("Skip while paused moves on to the next job and the run goes on", async () => {
  store.queue = { items: items("https://jobs.lever.co/a/1", "https://jobs.lever.co/a/2"), running: false, currentIndex: -1, tabId: null };
  await send({ type: "queueStart" });
  await send({ type: "queueStop" });
  const q = await send({ type: "queueNext", skip: true });
  assert.equal(q.items[0].status, "skipped");
  assert.equal(q.items[1].status, "running");
  assert.equal(q.running, true);
  assert.ok(!q.paused);
});

// ---------- Final review fixes ----------
test("Resume refuses when the paused tab now shows another job", async () => {
  store.queue = { items: items("https://jobs.lever.co/a/1"), running: false, currentIndex: -1, tabId: null };
  const { tabId } = await send({ type: "queueStart" });
  tabs.get(tabId).url = "https://jobs.lever.co/a/1/apply";
  await send({ type: "queueStop" });
  const sent = [];
  chrome.tabs.sendMessage = async (id, m) => (sent.push(m.type), { ok: true });
  tabs.get(tabId).url = "https://boards.greenhouse.io/other/jobs/9";
  await assert.rejects(send({ type: "queueResume" }), /another page/);
  assert.equal((await send({ type: "getQueue" })).paused, true);
  assert.deepEqual(sent, [], "nothing filled on the other job");
  tabs.get(tabId).url = "https://jobs.lever.co/a/1/apply";
  assert.equal((await send({ type: "queueResume" })).running, true, "back on the job: Resume works");
});

test("a submit the user makes while paused counts, and the run goes on", async () => {
  store.queue = { items: items("https://jobs.lever.co/a/1", "https://jobs.lever.co/a/2"), running: false, currentIndex: -1, tabId: null };
  const { tabId } = await send({ type: "queueStart" });
  await send({ type: "queueStop" });
  await send({ type: "submitted", url: "https://jobs.lever.co/a/1", job: { title: "Eng" } }, { tab: { id: tabId, url: "https://jobs.lever.co/a/1/apply" } });
  const q = await send({ type: "getQueue" });
  assert.equal(q.items[0].status, "applied");
  assert.ok(!q.paused);
  assert.equal(q.running, true);
  assert.equal(await send({ type: "queueRun" }, { tab: { id: tabId } }), false, "the applied job isn't run again");
});

test("queueRun is false while paused, so a fill under way never steps or submits", async () => {
  store.queue = { items: items("https://jobs.lever.co/a/1"), running: false, currentIndex: -1, tabId: null };
  const { tabId } = await send({ type: "queueStart" });
  const page = { tab: { id: tabId }, url: "https://jobs.lever.co/a/1" };
  assert.equal(await send({ type: "queueRun" }, page), true);
  await send({ type: "queueStop" });
  assert.equal(await send({ type: "queueRun" }, page), false);
});

test("Pause tells the page to stop what it's doing (a long skills list, a section)", async () => {
  store.queue = { items: items("https://jobs.lever.co/a/1"), running: false, currentIndex: -1, tabId: null };
  const { tabId } = await send({ type: "queueStart" });
  const sent = [];
  chrome.tabs.sendMessage = async (id, m) => (sent.push([id, m.type]), { ok: true });
  await send({ type: "queueStop" });
  assert.deepEqual(sent, [[tabId, "oa:pause"]]);
});

// ---------- Go back to a job from the queue list ----------
test("clicking a skipped job makes it the current one, in the run's tab; the job you were on goes back in line", async () => {
  const [a, b, c] = ["https://jobs.lever.co/a/1", "https://jobs.lever.co/a/2", "https://jobs.lever.co/a/3"];
  store.queue = { items: items(a, b, c), running: false, currentIndex: -1, tabId: null };
  const { tabId } = await send({ type: "queueStart" });
  await send({ type: "queueNext", skip: true }); // a skipped, now on b
  await send({ type: "queueStop" }); // paused on b
  const sent = [];
  chrome.tabs.sendMessage = async (id, m) => (sent.push([id, m.type]), { ok: true });
  const q = await send({ type: "queueGoTo", url: a });
  assert.equal(q.items[0].status, "running");
  assert.equal(q.currentIndex, 0);
  assert.equal(q.items[1].status, "pending", "the job you left goes back in line");
  assert.equal(q.running, true);
  assert.ok(!q.paused);
  assert.equal(q.tabId, tabId, "same tab");
  assert.equal(tabs.get(tabId).url, a, "the tab goes to that job");
  assert.deepEqual(sent, [[tabId, "oa:pause"]], "anything still filling on the old page stops");
});

test("with no run going, clicking a job starts the run there, in the tab the click made", async () => {
  const [a, b] = ["https://jobs.lever.co/a/1", "https://jobs.lever.co/a/2"];
  store.queue = { items: [{ url: a, status: "skipped" }, { url: b, status: "pending" }], running: false, currentIndex: -1, tabId: null };
  const tab = await chrome.tabs.create({ url: "about:blank" });
  const q = await send({ type: "queueGoTo", url: a, tabId: tab.id });
  assert.equal(q.items[0].status, "running");
  assert.equal(q.tabId, tab.id);
  assert.equal(tabs.get(tab.id).url, a);
  assert.equal(q.items[1].status, "pending");
});

test("an applied job can't be gone back to", async () => {
  store.queue = { items: [{ url: "https://jobs.lever.co/a/1", status: "applied" }], running: false, currentIndex: -1, tabId: null };
  await assert.rejects(send({ type: "queueGoTo", url: "https://jobs.lever.co/a/1" }), /already applied/);
});

test("two tailors of one job at once share one AI call", async () => {
  store.settings = SETTINGS;
  store.profile = { firstName: "Jane", lastName: "Doe", resumeText: "Jane Doe\n## Experience\n- Built things" };
  let calls = 0;
  globalThis.fetch = async () => {
    calls++;
    await new Promise((r) => setTimeout(r, 20));
    return { ok: true, status: 200, json: async () => ({ stop_reason: "end_turn", content: [{ type: "text", text: "Jane Doe\n## Experience\n- Built things" }] }) };
  };
  const job = { title: "Engineer", company: "Acme" };
  const [a, b] = await Promise.all([
    send({ type: "tailor", url: "https://boards.greenhouse.io/acme/jobs/5", job }),
    send({ type: "tailor", url: "https://job-boards.greenhouse.io/acme/jobs/5?utm_source=x", job }, { tab: { id: 3 }, url: "https://job-boards.greenhouse.io/acme/jobs/5" }),
  ]);
  assert.equal(calls, 1);
  assert.equal(a.tailoredText, b.tailoredText);
  // Done: the next ask makes a new one.
  await send({ type: "tailor", url: "https://boards.greenhouse.io/acme/jobs/5", job });
  assert.equal(calls, 2);
});

test("a web page's content script may only send the content scripts' own messages", async () => {
  store.queue = { items: items("https://a.co/1"), running: false, currentIndex: -1, tabId: null };
  store.tracker = [{ url: "https://a.co/1", status: "Saved" }];
  const page = { tab: { id: 4 }, url: "https://evil.example.com/jobs/1", frameId: 0 };
  for (const type of ["queueClear", "untrack", "inboxSetEnabled", "inboxUndo", "outreachFind", "injectInto", "track", "queueStart", "vaultList", "getTracker"]) {
    await assert.rejects(send({ type, url: "https://a.co/1", tabId: 1 }, page), /Not allowed here\./, type);
  }
  assert.equal(store.queue.items.length, 1, "the queue is untouched");
  assert.equal(store.tracker.length, 1, "the tracker is untouched");
  assert.equal(injected.length, 0);
  // Content messages still work from the page.
  assert.equal((await send({ type: "contentReady", url: page.url }, page)).autoRun, false);
  assert.equal(await send({ type: "queueRun" }, page), false);
  assert.deepEqual((await send({ type: "getSettings" }, page)).keys, {});
  // And everything works from OpenApply's own pages.
  const dash = { url: "chrome-extension://x/src/app/app.html" };
  assert.equal((await send({ type: "getTracker" }, dash)).length, 1);
  await send({ type: "injectInto", tabId: 7 }, { url: "chrome-extension://x/src/sidepanel/sidepanel.html?tabId=7" });
  assert.deepEqual(injected, [7]);
});

test("every message a content script sends is allowed from a web page", async () => {
  const { CONTENT_MESSAGES } = await import("../src/background.js");
  const dir = "src/content";
  const files = fs.readdirSync(dir, { recursive: true }).filter((f) => String(f).endsWith(".js")).map((f) => dir + "/" + String(f).replace(/\\/g, "/"));
  const sent = new Set();
  for (const f of files) {
    const src = fs.readFileSync(f, "utf8");
    for (const m of src.matchAll(/OA\.send\(\s*"([^"]+)"/g)) sent.add(m[1]);
    for (const m of src.matchAll(/\bact\(\s*"([^"]+)"/g)) sent.add(m[1]); // submitted.js's pop-up buttons
  }
  assert.ok(sent.size > 15, "found the content scripts' messages");
  for (const type of sent) assert.ok(CONTENT_MESSAGES.has(type), `${type} is sent by a content script but refused from web pages`);
});

test("the same posting under other links goes in the queue once", async () => {
  store.queue = { items: items("https://boards.greenhouse.io/acme/jobs/1"), running: false, currentIndex: -1, tabId: null };
  const q = await send({
    type: "queueSet",
    urls: ["https://job-boards.greenhouse.io/acme/jobs/1?utm_source=x", "https://jobs.lever.co/acme/2?utm_campaign=y", "https://jobs.lever.co/acme/2/apply"],
    items: [{ url: "https://jobs.lever.co/acme/2", title: "SWE" }],
  });
  assert.deepEqual(q.items.map((i) => i.url), ["https://boards.greenhouse.io/acme/jobs/1", "https://jobs.lever.co/acme/2?utm_campaign=y"]);
});

test("queue scores come from one storage read, old keys included", async () => {
  store.queue = { items: items("https://jobs.lever.co/a/1", "https://job-boards.greenhouse.io/acme/jobs/2", "https://jobs.lever.co/a/3"), running: false, currentIndex: -1, tabId: null };
  store["job:jobs.lever.co/a/1"] = { match: { score: 81 } };
  store["job:job-boards.greenhouse.io/acme/jobs/2"] = { match: { score: 64 } }; // saved before hosts were merged
  const get = chrome.storage.local.get;
  let reads = 0;
  chrome.storage.local.get = async (k) => (Array.isArray(k) && k.some((x) => String(x).startsWith("job:")) && reads++, get(k));
  try {
    const scores = await send({ type: "queueScores" });
    assert.deepEqual(scores, { "https://jobs.lever.co/a/1": 81, "https://job-boards.greenhouse.io/acme/jobs/2": 64 });
    assert.equal(reads, 1);
  } finally {
    chrome.storage.local.get = get;
  }
});

test("the next match after a submit skips tracked and hidden jobs and leans on a saved fit score", async () => {
  const now = Date.now();
  store.profile = { preferences: {} };
  store.hiddenJobs = ["h"];
  store.jobsCache = {
    jobs: [
      { id: "h", url: "https://jobs.lever.co/a/hidden", title: "Hidden", company: "H", locations: [], posted: now },
      { id: "t", url: "https://jobs.lever.co/a/tracked", title: "Tracked", company: "T", locations: [], posted: now },
      { id: "x", url: "https://jobs.lever.co/a/x", title: "X", company: "X", locations: [], posted: now },
      { id: "y", url: "https://jobs.lever.co/a/y", title: "Y", company: "Y", locations: [], posted: now - 1000 },
    ],
  };
  store.tracker = [{ url: "https://jobs.lever.co/a/tracked", status: "Saved" }];
  store["job:jobs.lever.co/a/x"] = { match: { score: 20 } };
  store["job:jobs.lever.co/a/y"] = { match: { score: 90 } };
  const res = await send({ type: "submitted", url: "https://jobs.lever.co/a/done", job: { title: "Done", company: "D" } }, { tab: { id: 5 }, url: "https://jobs.lever.co/a/done" });
  assert.equal(res.celebrate.next.url, "https://jobs.lever.co/a/y", "the better fit wins a near tie");
});

// ---------- Profiles: which profile a job uses ----------
// Two profiles over one history: "Product" shows the product job, "DS" the data job. Each has its own
// resume document.
const twoProfiles = () => {
  store.settings = SETTINGS;
  store.profile = {
    firstName: "Ann", lastName: "Lee", email: "ann@example.com", phone: "555-0100",
    education: [{ id: "e1", school: "UC Berkeley", degree: "B.A.", major: "Data Science", start: "2024", end: "2028", bullets: [] }],
    experience: [
      { id: "x1", title: "Product Intern", company: "Northwind", start: "2025", end: "2025", bullets: ["Ran user interviews"] },
      { id: "x2", title: "Data Intern", company: "Contoso", start: "2024", end: "2024", bullets: ["Built dashboards in SQL"] },
    ],
    projects: [], other: [],
    skills: [{ label: "", items: ["Figma", "SQL"] }],
    preferences: { companies: [] },
  };
  const picks = (exp) => ({ education: ["e1"], experience: exp, projects: [], other: [] });
  store.profiles = {
    active: "pm",
    list: [
      { id: "pm", name: "Product", picks: picks(["x1"]), bullets: {}, skills: [{ label: "", items: ["Figma"] }], preferences: { roles: ["Product Manager"] }, letter: null, notes: "" },
      { id: "ds", name: "DS", picks: picks(["x2"]), bullets: {}, skills: [{ label: "", items: ["SQL"] }], preferences: { roles: ["Data Scientist"] }, letter: null, notes: "" },
    ],
  };
  store.documents = [
    { id: "d-pm", kind: "resume", name: "pm", base64: "UE0=", profileId: "pm", isDefault: true },
    { id: "d-ds", kind: "resume", name: "ds", base64: "RFM=", profileId: "ds", isDefault: true },
  ];
  store.tracker = [];
};
const profileOf = (id) => store.profiles.list.find((p) => p.id === id);
const pageOf = (url, tabId = 8) => ({ tab: { id: tabId, url }, url });
const artKey = (url) => "job:" + bg.jobKey(url);

test("profiles: a content script gets the job's profile", async () => {
  twoProfiles();
  const url = "https://jobs.lever.co/acme/p1";
  store[artKey(url)] = { profileId: "ds" };
  const view = await send({ type: "getProfile" }, pageOf(url));
  assert.deepEqual(view.experience.map((e) => e.title), ["Data Intern"]);
  assert.ok(!("resumePdf" in view) && !("cv" in view) && !("answers" in view));
  const own = Buffer.from((await send({ type: "getResumeFile", url }, pageOf(url))).base64, "base64").toString("latin1");
  assert.match(own, /Data Intern/, "DS's resume, built from DS's entries");
  assert.doesNotMatch(own, /Product Intern/);
  // Extension pages: by profileId, else by url, else the active profile.
  assert.equal((await send({ type: "getProfile", profileId: "ds" }, extSender)).profileName, "DS");
  assert.equal((await send({ type: "getProfile", url }, extSender)).profileName, "DS");
  assert.equal((await send({ type: "getProfile" }, extSender)).profileName, "Product");
});

test("profiles: Tailor then Autofill use the profile saved on the job", async () => {
  twoProfiles();
  const url = "https://jobs.lever.co/acme/p2";
  captureReply(JSON.stringify({ entries: [{ id: "exp:0", bullets: ["Built dashboards in SQL for 4 teams"] }], notes: [] }));
  const art = await send({ type: "tailor", url, job: { title: "Data Scientist Intern", company: "Acme", description: "SQL" } }, pageOf(url));
  assert.equal(store[artKey(url)].profileId, "ds", "the first tailor saves the job's profile");
  assert.match(art.tailoredText, /Data Intern/);
  assert.ok(!/Product Intern/.test(art.tailoredText), "only DS's entries");
  // Preferences change so best fit would now pick Product.
  profileOf("ds").preferences.roles = ["Nothing like it"];
  profileOf("pm").preferences.roles = ["Data Scientist"];
  const file = await send({ type: "getResumeFile", url }, pageOf(url));
  assert.equal(file.tailored, true);
  assert.equal(file.base64, store[artKey(url)].tailoredPdf);
  assert.deepEqual((await send({ type: "getProfile" }, pageOf(url))).experience.map((e) => e.title), ["Data Intern"]);
  assert.equal((await send({ type: "getArtifacts", url }, pageOf(url))).tailoredStale, undefined, "not stale: same profile");
  // Switching the job's profile from OpenApply's pages: the tailored resume is now out of date.
  await send({ type: "setJobProfile", url, profileId: "pm" }, extSender);
  assert.equal(store[artKey(url)].profileId, "pm");
  assert.equal((await send({ type: "getArtifacts", url }, pageOf(url))).tailoredStale, true);
});

test("profiles: queue Start with best fit tags each item", async () => {
  twoProfiles();
  const u1 = "https://jobs.lever.co/acme/q1";
  const u2 = "https://jobs.lever.co/acme/q2";
  store.queue = { items: [{ url: u1, title: "Product Manager Intern", status: "pending" }, { url: u2, title: "Data Scientist Intern", status: "pending" }], running: false, currentIndex: -1, tabId: null };
  const q = await send({ type: "queueStart" }, extSender);
  assert.deepEqual(q.items.map((i) => i.profileId), ["pm", "ds"]);
  // The run's tab uses the item's profile, whatever the job's own choice says.
  store[artKey(u1)] = { profileId: "ds" };
  assert.equal((await send({ type: "getProfile" }, pageOf(u1, q.tabId))).profileName, "Product");
  // One item changed from Autopilot's list.
  await send({ type: "queueSetProfile", url: u2, profileId: "pm" }, extSender);
  assert.equal(store.queue.items[1].profileId, "pm");
  // A chosen profile tags every item.
  store.queue = { items: [{ url: u1, title: "Product Manager Intern", status: "pending" }, { url: u2, title: "Data Scientist Intern", status: "pending" }], running: false, currentIndex: -1, tabId: null };
  const q2 = await send({ type: "queueStart", profileChoice: "ds" }, extSender);
  assert.deepEqual(q2.items.map((i) => i.profileId), ["ds", "ds"]);
  // Start's choice is saved on every pending item, earlier tags included, except one picked by hand
  // for that row (queueSetProfile).
  store.queue = { items: [{ url: u1, title: "Product Manager Intern", status: "pending", profileId: "ds" }, { url: u2, title: "Data Scientist Intern", status: "pending", profileId: "pm", profileSet: true }], running: false, currentIndex: -1, tabId: null };
  delete store[artKey(u1)];
  const q3 = await send({ type: "queueStart" }, extSender);
  assert.deepEqual(q3.items.map((i) => i.profileId), ["pm", "pm"], "best fit retags the first; the hand pick stays");
  store.queue = { items: [{ url: u1, title: "Product Manager Intern", status: "pending", profileId: "pm" }, { url: u2, title: "Data Scientist Intern", status: "pending", profileId: "pm", profileSet: true }], running: false, currentIndex: -1, tabId: null };
  const q4 = await send({ type: "queueStart", profileChoice: "ds" }, extSender);
  assert.deepEqual(q4.items.map((i) => i.profileId), ["ds", "pm"], "an explicit choice retags, except the hand pick");
  // Only OpenApply's own pages may change a job's or an item's profile.
  for (const type of ["setJobProfile", "queueSetProfile"]) {
    assert.ok(!bg.CONTENT_MESSAGES.has(type), type);
    await assert.rejects(send({ type, url: u1, profileId: "pm" }, pageOf(u1)), /Not allowed here\./);
  }
});

// The job page picks a best fit from the list row (type, category, places); the background must see
// the same inputs (fitInputs, sent with saveJob and matchScore) and land on the same profile.
test("profiles: the background's best fit matches the job page's for a row with no role match", async () => {
  const { profileForJob, fitInputs } = await import("../src/lib/profiles.js");
  twoProfiles();
  profileOf("pm").preferences = { roles: ["Product Manager"], jobTypes: ["Full-time"] };
  profileOf("ds").preferences = { roles: ["Data Scientist"], jobTypes: ["Internship"], categories: ["Data Science"] };
  const row = { id: "r1", url: "https://jobs.lever.co/acme/r1", title: "Analyst Intern", company: "Acme", type: "Internship", category: "Data Science", locations: ["Remote"], remote: true, posted: Date.now() - 86400000 };
  const page = profileForJob(row, store.profiles);
  assert.equal(page, "ds", "the page's pick from the row");
  assert.equal(profileForJob({ title: row.title }, store.profiles), "pm", "a title alone picks the other profile");
  await send({ type: "saveJob", url: row.url, job: { ...fitInputs(row), description: "x" } }, extSender);
  assert.equal((await send({ type: "getProfile", url: row.url }, extSender)).profileId, page);
  captureReply(JSON.stringify({ score: 70, verdict: "apply", strengths: [], gaps: [] }));
  const url2 = "https://jobs.lever.co/acme/r2";
  await send({ type: "matchScore", url: url2, job: { ...fitInputs({ ...row, url: url2 }), description: "SQL" } }, extSender);
  assert.equal(store[artKey(url2)].profileId, page, "the score saves the same profile");
});

// The side panel names its tab: in Autopilot's tab, the run's item decides, as it does for the page's
// own fill, so the panel's Tailor and the run's Autofill can't land on different profiles.
test("profiles: the side panel's tabId in Autopilot's tab resolves to the run's item", async () => {
  twoProfiles();
  const url = "https://jobs.lever.co/acme/sp1";
  store[artKey(url)] = { profileId: "ds" };
  store.queue = { items: [{ url, title: "Data Scientist", status: "running", profileId: "pm" }], running: true, currentIndex: 0, tabId: 12 };
  assert.equal((await send({ type: "getProfile", url, tabId: 12 }, extSender)).profileName, "Product");
  assert.equal((await send({ type: "getProfile", url }, extSender)).profileName, "DS", "without the tab: the job's own choice");
  assert.equal((await send({ type: "getProfile", url, tabId: 13 }, extSender)).profileName, "DS", "another tab: the job's own choice");
  // Switching from that panel changes the run's item too (it comes first in that tab).
  await send({ type: "setJobProfile", url, tabId: 12, profileId: "ds" }, extSender);
  assert.equal(store.queue.items[0].profileId, "ds");
  assert.equal(store.queue.items[0].profileSet, true);
  assert.equal((await send({ type: "getProfile", url, tabId: 12 }, extSender)).profileName, "DS");
  // From another tab, the queue is left alone.
  await send({ type: "setJobProfile", url, tabId: 13, profileId: "pm" }, extSender);
  assert.equal(store.queue.items[0].profileId, "ds");
  assert.equal(store[artKey(url)].profileId, "pm");
});

test("profiles: a deleted profile falls back to best fit", async () => {
  twoProfiles();
  const url = "https://jobs.lever.co/acme/d1";
  store[artKey(url)] = { profileId: "gone", job: { title: "Data Scientist", company: "Acme" } };
  assert.equal((await send({ type: "getProfile" }, pageOf(url))).profileName, "DS", "best fit, not the active profile");
  // A queue item tagged with a deleted profile: the same.
  store.queue = { items: [{ url, title: "Data Scientist", status: "running", profileId: "gone" }], running: true, currentIndex: 0, tabId: 8 };
  assert.equal((await send({ type: "getProfile" }, pageOf(url))).profileName, "DS");
  // Nothing to go on: the active profile.
  assert.equal((await send({ type: "getProfile" }, pageOf("https://jobs.lever.co/acme/none", 9))).profileName, "Product");
});

test("profiles: a cover letter saves the job's profile's defaults", async () => {
  twoProfiles();
  const url = "https://jobs.lever.co/acme/l1";
  store[artKey(url)] = { profileId: "ds" };
  captureReply(JSON.stringify({ paragraphs: ["Opening.", "Closing."], rows: [{ need: "SQL", proof: "Built dashboards" }] }));
  const options = { template: "tformat", header: { email: true, phone: false, location: false, linkedin: false, github: false, website: false }, length: "short", tone: "direct" };
  await send({ type: "coverLetter", url, job: { title: "Data Scientist", company: "Acme" }, options }, extSender);
  assert.deepEqual(profileOf("ds").letter, { template: "tformat", header: options.header, length: "short", tone: "direct" });
  assert.equal(profileOf("pm").letter, null, "the other profile's defaults are untouched");
  assert.equal(store.settings.letter, undefined, "not the settings");
  // Autofill for another DS job uses DS's defaults.
  const prompts = captureReply(JSON.stringify({ paragraphs: ["Opening.", "Closing."], rows: [] }));
  const auto = await send({ type: "coverLetter", url: "https://jobs.lever.co/acme/l2", job: { title: "Data Scientist", company: "Acme" } }, pageOf("https://jobs.lever.co/acme/l2"));
  assert.equal(auto.coverLetterTemplate, "tformat");
  assert.match(prompts[0], /Template "T-format"/);
  assert.equal(store[artKey("https://jobs.lever.co/acme/l2")].profileId, "ds", "the first letter saves the job's profile");
});

test("profiles: tracker records the profile used", async () => {
  twoProfiles();
  const url = "https://jobs.lever.co/acme/t1";
  store[artKey(url)] = { profileId: "ds" };
  await send({ type: "filled", url, job: { title: "Data Scientist", company: "Acme" }, summary: { missing: [] } }, pageOf(url));
  assert.equal(store.tracker[0].profileId, "ds");
  const u2 = "https://jobs.lever.co/acme/t2";
  await send({ type: "submitted", url: u2, job: { title: "Product Manager", company: "Acme" } }, pageOf(u2));
  assert.equal(store.tracker.find((a) => a.url === u2).profileId, "pm", "best fit for a job with no choice saved");
  const u3 = "https://jobs.lever.co/acme/t3";
  store[artKey(u3)] = { profileId: "ds" };
  await send({ type: "track", app: { url: u3, title: "Analyst", company: "Acme", status: "Saved" } }, extSender);
  assert.equal(store.tracker.find((a) => a.url === u3).profileId, "ds");
});

test("profiles: a resume read into a profile updates its entries instead of adding them again", async () => {
  twoProfiles();
  const parsed = { firstName: "Ann", experience: [{ title: "Data Intern", company: "Contoso", start: "2024", end: "2024", bullets: ["Built dashboards in SQL and Python"] }, { title: "Analyst", company: "Fabrikam", start: "2025", end: "Present", bullets: ["Forecast demand"] }], education: [], projects: [], skills: ["SQL", "Python"] };
  reply(JSON.stringify(parsed));
  const view = await send({ type: "parseResume", base64: "QUJD", name: "ds.pdf", profileId: "ds" }, extSender);
  assert.equal(view.profileName, "DS");
  assert.deepEqual(view.experience.map((e) => e.title), ["Data Intern", "Analyst"]);
  assert.equal(store.profile.experience.length, 3, "Data Intern matched, Analyst added");
  assert.deepEqual(profileOf("pm").picks.experience, ["x1"], "the other profile is untouched");
  // Again: nothing new.
  reply(JSON.stringify(parsed));
  await send({ type: "parseResume", base64: "QUJD", name: "ds.pdf", profileId: "ds" }, extSender);
  assert.equal(store.profile.experience.length, 3);
  // A new profile from the resume.
  reply(JSON.stringify(parsed));
  const made = await send({ type: "parseResume", base64: "QUJD", name: "ds.pdf", newProfileName: "Analytics" }, extSender);
  assert.equal(made.profileName, "Analytics");
  assert.equal(store.profiles.list.length, 3);
  assert.equal(store.profiles.active, "pm", "not switched to by itself");
  // Without a target (a CV): only read, nothing picked.
  reply(JSON.stringify(parsed));
  const raw = await send({ type: "parseResume", base64: "QUJD", name: "cv.pdf" }, extSender);
  assert.equal(raw.experience[1].title, "Analyst");
  assert.equal(raw.profileId, undefined);
});

// Re-add resume (and Autofill with tailoring off) after the job's profile changed: the tailored resume
// was made for the other profile, so that profile's own resume goes, with a note saying why.
test("profiles: a tailored resume from another profile isn't attached; the job's profile's resume is", async () => {
  twoProfiles();
  const url = "https://jobs.lever.co/acme/ra1";
  store[artKey(url)] = { profileId: "pm" };
  captureReply(JSON.stringify({ entries: [{ id: "exp:0", bullets: ["Ran 30 user interviews"] }], notes: [] }));
  await send({ type: "tailor", url, job: { title: "Product Manager Intern", company: "Acme", description: "Interviews" } }, pageOf(url));
  assert.equal(store[artKey(url)].tailoredProfileId, "pm");
  assert.equal((await send({ type: "getResumeFile", url }, pageOf(url))).tailored, true, "same profile: the tailored one");
  await send({ type: "setJobProfile", url, profileId: "ds" }, extSender);
  const file = await send({ type: "getResumeFile", url }, pageOf(url));
  assert.equal(file.tailored, false);
  assert.match(Buffer.from(file.base64, "base64").toString("latin1"), /Data Intern/, "DS's resume, built from DS's entries");
  assert.match(file.note, /another profile/);
  assert.equal((await send({ type: "getArtifacts", url }, pageOf(url))).tailoredStale, true);
  // A tailored resume the user edited by hand stays theirs.
  store[artKey(url)].tailoredEdited = true;
  assert.equal((await send({ type: "getResumeFile", url }, pageOf(url))).tailored, true);
});

// The side panel's queue rows score each job with the row's profile, never its best fit.
test("profiles: matchScore from OpenApply's pages uses the profileId it's given", async () => {
  twoProfiles();
  const url = "https://jobs.lever.co/acme/ms1";
  captureReply(JSON.stringify({ score: 64, verdict: "stretch", strengths: [], gaps: [] }));
  await send({ type: "matchScore", url, job: { title: "Data Scientist Intern", company: "Acme" }, profileId: "pm" }, extSender);
  assert.equal(store[artKey(url)].profileId, "pm", "the row's profile, not DS (best fit)");
  // Without one: best fit.
  const url2 = "https://jobs.lever.co/acme/ms2";
  captureReply(JSON.stringify({ score: 64, verdict: "stretch", strengths: [], gaps: [] }));
  await send({ type: "matchScore", url: url2, job: { title: "Data Scientist Intern", company: "Acme" } }, extSender);
  assert.equal(store[artKey(url2)].profileId, "ds");
  // An unknown id falls back to the usual order.
  const url3 = "https://jobs.lever.co/acme/ms3";
  captureReply(JSON.stringify({ score: 64, verdict: "stretch", strengths: [], gaps: [] }));
  await send({ type: "matchScore", url: url3, job: { title: "Data Scientist Intern", company: "Acme" }, profileId: "gone" }, extSender);
  assert.equal(store[artKey(url3)].profileId, "ds");
});

// The same for cover letters: one written for another profile isn't attached (Autofill then writes a
// new one when it may), and getArtifacts says it's out of date. One the user edited stays theirs.
test("profiles: a cover letter from another profile isn't attached; an edited one is", async () => {
  twoProfiles();
  const url = "https://jobs.lever.co/acme/cl1";
  store[artKey(url)] = { profileId: "pm" };
  captureReply(JSON.stringify({ paragraphs: ["Opening.", "Closing."] }));
  await send({ type: "coverLetter", url, job: { title: "Product Manager Intern", company: "Acme" } }, extSender);
  assert.equal(store[artKey(url)].coverLetterProfileId, "pm");
  assert.ok(await send({ type: "getCoverLetterFile", url }, pageOf(url)), "same profile: attached");
  assert.equal((await send({ type: "getArtifacts", url }, pageOf(url))).coverLetterStale, undefined);
  await send({ type: "setJobProfile", url, profileId: "ds" }, extSender);
  assert.equal(await send({ type: "getCoverLetterFile", url }, pageOf(url)), null, "another profile's letter: nothing");
  assert.equal((await send({ type: "getArtifacts", url }, pageOf(url))).coverLetterStale, true);
  // Letters from before (no coverLetterProfileId) aren't another profile's.
  delete store[artKey(url)].coverLetterProfileId;
  assert.ok(await send({ type: "getCoverLetterFile", url }, pageOf(url)));
  store[artKey(url)].coverLetterProfileId = "pm";
  // A hand edit is the user's own words: attached whatever the profile.
  await send({ type: "saveArtifacts", url, patch: { coverLetter: store[artKey(url)].coverLetter + "\nP.S." } }, extSender);
  assert.equal(store[artKey(url)].coverLetterEdited, true);
  store[artKey(url)].coverLetterProfileId = "pm";
  assert.ok(await send({ type: "getCoverLetterFile", url }, pageOf(url)), "edited: attached");
});

// Review Focus 1: an update with "Tailor from CV" on but no CV keeps resume-mode tailored resumes.
test("update: tailorFromCv on without a CV doesn't make resume-mode tailored resumes stale", async () => {
  delete store.profiles;
  store.settings = { ...SETTINGS, tailorFromCv: true };
  store.profile = {
    firstName: "Ann", lastName: "Lee", email: "ann@example.com",
    experience: [{ title: "Data Intern", company: "Contoso", start: "2024", end: "2024", bullets: ["Built dashboards in SQL"] }],
    education: [], projects: [], other: [], skills: [{ label: "", items: ["SQL"] }], preferences: { roles: [] },
  };
  store.documents = [{ id: "d1", kind: "resume", name: "r", base64: "UkU=", isDefault: true }];
  const url = "https://jobs.lever.co/acme/up1";
  store[artKey(url)] = { tailoredText: "Ann Lee\n## Experience\n- x", tailoredPdf: "UA==", tailoredMode: "resume" };
  const art = await send({ type: "getArtifacts", url }, pageOf(url));
  assert.equal(art.tailoredStale, undefined);
  assert.equal(store.settings.tailorFromCv, false);
});

// The content script names its job's address (an adapter's jobUrl(), e.g. SuccessFactors'), so the
// profile it fills with is the one Tailor and the resume upload use. Only on the sender's own site.
test("profiles: a content script's getProfile uses its jobUrl on the same site only", async () => {
  twoProfiles();
  const page = "https://career4.successfactors.com/careers?company=nw&session=abc";
  const job = "https://career4.successfactors.com/careers?company=nw&career_job_req_id=77";
  store[artKey(job)] = { profileId: "ds" };
  store[artKey(page)] = { profileId: "pm" };
  assert.equal((await send({ type: "getProfile", url: job }, pageOf(page))).profileName, "DS", "same site: the job's address");
  const other = "https://evil.example.com/careers?company=nw&career_job_req_id=77";
  store[artKey(other)] = { profileId: "ds" };
  assert.equal((await send({ type: "getProfile", url: other }, pageOf(page))).profileName, "Product", "another site: the page's own address");
  assert.equal((await send({ type: "getProfile", url: "http://career4.successfactors.com/x" }, pageOf(page))).profileName, "Product", "not https: ignored");
  const view = await send({ type: "getProfile", url: job }, pageOf(page));
  assert.ok(!("resumePdf" in view) && !("cv" in view) && !("answers" in view));
});

// ---------- Tailored resumes as docs ----------
const pdfLatin = (b64) => Buffer.from(b64, "base64").toString("latin1");

test("resume-mode tailoring keeps a doc: the profile's entries, new bullets only", async () => {
  store.settings = SETTINGS;
  store.profile = await withResumeText(structured());
  captureReply(JSON.stringify({ entries: [{ id: "exp:0", bullets: ["Built a ranking model in PyTorch", "Wrote Python data pipelines"] }], notes: [] }));
  const art = await send({ type: "tailor", url: "https://jobs.lever.co/acme/d1", job: { title: "ML Intern", company: "Acme", description: "PyTorch" } });
  const exp = art.tailoredDoc.sections.find((s) => s.key === "experience").entries;
  assert.deepEqual(exp.map((e) => [e.fields.title, e.fields.company]), [["ML Intern", "IPick"], ["Tutor", "Kumon"]]);
  assert.deepEqual(exp[0].bullets, ["Built a ranking model in PyTorch", "Wrote Python data pipelines"]);
  assert.ok(art.tailoredTemplate);
  assert.equal(art.tailoredSize, null);
  assert.match(art.tailoredText, /- Built a ranking model in PyTorch/);
});

test("an edited tailored doc is saved as the user's: text and PDF follow it, a template change doesn't redraw it", async () => {
  store.settings = SETTINGS;
  store.profile = await withResumeText(structured());
  const url = "https://jobs.lever.co/acme/d2";
  captureReply(JSON.stringify({ entries: [{ id: "exp:0", bullets: ["Built a ranking model in PyTorch", "Wrote Python data pipelines"] }], notes: [] }));
  const art = await send({ type: "tailor", url, job: { title: "ML Intern", company: "Acme", description: "PyTorch" } });
  const doc = structuredClone(art.tailoredDoc);
  doc.sections.find((s) => s.key === "experience").entries[0].bullets[0] = "Shipped a **ranking** model to 2M users";
  const saved = await send({ type: "saveArtifacts", url, patch: { tailoredDoc: doc } });
  assert.equal(saved.tailoredEdited, true);
  assert.match(saved.tailoredText, /- Shipped a \*\*ranking\*\* model to 2M users/);
  assert.match(pdfLatin(saved.tailoredPdf), /Shipped a/);
  store.profiles.list[0].template = "jakes";
  const file = await send({ type: "getResumeFile", url });
  assert.equal(file.base64, saved.tailoredPdf);
});

test("an older tailored resume (text only) gains a doc when read; its PDF stays", async () => {
  store.settings = SETTINGS;
  store.profile = await withResumeText(structured());
  const url = "https://jobs.lever.co/acme/d3";
  const text = "Ann Lee\nann@example.com | 555-0100\n## Experience\n### ML Intern | IPick | 2025 - Present\n- Used C++ and __init__";
  await send({ type: "saveArtifacts", url, patch: { tailoredText: text } });
  const key = artKey(url);
  const pdf = store[key].tailoredPdf;
  delete store[key].tailoredDoc;
  const art = await send({ type: "getArtifacts", url });
  assert.ok(art.tailoredDoc);
  assert.deepEqual(art.tailoredDoc.sections[0].entries[0].bullets, ["Used C++ and \\_\\_init\\_\\_"]);
  assert.equal(store[key].tailoredPdf, pdf);
});

// ---------- Autopilot's tab only runs the queued job ----------
// A run's tab (or a tab left open for the user) is the run's, but a page in it that isn't the queued
// job's (a "similar jobs" link, another posting) is never filled, stepped, or submitted as that job.
const expire = (i = 0) => (store.queue.items[i].openUntil = 0); // the run's own moves are long over

test("the run's tab doesn't fill, step, or submit a page that isn't the queued job's", async () => {
  store.queue = { items: items("https://jobs.lever.co/acme/1"), running: false, currentIndex: -1, tabId: null };
  const q = await send({ type: "queueStart" });
  const job = { tab: { id: q.tabId }, url: "https://jobs.lever.co/acme/1/apply" };
  assert.equal((await send({ type: "contentReady", url: job.url }, job)).autoRun, true, "the job's form runs");
  expire();
  const other = { tab: { id: q.tabId }, url: "https://jobs.lever.co/acme/2" };
  assert.equal((await send({ type: "contentReady", url: other.url }, other)).autoRun, false, "another job opened in the run's tab doesn't");
  assert.match((await send({ type: "getQueue" })).items[0].note, /another page/, "Autopilot says why it stopped");
  assert.equal(await send({ type: "queueRun", click: true }, other), false, "never steps or submits there");
  await send({ type: "filled", url: other.url, job: { title: "Other" }, summary: { missing: [] } }, other);
  let item = (await send({ type: "getQueue" })).items[0];
  assert.deepEqual([item.status, item.title], ["running", undefined], "Autofill pressed there isn't the queued job's");
  await send({ type: "submitted", url: other.url, job: { title: "Other", company: "Acme" } }, other);
  const after = await send({ type: "getQueue" });
  assert.deepEqual([after.items[0].status, after.currentIndex, after.running], ["running", 0, true], "a submit there doesn't count for the queued job");
  assert.ok(store.tracker.some((a) => a.url === other.url && a.status === "Applied"), "but it's still tracked as its own job");
  assert.equal((await send({ type: "contentReady", url: job.url }, job)).autoRun, true, "back on the job, it runs again");
  item = (await send({ type: "getQueue" })).items[0];
  assert.deepEqual([item.note, item.strayed], [undefined, undefined]);
  assert.equal(await send({ type: "queueRun" }, job), true);
});

test("the run's own moves count as the job: the link's redirect, Apply, its clicks, and a sign-in", async () => {
  store.queue = { items: items("https://acme.com/careers/swe"), running: false, currentIndex: -1, tabId: null };
  const q = await send({ type: "queueStart" });
  const at = (url) => ({ tab: { id: q.tabId }, url });
  const ready = async (url) => (await send({ type: "contentReady", url }, at(url))).autoRun;
  // Right after the run opens the link, it may redirect to the job site.
  assert.equal(await ready("https://boards.greenhouse.io/acme/jobs/9"), true, "the redirect is the job's");
  assert.ok(store.queue.items[0].openUntil <= Date.now() + 15000, "after which the window closes soon");
  expire();
  assert.equal(await ready("https://boards.greenhouse.io/acme/jobs/9"), true, "a page it has been on stays the job's");
  assert.equal(await ready("https://www.acme.com/apply/swe"), false, "a new address later isn't");
  // Apply (queueExpect) or a Next / Submit press (queueRun click) from the job's page opens it again.
  await send({ type: "queueExpect" }, at("https://boards.greenhouse.io/acme/jobs/9"));
  assert.equal(await ready("https://www.acme.com/apply/swe"), true, "where Apply led is the job's");
  expire();
  await send({ type: "queueExpect" }, at("https://jobs.lever.co/elsewhere/3"));
  assert.equal(store.queue.items[0].openUntil, 0, "a page that isn't the job's can't open it");
  assert.equal(await send({ type: "queueRun", click: true }, at("https://www.acme.com/apply/swe")), true);
  assert.equal(await ready("https://www.acme.com/thanks"), true, "the page its own click loads is the job's");
  expire();
  // A sign-in the user does: the page the site sends them back to may take a while.
  await send({ type: "queueExpect", sign: true }, at("https://www.acme.com/apply/swe"));
  assert.ok(store.queue.items[0].openUntil > Date.now() + 20 * 60 * 1000, "up to 30 minutes");
  assert.equal(await ready("https://acme.icims.com/jobs/77/swe/candidate"), true);
});

test("a tab left open for the user fills only its own job, not one browsed to later", async () => {
  store.settings = { ...SETTINGS, queueMoveOn: true };
  store.queue = { items: items("https://a.myworkdayjobs.com/job/1", "https://b.myworkdayjobs.com/job/2"), running: false, currentIndex: -1, tabId: null };
  const q = await send({ type: "queueStart" });
  const parkedTab = q.tabId;
  const page = (url) => ({ tab: { id: parkedTab }, url });
  await send({ type: "filled", url: "https://a.myworkdayjobs.com/job/1", job: {}, summary: { missing: ["Phone*"] } }, page("https://a.myworkdayjobs.com/job/1"));
  assert.ok(await until(async () => (await send({ type: "getQueue" })).currentIndex === 1));
  expire(0);
  const other = "https://c.myworkdayjobs.com/job/5";
  assert.equal((await send({ type: "contentReady", url: other }, page(other))).autoRun, false, "another job in that tab isn't filled");
  await send({ type: "submitted", url: other, job: {} }, page(other));
  assert.equal((await send({ type: "getQueue" })).items[0].status, "review", "nor counted as the parked job");
  assert.equal((await send({ type: "contentReady", url: "https://a.myworkdayjobs.com/job/1" }, page("https://a.myworkdayjobs.com/job/1"))).autoRun, "apply", "its own job still is");
});
