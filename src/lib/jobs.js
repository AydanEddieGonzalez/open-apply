// Job listings without a server:
//  1. Community job lists (public JSON on GitHub, updated daily).
//  2. Companies the user follows, read from the public Greenhouse / Lever / Ashby job-board APIs.
// Job descriptions are fetched on demand from the ATS's public JSON endpoints.
// Nothing about the user is sent anywhere; these are plain GET requests for public postings.

import { jobKey } from "./storage.js";

const DAY = 86400 * 1000;
const CACHE_TTL = 6 * 3600 * 1000;
// A load where a list or company failed is tried again soon, not in 6 hours.
const RETRY_TTL = 15 * 60 * 1000;
const MAX_AGE_DAYS = 120;

export const JOB_TYPES = ["Internship", "New grad", "Full-time"];
export const CATEGORIES = ["Software", "AI/ML/Data", "Hardware", "Product", "Quant", "Other"];

// ---------- Normalizing ----------

function normCategory(c, title = "") {
  const s = `${c || ""} ${title}`.toLowerCase();
  // Whole words: "ml" must not match "html", nor "quant" "quantum".
  if (/\bquant(itative)?\b|\btrad(er|ing)\b/.test(s)) return "Quant";
  // Not "Computer Science" (a degree, not the field), "Data Center Technician" (a facilities job), or data entry.
  if (/\bai\b|\bml\b|machine learning|\bdata\b(?!\s*(cent(er|re)s?|entry)\b)|analytics|(?<!computer )scien/.test(s)) return "AI/ML/Data";
  if (/hardware|electrical|embedded|fpga|asic|silicon|mechanical|firmware/.test(s)) return "Hardware";
  if (/product/.test(s)) return "Product";
  if (/software|engineer|developer|swe|frontend|backend|full.?stack|infra|platform/.test(s)) return "Software";
  return "Other";
}

export function typeFromTitle(title = "") {
  if (/\bintern(ship)?\b|\bco-?op\b/i.test(title)) return "Internship";
  // "Associate" only as an entry-level job title, not "Associate Director".
  if (/new grad|graduate|university|\bentry\b|junior|early career|\bassociate (software|engineer|developer|analyst|consultant|data|scientist|product)/i.test(title)) return "New grad";
  return "Full-time";
}

// One row from a community listings.json file.
export function fromCommunity(x, type) {
  return {
    id: "c:" + x.id,
    url: x.url,
    title: x.title || "",
    company: x.company_name || "",
    locations: x.locations || [],
    posted: (x.date_posted || x.date_updated || 0) * 1000,
    type,
    category: normCategory(x.category, x.title),
    sponsorship: x.sponsorship && x.sponsorship !== "Other" ? x.sponsorship : "",
    degrees: x.degrees || [],
    terms: (x.terms || []).filter((t) => t && t !== "N/A"),
    source: "list",
  };
}

// Boardsweep's list: one row per posting, read straight from company job boards. Its tracks name
// the field in short words ("aiml", "swe").
const TRACK_WORDS = { aiml: "ai ml", ml: "ml", ai: "ai", ds: "data", data: "data", swe: "software", sde: "software", quant: "quant", hw: "hardware", hardware: "hardware", pm: "product", product: "product" };
export function fromBoardsweep(x, type) {
  const tracks = (x.tracks || []).map((t) => TRACK_WORDS[String(t).toLowerCase()] || "").join(" ");
  return {
    id: "bs:" + (x.id || x.url),
    url: x.url,
    title: x.title || "",
    company: x.company || "",
    locations: (Array.isArray(x.location) ? x.location : [x.location]).filter(Boolean),
    posted: Date.parse(x.date_posted) || 0,
    type: type || typeFromTitle(x.title),
    category: normCategory(tracks, x.title),
    sponsorship: x.no_sponsorship ? "Does Not Offer Sponsorship" : "",
    degrees: [],
    terms: [],
    source: "list",
  };
}

// A board whose list says "Full-time" for every job still has interns and new grads, named in the title.
function boardType(title, type) {
  const t = typeFromTitle(title);
  return t !== "Full-time" ? t : type || t;
}

// Remotive's remote jobs. Its terms ask for credit, so the job page names it (via).
export function fromRemotive(x, type) {
  return {
    id: "rm:" + x.id,
    url: x.url,
    title: x.title || "",
    company: x.company_name || "",
    locations: [x.candidate_required_location].filter(Boolean),
    posted: Date.parse(x.publication_date) || 0,
    type: /intern/i.test(x.job_type || "") ? "Internship" : boardType(x.title, type),
    category: normCategory(x.category, x.title),
    remote: true,
    source: "list",
    via: "Remotive",
  };
}

// Arbeitnow's job board (mostly Europe).
export function fromArbeitnow(x, type) {
  return {
    id: "an:" + x.slug,
    url: x.url,
    title: x.title || "",
    company: x.company_name || "",
    locations: [x.location].filter(Boolean),
    posted: (Number(x.created_at) || 0) * 1000,
    type: /intern|werkstudent|praktik/i.test(`${x.title} ${(x.job_types || []).join(" ")}`) ? "Internship" : boardType(x.title, type),
    category: normCategory((x.tags || []).join(" "), x.title),
    remote: !!x.remote,
    source: "list",
  };
}

// A list's JSON as jobs, by its format (Simplify's when none is named). Never throws: a list that
// moved or came back as an error page gives nothing, and the other lists still load.
export function rowsFromFeed(data, feed = {}) {
  const cutoff = Date.now() - MAX_AGE_DAYS * DAY;
  const recent = (jobs) => jobs.filter((j) => j.url && j.title && j.posted > cutoff);
  try {
    switch (feed.format || "simplify") {
      case "boardsweep":
        return Array.isArray(data) ? recent(data.map((x) => fromBoardsweep(x, feed.type))) : [];
      case "remotive":
        return Array.isArray(data?.jobs) ? recent(data.jobs.map((x) => fromRemotive(x, feed.type))) : [];
      case "arbeitnow":
        return Array.isArray(data?.data) ? recent(data.data.map((x) => fromArbeitnow(x, feed.type))) : [];
      default:
        return Array.isArray(data)
          ? data.filter((x) => x.active && x.is_visible !== false && (x.date_posted || 0) * 1000 > cutoff).map((x) => fromCommunity(x, feed.type))
          : [];
    }
  } catch {
    return [];
  }
}

