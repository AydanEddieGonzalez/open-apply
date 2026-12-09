# Autopilot panel, unknown sites, and today's date

Date: 2026-12-09. Status: approved approach, design for review.

## Why

The owner ran Autopilot, pressed Pause to fix something on the form, and found no way to continue:
Start opened a new tab and loaded the job from its posting again, so the fixed and filled form was
lost. The side panel's Autopilot tab is also hard to read during a run: the fit score is only on the
Apply tab, statuses are internal words ("pending", "review"), and the Continue for a job that's
waiting on the user lives on the Apply tab while the run shows the Autopilot tab.

Two more things came up in the same pass: on sites without an adapter, "Try it anyway" is a click the
user makes on every page; and a question like "Today's date" is never answered.

## Goals

1. Pause keeps the job where it is. Resume continues on the same page, in the same tab, with nothing
   reloaded or refilled over the user's edits.
2. The Autopilot tab shows the job in progress at the top: title, company, fit score, what it needs
   from the user (each item jumps to its field), and one main button for the next step.
3. Queue rows show the fit score when one is known, with the dashboard's status words, progress,
   "Open tab" for jobs left open in their own tab, and a confirmation before Clear.
4. On a site without an adapter, the panel tries the page by itself once the user has allowed
   OpenApply on all sites, but only on pages that look like a job.
5. "Today's date" and similar fields are filled with today's date, in the format the box wants, and
   the AI knows today's date.

## Non-goals

- No change to when Autopilot may submit (the review gate in CLAUDE.md stays as is).
- No new adapter (iCIMS is a separate piece of work).
- The dashboard's Autopilot page keeps its layout; only shared fixes (pause and resume, labels) reach it.

## Anti-goals

- Resume must never reload the job or clear what the user typed. That's the bug being fixed.
- Auto-try must not save job records for ordinary pages (news, email, shopping) the panel is open on.
- A date must never land in a box that isn't asking for today (a start date, a birth date, an
  education or work date).

## Approaches

Picked in conversation: the five changes as listed in Goals, with auto-try limited to job-looking
pages (the owner agreed to that over trying every page).

- **Pause.** Considered: keep Pause as is and make Start smarter about the old tab. Rejected: Start
  makes a new tab on purpose (Chrome only opens a side panel during a click), so Pause itself has to
  keep the tab and the job. Picked: a paused state with Resume.
- **Score in Autopilot.** Considered: a score column in the queue only. Picked: a "Now" card for the
  current job plus a score on each row, because the user acts on the current job.
- **Auto-try.** Considered: every page once permission is granted. Picked: job-looking pages only, so
  ordinary pages don't get job records.

## Design

### 1. Pause and Resume (background.js, content.js, both Autopilot views)

- `queueStop` sets `running: false` and `paused: true` and keeps `currentIndex`, `tabId`, and the
  current item's status (`running` or `review`), instead of putting the item back to `pending`.
- New `queueResume`:
  - If the queue tab is still open, it sets `running: true`, `paused: false` and sends that tab
    `oa:resume`. The content script then does what the side panel's Continue does in a run
    (`fillPage({ auto: true })`). It fills only empty fields, steps on, and submits only under the
    existing review-gate rules. No navigation.
  - If the tab was closed, the job goes back to `pending`, `paused` clears, and the run goes on with
    `advanceQueue` as Start does today (a new tab is unavoidable then).
  - Called from the side panel or dashboard click that offers Resume.
- `queueStart` refuses while paused (`{ paused: true }`); the UI shows Resume there instead of Start.
  Clear and removing the current item end the pause.
- A fill already in progress when Pause is pressed must not step or submit afterwards: before
  pressing Next or Submit in a run, the content script asks `queueRun` and stops if the run is no
  longer running.
- Closing the queue tab while paused: the job goes back to `pending`, the pause ends (the existing
  `onRemoved` listener).
- `contentReady` already auto-runs only while `running`, so a page load in a paused tab does nothing.

### 2. The "Now" card (side panel Autopilot tab)

Shown while the queue has a current job (running or paused), above the queue list:

```
┌ Now · 3 of 10 ──────────────────┐
│ (72) Data Science Intern         │
│      Berkley · Waiting for you   │
│ Needs you: Phone ›  Start date › │
│ [ Continue ]   Skip · Pause      │
└──────────────────────────────────┘
```

