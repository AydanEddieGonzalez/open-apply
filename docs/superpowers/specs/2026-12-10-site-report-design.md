# "Didn't work on this page?" site report

## Why
Once OpenApply is public, most users will hit sites and forms we haven't seen live. Live-site testing is the
project's top priority, so a broken fill should become something we can fix: a report that lets us rebuild the
form as a look-alike fixture (`tests/fixtures/sites/`) and find the wrong fill, without the user sending
anything personal.

## Goals
- From the side panel, a user can report a page where autofill fumbled in about two clicks.
- The report says which site and step, every field's shape, and what OpenApply did to each field, including
  which fields the user changed after we filled them (the wrong fills, the bugs that matter most).

## Non-goals
- No server, no automatic sending, no GitHub issues. The user sends the email themselves.
- No page copies (HTML snapshots) and no screenshots.

## Anti-goals (a failure even if it works)
- Any profile value, form answer, typed search text, resume text, key, or password in the report.
- A report the user can't read before it leaves their machine.

## Approaches
- **A. Build the outline on request; track fills as they happen (picked).** During a fill, content.js keeps an
  in-memory note per field: how it was filled and a fingerprint of the value it set. The report reads the form
  again and compares fingerprints to mark "changed by you". It catches fields added after the fill and reaches
  shadow roots and iframes the way filling does.
- B. Snapshot the outline into `lastFill` at fill time. It misses fields added later (next step, "Add another"),
  and "changed by you" still needs a second read, so it saves nothing.
- C. Store a page copy and build the outline offline. Stripping values from a full page copy is hard to get
  right, which is the wrong risk for a privacy-protecting feature.

## Design
**Tracking (content.js).** After `fillPage`, keep a `WeakMap` from field element to `{ how, fp }`: `how` is
`filled` (rule), `ai`, `section`, or `prefilled`; `fp` is a short non-reversible hash of the value we
set (for example the first 8 hex chars of SHA-256 of the normalized value plus a per-page random salt, so equal
short values can't be matched across reports). It lives in memory only and goes with the page.

**Outline (`OA.formOutline(adapter, fields, notes)` in core.js).** Returns:
```
{ v: 1, openapply: "<version>", host, path, adapter, generic, step, multiStep, reviewStep,
  fields: [{ label, type, required, section, options?, search?, status }] }
```
- `type`: text, textarea, email, tel, date, select, combobox, radio, checkbox, switch, file, prompt, other.
- `options`: only for fixed lists (select, radio, checkbox group, listbox with a static menu), option text
  only, at most 60 per field. Search-as-you-type boxes (Workday School/Skills, react-select with async
  results) get `search: true` and no options.
- `status`: `filled`, `ai`, `section`, `prefilled`, `missing`, `empty`, or `changed` (we filled it and the
  current fingerprint differs; a field we filled that's now empty is also `changed`).
- `section`: the entry's section label for repeatable sections, else the generic section heading if any.
- Scrubbing (`OA.scrubReportText`, pure, unit tested): emails, phone numbers, and long digit runs in labels,
  options, step names, and paths become `[email]`, `[phone]`, `[number]`. Labels are capped at 160 chars.
- Never collected: password boxes, honeypots, hidden inputs, file names, any field value.

**Message.** A new side panel to content script message `oa:outline` returns the outline (first frame that has
fields, same as `oa:detect`). It isn't an `OA.send` type, so `CONTENT_MESSAGES` doesn't change.

**Side panel.** In the fill results, a "Didn't work on this page?" link opens the Feedback pop-up in report
mode (`openFeedbackDialog({ pageUrl, lastError, outline })`):
- the message box, prefilled prompt "Which fields went wrong?";
- a readable preview of the outline (one line per field: label, type, status) and the "Never included" line;
- **Download form outline** saves `openapply-form-<host>-<yyyy-mm-dd>.json`;
- the email body adds one line: "Form outline attached: <file name>" and the details lines as today.
No outline (no form on the page): the link is hidden.

**Privacy.** `docs/privacy.html` gets a line under Feedback: a form outline is made only when the user asks,
holds field labels and types but no answers, and is sent only if the user attaches it.

**Tests.**
- Unit (`tests/report.test.mjs`, loading core.js into a fake window like `fixes.test.mjs`): scrubbing, option
  caps, search boxes have no options, password and honeypot fields are absent, `changed` from fingerprints.
- e2e: fill the mock Greenhouse form, change one filled field, request the outline; assert that field is
  `changed`, and that no profile value (name, email, phone, school, answers) appears anywhere in the JSON.

## Left to the builder
Exact link and button copy (short, conversational, no em dashes), the preview's styling (reuse
letter-form.css), and how the hash is computed if SHA-256 via `crypto.subtle` is awkward in the sync path
(a small FNV-style hash with the salt is fine).
