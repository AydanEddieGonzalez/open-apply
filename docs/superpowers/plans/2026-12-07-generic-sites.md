# Better autofill on unknown English job sites (part A) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The generic adapter finds the application area, its fields (including open shadow roots, same-origin iframes, and ARIA widgets), and readable labels on unknown English job sites, fills them without wrong fills, and confirms the submit. Progress is measured by a fixture benchmark that also guards against regressions.

**Architecture:** First come look-alike fixture pages, answer keys, and a Playwright benchmark (`tests/generic_bench.py`). They record a baseline in `tests/fixtures/sites/floors.json`. Every later task raises a floor. Generic-only behavior lives in `src/content/adapters/generic.js`:
- `extraFields` returns fields from shadow roots and iframes, plus ARIA widget descriptors with `apply` / `readOptions` / `hasValue` hooks;
- `formRoot` returns the found area.

Shared code in `core.js` changes only where it is safe for every site: label lookups that honor `getRootNode()`, plus pure helpers on `OA`. The new label fallbacks run only when `OA.generic` is true.

**Tech Stack:** Plain JS classic content scripts on `window.OA`, `node:test` with the fake window from `tests/fixes.test.mjs`, Python Playwright reusing `tests/e2e.py`'s mock server.

**Spec:** `docs/superpowers/specs/2026-12-07-generic-sites-design.md`

## Global Constraints

- Plain JS, no build step, no runtime dependencies. Content scripts stay classic scripts on `window.OA`. A new content file means updating both `manifest.json` and `CONTENT_FILES` in background.js. This plan adds none.
- English only. Closed shadow roots, cross-origin iframes, CAPTCHAs, and sign-in on unknown sites are out of scope.
- The generic adapter gets no `multiStep` and no `nextButton()`. Unknown sites are filled one step at a time and never stepped through.
- Autopilot never auto-submits on the generic adapter, whatever `settings.autoSubmit` says. The side panel's two-press Submit still works there.
- Consent boxes are never ticked unless `autoConsent` is on. Eligibility is never guessed. Other-person fields never get the user's details. ARIA checkbox, switch, and radio widgets go through `OA.isConsentField` like native ones.
- Greenhouse, Lever, Ashby, and Workday must behave exactly as before. `npm test` and `python tests/e2e.py` stay green after every task.
- Unknown sites stay opt-in (`<all_urls>`). The store listing and `docs/privacy.html` are unchanged, because data handling doesn't change.
- Fixtures are look-alikes: made-up companies, made-up copy, no logos, no personal data. Real pages are never committed. Each fixture's header comment names the system and the date its structure was copied.
- A wrong fill is worse than an empty field. The bench ends at 0 wrong fills on every page.
- No em dashes in user-facing copy or docs. 2-space indent, double quotes, semicolons.
- On this machine run Python as `python`, not `python3`.

## Review Focus

1. **The section-heading prefix vs the name rules.** "Personal Information · Name" must still be filled with the full name. "Emergency contact · Name" and "Referrer name" must be left empty. *Test:* Task 6's fixture fields and unit test.
2. **Picking a decoy container** (header search, footer newsletter, login box) over the real form, or treating a sign-in page as an application. Expect no fill outside the form. *Test:* Task 5's decoy fields keyed `leave`, plus the sign-in unit case.
3. **The broader thank-you wording on postings.** A posting that says "Thanks for your interest in Northwind" or "Thank you for applying" before any submit is not a confirmation. *Test:* Task 9's negative regex cases. The bench's `confirmed` metric is false until Submit is pressed.
4. **An ARIA option that doesn't match** (the AI answers "Senior", the menu has "Junior/Mid") must leave the widget empty and closed, not pick the first option. *Test:* Task 7's `apply` returns false and the menu closes; the bench key has one such field keyed `leave`.
5. **An unparseable date** ("ASAP", "Summer 2027") into `type=date` or a three-part group must leave it empty, not set garbage. *Test:* Task 8's `OA.isoDate` / `OA.dateParts` return null.

---

## File Structure

| File | Responsibility |
|---|---|
| `tests/fixtures/sites/<name>.html` (7 pages) | Look-alike application pages, blank. Each has a header comment with the system and the copied date. |
| `tests/fixtures/sites/<name>.json` | Answer key per page (schema in Task 1). |
| `tests/fixtures/sites/floors.json` | Per page minimums and `maxWrong`. Raised by `--update-floors`, never lowered by the tool. |
| `tests/sites.test.mjs` | Node checks that every fixture and key is well formed and free of real data markers. |
| `tests/generic_bench.py` | Playwright benchmark. Reuses `Handler` / `start_mock_server` from `tests/e2e.py`. |
| `tests/generic.test.mjs` | Fake-window unit tests for the new pure `OA` helpers. |
| `src/content/adapters/generic.js` | Area finder, `extraFields` (shadow, iframe, ARIA), submit button, confirmation. |
| `src/content/core.js` | Root-aware label lookups, `OA.generic` label fallbacks, pure helpers (`isoDate`, `dateParts`, `isRealLabel`, `withSection`, `GENERIC_THANKS_RE`, `SUBMIT_TEXT_RE`, `mayAutoSubmit`), native date setter. |
| `src/content/content.js` | Sets `OA.generic`. Adds the `oa:fields` message. Calls `OA.mayAutoSubmit`. |

