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
let aiPrompts; // the prompt text of every AI call
let onAi; // runs inside the AI call, before it answers (to change the tracker meanwhile)
let aiResponse; // replaces the whole AI response when set
const feeds = {}; // index -> xml
const prints = {}; // thread id -> print view html (default: the fixture)
const gmail = async (url) => {
  gmailCalls.push(url);
  const m = url.match(/\/u\/(\d)\/feed\/atom/);
  if (m) return { ok: true, text: async () => feeds[m[1]] ?? "<html>Sign in</html>" };
  const th = decodeURIComponent((url.match(/[?&]th=([^&]+)/) || [])[1] || "");
  return { ok: true, text: async () => prints[th] ?? PRINT };
};
// A feed with these entries ({ id, fromName, fromEmail, subject, snippet }).
const feedOf = (entries) =>
  `<feed><title>Gmail - Inbox for you@example.com</title>${entries.map((e) =>
    `<entry><title>${e.subject}</title><summary>${e.snippet || ""}</summary><link rel="alternate" href="https://mail.google.com/mail?account_id=you@example.com&amp;message_id=${e.id}&amp;view=conv" /><issued>2026-12-03T10:00:00Z</issued><author><name>${e.fromName || ""}</name><email>${e.fromEmail}</email></author></entry>`
  ).join("")}</feed>`;

