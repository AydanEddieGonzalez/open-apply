# Job Alerts Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A grouped browser notification every 6 hours (while Chrome runs) when new jobs at followed companies, or new postings matching the user's roles, appear.

**Architecture:** Pure rules in a new `src/lib/alerts.js` (what's new, notification text, seen-list upkeep). `background.js` runs a 6-hour `jobAlerts` alarm that calls `loadJobs`, applies the rules, stores state in `chrome.storage.local.jobAlerts`, and shows one `chrome.notifications` notification. The Matches view puts alerted ("fresh") jobs first with a "New" tag.

**Tech Stack:** Plain JS ES modules, MV3 service worker, node:test with the in-memory chrome mock.

**Spec:** `docs/superpowers/specs/2026-12-10-job-alerts-design.md`

## Global Constraints
- `DEFAULT_SETTINGS.jobAlerts: true`. Alarm name `jobAlerts`, `periodInMinutes: 360`.
- First check (no `seen`) notifies nothing. Turning off clears `seen`.
- Seen list capped at 20,000 ids. One notification id `"jobAlerts"`, buttons `See jobs`, `Turn off`.
- No server; no em dashes in copy; new permission `notifications` needs a `### notifications` listing entry.
- Job identity: `job.id` (what `hiddenJobs` and Matches already use).

## Review Focus
- Offline check (loadJobs returns the previous cache with `errors`, or no jobs): must not reseed or alert (Task 2 test `offline check changes nothing`).
- Alerts turned off then on: must re-seed silently, never burst (Task 2 test `off then on re-seeds`).
- A job grouped with its other openings: one count, not several (Task 1 `openings count once`).
- A role like "AI" must not match "Maintenance" (Task 1 `whole-word roles`).
- A check while one is already running (alarm + startup catch-up together): no double notification (Task 2 `one check at a time`).

---

### Task 1: Pure alert rules (`src/lib/alerts.js`)

**Files:**
- Create: `src/lib/alerts.js`
- Modify: `src/lib/jobs.js` (export `roleMatchers`)
- Test: `tests/alerts.test.mjs`

**Interfaces:**
- Produces:
  - `newAlertJobs({ jobs, seen: Set<string>, prefs, isApplied: (job)=>bool, hidden: Set<string> }) -> { followed: Job[], matches: Job[] }`: unseen (by `id`), not applied, not hidden, after `groupOpenings`; followed = `source === "followed"`; matches = not followed, `roleMatchers(prefs).whole` hits the lowercased title, and `matchesPrefs(job, prefs)`; no roles -> no matches. Each list sorted by `relevance(job, prefs)` desc.
  - `alertText({ followed, matches }) -> { title, message } | null`: null when both empty. N = total.
    - only followed: title `N new job(s) at companies you follow`;
    - only matches: `N new match(es)`;
    - both: `N new matches, incl. K at <Company> (followed)` where Company is `followed[0].company` and K the count of followed jobs at that company... simpler and pinned: K = `followed.length`, Company = `followed[0].company`, and when followed span several companies, `incl. K from companies you follow`.
    - message: `<title> · <company>` of `followed[0] || matches[0]`, plus `, and M more` when N > 1.
  - `nextSeen(prevSeen: string[], jobs) -> string[]`: ids of `jobs` (the current list), deduped, capped at 20,000 (keep the newest `posted`).
- Consumes: `groupOpenings`, `matchesPrefs`, `relevance`, `roleMatchers` from jobs.js.

- [ ] **Step 1: Write failing tests** in `tests/alerts.test.mjs` with a `job(id, title, company, extra)` helper (`posted: Date.now()`, `locations: []`, `type: "Internship"`, `category: "Software"`):
  - `followed always alert`: a followed job with no roles set -> `followed.length === 1`, `matches.length === 0`.
  - `matches need a role match and filters`: roles `["Software Engineer"]`, jobTypes `["Internship"]`: "Software Engineer Intern" (Internship) in; "Software Engineer" (Full-time) out; "Product Designer" out.
  - `whole-word roles`: role `"AI"` doesn't match "Maintenance Technician".
  - `seen, applied, hidden excluded`.
  - `openings count once`: two jobs same company/title/locations, different ids -> one match.
  - `text`: followed-only (2 jobs) -> `"2 new jobs at companies you follow"`; matches-only (1) -> `"1 new match"`, message without "and"; both (1 followed at Stripe + 4 matches) -> title `"5 new matches, incl. 1 at Stripe (followed)"`, message `"<followed title> · Stripe, and 4 more"`; followed at two companies + matches -> `incl. 2 from companies you follow`; empty -> null.
  - `seen cap`: 20,005 jobs -> 20,000 ids, the 5 oldest dropped.
- [ ] **Step 2: Run** `node --test tests/alerts.test.mjs`. Expected: FAIL (module not found).
- [ ] **Step 3: Implement** `src/lib/alerts.js` and `export` `roleMatchers` in jobs.js.
- [ ] **Step 4: Run** `node --test tests/alerts.test.mjs` then `npm test`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(alerts): rules for new jobs and notification text`.

### Task 2: Background check, alarm, notification

**Files:**
- Modify: `src/lib/storage.js` (`DEFAULT_SETTINGS.jobAlerts: true`; `getJobAlerts()`, `updateJobAlerts(fn)` with `withLock("jobAlerts", ...)`)
- Modify: `src/background.js`, `manifest.json` (`"notifications"` in `permissions`)
- Modify: `tests/background.test.mjs` (mock `chrome.notifications`: `create`, `clear`, `onClicked`, `onButtonClicked`; recorded calls)
- Modify: `store/listing.md` (`### notifications`: "Shows a job alert when new jobs match your roles or a company you follow. Checked every 6 hours while Chrome is open. You can turn it off in Settings or from the alert."), `docs/privacy.html` (the background fetch line)

**Interfaces:**
- Produces: `checkJobAlerts({ loadJobs: injected? })` exported from background.js for tests as `bg.checkJobAlerts(fetchJobs?)`, where `fetchJobs` defaults to `({settings, profile}) => loadJobs({ settings, profile })` and returns the cache `{ jobs, errors, fetchedAt }`. Returns `{ notified: number, seeded?: true, skipped?: string }`.
- State: `jobAlerts = { seen: string[], fresh: string[], lastCheck: { at, found } }`.
- Ruling taken from the spec ("off clears the alarm"): the alarm is created on install/startup **always**, and a check with `jobAlerts` off clears `seen` and returns `{ skipped: "off" }`. This keeps the setting a plain toggle (no message handler) at the cost of a cheap no-op every 6 hours.

Behavior of `checkJobAlerts`:
1. Off -> `updateJobAlerts(s => ({ ...s, seen: [] }))`, return skipped.
2. A module-level promise guards against overlap: a second call while one runs returns the same promise.
3. `cache = await fetchJobs(...)`; if `!cache?.jobs?.length` or (`cache.errors?.length` and `cache.fetchedAt` is older than this check's start) -> return `{ skipped: "offline" }`, state unchanged.
4. No `seen` (empty) -> save `seen = nextSeen([], jobs)`, `lastCheck`, return `{ seeded: true, notified: 0 }`.
5. Else `newAlertJobs` with `isApplied = appliedMatcher(tracker, jobKey)`, `hidden = new Set(await getHiddenJobs())`; save `seen = nextSeen(seen, jobs)`, `fresh = [...fresh, ...new ids]` (capped 500), `lastCheck`; if `alertText` is non-null -> `chrome.notifications.create("jobAlerts", { type: "basic", iconUrl: chrome.runtime.getURL("src/icons/icon128.png"), title, message, buttons: [{ title: "See jobs" }, { title: "Turn off" }], priority: 0 })`.
- Listeners (top level): `onClicked("jobAlerts")` and button 0 -> open/focus dashboard `src/app/app.html#matches` (reuse an open dashboard tab if one exists, as other code does; else `tabs.create`), clear the notification; button 1 -> `updateSettings(s => ({ ...s, jobAlerts: false }))`, clear `seen`, clear the notification.
- Alarm: `onInstalled` / `onStartup` create `jobAlerts` (360 min) and, on startup, run a check when `lastCheck` is missing or older than 6h. `onAlarm` name `jobAlerts` -> `checkJobAlerts()`.

- [ ] **Step 1: Write failing tests** in `tests/background.test.mjs` (a fake `fetchJobs` returning given jobs):
  - `first check seeds silently`: no notification, `store.jobAlerts.seen` has the ids.
  - `new followed job notifies once`: second check with one more followed job -> one `create` call with title `1 new job at companies you follow`, `fresh` holds its id.
  - `offline check changes nothing`: fetch returns `{ jobs: [] }` -> no notification, `seen` unchanged.
  - `off then on re-seeds`: settings `jobAlerts: false` -> check clears `seen`; set true, check with new jobs -> seeds, no notification.
  - `one check at a time`: two concurrent calls with a slow fetch -> fetch called once, at most one notification.
  - `Turn off button`: invoke the `onButtonClicked` listener with `("jobAlerts", 1)` -> `settings.jobAlerts === false`, `seen` empty.
- [ ] **Step 2: Run** `node --test tests/background.test.mjs`. Expected: new tests FAIL.
- [ ] **Step 3: Implement** storage helpers, background code, manifest permission, listing entry, privacy line: "Job alerts (on by default, Settings → Behavior): every 6 hours while Chrome is open, OpenApply fetches the same job lists and followed-company job boards the dashboard reads, to see what's new. The comparison happens in your browser, and nothing about you is sent."
- [ ] **Step 4: Run** `npm test`. Expected: PASS (incl. `tests/store.test.mjs`).
- [ ] **Step 5: Commit** `feat(alerts): 6-hour check, one grouped notification, Turn off`.

### Task 3: Settings row and "New" in Matches

**Files:**
- Modify: `src/app/views/profile.js` (Behavior section, beside `showLogos`), `src/app/views/matches.js`, its CSS file for the tag (`src/app/app.css` or the view's existing stylesheet)
- Modify: `tests/e2e.py` (dashboard section)

**Interfaces:**
- Consumes: `getJobAlerts`, `updateJobAlerts` (Task 2).
- Settings: `settingRow("jobAlerts", "Job alerts", "A notification when new jobs match your roles or a company you follow. Checks every 6 hours while Chrome is open.")`.
- Matches: on load read `fresh`; in `buildList` the fresh jobs sort first (then the current order); the card shows a small `New` tag (class `tag new`) for them; after the first render, `updateJobAlerts(s => ({ ...s, fresh: [] }))` (the list keeps its tags until the page is left, using the set read at load).

- [ ] **Step 1: e2e checks**: set `jobAlerts.fresh` to one cached job's id in storage, open `#matches`, assert the first card shows `New`; then storage `fresh` is `[]`. Settings → Behavior shows "Job alerts" switched on.
- [ ] **Step 2: Run** `python tests/e2e.py`. Expected: new checks FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `python tests/e2e.py` and `npm test`. Expected: ALL PASSED.
- [ ] **Step 5: Commit** `feat(alerts): settings row and New in Matches`.

### Task 4: Docs
- [ ] **Step 1:** CLAUDE.md: `src/lib/alerts.js` and `tests/alerts.test.mjs` in Architecture; a short "Job alerts" section (alarm, first check seeds, off clears seen, fresh -> New in Matches); `docs/privacy.html` already updated in Task 2.
- [ ] **Step 2:** `npm test`; commit `docs: job alerts in CLAUDE.md`.