// Every list's jobs, one copy per posting: a link seen before is dropped, and so is a job an earlier
// list already has under another link (same company, title, and location). Within one list, rows
// with the same name are separate openings (groupOpenings shows them as one role).
export function dedupeAcrossFeeds(lists) {
  const seenKeys = new Set();
  const seenNames = new Set();
  const out = [];
  for (const list of lists) {
    const names = [];
    for (const j of list) {
      if (!j.url || !j.title) continue;
      const k = jobKey(j.url);
      const name = openingKey(j);
      // A followed company's jobs are dropped by link only: its several openings of one role are
      // real, and a list showing one of them mustn't hide the rest.
      if (seenKeys.has(k) || (j.source !== "followed" && seenNames.has(name))) continue;
      seenKeys.add(k);
      names.push(name);
      out.push(j);
    }
    for (const n of names) seenNames.add(n);
  }
  return out;
}

// ---------- Followed companies on Workday, SmartRecruiters, and Workable ----------
const DAYS_MS = 86400 * 1000;

// Workday lists say "Posted Today", "Posted Yesterday", "Posted 6 Days Ago", "Posted 30+ Days Ago".
export function workdayPostedOn(text, now = Date.now()) {
  const t = String(text || "");
  if (/today/i.test(t)) return now;
  if (/yesterday/i.test(t)) return now - DAYS_MS;
  const n = t.match(/(\d+)\+?\s*days?\s*ago/i);
  return n ? now - Number(n[1]) * DAYS_MS : 0;
}

const WORKDAY_MAX = 200;
async function workdayBoardJobs(c, fetchJSON) {
  const [tenant, site] = c.board.split("|");
  // A job's page: myworkdaysite.com is one host for every employer, with the tenant in the path.
  const base = /\.myworkdaysite\.com$/.test(c.host) ? `https://${c.host}/en-US/recruiting/${tenant}/${site}` : `https://${c.host}/en-US/${site}`;
  const out = [];
  let total = 0; // Workday sends the total with the first page only (later pages say 0)
  for (let offset = 0; offset < WORKDAY_MAX; offset += 20) {
    const d = await fetchJSON(`https://${c.host}/wday/cxs/${encodeURIComponent(tenant)}/${encodeURIComponent(site)}/jobs`, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify({ limit: 20, offset, searchText: "", appliedFacets: {} }),
    });
    const rows = d?.jobPostings || [];
    for (const j of rows) {
      out.push({
        id: `wd:${tenant}:${j.bulletFields?.[0] || j.externalPath}`,
        url: `${base}${j.externalPath}`,
        title: j.title || "",
        company: c.name || titleCase(tenant),
        locations: [j.locationsText].filter(Boolean),
        posted: workdayPostedOn(j.postedOn),
        type: typeFromTitle(j.title),
        category: normCategory("", j.title),
        source: "followed",
      });
    }
    total ||= Number(d?.total) || 0;
    if (rows.length < 20 || (total && out.length >= total)) break;
  }
  return out;
}

const SMARTRECRUITERS_MAX = 300;
async function smartRecruitersBoardJobs(c, fetchJSON) {
  const out = [];
  for (let offset = 0; offset < SMARTRECRUITERS_MAX; offset += 100) {
    const d = await fetchJSON(`https://api.smartrecruiters.com/v1/companies/${encodeURIComponent(c.board)}/postings?limit=100&offset=${offset}`);
    const rows = d?.content || [];
    for (const j of rows) {
      const where = j.location?.fullLocation || [j.location?.city, j.location?.region].filter(Boolean).join(", ");
      out.push({
        id: `sr:${c.board}:${j.id}`,
        url: `https://jobs.smartrecruiters.com/${c.board}/${j.id}`,
        title: j.name || "",
        company: c.name || j.company?.name || c.board,
        locations: [where].filter(Boolean),
        posted: Date.parse(j.releasedDate) || 0,
        type: typeFromTitle(j.name),
        category: normCategory(j.function?.label || "", j.name),
        remote: !!j.location?.remote,
        source: "followed",
        ats: { kind: "smartrecruiters", board: c.board, id: String(j.id) },
      });
    }
    if (rows.length < 100 || out.length >= (d?.totalFound || 0)) break;
  }
  return out;
}

// Workable's board comes with each job's description, kept for the job page.
export function fromWorkable(j, board, companyName) {
  const where = [j.city, j.state, j.country].filter(Boolean).join(", ");
  return {
    id: `wk:${board}:${j.shortcode}`,
    url: `https://apply.workable.com/${board}/j/${j.shortcode}/`,
    title: j.title || "",
    company: companyName || titleCase(board),
    locations: [where].filter(Boolean),
    posted: Date.parse(j.published_on || j.created_at) || 0,
    type: /intern/i.test(j.employment_type || "") ? "Internship" : typeFromTitle(j.title),
    category: normCategory(j.department || j.function || "", j.title),
    remote: !!j.telecommuting,
    source: "followed",
    descriptionHtml: j.description || "",
    ats: { kind: "workable", board, id: j.shortcode },
  };
}

export function fromGreenhouse(j, board, companyName) {
  return {
    id: `gh:${board}:${j.id}`,
    url: j.absolute_url,
    title: j.title || "",
    company: companyName || j.company_name || board,
    locations: j.location?.name ? j.location.name.split(/;\s*|\s+or\s+/) : [],
    posted: Date.parse(j.first_published || j.updated_at) || 0,
    type: typeFromTitle(j.title),
    category: normCategory("", j.title),
    source: "followed",
    ats: { kind: "greenhouse", board, id: String(j.id) },
  };
}

export function fromLever(j, site, companyName) {
  return {
    id: `lv:${site}:${j.id}`,
    url: j.hostedUrl,
    title: j.text || "",
    company: companyName || site,
    locations: j.categories?.allLocations || (j.categories?.location ? [j.categories.location] : []),
    posted: j.createdAt || 0,
    type: /intern/i.test(j.categories?.commitment || "") ? "Internship" : typeFromTitle(j.text),
    category: normCategory(j.categories?.team, j.text),
    remote: j.workplaceType === "remote",
    source: "followed",
    ats: { kind: "lever", board: site, id: j.id },
  };
}