---

### Task 1: Fixture pages and answer keys

**Files:**
- Create: `tests/fixtures/sites/{icims,smartrecruiters,workable,bamboohr,jobvite,oracle,custom-noform}.html` and a `.json` for each
- Create: `tests/sites.test.mjs`
- Scratch only (never committed): a capture script in the session scratchpad

**Interfaces:**
- Produces: the key schema below, which Task 2 reads.

```json
{
  "system": "iCIMS",
  "copied": "2026-12-08",
  "page": "icims.html",
  "area": "#app-form",
  "submit": "#submit-btn",
  "thanks": "We have received your application",
  "fields": [
    { "sel": "#firstName", "label": "First Name", "kind": "text", "expect": "Aydan", "source": "rule" },
    { "sel": "#why", "label": "Why Northwind", "kind": "textarea", "expect": "I like the team.", "source": "ai", "options": [] },
    { "sel": "#terms", "label": "I agree", "kind": "checkbox", "expect": "leave" },
    { "sel": "header input[type=search]", "label": "", "kind": "text", "expect": "leave", "decoy": true }
  ]
}
```

What each key means:
- `sel`: a Playwright selector. It pierces open shadow roots. For iframe fields use `iframe#x >>> #y` (the bench splits on `>>>`).
- `label`: a case-insensitive substring the collected label must contain.
- `kind`: one of `text | textarea | select | radio | checkbox | file | combobox | date | aria-combobox | aria-listbox | aria-radio | aria-checkbox | aria-switch`. The bench uses it to read the shown value.
- `expect`: one of:
  - the exact value the widget should show afterwards. For a file field, use `"file"`. For a date field, use the ISO value or `MM/DD/YYYY` exactly as the widget shows it.
  - `"leave"`.
- `source`:
  - `"rule"` for values from the profile;
  - `"ai"` when the mock AI answers with `expect`;
  - `"user"` for a field the bench only checks is found and left empty, like eligibility without a profile answer.
- `options`: optional. For `"ai"` fields, substrings that must appear among the options sent to the AI.
- `decoy: true`: the field sits outside the application area. It must not be collected and must not be filled.

- [ ] **Step 1: Write `tests/sites.test.mjs` (fails: no fixtures yet)**

For every `tests/fixtures/sites/*.json` except `floors.json`, assert:
- `system`, `copied` (`/^\d{4}-\d{2}-\d{2}$/`), `page`, `area`, `submit`, `thanks` are present;
- `fields.length >= 8`;
- each field has `sel`, `kind`, and `expect`, and `source` whenever `expect !== "leave"`;
- the page file exists, and its first 400 chars contain the `system` name and the `copied` date.

Across all keys together, assert each of these coverage tags appears at least once. The page/key carries each tag as `"covers": [...]` in the JSON:
`no-form`, `shadow-root`, `same-origin-iframe`, `aria-combobox`, `aria-haspopup-listbox`, `aria-radiogroup`, `aria-checkbox-consent`, `aria-switch`, `date-native`, `date-three-part`, `label-bare-div`, `label-describedby`, `label-section-generic`, `label-section-applicant`, `label-section-date` ("Education · Start date", keyed `leave` or `ai`), `other-person-name`, `decoy-search`, `decoy-newsletter`, `decoy-login`, `aria-no-match`, `date-unparseable`.

Also assert that no fixture HTML contains `@gmail.com`, `linkedin.com/in/`, `<img`, or any of the real system names in a `class`/`id`/`src`/`href` attribute. (Names only belong in the header comment.)

Run: `node --test tests/sites.test.mjs`. Expected: FAIL (no keys found; the coverage tags are missing).

- [ ] **Step 2: Capture real structures (scratchpad only)**

Write a Playwright script in the scratchpad. It opens a public posting's application page and saves `form.outerHTML`, or the largest field container when there's no `<form>`, to the scratchpad. Do this for one public English form each from iCIMS, SmartRecruiters, Workable, BambooHR, Jobvite, and Oracle Recruiting Cloud (or Taleo), plus one custom company form. Network access may need the sandbox off. Never copy these files into the repo.

- [ ] **Step 3: Write the seven look-alike pages**

Reproduce each capture's nesting, label placement, ARIA roles, widget structure, and class-name style by hand. Use made-up companies ("Northwind Labs", "Bluefin Robotics", ...), made-up copy, and no logos. Any ARIA widget needs a small inline script that behaves like the real one:
- a click opens a `role=listbox` of `role=option` items;
- clicking an option shows it in the button / combobox and closes the menu;
- `aria-checked` toggles on click.

The Submit button must replace the area with a message containing the key's `thanks` text, and must not navigate. This is how Task 9 checks confirmation. Spread the coverage tags across the pages:
- custom-noform carries `no-form`, `decoy-search`, `decoy-newsletter`, and `label-bare-div`;
- whichever page fits best (or a second custom page) carries `shadow-root` and `same-origin-iframe`. The iframe's `src` is another fixture path on the same host. The area wrapper and its Submit button live in the top frame, and the iframe holds only some of the fields, because the top frame's confirmation check and submit watcher only see the top document.

