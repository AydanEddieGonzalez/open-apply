// Tracker stages, status history, and the numbers behind the pipeline summary and flow chart.
// Pure functions, shared by the dashboard, the side panel, and the background.

// Simplify-style stages, in order. Accepted closes out an offer.
export const STAGES = ["Saved", "Applied", "Screen", "Interviewing", "Offer", "Accepted", "Rejected", "Archived"];

// Older statuses map onto the stages.
const LEGACY = { "In progress": "Saved", "OA / Assessment": "Screen", Withdrawn: "Archived" };
export const normalizeStatus = (s) => (STAGES.includes(s) ? s : LEGACY[s] || "Saved");

// Stages that mean the application went out, and the ones that mean the company answered.
export const APPLIED_STAGES = new Set(["Applied", "Screen", "Interviewing", "Offer", "Accepted", "Rejected"]);
const HEARD_BACK = new Set(["Screen", "Interviewing", "Offer", "Accepted", "Rejected"]);

// The jobs you already applied to, as a test for a listing or a queue item ({ url, title, company }).
// Matched by the posting's id on its job site (postingId), else by link (keyFn: storage's jobKey),
// or by company and title. The same posting shows up under many links: a job list's link, the
// posting page, the apply steps, Workday with or without /en-US/ or another location in the path.
export function appliedMatcher(tracker = [], keyFn = (u) => u) {
  const ids = new Set();
  const keys = new Set();
  const names = new Map(); // company|title -> true when one of those applications had no posting id
  for (const a of tracker) {
    if (!APPLIED_STAGES.has(normalizeStatus(a.status)) && !a.appliedAt) continue;
    const id = postingId(a.url);
    if (id) ids.add(id);
    else if (a.url) keys.add(keyFn(a.url));
    const n = nameKey(a);
    if (n) names.set(n, names.get(n) || !id);
  }
  return (job) => {
    if (!job) return false;
    const id = job.url ? postingId(job.url) : "";
    // A link with an id is matched by its id only: the same posting's links differ in ways jobKey
    // keeps apart (an embed's token vs /jobs/<id>, gh_jid on the company's own page).
    if (id && ids.has(id)) return true;
    if (!id && job.url && keys.has(keyFn(job.url))) return true;
    // Company and title: big employers post many reqs under one title, so when both postings
    // show their own id and the ids differ, they're different jobs.
    const n = nameKey(job);
    return names.has(n) && (!id || names.get(n));
  };
}

