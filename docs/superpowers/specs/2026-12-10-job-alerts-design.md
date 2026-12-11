# Job alerts

## Why
Once OpenApply is public, users need a reason to come back between applying sessions. Today jobs are only
fetched while the dashboard is open (`app.js` `loadJobs`), so a good posting can sit unseen for days. An
alert when a job worth applying to appears brings them back at the right moment.

## Goals
- A browser notification when new jobs worth applying to show up: any new role at a followed company, and
  new postings whose title matches one of the user's roles (and pass their job type / category filters).
- One grouped notification per check, never one per job.
- On by default, easy to turn off (Settings and the notification's own button).

## Non-goals
- Email or phone alerts, or anything that needs a server.
- Alerts while Chrome is closed (a browser limit).
- Per-company or per-role alert settings, quiet hours, digests by day.

## Anti-goals (a failure even if it works)
- A flood: "312 new matches" on install, or a notification every few minutes in internship season.
- Alerting a job the user already applied to or hid.
- Alerting on the 0-100 `relevance()` score alone: with no preferences set it rates almost everything ~70.

## Approaches
- **A. The service worker runs `loadJobs` on a 6-hour alarm and diffs against what it saw last (picked).** It
  shares the dashboard's IndexedDB cache, so a check right after the dashboard loaded costs nothing, and the
  dashboard then opens on fresh data.
- B. Background checks only followed companies (small APIs); the big community lists stay dashboard-only.
  Lighter, but matches would never alert, and most new users follow no one. It defeats the why.
- C. A timed reminder ("check your matches") without fetching. Can't say anything is actually new.

## Design
**Settings.** `DEFAULT_SETTINGS.jobAlerts: true`. Settings -> Behavior gets a row "Job alerts": "A notification
when new jobs match your roles or a company you follow. Checks every 6 hours while Chrome is open."

**Schedule (background.js).** Alarm `jobAlerts`, `periodInMinutes: 360`, created on install/startup when
`jobAlerts` is on (same pattern as `resumeInboxCheck`), with a catch-up check at startup when the last check is
over 6 hours old. Turning the setting off clears the alarm; on creates it. A check runs `loadJobs({ settings,
profile })` (not forced: the 6-hour cache is reused).

**What's new (pure, `src/lib/alerts.js`).**
- State in `chrome.storage.local.jobAlerts`: `{ seen: [jobKey...], lastCheck: { at, found }, fresh: [jobKey...] }`.
  `seen` holds the keys of every job in the last check (capped at 20,000; the oldest dropped).
- `newAlertJobs({ jobs, seen, prefs, isApplied, hidden })` -> `{ followed: [], matches: [] }`:
  - unseen jobs only;
  - not applied (`appliedMatcher` from tracker.js) and not hidden (`hiddenJobs`);
  - `followed`: `source === "followed"`;
  - `matches`: a title matching one of `prefs.roles` (whole-role match, as `relevance` uses for its +40) and
    `matchesPrefs(job, prefs)`; none when `prefs.roles` is empty.
  - `groupOpenings` first, so one role posted in several places counts once.
- **First check** (no `seen` yet, i.e. after install, or after the setting was off): seed `seen`, notify nothing.
  Turning alerts off clears `seen`, so turning back on re-seeds silently.
- If the check's job list came back empty (offline) or is the previous cache with errors only, `seen` is left as is.

**Notification.** `chrome.notifications.create("jobAlerts", ...)`, type basic, the extension icon, replacing the
previous one:
- title: `N new matches` (or `N new jobs at companies you follow` when all are followed), with
  `, incl. K at <Company> (followed)` when both kinds are present (K and the top followed company);
- message: `<Title> · <Company>` of the best one (followed first, then highest `relevance`), plus `, and M more`;
- buttons: `See jobs`, `Turn off`.
- Clicking it or See jobs opens (or focuses) the dashboard at `#matches`. Turn off sets `jobAlerts: false`,
  clears the alarm and `seen`, and clears the notification.
- `fresh` keeps the alerted keys until the Matches page is next opened; Matches shows a "New" tag on them,
  then clears `fresh`.

**Manifest and docs.** Add `notifications` to `permissions`; `store/listing.md` gets a `### notifications`
entry; `docs/privacy.html` says the background now fetches the same job lists and followed-company boards the
dashboard reads, every 6 hours while job alerts are on, and nothing leaves the browser.

**Tests.**
- Unit (`tests/alerts.test.mjs`): first check seeds and alerts nothing; followed always alert; matches need a
  role match and pass filters; no roles -> only followed; applied and hidden excluded; openings grouped;
  notification text for followed-only, matches-only, both, one job; `seen` cap.
- Background (`tests/background.test.mjs` mock): the alarm is created when on and cleared when off; a check with
  two new jobs creates one notification; Turn off clears the setting and alarm.
- `tests/store.test.mjs` already fails without a listing entry for the new permission.

## Left to the builder
Exact wording beyond the strings above (short, no em dashes), the "New" tag's styling, where the alerts state
helpers live (alerts.js vs storage.js, following the existing lock pattern for read-modify-write).
