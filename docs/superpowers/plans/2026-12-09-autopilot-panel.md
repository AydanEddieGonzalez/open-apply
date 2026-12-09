# Autopilot Panel, Auto-Try, and Today's Date Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Pause/Resume that keeps the job in its tab, a "Now" card with the fit score in the side panel's Autopilot tab, auto-try on job-looking unknown sites, and today's date filled where a form asks for it.

**Architecture:** The queue gets a `paused` flag in `chrome.storage.local.queue` (background.js), and the content script gets an `oa:resume` message that runs the existing auto fill in place. The side panel's Autopilot tab is redrawn from the queue plus a new `queueScores` handler, using shared status labels from a new `src/lib/queue-labels.js`. Auto-try and the date rule are small pure helpers (`looksLikeJob` in jobs.js, `OA.todayFor` in core.js) wired into existing code.

**Tech Stack:** Plain JS MV3 extension (no build step), node:test unit tests, Playwright e2e (`tests/e2e.py`).

**Spec:** `docs/superpowers/specs/2026-12-09-autopilot-panel-design.md`

## Global Constraints

- No build step and no runtime dependencies; content scripts stay classic scripts sharing `window.OA`.
- Review gate unchanged: Resume submits only under the existing rules (`settings.autoSubmit`, queue mode, nothing required empty, `OA.mayAutoSubmit`).
- Consent rule unchanged: with `autoConsent` off, a signature date is left for the user.
- UI copy short and conversational, no em dashes. Status words: Queued, Filling, Waiting for you, Paused, Applied, Skipped, Needs attention, Left open for you.
- Job-looking check: `/\b(jobs?|careers?|apply|application|positions?|openings?|vacanc\w*|requisition|hiring|recruit\w*|talent)\b/i` on host + path + tab title (never the query string).
- Text date default format `MM/DD/YYYY`; prompt line `Today's date is <Month D, YYYY>.` goes in the prompt part, not `stable`.
- Run `npm test`, `python tests/e2e.py`, `python tests/generic_bench.py`, `python tests/menu_race.py` before the final commit.

## Review Focus

1. Pause pressed while a fill is mid-run: the page must not press Next or Submit afterwards (Task 2 test via e2e: pause during a multi-step run, step stays put).
2. Resume when the queue tab now shows a page with no content script (user browsed away): keep the pause, return a clear error, don't open a new tab (Task 1 test).
3. "Date of birth", "Start date", "Graduation date", and an "Education · Date" field never get today's date (Task 5 test).
4. A text box whose placeholder says `DD/MM/YYYY` or `YYYY-MM-DD` gets that format (Task 5 test).
5. A non-job page (a news article, a search results page for "jobs" only in the query string) is never auto-injected (Task 4 test).

---

### Task 1: Pause, Resume, and queue scores in the background

**Files:**
- Modify: `src/background.js` (handlers `queueStop`, `queueStart`, `queueClear`, `queueRemove`, new `queueResume`, new `queueScores`; `chrome.tabs.onRemoved` queue listener)
- Test: `tests/background.test.mjs`

**Interfaces:**
- Produces:
  - queue shape gains `paused: boolean` (absent = false).
  - `queueStop() -> queue`: `{ running: false, paused: true }`, keeps `currentIndex`, `tabId`, and the current item's status.
  - `queueResume() -> queue | throws`: tab alive → `running: true, paused: false`, then `chrome.tabs.sendMessage(tabId, { type: "oa:resume" })` (not awaited for the fill). Tab gone → item `pending`, `paused: false`, `running: true`, then `advanceQueue()`. Message fails because no content script answers → restores `paused: true, running: false` and throws `"That tab isn't on the job's form anymore. Go back to it, then Resume."`.
  - `queueStart()` while paused → `{ ...queue, paused: true }` without starting.
  - `queueClear`, removing the current item, and closing the queue tab clear `paused` (closing puts the item back to `pending`).
  - `queueScores() -> { [url]: number }`: AI fit score from each queue item's saved artifacts (`art.match.score`), items without one left out.