export function fromAshby(j, org, companyName) {
  return {
    id: `ab:${org}:${j.id}`,
    url: j.jobUrl,
    title: j.title || "",
    company: companyName || org,
    locations: [j.location, ...(j.secondaryLocations || []).map((l) => l.location)].filter(Boolean),
    posted: Date.parse(j.publishedAt) || 0,
    type: /intern/i.test(j.employmentType || "") ? "Internship" : typeFromTitle(j.title),
    category: normCategory(j.department, j.title),
    remote: !!j.isRemote,
    salary: j.compensation?.compensationTierSummary || "",
    source: "followed",
    ats: { kind: "ashby", board: org, id: j.id },
  };
}

// Work out which public API (if any) can give us a posting's description.
export function atsFromUrl(url) {
  let u;
  try {
    u = new URL(url);
  } catch {
    return null;
  }
  const parts = u.pathname.split("/").filter(Boolean);
  if (/(^|\.)greenhouse\.io$/.test(u.host)) {
    const i = parts.indexOf("jobs");
    if (i > 0 && parts[i + 1]) return { kind: "greenhouse", board: parts[i - 1], id: parts[i + 1] };
    if (u.searchParams.get("for") && u.searchParams.get("token")) {
      return { kind: "greenhouse", board: u.searchParams.get("for"), id: u.searchParams.get("token") };
    }
    if (parts[0] && !parts[1]) return { kind: "greenhouse", board: parts[0] };
    return null;
  }
  if (/^jobs(\.eu)?\.lever\.co$/.test(u.host) && parts[0]) return { kind: "lever", board: parts[0], id: parts[1] };
  if (u.host === "jobs.ashbyhq.com" && parts[0]) return { kind: "ashby", board: parts[0], id: parts[1] };
  if (/\.myworkdayjobs\.com$/.test(u.host)) {
    // https://{tenant}.wd5.myworkdayjobs.com/{locale?}/{site}/job/{...}
    const j = parts.indexOf("job");
    if (j < 1) return null;
    return { kind: "workday", host: u.host, tenant: u.host.split(".")[0], site: parts[j - 1], path: parts.slice(j + 1).join("/") };
  }
  if (/\.myworkdaysite\.com$/.test(u.host)) {
    // https://wd3.myworkdaysite.com/{locale?}/recruiting/{tenant}/{site}/job/{...}
    const r = parts.indexOf("recruiting");
    const j = parts.indexOf("job");
    if (r < 0 || j < r + 3) return null;
    return { kind: "workday", host: u.host, tenant: parts[r + 1], site: parts[r + 2], path: parts.slice(j + 1).join("/") };
  }
  return null;
}

// A page on a site no adapter knows that's worth trying by itself (once the user allowed OpenApply on
// all sites): its host or path talks about a job. Never the title (a job email's subject in Gmail, a
// search for "jobs"), the query, or the hash; never "hiring" (news: /business/hiring-freeze).
const JOB_PAGE_RE = /\b(jobs?|careers?|apply|application|positions?|openings?|vacanc\w*|requisition|recruit\w*|talent)\b/i;
export function looksLikeJob(url) {
  let u;
  try {
    u = new URL(url);
  } catch {
    return false;
  }
  let path = u.pathname;
  try {
    path = decodeURIComponent(path);
  } catch {}
  return JOB_PAGE_RE.test(`${u.hostname.replace(/[.-]/g, " ")} ${path.replace(/[/_.-]/g, " ")}`);
}

// A followed company from a careers link like https://jobs.ashbyhq.com/ramp.
const titleCase = (s) => String(s || "").replace(/[-_]+/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());

// A careers link on Workday, SmartRecruiters, or Workable: the company's whole board, not one job.
function boardFromLink(href) {
  let u;
  try {
    u = new URL(href);
  } catch {
    return null;
  }
  const parts = u.pathname.split("/").filter(Boolean).filter((p) => !/^[a-z]{2}-[A-Z]{2}$/.test(p)); // no "/en-US/"
  if (/\.myworkdayjobs\.com$/.test(u.host) && parts[0]) {
    const tenant = u.host.split(".")[0];
    return { kind: "workday", board: `${tenant}|${parts[0]}`, host: u.host, name: titleCase(tenant) };
  }
  if (/\.myworkdaysite\.com$/.test(u.host)) {
    const r = parts.indexOf("recruiting");
    if (r >= 0 && parts[r + 1] && parts[r + 2]) return { kind: "workday", board: `${parts[r + 1]}|${parts[r + 2]}`, host: u.host, name: titleCase(parts[r + 1]) };
    return null;
  }
  if (u.host === "jobs.smartrecruiters.com") {
    const company = parts[0] === "oneclick-ui" ? parts[2] : parts[0];
    return company ? { kind: "smartrecruiters", board: company, name: titleCase(company) } : null;
  }
  if (u.host === "apply.workable.com") return parts[0] && parts[0] !== "j" ? { kind: "workable", board: parts[0], name: titleCase(parts[0]) } : null;
  return null;
}

// How a followed company is shown in Settings: its system and board ("Workday · OCLC_Careers").
const SYSTEM_NAMES = { greenhouse: "Greenhouse", lever: "Lever", ashby: "Ashby", workday: "Workday", smartrecruiters: "SmartRecruiters", workable: "Workable" };
export function followedLabel(c) {
  const board = c.kind === "workday" ? String(c.board).split("|").pop() : c.board;
  return `${SYSTEM_NAMES[c.kind] || c.kind} · ${board}`;
}

export function companyFromLink(link) {
  const href = /^https?:/.test(link) ? link : "https://" + link;
  const board = boardFromLink(href);
  if (board) return board;
  const ats = atsFromUrl(href);
  if (!ats || !["greenhouse", "lever", "ashby"].includes(ats.kind) || !ats.board) return null;
  return { kind: ats.kind, board: ats.board, name: ats.board.replace(/[-_]+/g, " ").replace(/\b\w/g, (c) => c.toUpperCase()) };
}

