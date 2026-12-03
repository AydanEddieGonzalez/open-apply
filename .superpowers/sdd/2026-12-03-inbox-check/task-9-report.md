# Task 9 report: e2e mock, docs

Status: DONE (Step 4, the live check, is pending: the owner does it by hand).

## Implemented
- tests/e2e.py: mock Gmail on `mail.google.com` (mapped in `--host-resolver-rules`): `/mail/u/0/feed/atom` serves tests/fixtures/gmail-feed.xml, `/mail/u/0/` with `view=pt` serves gmail-print.html, everything else 404. All /mail/ requests are logged in `MAIL_REQUESTS`.
- Anthropic mock branch for the inbox prompt ("Decide what this email says about the candidate's applications"): answers Rejected/high for the tracked job whose url contains `acme-co` (parsed from the prompt's `- url:` lines).
- Permission: e2e now loads a temp copy of the extension (src/ copied, manifest patched to list `https://mail.google.com/*` under host_permissions). The repo manifest.json is untouched. Everything else in e2e passes against the copy. No cleaner headless option found.
- Docs: README (feature bullet, In progress section removed, Privacy line), CLAUDE.md (Architecture entries for inbox.js, inbox-run.js, both tests, and an "Inbox check" section).

## New e2e PASS lines (all of e2e: ALL PASSED)
inbox: signed-in account found; check ran, 1 matched, 1 moved; job moved to Rejected with history ai:true; move logged with prevStatus; exactly one email sent to AI;
inbox privacy: only the matched email opened; unmatched print view never requested (also re-checked after all runs);
tracker card shows "Checked by AI"; untouched jobs no flag;
drag: pressing the flag and moving never starts a drag ([False,'false'] mid-press); draggable true again, status unchanged; released outside the card, draggable restored, status unchanged; dragging a flagged card by its title still moves it;
popover shows subject, reason, Open in Gmail with the right thread link; Undo restores Applied and drops the flag;
Home: "While you were away" shows; Undo on a Home row restores and the row goes away; "Got it" hides it and it stays hidden after reload;
off means no Gmail requests.

## Commands
- `npm test`: 113 pass, 0 fail.
- `python3 tests/e2e.py`: ALL PASSED (also after the final edit).

## Files changed
tests/e2e.py, README.md, CLAUDE.md. No product code changed.

## Self-review / concerns
- Product behavior note (not changed): Home builds the "While you were away" card on load; app.js live-refreshes only the tracker and autopilot views on storage changes. A check that moves a job while Home is already open shows the card on the next visit/reload. The e2e reloads for that reason. Minor; owner may want a refresh on Home too.
- Undo on a Home row removes the row (the card disappears when no moves remain), which is what "updates" means here.
- Windows teardown prints PermissionError on the temp profile dir after the run (pre-existing Chromium file lock; exit status/ALL PASSED unaffected on success runs observed).
- Pending: Step 4 live check with a real personal Gmail (account shows, unread emails stay unread, fetch carries the login; else the offscreen-document fallback).