Add any tag no capture showed to the custom page. Fields that ask eligibility (authorization, sponsorship) are `source: "rule"` with the profile's answer, never `"ai"`.

- [ ] **Step 4: Write the seven answer keys and run the test**

Run: `node --test tests/sites.test.mjs`. Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add tests/fixtures/sites tests/sites.test.mjs
git commit -m "test: look-alike application pages and answer keys for unknown sites"
```

---

### Task 2: The benchmark and its baseline

**Files:**
- Create: `tests/generic_bench.py`, `tests/fixtures/sites/floors.json`
- Modify: `src/content/content.js` (the `oa:fields` message, next to `oa:detect`)
- Modify: `docs/superpowers/specs/2026-12-07-generic-sites-design.md` (append a `## Follow-up notes` section)

**Interfaces:**
- Consumes: the Task 1 key schema. From `tests/e2e.py`: `Handler`, `PAGES`, `start_mock_server`, `PROFILE`, `SETTINGS`. Importing is safe because `main()` sits behind `if __name__ == "__main__"`.
- Produces:
  - the `oa:fields` message. It returns `{ adapter, area: bool, fields: [{ id, kind, label, required, options }] }` from `collect()`, and each `id` equals the element's `data-oa-id`;
  - the bench CLI `python tests/generic_bench.py [--only NAME] [--update-floors]`;
  - `floors.json` shaped `{ "<page>": { "found": n, "labels": n, "filled": n, "maxWrong": n, "area": bool, "submit": bool, "confirmed": bool, "noSelfSubmit": bool } }`.

- [ ] **Step 1: Add `oa:fields` to content.js**

It answers only in the frame whose adapter `isApplicationPage()`, or the top frame when none does, like `oa:detect`. `area` is `adapter.formRoot() !== document`. The message is read-only and never returns profile data.

- [ ] **Step 2: Write `tests/generic_bench.py`**

Setup, mirroring e2e's `main()` setup:
- Use a temp extension copy. Add `https://apply.oa-bench.test/*` to its `host_permissions`. That host matches no manifest `matches` and fails `isSupportedHost`.
- Map the host with `--host-resolver-rules`.
- Serve every fixture at `/sites/<page>` by adding them to `e2e.PAGES`.
- Mock `api.anthropic.com` with `mock_ai`.
- Profile: `PROFILE` plus `address`, `city`, `state`, `zip`, `country`, `gradMonth`, `startDate: "2027-06-01"`, and `resumePdf: { name: "Aydan_Resume.pdf", base64: <a tiny valid PDF> }`.
- Settings: `SETTINGS` plus `autoTailor: false`, `autoCoverLetter: false`, `answerCustomQuestions: true`, `autoSubmit: false`.