// Resolves a careers link to a followed company and its open roles. Jobs are fetched without a
// name so the board's real company name (Greenhouse sends company_name) can replace the one
// guessed from the URL slug.
export async function followCompany(link) {
  const c = companyFromLink(link);
  if (!c) return null;
  const jobs = await fetchCompanyJobs({ ...c, name: "" });
  const real = jobs.find((j) => j.company && j.company !== c.board)?.company;
  return { company: { ...c, name: real || c.name }, jobs };
}

export function decodeEntities(s) {
  return String(s || "")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&");
}

// ---------- Fetching ----------

// A stalled list mustn't hold up every other one: a site that doesn't answer within `timeout` ms
// (lists and boards 30s, one posting 15s) is given up on, unless the caller passes its own signal.
// Once it answers, the body gets longer (a community list is over 10 MB; a slow link needs time).
const FEED_TIMEOUT = 30000;
const POSTING_TIMEOUT = 15000;
const BODY_TIMEOUT = 120000;
export async function getJSON(url, { timeout = FEED_TIMEOUT, ...opts } = {}) {
  const host = new URL(url).host;
  const own = opts.signal;
  const ctrl = own ? null : new AbortController();
  let wait = `${Math.round(timeout / 1000)}s`;
  const arm = (ms) => ctrl && setTimeout(() => ctrl.abort(), ms);
  let timer = arm(timeout);
  try {
    const res = await fetch(url, { cache: "no-cache", ...opts, signal: own || ctrl.signal });
    if (!res.ok) throw new Error(`HTTP ${res.status} from ${host}`);
    clearTimeout(timer);
    timer = arm(BODY_TIMEOUT);
    wait = `${Math.round(BODY_TIMEOUT / 60000)} minutes`;
    return await res.json();
  } catch (e) {
    if (e?.name === "TimeoutError" || e?.name === "AbortError") throw new Error(own ? `${host} didn't answer in time` : `${host} didn't answer in ${wait}`);
    throw e;
  } finally {
    clearTimeout(timer);
  }
}

// Arbeitnow sends its jobs a page at a time (links.next); a few pages are read. A page after the
// first that fails keeps what came before.
const ARBEITNOW_PAGES = 5;
export async function fetchFeed(feed, fetchJSON = getJSON) {
  if (feed.format !== "arbeitnow") return rowsFromFeed(await fetchJSON(feed.url), feed);
  const data = [];
  const seen = new Set();
  let url = feed.url;
  for (let page = 0; url && page < ARBEITNOW_PAGES && !seen.has(url); page++) {
    seen.add(url);
    let d;
    try {
      d = await fetchJSON(url);
    } catch (e) {
      if (!page) throw e;
      break;
    }
    if (Array.isArray(d?.data)) data.push(...d.data);
    const next = d?.links?.next;
    url = typeof next === "string" && sameHost(next, feed.url) ? next : "";
  }
  return rowsFromFeed({ data }, feed);
}

function sameHost(a, b) {
  try {
    return new URL(a).host === new URL(b).host;
  } catch {
    return false;
  }
}

export async function fetchCompanyJobs(c, fetchJSON = getJSON) {
  if (c.kind === "workday") return workdayBoardJobs(c, fetchJSON);
  if (c.kind === "smartrecruiters") return smartRecruitersBoardJobs(c, fetchJSON);
  if (c.kind === "workable") {
    const d = await fetchJSON(`https://apply.workable.com/api/v1/widget/accounts/${encodeURIComponent(c.board)}?details=true`);
    return (d?.jobs || []).map((j) => fromWorkable(j, c.board, c.name || d?.name));
  }
  if (c.kind === "greenhouse") {
    const d = await fetchJSON(`https://boards-api.greenhouse.io/v1/boards/${encodeURIComponent(c.board)}/jobs`);
    return (d?.jobs || []).map((j) => fromGreenhouse(j, c.board, c.name));
  }
  if (c.kind === "lever") {
    const d = await fetchJSON(`https://api.lever.co/v0/postings/${encodeURIComponent(c.board)}?mode=json`);
    return (d || []).map((j) => fromLever(j, c.board, c.name));
  }
  if (c.kind === "ashby") {
    const d = await fetchJSON(`https://api.ashbyhq.com/posting-api/job-board/${encodeURIComponent(c.board)}?includeCompensation=true`);
    return (d?.jobs || []).filter((j) => j.isListed !== false).map((j) => fromAshby(j, c.board, c.name));
  }
  return [];
}

// Each row remembers where it came from (`src`, short: it's on every cached row), so a list or
// company that fails this time keeps its jobs from the last load instead of dropping them for hours.
// The cache keeps each list's link (`feedUrls`): a list whose link changed starts fresh.
const feedSrc = (f) => "f:" + (f.id || f.url);
const companySrc = (c) => `co:${c.kind}:${c.board}`;

// Loads every source, dedupes by job key, newest first, and caches the result.
// Returns { jobs, fetchedAt, errors, ttl }.
export async function loadJobs({ settings, profile, force = false, fetchJSON = getJSON }) {
  const prev = await readJobsCache();
  const companies = profile.preferences?.companies || [];
  const feeds = (settings.jobFeeds || []).filter((f) => f.enabled !== false);
  const sig = JSON.stringify([feeds.map((f) => f.url), companies.map((c) => c.kind + c.board)]);
  if (!force && prev && prev.sig === sig && Date.now() - prev.fetchedAt < (prev.ttl || CACHE_TTL)) return prev;

  const errors = [];
  const tag = (src) => (rows) => rows.map((j) => ({ ...j, src }));
  // A failed source keeps its place in the order, with the rows it had last time. A list's old rows
  // still age out (a list that moved answers 404 for good), and only come back under the same link.
  const cutoff = Date.now() - MAX_AGE_DAYS * DAY;
  const kept = (src, name, keep) => (e) => {
    errors.push(`${name}: ${e.message}`);
    return (prev?.jobs || []).filter((j) => j.src === src && keep(j));
  };
  const feedUrls = {};
  for (const f of feeds) feedUrls[feedSrc(f)] = f.url;
  const sameLink = (f) => (j) => prev?.feedUrls?.[feedSrc(f)] === f.url && j.posted > cutoff;
  const results = await Promise.all([
    ...feeds.map((f) => fetchFeed(f, fetchJSON).then(tag(feedSrc(f)), kept(feedSrc(f), f.name, sameLink(f)))),
    ...companies.map((c) => fetchCompanyJobs(c, fetchJSON).then(tag(companySrc(c)), kept(companySrc(c), c.name, () => true))),
  ]);
  // Lists in Settings order (Simplify's first), then followed companies: the first copy of a job wins.
  const jobs = dedupeAcrossFeeds(results);
  jobs.sort((a, b) => b.posted - a.posted);
  // Offline or rate-limited: keep showing the last good list.
  if (!jobs.length && prev?.jobs?.length) return { ...prev, errors };
  const cache = { jobs, fetchedAt: Date.now(), sig, errors, ttl: errors.length ? RETRY_TTL : CACHE_TTL, feedUrls };
  await writeJobsCache(cache);
  return cache;
}