// A posting's own id on its job site, the same whichever link leads to it. "" when the link
// doesn't show one (then the link itself is compared).
export function postingId(url) {
  let u;
  try {
    u = new URL(url);
  } catch {
    return "";
  }
  const host = u.hostname.toLowerCase().replace(/^www\./, "");
  const parts = u.pathname.split("/").filter(Boolean);
  const gh = u.searchParams.get("gh_jid") || "";
  if (/^\d+$/.test(gh)) return "gh:" + gh; // a Greenhouse job on the company's own careers page
  if (/(^|\.)greenhouse\.io$/.test(host)) {
    const id = u.pathname.match(/\/jobs\/(\d+)/)?.[1] || u.searchParams.get("token") || "";
    return /^\d+$/.test(id) ? "gh:" + id : "";
  }
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  const ashbyJid = u.searchParams.get("ashby_jid") || "";
  if (uuid.test(ashbyJid)) return "ashby:" + ashbyJid.toLowerCase(); // an Ashby job on the company's own page
  // Oracle Recruiting Cloud: /job/<id> and /requisitions/preview/<id>, with or without a language
  // (/en/sites/CX/...), and the form under /job/<id>/apply/... are one requisition.
  const oracle = /\.oraclecloud\.com$/.test(host) && u.pathname.match(/\/hcmUI\/CandidateExperience\/(?:.*\/)?(?:job|requisitions\/preview)\/(\d+)(?:\/|$)/i)?.[1];
  if (oracle) return `oracle:${host}:${oracle}`;
  if (/(^|\.)lever\.co$/.test(host)) return uuid.test(parts[1] || "") ? "lever:" + parts[1].toLowerCase() : "";
  if (host === "jobs.ashbyhq.com") return uuid.test(parts[1] || "") ? "ashby:" + parts[1].toLowerCase() : "";
  if (/\.myworkday(jobs|site)\.com$/.test(host)) {
    // The req id ends the job's segment (".../Software-Engineer-Intern_JR2030447"), before /apply.
    const start = parts.findIndex((p) => /^(job|details)$/i.test(p));
    if (start < 0) return "";
    const end = parts.findIndex((p, i) => i > start && /^apply$/i.test(p));
    const job = parts.slice(start + 1, end < 0 ? undefined : end).filter((p) => p.includes("_")).pop() || "";
    const req = job.slice(job.lastIndexOf("_") + 1);
    if (!/\d/.test(req)) return "";
    // myworkdaysite.com serves every employer, with the tenant in the path (/recruiting/<tenant>/...).
    const r = parts.indexOf("recruiting");
    const tenant = host.endsWith(".myworkdaysite.com") ? (r >= 0 ? parts[r + 1] : "") : host.split(".")[0];
    return tenant ? `wd:${tenant.toLowerCase()}:${req.toLowerCase()}` : "";
  }
  if (/(^|\.)(successfactors|sapsf)\.(com|eu)$/.test(host)) {
    const id = u.searchParams.get("career_job_req_id") || "";
    const company = (u.searchParams.get("company") || "").toLowerCase();
    return /^\d+$/.test(id) && company ? `sf:${company}:${id}` : "";
  }
  if (host.endsWith(".icims.com")) {
    const id = u.pathname.match(/\/jobs\/(\d+)/)?.[1];
    return id ? `icims:${host}:${id}` : "";
  }
  if (host === "apply.workable.com") {
    const i = parts.indexOf("j");
    return i > 0 && parts[i + 1] ? "workable:" + parts[i + 1].toLowerCase() : "";
  }
  const sr = host === "jobs.smartrecruiters.com" && (parts[1] || "").match(/^(\d{6,})(-|$)/)?.[1];
  if (sr) return "sr:" + sr;
  const amazon = /(^|\.)amazon\.jobs$/.test(host) && u.pathname.match(/\/jobs\/(\d+)(\/|$)/)?.[1];
  if (amazon) return "amazon:" + amazon;
  const google = host === "google.com" && u.pathname.match(/\/careers\/applications\/jobs\/results\/(\d+)/)?.[1];
  if (google) return "google:" + google;
  if (/^(apply|jobs)\.careers\.microsoft\.com$/.test(host)) {
    const id = u.searchParams.get("pid") || u.pathname.match(/\/job\/(\d+)/)?.[1] || "";
    return /^\d+$/.test(id) ? "ms:" + id : "";
  }
  return "";
}
const squash = (s) => String(s || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
// A page's banner saved as the title ("Careers at Acme", "Job details") names no job.
const BANNER_RE = /^((our )?careers?|jobs?|job (details|search|openings)|open (roles|positions)|apply( now)?|application( form)?)$|\bcareers? at\b|\bjobs at\b/;
const nameKey = (j) => {
  const c = squash(j?.company);
  const t = squash(j?.title);
  return c && t && !BANNER_RE.test(t) ? c + "|" + t : "";
};

// No answer this long after applying counts as ghosted.
export const GHOST_DAYS = 30;
const DAY = 86400000;

// The stages a job went through, in order, ending in an outcome:
// Applied -> Screen -> Interviewing -> Offer -> Accepted, then Rejected / Ghosted / Waiting / Archived.
// Uses the recorded history when there is one; older entries are inferred from the current status.
const PROGRESS = ["Applied", "Screen", "Interviewing", "Offer", "Accepted"];
export function jobPath(app, now = Date.now()) {
  const status = normalizeStatus(app.status);
  if (status === "Saved") return []; // moved back to Saved: not an application (yet), whatever its history says
  // An undone AI move never happened as far as the path is concerned.
  const seen = (app.history || []).filter((h) => !h.undone).map((h) => normalizeStatus(h.status)).filter((s) => PROGRESS.includes(s));
  if (!seen.length) {
    // No history: the furthest stage the current status implies (Screen isn't assumed before an interview).
    const inferred = { Applied: ["Applied"], Screen: ["Applied", "Screen"], Interviewing: ["Applied", "Interviewing"], Offer: ["Applied", "Interviewing", "Offer"], Accepted: ["Applied", "Interviewing", "Offer", "Accepted"] };
    seen.push(...(inferred[status] || (status === "Rejected" || app.appliedAt ? ["Applied"] : [])));
  }
  if (!seen.length) return []; // saved, never applied
  if (seen[0] !== "Applied") seen.unshift("Applied");
  // Keep forward moves only (a status set back and forth doesn't loop the chart).
  const path = [];
  for (const s of seen) if (PROGRESS.indexOf(s) > PROGRESS.indexOf(path[path.length - 1] ?? "")) path.push(s);
  const last = path[path.length - 1];
  if (status === "Rejected") path.push("Rejected");
  else if (status === "Archived") path.push("Archived");
  else if (last === "Applied") {
    // When it was applied to. Never the last update: editing notes mustn't restart the clock.
    const since = app.appliedAt || (app.history || []).find((h) => normalizeStatus(h.status) === "Applied")?.at || app.createdAt || now;
    path.push(now - since >= GHOST_DAYS * DAY ? "Ghosted" : "Waiting");
  }
  return path;
}

// Sankey data: nodes (with a column) and links between consecutive stages, counted over jobs.
export const OUTCOMES = ["Waiting", "Ghosted", "Rejected", "Archived"];
export function flowData(apps, now = Date.now()) {
  const linkCount = new Map();
  const nodeIn = new Map();
  const nodeOut = new Map();
  // An outcome is its own node after each stage it happened at ("Rejected" after Applied is a
  // different node from "Rejected" after Interviewing): that shows where jobs drop off, and no
  // band has to cross the chart to reach a shared node. Ids look like "Rejected@Interviewing".
  for (const app of apps) {
    const path = jobPath(app, now);
    if (path.length) nodeIn.set(path[0], (nodeIn.get(path[0]) || 0) + 1); // the source column's total
    for (let i = 0; i + 1 < path.length; i++) {
      const target = OUTCOMES.includes(path[i + 1]) ? `${path[i + 1]}@${path[i]}` : path[i + 1];
      const key = path[i] + ">" + target;
      linkCount.set(key, (linkCount.get(key) || 0) + 1);
      nodeOut.set(path[i], (nodeOut.get(path[i]) || 0) + 1);
      nodeIn.set(target, (nodeIn.get(target) || 0) + 1);
    }
  }
  const used = [...new Set([...nodeIn.keys(), ...nodeOut.keys()])];
  const links = [...linkCount].map(([key, value]) => {
    const [source, target] = key.split(">");
    return { source, target, value };
  });
  const nameOf = (id) => id.split("@")[0];
  // Stages sit at their place in the pipeline, an outcome right after its stage; then empty
  // columns close up.
  const rawCol = (id) => (PROGRESS.includes(id) ? PROGRESS.indexOf(id) : 1 + PROGRESS.indexOf(id.split("@")[1]));
  const cols = [...new Set(used.map(rawCol))].sort((a, b) => a - b);
  // Within a column, stages go above outcomes, and outcomes keep a fixed order.
  const rank = (id) => (PROGRESS.includes(id) ? -1 : OUTCOMES.indexOf(nameOf(id)));
  const nodes = used
    .map((id) => ({
      id,
      name: nameOf(id),
      column: cols.indexOf(rawCol(id)),
      value: Math.max(nodeIn.get(id) || 0, nodeOut.get(id) || 0),
      outcome: OUTCOMES.includes(nameOf(id)),
    }))
    .sort((a, b) => a.column - b.column || rank(a.id) - rank(b.id));
  return { nodes, links, total: nodeIn.get("Applied") || 0 };
}

// The pipeline summary at the top of the tracker.
export function pipelineStats(apps, now = Date.now()) {
  let applied = 0;
  let heard = 0;
  let interviews = 0;
  let offers = 0;
  let ghosted = 0;
  for (const app of apps) {
    const path = jobPath(app, now);
    if (!path.length) continue;
    applied++;
    if (path.some((s) => HEARD_BACK.has(s))) heard++;
    if (path.includes("Interviewing") || path.includes("Offer") || path.includes("Accepted")) interviews++;
    if (path.includes("Offer") || path.includes("Accepted")) offers++;
    if (path.includes("Ghosted")) ghosted++;
  }
  return { applied, heard, interviews, offers, ghosted, responseRate: applied ? heard / applied : 0 };
}

// Rows that are one job (keyFn: storage's jobKey) as one row, or null when there are none. Rows used
// to be kept per address, so one application could have a Saved row (its posting), another from
// filling its form, and an Applied one from its last step. The row that got furthest leads (REACH: one
// that went out over one only saved or archived, then the later stage, then the latest change). Its
// status, profile, history, and AI checks stay; the others fill what it lacks. Contacts are joined,
// notes kept once each, createdAt and appliedAt the earliest, url the first row's (usually the posting).
export function mergeDuplicateApps(list = [], keyFn = (u) => u) {
  const groups = new Map();
  list.forEach((a, i) => {
    const k = a?.url ? keyFn(a.url) : `#${i}`;
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(a);
  });
  if ([...groups.values()].every((g) => g.length === 1)) return null;
  return [...groups.values()].map((g) => (g.length === 1 ? g[0] : mergeApps(g)));
}

// How far an application got, for picking the row that leads. Archived is a row put away (often a
// duplicate archived by hand), so it never leads one that's still going, even one only saved.
const REACH = { Archived: -1, Saved: 0, Applied: 2, Screen: 3, Interviewing: 4, Rejected: 5, Offer: 6, Accepted: 7 };

function mergeApps(group) {
  const went = (a) => (APPLIED_STAGES.has(normalizeStatus(a.status)) || a.appliedAt ? 1 : 0);
  const lead = [...group].sort((a, b) => went(b) - went(a) || REACH[normalizeStatus(b.status)] - REACH[normalizeStatus(a.status)] || (b.updatedAt || 0) - (a.updatedAt || 0))[0];
  const byTime = [...group].sort((a, b) => (a.updatedAt || 0) - (b.updatedAt || 0));
  const merged = Object.assign({}, ...byTime.map(filled), filled(lead));
  const all = (k) => group.flatMap((a) => (Array.isArray(a[k]) ? a[k] : []));
  const nums = (k) => group.map((a) => a[k]).filter((v) => typeof v === "number");
  const oldest = [...group].sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0))[0];
  merged.url = oldest.url;
  merged.status = lead.status;
  if (nums("createdAt").length) merged.createdAt = Math.min(...nums("createdAt"));
  if (nums("appliedAt").length) merged.appliedAt = Math.min(...nums("appliedAt"));
  if (nums("updatedAt").length) merged.updatedAt = Math.max(...nums("updatedAt"));
  if (nums("filledAt").length) merged.filledAt = Math.max(...nums("filledAt"));
  // The lead row's history is the job's; another row's entries count only from before it starts
  // (the Saved its posting got first), and a status twice in a row is kept once.
  const spine = Array.isArray(lead.history) ? lead.history : [];
  const start = spine.length ? Math.min(...spine.map((h) => h.at || 0)) : Infinity;
  const earlier = group.filter((a) => a !== lead).flatMap((a) => (Array.isArray(a.history) ? a.history : [])).filter((h) => (h.at || 0) < start);
  const history = [...earlier.sort((a, b) => (a.at || 0) - (b.at || 0)), ...spine].filter((h, i, arr) => i === 0 || normalizeStatus(h.status) !== normalizeStatus(arr[i - 1].status));
  if (history.length || group.some((a) => "history" in a)) merged.history = history;
  // AI checks point at entries in their own row's history (Undo pops the last one), so only the lead's.
  if (lead.aiChecks) merged.aiChecks = lead.aiChecks;
  else delete merged.aiChecks;
  const seen = new Set();
  const contacts = all("contacts").filter((c) => !c?.id || (!seen.has(c.id) && seen.add(c.id)));
  if (contacts.length || group.some((a) => "contacts" in a)) merged.contacts = contacts;
  const notes = [...new Set(group.map((a) => String(a.notes || "").trim()).filter(Boolean))];
  if (notes.length) merged.notes = notes.join("\n\n");
  return merged;
}
// A row's fields that hold something (an empty title never covers another row's).
const filled = (a) => Object.fromEntries(Object.entries(a).filter(([, v]) => v !== "" && v != null));

// History entry for a status change (kept on the tracker entry as app.history).
// next.historyExtra (optional) is spread into the pushed entry, e.g. { ai: true }; it isn't saved on the app.
export function withHistory(prev, next, now = Date.now()) {
  const { historyExtra, ...rest } = next;
  const before = prev ? normalizeStatus(prev.status) : null;
  const after = rest.status ? normalizeStatus(rest.status) : before;
  const history = [...(prev?.history || [])];
  if (after && after !== before) history.push({ status: after, at: now, ...(historyExtra || {}) });
  return { ...rest, ...(rest.status ? { status: after } : {}), history };
}