`mock_ai(route)`:
- answers `answerQuestions` prompts only (same parsing as e2e's `mock_anthropic`);
- for each question, the value is the `expect` of the current page's first `source: "ai"` field whose `label` is a case-insensitive substring of the question, else `""`;
- logs `(page, question, options)`;
- any other prompt answers `"ok"`.

Per page:
1. Open it and inject the way `injectInto` does. In `sw.evaluate`, call `chrome.scripting.insertCSS` (`src/content/content.css`), then `executeScript({ allFrames: true })` with the file list parsed out of `CONTENT_FILES` in `src/background.js` by regex at bench start. Don't hard-code the list: e2e's copy at line 1770 already lacks `submitted.js`.
2. Send `oa:fields`, then `oa:fill`, then `oa:fields` again.

Metrics:
- `found`: key fields (not `decoy`) whose element's `data-oa-id` appears in `fields`.
- `labels`: found fields whose label contains the key `label`, case-insensitively.
- `filled`: fields with `expect != "leave"` whose shown value equals `expect` after the fill (rules below).
- `wrong`:
  - a `leave` or decoy field that now has a value;
  - a field whose shown value is non-empty and differs from `expect`;
  - a decoy that appears in `fields`.
- `area`: `area` from `oa:fields`, and every collected field is inside the key's `area` element, either directly or through a shadow host or iframe inside it.
- `submit`: the generic adapter's submit button is the key's `submit` element. Check it by having content.js mark it: `oa:fields` also returns `submitId`, the `data-oa-id` it tags on `adapter.submitButton()`.
- `selfSubmitted`: the key's `thanks` text is on the page right after `oa:fill`, before the bench clicks anything. Manual Autofill must never submit. It's recorded at baseline (the generic `goToApplication` may click an "Apply" submit button today), and from Task 3 on it's a hard failure.
- `confirmed`: click the key's `submit` with Playwright. Within 8s, the tracker in `chrome.storage.local` has an entry for this page's URL at stage Applied or later.

Shown value, by kind:
- `text`, `textarea`, `date`: `.value`;
- `select`: the selected option's text;
- `radio`: the checked input's label text;
- `checkbox`: `"checked"` / `""`;
- `file`: `"file"` when `files.length`;
- `combobox`: the input value or the nearest single-value text;
- `aria-*`: the widget's `textContent` minus its placeholder, or `aria-checked === "true"` as `"checked"`.

Print one table row per page (found/expected, labels, filled/expected, wrong, area, submit, selfSubmitted, confirmed) and the AI-question log for fields whose `options` didn't all show up. Exit 1 if any metric is below its floor, `wrong > maxWrong`, or a boolean floor is true and the result is false. `--update-floors` writes each metric as `max(old, new)`, and for `maxWrong` `min(old, new)`. A page with no entry gets its current numbers.

- [ ] **Step 3: Run the baseline and write the floors**

Run: `python tests/generic_bench.py --update-floors`. Expected: the table prints, and `floors.json` is created with today's numbers. `maxWrong` is whatever the baseline shows, so this commit is green.

Run: `python tests/generic_bench.py`. Expected: exit 0.

- [ ] **Step 4: Record the baseline**

Append `## Follow-up notes` to the spec, then `### Baseline (2026-12-xx)` with the printed table.

- [ ] **Step 5: Keep the suite green and commit**

Run: `npm test` and `python tests/e2e.py`. Expected: all pass.

```bash
git add tests/generic_bench.py tests/fixtures/sites/floors.json src/content/content.js docs/superpowers/specs/2026-12-07-generic-sites-design.md
git commit -m "test: benchmark for unknown job sites, with the baseline"
```

---

### Task 3: Unknown sites never submit by themselves

**Files:**
- Modify: `src/content/core.js` (a new helper next to `OA.pickAdapter`)
- Modify: `src/content/content.js:286` (the auto-submit condition)
- Modify: `src/content/adapters/generic.js` (`goToApplication`)
- Create: `tests/generic.test.mjs`
- Modify: `tests/generic_bench.py` (the queue-mode check), `tests/fixtures/sites/floors.json`

**Interfaces:**
- Produces:
  - `OA.mayAutoSubmit(adapterName: string, settings: object): boolean`. It returns `!!settings.autoSubmit && adapterName !== "generic"`.
  - `generic.goToApplication()`: it clicks only an `<a>`, or a `<button>` that is not `type=submit`, not inside a `<form>`, and not inside `bestArea()` (Task 5; until then, not inside any element with 3+ fields). Its text must still match today's apply regex. Today it can press a form's own "Apply" submit button whenever the finder misses the form.

- [ ] **Step 1: Write the failing unit test**

`tests/generic.test.mjs` loads `core.js` the way `tests/fixes.test.mjs` does (fake window).

```js
test("Autopilot never auto-submits on the generic adapter", () => {
  assert.equal(OA.mayAutoSubmit("generic", { autoSubmit: true }), false);
  assert.equal(OA.mayAutoSubmit("greenhouse", { autoSubmit: true }), true);
  assert.equal(OA.mayAutoSubmit("greenhouse", { autoSubmit: false }), false);
});
```

Run: `node --test tests/generic.test.mjs`. Expected: FAIL, `OA.mayAutoSubmit is not a function`.

- [ ] **Step 2: Write the bench gate check before the fix**

Add a check after the per-page loop. Use a fixture variant where the rules and the mock AI fill every required field, because `fillPage` only submits with `fieldsMissing === 0`. Turn `autoConsent` on for this check only.
1. Set `settings.autoSubmit = true`.
2. Write a queue that `isQueueTab` accepts: `{ items: [{ url, status: "running" }], running: true, currentIndex: 0, tabId }`, matching `getQueue()` in `src/lib/storage.js`.
3. Send `oa:continue`.
4. Assert the response has `summary` and not `atSubmit`, which proves it went through `queueRun` to `fillPage({ auto: true })`.
5. Wait 4s, then assert the `thanks` text is not on the page.

Restore settings and the queue afterwards.

Run: `python tests/generic_bench.py`. Expected: FAIL on this check, because the thanks text appears. That proves the check can see a submit.

- [ ] **Step 3: Implement**

Add `OA.mayAutoSubmit` and replace `settings.autoSubmit` in content.js's `if ((!adapter.multiStep || adapter.isReviewStep()) && settings.autoSubmit)` with `OA.mayAutoSubmit(adapter.name, settings)`. Restrict `goToApplication` as above. Set `noSelfSubmit: true` on every page in `floors.json`.

- [ ] **Step 4: Verify**

Run: `node --test tests/generic.test.mjs`, then `python tests/generic_bench.py`, then `python tests/e2e.py`. Expected: all pass, with no page self-submitting and the gate check passing.

- [ ] **Step 5: Commit** with `fix(generic): unknown sites never submit by themselves`.

---

### Task 4: Fields in open shadow roots and same-origin iframes

**Files:**
- Modify: `src/content/core.js`
  - `labelFor` (60-91), `fileLabel` (97-116), `groupLabelFor` (208-224), `optionLabel` (226-237): look up ids and `label[for]` in `el.getRootNode()`, not `document`;
  - the radio `named` query (154): search `el.getRootNode()`, not `root`;
  - `setNativeValue`: events get `composed: true`.
- Modify: `src/content/adapters/generic.js` (`extraFields`)
- Modify: `tests/fixtures/sites/floors.json`

**Interfaces:**
- Produces:
  - `OA.rootOf(el): Document | ShadowRoot` (`el.getRootNode()`). Helpers use `OA.rootOf(el).getElementById?.(id) ?? OA.rootOf(el).querySelector('#' + CSS.escape(id))`, because a ShadowRoot has `getElementById`.
  - `OA.openRoots(root: Element | Document): (ShadowRoot | Document)[]`. It returns every open shadow root under `root`, recursively, plus the `contentDocument` of each same-origin `<iframe>` under `root` (access inside `try`; a cross-origin frame throws or is null and is skipped).

For light DOM, `getRootNode()` is `document`, so the four supported sites are unchanged. Run e2e to prove it.

- [ ] **Step 1: Raise the bench floors on paper first**

In `floors.json`, set the shadow-root and iframe pages' `found` and `labels` to their key's full count for the shadow and iframe fields. Run: `python tests/generic_bench.py --only <that page>`. Expected: FAIL on `found`.

- [ ] **Step 2: Make label lookups root-aware**

Use `OA.rootOf` in the four helpers and the radio group query.

- [ ] **Step 3: Collect shadow and iframe fields in generic `extraFields(root)`**

Return `OA.openRoots(root).flatMap((r) => OA.collectFields(r))`. `collect()` already dedupes by `el`. Elements inside iframes are set through the top frame's setters. `setNativeValue`'s `insertLikeTyping` fails the `document.activeElement` check and falls back to the value setter, which works across same-origin realms. Accept that outlines don't show inside shadow roots (content.css isn't in them); note it in Task 10's docs.