// ---------- The jobs cache ----------
// Tens of MB, so it lives in IndexedDB (the extension's own, shared by the service worker and its
// pages) rather than chrome.storage.local, where every rewrite was copied into each open page's
// storage.onChanged. Without IndexedDB (node tests) it falls back to chrome.storage.local.
const JOBS_DB = "openapply-jobs";
const JOBS_STORE = "cache";
const JOBS_KEY = "jobsCache";
let dbPromise = null;

function jobsDb() {
  if (typeof indexedDB === "undefined") return null;
  dbPromise ||= new Promise((resolve, reject) => {
    const open = indexedDB.open(JOBS_DB, 1);
    open.onupgradeneeded = () => open.result.createObjectStore(JOBS_STORE);
    open.onsuccess = () => resolve(open.result);
    open.onerror = () => reject(open.error);
  }).catch((e) => {
    dbPromise = null;
    throw e;
  });
  return dbPromise;
}

async function idbRun(mode, fn) {
  const db = await jobsDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(JOBS_STORE, mode);
    const req = fn(tx.objectStore(JOBS_STORE));
    tx.oncomplete = () => resolve(req.result);
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
}

// The cache, or null. The first read moves a cache left in chrome.storage.local by an older version.
export async function readJobsCache() {
  if (jobsDb()) {
    try {
      const cache = await idbRun("readonly", (s) => s.get(JOBS_KEY));
      if (cache) return cache;
      const { jobsCache: old } = await chrome.storage.local.get(JOBS_KEY);
      if (!old) return null;
      await idbRun("readwrite", (s) => s.put(old, JOBS_KEY));
      await chrome.storage.local.remove?.(JOBS_KEY);
      return old;
    } catch {}
  }
  const { jobsCache } = await chrome.storage.local.get(JOBS_KEY);
  return jobsCache || null;
}

export async function writeJobsCache(cache) {
  if (jobsDb()) {
    try {
      await idbRun("readwrite", (s) => s.put(cache, JOBS_KEY));
      return;
    } catch {}
  }
  await chrome.storage.local.set({ [JOBS_KEY]: cache });
}

// Job alerts' seen list ({ keys, srcs }): up to 20,000 job keys, so it lives here with the jobs
// rather than in chrome.storage.local, whose every rewrite goes to each open page's onChanged.
const SEEN_KEY = "jobAlertsSeen";
export async function readAlertsSeen() {
  let v = null;
  if (jobsDb()) {
    try {
      v = await idbRun("readonly", (s) => s.get(SEEN_KEY));
    } catch {}
  } else v = (await chrome.storage.local.get(SEEN_KEY))[SEEN_KEY];
  return { keys: [], srcs: null, ...(v || {}) };
}
export async function writeAlertsSeen(value) {
  if (jobsDb()) {
    try {
      await idbRun("readwrite", (s) => s.put(value, SEEN_KEY));
      return;
    } catch {}
  }
  await chrome.storage.local.set({ [SEEN_KEY]: value });
}

// One role a company posted several times (OCLC lists eight "Software Engineer Intern" jobs in
// Dublin, OH, one per team): one row, the newest posting, with every posting in `openings`
// (newest first) so the job page can switch between them. Lone postings come back as they are.
// The group takes the place of its first member; the jobs passed in aren't changed.
const squash = (s) => String(s || "").toLowerCase().replace(/\s+/g, " ").trim();
const openingKey = (j) => [squash(j.company), squash(j.title), (j.locations || []).map(squash).sort().join("|")].join("\u0001");
export function groupOpenings(list) {
  const groups = new Map();
  for (const j of list) {
    const k = openingKey(j);
    if (groups.has(k)) groups.get(k).push(j);
    else groups.set(k, [j]);
  }
  return [...groups.values()].map((g) => {
    if (g.length === 1) return g[0];
    const openings = [...g].sort((a, b) => (b.posted || 0) - (a.posted || 0));
    return { ...openings[0], openings };
  });
}

const detailCache = new Map();

// Ashby has no one-posting endpoint, only the whole board: jobs from one board share one fetch for a
// few minutes (the promise is kept, so jobs opened together wait on the same request).
const ASHBY_TTL = 5 * 60 * 1000;
const ashbyBoards = new Map();
function ashbyBoard(board) {
  const hit = ashbyBoards.get(board);
  if (hit && Date.now() - hit.at < ASHBY_TTL) return hit.promise;
  const promise = getJSON(`https://api.ashbyhq.com/posting-api/job-board/${board}?includeCompensation=true`);
  ashbyBoards.set(board, { at: Date.now(), promise });
  promise.catch(() => ashbyBoards.get(board)?.promise === promise && ashbyBoards.delete(board));
  return promise;
}