beforeEach(() => {
  gmailCalls = [];
  aiCalls = 0;
  aiAnswer = { jobUrl: URL_ACME, stage: "Rejected", confidence: "high", reason: "Declined." };
  aiPrompts = [];
  onAi = null;
  aiResponse = null;
  for (const k of Object.keys(feeds)) delete feeds[k];
  for (const k of Object.keys(prints)) delete prints[k];
  feeds[0] = FEED;
  store = {
    settings: { inboxCheck: true, inboxAccount: { index: 0, address: "you@example.com" }, keys: { anthropic: "k" } },
    tracker: [{ url: URL_ACME, title: "SWE Intern", company: "Acme & Co", status: "Applied", appliedAt: 1, createdAt: 1, history: [{ status: "Applied", at: 1 }] }],
  };
  globalThis.fetch = async (url, init) => {
    aiCalls++;
    aiPrompts.push(JSON.parse(init.body).messages[0].content);
    if (onAi) onAi();
    if (aiResponse) return aiResponse();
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

const ACME_ID = "18c2f0a1b2c3d4e5";

test("the move is decided on the job as it is now, not when the email was matched", async () => {
  onAi = () => (store.tracker[0].status = "Accepted"); // the user accepted an offer meanwhile
  let last = await run();
  assert.equal(last.moved, 0);
  let [app] = await getTracker();
  assert.equal(app.status, "Accepted");
  assert.equal(app.aiChecks, undefined);
  assert.ok((await getInboxState()).processed.includes(ACME_ID));

  // Moved forward past what the AI says: no move back.
  store.inbox = { processed: [] };
  store.tracker[0].status = "Applied";
  aiAnswer = { ...aiAnswer, stage: "Screen" };
  onAi = () => (store.tracker[0].status = "Interviewing");
  last = await run();
  assert.equal(last.moved, 0);
  [app] = await getTracker();
  assert.equal(app.status, "Interviewing");
  assert.equal(app.aiChecks, undefined);
});

test("the move's history entry and aiCheck share a time", async () => {
  await run();
  const [app] = await getTracker();
  assert.equal(app.history.at(-1).at, app.aiChecks[0].at);
});

test("a long thread sends its newest part, plus the preview", async () => {
  prints[ACME_ID] = `<html><body>Update on your application to Acme &amp; Co OLDEST_PART ${"filler ".repeat(1500)} NEWEST_DECISION</body></html>`;
  await run();
  assert.equal(aiCalls, 1);
  assert.ok(aiPrompts[0].includes("NEWEST_DECISION"));
  assert.ok(!aiPrompts[0].includes("OLDEST_PART"));
  assert.ok(aiPrompts[0].includes("After careful review"), "the feed snippet goes along");
});

test("a sign-in page instead of the email never reaches the AI", async () => {
  prints[ACME_ID] = "<html><body>Sign in to continue to Gmail</body></html>";
  const last = await run();
  assert.equal(aiCalls, 0);
  assert.equal(last.error, "Couldn't open a reply in Gmail.");
  assert.ok(!(await getInboxState()).processed.includes(ACME_ID));
});

test("an AI provider error leaves the email for the next check", async () => {
  const { retryConfig } = await import("../src/lib/llm.js");
  const delays = retryConfig.delays;
  retryConfig.delays = [1, 1];
  aiResponse = () => ({ ok: false, status: 401, json: async () => ({ error: { message: "invalid x-api-key" } }) });
  let last = await run();
  assert.equal(last.error, "Couldn't sort a reply with AI this time.");
  assert.match(last.detail, /401/);
  assert.ok(!(await getInboxState()).processed.includes(ACME_ID));
  aiResponse = () => {
    throw new TypeError("Failed to fetch");
  };
  last = await run();
  assert.equal(last.error, "Couldn't sort a reply with AI this time.");
  assert.equal(last.detail, "Failed to fetch");
  assert.ok(!(await getInboxState()).processed.includes(ACME_ID));
  aiResponse = null;
  last = await run();
  assert.equal(last.moved, 1);
  assert.equal(aiCalls, 5, "the dropped connection was tried 3 times");
  assert.ok((await getInboxState()).processed.includes(ACME_ID));
  retryConfig.delays = delays;
});

test("an answer in the wrong shape is marked processed", async () => {
  aiAnswer = { verdict: "rejected" };
  const last = await run();
  assert.equal(last.error, "Couldn't sort a reply with AI this time.");
  assert.ok(last.detail);
  assert.ok((await getInboxState()).processed.includes(ACME_ID));
});

test("a company-domain email needs to look like hiring mail before it's opened", async () => {
  const GOOGLE = "https://boards.greenhouse.io/google/jobs/9";
  const INITECH = "https://boards.greenhouse.io/initech/jobs/2";
  store.tracker.push(
    { url: GOOGLE, title: "SWE", company: "Google", status: "Applied", appliedAt: 1, createdAt: 1 },
    { url: INITECH, title: "SWE", company: "Initech", status: "Applied", appliedAt: 1, createdAt: 1 }
  );
  feeds[0] = feedOf([
    { id: "aaa1", fromName: "Google", fromEmail: "no-reply@accounts.google.com", subject: "Security alert", snippet: "A new sign-in on Windows" },
    { id: "bbb2", fromName: "Pat", fromEmail: "recruiter@initech.com", subject: "Interview availability", snippet: "When are you free?" },
  ]);
  prints.bbb2 = "<html><body>Interview availability. Hi, can we set up an interview next week?</body></html>";
  aiAnswer = { jobUrl: INITECH, stage: "Interviewing", confidence: "high", reason: "Scheduling." };
  const last = await run();
  assert.ok(!gmailCalls.some((u) => u.includes("th=aaa1")), "the security alert is never opened");
  assert.ok(gmailCalls.some((u) => u.includes("th=bbb2")));
  assert.equal(aiCalls, 1);
  assert.ok(!aiPrompts[0].includes("Security alert"));
  assert.equal(last.found, 1);
  assert.equal(last.moved, 1);
  assert.ok((await getInboxState()).processed.includes("aaa1"));
  assert.equal((await getTracker()).find((a) => a.url === INITECH).status, "Interviewing");
});

test("an entry whose id isn't a Gmail thread id is skipped", async () => {
  feeds[0] = FEED.replace("message_id=18c2f0a1b2c3d4e5&amp;", "");
  const last = await run();
  assert.equal(last.found, 0);
  assert.ok(!gmailCalls.some((u) => u.includes("view=pt")));
  assert.equal(aiCalls, 0);
});

test("the saved account's feed signed out but it's signed in at another index", async () => {
  delete feeds[0];
  feeds[2] = FEED;
  const last = await run();
  assert.equal(last.moved, 1);
  assert.equal(store.settings.inboxAccount.index, 2);
  assert.ok(gmailCalls.some((u) => u.includes("/u/2/?ui=2&view=pt")));
});

test("the saved account's feed is gone and another account is signed in", async () => {
  delete feeds[0];
  feeds[1] = FEED.replace("you@example.com", "other@example.com");
  const last = await run();
  assert.equal(last.error, "The Gmail account you picked isn't signed in.");
});

// ---------- Outreach: replies from people you emailed ----------
const priya = (status = "Emailed") => ({ id: "c1", name: "Priya Shah", email: "priya.shah@acme.com", source: "https://acme.com/team", status, history: [{ status: "Found", at: 1 }, { status: "Emailed", at: 2 }] });

test("an email from someone you emailed marks them Replied, with no AI key needed", async () => {
  delete store.settings.keys;
  store.tracker[0].contacts = [priya()];
  feeds[0] = feedOf([{ id: "18c2f0a1b2c3d4ff", fromName: "Priya Shah", fromEmail: "Priya.Shah@acme.com", subject: "Re: Hello from a Berkeley student", snippet: "Happy to chat" }]);
  const last = await run();
  assert.equal(last.replies, 1);
  const c = (await getTracker())[0].contacts[0];
  assert.equal(c.status, "Replied");
  assert.deepEqual({ status: c.history.at(-1).status, ai: c.history.at(-1).ai }, { status: "Replied", ai: true });
  assert.equal(c.repliedBy.subject, "Re: Hello from a Berkeley student");
  assert.equal(aiCalls, 0);
});

test("a contact's reply still goes through the job step, and is counted once", async () => {
  store.tracker[0].contacts = [priya()];
  feeds[0] = feedOf([{ id: "18c2f0a1b2c3d4fe", fromName: "Priya Shah", fromEmail: "priya.shah@acme.com", subject: "Your application to Acme & Co", snippet: "We'd like to move forward with other candidates" }]);
  aiAnswer = { jobUrl: URL_ACME, stage: "Rejected", confidence: "high", reason: "Declined." };
  const last = await run();
  assert.equal(last.replies, 1);
  const app = (await getTracker())[0];
  assert.equal(app.status, "Rejected", "the AI still sorted the email for the job");
  assert.equal(app.contacts[0].status, "Replied");
  store.inbox = undefined; // read the same email again
  await run();
  assert.equal((await getTracker())[0].contacts[0].history.filter((h) => h.status === "Replied").length, 1, "no second entry");
});

test("final #3: an Inbox reply you undid isn't marked again on the next check", async () => {
  delete store.settings.keys; // no key: the email stays unprocessed, so it's read again every check
  store.tracker[0].contacts = [priya()];
  feeds[0] = feedOf([{ id: "18c2f0a1b2c3d4fd", fromName: "Priya Shah", fromEmail: "priya.shah@acme.com", subject: "Your application to Acme & Co", snippet: "Let's talk" }]);
  await run();
  const { undoContactReply } = await import("../src/lib/outreach.js");
  const t = await getTracker();
  t[0].contacts[0] = undoContactReply(t[0].contacts[0]);
  store.tracker = t;
  const last = await run();
  assert.equal(last.replies, 0);
  assert.equal((await getTracker())[0].contacts[0].status, "Emailed", "the undo sticks");
});
