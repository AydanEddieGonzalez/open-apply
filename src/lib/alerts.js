// Job alerts (pure): which new jobs are worth a notification, what it says, and the seen list.
// background.js runs the check every 6 hours (checkJobAlerts); nothing here touches chrome.*.

import { groupOpenings, matchesPrefs, relevance, roleMatchers } from "./jobs.js";

export const SEEN_CAP = 20000;

// New jobs worth an alert: unseen, not applied to, not hidden, one per role posted several times.
// followed: any new role at a followed company. matches: a title naming one of the user's roles that
// passes their job type / category filters (none without roles: the relevance score alone rates
// almost everything well when no preferences are set).
export function newAlertJobs({ jobs = [], seen = new Set(), prefs = {}, isApplied = () => false, hidden = new Set() }) {
  const fresh = groupOpenings(jobs.filter((j) => j?.id && !seen.has(j.id) && !hidden.has(j.id) && !isApplied(j)));
  const roles = roleMatchers(prefs);
  const byRelevance = (a, b) => relevance(b, prefs) - relevance(a, prefs);
  const followed = fresh.filter((j) => j.source === "followed").sort(byRelevance);
  const matches = roles.any
    ? fresh.filter((j) => j.source !== "followed" && roles.whole.some((re) => re.test(String(j.title || "").toLowerCase())) && matchesPrefs(j, prefs)).sort(byRelevance)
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

// The ids of this check's jobs, newest first, capped (the oldest dropped).
export function nextSeen(prev = [], jobs = []) {
  const ids = [...jobs].filter((j) => j?.id).sort((a, b) => (b.posted || 0) - (a.posted || 0)).map((j) => j.id);
  return [...new Set(ids)].slice(0, SEEN_CAP);
}
