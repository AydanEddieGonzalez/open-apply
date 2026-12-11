# Site Report ("Didn't work on this page?") Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let a user download a value-free outline of the form they're on (fields, types, options, and what OpenApply did to each, including fields they changed after the fill) and attach it to a Feedback email.

**Architecture:** Pure outline helpers live in `core.js` (`OA.scrubReportText`, `OA.reportFingerprint`, `OA.fieldValueText`, `OA.formOutline`). `content.js` remembers per field how it was filled plus a salted fingerprint of the value, in memory, and answers a new `oa:outline` side panel message. The side panel opens the existing Feedback pop-up in report mode with a preview and a Download button.

**Tech Stack:** Plain JS (MV3 classic content scripts + ES modules for extension pages), node:test, Playwright e2e.

**Spec:** `docs/superpowers/specs/2026-12-10-site-report-design.md`

## Global Constraints
- No build step, no dependencies, no server; nothing is sent by OpenApply.
- The report never holds a field value, typed search text, profile data, resume text, key, or password.
- UI copy: short, conversational, no em dashes.
- `oa:outline` is side panel -> content script, so `CONTENT_MESSAGES` in background.js doesn't change.
- Options at most 60 per field; labels capped at 160 chars.
- File name: `openapply-form-<host>-<yyyy-mm-dd>.json`. Outline `v: 1`.

## Review Focus
- A filled field the user cleared must read `changed`, not `empty` (Task 1 test `cleared field is changed`).
- A field label that shows the user's email ("Is jdoe@x.com correct?") must be scrubbed (Task 1 `scrubs labels`).
- Workday/react-select search boxes must not leak the typed search through options (Task 1 `combobox has no options`).
- A page with no form: the panel must say so, not open an empty report (Task 3 step on `null` outline).
- The essay the AI wrote must not appear in the JSON (Task 4 e2e assertion).

---

### Task 1: Outline helpers in core.js

**Files:**
- Modify: `src/content/core.js` (add near `OA.hasValue`, ~line 1305)
- Test: `tests/report.test.mjs` (new; loads core.js into a fake window exactly like `tests/fixes.test.mjs` lines 7-11)

**Interfaces:**
- Produces:
  - `OA.scrubReportText(s: string) -> string`: emails -> `[email]`, phone-like runs (`/\+?\d[\d\s().-]{7,}\d/`) -> `[phone]`, then remaining 6+ digit runs -> `[number]`; in that order.
  - `OA.reportFingerprint(value: string, salt: string) -> string`: 8 hex chars, FNV-1a 32-bit over `salt + "\u0000" + value.trim().replace(/\s+/g, " ").toLowerCase()`.
  - `OA.fieldValueText(field) -> string`: radio/checkbox: checked els' `value` joined by `|`; select: selected option text; file: `String(el.files?.length || 0)`; else `el.value || el.getAttribute("aria-valuenow") || ""`.
  - `OA.formOutline(fields, { track, salt, meta }) -> object`: `track` is a `Map`/`WeakMap` el -> `{ how, fp }`; `meta` = `{ version, host, path, adapter, generic, step, multiStep, reviewStep }`. Returns `{ v: 1, openapply, host, path, adapter, generic, step, multiStep, reviewStep, fields: [{ label, type, required, section, options?, search?, status }] }` with `host`, `path`, `step` scrubbed.
- Rules for `formOutline`:
  - Skip fields with `inputType === "password"` or a label/name matching `OA.HONEYPOT_RE`.
  - `type`: `text` kind uses `inputType` when in `email, tel, date, number, url`, else `text`; kinds `textarea, select, combobox, radio, checkbox, file` map to themselves; anything else `other`.
  - `options`: only for `select`, `radio`, and `checkbox` that isn't `single`; each scrubbed, capped 160 chars, at most 60. `combobox` gets `search: true` and no options.
  - `section`: `el.closest?.("[data-oa-section]")?.dataset.oaSection || ""`.
  - `status`: tracked with how in `filled|ai|section`: `changed` if `!OA.hasValue(f)` or `OA.reportFingerprint(OA.fieldValueText(f), salt) !== fp`, else the how. Untracked: `prefilled` if it has a value, `missing` if `OA.needsUser(f)`, else `empty`.
  - `label`: `(f.label || f.name || "")`, trailing `*` removed, whitespace collapsed, scrubbed, 160 chars.