- [ ] **Step 1: Write the failing tests** in `tests/background.test.mjs`

```js
test("Pause keeps the job in its tab; Resume continues there without reloading", async () => {
  store.queue = { items: items("https://jobs.lever.co/a/1", "https://jobs.lever.co/a/2"), running: false, currentIndex: -1, tabId: null };
  const started = await send({ type: "queueStart" });
  const tabId = started.tabId;
  const sent = [];
  chrome.tabs.sendMessage = async (id, m) => (sent.push([id, m.type]), { ok: true });
  let q = await send({ type: "queueStop" });
  assert.equal(q.paused, true);
  assert.equal(q.items[0].status, "running", "the job keeps its place");
  assert.equal(q.tabId, tabId);
  assert.equal((await send({ type: "queueStart" })).paused, true, "Start doesn't restart a paused run");
  const urlBefore = tabs.get(tabId).url;
  q = await send({ type: "queueResume" });
  assert.equal(q.running, true);
  assert.equal(q.paused, false);
  assert.deepEqual(sent, [[tabId, "oa:resume"]]);
  assert.equal(tabs.get(tabId).url, urlBefore, "nothing reloaded");
});

test("Resume after the tab was closed opens the job again; a tab off the form keeps the pause", async () => {
  store.queue = { items: items("https://jobs.lever.co/a/1"), running: false, currentIndex: -1, tabId: null };
  let q = await send({ type: "queueStart" });
  await send({ type: "queueStop" });
  chrome.tabs.sendMessage = async () => { throw new Error("Could not establish connection. Receiving end does not exist."); };
  await assert.rejects(send({ type: "queueResume" }), /isn't on the job's form/);
  assert.equal((await send({ type: "getQueue" })).paused, true);
  tabs.delete(q.tabId);
  q = await send({ type: "queueResume" });
  assert.equal(q.items[0].status, "running");
  assert.notEqual(q.tabId, null);
  assert.ok(!q.paused);
});

test("Clear and closing the queue tab end a pause", async () => {
  store.queue = { items: items("https://jobs.lever.co/a/1"), running: false, currentIndex: -1, tabId: null };
  const { tabId } = await send({ type: "queueStart" });
  await send({ type: "queueStop" });
  for (const f of removedListeners) await f(tabId);
  const q = await send({ type: "getQueue" });
  assert.ok(!q.paused);
  assert.equal(q.items[0].status, "pending");
  await send({ type: "queueStop" });
  assert.ok(!(await send({ type: "queueClear" })).paused);
});

test("queueScores returns the saved AI fit score per queued job", async () => {
  store.queue = { items: items("https://jobs.lever.co/a/1", "https://jobs.lever.co/a/2"), running: false, currentIndex: -1, tabId: null };
  store["job:jobs.lever.co/a/1"] = { match: { score: 72 } };
  assert.deepEqual(await send({ type: "queueScores" }), { "https://jobs.lever.co/a/1": 72 });
});
```

Also update test `#12`: after `queueStop`, assert `q.items[0].status === "running"` and `q.paused === true`; then `queueResume` (with `chrome.tabs.sendMessage` stubbed) instead of `queueStart` continues item 1.

- [ ] **Step 2: Run to verify they fail**

Run: `node --test --test-name-pattern="Pause keeps|Resume after|end a pause|queueScores|#12" tests/background.test.mjs`
Expected: FAIL (no `paused`, unknown `queueResume` / `queueScores`; the router leaves unknown types unanswered, so guard those sends with the existing `send` timeout or define the handlers first as stubs).

- [ ] **Step 3: Implement the handlers** in `src/background.js` per the Interfaces block. `chrome.tabs.sendMessage` is already used elsewhere via content messages; add a `tabs.sendMessage` stub to the test's fake `chrome.tabs` if missing. `queueScores` reads all items' artifacts with one `chrome.storage.local.get` of their `job:` keys via `getJobArtifacts` per item (queues are small).