// { html, salary?, locations? } or null when the posting isn't on a supported ATS.
export async function fetchJobDetails(job) {
  if (detailCache.has(job.id)) return detailCache.get(job.id);
  const ats = job.ats?.id ? job.ats : atsFromUrl(job.url);
  let out = null;
  if (ats?.kind === "greenhouse" && ats.id) {
    const d = await getJSON(`https://boards-api.greenhouse.io/v1/boards/${ats.board}/jobs/${ats.id}?pay_transparency=true`, { timeout: POSTING_TIMEOUT });
    const pay = d.pay_input_ranges?.[0];
    out = {
      html: decodeEntities(d.content),
      salary: pay ? `${money(pay.min_cents / 100, pay.currency_type)} - ${money(pay.max_cents / 100, pay.currency_type)}` : "",
    };
  } else if (ats?.kind === "lever" && ats.id) {
    const d = await getJSON(`https://api.lever.co/v0/postings/${ats.board}/${ats.id}`, { timeout: POSTING_TIMEOUT });
    const lists = (d.lists || []).map((l) => `<h3>${l.text}</h3><ul>${l.content}</ul>`).join("");
    const r = d.salaryRange;
    out = {
      html: (d.description || "") + lists + (d.additional || ""),
      salary: r ? `${money(r.min, r.currency)} - ${money(r.max, r.currency)}${r.interval ? " " + r.interval.replace("per-", "/ ") : ""}` : "",
    };
  } else if (ats?.kind === "ashby" && ats.id) {
    const d = await ashbyBoard(ats.board);
    const j = (d?.jobs || []).find((x) => x.id === ats.id);
    if (j) out = { html: j.descriptionHtml || "", salary: j.compensation?.compensationTierSummary || "" };
  } else if (job.descriptionHtml) {
    out = { html: job.descriptionHtml }; // Workable: the board already gave it
  } else if (ats?.kind === "smartrecruiters" && ats.id) {
    const d = await getJSON(`https://api.smartrecruiters.com/v1/companies/${encodeURIComponent(ats.board)}/postings/${encodeURIComponent(ats.id)}`, { timeout: POSTING_TIMEOUT });
    const sec = d?.jobAd?.sections || {};
    out = { html: ["companyDescription", "jobDescription", "qualifications", "additionalInformation"].map((k) => (sec[k]?.text ? `<h3>${sec[k].title || ""}</h3>${sec[k].text}` : "")).join("") };
  } else if (ats?.kind === "workday") {
    const d = await getJSON(`https://${ats.host}/wday/cxs/${ats.tenant}/${ats.site}/job/${ats.path}`, { headers: { accept: "application/json" }, timeout: POSTING_TIMEOUT });
    const i = d.jobPostingInfo || {};
    out = { html: i.jobDescription || "", timeType: i.timeType || "" };
  }
  detailCache.set(job.id, out);
  return out;
}

// Posting HTML as plain text, without a DOM (the service worker has none).
export function htmlToText(html) {
  return decodeEntities(
    String(html || "")
      .replace(/<(script|style)[\s\S]*?<\/\1>/gi, " ")
      .replace(/<(br|\/p|\/div|\/li|\/h\d|\/ul|\/ol)\b[^>]*>/gi, "\n")
      .replace(/<li\b[^>]*>/gi, "\n- ")
      .replace(/<[^>]+>/g, " ")
  )
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/[ \t\f\v ]+/g, " ")
    .replace(/ *\n */g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

// Workday's hiringOrganization is the legal entity: "T-Mobile USA, Inc.", or a subsidiary with an
// internal code ("IL00 Mellanox Technologies, Ltd." on NVIDIA's site). Cleaned up, and only used when
// it's the site's own company (it matches the tenant id); otherwise "" (the page's name stays).
export function workdayCompany(legal, tenant = "") {
  const name = String(legal || "")
    .replace(/^[A-Z]{1,4}\d{1,4}\s+/, "")
    .replace(/[,\s]+(inc|llc|l\.?l\.?c|ltd|limited|corp|corporation|co|plc|gmbh|s\.?a|n\.?a|usa|us|holdings?|group)\.?(?=[,\s]|$)/gi, "")
    .replace(/[,\s]+$/, "")
    .trim();
  const squash = (s) => String(s || "").toLowerCase().replace(/[^a-z0-9]/g, "");
  const t = squash(tenant);
  const n = squash(name);
  return n && t && (n.includes(t) || t.includes(n)) ? name : "";
}

// A Workday posting's title, company, location, and description from the site's public job
// endpoint, for any page of the posting (the apply steps too). The application steps don't show the
// description, and their only h1 is the careers site's banner. null when the URL isn't a posting.
export async function fetchWorkdayPosting(url, fetchJSON = getJSON) {
  let clean = url;
  try {
    const u = new URL(url);
    u.pathname = u.pathname.replace(/\/(apply|application)(\/.*)?$/, "");
    u.search = "";
    u.hash = "";
    clean = u.href;
  } catch {
    return null;
  }
  const ats = atsFromUrl(clean);
  if (ats?.kind !== "workday" || !ats.path) return null;
  // Capped: the page's content script waits on this (saveJob) before it watches for a submit.
  const d = await fetchJSON(`https://${ats.host}/wday/cxs/${ats.tenant}/${ats.site}/job/${ats.path}`, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(5000) });
  const i = d?.jobPostingInfo || {};
  const company = workdayCompany(d?.hiringOrganization?.name, ats.tenant);
  return {
    title: String(i.title || "").trim(),
    company,
    location: String(i.location || "").trim(),
    description: htmlToText(i.jobDescription).slice(0, 20000),
  };
}

// A SmartRecruiters posting from its public API, for the posting page
// (jobs.smartrecruiters.com/<Company>/<id>-<slug>) and the application form
// (/oneclick-ui/company/<Company>/publication/<uuid>), which shows no description and whose page has
// no company name. null when the URL isn't one of those.
export async function fetchSmartRecruitersPosting(url, fetchJSON = getJSON) {
  let company = "";
  let id = "";
  try {
    const u = new URL(url);
    if (u.host !== "jobs.smartrecruiters.com") return null;
    const form = u.pathname.match(/^\/oneclick-ui\/company\/([^/]+)\/publication\/([0-9a-f-]{36})/i);
    const posting = u.pathname.match(/^\/([^/]+)\/(\d{6,})(?:-|\/|$)/);
    [company, id] = form ? [form[1], form[2]] : posting ? [posting[1], posting[2]] : ["", ""];
  } catch {
    return null;
  }
  if (!company || !id) return null;
  const d = await fetchJSON(`https://api.smartrecruiters.com/v1/companies/${encodeURIComponent(company)}/postings/${encodeURIComponent(id)}`, { signal: AbortSignal.timeout(5000) });
  const sections = d?.jobAd?.sections || {};
  const description = ["jobDescription", "qualifications", "additionalInformation", "companyDescription"]
    .map((k) => htmlToText(sections[k]?.text || ""))
    .filter(Boolean)
    .join("\n\n");
  return {
    title: String(d?.name || "").trim(),
    company: workdayCompany(d?.company?.name, d?.company?.identifier || company) || String(d?.company?.name || "").trim(),
    location: String(d?.location?.fullLocation || "").trim(),
    description: description.slice(0, 20000),
  };
}