- [ ] **Step 4: Verify**

Run: `python tests/generic_bench.py`, `python tests/e2e.py`, `npm test`. Expected: all pass. The #17 company page + Greenhouse iframe e2e check still passes: that iframe is cross-origin, and the top frame's generic adapter is skipped by `hasAtsFrame()`.

- [ ] **Step 5: Commit** with `feat(generic): fill fields in open shadow roots and same-origin iframes`.

---

### Task 5: Find the application area without a `<form>`

**Files:**
- Modify: `src/content/adapters/generic.js`: `bestForm` becomes `bestArea`; also `isApplicationPage`, `formRoot`, `submitButton`.
- Modify: `src/content/core.js`: `OA.SUBMIT_TEXT_RE`, `OA.NEXT_TEXT_RE`, `OA.DECOY_BUTTON_RE`.
- Modify: `tests/generic.test.mjs`

**Interfaces:**
- Produces:
  - `OA.SUBMIT_TEXT_RE`: matches whole button text `submit`, `submit application`, `submit my application`, `send application`, `apply`, `apply now`, `complete application`, `finish`, with an optional trailing `!`. Case-insensitive, anchored.
  - `OA.NEXT_TEXT_RE`: `next`, `continue`, `save and continue`, `save & continue`, `next step`.
  - `OA.DECOY_BUTTON_RE`: `subscribe`, `sign up`, `search`, `sign in`, `log in`, `login`, `go`.
  - `generic.bestArea(): Element | null`.

`bestArea()`:
1. Candidates: every `<form>`, plus every ancestor (up to `body`) of each visible fillable field (native fields plus `[role=combobox]`, `[aria-haspopup=listbox]`, `[role=radiogroup]`, `[role=checkbox]`, `[role=switch]`). Count fields across `OA.openRoots` too.
2. A candidate qualifies when:
   - it has 3+ visible fillable fields;
   - it holds a button (`button`, `input[type=submit]`, `[role=button]`) whose text matches `SUBMIT_TEXT_RE` or `NEXT_TEXT_RE`;
   - it has no `input[type=password]`;
   - it holds **no** button whose text matches `DECOY_BUTTON_RE`. Links don't count, so "Already have an account? Sign in" as a link doesn't disqualify.

   This is what stops the climb: every ancestor of the real form that also wraps the header search or the footer newsletter holds a decoy button, so `body` is out.
3. Pick the qualifier with the most fields. On a tie, pick the deepest. A `<form>` wins a tie with a `<div>` of the same field count. Check custom-noform with both decoys present.
4. Cache per `fillPage` call. Invalidate when `document.body` gets new children: a `MutationObserver` sets a dirty flag.

Other methods:
- `isApplicationPage()`: `bestArea()` is non-null, has 3+ fillable fields, and has either a file input or a field whose label matches `/e-?mail|phone|first.?name|last.?name|full.?name/i`.
- `formRoot()`: `bestArea() || document`. This is unchanged for pages with no area, so `oa:fill` still fills whatever is there when the user asks.
- `goToApplication()`: switch Task 3's "not inside any element with 3+ fields" stand-in to "not inside `bestArea()`".
- `submitButton()`: search only inside `bestArea()`. Use `[type=submit]` whose text isn't `NEXT_TEXT_RE`, else the first button matching `SUBMIT_TEXT_RE`. Return null when there's no area.

- [ ] **Step 1: Write failing unit tests**

