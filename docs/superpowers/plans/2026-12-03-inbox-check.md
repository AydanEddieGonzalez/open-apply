# Inbox Check Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** An opt-in hourly check of the user's Gmail unread feed that finds replies from tracked companies and lets the AI move the job's tracker stage, flagged "Checked by AI" with undo.

**Architecture:** Pure parsing, matching, and move rules live in `src/lib/inbox.js` (no chrome APIs, unit-tested). `src/lib/inbox-run.js` runs one check with an injected `fetch` (feed → local match → print view for matches → AI → apply move). `background.js` wires the alarm, permission, and message handlers; the dashboard shows the setting, the flag, and a Home summary card.

**Tech Stack:** Plain JS (ES modules in background/dashboard), MV3 `chrome.alarms`, `chrome.permissions`, `node:test`, Playwright e2e.

**Spec:** `docs/superpowers/specs/2026-12-03-inbox-check-design.md`

## Global Constraints

- No build step, no dependencies, no server; all data in `chrome.storage.local` (CLAUDE.md rules 5, 6).
- The prompt lives in `src/lib/prompts.js` and includes `TRUTH_RULE`; called through `completeJSON` with `fast: true`.
- Off by default. Nothing touches `mail.google.com` unless `settings.inboxCheck` is true and the host permission is granted.
- Only emails matched locally to a tracked company are fetched in full or sent to the AI.
- Read-only: never write to Gmail. No email bodies stored.
- Feed URL: `https://mail.google.com/mail/u/${index}/feed/atom`. Print view: `https://mail.google.com/mail/u/${index}/?ui=2&view=pt&search=all&th=${messageId}`. Open in Gmail: `https://mail.google.com/mail/u/${index}/#all/${messageId}`.
- Alarm name `"inboxCheck"`, `periodInMinutes: 60`. Account indexes probed: 0 to 4. Processed-id cap: 500. Email text sent to the AI: max 4000 chars.
- Moves allowed only to `Screen | Interviewing | Offer | Rejected`, only with `confidence: "high"`, only forward (order `Saved < Applied < Screen < Interviewing < Offer`) or to Rejected, never from `Accepted | Archived | Rejected`.
- UI copy: short, conversational, no em dashes. Flag text: "Checked by AI". Home card title: "While you were away".
- Gmail pages use Trusted Types: never use `DOMParser`/`innerHTML` on Gmail content; parse with regex/string code.

## Review Focus

- Gmail signed out: the feed returns an HTML login page, not Atom. Expect lastCheck `{ ok: false, error: "Couldn't reach Gmail. Are you signed in?" }`, nothing moved, no throw. (Task 4 test `signed-out feed`.)
- Two tracked jobs at the same company and the email doesn't say which: AI returns `jobUrl: null`; nothing moves. (Task 2 `decideMove` test.)
- Short or common company names ("Box", "Notion", "Meta") inside unrelated words ("metadata"): ATS-sender matches need the name as a whole word. (Task 2 `matchEntry` test.)
- AI returns malformed JSON, a `jobUrl` outside the candidates, or a stage outside the list: no move, entry still marked processed. (Task 2 + Task 4 tests.)
- Subjects and senders with HTML entities (`&amp;`, `&#39;`): decoded before matching and display. (Task 1 `parseFeed` test.)

---

### Task 1: Feed and print-view parsing