- [ ] **Step 1: Write failing tests** in `tests/report.test.mjs`, with a helper `fake(value, extra)` returning `{ value, getAttribute: () => null, closest: () => null, ...extra }`:
  - `scrubs labels`: `OA.scrubReportText("Is jdoe@x.com correct? Call +1 (555) 010-0199, id 4012345")` equals `"Is [email] correct? Call [phone], id [number]"`.
  - `fingerprint is stable and salted`: same value/salt equal; `" Aydan "` vs `"aydan"` equal; different salt differs; result matches `/^[0-9a-f]{8}$/`.
  - `statuses`: four text fields; tracked `filled` with matching fp -> `filled`; tracked `ai` with different value -> `changed`; untracked with value -> `prefilled`; untracked required empty -> `missing`.
  - `cleared field is changed`: tracked `filled`, el value `""` -> `changed`.
  - `combobox has no options`: `{ kind: "combobox", options: ["Berkeley"] }` -> `search: true`, no `options` key.
  - `options capped and scrubbed`: select with 80 options -> 60; an option `"a@b.co"` -> `"[email]"`.
  - `password and honeypot skipped`: neither appears in `fields`.
  - `no values anywhere`: build an outline from fields valued `"Aydan"`, `"aydan@example.com"`, `"I love Acme"`; `JSON.stringify(outline)` contains none of them.

- [ ] **Step 2: Run** `node --test tests/report.test.mjs`. Expected: FAIL (`OA.scrubReportText is not a function`).

- [ ] **Step 3: Implement the four helpers** in `src/content/core.js` per the Interfaces block.

- [ ] **Step 4: Run** `node --test tests/report.test.mjs` then `npm test`. Expected: all PASS.

- [ ] **Step 5: Commit** `git add src/content/core.js tests/report.test.mjs && git commit -m "feat(report): value-free form outline helpers"`

### Task 2: Fill tracking and `oa:outline` in content.js

**Files:**
- Modify: `src/content/content.js` (module state near line 16; record after `summary.fields = fieldChecklist(...)` ~line 343; handler beside `oa:fields` ~line 937)

**Interfaces:**
- Consumes: `OA.formOutline`, `OA.reportFingerprint`, `OA.fieldValueText`, `OA.hasValue` (Task 1).
- Produces: message `{ type: "oa:outline" }` -> outline object, or `null` when `!adapter.isApplicationPage()` or `collect()` is empty. Answered with the same frame gating as `oa:detect` (the checks above it at ~line 916 already apply).

- [ ] **Step 1: Add state**: `const fillTrack = new WeakMap();` and `const reportSalt = crypto.getRandomValues(new Uint32Array(2)).join("-");` next to `lastFill`.

- [ ] **Step 2: Record after each fill**: for every field in `collect()` that has a value, set `fillTrack.set(f.el, { how, fp: OA.reportFingerprint(OA.fieldValueText(f), reportSalt) })` where `how` is `how.get(f.el)` when it's `filled` or `ai`, else `"section"` when `f.el.closest("[data-oa-section]")`; skip otherwise.

- [ ] **Step 3: Handler**: `oa:outline` responds with `OA.formOutline(collect(), { track: fillTrack, salt: reportSalt, meta: { version: chrome.runtime.getManifest().version, host: location.host, path: location.pathname, adapter: adapter.name, generic: !!OA.generic, step: adapter.stepName?.() || "", multiStep: !!adapter.multiStep, reviewStep: !!adapter.isReviewStep?.() } })`, or `null` per Interfaces.

- [ ] **Step 4: Run** `npm test`. Expected: PASS (e2e coverage comes in Task 4).

- [ ] **Step 5: Commit** `git commit -am "feat(report): remember how fields were filled; oa:outline"`

### Task 3: Report mode in the Feedback pop-up and the side panel link

**Files:**
- Modify: `src/lib/feedback.js`, `src/app/feedback-form.js`, `src/sidepanel/sidepanel.js` (`renderChecklist` ~line 128), `src/sidepanel/sidepanel.html` (inside `#checklist`), `src/app/letter-form.css` (preview styling only if needed), `docs/privacy.html` (Feedback section, line 78)
- Test: `tests/report.test.mjs` (add)

