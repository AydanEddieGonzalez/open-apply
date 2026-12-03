// Inbox check runner against an in-memory chrome.storage and fake Gmail / Anthropic fetches.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

let store = {};
globalThis.chrome = {
  storage: {
    local: {
      get: async (k) => (k == null ? structuredClone(store) : typeof k === "string" ? (k in store ? { [k]: structuredClone(store[k]) } : {}) : Object.fromEntries(k.filter((x) => x in store).map((x) => [x, structuredClone(store[x])]))),
      set: async (o) => Object.assign(store, structuredClone(o)),
    },
  },
};

const { runInboxCheck, findAccounts } = await import("../src/lib/inbox-run.js");
const { getTracker, getInboxState } = await import("../src/lib/storage.js");
const fixture = (n) => readFileSync(new URL(`./fixtures/${n}`, import.meta.url), "utf8");
const FEED = fixture("gmail-feed.xml");
const PRINT = fixture("gmail-print.html");
const URL_ACME = "https://boards.greenhouse.io/acme/jobs/1";

let gmailCalls;
let aiCalls;
let aiAnswer;
const feeds = {}; // index -> xml
const gmail = async (url) => {
  gmailCalls.push(url);
  const m = url.match(/\/u\/(\d)\/feed\/atom/);
  if (m) return { ok: true, text: async () => feeds[m[1]] ?? "<html>Sign in</html>" };
  return { ok: true, text: async () => PRINT };
};

beforeEach(() => {
  gmailCalls = [];
  aiCalls = 0;
  aiAnswer = { jobUrl: URL_ACME, stage: "Rejected", confidence: "high", reason: "Declined." };
  for (const k of Object.keys(feeds)) delete feeds[k];
  feeds[0] = FEED;
  store = {
    settings: { inboxCheck: true, inboxAccount: { index: 0, address: "you@example.com" }, keys: { anthropic: "k" } },
    tracker: [{ url: URL_ACME, title: "SWE Intern", company: "Acme & Co", status: "Applied", appliedAt: 1, createdAt: 1, history: [{ status: "Applied", at: 1 }] }],
  };
  globalThis.fetch = async () => {
    aiCalls++;
    const text = typeof aiAnswer === "string" ? aiAnswer : JSON.stringify(aiAnswer);
    return { ok: true, status: 200, json: async () => ({ stop_reason: "end_turn", content: [{ type: "text", text }] }) };
  };
});

const run = () => runInboxCheck({ fetchFn: gmail, now: 1000 });

test("moves a matched job and flags it", async () => {
  const last = await run();
  assert.equal(last.ok, true);
  assert.equal(last.moved, 1);
  const [app] = await getTracker();
  assert.equal(app.status, "Rejected");
  assert.equal(app.aiChecks.length, 1);
  const h = app.history[app.history.length - 1];
  assert.equal(h.status, "Rejected");
  assert.equal(h.ai, true);
  assert.equal(app.historyExtra, undefined);
  assert.equal((await getInboxState()).seenAt, 0);
  assert.ok(gmailCalls.every((u) => !u.includes("view=pt") || u.includes("th=18c2f0a1b2c3d4e5")));
});

test("unmatched email is never opened or sent to the AI", async () => {
  feeds[0] = FEED.replace(/<entry>.*?<\/entry>/, "").replace(/sam@example\.org/, "friend@example.org");
  const last = await run();
  assert.equal(last.found, 0);
  assert.ok(!gmailCalls.some((u) => u.includes("view=pt")));
  assert.equal(aiCalls, 0);
});

test("an email is classified once", async () => {
  await run();
  await run();
  assert.equal(aiCalls, 1);
});

test("low confidence moves nothing", async () => {
  aiAnswer = { ...aiAnswer, confidence: "low" };
  const last = await run();
  assert.equal(last.moved, 0);
  const [app] = await getTracker();
  assert.equal(app.status, "Applied");
  assert.equal(app.aiChecks, undefined);
});

test("signed-out feed", async () => {
  delete feeds[0];
  const before = JSON.stringify(await getTracker());
  const last = await run();
  assert.equal(last.ok, false);
  assert.equal(last.error, "Couldn't reach Gmail. Are you signed in?");
  assert.equal(JSON.stringify(await getTracker()), before);
});

test("malformed AI answer moves nothing and marks processed", async () => {
  aiAnswer = "not json at all";
  const last = await run();
  assert.equal(last.moved, 0);
  assert.equal(last.error, "Couldn't sort a reply with AI this time.");
  assert.ok(last.detail);
  assert.equal((await getTracker())[0].status, "Applied");
  assert.ok((await getInboxState()).processed.includes("18c2f0a1b2c3d4e5"));
  await run();
  assert.equal(aiCalls, 1);
});

test("no AI key moves nothing", async () => {
  store.settings.keys.anthropic = "";
  const last = await run();
  assert.equal(last.moved, 0);
  assert.equal(last.error, "Add an AI key in Settings so replies can be sorted.");
  assert.equal(aiCalls, 0);
  assert.equal((await getTracker())[0].status, "Applied");
  const { processed } = await getInboxState();
  assert.ok(!processed.includes("18c2f0a1b2c3d4e5"));
  assert.ok(processed.includes("18c2f0a1b2c3d4e6"));
});

test("account reordered is found again by address", async () => {
  feeds[1] = FEED;
  feeds[0] = FEED.replace("you@example.com", "other@example.com");
  const last = await run();
  assert.equal(last.moved, 1);
  assert.equal(store.settings.inboxAccount.index, 1);
  assert.ok(gmailCalls.some((u) => u.includes("/u/1/?ui=2&view=pt")));
});

test("account gone", async () => {
  feeds[0] = FEED.replace("you@example.com", "other@example.com");
  const last = await run();
  assert.equal(last.error, "The Gmail account you picked isn't signed in.");
});

test("off means no fetch", async () => {
  store.settings.inboxCheck = false;
  const last = await run();
  assert.deepEqual([last.ok, last.error], [false, "Inbox check is off."]);
  assert.equal(gmailCalls.length, 0);
});

test("findAccounts de-duplicates by address", async () => {
  feeds[1] = FEED;
  feeds[2] = FEED.replace("you@example.com", "b@example.com");
  const found = await findAccounts(gmail);
  assert.deepEqual(found, [{ index: 0, address: "you@example.com" }, { index: 2, address: "b@example.com" }]);
});