function money(n, cur = "USD") {
  if (n == null || isNaN(n)) return "";
  try {
    return new Intl.NumberFormat("en-US", { style: "currency", currency: cur || "USD", maximumFractionDigits: 0 }).format(n);
  } catch {
    return "$" + Math.round(n).toLocaleString();
  }
}

// ---------- Matching ----------

// Cheap local relevance score (0-100) from title, type, category, location, and recency.
// The role patterns are built once per preferences object (and again if its roles change), not once
// per job: Matches and Add best matches score thousands of jobs in a row.
// prefs may be a list (one per profile): the union of their roles.
const rolePatterns = new WeakMap();
export function roleMatchers(prefs) {
  const list = Array.isArray(prefs) ? prefs.flatMap((p) => p?.roles || []) : prefs.roles || [];
  const roles = list.map((r) => r.toLowerCase().trim()).filter(Boolean);
  const sig = roles.join("\u0001");
  const hit = rolePatterns.get(prefs);
  if (hit && hit.sig === sig) return hit;
  // Whole words, so the role "AI" doesn't match "Maintenance" or "ML" "HTML".
  const word = (w) => new RegExp(`(^|[^a-z0-9])${w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}($|[^a-z0-9])`);
  const out = {
    sig,
    any: roles.length > 0,
    whole: roles.map(word),
    parts: roles.flatMap((r) => r.split(/\s+/).filter((w) => w.length > 2)).map(word),
  };
  rolePatterns.set(prefs, out);
  return out;
}

// A list of preferences (one per profile) scores the best of them.
export function relevance(job, prefs = {}) {
  if (Array.isArray(prefs)) return prefs.length ? Math.max(...prefs.map((p) => relevance(job, p || {}))) : relevance(job, {});
  let s = 0;
  const title = job.title.toLowerCase();
  const roles = roleMatchers(prefs);
  if (roles.any) {
    if (roles.whole.some((re) => re.test(title))) s += 40;
    else if (roles.parts.some((re) => re.test(title))) s += 20;
  } else s += 15;
  const types = prefs.jobTypes || [];
  if (!types.length || types.includes(job.type)) s += 15;
  const cats = prefs.categories || [];
  if (!cats.length || cats.includes(job.category)) s += 15;
  const locs = (prefs.locations || []).map((l) => l.toLowerCase().trim()).filter(Boolean);
  const jobLocs = job.locations.join(" ").toLowerCase();
  if (!locs.length) s += 10;
  else if (locs.some((l) => jobLocs.includes(l))) s += 15;
  if (prefs.remote && (job.remote || /remote/.test(jobLocs))) s += 5;
  const ageDays = (Date.now() - job.posted) / DAY;
  s += Math.max(0, 15 - ageDays / 2);
  return Math.round(Math.min(100, s));
}

// Hard filters for the Matches feed: respects job type / category preferences.
// A list of preferences (one per profile) passes when any of them does.
export function matchesPrefs(job, prefs = {}) {
  if (Array.isArray(prefs)) return !prefs.length || prefs.some((p) => matchesPrefs(job, p || {}));
  if (prefs.jobTypes?.length && !prefs.jobTypes.includes(job.type)) return false;
  if (prefs.categories?.length && !prefs.categories.includes(job.category)) return false;
  return true;
}

// Experience level label for "Requirements at a glance".
export function experienceLevel(job) {
  if (job.type === "Internship") return "Internship";
  if (job.type === "New grad") return "New grad / Entry level";
  if (/\b(senior|sr\.?|staff|principal|lead)\b/i.test(job.title)) return "Senior";
  if (/\b(junior|jr\.?|entry)\b/i.test(job.title)) return "Entry level";
  return "Mid level";
}

export function degreesFromText(text) {
  const out = [];
  if (/bachelor|\bb\.?s\.?\b|\bb\.?a\.?\b|undergraduate/i.test(text)) out.push("Bachelor's");
  // "MS" alone, but not Microsoft products ("MS Excel", "MS Teams").
  if (/master|\bm\.?s\.?\b(?! ?(office|excel|word|teams|access|sql|project|azure|dynamics|outlook|powerpoint|365))|\bmba\b/i.test(text)) out.push("Master's");
  if (/\bph\.?d\b|doctor(ate|al)/i.test(text)) out.push("PhD");
  return out;
}