**Interfaces:**
- Produces (feedback.js):
  - `outlineFileName(host: string, date: Date) -> string` -> `openapply-form-${host}-${yyyy-mm-dd}.json` (local date).
  - `outlinePreview(outline) -> string[]`: one line per field, `${label || "(no label)"} · ${type} · ${status}`.
  - `feedbackEmail({ message, details, attachment })`: when `attachment` is set, the body gets `Form outline attached: ${attachment}` on its own line after the message, before `---`.
- `openFeedbackDialog({ pageUrl, lastError, outline })`: with `outline`, title "Report this page", message placeholder "Which fields went wrong? What did you expect?", a `<pre id="fb-outline">` of `outlinePreview`, and a `#fb-download` button "Download form outline" that saves `JSON.stringify(outline, null, 2)` via a Blob and an `<a download>` click. The email always carries the attachment line in this mode. The "Never included" line stays.
- Side panel: a `<button id="report-page" class="dash-link">Didn't work on this page?</button>` at the foot of `#checklist`. Click: `chrome.tabs.sendMessage(current.tabId, { type: "oa:outline" })`; a `null` or failed answer -> `setStatus("No form found on this page to report.", "err")`; else `openFeedbackDialog({ pageUrl: current.url, lastError, outline })`.

- [ ] **Step 1: Write failing tests**: `outlineFileName("boards.greenhouse.io", new Date(2026, 11, 10))` equals `"openapply-form-boards.greenhouse.io-2026-12-10.json"`; `outlinePreview` of one field gives `["First Name · text · changed"]`; `feedbackEmail({ message: "x", details: ["d"], attachment: "f.json" }).body` equals `"x\nForm outline attached: f.json\n\n---\nd"`.

- [ ] **Step 2: Run** `node --test tests/report.test.mjs`. Expected: FAIL on the new tests.

- [ ] **Step 3: Implement** feedback.js functions, the dialog's report mode, the side panel button, and the privacy line: "Didn't work on this page? makes a form outline only when you ask: field labels, types, and the choices a list offers, plus whether OpenApply filled each one or you changed it. It never holds your answers. It's saved as a file on your computer and only reaches the developer if you attach it to the email."

- [ ] **Step 4: Run** `npm test`. Expected: PASS (incl. `tests/store.test.mjs`).

- [ ] **Step 5: Commit** `git commit -am "feat(report): report mode in Feedback and the side panel link"`

### Task 4: e2e

**Files:**
- Modify: `tests/e2e.py` (after the Greenhouse fill checks, ~line 1045, before the search-form check)

- [ ] **Step 1: Add checks**: read `why = v("#why")`; set `#first_name` to `"Changed"` with `page.fill`; send `oa:outline` to the Greenhouse tab via `sw.evaluate` like the fill call above. Assert:
  - the field labelled starting `First Name` has `status == "changed"`;
  - the email field has `status == "filled"`;
  - the consent field has `status == "missing"`;
  - `json.dumps(outline)` contains none of `"Aydan"`, `"Gonzalez"`, `"aydan@example.com"`, `"linkedin.com/in/aydan"`, `"Changed"`, `why[:40]`.
  Then put `#first_name` back to `"Aydan"` so later checks are unaffected.
- [ ] **Step 2: Side panel UI check**: open `sidepanel.html?tabId=<greenhouse tab id>`, wait for `#checklist` visible, click `#report-page`, assert `#fb-outline` contains `First Name` and that `#fb-download` is enabled.
- [ ] **Step 3: Run** `python tests/e2e.py`. Expected: all checks pass, including the new ones.
- [ ] **Step 4: Commit** `git commit -am "test(report): e2e outline has statuses and no profile values"`

### Task 5: Docs

- [ ] **Step 1:** In `CLAUDE.md`, add a line for the site report under Architecture (`OA.formOutline` in core.js, `oa:outline` in content.js, report mode in `feedback-form.js`) and to the tests list (`tests/report.test.mjs`).
- [ ] **Step 2: Run** `npm test`; commit `git commit -am "docs: site report in CLAUDE.md"`.