```js
test("submit, next, and decoy button words", () => {
  for (const t of ["Submit", "Submit application", "Send application", "Apply", "Apply now", "Complete application", "Finish", "Submit Application!"]) assert.ok(OA.SUBMIT_TEXT_RE.test(t), t);
  for (const t of ["Apply filters", "Submit a referral", "Next", "Subscribe"]) assert.ok(!OA.SUBMIT_TEXT_RE.test(t), t);
  assert.ok(OA.NEXT_TEXT_RE.test("Save and continue"));
  assert.ok(OA.DECOY_BUTTON_RE.test("Sign in"));
});
```

Run: `node --test tests/generic.test.mjs`. Expected: FAIL.

- [ ] **Step 2: Raise floors**

Set `area: true` and `submit: true` on every page, and set custom-noform's `found` to its key count. Run the bench. Expected: FAIL.

- [ ] **Step 3: Implement the regexes and `bestArea`, as specified above**

- [ ] **Step 4: Verify**

Run: `npm test`, `python tests/generic_bench.py`, `python tests/e2e.py`. Expected: all pass. Decoy fields stay unfilled (wrong = 0 for decoys), and #17's "company page's own form left alone" still passes.

- [ ] **Step 5: Commit** with `feat(generic): find the application area without a form element`.

---

### Task 6: Better labels when there is no proper one

**Files:**
- Modify: `src/content/core.js` (`labelFor`, plus new helpers)
- Modify: `src/content/content.js`: set `OA.generic = adapter.name === "generic"` right after the adapter is picked.
- Modify: `tests/generic.test.mjs`

**Interfaces:**
- Produces:
  - `OA.isRealLabel(text: string): boolean`. False for empty text, for only `*`, `Required`, `(required)`, `Optional` (any case, with or without `*`), and for over 120 chars.
  - `OA.GENERIC_LABEL_RE`: anchored whole label (after stripping `*` and `:`), one of `name`, `email`, `email address`, `phone`, `phone number`, `date`, `start`, `start date`, `end`, `end date`, `title`, `company`, `school`.
  - `OA.APPLICANT_HEADING_RE`: `/personal|contact (info|details|information)|your (info|details)|about you|applicant|candidate/i`.
  - `OA.withSection(label: string, heading: string): string`:
    - with a heading, a `GENERIC_LABEL_RE` label, and a heading that fails `APPLICANT_HEADING_RE`, it returns `` `${heading} · ${label}` ``;
    - in every other case it returns `label`.

New fallbacks in `labelFor`. They run only when `OA.generic`, after the existing walk-up and before placeholder/name, in this order:
1. **`aria-describedby`**: the text of the referenced elements (looked up via `OA.rootOf`), only if `OA.isRealLabel` and at most 80 chars.
2. **Preceding text**: the field's previous element sibling, else its parent's previous element sibling. Use it if `OA.isRealLabel`, it contains no field, and it isn't a `label[for]` pointing at a different id.
3. **Section heading**: the nearest preceding `h1`-`h4`, `legend`, or `[role=heading]` inside the area, found by walking up ancestors and taking the last such element before the field. Applied with `OA.withSection` to whatever label was found so far, by any source.

Also, under `OA.generic`, a label from an earlier source that fails `OA.isRealLabel` is dropped, so the fallbacks run.

- [ ] **Step 1: Write failing unit tests**

```js
test("what counts as a label", () => {
  for (const t of ["*", "Required", "(required) *", ""]) assert.equal(OA.isRealLabel(t), false, t);
  assert.equal(OA.isRealLabel("Phone *"), true);
});
test("section heading only for generic words outside the applicant's own section", () => {
  assert.equal(OA.withSection("Name", "Education"), "Education · Name");
  assert.equal(OA.withSection("Name *", "Emergency contact"), "Emergency contact · Name *");
  assert.equal(OA.withSection("Name", "Personal Information"), "Name");
  assert.equal(OA.withSection("Why do you want this job?", "Questions"), "Why do you want this job?");
});
test("other-person names never get the user's name", () => {
  assert.equal(OA.ruleValue({ label: "Emergency contact · Name", name: "" }, { firstName: "A", lastName: "G" }), undefined);
  assert.equal(OA.ruleValue({ label: "Referrer name", name: "" }, { firstName: "A", lastName: "G" }), undefined);
});
```

```js
test("a section's dates aren't the user's start date", () => {
  assert.equal(OA.ruleValue({ label: "Education · Start date", name: "" }, { startDate: "2027-06-01" }), undefined);
  assert.equal(OA.ruleValue({ label: "Work experience · End date", name: "" }, { startDate: "2027-06-01" }), undefined);
  assert.equal(OA.ruleValue({ label: "Available start date", name: "" }, { startDate: "2027-06-01" }), "2027-06-01");
});
```

For this one, the `start date` rule in `RULES` gets a guard: no value when the label starts with a section prefix (`… · `) whose heading matches `/education|experience|employment|work history|school/i`.

The other-person test may already pass, because the full-name rule is anchored. If it fails, tighten the `full.?name` alternative in `RULES` so it doesn't match a label that starts with another person's role (`emergency|referr|reference|manager|supervisor|spouse|parent`).

Run: `node --test tests/generic.test.mjs`. Expected: FAIL on the new helpers.

- [ ] **Step 2: Raise floors**

Raise `labels` on the pages with `label-bare-div`, `label-describedby`, and `label-section-*` fields. Run the bench. Expected: FAIL.

