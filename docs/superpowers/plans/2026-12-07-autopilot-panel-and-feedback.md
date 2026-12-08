# Autopilot Panel + Feedback Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Autopilot opens the first job's tab with its side panel showing the Autopilot tab, and a Feedback button opens a filled-in email to the owner that the user sends themselves.

**Architecture:** Start buttons create the run's tab and open its panel inside the click, then pass `tabId` to `queueStart`. The panel picks its Autopilot tab when its tab is the running queue's tab. Feedback is a pure email builder (`src/lib/feedback.js`) plus one shared `<dialog>` (`src/app/feedback-form.js`) used by the side panel and Settings.

**Tech Stack:** Plain MV3 JS, no build step; `node:test`; Playwright e2e.

**Spec:** `docs/superpowers/specs/2026-12-07-autopilot-panel-and-feedback-design.md`

## Global Constraints

- No build step, no runtime dependencies, no server; nothing is sent without the user pressing Send in their own email.
- Owner address: `ayedgondrop@gmail.com` (the one in `docs/privacy.html`), in one constant `FEEDBACK_TO`.
- Never in a feedback email: profile, resume, API keys, passwords, form contents, a URL's query or hash.
- UI copy short and conversational, no em dashes. 2-space indent, double quotes, semicolons.
- `sidePanel.open` only works inside the user's click: nothing may be awaited before it.

## Review Focus

- Start pressed while a run is already going: no second tab is created (the tab would be orphaned).
- The queue tab is closed by the user mid-run, then Start again: a new tab is made and its panel opens.
- A page URL with `?token=...&email=...`: the feedback details show host and path only.
- Feedback with an empty message: the Open email button stays disabled.
- A very long message: the Gmail link stays under the URL limit (reuse `gmailComposeUrl`, which trims), and Copy still copies all of it.

---

### Task 1: queueStart takes the run's tab; the queue tab's panel isn't closed

**Files:**
- Modify: `src/background.js` (`queueStart`, the `chrome.tabs.onUpdated` listener)
- Test: `tests/background.test.mjs`

**Interfaces:**
- Produces: message `{ type: "queueStart", tabId?: number }`. With a live `tabId`, `q.tabId = tabId` and the first job loads in it. Without one, unchanged (new tab). Returns the queue. If the queue is already running, it returns `{ ...queue, alreadyRunning: true }` and touches no tab.

