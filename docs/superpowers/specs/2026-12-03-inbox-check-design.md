# Inbox check: design

Status: approved approach, design for review. Date: 2026-12-03.

## Intent

Job seekers lose track of replies. A rejection or a screen invite sits in Gmail and the tracker never
hears about it. The inbox check is an opt-in feature that reads replies from companies the user has
applied to and moves the job in the tracker on its own, clearly marked as done by the AI so the user
can trust and undo it. It must be ready for every user at Chrome Web Store launch and cost the
owner nothing to run or to get approved.

Success: a user who turned it on opens the dashboard in the morning and sees what moved overnight,
each move correct or undoable in one click, without opening Gmail.

## Goals

- Opt-in, off by default. Nothing about the inbox is touched until the user turns it on.
- Find replies from companies in the tracker and set the job's stage: Screen, Interviewing, Offer,
  Rejected, or leave it alone.
- Mark every AI move with a "Checked by AI" flag; one click shows why and offers Undo.
- A morning summary of what moved ("While you were away" on Home).
- Works for personal @gmail.com accounts (the owner verified this on 2026-12-03, see Constraints)
  and Workspace accounts, including school accounts whose admins block third-party OAuth apps.

## Non-goals

- Outlook, Yahoo, or other mail providers (possible later as another reader; see Approaches).
- Reading email the user has already read before a check ran (the feed only lists unread mail).
- Replying to, labeling, archiving, or marking emails as read. Read-only, always.
- Discovering new jobs from email (recruiter outreach for jobs not in the tracker is ignored).
- Notifications outside the dashboard (no `notifications` permission).

## Anti-goals (a failure even if it works)

- **Any email that isn't from a tracked company reaching the AI provider.** Matching happens
  locally first.
- **A confident-looking wrong move.** When the AI isn't sure, the job stays where it is. A wrong
  "Rejected" is worse than no check at all.
- **Fabrication.** The prompt includes `TRUTH_RULE`; the AI classifies, it does not invent dates,
  interviewers, or details.
- **Any server, telemetry, or stored email bodies.** Only the minimum needed to show and undo a move
  is kept (see Data kept).
- **Changing the user's Gmail state.** Fetching the feed or a thread's print view must not mark
  mail as read. (Verify during build; see Open items for the builder.)

## Constraints

- Product rules in `CLAUDE.md` hold: no build step, no dependencies, no server, all data in
  `chrome.storage.local`, every AI feature's prompt in `src/lib/prompts.js` with `TRUTH_RULE`,
  routed through `complete`/`completeJSON`.
- MV3 service worker: it sleeps when idle, so scheduling uses `chrome.alarms` and state lives in
  storage, never in memory.
- Runs only while Chrome is open. "Every morning" means the first check after Chrome starts, plus
  hourly checks while it stays open.
- Gmail's unread feed is officially documented for Workspace accounts only
  (developers.google.com/workspace/gmail/gmail_inbox_feed). The owner tested a personal account in
  a Gmail tab on 2026-12-03: `GET /mail/u/0/feed/atom` returned Atom XML with 20 entries (the cap),
  and the thread print view `/mail/u/0/?ui=2&view=pt&search=all&th=<message_id>` returned the full
  printable thread (~15k chars) without marking it read. Both are unofficial for personal accounts and may change, so the
  reader must fail softly and say so in Settings.
- The feed lists at most the 20 most recent unread inbox emails.

## Approaches considered

1. **Gmail's unread feed + thread print view, using the browser's existing Gmail login (chosen).**
   $0, no Google OAuth verification or security assessment, works with school accounts. Costs: only
   unread mail, max 20 per fetch, unofficial endpoints for personal accounts. Mitigated by checking
   hourly and failing softly.
2. **Gmail API with Google sign-in (`chrome.identity`, `gmail.readonly`).** Official, full search,
   read or unread. But `gmail.readonly` is a restricted scope: weeks of Google verification, and a
   possible paid annual security assessment if Google counts sending emails to the user's AI
   provider as transmitting to a server. School admins can block it. Rejected for launch on cost and
   time; the reader is isolated so this can replace approach 1 later.
3. **Read the Gmail web page itself (content script on mail.google.com).** Free and sees all mail,
   but only runs when the user opens Gmail, and Gmail's obfuscated DOM changes often. Rejected as
   the most fragile.

The owner picked approach 1.

## How it works

### Turning it on

- Settings → Behavior gets an **Inbox check** row (off by default) with an account picker.
- Turning it on requests `https://mail.google.com/*` through `chrome.permissions.request` (added to
  `optional_host_permissions` in `manifest.json`). Denied permission = the toggle stays off with a
  short note. Turning it off removes the alarm (the permission can stay; Chrome shows it).
- **Account picker:** the user is often signed into several Google accounts (`/mail/u/0`, `/u/1`,
  ...). On opt-in, fetch the feed for `u/0`..`u/4` and read each feed's title (it names the inbox's
  address) to list the signed-in accounts. Store the chosen index and address; on each check, if
  the feed's address no longer matches (accounts reordered), look it up again by address before
  reading anything, and stop with a note if it's gone.