- [ ] **Step 3: Implement the helpers and the fallbacks**

- [ ] **Step 4: Verify**

Run: `npm test`, `python tests/generic_bench.py`, `python tests/e2e.py`. Expected: all pass, and the `other-person-name` field stays empty.

- [ ] **Step 5: Commit** with `feat(generic): labels from nearby text, descriptions, and section headings`.

---

### Task 7: ARIA widgets as fields

**Files:**
- Modify: `src/content/adapters/generic.js` (`extraFields`)
- Modify: `src/content/core.js`: `OA.ariaFields(root)` and the `answerText` path. A widget descriptor supplies `hasValue`; `answerText` in content.js gets a branch for `f.aria` that returns `f.shownText()`.

**Interfaces:**
- Consumes: `OA.openRoots` (Task 4), `OA.labelFor` (Task 6), `OA.matchOption`, `OA.press`, `OA.isConsentField`.
- Produces: `OA.ariaFields(root): Field[]`. It covers every root from `OA.openRoots(root)` plus `root`, and skips anything inside `[data-oa-ui]` or containing a native input. Descriptors:

| Widget | `kind` | `options` / `readOptions()` | `apply(value)` | `hasValue()` |
|---|---|---|---|---|
| non-input `[role=combobox]`, `button[aria-haspopup=listbox]` | `"select"` | `readOptions`: `OA.press(el)`, wait up to 1500ms for the listbox (`aria-controls` / `aria-owns` id via `OA.rootOf`, else the nearest visible `[role=listbox]` that appeared), read `[role=option]` texts, close with Escape | open, `OA.matchOption(texts, value)`, `idx < 0` closes and returns false, else `OA.press(option)`, then returns true only if `OA.text(el)` now contains the option text | shown text is non-empty and isn't a placeholder (`/^(select|choose|please select|--)/i`) |
| `[role=radiogroup]` of `[role=radio]` | `"radio"` | the radios' texts | press the matched radio; true if its `aria-checked === "true"` | some radio `aria-checked="true"` |
| `[role=checkbox]` / `[role=switch]` alone | `"checkbox"`, `single: true` | `["Yes","No"]` | press only if current state differs from wanted; verify `aria-checked` | `aria-checked === "true"` |

Each gets `aria: true`, `label: OA.labelFor(el)` (a radiogroup uses its own `aria-labelledby`/`aria-label`, else `labelFor`), `required` from `aria-required` or `*`, and `shownText()` for answer learning. Because they use the existing kinds, the consent check (`kind === "checkbox"`, or options that agree), the rule path, and the AI path all treat them like native fields.

- [ ] **Step 1: Raise floors**

Raise `found` and `filled` on the pages with `aria-*` tags. Run the bench. Expected: FAIL.

- [ ] **Step 2: Unit-test the consent route**

```js
test("ARIA checkboxes go through the consent check", () => {
  assert.equal(OA.isConsentField({ kind: "checkbox", single: true, label: "I agree to the privacy policy", options: ["Yes", "No"] }), true);
});
```

This passes on the existing code. It pins that ARIA boxes rely on kind `checkbox`.

- [ ] **Step 3: Implement `OA.ariaFields` and return it from generic `extraFields`**

- [ ] **Step 4: Verify**

Run: `npm test`, `python tests/generic_bench.py`, `python tests/e2e.py`. Expected:
- all pass;
- the `aria-checkbox-consent` field stays unchecked;
- the `aria-no-match` field stays empty with its menu closed;
- the AI log shows the ARIA dropdown's options.

- [ ] **Step 5: Commit** with `feat(generic): fill ARIA dropdowns, radio groups, checkboxes, and switches`.

---

### Task 8: Dates

**Files:**
- Modify: `src/content/core.js`:
  - `OA.isoDate`, `OA.dateParts`;
  - the `text` case of `OA.applyValue` for `inputType` `date` / `month`;
  - `OA.dateGroups(root)`.
- Modify: `src/content/adapters/generic.js`: add the date-group fields to `extraFields`.
- Modify: `tests/generic.test.mjs`

**Interfaces:**
- Produces:
  - `OA.dateParts(value: string): { y: number, m: number, d: number|null } | null`. It accepts `2027-06-01`, `2027-06`, `06/01/2027`, `6/2027`, `June 2027`, `Jun 1, 2027`, and `May 2030`. It returns null for anything else ("ASAP", "Summer 2027", "") and for out-of-range months and days.
  - `OA.isoDate(value: string, type: "date" | "month"): string | null`. It builds from `dateParts`: `YYYY-MM-DD` (missing day means `01`) or `YYYY-MM`.
  - `OA.dateGroups(root): Field[]`. Three sibling selects or inputs inside one parent, recognized by option sets or name/id/placeholder (`/month|mm/`, `/day|dd/`, `/year|yyyy/`). Each group becomes one field with `kind: "text"`, `label` from `labelFor` on the group's container, `apply(value)` (fill each part from `dateParts`; for a select match by number or month name through `OA.matchOption`; return false if `dateParts` is null or the day is needed and missing), and `hasValue()` (all three set). The three parts are tagged `data-oa-claimed` so `collectFields` skips them.

