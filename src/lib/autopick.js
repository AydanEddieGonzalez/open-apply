// Autopilot's "Add best matches": which jobs to score, and which to pick once scored. Pure, so the
// dashboard does the fetching (postings, saved AI scores) and this decides.

import { relevance, matchesPrefs, groupOpenings, degreeFits } from "./jobs.js";
import { jobKey } from "./storage.js";
import { appliedMatcher } from "./tracker.js";

// The jobs worth scoring: your matches (fit your preferences, not hidden, not already tracked or
// queued, not applied to under another link), best by relevance first, at most `limit`. A role
// posted several times counts once (its newest posting).
// degreeLevel: the user's (userDegreeLevel); a job requiring more is left out. null: no filtering.
export function candidates({ jobs = [], tracker = [], hidden = [], queue = [], prefs = {}, limit = 30, degreeLevel = null }) {
  const skip = new Set([...tracker.map((a) => jobKey(a.url)), ...queue.map((i) => jobKey(i.url))]);
  const hide = new Set(hidden);
  const applied = appliedMatcher(tracker, jobKey);
  return groupOpenings(jobs.filter((j) => j?.url && !hide.has(j.id) && !skip.has(jobKey(j.url)) && !applied(j) && matchesPrefs(j, prefs) && degreeFits(j, degreeLevel)))
    .map((j) => ({ j, r: relevance(j, prefs) }))
    .sort((a, b) => b.r - a.r || (b.j.posted || 0) - (a.j.posted || 0))
    .slice(0, limit)
    .map((x) => x.j);
}

// How many to score for n picks: enough to choose from, without fetching hundreds of postings.
export const poolSize = (n) => Math.min(60, Math.max(20, n * 3));

// scored: [{ job, score, ai }] (score null when it couldn't be scored). The n best at or above min,
// best first; ties go to the AI score, then the newer posting.
export function pickBest(scored = [], { n = 10, min = 0 } = {}) {
  return scored
    .filter((s) => typeof s.score === "number" && s.score >= min)
    .sort((a, b) => b.score - a.score || (b.ai ? 1 : 0) - (a.ai ? 1 : 0) || (b.job.posted || 0) - (a.job.posted || 0))
    .slice(0, n);
}
