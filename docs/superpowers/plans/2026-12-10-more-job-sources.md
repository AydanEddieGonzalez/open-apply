# More Job Sources Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Two more community internship lists, Remotive and Arbeitnow (off by default), and following companies on Workday, SmartRecruiters, and Workable.

**Architecture:**
- Feeds gain a `format`, read by one small reader each in `src/lib/jobs.js`.
- `loadJobs` drops a job that an earlier feed already has (same company, title, and location).
- `getSettings` appends new default feeds missing from saved settings.
- Following adds three kinds to `companyFromLink` / `fetchCompanyJobs` / `fetchJobDetails`.

**Tech Stack:** Plain JS MV3 extension, node:test, Playwright e2e.

**Spec:** `docs/superpowers/specs/2026-12-10-more-job-sources-design.md`

## Global Constraints

- No new Chrome permissions, no API keys, no server. Endpoints:
  - `https://raw.githubusercontent.com/vanshb03/Summer2027-Internships/dev/.github/scripts/listings.json`
  - `https://raw.githubusercontent.com/Boardsweep/summer-2027-internships/main/listings.json`
  - `https://remotive.com/api/remote-jobs`
  - `https://www.arbeitnow.com/api/job-board-api`
  - Workday: POST `https://<host>/wday/cxs/<tenant>/<site>/jobs`
  - SmartRecruiters: `https://api.smartrecruiters.com/v1/companies/<Company>/postings`
  - Workable: `https://apply.workable.com/api/v1/widget/accounts/<shortcode>?details=true`
- New default feeds:
  - ids: `vansh` (simplify format, Internship, on), `boardsweep` (boardsweep, Internship, on), `remotive` (remotive, Full-time, off), `arbeitnow` (arbeitnow, Full-time, off);
  - names: "Internships (vanshb03)", "Internships (Boardsweep)", "Remote jobs (Remotive)", "Jobs (Arbeitnow)".
- Feed order: Simplify's first, so its copy wins the cross-list dedupe.
- Remotive jobs show "via Remotive" as their source line.
- Paging caps: Workday 200 jobs, SmartRecruiters 300.
- UI copy short, no em dashes. Update `docs/privacy.html` (new hosts) and CLAUDE.md.

## Review Focus

1. A feed that fails or returns a different shape (an object, an error page) must not break the others. Each reader returns `[]` on a bad shape (Task 1 test).
2. A Boardsweep row with `location` as a string vs an array, and an ISO date (Task 1 test).
3. Workday "Posted Today", "Posted Yesterday", "Posted 30+ Days Ago" (Task 2 test).
4. A SmartRecruiters link with a job path (`/Company/744-title`) still follows the company (Task 2 test).
5. A saved settings object from before this change gets the new feeds once, keeping the user's edits to the old ones (Task 1 test).

---

### Task 1: Feed formats, new default feeds, migration, cross-list dedupe

**Files:** Modify `src/lib/jobs.js` (`fetchFeed`, `loadJobs`, new readers), `src/lib/storage.js` (`DEFAULT_SETTINGS.jobFeeds`, `getSettings`). Test `tests/dashboard.test.mjs`.

**Interfaces:**
- Produces: `rowsFromFeed(data, feed) -> job[]` (pure; dispatches on `feed.format || "simplify"`; never throws; `[]` for a bad shape). `fromBoardsweep(row, type)`, `fromRemotive(row)`, `fromArbeitnow(row)` produce the `fromCommunity` job shape with ids `bs:`, `rm:`, `an:` and `source: "list"`, plus `via: "Remotive"` for Remotive.
- `withNewDefaultFeeds(saved: feed[]) -> feed[]` (storage.js): saved feeds kept as they are, then any default feed whose id is missing, appended in default order.
- `dedupeAcrossFeeds(lists: job[][]) -> job[]` (jobs.js): flattens in order. It drops a job whose `jobKey(url)` was seen, or whose company + title + location was seen in an *earlier* list.

- [ ] **Step 1: Write failing tests** in `tests/dashboard.test.mjs`:
  - `rowsFromFeed` maps one sample row per format:
    - Boardsweep: `{company, title, location: "NYC, NY", url, date_posted: ISO, no_sponsorship: true, tracks: ["aiml"]}` gives `locations ["NYC, NY"]`, posted as the ISO time, category "AI/ML/Data", and sponsorship "Does Not Offer Sponsorship";
    - Remotive: `{id, url, title, company_name, candidate_required_location, publication_date, job_type}`;
    - Arbeitnow: `{slug, url, title, company_name, location, remote, created_at (seconds)}`.
  - `rowsFromFeed({ error: "x" }, { format: "boardsweep" })` and `rowsFromFeed("<html>", {})` give `[]`.
  - `withNewDefaultFeeds([{ id: "internships", url: "https://x/own.json", enabled: false }])` keeps the edited feed first and unchanged, then appends `newgrad, vansh, boardsweep, remotive, arbeitnow`. Running it twice adds nothing.
  - `dedupeAcrossFeeds([[A], [A' (same company/title/location, other url)]])` gives `[A]`. `dedupeAcrossFeeds([[A, A2 (same name, other url)]])` keeps both.