- [ ] **Step 1: Write the failing tests**
  - `test("queueStart with a tabId runs the first job in that tab")`: put tab 77 in the `tabs` mock, queue two pending items, `send({ type: "queueStart", tabId: 77 })`; assert `q.tabId === 77` and `q.items[0].status === "running"` and no tab was created (mock's created-tab count unchanged).
  - `test("queueStart while running says so and leaves the tab alone")`: running queue with `tabId: 5`; `send({ type: "queueStart", tabId: 77 })`; assert `res.alreadyRunning === true`, `res.tabId === 5`.
  - `test("the running queue's tab keeps its panel when a job leaves the job sites")`: running queue with `tabId: 9`, session `jobTabs: { 9: true }`; fire the onUpdated listener with `(9, { url: "https://acme.com/careers/x" }, {...})`; assert no `panelCalls` entry `{ tabId: 9, enabled: false }`.
- [ ] **Step 2:** `npm test` → those three fail.
- [ ] **Step 3:** In `queueStart({ tabId })`: inside the update set `q.tabId = Number.isInteger(tabId) ? tabId : null`; when `started` is false return `{ ...queue, alreadyRunning: true }`. In onUpdated, skip the close when `(await getQueue())` is running with `tabId === tabId`.
- [ ] **Step 4:** `npm test` → all pass.
- [ ] **Step 5:** Commit `feat(autopilot): start a run in a tab the click created`.

### Task 2: Start opens the panel; the panel shows the Autopilot tab

**Files:**
- Create: `src/app/autopilot-start.js`
- Modify: `src/app/views/autopilot.js` (Start button), `src/sidepanel/sidepanel.js` (`queue-start`, tab selection, `queueChanged`), `src/sidepanel/sidepanel.html` (tab label "Autopilot", button "Start Autopilot")
- Test: `tests/e2e.py`

**Interfaces:**
- Consumes: Task 1's `queueStart { tabId }` and `alreadyRunning`.
- Produces: `startAutopilot(send): void` in `src/app/autopilot-start.js`. Calls `chrome.tabs.create({ url: "about:blank" }, cb)`; in `cb`: `chrome.sidePanel.setOptions({ tabId, path: "src/sidepanel/sidepanel.html?tabId=" + tabId, enabled: true })` and `chrome.sidePanel.open({ tabId })` (both `.catch(() => {})`, not awaited), then `send("queueStart", { tabId })`; if the reply has `alreadyRunning`, `chrome.tabs.remove(tabId)`. Same shape as `apply()` in `job-detail.js`.
- Side panel: `showTab(name)` (extract from the existing tab-button click handler). On load and on `queueChanged`: if the queue is running and `queue.tabId === ownTabId` and this panel hasn't switched for this run yet (remember the run by its `tabId` + start, e.g. a module flag reset when `running` goes false), `showTab("queue")`.

- [ ] **Step 1: Write the failing e2e check** after the existing Lever queue run: start the queue the way the button does, from the extension page (`ext.evaluate` importing `startAutopilot` is not possible in page context, so click the dashboard's Start button on `app.html#autopilot` with one pending Lever item), find the job tab, then open `sidepanel.html?tabId=<that tab>` in a page and check `#tab-queue` has class `active` and the tab button reads "Autopilot". Clean up the queue and tracker row as the thx-1 block does.
- [ ] **Step 2:** `python -u tests/e2e.py` → the new check fails.
- [ ] **Step 3:** Implement `startAutopilot`, wire both Start buttons to it, rename the label, add `showTab` + the auto-switch.
- [ ] **Step 4:** `npm test` and `python -u tests/e2e.py` → all pass.
- [ ] **Step 5:** Commit `feat(autopilot): open the side panel on the Autopilot tab when a run starts`.

### Task 3: The feedback email builder

**Files:**
- Create: `src/lib/feedback.js`
- Test: `tests/feedback.test.mjs`

**Interfaces:**
- Produces:
  - `FEEDBACK_TO = "ayedgondrop@gmail.com"`
  - `feedbackDetails({ version, userAgent, pageUrl, lastError }): string[]`, lines `OpenApply <version>`, `Browser: <userAgent>`, `Page: <host><path>` (only when `pageUrl` is http(s); query and hash dropped), `Last error: <lastError>` (only when set, max 300 chars).
  - `feedbackEmail({ message, details = [] }): { to, subject, body }`: subject `"OpenApply feedback"`; body = trimmed message, then a blank line, `---`, and the detail lines (no `---` block when `details` is empty).
  - `feedbackLinks({ to, subject, body }): { gmail, mailto }`: `gmail` from `gmailComposeUrl` (outreach.js, account 0); `mailto` = `mailto:<to>?subject=...&body=...` with `encodeURIComponent`.

- [ ] **Step 1: Write the failing tests**
  - details drop the query and hash: `pageUrl: "https://boards.greenhouse.io/acme/jobs/1?token=x&email=a@b.co#top"` → a line exactly `Page: boards.greenhouse.io/acme/jobs/1`, and no line contains `token` or `a@b.co`.
  - no page line for `chrome-extension://...` or empty; no error line when `lastError` is empty; error trimmed to 300 chars.
  - `feedbackEmail({ message: "  Broke on Workday  ", details: ["OpenApply 0.1.0"] }).body === "Broke on Workday\n\n---\nOpenApply 0.1.0"`; with `details: []` the body is just the message; `to === FEEDBACK_TO`.
  - `feedbackLinks(...)`: `gmail` starts with `https://mail.google.com/mail/u/0/?view=cm` and contains `to=ayedgondrop%40gmail.com`; `mailto` starts with `mailto:ayedgondrop@gmail.com?subject=OpenApply%20feedback`; a 20,000-character message keeps `gmail.length <= 8000`.
- [ ] **Step 2:** `node --test tests/feedback.test.mjs` → fails (module missing).
- [ ] **Step 3:** Implement `src/lib/feedback.js`.
- [ ] **Step 4:** `npm test` → all pass.
- [ ] **Step 5:** Commit `feat(feedback): build a feedback email the user sends themselves`.

### Task 4: The Feedback dialog, its buttons, and the privacy page

**Files:**
- Create: `src/app/feedback-form.js` (styles appended to `src/app/letter-form.css`, already loaded by both the dashboard and the side panel)
- Modify: `src/sidepanel/sidepanel.html` + `sidepanel.js` (a "Feedback" text button in `.top-actions`, before Dashboard), `src/app/views/profile.js` (`dataCard`: an action row "Send feedback"), `docs/privacy.html`, `store/listing.md`
- Test: `tests/e2e.py`

**Interfaces:**
- Consumes: Task 3's `FEEDBACK_TO`, `feedbackDetails`, `feedbackEmail`, `feedbackLinks`.
- Produces: `openFeedbackDialog({ pageUrl = "", lastError = "" }): void`. A `<dialog>` with: textarea "What happened?" (`#fb-message`), checkbox "Include details" (`#fb-details`, checked) above a `<pre>` listing exactly the detail lines, buttons "Open email" (`#fb-gmail`, disabled while the message is blank; opens the Gmail link with `chrome.tabs.create`), "Copy" (copies the full plain body, never trimmed), a "Use another email app" link (the mailto), and Close. `version` from `chrome.runtime.getManifest().version`, `userAgent` from `navigator.userAgent`.
- Side panel passes `pageUrl: current.url` and `lastError`: the status line's text when its kind is `"err"` (keep the last error text in a module variable in `setStatus`). Settings passes neither.
- `docs/privacy.html`: one paragraph: Feedback opens an email to the owner in the user's own email; nothing is sent unless they press Send; what the optional details contain. `store/listing.md`: one line in the description.

- [ ] **Step 1: Write the failing e2e check**: in the side panel page, click `#open-feedback`, fill `#fb-message`, assert the `<pre>` contains `OpenApply ` and no `?`; capture the tab created by Open email (`ctx.expect_page`) and assert its URL starts with `https://mail.google.com/mail/u/0/?view=cm` and contains `to=ayedgondrop%40gmail.com`; close it. Same dialog opens from Settings (`#profile/settings/data`, button text "Send feedback").
- [ ] **Step 2:** `python -u tests/e2e.py` → the new checks fail.
- [ ] **Step 3:** Implement the dialog, both buttons, the privacy paragraph and the listing line.
- [ ] **Step 4:** `npm test` (store test still passes) and `python -u tests/e2e.py` → all pass.
- [ ] **Step 5:** Update `CLAUDE.md` (architecture list: `src/lib/feedback.js`, `src/app/feedback-form.js`; the Queue section: Start opens the panel via `startAutopilot`), then commit `feat(feedback): Send feedback from the side panel and Settings`.