// Degree levels, low to high. A job's minimum degree is the lowest it *requires* ("preferred" and
// "a plus" don't count); a job above the user's level isn't recommended (Matches, Add best matches,
// alerts) and sits behind a link in Jobs. When unsure, the job is shown.
export const DEGREE_NAMES = ["No degree", "Associate", "Bachelor's", "Master's", "PhD"];
// Spelled-out degrees count anywhere. Abbreviations ("MS", "BA", "BSN") count in a degree's own name,
// but in a posting only next to degree words ("MS in", "BS/MS", "BS, MS, or PhD", "MS degree"):
// alone they're too often something else ("50 ms", "the BA team", "Ms. Jones", Mississippi).
const DEGREE_WORDS = [
  [4, /\bph\.? ?d\b|\bdoctor(ate|al)\b|\bd\.?phil\b/i],
  [3, /\bmaster['’]s\b|\bmasters? (degree|in\b|of (science|arts|business|engineering|fine|public|social|education|computer|information|applied|professional))|\bmba\b|\bm\.?phil\b/i],
  [2, /\bbachelor|\bundergraduate\b/i],
  [1, /\bassociate['’]s\b|\bassociates? degree\b|\bassociate (of|in) (arts|science|applied)/i],
  [0, /\bhigh school\b|\bsecondary school\b|\bged\b/i],
];
const DEGREE_ABBRS = [
  [3, "m\\.?s\\.?c?|m\\.?eng|m\\.?tech|mca|m\\.a\\.|ms(?:cs|e|ee|w)|mph|mfa|m\\.?ed|mpp|mpa|m\\.?arch|masc|llm"],
  [2, "b\\.?s\\.?c?|b\\.?a|b\\.?eng|b\\.?tech|b\\.e|bba|bca|bs(?:e|n|ee)|bfa|b\\.?arch|b\\.?com|basc|a\\.b\\."],
  [1, "a\\.a\\.?s?|a\\.s\\."],
].map(([l, a]) => [
  l,
  new RegExp(`\\b(?:${a})(?![a-z])`, "i"),
  new RegExp(`\\/\\s*(?:${a})(?![a-z])|\\b(?:${a})(?![a-z])\\.?(?=\\s*(?:\\/|,|\\(|in\\b|or\\b|and\\b|degree))`, "i"),
]);
// inText: a posting's sentence (abbreviations need degree words next to them), not a degree's name.
const levelsIn = (s, inText = false) => {
  s = s
    .replace(/\b[A-Z][a-z]+(?: [A-Z][a-z]+)*,? MS\b/g, "") // "Jackson, MS" is Mississippi
    .replace(/\bms[ -](office|excel|word|teams|access|sql|project|azure|dynamics|outlook|powerpoint|365|visio|windows|dos)\b/gi, "");
  const out = new Set(DEGREE_WORDS.filter(([, re]) => re.test(s)).map(([l]) => l));
  for (const [l, name, text] of DEGREE_ABBRS) if ((inText ? text : name).test(s)) out.add(l);
  return [...out];
};

// One degree's level ("B.S. Computer Science" -> 2), or null when it names none.
export function degreeLevelOf(s) {
  const l = levelsIn(String(s || ""));
  return l.length ? Math.max(...l) : null;
}

// The user's highest degree, finished or in progress. null when nothing readable is filled in (not
// "no degree": nothing is filtered then). A high school gives 0 only when no other school or degree is
// listed: next to a college degree this can't read ("Diplome d'ingenieur"), it's unknown, not none.
export function userDegreeLevel(profile = {}) {
  const levels = [];
  let unread = false;
  const add = (degree, school = "") => {
    const l = degreeLevelOf(degree);
    if (l != null) levels.push(l);
    else if (/high school|secondary school/i.test(school)) levels.push(0);
    else if (String(degree || "").trim() || String(school || "").trim()) unread = true;
  };
  add(profile.degree);
  for (const e of profile.education || []) add(e?.degree, e?.school);
  const top = levels.length ? Math.max(...levels) : null;
  return top === 0 && unread ? null : top;
}

const PREF_RE = /\b(preferred|preferably|nice[ -]to[ -]have|bonus|a plus|ideally|desired|desirable)\b/i;
const PREF_HEAD = /\b(preferred|nice[ -]to[ -]have|bonus|desired|desirable|plus)\b/i;
const REQ_HEAD = /\b(required|requirements?|minimum|basic|qualifications|must|need|who you are)\b/i;
const EQUIV_RE = /\bor (an? )?equivalent\b|equivalent (practical |work |professional |combination)|\bor related experience\b/i;

// { min, preferred, equivalent } for a job: the lowest required level, the lowest preferred one
// (null when none), and whether equivalent experience is accepted. A list's own `degrees` field (the
// degrees it accepts) wins; otherwise the text is read sentence by sentence under its headings.
export function degreeRequirement(job = {}, text = "") {
  if (job.degrees?.length) {
    const l = job.degrees.map(degreeLevelOf).filter((x) => x != null);
    return { min: l.length ? Math.min(...l) : null, preferred: null, equivalent: false };
  }
  const req = [];
  const pref = [];
  let equivalent = /\bno degree (is )?required\b|\bdegree not required\b/i.test(text);
  let section = null;
  for (const raw of String(text || "").split(/\r?\n/)) {
    const line = raw.replace(/^[\s•*\-–·]+/, "").trim();
    if (!line) continue;
    // A heading: not a bullet, short, no degree, and ends in ":" or names a section ("Preferred
    // Qualifications"). A short bullet ("3+ years of Python") never starts a new section.
    const bullet = /^\s*[•*\-–·]/.test(raw);
    const named = levelsIn(line, true);
    if (!bullet && line.length <= 60 && !named.length && (/:$/.test(line) || (!/[.;!?]/.test(line) && (PREF_HEAD.test(line) || REQ_HEAD.test(line))))) {
      section = PREF_HEAD.test(line) ? "preferred" : REQ_HEAD.test(line) ? "required" : null;
      continue;
    }
    for (const s of line.split(/(?<=[.;!?])\s+/)) {
      const l = levelsIn(s, true);
      if (!l.length) continue;
      if (EQUIV_RE.test(s)) equivalent = true;
      (section === "preferred" || PREF_RE.test(s) ? pref : req).push(Math.min(...l));
    }
  }
  let min = req.length ? Math.min(...req) : null;
  const title = String(job.title || "");
  if (levelsIn(title, true).join() === "4") min = 4;
  return { min, preferred: pref.length ? Math.min(...pref) : null, equivalent };
}

// Jobs' list: what to show, and what sits behind "N hidden: require a higher degree".
export function splitByDegree(jobs = [], level = null) {
  const shown = [];
  const hidden = [];
  for (const j of jobs) (degreeFits(j, level) ? shown : hidden).push(j);
  return { shown, hidden };
}

// Does a job fit a user at `level`? Unknown on either side, or equivalent experience: yes.
export function degreeFits(job, level, text = "") {
  if (level == null) return true;
  const { min, equivalent } = degreeRequirement(job, text);
  return min == null || equivalent || min <= level;
}

export function sponsorshipFromText(text) {
  if (/(will not|won't|cannot|unable to|not able to|do(es)? not)\s+(offer\s+|provide\s+)?sponsor/i.test(text)) return "Does not offer sponsorship";
  if (/u\.?s\.? citizen(ship)? (is )?required|must be a u\.?s\.? citizen/i.test(text)) return "U.S. citizenship required";
  if (/(will|can) sponsor|sponsorship (is )?available|offers? (visa )?sponsorship/i.test(text)) return "Offers sponsorship";
  return "";
}
