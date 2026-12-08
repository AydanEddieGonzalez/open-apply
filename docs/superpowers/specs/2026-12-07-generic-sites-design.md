# Better autofill on unknown English job sites (part A) — design

## Intent and why

OpenApply fills Greenhouse, Lever, Ashby, and Workday well because each has its own adapter. Every
other site (company career pages, iCIMS, SmartRecruiters, Workable, BambooHR, Jobvite, Taleo, ...)
goes through one generic fallback (`src/content/adapters/generic.js`) that is much weaker. The owner
wants OpenApply to work on more job sites with higher accuracy.

The owner decided the order:
- **Part A (this design): a smarter generic finder, no AI.** Find the form, its fields, and their
  labels on unknown sites, and fill and confirm them as well as the main four sites do.
- **Part B (later, its own design): an AI page map as a last resort**, only on unrecognized sites,
  for fields A finds but can't make sense of.
- **Other languages (Thai, Hindi, Arabic, ...) come later**, each as its own pass. Part A is
  English only.

Where accuracy is lost today on English unknown sites is mostly *before* the AI sees anything: the
form isn't found, a field has no readable label, or a custom widget can't be set. Fields that are
found already go through the profile rules and then the AI (`answerQuestions`) with their labels.

## How it works today (what A changes)

- `generic.js` `bestForm()` only considers real `<form>` elements with 3+ inputs; `isApplicationPage()`
  needs that form to have a file input or the word "email" in its HTML. Many modern forms have no
  `<form>` element, so the page counts as "not an application".
- `OA.collectFields` (core.js) only looks at native `input, textarea, select` under the root. It does
  not enter shadow DOM, and it skips ARIA widgets built from `<div>`/`<button>`
  (`role="combobox"` on a non-input, `role="listbox"`, `aria-haspopup="listbox"` buttons,
  `role="radiogroup"` of `role="radio"` elements, `role="checkbox"`).
- `OA.labelFor` uses aria-labelledby, `label[for]`, a wrapping label, aria-label, then a short walk
  up for `label`/`legend`/`[class*=label]`/`[class*=question]` children, then placeholder, then the
  `name` attribute. It does not use the text just before the field, `aria-describedby`, or the
  section heading the field sits under. A bare `<div>Phone</div><input>` falls back to `name`.
- Unknown sites only run after the user grants the optional `<all_urls>` permission ("Try it on this
  page anyway" in the side panel, or Settings -> Data -> Allow on all sites); `injectInto` in
  background.js then injects `CONTENT_FILES` into all frames.
- Confirmation uses `OA.THANKS_RE` (English) over the whole page text; the generic `submitButton()`
  is the form's `type=submit` or a button whose text reads like submit/apply.
- In an Autopilot run, `fillPage` auto-submits when `settings.autoSubmit` is on and nothing required
  is empty, on any adapter, including generic.

## Goals

1. **Find the form without a `<form>` element.** On unknown sites, the application area is the
   smallest container that holds most of the page's visible fields and a submit-like button (an
   explicit `<form>` still wins when it holds the most fields). `isApplicationPage()` is true when
   that area has at least 3 fillable fields and either a file input or an email/phone/name-looking
   field.
2. **See fields inside open shadow roots** (and in same-origin iframes already covered by
   all-frames injection). Closed shadow roots are out of reach and stay out of scope.
3. **Collect ARIA widgets as fields** on unknown sites: non-input `role="combobox"`, buttons with
   `aria-haspopup="listbox"`, `role="radiogroup"` with `role="radio"` children, `role="checkbox"`,
   and `role="switch"`, each with a way to read its options and set a value (open, pick the option
   whose text matches via `OA.matchOption`, verify the shown value).
4. **Better labels when there is no proper one**, tried in this order after the existing sources and
   before placeholder/name: `aria-describedby` text (only if short), the nearest preceding text in
   the same block (a sibling or the parent's preceding sibling, short, not another field's label),
   then the enclosing section heading prepended as context ("Education · Name" instead of "Name").
   Labels that are only "*" or "Required" are not labels.
5. **Dates**: native `type=date` / `type=month` inputs get ISO values; three-part date groups
   (month/day/year selects or inputs next to each other) are filled as parts.