- Settings shows the last check time and its result ("Checked 8:02 AM, 1 reply found" or "Couldn't
  reach Gmail. Are you signed in?").

### Schedule

- `chrome.alarms` alarm `inboxCheck`, every 60 minutes, created on opt-in and re-created in
  `onStartup` / `onInstalled` when the setting is on (needs the `alarms` permission).
- A check also runs right after opt-in and on browser start if the last check is older than an hour.
- Only one check at a time (`withLock("inbox", ...)`).

### One check

1. **Fetch the feed** for the chosen account from the service worker (`fetch` with
   `credentials: "include"`; host permission makes the Gmail cookies apply). Parse the Atom with
   regular expressions or a tiny tag reader: no DOM in the service worker, and Gmail's Trusted Types
   blocks `DOMParser` in pages anyway. Per entry: `message_id`, sender name and email, subject,
   summary snippet, issued time.
2. **Skip what's been seen.** Keep a set of processed `message_id`s (capped, oldest dropped) so an
   email is classified once, even across hourly checks.
3. **Match to the tracker, locally.** For each new entry, find tracked jobs (any stage except
   Archived) it could be about:
   - sender domain matches the company (reuse `companyDomain` from `src/lib/logos.js` and the job's
     URL host where it's the company's own site), or
   - sender is an ATS or recruiting platform (greenhouse.io, greenhouse-mail.io, lever.co,
     hire.lever.co, ashbyhq.com, myworkday.com / myworkdayjobs.com, plus a short editable list) and
     the company name appears in the sender name or subject.
   No match = the entry is dropped and never leaves the machine.
4. **Read the full email for matches only**: fetch the thread print view, strip tags and styles to
   plain text, trim to a few thousand characters (the most recent message first).
5. **Classify with the AI** (new `inboxReplyPrompt` in `prompts.js`, with `TRUTH_RULE`, fast model,
   `completeJSON`). Input: the candidate tracked jobs (title, company, current stage, applied date),
   and the email (from, subject, date, text). Output:
   `{ jobUrl | null, stage: "Screen" | "Interviewing" | "Offer" | "Rejected" | "none", confidence:
   "high" | "low", reason: "<one short sentence quoting the email>" }`.
   Rules in the prompt: confirmations ("we received your application"), newsletters, and anything
   ambiguous are `none`; an online assessment or recruiter call is `Screen`; scheduling interviews
   is `Interviewing`. If more than one tracked job at the company fits and the email doesn't say
   which, `jobUrl` is null.
6. **Apply the move** only when `stage` isn't `none`, `confidence` is `high`, `jobUrl` names one of
   the candidates, and the move goes forward or to Rejected (never backward, e.g. Offer → Screen;
   never touches Accepted or Archived). Write through `upsertApplication` so it lands in the job's
   status history, with an `ai` marker on the history entry.

### Data kept

On the tracker entry, `aiChecks`: a list, newest last, of
`{ from, subject, date, reason, prevStatus, status, threadUrl, at }`. That's enough to show why and
to undo one move at a time. No email bodies are stored. The processed `message_id` set and the last check
time/result live in storage too. Export already includes the tracker; `aiChecks` goes with it.

### What the user sees

- **Tracker card:** a small "Checked by AI" flag in the corner of any card with `aiChecks`. Clicking
  it shows the subject, sender, date, the AI's one-line reason, and **Undo** (restores
  `prevStatus`, records it in history, clears the flag) and **Open in Gmail** (links to the thread).
- The flag clears when the user changes that job's stage themselves (any `track` that isn't from
  the inbox check clears `aiChecks`).
- **Home:** a "While you were away" card when there are AI moves the user hasn't seen since their
  last dashboard visit, one line per move ("Acme · Rejected", "Globex · Interviewing") with Undo.
  Dismissing it marks them seen.
- The side panel's tracker list shows the same flag (text only).

### Privacy and README

- Only matched emails are fetched in full or sent to the AI, and only to the provider and key the
  user set. The Settings row says this in one sentence.
- Update README: move "Inbox check" from In progress to features, and add a line to Privacy
  ("With Inbox check on, OpenApply reads your Gmail's unread list on your machine; only emails from
  companies in your tracker are sent to your AI provider.").
- The future Web Store privacy policy must disclose the `mail.google.com` access.

## Decided by the owner

- Approach 1 (unread feed + print view).
- Opt-in; reads the Gmail account chosen in Settings.
- The AI moves the job itself and marks it "Checked by AI"; Undo available.
- Hourly checks while Chrome is open, plus a morning summary on Home.
- Only tracked-company emails reach the AI.
- Must be ready for all users at publish.

## Calls made by the designer (owner can override)

- Confidence gate: low-confidence answers don't move anything.
- No backward moves; Accepted and Archived are never touched.
- Confirmation emails don't move Saved → Applied (submit detection already does that).
- No Chrome notifications.
- Undo restores the stage from before the most recent AI move; if the AI moved the same job twice,
  undoing twice walks back both.
- No AI key set: the check still matches emails locally but moves nothing, and Settings says a key
  is needed.

## Left to the builder

- Exact Atom parsing and HTML-to-text code, the ATS sender list, and the history `ai` marker shape.
- Copy and placement of the Settings row, the flag, and the Home card (follow the existing
  dashboard style).
- Tests: unit tests for feed parsing, matching, the move rules, and undo (`tests/inbox.test.mjs`
  with a recorded feed sample, anonymized); background tests for the alarm and the lock; an e2e
  mock of `mail.google.com` feed + print view mapped via `--host-resolver-rules`, with a mocked AI
  reply.

## Open items for the builder to verify early

- Fetching the print view must not mark the thread as read. The owner checked on 2026-12-03: after
  the console test fetched the newest unread thread's print view, it was still unread in Gmail.
  Re-check once from the extension. If that ever changes, fall back to classifying from the feed
  alone (sender, subject, ~100-character snippet) with a stricter rule: Rejected only when the
  subject or snippet says so plainly. Keep step 4 swappable so that fallback is a small change.
- Service-worker `fetch` to `mail.google.com` with `credentials: "include"` sends the Gmail cookies
  once the host permission is granted (third-party cookie settings could block it). If not, fall
  back to doing the fetch from an offscreen document and raise it.