In `applyValue`, for `field.inputType` `date` or `month`: `const iso = OA.isoDate(value, field.inputType); if (!iso) return false;`, then `setNativeValue(el, iso)`. Native date inputs ignore `execCommand` text, so this path goes straight to the setter. Check this in the bench, and if the value doesn't stick, call the setter path directly for date types. Every adapter goes through this native-date path. It is safe for all sites because no supported site uses `type=date` today. Check with `grep -n 'type=.date' tests/e2e.py`, and if any appears, keep its e2e check passing.

- [ ] **Step 1: Write failing unit tests**

```js
test("date parts and ISO values", () => {
  assert.deepEqual(OA.dateParts("06/01/2027"), { y: 2027, m: 6, d: 1 });
  assert.deepEqual(OA.dateParts("May 2030"), { y: 2030, m: 5, d: null });
  assert.equal(OA.isoDate("2027-06-01", "date"), "2027-06-01");
  assert.equal(OA.isoDate("June 2027", "date"), "2027-06-01");
  assert.equal(OA.isoDate("June 2027", "month"), "2027-06");
  for (const bad of ["ASAP", "Summer 2027", "", "13/40/2027"]) assert.equal(OA.dateParts(bad), null, bad);
});
```

Run: `node --test tests/generic.test.mjs`. Expected: FAIL.

- [ ] **Step 2: Raise floors** on the `date-*` pages. Run the bench. Expected: FAIL.

- [ ] **Step 3: Implement**

- [ ] **Step 4: Verify**

Run: `npm test`, `python tests/generic_bench.py`, `python tests/e2e.py`. Expected: all pass, and the `date-unparseable` field stays empty.

- [ ] **Step 5: Commit** with `feat(generic): native date inputs and month/day/year groups`.

---

### Task 9: Confirmation on unknown sites

**Files:**
- Modify: `src/content/core.js`: `OA.GENERIC_THANKS_RE`, next to `THANKS_RE`. `THANKS_RE` itself is unchanged, so the four supported sites keep today's wording.
- Modify: `src/content/adapters/generic.js` (`isConfirmation`)
- Modify: `tests/generic.test.mjs`

**Interfaces:**
- Produces:
  - `OA.GENERIC_THANKS_RE`: `THANKS_RE`'s source OR'd with:
    - `application has been received`;
    - `we('ve| have) received your application`;
    - `you('ve| have) successfully applied`;
    - `thank(s| you) for your interest\b.{0,120}\b(received|submitted)`;
    - `your application (has been|was) (sent|submitted|received)`.
  - `generic.isConfirmation()`: true when the page text matches `GENERIC_THANKS_RE` AND (`OA.dialogSaysThanks()`, or no area remains (`bestArea()` is null after a fresh look), or the area remains without a visible submit button).

- [ ] **Step 1: Write failing unit tests**

```js
test("thank-you wording on unknown sites", () => {
  for (const t of ["Your application has been received.", "We have received your application", "You have successfully applied!", "Thanks for your interest in Northwind. Your application was received."]) assert.ok(OA.GENERIC_THANKS_RE.test(t), t);
  for (const t of ["Thanks for your interest in Northwind Labs.", "Apply now", "Interested? Submit your application below."]) assert.ok(!OA.GENERIC_THANKS_RE.test(t), t);
});
```

Run: `node --test tests/generic.test.mjs`. Expected: FAIL.

- [ ] **Step 2: Raise floors**

Set `confirmed: true` on every page. Run the bench. Expected: FAIL on pages whose `thanks` text uses the new wording.

- [ ] **Step 3: Implement**

- [ ] **Step 4: Verify**

Run: `npm test`, `python tests/generic_bench.py`, `python tests/e2e.py`. Expected: all pass. The e2e `thx-1` "posting that thanks you is not a confirmation" check still passes, because Lever's adapter is unaffected.

- [ ] **Step 5: Commit** with `feat(generic): recognize more thank-you pages after submit`.

---

### Task 10: Zero wrong fills, docs, and the final numbers

**Files:**
- Modify: `tests/fixtures/sites/floors.json`
- Modify: `CLAUDE.md`:
  - in Architecture, add `generic.js` and the benchmark;
  - in Commands, add `python tests/generic_bench.py`;
  - in Known gaps, note that outlines don't show inside shadow roots, and that multi-step unknown forms are filled one step at a time.
- Modify: the spec's `## Follow-up notes` (add a "After part A" table)

- [ ] **Step 1: Set `maxWrong: 0` on every page and run the bench**

Run: `python tests/generic_bench.py`. Expected: PASS. If a page still has a wrong fill, fix its cause in the task that owns that code, never by loosening the key.

- [ ] **Step 2: Ratchet**

Run: `python tests/generic_bench.py --update-floors`, then `git diff tests/fixtures/sites/floors.json`. Expected: no floor went down.

- [ ] **Step 3: Write the docs and the after-table**

- [ ] **Step 4: Full verification**

Run: `npm test`, `python tests/e2e.py`, `python tests/generic_bench.py`. Expected: all pass.

- [ ] **Step 5: Commit** with `docs: generic site finder and its benchmark`.