- **Score:** the job's saved AI fit score (`getArtifacts().match`), drawn with the Apply tab's
  `renderMatch` ring, at a smaller size. If there's none and the AI fit score setting is on, ask
  `matchScore` once (cached per job, like the Apply tab).
- **Needs you:** the last fill's checklist entries with status `missing`
  (`item.summary.fields` ids). A click sends `oa:reveal` to the queue tab. At most 4 are shown, then
  "+N more".
- **Main button**, by state:

  | State | Main button | Other actions |
  |---|---|---|
  | filling | "Filling…" (disabled) | Pause |
  | waiting for you | Continue (`oa:continue` to the queue tab) | Skip, Pause |
  | waiting at the submit step with auto-submit off | Submit application (the Apply tab's two-press `submitFlow`) | Skip, Pause |
  | paused | Resume | Skip |

  If this panel isn't the queue tab's own (another tab), the main button is "Open tab" (focus the
  queue tab).
- The paste box and "Add to queue" move below the queue list.

### 3. Queue rows (side panel and dashboard)

- One status label map, shared by both views in a small module: Queued, Filling, Waiting for you,
  Paused, Applied, Skipped, Needs attention, Left open for you.
- A fit score chip on each row when known. A new background handler `queueScores` returns
  `{ url: score }` from saved artifacts in one call (AI score, else none).
- "3 of 10 done" with the progress bar, "Open tab" for parked jobs (`queueFocus`), and a confirmation
  before Clear in the side panel.
- The "not available here" copy lists every supported site.

### 4. Auto-try on unknown sites (side panel `refresh`)

- On a page with no content script and no adapter:
  - **`<all_urls>` granted** (`chrome.permissions.contains`, no prompt needed) **and the page looks
    like a job:** inject (`injectInto`) and detect, with no click.
    - Job-looking means the URL (host or path) or the tab title matches
      `/\b(jobs?|careers?|apply|application|positions?|openings?|vacanc\w*|requisition|hiring|recruit\w*|talent)\b/i`.
  - **Granted, but not job-looking:** today's "Try it on this page anyway" link.
  - **Not granted:** one "Allow on all sites" button. Chrome only prompts on a click; after that,
    pages are tried by themselves.
- The background's existing injection for Autopilot runs is unchanged.

### 5. Today's date (core.js rules, prompts.js)

- A rule for `today'?s date|current date|date of (application|signature|signing)|signature date|date
  signed`, and a bare "Date" label only when its section isn't education or work and the field sits
  next to a signature or consent field. It returns today's date in the box's format:
  - a native date input: ISO, through the existing `OA.isoDate`;
  - Month / Day / Year groups: the existing date-group path;
  - a text box: a format read from its placeholder or helper text (`MM/DD/YYYY`, `DD/MM/YYYY`,
    `YYYY-MM-DD`), else `MM/DD/YYYY`.
- `consentAnswer` returns today's date for a signature date (auto-consent on). With auto-consent off,
  a date inside a signature block is still left for the user, like the signature.
- `answerQuestionsPrompt` adds "Today's date is <Month D, YYYY>." to the prompt part (not the cached
  candidate block, so the cache keeps working).
- Never for start, end, graduation, birth, or availability dates (their own rules, or the AI).

## Testing

- **Unit:**
  - queue pause, resume, and resume with a closed tab, and Start refused while paused;
  - `queueScores`;
  - the date rule's labels (and the ones it must not take) and formats;
  - `consentAnswer` for dates;
  - the prompt carries today's date;
  - the job-looking URL/title check.
- **e2e:**
  - Pause during a run on a mock form, type into a field, then Resume. The tab is the same, the typed
    value is kept, and the run continues.
  - The Now card shows the score and the needs-you items; clicking one reveals the field.
  - The panel auto-tries a job-looking unknown page once the permission is granted, and not a plain
    page.
- `tests/menu_race.py` and `tests/generic_bench.py` still pass (core.js changes).

## Left to the builder

The card's exact styling (match the side panel's existing cards and ring), where the label map lives,
and the precise rule-order position of the date rule (before "start date").