- [ ] **Step 4: Run tests to verify they pass**

Run: `npm test`
Expected: all pass.

- [ ] **Step 5: Commit**

```bash
git add src/background.js tests/background.test.mjs
git commit -m "feat(autopilot): Pause keeps the job in its tab, Resume continues it there"
```

### Task 2: The page side of Resume (content.js) and the dashboard's Resume

**Files:**
- Modify: `src/content/content.js` (message listener: `oa:resume`; `fillPage`: re-check the run before Next / Submit)
- Modify: `src/app/views/autopilot.js` (Paused state: Resume button and "Paused" label)
- Test: `tests/e2e.py`

**Interfaces:**
- Consumes: `queueResume`, `queueStop`, `queue.paused` (Task 1); `queueRun` (existing: true only while `running` and this tab's item is running/review).
- Produces: content message `oa:resume` → `fillPage({ auto: true })`, answers `{ ok: true }` immediately (the fill runs on; its result goes to the panel via `filled`).

- [ ] **Step 1: Write the failing e2e check** in `tests/e2e.py` (Lever queue section, after the existing run reaches the form): `queueStop`, type `"555-0199"` into the form's phone box, `queueResume`; check the same page object is still open on the same URL, the phone box still says `555-0199`, and the queue item is running or review (not pending). Name: `"autopilot: Resume keeps the page and what you typed"`.
- [ ] **Step 2: Run e2e, expect that check to FAIL** (`python tests/e2e.py`, the line prints FAIL).
- [ ] **Step 3: Implement** the `oa:resume` listener branch (same frame rules as `oa:fill`), and in `fillPage`, right before `next.click()` and before the auto-submit `btn.click()`, `if (!(await OA.send("queueRun").catch(() => false))) return summary;`. In autopilot.js, when `q.paused`: header buttons are Resume (`send("queueResume")`, toast errors) and Skip; the current row's label is "Paused".
- [ ] **Step 4: Run e2e, expect PASS** for the new check and all others.
- [ ] **Step 5: Commit**

```bash
git add src/content/content.js src/app/views/autopilot.js tests/e2e.py
git commit -m "feat(autopilot): Resume fills on in place; a paused run never steps or submits"
```

### Task 3: Shared status labels and the side panel's Autopilot tab ("Now" card)

**Files:**
- Create: `src/lib/queue-labels.js`
- Modify: `src/app/views/autopilot.js` (use the shared labels)
- Modify: `src/sidepanel/sidepanel.html` (`#tab-queue`: `#now` card above `#queue-list`; paste box and Add below the list; "not available here" copy)
- Modify: `src/sidepanel/sidepanel.js` (`renderQueue`, new `renderNow(q, scores)`; `renderMatch` takes a target element)
- Modify: `src/sidepanel/sidepanel.css`
- Test: `tests/dashboard.test.mjs`, `tests/e2e.py`

**Interfaces:**
- Consumes: `queueScores`, `queueResume`, `queueStop`, `queueNext`, `queueFocus`, `queue.paused` (Task 1); `oa:continue`, `oa:submit` via `submitFlow`, `oa:reveal`, `matchScore`, `getArtifacts` (existing).
- Produces: `statusLabel(item, queue) -> string` in `src/lib/queue-labels.js`, returning:
  - "Left open for you": `item.parked` and not applied;
  - "Paused": the current item while `queue.paused`;
  - else by status: pending → "Queued", running → "Filling", review → "Waiting for you", applied → "Applied", skipped → "Skipped", error → "Needs attention".

- [ ] **Step 1: Write the failing unit test** in `tests/dashboard.test.mjs`: `statusLabel` for each status, a parked item, and the paused current item vs a paused queue's other items (they keep their own labels).
- [ ] **Step 2: Run** `node --test tests/dashboard.test.mjs`. Expected: FAIL, module not found.
- [ ] **Step 3: Implement `statusLabel`**, and switch autopilot.js's `LABELS` lookups to it.
- [ ] **Step 4: Write the failing e2e checks** (Lever queue run, panel opened as `sidepanel.html?tabId=<queue tab>`):
  - `"panel: the Now card shows the job, its fit score, and what it needs"`: `#now` visible, its ring shows the stored score, and the needs-you items list the missing fields;
  - `"panel: a needs-you item brings its field into view"`: clicking one adds `oa-flash` to the field on the page;
  - `"panel: Pause turns the main button into Resume"`;
  - `"panel: queue rows use the dashboard's words and show scores"`: a row says "Queued" and a seeded score.
- [ ] **Step 5: Run e2e, expect those four to FAIL.**
- [ ] **Step 6: Implement the side panel.**
  - `renderNow` follows the spec's state table (Filling… disabled / Continue / Submit application via `submitFlow` when the page reports the review step and auto-submit is off / Resume / Open tab when `q.tabId !== ownTabId`).
  - Needs-you comes from `item.summary.fields` with status `missing`, at most 4 then `+N more`.
  - Score: `getArtifacts(item.url).match`, else `matchScore` when `autoFitScore` and a key are set.
  - Rows: `statusLabel`, a score chip from `queueScores`, "Open tab" for parked items, "N of M done" with a progress bar, and `confirm("Clear the whole queue?")` before Clear.
  - Copy: "It works on Greenhouse, Lever, Ashby, Workday, SmartRecruiters, Oracle, and Amazon, Google, and Microsoft careers."
- [ ] **Step 7: Run e2e and `npm test`, expect PASS.**
- [ ] **Step 8: Commit**

```bash
git add src/lib/queue-labels.js src/app/views/autopilot.js src/sidepanel tests/dashboard.test.mjs tests/e2e.py
git commit -m "feat(sidepanel): Autopilot tab shows the job in progress with its score and one next step"
```

### Task 4: Auto-try job-looking unknown pages

**Files:**
- Modify: `src/lib/jobs.js` (new `looksLikeJob`)
- Modify: `src/sidepanel/sidepanel.js` (`refresh`: the `!info` branch), `src/sidepanel/sidepanel.html` (button copy)
- Test: `tests/dashboard.test.mjs`, `tests/e2e.py`

**Interfaces:**
- Produces: `looksLikeJob(url: string, title: string) -> boolean` in `src/lib/jobs.js`. Tests host + pathname + title against the Global Constraints regex; never the query or hash.

- [ ] **Step 1: Write the failing unit test**:

```js
assert.equal(jobs.looksLikeJob("https://careers.acme.com/opening/42", ""), true);
assert.equal(jobs.looksLikeJob("https://acme.com/x", "Apply: Data Intern"), true);
assert.equal(jobs.looksLikeJob("https://news.example.com/story/123", "Markets rally"), false);
assert.equal(jobs.looksLikeJob("https://www.google.com/search?q=jobs", "Google"), false);
```

- [ ] **Step 2: Run, expect FAIL**; **Step 3: implement**; **Step 4: run, expect PASS.**
- [ ] **Step 5: Wire `refresh`'s `!info` branch.**
  - `await chrome.permissions.contains({ origins: ["<all_urls>"] })` and `looksLikeJob(tab.url, tab.title)`: inject (`injectInto`), wait 300ms, `oa:detect`, and continue as a detected page.
  - Granted but not job-looking: the existing "Try it on this page anyway" link.
  - Not granted: the `#enable-here` button reads "Allow on all sites" (same click handler: request, inject, refresh).
- [ ] **Step 6: Add e2e checks** using the bench host approach (manifest copy with the host granted). The e2e already copies the manifest; add `https://apply.oa-race.test/*` and a `MAP`:
  - `"panel: a job-looking unknown page is tried by itself"`: `/careers/apply` page with a form; the panel shows "Generic site application" with no click;
  - `"panel: a plain page isn't"`: `/blog/post` shows the unsupported box.
- [ ] **Step 7: Run e2e + npm test, expect PASS. Commit** `feat(sidepanel): try job-looking pages on unknown sites by themselves`.

### Task 5: Today's date

**Files:**
- Modify: `src/content/core.js` (new `OA.todayFor(field, now = new Date())`; a `RULES` entry; `OA.consentAnswer` date branch)
- Modify: `src/lib/prompts.js` (`answerQuestionsPrompt` takes `today` option, default `new Date()`)
- Test: `tests/fixes.test.mjs`, `tests/tokens.test.mjs`

**Interfaces:**
- Produces:
  - `OA.todayFor(field, now) -> string`:
    - a native date input: ISO `YYYY-MM-DD`;
    - a text box: the format its placeholder, `aria-describedby` text, or label shows (`DD/MM/YYYY`, `YYYY-MM-DD`, `MM/DD/YYYY`), default `MM/DD/YYYY`.
    - Date groups go through the existing date-group path with the ISO string.
  - A rule:
    - `re: /today'?s date|current date|date of (application|signature|signing)|signature date|date signed/i` → `OA.todayFor(field)`;
    - a bare "Date" label (`/^\s*date\s*\*?\s*$/i`) only when `sectionOf(label)` isn't school/work and the same form row or its previous sibling has a field labelled `/signature|e-?sign/i`.
    - Placed before the "start date" rule.

- [ ] **Step 1: Write the failing tests** in `tests/fixes.test.mjs`:

```js
const now = new Date(2026, 11, 9);
assert.equal(OA.todayFor({ kind: "text", label: "Today's date", el: { placeholder: "" } }, now), "12/09/2026");
assert.equal(OA.todayFor({ kind: "text", label: "Date", el: { placeholder: "DD/MM/YYYY" } }, now), "09/12/2026");
assert.equal(OA.todayFor({ kind: "text", inputType: "date", label: "Date signed", el: {} }, now), "2026-12-09");
for (const l of ["Today's date", "Date of application", "Signature date"]) assert.ok(rule(l, P), l);
const today = OA.todayFor({ kind: "text", el: {} }); // the rule uses the real clock
for (const l of ["Date of birth", "Start date", "Graduation date", "Education · Date", "Available start date"]) assert.notEqual(rule(l, P), today, l);
assert.ok(/\d/.test(OA.consentAnswer({ kind: "text", label: "Signature date", el: {} }, { firstName: "A" })), "a signature date gets today's date with auto-consent on");
```

  In `tests/tokens.test.mjs`: `answerQuestionsPrompt({ ..., today: new Date(2026, 11, 9) }).prompt` includes `Today's date is December 9, 2026.`, and `.stable` doesn't.
- [ ] **Step 2: Run** `node --test tests/fixes.test.mjs tests/tokens.test.mjs`. Expected: FAIL.
- [ ] **Step 3: Implement** per the Interfaces block. The `rule()` helper in fixes.test passes no field; the rule's `get(p, label, f)` must cope with `f` undefined (default format).
- [ ] **Step 4: Run `npm test`, `python tests/generic_bench.py`, `python tests/menu_race.py`; expect PASS** (bench floors hold, `maxWrong: 0`).
- [ ] **Step 5: Update CLAUDE.md** (fill pipeline step 4: the date rule and the AI's date; Queue: `paused`, `queueResume`, `oa:resume`; Side panel: the Now card and auto-try), then commit:

```bash
git add src/content/core.js src/lib/prompts.js tests/fixes.test.mjs tests/tokens.test.mjs CLAUDE.md
git commit -m "feat: fill today's date where a form asks, and tell the AI the date"
```