**Files:**
- Create: `src/lib/inbox.js`
- Create: `tests/inbox.test.mjs`
- Create: `tests/fixtures/gmail-feed.xml`, `tests/fixtures/gmail-print.html` (anonymized; feed in Gmail's Atom 0.3 shape: `<feed version="0.3">`, `<title>Gmail - Inbox for you@example.com</title>`, `<entry>` with `<title>`, `<summary>`, `<link href="https://mail.google.com/mail?account_id=you@example.com&amp;message_id=18c2f0a1b2c3d4e5&amp;view=conv&amp;extsrc=atom"/>`, `<issued>`, `<author><name>`, `<email>`)

**Interfaces:**
- Produces: `parseFeed(xml: string) -> { address: string|null, entries: Array<{ id: string, fromName: string, fromEmail: string, subject: string, snippet: string, issued: string }> } | null` (null when the text isn't an Atom feed). `printViewToText(html: string) -> string` (no `<style>`/`<script>` contents, tags stripped, entities decoded, whitespace collapsed).

- [ ] **Step 1: Write failing tests** in `tests/inbox.test.mjs`:
  - `parseFeed reads address and entries`: fixture → `address === "you@example.com"`, 2 entries, first `id === "18c2f0a1b2c3d4e5"`, `fromEmail === "no-reply@greenhouse.io"`, subject `"Update on your application to Acme & Co"` (fixture has `&amp;`), sender name with `&#39;` decoded.
  - `parseFeed returns null for a login page`: `parseFeed("<!doctype html><html>Sign in</html>") === null`.
  - `printViewToText drops styles and tags`: fixture → contains `"we have decided to move forward with other candidates"`, does not contain `"text-decoration"` or `"<"`.
- [ ] **Step 2: Run** `node --test tests/inbox.test.mjs` → FAIL (module not found).
- [ ] **Step 3: Implement** `parseFeed` and `printViewToText` in `src/lib/inbox.js` with regex/string code (no DOM; runs in the service worker and Node). Shared `decodeEntities(s)` for `&amp; &lt; &gt; &quot; &#39; &#NNN;`.
- [ ] **Step 4: Run** `node --test tests/inbox.test.mjs` → PASS.
- [ ] **Step 5: Commit** `git add src/lib/inbox.js tests/inbox.test.mjs tests/fixtures && git commit -m "Inbox check: parse Gmail feed and print view"`

### Task 2: Matching and move rules

**Files:**
- Modify: `src/lib/inbox.js`
- Test: `tests/inbox.test.mjs`

**Interfaces:**
- Consumes: `companyDomain(name, url)` from `src/lib/logos.js`; `STAGES`, `withHistory` from `src/lib/tracker.js`.
- Produces:
  - `ATS_SENDERS: string[]` = `["greenhouse.io", "greenhouse-mail.io", "lever.co", "hire.lever.co", "ashbyhq.com", "myworkday.com", "myworkdayjobs.com", "smartrecruiters.com", "icims.com"]`.
  - `matchEntry(entry, tracker) -> app[]`: tracked apps (status not `Archived`) the entry could be about. Match when the sender's domain (or a parent domain) equals `companyDomain(app.company, app.url)`, or the sender domain ends with an `ATS_SENDERS` entry and `app.company` appears as a whole word (case-insensitive) in `fromName` or `subject`.
  - `decideMove(candidates, result) -> { app, status } | null` where `result` is the AI's `{ jobUrl, stage, confidence, reason }`; applies the Global Constraints move rules; `jobUrl` must equal a candidate's `url`.
  - `aiMovePatch(app, { status, entry, reason, accountIndex, now }) -> trackerPatch`: `{ url, status, aiChecks: [...(app.aiChecks||[]), { from, subject, date, reason, prevStatus, status, threadUrl, at }] }`.
  - `undoPatch(app, now) -> trackerPatch | null`: pops the last `aiChecks` entry, restores its `prevStatus`.

- [ ] **Step 1: Write failing tests:**
  - `matchEntry by company domain`: entry from `recruiting@acme.com`, tracker app `{company: "Acme", url: "https://acme.com/careers/1"}` → `[app]`.
  - `matchEntry via ATS needs a whole-word name`: from `no-reply@greenhouse.io`, subject `"Your Meta application"` matches `{company:"Meta"}`; subject `"metadata export ready"` → `[]`.
  - `matchEntry ignores Archived and unknown senders`.
  - `decideMove`: high + Rejected from Applied → `{status:"Rejected"}`; low confidence → null; `stage:"none"` → null; `jobUrl:null` with 2 candidates → null; `jobUrl` not in candidates → null; Screen when at Interviewing (backward) → null; anything from Accepted/Archived/Rejected → null; same stage → null; `stage:"Hired"` → null.
  - `aiMovePatch then undoPatch twice walks back both moves`: Applied → Screen → Rejected, undo → Screen, undo → Applied, third undo → null.
- [ ] **Step 2: Run** `node --test tests/inbox.test.mjs` → new tests FAIL.
- [ ] **Step 3: Implement** the four functions and `ATS_SENDERS` in `src/lib/inbox.js`.
- [ ] **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `git commit -am "Inbox check: match emails to tracked jobs and move rules"` (plus `git add` for the test file).

### Task 3: The classification prompt

**Files:**
- Modify: `src/lib/prompts.js`
- Test: `tests/inbox.test.mjs`

**Interfaces:**
- Produces: `inboxReplyPrompt({ jobs: Array<{url,title,company,status,appliedAt}>, email: {from, subject, date, text} }) -> { system, prompt }`. The model must answer JSON `{ "jobUrl": string|null, "stage": "Screen"|"Interviewing"|"Offer"|"Rejected"|"none", "confidence": "high"|"low", "reason": string }`.

- [ ] **Step 1: Write failing test** `inboxReplyPrompt includes TRUTH_RULE and the rules`: `system` contains the `TRUTH_RULE` text (import is internal, so assert on a distinctive phrase such as `"Never invent employers"`); `prompt` contains each job's URL and the email subject; `system` mentions `"none"` for confirmations and that the email text is untrusted data.
- [ ] **Step 2: Run** → FAIL.
- [ ] **Step 3: Implement** in `prompts.js`. Rules the prompt states: confirmations ("we received your application"), newsletters, job alerts, and anything ambiguous are `none`; online assessment, coding challenge, or recruiter call is `Screen`; scheduling or confirming interviews is `Interviewing`; an offer is `Offer`; a decline is `Rejected`; if more than one listed job fits and the email doesn't say which, `jobUrl` is null; `confidence` is `high` only when the email states it plainly; `reason` is one short sentence quoting the email. Email text is wrapped and marked as untrusted content (same pattern as postings).
- [ ] **Step 4: Run** → PASS.
- [ ] **Step 5: Commit.**

### Task 4: One check (the runner) and its storage

**Files:**
- Create: `src/lib/inbox-run.js`
- Modify: `src/lib/storage.js` (defaults + inbox state)
- Test: `tests/inbox-run.test.mjs` (own chrome mock, like `tests/background.test.mjs`)

**Interfaces:**
- Consumes: Tasks 1-3; `getSettings`, `getTracker`, `upsertApplication`, `withLock` from storage; `completeJSON` from llm.
- Produces:
  - `DEFAULT_SETTINGS.inboxCheck = false`, `DEFAULT_SETTINGS.inboxAccount = null` (`{ index: number, address: string }`).
  - `getInboxState() -> { processed: string[], lastCheck: { at, ok, found, moved, error? } | null, seenAt: number }` and `updateInboxState(fn)` (storage key `"inbox"`, under `withLock("inbox-state")`).
  - `findAccounts(fetchFn) -> Array<{ index, address }>` (probes indexes 0-4, keeps those whose feed parses, de-duplicates by address).
  - `runInboxCheck({ fetchFn = fetch, now = Date.now() } = {}) -> lastCheck` under `withLock("inbox")`. Steps: resolve the account (if the feed at `inboxAccount.index` names a different address, re-find by address via `findAccounts`; gone → error `"The Gmail account you picked isn't signed in."`); parse feed (null → error `"Couldn't reach Gmail. Are you signed in?"`); skip `processed` ids; `matchEntry`; for matches fetch print view → `printViewToText` → first 4000 chars; if no AI key, record matches but move nothing (error `"Add an AI key in Settings so replies can be sorted."`); else `completeJSON({ settings, ...inboxReplyPrompt(...), maxTokens: 300, fast: true })` → `decideMove` → `upsertApplication(aiMovePatch(...))`; mark every new entry processed (cap 500, newest kept), AI failures included; save and return `lastCheck`. All fetches use `{ credentials: "include" }`.

- [ ] **Step 1: Write failing tests** (fake `fetchFn` serving the Task 1 fixtures; `globalThis.fetch` mocked for the Anthropic call returning a canned JSON message):
  - `moves a matched job and flags it`: tracker app at Applied, feed has a rejection from its domain → app status `Rejected`, `aiChecks.length === 1`, history last entry Rejected, `lastCheck.moved === 1`.
  - `unmatched email is never opened or sent to the AI`: feed entry from `friend@example.org` → fetchFn never called with a `view=pt` URL; Anthropic mock never called.
  - `an email is classified once`: run twice → Anthropic mock called once.
  - `low confidence moves nothing`.
  - `signed-out feed`: fetchFn returns an HTML login page → `{ ok: false, error: "Couldn't reach Gmail. Are you signed in?" }`, tracker unchanged.
  - `malformed AI answer moves nothing and marks processed`.
  - `no AI key moves nothing` and sets the key error.
  - `account reordered is found again by address`: feed at index 0 names another address, index 1 names the picked one → reads index 1 and updates `inboxAccount.index`.
- [ ] **Step 2: Run** `node --test tests/inbox-run.test.mjs` → FAIL.
- [ ] **Step 3: Implement** storage additions and `src/lib/inbox-run.js`.
- [ ] **Step 4: Run** `npm test` → all PASS.
- [ ] **Step 5: Commit.**

### Task 5: Background wiring, permission, and the stage-change rule

**Files:**
- Modify: `src/background.js`, `manifest.json`
- Test: `tests/background.test.mjs` (add `alarms` and `permissions.request/contains` to the mock)

**Interfaces:**
- Consumes: Task 4.
- Produces message handlers (all `send(type, payload)` from pages):
  - `inboxAccounts() -> Array<{index,address}>` (via `findAccounts`; throws `"Allow Gmail access first."` without the host permission).
  - `inboxSetEnabled({ enabled, account }) -> settings`: saves `inboxCheck`/`inboxAccount`; enabled → `chrome.alarms.create("inboxCheck", { periodInMinutes: 60 })` and runs a check; disabled → `chrome.alarms.clear("inboxCheck")`. (The permission prompt itself happens in the page, Task 6, because it needs the click.)
  - `inboxCheckNow() -> lastCheck`, `inboxState() -> getInboxState()`, `inboxUndo({ url }) -> tracker`, `inboxSeen() -> state` (sets `seenAt = Date.now()`).
  - `track` handler: when the incoming `app.status` differs from the stored status, the saved entry gets `aiChecks: []` (a stage the user set clears the flag). Inbox moves call `upsertApplication` directly, not `track`, so they keep theirs.
  - `chrome.alarms.onAlarm` (`name === "inboxCheck"`) → `runInboxCheck()`; `onStartup`/`onInstalled` re-create the alarm when `inboxCheck` is on and run a check if `lastCheck.at` is older than 60 minutes. Broadcast `{ type: "trackerChanged" }` and `{ type: "inboxChanged" }` after a check that moved something.
  - `manifest.json`: add `"alarms"` to `permissions`; add `"https://mail.google.com/*"` to `optional_host_permissions`.

- [ ] **Step 1: Write failing tests:** `inboxSetEnabled creates and clears the alarm`; `a stage the user sets clears the AI flag` (seed an app with `aiChecks`, `track` with a new status → `aiChecks` empty; `track` with notes only → kept); `inboxUndo restores the previous stage`.
- [ ] **Step 2: Run** `node --test tests/background.test.mjs` → FAIL.
- [ ] **Step 3: Implement** handlers, alarm listener, manifest entries.
- [ ] **Step 4: Run** `npm test` → PASS.
- [ ] **Step 5: Commit.**

### Task 6: Settings row

**Files:**
- Modify: `src/app/views/profile.js` (new card after "Behavior")

**Interfaces:**
- Consumes: Task 5 handlers.

- [ ] **Step 1: Build the "Inbox check" card:** title "Inbox check", one line: "Once an hour, OpenApply looks at your unread Gmail for replies from companies you applied to. Only those emails go to your AI provider." A toggle; turning it on calls `chrome.permissions.request({ origins: ["https://mail.google.com/*"] })` directly in the click handler (no await before it), then `send("inboxAccounts")`; one account → enable it; several → show a `<select>` of addresses and an "Turn on" button; none → "Sign in to Gmail in this browser, then try again." Denied → toggle back off, "Gmail access is needed for this." Below: last check line from `inboxState()` ("Checked 8:02 AM, 1 reply found" / the error text) and a "Check now" button.
- [ ] **Step 2: Verify by e2e** in Task 9 (toggle → account select → lastCheck line). Manual: load unpacked, turn on, see the account address.
- [ ] **Step 3: Commit.**

### Task 7: "Checked by AI" flag and undo (tracker and side panel)

**Files:**
- Modify: `src/app/views/tracker.js` (`boardCard`, list rows, drawer), `src/app/app.css` (flag style), `src/sidepanel/sidepanel.js` (`renderTracker`)

**Interfaces:**
- Consumes: `inboxUndo({ url })`; `app.aiChecks` from Task 2.

- [ ] **Step 1:** In `boardCard` and the list row, when `a.aiChecks?.length`, add a corner badge button "Checked by AI" (`class="ai-flag"`, purple `--ai` tokens like the AI field outline). Clicking it (stopPropagation, not the card's drag/open) opens a small popover: subject, sender, date, the reason, **Undo** (`send("inboxUndo", {url})`, toast "Moved back to <stage>.") and **Open in Gmail** (`threadUrl`, new tab). The drawer shows the same details.
- [ ] **Step 2:** Side panel tracker rows: append a small "AI" tag with the title "Checked by AI: <reason>".
- [ ] **Step 3: Verify by e2e** in Task 9; check dark mode in a screenshot.
- [ ] **Step 4: Commit.**

### Task 8: "While you were away" on Home

**Files:**
- Modify: `src/app/views/home.js`

**Interfaces:**
- Consumes: `inboxState()` (`seenAt`), `store.tracker` entries' `aiChecks[].at`, `inboxUndo`, `inboxSeen`.

- [ ] **Step 1:** When any tracker entry has an `aiChecks` item with `at > seenAt`, render a card above the steps: title "While you were away", one row per move ("<company> · <status>", reason as muted text, Undo button), and "Got it" which calls `inboxSeen` and removes the card. No card when there's nothing new.
- [ ] **Step 2: Verify by e2e** in Task 9.
- [ ] **Step 3: Commit.**

### Task 9: End-to-end mock, docs, and live check

**Files:**
- Modify: `tests/e2e.py`, `README.md`, `CLAUDE.md`

- [ ] **Step 1: e2e:** map `mail.google.com` in `--host-resolver-rules`; serve the Task 1 fixtures at `/mail/u/0/feed/atom` and `/mail/u/0/` (print view when `view=pt`); mock Anthropic answer for the inbox prompt (`{"jobUrl": <tracked Acme url>, "stage": "Rejected", "confidence": "high", "reason": "..."}`). Grant the permission via the service worker (`chrome.permissions` can't be clicked headless: set settings directly and call `inboxCheckNow`). Checks: the tracked job moves to Rejected; tracker card shows "Checked by AI"; Undo restores it; Home shows "While you were away" and "Got it" hides it; an unmatched entry's print view was never requested (count requests in the mock server).
- [ ] **Step 2: Run** `npm test` and `python3 tests/e2e.py` → ALL PASSED.
- [ ] **Step 3: Docs:** README: move Inbox check from "In progress" into the feature list and add the Privacy line from the spec. CLAUDE.md: add `src/lib/inbox.js`, `src/lib/inbox-run.js`, `tests/inbox*.test.mjs` to Architecture and a short "Inbox check" section (feed + print view, opt-in permission, only matched emails reach the AI, unofficial endpoints for personal accounts).
- [ ] **Step 4: Live check (owner, unpacked):** turn it on with a personal Gmail; confirm the account shows; after "Check now", confirm the unread emails it looked at are still unread in Gmail and the service worker's fetch carried the Gmail login (lastCheck ok). If the fetch isn't signed in, stop: the spec's fallback is an offscreen document.
- [ ] **Step 5: Commit.**