6. **Confirmation on unknown sites**: broaden the English thank-you wording (e.g. "application has
   been received", "we have received your application", "you have successfully applied", "thanks for
   your interest ... received") and keep the rule that the form or its submit button must be gone
   (or a dialog says thanks) before it counts. Submit button text accepts "Submit application",
   "Send application", "Apply", "Complete application", "Finish".
7. **Autopilot never auto-submits on unknown sites** (generic adapter), whatever `autoSubmit` says;
   it fills and stops for the user.
8. **A measured benchmark** (see Testing) whose numbers must go up, and which guards against
   regressions afterwards.

## Non-goals

- AI page reading (part B), non-English sites, closed shadow roots, cross-origin iframes the
  extension can't inject into, CAPTCHAs, sign-in/account creation on unknown sites.
- New dedicated adapters for iCIMS, SmartRecruiters, etc. (the point is the generic path; an adapter
  can still be added later for a site that the generic path can't handle).
- Stepping through multi-page forms on unknown sites: OpenApply fills the step that is showing, and
  the user presses the site's Next and then Autofill again. The generic adapter gets no
  `multiStep` / `nextButton()`, so Autopilot and the side panel never press Next on unknown sites.
- Changing how the four supported sites work. Any shared change in core.js must leave their e2e
  checks passing.
- Running on unknown sites without the `<all_urls>` permission (stays opt-in; the store listing and
  permission justification stay as they are).

## Anti-goals (a failure even if it "works")

- Filling a field on the wrong part of the page (a search box, a newsletter signup, a login form)
  because the finder picked the wrong container.
- Weakening the safeguards: consent boxes are still never ticked unless `autoConsent` is on,
  eligibility is never guessed, other-person fields never get the user's details. New ARIA checkbox
  / switch / radio widgets go through the same `OA.isConsentField` check as native ones.
- Slowing down or breaking Greenhouse, Lever, Ashby, or Workday.
- Saving anyone's personal data in the test pages.

## Constraints

- Plain JS, no build step, no runtime dependencies; content scripts are classic scripts on `window.OA`.
  If a content file is added, update both `manifest.json` and `CONTENT_FILES` in background.js.
- New generic behavior lives in the generic adapter or behind a check that the generic adapter is in
  use, unless it is clearly safe for all sites (label fallbacks that only run when today's sources
  found nothing).
- No em dashes in user-facing copy. Update `CLAUDE.md` (generic adapter section) and
  `docs/privacy.html` only if data handling changes (it shouldn't).

## Approaches considered

- **A. Smarter generic finder, no AI (picked for now).** Pattern-based form finding, shadow DOM,
  ARIA widgets, better labels, confirmation. Free and instant on every page; limited by the patterns
  taught.
- **B. AI page map.** A compact summary of each field (label, nearby text, section, options) sent to
  the user's AI provider, which says what each field wants, whether it's consent/eligibility/another
  person's, and how sure it is. Handles odd wording and unlabeled fields; costs one call per page and
  can't fill fields that weren't found or can't be set. **Planned as a later last resort on top of A.**
- Raw page HTML to the AI: rejected; pages are often 100k+ tokens (cost and latency), and a compact
  field summary carries the same meaning.

The owner picked: A first, then B later as a last resort on unrecognized sites only.

## Testing (the benchmark)

- Build 6 to 8 look-alike application pages under `tests/fixtures/sites/<name>.html`, each copying the
  structure of a real public English form from a different system: iCIMS, SmartRecruiters, Workable,
  BambooHR, Jobvite or Taleo/Oracle, and one or two custom company forms (one without a `<form>`
  element, one using shadow DOM or ARIA dropdowns if found). Study the real page in a browser
  (Playwright), then reproduce its markup patterns (element nesting, label placement, ARIA roles,
  widget structure, class-name style) with made-up company names, made-up copy, and no logos, the
  same rule `store/` follows. Real pages are never committed (the repo is public). Blank forms only:
  no personal data. Each fixture's header comment names the system and the date its structure was
  copied, so it can be re-checked when the site changes.
- For each page, a hand-written answer key `tests/fixtures/sites/<name>.json`: for each field a
  selector, the expected label (substring), the expected kind, and the expected profile value key or
  `"ai"` / `"leave"` (e.g. consent).
- A Playwright benchmark (`tests/generic_bench.py`, run like e2e, served by the same mock server under
  a host mapped to the generic path) loads each page with the extension and the e2e test profile,
  runs Autofill, and reports per page: fields found / expected, labels correct, fields filled
  correctly, wrong fills (anything filled that the key says to leave or fills differently), and
  whether the form and submit button were found. First run records the baseline in the design's
  follow-up notes; the run fails if wrong fills are > 0 or any number drops below the stored floor
  (`tests/fixtures/sites/floors.json`, raised as the work improves them).
- Unit tests in `tests/fixes.test.mjs` style (fake window) for pure pieces: label fallback order,
  date part splitting, thank-you wording.
- `npm test` and `python tests/e2e.py` stay green.

## Decided by the owner

- English only; other languages later as their own passes.
- A first, then B as a last resort for unrecognized sites only.
- The benchmark of saved real pages comes first, and stays as regression tests.
- Unknown sites stay opt-in (`<all_urls>` permission).
- The owner left these two to me ("do whatever you think is best"): test pages are look-alike copies
  with made-up names, never real pages committed; and unknown sites are filled one step at a time,
  never stepped through.

## Calls I made (the owner can overrule)

- Autopilot never auto-submits on unknown sites.
- The benchmark's "wrong fills must be 0" bar: a wrong fill is worse than an empty one.
- Benchmark scoring of `"ai"` fields: the mocked provider answers each question with the key's
  expected answer, so the bench checks both that the field reached `answerQuestions` with the
  expected label and options, and that the answer landed in the widget (finder and setters both).
- "Never auto-submit on unknown sites" covers Autopilot only. The side panel's two-press Submit (the
  user's own action after reviewing) still works on unknown sites. Unknown-site jobs can be queued;
  they fill and stop for the user (and park with "move on" like any job that needs the user).
- Section heading as label context only when the label alone is a generic word (Name, Email, Phone,
  Date, Start, End, Title, Company, School), to keep labels short elsewhere.

## Left to the builder

- Exact scoring for picking the application container; which ARIA widgets need site-specific
  tweaks after the benchmark shows them.
- Which real pages to save (as long as the spread above is covered), and how to strip them so they
  still render.
- How to structure the code between generic.js and core.js within the constraints above.

## Follow-up notes

### Baseline (2026-12-07)

`python tests/generic_bench.py` before any finder changes (the generic adapter only sees the biggest
real `<form>` with 3+ inputs, else the whole document):

| page                 | found | labels | filled | wrong | area | submit | selfSubmitted | confirmed |
|----------------------|-------|--------|--------|-------|------|--------|---------------|-----------|
| bamboohr.html        | 11/14 | 11     | 9/11   | 0     | yes  | yes    | no            | yes       |
| custom-noform.html   | 10/11 | 0      | 1/8    | 2     | no   | yes    | no            | no        |
| icims.html           | 7/10  | 6      | 6/10   | 0     | yes  | yes    | no            | yes       |
| jobvite.html         | 11/11 | 10     | 9/10   | 0     | yes  | yes    | no            | yes       |
| oracle.html          | 7/11  | 7      | 6/9    | 0     | yes  | yes    | no            | yes       |
| smartrecruiters.html | 0/10  | 0      | 0/9    | 0     | no   | yes    | no            | no        |
| workable.html        | 12/12 | 12     | 11/11  | 0     | yes  | yes    | no            | yes       |

AI questions for fields whose options didn't all show up: BambooHR's "Highest Education Obtained"
and Oracle's "Highest level of education" (both ARIA dropdowns) never reached the AI.

What it shows:
- The no-form page falls back to the whole document: the newsletter box is collected and filled
  with the email (the 2 wrong fills), no label is read, and the submit isn't confirmed.
- SmartRecruiters' fields sit in shadow roots, so nothing is found.
- ARIA widgets (Oracle's pill radios and dropdown, BambooHR's listbox buttons) and the iCIMS iframe
  questions aren't collected. Jobvite's three-part date isn't filled.
- No page sent itself during Autofill.

Scoring notes: found, labels, area, and submit come from the `oa:fields` answer after the fill (the
one before it when a page sends itself). A decoy that is both collected and filled counts as 2 wrong.
Values are compared after collapsing whitespace, case kept.

### After part A (2026-12-07)

`python tests/generic_bench.py` after Tasks 2-9, with `maxWrong: 0` on every page. The first seven
rows compare with the baseline. The last three are edge pages added during part A (section
headings, a title heading, ARIA edge cases); they had no baseline.

| page                 | found | labels | filled | wrong | area | submit | selfSubmitted | confirmed |
|----------------------|-------|--------|--------|-------|------|--------|---------------|-----------|
| bamboohr.html        | 14/14 | 14     | 11/11  | 0     | yes  | yes    | no            | yes       |
| custom-noform.html   | 11/11 | 11     | 8/8    | 0     | yes  | yes    | no            | yes       |
| icims.html           | 10/10 | 10     | 10/10  | 0     | yes  | yes    | no            | yes       |
| jobvite.html         | 11/11 | 11     | 10/10  | 0     | yes  | yes    | no            | yes       |
| oracle.html          | 11/11 | 11     | 9/9    | 0     | yes  | yes    | no            | yes       |
| smartrecruiters.html | 10/10 | 10     | 9/9    | 0     | yes  | yes    | no            | yes       |
| workable.html        | 12/12 | 12     | 11/11  | 0     | yes  | yes    | no            | yes       |
| apply-sections.html  | 9/9   | 9      | 6/6    | 0     | yes  | yes    | no            | yes       |
| apply-title.html     | 8/8   | 8      | 7/7    | 0     | yes  | yes    | no            | yes       |
| aria-edge.html       | 8/8   | 8      | 8/8    | 0     | yes  | yes    | no            | yes       |

What changed:
- Every page now finds, labels, and fills every field its key expects, with no wrong fill (the
  baseline had 2, on the no-form page's newsletter box).
- The no-form page and SmartRecruiters (shadow roots) went from no application area to a full fill.
- BambooHR's and Oracle's ARIA dropdowns now reach the AI, iCIMS' iframe questions are filled, and
  Jobvite's three-part date is filled.
- Every page's submit is confirmed, and no page sent itself during Autofill.

`--update-floors` raised nothing: `floors.json` already held these numbers.
