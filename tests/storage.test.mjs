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

test("document saves land in order, and the profile mirrors the last one's default resume", async () => {
  const doc = (id, base64) => ({ id, kind: "resume", name: id + ".pdf", base64, isDefault: true });
  await Promise.all([S.saveDocuments([doc("one", "AAA")]), S.saveDocuments([doc("two", "BBB")])]);
  assert.equal(store.documents[0].id, "two");
  assert.deepEqual(store.profile.resumePdf, { name: "two.pdf", base64: "BBB" });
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
});

test("updateProfile writes only real changes, the resume PDF included", async () => {
  store.profile = { ...structuredClone(S.DEFAULT_PROFILE), firstName: "A", resumePdf: { name: "r.pdf", base64: "X".repeat(100000) } };
  await S.updateProfile((p) => p);
  await S.updateProfile((p) => ({ ...p }));
  await S.updateProfile((p) => ({ ...p, resumePdf: { ...p.resumePdf } }));
  assert.equal(writes, 0, "same profile: no write");
  await S.updateProfile((p) => ({ ...p, resumePdf: { ...p.resumePdf, base64: "X".repeat(99999) + "Y" } }));
  assert.equal(writes, 1, "a changed PDF is written");
  await S.updateProfile((p) => ({ ...p, resumePdf: { ...p.resumePdf, name: "s.pdf" } }));
  assert.equal(writes, 2, "a renamed PDF is written");
  await S.updateProfile((p) => ({ ...p, resumePdf: null }));
  assert.equal(writes, 3, "a removed PDF is written");
  await S.updateProfile((p) => ({ ...p, resumePdf: null }));
  assert.equal(writes, 3);
  await S.updateProfile((p) => {
    p.firstName = "B"; // changed in place
    return p;
  });
  assert.equal(writes, 4, "a change made in place is still seen");
  assert.equal(store.profile.firstName, "B");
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