- [ ] **Step 2: Run** `node --test tests/dashboard.test.mjs`. Expected: FAIL (not exported).
- [ ] **Step 3: Implement.**
  - `fetchFeed` → `getJSON` then `rowsFromFeed`.
  - The 120-day cutoff and `active` filter apply per format: Boardsweep/Remotive/Arbeitnow rows have no `active`, so treat them as active.
  - `loadJobs` uses `dedupeAcrossFeeds([...feedResults, ...companyResults])`.
  - `getSettings` maps `jobFeeds` through `withNewDefaultFeeds`.
  - Add the four default feeds.
- [ ] **Step 4: Run** `npm test`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(jobs): two more internship lists, Remotive and Arbeitnow (off), one copy per job across lists`.

### Task 2: Follow companies on Workday, SmartRecruiters, Workable

**Files:** Modify `src/lib/jobs.js` (`atsFromUrl`, `companyFromLink`, `fetchCompanyJobs`, `fetchJobDetails`, new `fromWorkdayList`, `fromSmartRecruiters`, `fromWorkable`, `workdayPostedOn`), `src/app/views/profile.js` (follow copy names the systems). Test `tests/dashboard.test.mjs`.

**Interfaces:**
- `companyFromLink(link)` also returns:
  - `{ kind: "workday", board: "<tenant>|<site>", host, name }` for `*.myworkdayjobs.com/<locale?>/<site>/...`;
  - `{ kind: "smartrecruiters", board: "<Company>", name }` for `jobs.smartrecruiters.com/<Company>[/...]`;
  - `{ kind: "workable", board: "<shortcode>", name }` for `apply.workable.com/<shortcode>[/...]`.
- `fetchCompanyJobs(c, fetchJSON = getJSON)` handles the three kinds, with paging caps. It takes an injectable `fetchJSON(url, opts)` for tests.
- `workdayPostedOn(text, now = Date.now()) -> number`: "Today" is now, "Yesterday" is now - 1 day, "N Days Ago" is N days back, "30+ Days Ago" is 30 days back, anything else is 0.
- Jobs carry `ats: { kind, board, id }`. `fetchJobDetails` for SmartRecruiters uses `fetchSmartRecruitersPosting(job.url)`; for Workable it uses the description kept from the list (`job.descriptionHtml`).

- [ ] **Step 1: Write failing tests:**
  - `companyFromLink` for each new link form, including `https://oclc.wd1.myworkdayjobs.com/en-US/OCLC_Careers/job/X_R1`, `https://jobs.smartrecruiters.com/Visa/744000-intern`, and `https://apply.workable.com/huggingface/j/ABC/`;
  - `workdayPostedOn` cases;
  - `fetchCompanyJobs` with a fake `fetchJSON`:
    - Workday: two pages (`total: 25`; 20 + 5 rows) gives 25 jobs, each with url `https://<host>/en-US/<site><externalPath>`;
    - SmartRecruiters: `content[]` and `totalFound` paging gives jobs with url `https://jobs.smartrecruiters.com/<Company>/<id>`;
    - Workable: `jobs[]` with `shortcode` and `description` gives jobs with url `https://apply.workable.com/<sc>/j/<shortcode>/` and `descriptionHtml`.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.** Workday paging is a POST with body `{ limit: 20, offset, searchText: "", appliedFacets: {} }`, header `content-type: application/json`.
- [ ] **Step 4: Run** `npm test`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(jobs): follow companies on Workday, SmartRecruiters, and Workable`.

### Task 3: Source labels, privacy policy, docs, e2e

**Files:** Modify `src/app/views/job-detail.js` (meta line: "Company you follow", `"via " + job.via` when set, else "Community list"), `docs/privacy.html`, CLAUDE.md, `tests/e2e.py` (a second mocked feed at `raw.githubusercontent.com` with one new job and one duplicate of an existing Simplify row; the Jobs page lists the new one once and the duplicate once). Test: e2e.

- [ ] **Step 1: Write the e2e check** `"jobs: a second list adds its jobs, and one already in Simplify's isn't shown twice"`. Mock the vanshb03 URL path. The e2e settings use only its own feeds, so add that feed to the e2e settings. Run; expect FAIL.
- [ ] **Step 2: Implement** the meta line and the docs, then run e2e, `npm test` (store tests pin privacy.html parts). Expected: PASS.
- [ ] **Step 3: Commit** `docs: new job sources in the privacy policy; source line for job boards`.
