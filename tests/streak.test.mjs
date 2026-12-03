// Streak counting across a daylight saving change. Pinned to a US time zone, so it gets its own file.
process.env.TZ = "America/Los_Angeles";
import { test } from "node:test";
import assert from "node:assert/strict";

globalThis.chrome = { storage: { local: { get: async () => ({}), set: async () => {} } } };
const { computeStreak, STREAK_VIEWS } = await import("../src/lib/storage.js");

const views = Array.from({ length: STREAK_VIEWS }, (_, i) => "job" + i);

test("#47 a DST change doesn't skip a day in the streak", () => {
  // Clocks went forward on Sunday 2026-03-08, a 23-hour day.
  const activity = { "2026-03-07": views, "2026-03-08": views, "2026-03-09": views };
  const justAfterMidnight = new Date(2026, 2, 9, 0, 30).getTime();
  assert.equal(computeStreak(activity, [], justAfterMidnight).streak, 3);
  // A missed DST day breaks the streak (it isn't stepped over).
  const gap = { "2026-03-07": views, "2026-03-09": views };
  assert.equal(computeStreak(gap, [], justAfterMidnight).streak, 1);
  // Today not done yet: counts back from yesterday.
  assert.equal(computeStreak({ "2026-03-07": views, "2026-03-08": views }, [], justAfterMidnight).streak, 2);
});
