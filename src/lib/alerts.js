// Job alerts (pure): which new jobs are worth a notification, what it says, and the seen list.
// background.js runs the check every 6 hours (checkJobAlerts); nothing here touches chrome.*.

import { groupOpenings, matchesPrefs, relevance, roleMatchers, degreeFits } from "./jobs.js";
import { jobKey, pathJobKey } from "./storage.js";

export const SEEN_CAP = 20000;

// A job is remembered by its link, not its id: the same posting moves between ids when a list
// starts carrying a followed company's job (the lists win the dedupe).
export const seenKey = (j) => (j?.url ? jobKey(j.url) : j?.id) || "";
// Seen before: under its key, or the address key seen lists kept before posting ids (Dec 2026),
// so the update doesn't alert every job again.
const wasSeen = (seen, j) => seen.has(seenKey(j)) || (!!j?.url && seen.has(pathJobKey(j.url)));
const squash = (s) => String(s || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

// New jobs worth an alert: unseen, not applied to, not hidden, one per role posted several times.
// followed: any new role at a followed company. matches: a title naming one of the user's roles that
// passes their job type / category filters (none without roles: the relevance score alone rates
// almost everything well when no preferences are set). A followed company's job that a list carries
// still counts as followed, by its company name (followedNames).
// knownSrcs: the sources the last check had (null: all known). A source new since then (a company
// just followed, a list just turned on or moved) is remembered silently, not alerted all at once.
// degreeLevel: the user's; a job requiring a higher degree never alerts (null: no filtering).
export function newAlertJobs({ jobs = [], seen = new Set(), prefs = {}, isApplied = () => false, hidden = new Set(), knownSrcs = null, followedNames = [], srcOf = (j) => j.src, degreeLevel = null }) {
  const known = (j) => !knownSrcs || !srcOf(j) || knownSrcs.has(srcOf(j));
  const fresh = groupOpenings(jobs.filter((j) => j?.id && known(j) && !wasSeen(seen, j) && !hidden.has(j.id) && !isApplied(j) && degreeFits(j, degreeLevel)));
  const roles = roleMatchers(prefs);
  const names = new Set(followedNames.map(squash).filter(Boolean));
  const isFollowed = (j) => j.source === "followed" || names.has(squash(j.company));
  const byRelevance = (a, b) => relevance(b, prefs) - relevance(a, prefs);
  const followed = fresh.filter(isFollowed).sort(byRelevance);
  const matches = roles.any
    ? fresh.filter((j) => !isFollowed(j) && roles.whole.some((re) => re.test(String(j.title || "").toLowerCase())) && matchesPrefs(j, prefs)).sort(byRelevance)
    : [];
  return { followed, matches };
}

const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

// { title, message } for the one notification of a check, or null when there's nothing new.
export function alertText({ followed = [], matches = [] }) {
  const n = followed.length + matches.length;
  if (!n) return null;
  let title;
  if (!matches.length) title = followed.length === 1 ? "1 new job at a company you follow" : `${n} new jobs at companies you follow`;
  else if (!followed.length) title = plural(n, "new match", "new matches");
  else {
    const companies = new Set(followed.map((j) => j.company));
    const incl = companies.size === 1 ? `${followed.length} at ${followed[0].company} (followed)` : `${followed.length} from companies you follow`;
    title = `${plural(n, "new match", "new matches")}, incl. ${incl}`;
  }
  const top = followed[0] || matches[0];
  const message = `${top.title} · ${top.company}${n > 1 ? `, and ${n - 1} more` : ""}`;
  return { title, message };
}

// The keys of this check's jobs, newest first, capped (the oldest dropped).
export function nextSeen(prev = [], jobs = []) {
  const keys = [...jobs].filter((j) => j?.id).sort((a, b) => (b.posted || 0) - (a.posted || 0)).map(seenKey);
  return [...new Set(keys)].filter(Boolean).slice(0, SEEN_CAP);
}

// Matches' For you list: jobs not skipped (hidden, tracked, applied), one per role, ranked. Jobs the
// last alert named (isFresh) come first, even outside the job type / category filters, so a followed
// company's alert always leads to its job.
// A job above the user's degree level (degreeLevel) is left out, fresh or not.
export function forYouList(all = [], { prefs = {}, skip = () => false, isFresh = () => false, limit = 300, degreeLevel = null } = {}) {
  return groupOpenings(all.filter((j) => !skip(j) && degreeFits(j, degreeLevel) && (isFresh(j) || matchesPrefs(j, prefs))))
    .map((j) => ({ j, s: relevance(j, prefs), f: isFresh(j) || (j.openings || []).some(isFresh) ? 1 : 0 }))
    .sort((a, b) => b.f - a.f || b.s - a.s || b.j.posted - a.j.posted)
    .slice(0, limit)
    .map((x) => x.j);
}
