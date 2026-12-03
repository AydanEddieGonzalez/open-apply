// Background service worker tests: loads src/background.js against an in-memory fake of the
// chrome.* APIs it uses, then drives it through its message router like the UI does.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

let store = {};
let tabs = new Map();
let nextTabId = 1;
let messageListener;
const updatedListeners = new Set();
const removedListeners = [];
const injected = [];
let allUrls = false;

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
  sidePanel: { setPanelBehavior: async () => {} },
  storage: {
    local: {
      get: async (k) => (k == null ? structuredClone(store) : typeof k === "string" ? (k in store ? { [k]: structuredClone(store[k]) } : {}) : Object.fromEntries(k.filter((x) => x in store).map((x) => [x, structuredClone(store[x])]))),
      set: async (o) => Object.assign(store, structuredClone(o)),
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
  permissions: { contains: async () => allUrls },
  scripting: {
    insertCSS: async () => {},
    executeScript: async ({ target }) => injected.push(target.tabId),
  },
};

await import("../src/background.js");

// Sends a message through the real router; `sender` defaults to an extension page.
function send(msg, sender = {}) {
  return new Promise((resolve, reject) => {
    messageListener(msg, sender, (res) => (res.ok ? resolve(res.data) : reject(new Error(res.error))));
  });
}

beforeEach(() => {
  store = {};
  tabs = new Map();
  updatedListeners.clear();
  injected.length = 0;
  allUrls = false;
});

const items = (...urls) => urls.map((url) => ({ url, status: "pending" }));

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

test("#12 pause and restart picks the interrupted job back up; errors get retried", async () => {
  store.queue = { items: items("https://a.co/1", "https://a.co/2"), running: false, currentIndex: -1, tabId: null };
  await send({ type: "queueStart" });
  let q = await send({ type: "queueStop" });
  assert.equal(q.items[0].status, "pending");
  q = await send({ type: "queueStart" });
  assert.equal(q.items[q.currentIndex].url, "https://a.co/1");
  assert.equal(q.items[0].status, "running");

  store.queue = { items: [{ url: "https://a.co/9", status: "error", error: "boom" }], running: false, currentIndex: -1, tabId: null };
  q = await send({ type: "queueStart" });
  assert.equal(q.items[0].status, "running");
  assert.equal(q.items[0].error, undefined);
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
  const sender = { tab: { id: q.tabId } };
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
