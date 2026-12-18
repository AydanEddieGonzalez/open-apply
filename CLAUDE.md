# CLAUDE.md

Context for Claude Code working in this repo. Read this before making changes.

## What this is

OpenApply is a Manifest V3 Chrome extension: an open-source, bring-your-own-API-key alternative to Simplify for job applications. Owner: Aydan Gonzalez (GitHub `AydanEddieGonzalez`), repo `AydanEddieGonzalez/open-apply`, MIT license.

It autofills job applications from a saved profile. It also tailors the resume per job with AI and uploads it as a PDF, answers custom questions with AI, writes cover letters, scores job fit, runs a queue of jobs (auto-apply), and tracks applications. AI providers: Anthropic, OpenAI, Gemini, called directly from the browser with the user's own key. There's no backend server.

**Status:** v1.0.0, the first Chrome Web Store release. Real applications have been filled out on live Greenhouse and Lever forms. Ashby, Workday, SmartRecruiters, Oracle, and SuccessFactors have had parts checked on live forms (see Known gaps). Amazon, Google, and Microsoft are still marked beta: their forms are behind a sign-in and have only been tested against made-up mocks. Unit tests plus a Playwright e2e test run against mock pages with a mocked Anthropic API.

## Non-negotiable product rules

1. **Review gate.** Never submit an application unless the user has explicitly enabled `settings.autoSubmit`. Even then, only submit in queue mode and only when no required field is empty. The default is to stop at the submit button. The one other way to submit is the user's own press of the side panel's **Submit application**, which needs a second press within 8s to confirm (`submitFlow` in sidepanel.js, `oa:submit` in content.js). It refuses while a required field is empty, before a multi-step form's last step, or on a sign-in page, and clicks the site's Submit once. Each frame OpenApply runs in is asked on its own (`pageFrames` in background.js, `pickSubmitFrame` in `src/lib/submit-frame.js`), and the confirming press goes only to the one frame whose form was ready, never to the whole tab.
2. **Never auto-check consent or legal attestations** ("I agree", "I certify", terms, signatures) unless `settings.autoConsent` is on. The check is `OA.isConsentField` (with `OA.CONSENT_RE`) in `src/content/core.js`.
3. **No fabrication.** Every prompt in `src/lib/prompts.js` includes `TRUTH_RULE`. The AI may reorder, rephrase, and trim, but it must never invent employers, dates, skills, tools, or metrics. If a question can't be answered truthfully, leave it empty for the user. Don't weaken this.
4. **No LinkedIn Easy Apply automation.** Automating it violates LinkedIn's terms and risks account bans. This is a deliberate exclusion.
5. **Privacy.** All data stays in the browser: `chrome.storage.local`, plus the extension's IndexedDB for the vault's device key and the jobs cache. Don't add analytics, telemetry, or any server. Export must keep excluding API keys. One owner-approved exception: company logos load from DuckDuckGo's icon service (it sees company domains), behind `settings.showLogos` in Settings → Behavior.
6. **No build step and no runtime dependencies.** It's plain JS that loads unpacked. Keep it that way unless the owner asks otherwise.

## Architecture

```
manifest.json              MV3; content scripts auto-inject on Greenhouse/Lever/Ashby/Workday/SmartRecruiters hosts and Oracle Recruiting Cloud's /hcmUI/CandidateExperience/ pages, and SAP SuccessFactors' career portal (/career, /portalcareer, /sfcareer on *.successfactors.com/.eu, *.sapsf.com/.eu)
src/background.js          service worker (ES module). Message router `handlers` + queue runner
src/lib/llm.js             complete()/completeJSON() for anthropic | openai | gemini; parseJSONLoose(). Takes `effort` (low/medium per call; fast calls use the lowest) and `stable` (the candidate block prompts put first: cached on Anthropic, a reused prefix on OpenAI/Gemini). completeJSON retries once on bad JSON (never a search). `fetchWithRetry` retries 429/5xx and network errors (a TypeError, never an abort); its timeout (`retryConfig.timeoutMs`) covers reading the body too
src/lib/vault.js           job-site account passwords: siteKey(url) (Workday per employer), generatePassword(), AES-GCM with a non-extractable device key in IndexedDB; entries in storage `vault`
src/lib/autopick.js        Autopilot's Add best matches: candidates(), poolSize(), pickBest()
src/lib/submit-frame.js    the side panel's Submit: which frame gets the confirming press (pickSubmitFrame)
src/lib/models.js          the model dropdowns' lists per provider (MODELS), retired IDs -> replacements (RETIRED, applied by getSettings)
src/lib/prompts.js         tailorResumePrompt, coverLetterPrompt, answerQuestionsPrompt, matchScorePrompt
src/lib/pdf.js             dependency-free PDF writer (Helvetica, Times, or Courier; WinAnsi). resumeToPdf(), letterToPdf() take { font }
src/lib/fonts.js           detectResumeFont(): the uploaded resume's font (incl. compressed object streams) -> closest standard family
src/lib/storage.js         settings, profile, per-job artifacts, tracker, queue; jobKey(url)
src/lib/profiles.js        profiles over one shared history (pure): profileView, applyViewEdit, mergeResumeIntoHistory, migrateToProfiles, profileForJob (see Profiles)
tests/profiles.test.mjs    profile views, lens edits, resume merges, migration, best fit
src/content/core.js        global `OA` namespace: field collection, label detection, option matching,
                           React-safe value setters, combobox handling, file upload, rule-based profile mapping
src/content/workday-main.js  Workday only, "world": "MAIN": calls Workday's React handlers (search box onKeyDown, option onClick) on request
src/content/sections.js    repeatable sections engine (work experience / education): config-driven "Add another" + per-entry fill
src/content/adapters/*.js  one adapter per site, registered via OA.registerAdapter()
src/content/adapters/successfactors.js  SAP SuccessFactors' classic career portal (see Known gaps for what was seen live)
src/content/adapters/bigtech.js  Amazon, Google, Microsoft career sites: posting readers + Apply + sign-in wait; forms handled the generic way (`generic: true`)
src/content/adapters/generic.js  the fallback for any other site ("Try it anyway"): finds the application area, see Unknown sites
src/content/content.js     fill pipeline, submit detection, answer learning, queue auto-run, side panel messages
                           (progress, results, and problems go to the side panel, not the page)
src/content/submitted.js   the one on-page pop-up: "Application sent" after a confirmed submit (shadow DOM),
                           with today's count, streak, Next job / Open tracker, and a 4s close-tab countdown
src/content/content.css    field outlines (green filled / purple AI / yellow missing) + the reveal pulse
src/lib/jobs.js            job sources: feeds in settings.jobFeeds, one reader per `format` (rowsFromFeed: Simplify's
                           listings.json (Simplify, vanshb03), Boardsweep, Remotive and Arbeitnow (off by default));
                           dedupeAcrossFeeds keeps one copy per job across lists (an earlier list wins); getSettings
                           appends new default feeds to saved settings (withNewDefaultFeeds); followed companies
                           (public Greenhouse/Lever/Ashby/Workable APIs, Workday CXS jobs list, SmartRecruiters
                           postings API; companyFromLink, fetchCompanyJobs), description fetchers (incl. Workday CXS JSON), local relevance ranking,
                           groupOpenings() (one role posted several times: one row in Jobs, Matches, and Add best
                           matches, after filtering; job-detail's picker switches between its openings)
src/lib/keywords.js        skill dictionary + keywordMatch() for "X out of Y keywords found on your resume"
src/lib/logos.js           company logo tiles: domain from the posting link or a name guess, DuckDuckGo icons, initials fallback
src/lib/alerts.js          job alerts (pure): newAlertJobs (followed + role matches, unseen, not applied/hidden), alertText, nextSeen, forYouList (Matches' For you list)
tests/alerts.test.mjs      job alert rules and notification text
src/lib/localai.js         Chrome's built-in model (no key): localAvailability, localComplete, TOO_LONG, NOTE; llm.js aiBackend picks it
src/lib/pdftext.js         a PDF's text without AI (no-key resume import): pdfText, readable, resumeParts, mergeParsedParts
src/app/local-ai-ui.js     the "less accurate" note (localNote) and Settings' Turn on box (localAiBox), plain DOM for dashboard + side panel
tests/localai.test.mjs     backend choice, the built-in backend (fake LanguageModel), too long, search/files need a key
tests/pdftext.test.mjs     PDF text: our own PDFs, ToUnicode + compressed streams, spacing, image-only, resume parts
src/lib/fit.js             quickFit(): instant local fit score (no AI); the AI score (matchScore, fast model, cached per job) replaces it
src/lib/resume.js          structured resume sections -> resumeText (the ## / ### format pdf.js renders); syncDerived(); entryLines(); sectionsFromParsed()
src/lib/tailor.js          tailoring (pure): structure-locked bullets (tailorEntries, applyBullets, lockedResume) and the CV build that fills exactly one page (cvEntries, cvResume, cvHash)
src/lib/letter.js          cover letter assembly per template: salutation(), assembleLetter() (header, date, Dear ..., body, tone sign-off + name), letterBody(), hasHeader()
src/lib/letter-templates.js  the 9 cover letter templates (content shape + PDF look), letterOptions(), focusChoices(), letterHeader()
src/app/paper.js           page previews: the first page drawn as SVG from the PDF's own layout (pdf.js resumePages / letterPages, each piece at its PDF width), so they match the PDF; Documents' built cards and the side panel's tailored resume and cover letter (a click opens the editor); paper.css has the CMU Serif faces
src/app/letter-form.js     the cover letter pop-up (openLetterDialog: a <dialog> with 3 steps and Back/Next: template; header items, length, tone; focus, mention), shared by job-detail and the side panel; styles in letter-form.css
src/app/                   full-tab dashboard (Simplify-style layout): app.js hash router + store, ui.js helpers,
                           views/ home, matches, jobs, job-detail (shared), autopilot, tracker, documents, profile
src/sidepanel/             on-page copilot: Apply / Queue / Tracker tabs
tests/unit.test.mjs        node:test, covering the PDF writer, jobKey, and JSON parsing
tests/dashboard.test.mjs   keywords, resume sections, job source parsing, relevance, streak
src/lib/inbox.js            Inbox check parsing: Gmail Atom feed, print view to text, matchEntry, decideMove, aiMovePatch/undoPatch (regex only)
src/lib/inbox-run.js        runInboxCheck(): feed -> local match -> print view for matches -> AI -> tracker move; findAccounts()
src/lib/feedback.js        Feedback email (FEEDBACK_TO, feedbackDetails: version, browser, page host+path, last error; feedbackEmail; feedbackLinks: Gmail draft + mailto). Sent by the user from their own email, never by OpenApply
src/app/feedback-form.js   the Feedback pop-up (openFeedbackDialog), side panel header + Settings -> Data; styles in letter-form.css.
                           Report mode (outline given): the side panel's "Didn't work on this page?" previews a form
                           outline and downloads it as a file the user attaches (outlineFileName, outlinePreview in feedback.js).
                           The outline is OA.formOutline (core.js; labels, types, fixed options, status, scrubbed of
                           emails/phones/long numbers, never a value), sent by content.js for `oa:outline`. "changed"
                           comes from fillTrack: how each field was filled + a salted fingerprint of the value, in memory only
tests/report.test.mjs      the form outline: scrubbing, fingerprints, statuses, no values, file name and email line
src/app/autopilot-start.js startAutopilot(send): Start's click makes the run's tab and opens its side panel, then queueStart { tabId }
src/lib/csv.js             tracker CSV export (shared by dashboard + side panel; guards against formula injection)
src/lib/answers.js         Common questions (profile.answers): built-in list, question matching, merging answers learned on submit
src/lib/guide.js           walkthrough + reminders (pure): setupSteps (Home checklist), TOUR steps, tourStep, reminders(), panelTip()
src/app/guide-ui.js        dashboard walkthrough (welcome, pop-over on [data-tour] anchors), corner reminder card, reminderCard for Home
src/lib/outreach.js        Outreach rules (pure): contact stages, follow-up timing, email guesses, mergeFound, groupContacts, gmailComposeUrl, contactReplies, undoContactReply
src/app/views/outreach.js  the inbox-style Outreach tab (people left, email right)
src/lib/tracker.js         tracker stages (Saved -> Applied -> Screen -> Interviewing -> Offer -> Accepted, Rejected, Archived), status history, job paths, Sankey flow data, pipeline stats
tests/fit.test.mjs         quick fit score, focusDescription, fit prompt size
tests/degree.test.mjs      degree levels: a job's required vs preferred degree, the user's level, splitByDegree
tests/fixes.test.mjs       regressions for the bug-hunt fixes; loads content scripts into a fake window
tests/background.test.mjs  background.js against an in-memory chrome.* mock (queue, tracker, fit score, key test)
tests/inbox.test.mjs        feed/print parsing, matching, move rules, undo
tests/inbox-run.test.mjs    runInboxCheck against a fake fetch (matching, key missing, failures, processed ids)
tests/fonts.test.mjs       resume font detection and per-font PDF output
tests/guide.test.mjs       tour steps, reminders (follow-ups, streak, features, problems), side panel tips
tests/streak.test.mjs      streak across a DST change (pins TZ, so it's its own file)
tests/answers.test.mjs     Common questions matching and learning
tests/eeo.test.mjs         autofill accuracy: self-identification answers from options, "not"-aware matching, look-alike questions the rules skip
tests/models.test.mjs      model lists, retired-model migration, GPT-6 / Gemini 4 request settings
tests/vault.test.mjs       siteKey, password strength, encryption, the saved list
tests/tokens.test.mjs      effort per provider, the cached candidate block, JSON retry, compact questions, posting boilerplate
tests/letters.test.mjs     cover letter templates: options, prompts, assembly, header detection, every template's PDF
tests/tracker.test.mjs     tracker stages, job paths, flow chart data, pipeline summary
tests/storage.test.mjs     storage locks (match views, hidden jobs, documents), updateProfile writes, job record pruning
tests/identity.test.mjs    one key per job across its addresses, record and tracker row merges, the SmartRecruiters posting link
tests/e2e.py               Playwright: loads the extension in Chromium against a local HTTPS mock server
tests/generic.test.mjs     the generic adapter's safety rules (no auto-submit, button words, labels, dates, thank-you text)
tests/sites.test.mjs       the look-alike pages and answer keys stay well-formed, cover every case, and hold no real names
tests/generic_bench.py     Playwright benchmark: generic autofill on each look-alike page, scored against its key
tests/successfactors.test.mjs  SuccessFactors job keys and posting ids, the hosts the adapter runs on, the "Acknowledgement" consent check
tests/menu_race.py         Playwright, all 9 adapters: authorization then sponsorship dropdowns whose menus stay up 700ms after a pick; no answer may land in the other's menu
tests/fixtures/sites/      look-alike pages of other ATSs (<page>.html + <page>.json key) and floors.json (the bench's minimums)
```

### Content scripts
They are classic scripts, not ES modules (MV3 content scripts can't be modules). They load in order: `core.js`, `sections.js`, then the adapters, then `content.js`, all sharing `window.OA`. `background.js` has a `CONTENT_FILES` list for injecting on generic sites. **If you add a content file, update both `manifest.json` and `CONTENT_FILES`.**

The one exception is `workday-main.js`, its own manifest entry with `"world": "MAIN"` on Workday hosts only (not in `CONTENT_FILES`). Workday's search boxes (Skills, Field of Study, "How did you hear") and menus ignore keys, typing and clicks from a content script: a typed search came back "No Items.". So, like the open-source job_app_filler, the helper calls the widget's own React props:
- a search is done the way a person does it, which was checked on a live form (it sent `skillsearch?search=SQL` and showed results):
  1. focus the box and call the wrapper's `onFocus` and `onClick`;
  2. put the text in, then call the box's `onChange`;
  3. call `onKeyDown`, then `onKeyUp`, with Enter, using the real box as target.

  `onKeyDown` alone with the text (job_app_filler's form) returned "No Items.". The search is a server request: the list says "No Items." until it answers, so `addPromptValue` waits up to 7s and only counts "No Items." as the answer after it has stayed 3s.
- a row's `onClick` picks a result or a menu option.

Content scripts ask through `OA.mainCall(op, el, args)` (core.js): DOM events `oa-wd-req` / `oa-wd-res`, answered synchronously, with the element named by a `data-oa-target` selector. It returns `null` without the helper, and every caller then falls back to the old keys and clicks. Only one text value crosses over, never the profile.

Workday menus are looked up per button (`menuFor`: its `aria-controls` list, else the list that appeared when `openMenu` clicked it, else the newest open list only while the button is `aria-expanded`; never a pill `selectedItemList`). The last dropdown's menu stays visible for a moment after a pick, so "the newest open list" alone put the sponsorship "No" into the authorization menu. "No Items." rows are never results (`OA.isNoItems`). A result Workday adds by itself is checked, and a wrong skill is taken off (`removePick`). e2e's Workday mocks ignore script-made keys and clicks, so they only pass through the helper.

### Adapter interface
Each adapter in `src/content/adapters/` implements:
- `name`, `detect(location)`
- `isApplicationPage()`, `getJob()` returning `{title, company, description, location}`
- `goToApplication()`, which returns `true` once on the form, or `"navigating"` if it changed pages (the next page load continues via `contentReady`)
- `formRoot()`, `extraFields(root)` for custom widgets (Ashby yes/no buttons, Workday listbox buttons), `submitButton()`, `isConfirmation()`
- Optional: `sections`, a list of repeatable-section configs (see the header comment in `sections.js`): `container`/`heading` to find the section, `anchor` (one field per entry), `add` (button selector or text regex), and `fields` mapping entry values (`title`, `company`, `startMonth`, `startMonthNum`, `startYear`, `current`, `school`, `degree`, ...) to CSS/XPath paths with a label regex fallback and a `method` (text, select, combobox, check, listbox, prompt, date). This follows the step-config pattern from SimplifyJobs/extension-take-home. A config can build its entries from other profile fields with `items(profile)` (Workday's Websites section uses `OA.profileWebsites`: the site and GitHub, with https:// added).
- Optional: `afterResumeUploadDelay` (ms to wait for the site's resume parser), `multiStep`, `nextButton()`, `isReviewStep()`, `needsSignIn()` (Workday)
- Optional: `jobUrl()`, the address the job is kept under when the page's own isn't steady (content.js `jobUrl()`: saveJob, artifacts, the pending submit, attach, `oa:detect`'s url). SuccessFactors builds it from the form's hidden company and job number, since its address carries a per-visit session token.
- Optional, for sections: `pickListbox(el, value)` (method "listbox"; with `pickAll: true` it gets every candidate in one call), `setDate(el, value)` (method "date"), and a `container` that's a function of the form root. A file field may carry its own `upload(file)` (`OA.putFile`), for sites whose file input only appears after a button opens a dialog.

To add a site: write the adapter, add it to `manifest.json` (matches + js), add it to `CONTENT_FILES`, and add its host to `isSupportedHost()` in `background.js`.

### Unknown sites (generic adapter)
Design: `docs/superpowers/specs/2026-12-07-generic-sites-design.md`. `generic.js` runs on any site no adapter knows. `OA.generic` is true there, and turns on its extra rules in core.js.
- **Application area** (`findArea`, exposed as `bestArea()`; `formRoot()` returns it): a `<form>` or any box with 3+ fields and a Submit / Next button. The box with the most fields wins (a `<form>` over a `<div>` with as many, else the deepest). A box is out when it holds:
  - a decoy button (`OA.DECOY_BUTTON_RE`: Search, Subscribe, Sign in, ...; an icon-only button counts by its `aria-label` or `title`);
  - a search region (`role="search"` or `type="search"`), unless the box holds a real application beside it (a form's own School search box doesn't knock out the form);
  - a shown password box (a hidden "create an account" part doesn't count).
- No such box: the biggest `<form>` with 3+ shown fields and no decoy (a one-page "apply and create a password" form). Password boxes are never collected on unknown sites, so they never reach the rules or the AI.
- It's cached and reset by a MutationObserver, with a 2s safety net for shadow roots and iframes.
- **Reach:** open shadow roots and same-origin iframes (`OA.openRoots`), ARIA widgets (`OA.ariaFields`: comboboxes, listbox buttons, radio groups, checkboxes, switches; they get the same `OA.isConsentField` check as native fields), and dates (`OA.isoDate` for native inputs, `OA.dateGroups` + `OA.dateParts` for Month / Day / Year groups). Date groups are collected first so their parts aren't collected again.
- **Labels** (generic only, in `OA.labelFor`): a lone "*" or "Required" isn't a label (`OA.isRealLabel`). Then `aria-describedby`, then for a checkbox or switch its own text or the text right after it (`toggleText`: agreement boxes are often written that way, and must hit the consent check), then the text right before the field. A bare "Name" or "Email" gets its section heading (`OA.withSection`: "Emergency contact · Name"), unless the heading is the applicant's own. The area's leading heading is the form's title, not a section, when it's the page's h1, starts with "Apply", or holds the job title (`OA.isTitleHeading`). Fields under another person's section (references, emergency contact, recruiter, hiring manager, "Manager's details") get no rule value, and a name, email, or phone under an education or work section isn't the user's.
- **Confirmation:** `OA.GENERIC_THANKS_RE`, but only when the thank-you text is new since the form was last seen and the form (or its Submit) stays gone for two looks 1s apart. A thank-you dialog counts at once.
- **Review gate:** Autopilot never auto-submits here, whatever `autoSubmit` says (`OA.mayAutoSubmit`). The side panel's two-press Submit still works.
- `goToApplication()` only clicks an "Apply" link or a plain button outside any form, never a form's own submit.
- No `multiStep` and no `nextButton()`: unknown sites are filled one step at a time.

**Benchmark:** `tests/generic_bench.py` opens each page in `tests/fixtures/sites/` at a host no adapter knows, injects the content scripts like "Try it anyway", and mocks the AI with the key's answers. It scores found, labels, filled, wrong, area, submit, confirmed, and that the page didn't send itself, against `floors.json`. A wrong fill is worse than an empty field: every page has `maxWrong: 0`. Fixtures are look-alikes with made-up companies; each header comment names the system and the date its structure was copied. Never commit a real page.

### Fill pipeline (`fillPage` in content.js)
1. Tailor the resume if no tailored PDF exists for this job and the switch for how the fill started is on (`OA.tailorSwitch`): `autoTailor` ("Tailor in Autopilot", on the Autopilot page) for a queue run, a parked queue job, or Autofill pressed in the run's tab (`queueRun`); `tailorOnFill` ("Tailor when I autofill", Settings → Applying; off for new installs, copied from `autoTailor` for older setups by `getSettings`) for the side panel's Autofill, the dashboard's Apply, and the shortcut. The side panel's Tailor button always tailors.
2. Upload files first (resume, cover letter), then wait `afterResumeUploadDelay` because Lever, Ashby, and Workday parse resumes and overwrite fields.
   On adapters with no `afterResumeUploadDelay` that aren't generic (`overlap` in fillPage; today Greenhouse), tailoring runs while sections and rules fill, then files are uploaded (`uploadFiles`). A cover letter to write (`coverLetter()`) runs alongside the AI answers and always waits for tailoring. The upload code is shared, so both orders stay the same otherwise.
3. Fill repeatable sections (`OA.fillSections`): click "Add another" until there's one entry per profile item, then fill each. Fields inside a filled entry (`[data-oa-section]`) are skipped by the rules and the AI.
4. Fill from rules (`OA.ruleValue`, the `RULES` array in core.js). Order matters: sponsorship comes before authorization, and EEO comes before name rules.
   Self-identification (`OA.eeoAnswer`): an EEO field's options are read before its rule (`OA.isEeoField`; a combobox opens once, with `OA.fillCombobox(el, texts => answer)`, since a menu that ignores Escape broke a separate read), and the answer is picked from them: a combined "Race/Ethnicity" list gets "Hispanic or Latino" when Hispanic is Yes (or the profile's race is Hispanic), a two-way Hispanic list gets the matching option, a check-all list gets Hispanic plus the race, and the options decide the question when the label doesn't ("Ethnicity" over races, a long disclaimer naming several categories). Gender aliases (Male/Man, Female/Woman), and Yes/No meaning as a fallback (`OA.eeoPick`). `matchOption` never matches across a "not" ("Hispanic or Latino" isn't "White (Not Hispanic or Latino)") and picks the closest containing option. Its last step, shared words, takes half the words only when the first word is one of them ("Master of Science" finds "Master's Degree", never "Bachelor of Science" or "Electrical" vs "Mechanical Engineering"). A rule's `not` regex marks look-alike questions it must skip (a spouse's veteran status, disability accommodation, transgender and sex-offender questions, current salary, citizenship, birthplace, "state why", preferred location, high school, a previous or maiden name, an alternate phone). A text box that starts with "If" follows up another answer ("If selected 'Other', please specify", "If you have relatives employed here, provide their full name") and never gets a rule value, nor does an employer's or school's place ("Company City", "Education/Qualification Country"), and `value: true` rules (URLs, email, names, school...) never answer a Yes/No choice. The AI never answers a demographic question without a savedAnswer (`DEMOGRAPHIC_RE` in prompts.js). After the rules, fields an answer revealed get one more pass.
   Today's date (`OA.todayFor`, the box's own format) goes into "Today's date", "Date of application", and "Current date"; never a start, birth, education, or certification date. A signature-block date ("Date signed", "Signature date", a bare "Date" in an attestation section or next to a signature) is part of the signature (`OA.isSignatureDate`, a consent field), so it follows `autoConsent`. The AI prompt also says today's date (outside the cached candidate block).
   Consent fields (`OA.isConsentField`) are skipped with `autoConsent` off. With it on they're agreed right here by `OA.consentAnswer` (ticked, the agreeing option, or the name in a signature box) and never go to the AI, whose prompt says never to agree for the user.
5. Send everything left over to `answerQuestions` (AI) with options read from selects, radios, and comboboxes.
   - **Eligibility is never guessed** (work authorization, sponsorship, age, criminal history, background checks, clearance, citizenship: `ELIGIBILITY_RE` in prompts.js). A rule answer the options don't match exactly goes to the AI as `savedAnswer`, so the AI only maps it. `withoutGuessedEligibility` blanks any eligibility answer the AI gave without a savedAnswer. Age comes from Personal info `over18` ("" = not set, left for the user). Authorization and sponsorship answers are for `profile.authCountry` (default United States): a question naming another country (`foreignCountry` in core.js) gets no rule answer, and prompts name that country (`authCountryOf`).
6. Mark required-but-empty fields, keep the result for the side panel (`lastFill`, returned by `oa:detect` so it survives tab switches), watch unanswered questions to learn the user's answers, and report `filled` to the background.
7. Queue mode only: advance Workday steps, or auto-submit if enabled and nothing is missing.

### Dashboard and resume data
- The dashboard (`src/app/app.html`) is the `options_page` and opens on install. Views import storage helpers directly and send AI/tracker/queue work through background messages so the side panel stays in sync.
- The user uploads a resume PDF (Documents). `parseResume` sends it to their provider as a document/file part (`complete({ files })` in llm.js) and returns structured sections; `mergeParsedResume` + `syncDerived` regenerate `profile.resumeText` and the flat autofill fields. Users never write the `##` format; it's internal.
- `documents` in storage holds uploaded PDFs. Nothing is mirrored onto the stored profile any more: a profile's view carries its uploaded resume as `resumePdf` (`resumeDocFor`: the profile's `resumeDocId`, else its own default, else a default no profile owns). Autofill uploads it only with "Upload my own PDF instead" (`ownPdf`), when the name can't be drawn, or for a pasted-only profile; otherwise it uploads the resume built from the profile's entries (see Editor and templates). See Profiles below.
- Jobs are cached for 6 hours in IndexedDB (`readJobsCache` / `writeJobsCache` in jobs.js, database `openapply-jobs`; chrome.storage.local only without IndexedDB, as in node tests), so a rewrite doesn't copy megabytes into every page's `storage.onChanged`. A source that fails keeps its rows from the last cache (rows carry `src`) and the cache retries after 15 minutes. Community lists are ~13 MB each, so only active postings from the last 120 days are kept, slimmed down.
- Posting HTML from ATS APIs is rebuilt through an allowlist in `job-detail.js` (`sanitize`). Keep it that way.
- Streak: a day counts with 5 match views (`activity` in storage) or an application.
- Degree level (jobs.js, no AI): levels 0 no degree (high school), 1 Associate, 2 Bachelor's, 3 Master's, 4 PhD. `userDegreeLevel(profile)` is the highest listed degree, finished or in progress; nothing readable is `null` and nothing is filtered (a high school next to a college degree it can't read is `null` too, not 0). `degreeRequirement(job, text)` gives `{ min, preferred, equivalent }`: a list's `degrees` field wins, else sentences under headings ("preferred", "a plus" don't count; "BS/MS" is the lowest named; "or equivalent experience" accepts anyone; abbreviations like "MS" or "BA" count only next to degree words ("MS in", "BS/MS"), so "50 ms" or "Scrum Master" aren't degrees; a short bullet never starts a section), and "PhD" in the title sets 4. `degreeFits` leaves out jobs above the user's level in Matches (`forYouList`, alerted jobs too), Add best matches (`candidates`, and `scoreJob` re-checks with the fetched posting), job alerts (`newAlertJobs`), and `nextMatch`. Jobs hides them behind "N hidden: require a higher degree" (`splitByDegree`). `quickFit` and job-detail's Education glance read the same requirement. Limit: list rows have no description, so Matches only sees the title and the `degrees` field.

### Editor and templates
Design and plan: `docs/superpowers/specs/2026-12-16-resume-editor-design.md`, `docs/superpowers/plans/2026-12-16-resume-editor.md`.
- **Marks** (`src/lib/marks.js`): `**bold**`, `*italic*`, `__underline__`, `[text](https://...)`, backslash escapes. `parseMarks` -> runs, `toMarks`, `stripMarks` (autofill boxes, `letterBody`, AI inputs), `escapeMarks`, `safeHref` (https and mailto only). Bullets, the summary, other sections' items and letter paragraphs carry marks; skills never do. Text read from resumes and the AI is escaped (`sectionsFromParsed`, `aiPlain` in tailor.js, `literal` in letter.js: a `**pair**` is dropped, other stars stay literal). The one-time migration (`profiles.marksVersion`, `withMarks` in storage.js) escaped existing bullets, turned `ownPdf` on for unrenderable names, and set `builtNoteSeen: false`. Marks never leave as marks: web pages' `getProfile` is `plainView` (bullets, items, summary stripped), AI prompts get `aiText(resumeText)`, and the Career hub's text boxes use `editableBullets` / `bulletsFromEditable` (typed stars stay literal). Text that isn't marks prints literally: `resumeToPdf(text, { marks: false })` for a pasted-only resume, whole-text tailoring, and tailored records without `tailoredMarks` (set by the editor's saves and by tailoring that kept sections).
- **PDF**: pdf.js draws runs (italic, underline, `/Link` annotations) and embeds CMU Serif (`src/fonts/*.ttf`, OFL; `ttf.js` reads and subsets per PDF; `loadBundledFonts` with `chrome.runtime.getURL`).
- **Doc and templates**: `resume-doc.js` (`resumeDoc(view)`, `docToText`, `docFromText`: header, summary, sections of entries or items, honoring `sectionOrder` / `hiddenSections`); `resume-templates.js` (Jake's, Classic, Modern, Compact, Minimal; single column; `look` drives `renderResume` / `resumeDocInfo`, which step the size down to one page unless a size is set). Profile fields (RESUME_OWN in profiles.js): `summary`, `sectionOrder`, `hiddenSections`, `resumeSize`, `resumeFont`, `ownPdf`, `builtNoteSeen`, plus `template` (pinned on the first build by `templateFor`: Classic for a serif upload, else Modern).
- **Built resumes**: `builtResume(view)` in background.js, cached in IndexedDB `openapply-pdfs` (`pdf-store.js`, key `profile:<id>`, by a hash of the doc text, contact, template, font and size). `getResumeFile` order: the job's tailored PDF (not another profile's unedited one), the upload with a note when the name can't be drawn, the upload with `ownPdf`, the built resume, the upload for a pasted-only profile, then a text render. The `builtResume` message (extension pages only) serves Documents.
- **Editor** (`src/app/editor/`): `openEditor({ kind, profileId | url })`, a `<dialog>` with blocks left and the PDF right (500 ms after the last edit; `latestOnly` drops stale renders; a hidden iframe swaps in on load, and `newestFrame` keeps an older frame that loads late from replacing it). `blocks.js` is pure: `profileFnFor(edit)` is the `updateProfile` fn for a profile's resume (option C: entry facts to the shared history, bullet wording to the profile's overrides, order / hide / remove to its picks, "+ entry" picks a history entry or adds one); `applyEdit(doc, edit)` for a job's tailored copy (wording, order and hiding only); `letterParts` / `blockLines` / `templateSwitch` for letters (a template with another shape: rows, projects, lead-ins asks before the AI rewrites). `rich-line.js`: one contenteditable line, marks in and out, `sanitizePaste` (a regex tokenizer, no DOM). Text edits save after 400 ms; undo is snapshots. Kind "tailored" saves `saveArtifacts({ tailoredDoc, tailoredTemplate, tailoredSize })` (hand-edited, never the profile); kind "letter" saves `coverLetter` (text with marks; getCoverLetterFile's `text` and `body` are plain).
- **Entry points**: Career hub (Edit resume, "Upload my own PDF instead", the one-time "Your resume is now built from your profile." note), Documents (built cards with Edit / Preview / Download, uploads under "Uploaded" with Read again, Edit on tailored files), the job page (Edit next to the tailored resume and the cover letter), and the side panel (Edit opens `app.html#edit/tailored/<url>` or `#edit/letter/<url>` in a popup window; `#edit/profile/<id>` too; views/edit.js).

### Tailoring and cover letters
Design and plan: `docs/superpowers/specs/2026-12-06-cv-tailoring-cover-letter-design.md`, `docs/superpowers/plans/2026-12-06-cv-tailoring-cover-letter.md`. `tailor` in background.js has three modes:
- **CV** ("Tailor from my whole history", `settings.tailorFromCv`, on, and the view's `cv`, the whole history, has entries): `tailorFromCvPrompt` ranks every CV entry; `cvResume` builds the resume in that order (header and all CV education first) and measures the layout (`resumeLayoutInfo` in pdf.js) until exactly one page at 10.5pt is full.
- **Structure-locked** (a resume kept as sections): `tailorBulletsPrompt` rewrites only Experience and Projects bullets. `applyBullets` keeps an entry's originals when the bullet count differs, and `lockedResume` puts back the bullets of the entry that grew most until the resume is no longer than it was.
- **Pasted text only**: the old whole-text `tailorResumePrompt`.

Structured and CV tailoring now build a doc (`lockedDoc`, `cvDoc` in tailor.js) drawn in the profile's template and font; artifacts keep `tailoredDoc`, `tailoredTemplate` and `tailoredSize`, so a later template change doesn't redraw it. Older tailored text is read back once as a literal doc (`literalDoc`). Artifacts record `tailoredMode` ("resume" | "cv"), `tailoredCvHash`, and `tailoredProfileId`. `getArtifacts` flags a resume as stale (`tailoredOutdated`) when the mode no longer matches the setting, its CV changed, or the job now uses another profile. `getResumeFile` never attaches a tailored resume made for another profile (unless hand-edited): that profile's own resume goes, with a note, so Re-add resume and Autofill with tailoring off agree. Cover letters mirror it: `coverLetterProfileId` (set when written, and on a hand edit with `coverLetterEdited`), `coverLetterStale` from `getArtifacts`, and `getCoverLetterFile` returns nothing for another profile's unedited letter, so Autofill writes a new one when `autoCoverLetter` is on and Re-add cover letter says why it didn't attach. Letters saved before profiles count as the job's.

Cover letters: `coverLetterPrompt` returns JSON for the body only, and `assembleLetter` adds the header, the salutation, and the sign-off + name. The salutation is an Outreach contact on the job (hiring manager, then recruiter, then team), else a name the AI read in the posting (only if it's really in the text), else "Dear <Company> Hiring Team,". Form text boxes get `letterBody()` (no header).

Templates (`letter-templates.js`; design: `docs/superpowers/specs/2026-12-06-cover-letter-templates-design.md`): each entry has `content` (prompt guide, paragraph count, `bullets` / `rows` (T-format) / `projects` / `leadIns`, default length) and `look` (header: left, centered, split, minimal, or sidebar; font, or null for the resume's; size; leading). To add a template, add an entry: `tests/letters.test.mjs` loops over all of them (one page, truth rule, JSON shape).
- **Options** come from the pop-up (`openLetterDialog`): template, header items from the profile (email, phone, location, LinkedIn, GitHub, website), length, tone (it sets the sign-off: Sincerely, Best, or Thanks), focus (resume entries and skills), and mention (the user's own words, given to the AI as true). The `coverLetter` handler saves template, header, length, and tone as the job's profile's `letter`. Autofill sends no options and uses those. Settings → Cover letters edits the shown profile's defaults (named when there are 2+). `settings.letter` is only a read-only fallback from before profiles.
- **Plain text stays the source**, so hand edits keep the layout. T-format rows are `need | proof` lines under `What you need | What I bring`. A project block is name, link line, text. Lead-ins are `Lead-in: text`. The artifact keeps `coverLetterTemplate`, and `saveArtifacts` redraws an edited letter in it (`letterPdf` in background.js, with the profile's skills for the sidebar).
- A header is found by `hasHeader`: its second line is a contact line, or the next block is the date (so a name-only header works). It's built from the profile's fields (`letterHeader`). A pasted-only resume falls back to `resumeHead`.
- Project links are kept only when they appear in the profile or resume text (`realLink`), never just because the AI wrote one.

The CV is a Documents kind `"cv"`. Reading one (`importCv` in documents.js: `parseResume` with no profile, then `updateBase` + `addToHistory` in profiles.js) adds the entries the shared history doesn't have yet (`matchEntry`), picked by no profile, so reading it again adds nothing. A view's `cv` is the whole history (never stored). The star marks the CV read last. Deleting a CV leaves its entries in the history (the confirm says so) and reads nothing.

Resumes belong to profiles (`profileId`, `isDefault` per profile). With 2+ profiles, Documents asks "Use for <profile>" or "New profile from this resume" (`uploadResume`, then `uploadResumeFor`, shared with the Career hub) and groups resumes by profile; with one profile, uploads work as before.

### Profiles
Design: `docs/superpowers/specs/2026-12-15-profiles-design.md`; plan: `docs/superpowers/plans/2026-12-15-profiles.md`. Code: `src/lib/profiles.js` (pure; tests in `tests/profiles.test.mjs`), storage in `storage.js`.
- **Base vs profiles.** Storage key `profile` is the **base**: shared personal fields (contact, links, address, authorization, sponsorship, EEO, salary, start date, `answers`, `preferences.companies`, `howHeard`, `jobSearchStatus`) and the **shared history** (`education`, `experience`, `projects`, `other`, each entry with a stable `id`; `skills` is every profile's skills). Key `profiles` is `{ active, list }`; each profile has `name`, `picks` (ids per kind, in resume order), `bullets` (per-entry wording overrides), `skills`, `preferences` (roles, jobTypes, categories, locations, remote), `resumeDocId`, `letter`, `template`, `notes` (the AI notes, `extraContext` in the view), and `resumeSnapshot`.
- **Views and the lens.** `profileView(base, profile)` builds the object every reader used before: picked entries in pick order with the profile's bullets, its skills, preferences (plus the base's companies), `extraContext`, resume (`resumePdf`), `resumeText`, `profileId`, `profileName`, `resumeMismatch`, and `cv` (the whole history). Flat facts (`school`, `degree`, `major`, `gpa`, `gradMonth`, `gradYear`, `currentCompany`, `currentTitle`) come from the **whole history** (a blank education end counts as under way), so hiding a job never blanks Current employer. Edits go through the lens: `updateProfile(fn, { profileId })` gives `fn` the latest view and `applyViewEdit` sends facts to the base and the rest to the profile; entries keep their ids (`keepSectionIds`), an unknown id is dropped, and an edit for a deleted profile is refused. Both keys are written under the one `withLock("profile")`.
- **Which profile a job uses** (`resolveProfileId` in background.js): a profileId an OpenApply page names (a queue row's, for `matchScore`), then the Autopilot item's `profileId` when the tab is the queue tab or the item's parked tab, then the job's own choice (`artifacts.profileId`), then `profileForJob` (the first profile whose role is a whole word in the title, else the best relevance, ties to active), then `profiles.active`. `saveJob` and `matchScore` carry the list row's type, category, and locations (`fitInputs`), so the job page's best fit and the background's agree. The first tailor, fill, score, letter, or AI answers saves the result as `artifacts.profileId` (`keepJobProfile`), so Tailor then Autofill can't land on different profiles; a saved choice for a deleted profile falls back to best fit. `getProfile` from a content script resolves by the `url` it sends (`jobUrl()`, the address getArtifacts, tailor, and getResumeFile use) when that's https on the page's own origin, else by its page; OpenApply's pages pass `profileId`, or a url (and the side panel its `tabId`), else get the active view. Facts learned (`learnAnswer`) go to the base.
- **Where the choice shows (2+ profiles only; one profile shows no new UI):** Matches and Jobs search with every profile's preferences (`prefsList`) and tag each job with its best fit; Matches has a profile filter. The job page's "Profile: <name>" picker and the side panel's switcher (in the job card) call `setJobProfile`; from the run's or a parked tab that also sets the queue item's `profileId` + `profileSet`. Autopilot's Start asks "Best fit for each job" or a profile (the click on the pick is the gesture that opens the run's tab and panel); Start saves its choice on every pending item except one set by hand (`profileSet`, via the row's Change profile, `queueSetProfile`); `queueSet` keeps an item's existing profileId; Add best matches tags its picks. The tracker records and filters by `profileId`. The Career hub has a switcher (Rename, Delete, New profile), "Shared by all profiles" on shared cards, and per section the picks plus "Not on this profile" (Add to this profile, Delete everywhere); that list also shows with one profile when it isn't empty. Reorder is up/down buttons.
- **Resumes.** Documents' resumes carry `profileId`; with 2+ profiles an upload asks "Use for <profile>" or "New profile from this resume" and resumes are grouped by profile. A resume with no `profileId` is the default for any profile without its own. With one profile all resumes are one group (one star) and uploads aren't tagged. Reading a resume into a profile (`mergeResumeIntoHistory`): the resume's facts win, picks become its entries; with one profile, picked entries it dropped are deleted (the old replace), with more they stay unpicked. A CV merges into the history unpicked.
- **Degree level** always reads the history (`historyDegreeLevel`), never a profile. `cvHash` ignores entry ids, so CV-mode tailored resumes didn't go stale when the migration gave entries ids.
- **Migration** (`ensureProfiles`, first read after the update, inside the lock and checked again): entries get ids, one "My profile" picks everything in order and takes `skills`, `preferences` (minus companies), `extraContext` as `notes`, the default resume, and `settings.letter`; `profile.cv` entries join the history unpicked; the base loses `skills`, `preferences` (except companies), `extraContext`, `resumePdf`, and `cv`. No downgrade. Before it has run, `getSettings` turns `tailorFromCv` off (and saves that) for a setup with no CV (no `profile.cv` entries, no CV document): it used to do nothing without a CV, and the whole history would otherwise switch everyone to that mode (`cvSettingOff`).
- **Export / import** (Settings -> Data): `exportData()` is `{ version: 3, profile: base, profiles, tracker, documents }`, never settings (API keys) or the vault. `importData()` writes documents first, then both keys for a version 3 file; an older file's flat profile is migrated and replaces the profiles there are (so the view shows its entries), and a first-version file's `resumePdf` becomes the default resume.

### Per-job artifacts
`pruneJobArtifacts` (storage.js, run on install and startup) deletes a record after 45 days without a change unless its job is tracked or queued. These are keyed by `jobKey(url)`: **one job, one key**, whichever of its addresses the page is at, since the record, the fit score, and the tracker row all go by it (a page moving from posting to form to the next step used to count as a new job: a new AI fit score, a re-tailor, and another tracker row).
- Where the address shows the posting's own id (`postingId` in tracker.js), the key is built from it on the site's bare domain (`idKey`): `greenhouse.io/jobs/<id>` (boards., job-boards., embeds, `gh_jid=` on the company's page), `lever.co/<uuid>` (any case), `ashbyhq.com/<uuid>` (plus `ashby_jid=` embeds), `myworkdayjobs.com/<tenant>/<req>` (`/job/<place>/` and `/details/` links), `smartrecruiters.com/<posting id>`, `workable.com/j/<code>`, `<host>/jobs/<id>` (iCIMS), `<host>/hcmUI/CandidateExperience/job/<id>` (Oracle: `/job/` or `/requisitions/preview/`, any language), `www.google.com/about/careers/applications/jobs/results/<id>` (Google, any slug; its form gets the posting's address from the adapter, like SmartRecruiters). A key read back as an address ("https://" + key) gives the same key, and records keep `pageUrl` (the first real address saved), which Documents opens.
- SmartRecruiters' form shows only its publication uuid: the posting page notes which form its Apply link opens (tab sessionStorage `oa-sr-posting:<uuid>`), and the adapter's `jobUrl()` gives the posting's address on the form. A form opened directly is keyed `smartrecruiters.com/publication/<uuid>` (its `/screening` step too).
- Otherwise the address: the query is dropped except job-id params (`JOB_PARAMS`, incl. `job` and `id`; without them every job on a Taleo or `?id=` page shared one record), plus the hash and any trailing `/apply...` or `/application...`; `job-boards.` becomes `boards.` and Workday's `/en-US/` is dropped. Amazon, Microsoft, and SuccessFactors keep their own keys.
- Older keys (`pathJobKey`: the address key before posting ids; `legacyJobKey`: before hosts were merged) are still read, merged (`mergeJobRecords`: newest fields win, older ones fill gaps), and removed on the next save. On install and startup `tidyJobRecords` in background.js runs `migrateJobKeys` (records of one job under several old keys become one) and `mergeTrackerDuplicates` (`mergeDuplicateApps` in tracker.js: the row that got furthest leads by `REACH`, Archived never; it keeps its status, history spine, and AI checks, so Undo still works; contacts and notes are joined), then prunes. Import merges an older export's rows the same way. Scraped `job` info merges field by field (`mergeJobInfo`: the longest description, the API's over a page's). Job alerts count a job seen under its `pathJobKey` as seen. Tests: `tests/identity.test.mjs`. Records hold the tailored resume text and PDF, cover letter, match score, and scraped job info. The job description is captured on the posting page and reused on the form page. `saveJob` only fills empty fields, except for Workday and SmartRecruiters: `atsPosting()` in background.js fetches the posting from Workday's public CXS endpoint (`fetchWorkdayPosting` in jobs.js, `/apply...` stripped) once per job (`job.fromApi`, 5s timeout), and its title, company, and description replace the page's. The company comes from `hiringOrganization.name`, the legal entity, cleaned up by `workdayCompany` ("T-Mobile USA, Inc." becomes "T-Mobile"). It's used only when it matches the tenant id; a subsidiary like "IL00 Mellanox Technologies, Ltd." on NVIDIA's site doesn't. `repairSavedJob` then fixes the title and company on an existing tracker row and queue item (never adds one). The apply steps have no description, and their `h1` is the careers banner, so the adapter leaves the title empty there. SmartRecruiters' form page (`/oneclick-ui/company/<Company>/publication/<uuid>`) has no description or company name either, so `fetchSmartRecruitersPosting` reads its public API (`api.smartrecruiters.com/v1/companies/<Company>/postings/<id or uuid>`, which allows cross-site reads), with the same `workdayCompany` clean-up ("Veolia Environnement SA" becomes "Veolia Environnement"). Auto-tailor is skipped when there's no description.
- Tailored resumes record `tailoredBody` (`resumeBodyHash`: the resume from the first `##` on). Only a body change makes them stale. A changed name or contact line is swapped in by `getArtifacts` with a new PDF and no AI call (not for hand-edited ones).

### Queue
The queue lives in `chrome.storage.local.queue`. Start (dashboard Autopilot page or the side panel's Autopilot tab) goes through `startAutopilot`: the click makes the run's tab and opens its side panel (Chrome only allows that during the click), then `queueStart { tabId }` runs the first job there (`alreadyRunning` if a run is going; the new tab is closed). The panel shows its Autopilot tab once per run when its tab is the queue's, and the queue tab's panel isn't closed when a job leaves the job sites (`isRunningQueueTab`). Tabs made later (move on, a closed queue tab) can't get a panel by themselves. Without a tabId, `advanceQueue()` creates the tab at `about:blank`, **saves `tabId` before navigating** (this fixed a race), then navigates. Content scripts call `contentReady`, and the background replies `autoRun: true` if the tab is the queue tab **and the page is the queued job's** (`claimPage`). A run's tab (or a tab left open for the user) never fills, steps, or submits another job opened in it: each item keeps `pages` (job keys it has been on, its link first), and a page with another key counts only inside `openUntil`, a window the run opens for its own moves (60s after advanceQueue opens the link, `queueExpect` before Apply in autoRun, `queueRun { click: true }` before each Next / Submit in `OA.clickInRun`, and `queueExpect { sign: true }` for up to 30 minutes in waitForSignIn); once such a page is taken the window shrinks to 15s per hop. A page off the job gets `item.strayed` and a note. `queueRun`, `filled`, `submitted`, `autoRunError`, `queuePark`, `queueNote`, and `queueHold` resolve their item through `runItem` (the current or parked item, only on its pages), so a submit for another job there is tracked but doesn't apply or advance the queued one. Submit detection uses a `sessionStorage` flag plus `isConfirmation()` (`OA.saysThanks()`, the whole page text) polled for 3 minutes, both on the same page and on the next page load (Workday draws its pages after they load, so a single check there saw an empty page). A confirmation only counts once the adapter's submit button is gone, or `confirmationUrl()` says so, or a visible dialog says thanks or "Congratulations" (`OA.dialogSaysThanks`, Workday's pop-up over the review page). Workday also counts landing on `/userHome` right after a Submit in that tab. The background also keeps the pending submit per tab (`submitPending`), so a redirect to a thank-you URL on a site without the content script still counts (`watchSubmitRedirect`, `isThanksUrl`: whole path parts like `/thank-you` or query flags like `?submitted=true`, never a word inside `/customer-success`). That note lasts 3 minutes and ends early when the tab moves to a different host without a thank-you URL. Then `submitted` moves the queue forward and returns `celebrate`, the pop-up's data. The pop-up closes the tab after 4s (`closeSubmittedTab`; the last tab in a window shows the tracker instead). In a queue run it never closes the tab: the queue reuses it for the next job. A job waiting on the user (Workday sign-in) stays `running` with an `item.note` (`queueNote`), shown in Autopilot and the side panel. `filled` with `continuing: true` (the run is stepping on by itself) keeps it `running` too, so a page load between steps resumes; otherwise it goes to `review`. Only required fields left empty stop a run (AI or cover letter failures are listed but don't). In a queue tab, the side panel's Continue (`queueRun`) resumes the run with `auto: true`. **Pause** (`queueStop`) sets `paused: true` and keeps the job, its status, and its tab; **Resume** (`queueResume`) sends that tab `oa:resume`, which fills on in place (no reload, the user's edits kept). A closed tab puts the job back in line; a tab off the form keeps the pause with an error. Pause also sends the tab `oa:pause`: `OA.stopRun` stops a fill under way at its next checkpoint (between skills in `addPromptValues`, between section entries, and between fillPage's stages); a new fill or Resume clears it. Start never restarts a paused run, Skip while paused moves on, and a fill that was mid-way never steps or submits once paused (`OA.clickInRun` checks `queueRun` right before each Next and Submit click). Resume refuses when the tab now shows another job (`pausedUrl`, `sameJob`), and a submit made by hand while paused counts and the run goes on. The side panel's Autopilot tab leads with a "Now" card (job, fit score, needs-you items that `oa:reveal` their field, one main button: Continue, Submit, Resume, or Open tab); status words come from `src/lib/queue-labels.js` (`statusLabel`), scores from `queueScores`. Any queue row not applied and not current is a button (`goToJob` in sidepanel.js): `queueGoTo` makes it the current job in the run's tab (the job that was current goes back to pending, after a confirm if it was paused or waiting); with no run going it starts one there via `startAutopilot(send, { startAt })`; a parked row goes to its tab. **Move on when a job needs me** (`settings.queueMoveOn`, off by default): a job left with required fields empty (`filled`), an error (`autoRunError`), or a sign-in still waiting after 45s (`queuePark` from content.js) is parked: `item.parked = { tabId }`, the queue's `tabId` is cleared, and `advanceQueue` opens the next job in a new tab. A parked tab never steps or submits by itself (`parkedTab` in content.js; `contentReady` answers `"apply"` for it), and `filled` / `submitted` / `autoRunError` from it update its own item (`parkedItem`). Autopilot shows "Left open for you" with Open tab (`queueFocus`; a closed tab puts the job back to pending). **Add best matches** (`src/lib/autopick.js` + the Autopilot view): your matches by relevance, the top `poolSize(n)` scored (a saved AI score, else `quickFit` on the fetched posting), the best n at or above the chosen fit, checked by the user before they're queued. On a sign-in page OpenApply signs in or creates the account (see Job-site accounts below); otherwise it waits for the user. **Already applied:** `appliedMatcher` (tracker.js: a tracker entry at Applied or later, or with `appliedAt`, matched by `postingId`, the posting's own id on its site (Workday tenant + req id, Greenhouse job number incl. `token=` and `gh_jid=`, Lever/Ashby uuid, iCIMS, Workable, SmartRecruiters), else by `jobKey`, or by company + title, since the same posting shows up under other links. The name match is skipped when both links carry different posting ids (big employers reuse titles), and a banner title like "CAREERS AT ..." is never a name) keeps those jobs out of the queue (`queueSet` counts them as `alreadyApplied`; `dropApplied` takes them out on `queueStart`, before each next job, and via `queuePrune` when the Autopilot page opens), and out of Jobs, Matches, and Add best matches.

### Side panel, Apply, and the shortcut
- The side panel is per tab, not window-wide: `setupPanels()` in background.js turns off the global panel and gives every tab its own (`sidepanel.html?tabId=N`; the panel reads `tabId` and stays on that tab, falling back to the active tab without it, as e2e loads it). Switching tabs hides it; leaving a supported site in the same tab closes it. On unsupported sites, once OpenApply may run on that site ("Allow on all sites"), a page that `looksLikeJob(url)` (jobs.js: host or path only; never the title, which put Gmail job emails and "jobs - Google Search" in, nor the query) is injected and detected by itself; other pages say "not available here" with "Try it on this page anyway" (or "Allow on all sites" before the permission).
- Supported job pages get a green dot badge on the toolbar icon (`jobBadge`); the queue's "!" takes its place while up.
- Dashboard **Apply** (`apply()` in job-detail.js) creates the tab at `about:blank`, opens its panel in the `tabs.create` callback (Chrome only allows `sidePanel.open` during the click, so nothing may be awaited before it), then `applyTab` marks the tab in `chrome.storage.session` and navigates. `contentReady` answers `autoRun: "apply"` for marked tabs: the content script goes to the form and fills with `auto: false`, so it **never** steps or submits (only queue runs may). The mark clears on `filled`, `autoRunError`, leaving the site, or after 30 minutes. The `autofill` command (Alt+Shift+F) uses the same mark.
- Tailor / Cover letter in the side panel then send `oa:attach` to put the new file into the form's upload box (replacing what's there). On sites with `afterResumeUploadDelay` the status line warns that the site may re-read the resume.
- Re-add resume / Re-add cover letter (on the form, when the job has that file) send the same `oa:attach` again, for a site's parser that wiped the box. With 2+ profiles the job card has a profile switcher (`drawProfilePick`): `setJobProfile` saves it on the job, and in the run's tab (or a parked job's) on the queue item too, since that comes first there. The panel sends its `tabId` with the job's url on `getProfile`, `getArtifacts`, `tailor`, `matchScore`, `coverLetter`, and `saveArtifacts`, so it resolves the same profile as the page's fill.

### Job-site accounts
Workday asks for an account per employer. On a sign-in page, `handleAccount` in content.js (the adapter's `accountForm()`: mode "signin" or "create", Workday automation ids, then labels and button text; a button's own `click_filter` overlay takes its click):
- **A saved password for this site:** sign in with it, once per page load (`accountTried`; a wrong password retried can lock the account).
- **None saved:** open Create Account and fill the profile's email.
  - The password comes from `vaultCreate`: generated and **saved (encrypted) before it's typed anywhere**. If saving fails, no account is made.
  - It's offered to Chrome's password manager with `navigator.credentials.store(new PasswordCredential(...))`. That's feature-detected and never awaited; a headless run can't show Chrome's prompt, so check it by hand once.
  - The terms box follows `autoConsent`.
  - Create Account is pressed only in an Autopilot run with nothing left to agree to. The side panel's Autofill fills the account form and stops. The dashboard's Apply and the shortcut never touch it (`waitForSignIn` runs `handleAccount` only in "queue" mode).

Background checks the sender:
- `vaultCreate` and `vaultFind` serve only the content script's own site (`contentUrl(sender)`, https only).
- `vaultList`, `vaultReveal` and `vaultDelete` only answer OpenApply's own pages (`extensionPageOnly`).
- `vaultList` never returns passwords.

The Career hub's Passwords tab (`#profile/passwords`, `passwordsSection`) lists them for a long list: the tracked company name for each site, search, sort, 50 rows at a time, and Show (20s), Copy, Delete per row.

Rules:
- Passwords are never exported, and Import can't write them.
- They're never sent to the AI.
- The encryption keeps them out of exports and storage dumps, not away from someone using the browser profile; `docs/privacy.html` says exactly that.
- `*.myworkdaysite.com` is one host for every employer: `siteKey` adds the tenant from the path.

### Job alerts
On by default (`settings.jobAlerts`, Settings → Behavior). Design: `docs/superpowers/specs/2026-12-10-job-alerts-design.md`.
- A `jobAlerts` alarm every 6 hours (always created on install and startup, with a catch-up check when the last one is over 6 hours old) runs `checkJobAlerts()` in background.js. It calls the same `loadJobs` the dashboard uses, so they share the IndexedDB cache.
- **What alerts** (`newAlertJobs` in alerts.js): new jobs (by `seenKey`: `jobKey(url)`, since the same posting changes id when a list starts carrying a followed company's job), not applied (`appliedMatcher`), not hidden, after `groupOpenings`. That's any job from a followed company (`source: "followed"`, or a list's job whose company name is a followed one), plus jobs whose title matches one of `preferences.roles` as a whole word and pass `matchesPrefs`. With no roles set, only followed companies alert. The relevance score alone is never the bar (with no preferences it rates nearly everything ~70).
- **Seen list:** `{ keys, srcs }`, kept in the jobs IndexedDB (`readAlertsSeen` / `writeAlertsSeen` in jobs.js), not in chrome.storage.local: up to 20,000 keys would go to every page's `storage.onChanged`. Empty `keys` makes the next check silent; it only remembers what's there. That's the first check after install, or after alerts were off (a check with alerts off clears it).
- **New sources are silent:** `srcs` is the sources the last check had (a row's `src`, plus the list's link from `feedUrls`). Jobs from a source that's new (a company just followed, a list turned on, a list whose link moved) are remembered, not alerted, so following a company never alerts its whole board.
- **Failed checks:** an offline check, or one where every source failed and the old cache came back (`fetchedAt` before the check began and an error per source), changes nothing. One failing source doesn't stop the check.
- **One check at a time:** a module-level promise makes overlapping calls share one check.
- **The notification:** one per check, id `jobAlerts` (`alertText`), with buttons See jobs (opens or focuses `#matches`) and Turn off (sets `jobAlerts: false` and clears `seen`).
- **New in Matches:** alerted ids go to `jobAlerts.fresh`. Matches reads them once per visit, puts them first with a "New" tag (`forYouList`; they skip the job type / category filters, so a followed company's alert always leads to its job), and clears the stored list once For you has drawn.

### No-key AI (Chrome's built-in model)
Design: `docs/superpowers/specs/2026-12-11-no-key-ai-design.md`.

**Backend choice.** Without a key for the chosen provider, `complete()` (llm.js) uses Chrome's built-in model, Gemini Nano via the Prompt API's `LanguageModel` (`localai.js`).
- `aiBackend(settings)` returns "key", "chrome" (no key and `availability()` is "available"), or null (today's "No API key set" error). A keyed call never touches `LanguageModel`.
- The background service worker calls it directly: `LanguageModel` is defined there (spike, Chromium 159). Chrome's docs say "not in Web Workers", so an offscreen document is the fallback if a real Chrome differs.
- One session per call, destroyed after. The system prompt goes in as `initialPrompts`, and JSON calls pass `responseConstraint: { type: "object" }`.
- `measureContextUsage` past the room left fails with `TOO_LONG`.
- `webSearch` and `files` fail with "needs an API key".

**The download** needs a click on a page (Chrome's rule): Settings → AI provider shows `localAiBox` (local-ai-ui.js) when there's no key, with Turn on and download progress. Pages record the state as `aiLocal` in chrome.storage.local (`getAiLocal` / `setAiLocal`); the dashboard and the side panel read it to treat "available" like a key (import gates, the setup warning, the `local-ai` reminder, the setup checklist).

**Labeling.** Results record `madeBy: "chrome"`:
- `tailoredMadeBy` and `coverLetterMadeBy` on artifacts;
- `match.madeBy`, which is redone once a key exists;
- outreach drafts;
- `answerQuestions`' reply.

Views show `localNote()`: "Made with Chrome's built-in AI, which is less accurate than an API key." plus Add a key.

**Owner's rules:**
- Automatic AI stays key-only. Web pages' `getSettings` carries `hasKey` (never the key), and autofill's auto-tailor needs it. `autoFitScore`'s gates check the key.
- Autopilot never auto-submits a job whose answers came from the built-in model. `OA.markLocalAI(job)` sets a flag in the tab's sessionStorage, which outlives a multi-step form's steps. `localHold` in fillPage adds "Check the AI answers: made without an API key" and skips the Submit click.
- Inbox check's job moves stay key-only.

**Resume import without a key:** `pdftext.js` reads the PDF's text, then `parseResumeTextPrompt` runs on the built-in model.
- `pdfText` handles FlateDecode and object streams, Tj/TJ/'/", and ToUnicode bfchar/bfrange, with WinAnsi otherwise.
- Fewer than 200 letters gives `UNREADABLE`.
- A resume too long for the model is sorted in parts (`resumeParts`, then `mergeParsedParts`).

e2e fakes `LanguageModel` in the service worker: a no-key queue run with auto-submit on answers the question, stops for review, doesn't tailor, and the panel shows the note.

**Not verified yet:** a real download and prompt on a real Chrome. Check by hand once.

### Inbox check
Opt-in (Settings -> Inbox check, `settings.inboxCheck`). It reads Gmail through the browser's own login: `fetch` with `credentials: "include"` from the service worker to `mail.google.com/mail/u/N/feed/atom` (unread list) and, only for entries matched to a tracked company, the print view (`?ui=2&view=pt&th=ID`). It needs the optional host permission `https://mail.google.com/*`; `checkInbox()` in `background.js` verifies it before every run (no permission means `lastCheck` says "Allow Gmail access in Settings."). An hourly `inboxCheck` alarm runs it, with a catch-up on startup. Home and Tracker have a **Check email** button (`checkEmailButton` in ui.js) that runs it now (`inboxCheckNow`) and toasts what it found. With Inbox check off, the button goes to `#profile/settings/inbox` instead, since the Gmail permission can only be granted from Settings' toggle. Only matched emails reach the AI: an ATS sender plus the company name, or a sender on the company's domain plus a hiring signal in the subject, snippet, or sender address (`hasHiringSignal`). The print view must name the entry's subject or sender (else it's a sign-in page and is skipped); the newest 4000 chars plus the feed snippet go via `inboxReplyPrompt` (fast model; the email is untrusted data). The AI must name the job's exact url. The move is decided again on the fresh entry inside the tracker lock (`applyTrackerChange`). Network/HTTP AI errors leave the email unprocessed for the next check; a bad answer marks it processed. Moves are only forward or to Rejected, only on `confidence: "high"`, never from Accepted, Archived, or Rejected. Each move adds an `aiChecks` entry and an `ai: true` history entry; `inboxUndo` pops it and marks that history entry `undone: true`, which `jobPath` skips. These Gmail endpoints are unofficial and for personal accounts, so every failure is soft (a `lastCheck` message, never a crash). Read-only: nothing is written to Gmail and no email bodies are stored. Gmail uses Trusted Types, so never parse its HTML with `DOMParser` or `innerHTML`. e2e loads a temp copy of the extension with the permission in `host_permissions`, since a headless run can't click the grant.

### Outreach
Design and plan: `docs/superpowers/specs/2026-12-05-outreach-design.md`, `docs/superpowers/plans/2026-12-05-outreach.md`.

**Data.** People live on the job's tracker entry as `app.contacts`. Each has a source URL (required), an email or a guess (`emailGuessed`), a draft, a status (Found -> Emailed -> Followed up -> Replied, or No reply), and a history. Handlers `outreachFind` / `outreachAdd` / `outreachDraft` / `outreachUpdate` change them only through `applyTrackerChange` patching `contacts`, so the job's stage and `aiChecks` are never touched. Finding people for an untracked job saves it as Saved.

**Search.** `complete({ webSearch: true })` (llm.js) uses each provider's own search tool:
- Anthropic `web_search_20250305` (a `pause_turn` answer is continued);
- OpenAI Responses API `web_search`;
- Gemini `google_search` (no JSON mode).

Prompts (`findPeoplePrompt`, `lookupPersonPrompt`, `outreachEmailPrompt`) include `TRUTH_RULE`, and a person without a source is dropped (`mergeFound`). LinkedIn URLs may be sources when the provider's search returns them or the user pastes one, but OpenApply never fetches linkedin.com.

**Sending.** Nothing is sent by OpenApply. Compose in Gmail opens `mail.google.com/mail/u/N/?view=cm` and the user presses Mark as emailed.

**Timing.**
- A follow-up is due 7 days after Emailed (shown in the tab, plus a weekly Home reminder `outreach-follow-up:<week>`).
- No reply comes 7 days after Followed up, settled when the tab loads.
- The Inbox check marks a contact Replied by plain sender-address match. It needs no AI and runs without a key. It's recorded with `ai: true`, undone via `outreachUpdate` `undoReply`, and the email still goes on to the job-move AI step.

### Walkthrough and reminders
State lives in `chrome.storage.local.guide` (`getGuide`/`updateGuide`, own lock): `tour` (null -> "new" -> "active" -> "done"), `step`, `replay`, `dismissed` (reminder id -> time), `used` (tailor, coverLetter, autopilot), `keyError`.
- First dashboard load decides `tour`: anyone with a key, a document, or a tracker entry (`isExperienced`) is "done" and never sees it. New users get a welcome (Show me around / Skip), then five steps (key, resume, profile, prefs, matches). Each step routes to its page and points at an element marked `data-tour="..."`; `auto` steps move on once done. The resume step waits for the import to finish. Settings → Data has "Replay the tour".
- The tour ends with "open a job and click Apply"; the side panel takes over with `panelTip()` (in the page flow, never over the form): click Autofill, then what green/purple/yellow mean, then one-time tips. No tips during a queue run, and the copy never claims OpenApply can't submit (Autopilot can when `autoSubmit` is on).
- After the tour: `reminders()` (problems, follow-ups grouped weekly, streak after 5pm, features not tried). Home lists the top 3 under "Up next"; other pages show one in the corner. Ids with a day/week suffix come back later; dismissing hides an id for good.
- background.js notes `used` flags and AI key refusals (`noteForGuide` in the message router; cleared by the next AI call that works).
- e2e hides the corner card (`#e2e-no-nudge` style) because it can sit over buttons other tests click; the walkthrough section removes the style and tests it.

### Store listing and privacy policy
- `docs/` is the GitHub Pages site: `index.html` (landing), `privacy.html` (the policy the store links), `site.css`, `logo.svg` (a copy of `src/icons/logo.svg`, test-checked), `_config.yml` (keeps `docs/superpowers/` off the site).
- **Update `docs/privacy.html` whenever data handling changes** (a new request, a new provider, new stored data). `tests/store.test.mjs` pins the parts that drift (Inbox check's `TEXT_CAP`, the `showLogos` default).
- `store/listing.md`: listing text and one justification per permission. A test fails if a manifest permission has no `### <permission>` entry, or if the short description and `manifest.json`'s `description` differ (max 132 characters).
- `store/zip.mjs` + `store/package.mjs`: dependency-free zip of `manifest.json`, `LICENSE`, and `src/` only.
- `store/make_assets.py`: screenshots and promo tile from `store/demo-greenhouse.html` (made-up "Northwind Labs") and a made-up profile (Jordan Rivera). Never use real names there.
- No competitor names in the listing, the pages, or the manifest.

### Storage writes
Settings and the profile are saved by OpenApply's own pages through `storage.js`, never by message (there's no `saveSettings` / `saveProfile` handler). `getSettings` gives a web page's content script the settings without `keys`.

**Messages from web pages:** the router only answers content scripts for the types in `CONTENT_MESSAGES` (background.js); everything else needs an extension page. A new `OA.send` type in a content script must be added there (a test checks). `getProfile` gives web pages the profile without `resumePdf`, `cv`, and `answers`.

Read-modify-write goes through `withLock` in `storage.js` (the Web Locks API, shared by the service worker and every extension page). Use `updateProfile(fn)` and `updateQueue(fn)` instead of reading, changing, and saving the whole object: a page's copy can be older than an answer the background just learned. `advanceQueue()` takes the queue lock itself, so call it after a handler's `updateQueue` finishes, never inside one.

## Commands

```bash
npm test                                   # unit tests (node --test tests/*.test.mjs)
python3 tests/e2e.py                       # e2e; needs `pip install playwright` + chromium
python3 tests/generic_bench.py             # unknown-site benchmark; --only PAGE for one page, --update-floors to raise floors.json
                                           # (floors only go up, maxWrong only down). On Windows run `python`, not `python3`
python3 tests/menu_race.py                # every adapter: two dropdowns in a row whose menus close slowly; each answer lands in its own dropdown
python3 tests/render_icons.py              # regenerate src/icons/icon{16,48,128}.png and store/assets/icon-store-128.png from src/icons/logo.svg
npm run package                            # dist/open-apply-<version>.zip for the Chrome Web Store (refuses while docs/privacy.html says CONTACT_EMAIL)
python3 store/make_assets.py               # store screenshots + promo tile (made-up profile, reuses the e2e mock server)
```
To load it manually: open `chrome://extensions`, turn on Developer mode, use Load unpacked on the repo root, and reload after edits.

### e2e gotchas (learned the hard way)
- Extensions need `channel="chromium"` in `launch_persistent_context`.
- Mock pages are served by a local **threaded** HTTPS server, with `--host-resolver-rules` mapping the real ATS hostnames so manifest matches fire. Playwright `route()` doesn't reliably intercept tabs created by the extension. A single-threaded server deadlocks on keep-alive TLS.
- Pass `--no-proxy-server` and strip proxy env vars, or the mapped hosts fail with `ERR_TUNNEL_CONNECTION_FAILED`.
- **Never `time.sleep()` in the sync Playwright API while routes are active.** It blocks route handlers (the Anthropic mock), so use `page.wait_for_timeout()`.
- `window.*` from `page.evaluate` is the main world, not the content script's isolated world. Check DOM effects instead (e.g. the `oa-filled` outlines).

## Known gaps / next steps (priority order)

1. **Live-site testing.** Try real Greenhouse (both `boards.` and `job-boards.`, plus embedded iframes on company sites), Lever, Ashby, and Workday postings. Expect selector fixes, especially:
   - Greenhouse new boards use react-select comboboxes (location, school, degree). Checked live on a real Greenhouse form (Scale AI, Dec 2026):
     - The menu opens only on a full pointer press (`OA.press`), not a lone mousedown.
     - Options are read from that dropdown's own menu (`visibleOptions(input)`). The phone field keeps ~245 hidden country options on the page.
     - The aria-hidden "required" stand-in input next to each dropdown is skipped.
     - Text typed into a react-select is not a value; only the picked `single-value` is.
   - Ashby's class names are hashed (`_yesno_abc12`), so the adapter matches `[class*='yesno' i]`. Checked live on a real Ashby form (Netic, Dec 2026): the yes/no match works. Ashby also has stable `ashby-application-form-*` classes. The form is `.ashby-application-form-container`. Ashby's own "Autofill from resume" box (`ashby-application-form-autofill-pane`) sits above it and must be skipped. Checkbox groups name each box after its own option, so they're grouped by their fieldset (`choiceGroup` in core.js).
   - Workday's `data-automation-id` selectors and the step flow are the most fragile.
   - SmartRecruiters (`adapters/smartrecruiters.js`), checked live on a real form (Veolia, Dec 2026):
     - Every field sits in a web component's shadow root, several deep: the City search box, its listbox,
       and each option are in three different ones, and an option's words come through a `<slot>`.
       `visibleOptions` looks the listbox up outward from the box and reads options from their component.
     - Its Easy Apply box reads a resume and fills the form, Experience and Education entries included,
       so the resume goes there first, then `afterResumeUploadDelay`, then the Resume box gets the file
       again if the site redrew it empty (content.js, after the wait).
     - Its City box lists every town of a name ("Berkeley, MO, US" first), so `cityWithState` searches
       "City, ST".
     - Step 2 (`/screening`, "Preliminary questions"): each question's `<label>` only shows "*"; the
       question is a `<span>` the site puts in the component, so `labelFor` falls back to `OA.hostText`
       for a field in a shadow root whose label is only "*". Yes/No answers are `spl-radio` (role=radio)
       slotted into the group's fieldset; the adapter adds `OA.ariaFields`, and `ariaRadioGroup` reads
       slotted radios. Its EEO dropdowns' "labels" are whole disclaimers naming several categories, so
       `ruleValue` gives no profile answer to a long label matching more than one EEO rule (the AI reads it
       with the options).
     - `multiStep`: `nextButton()` / `submitButton()` are the footer's spl-button components (the real
       `<button>` is in their shadow root; the site's click handler is on the component). Next moves to
       `/screening` with no page load; `isReviewStep()` is "no Next button". Not yet seen live: the
       confirmation page.
     - Easy Apply is skipped once the form has Experience or Education entries: reading the resume
       again would redo or duplicate them.
   - Oracle Recruiting Cloud (`adapters/oracle.js`, `*.oraclecloud.com/hcmUI/CandidateExperience/*`), checked
     live on a real form (Texas Instruments, Dec 2026); 64 employers in the job lists use it:
     - Apply -> `/apply/email` (email, a hidden `honey-pot` box, the terms box, NEXT; no code for a new
       email) -> `/apply/section/1`, one page with every section and one Submit. `multiStep`: NEXT is the
       email page's `nextButton()`. Plain HTML, no shadow roots.
     - Job details: the form has no description, and Oracle's public job endpoint
       (`/hcmRestApi/resources/latest/recruitingCEJobRequisitionDetails`) has no CORS headers, so the
       adapter's `jobDetails()` reads it from the page itself (same site) and `currentJob` merges it. The
       company comes from the tab title ("<Title> - <Company> Careers").
     - The resume goes into "Import your profile from resume" first (Oracle reads it into profile items,
       like Education), not again once the form has profile items. Address Line 1 is a text box (its
       suggestions list would erase a street that isn't in it). Title (Mr., Ms.) is never filled. The
       E-Signature's "Full Name" is labelled as a signature, so it follows auto-consent.
     - Not yet seen live: what the resume import fills, the "Add Education" form, the confirmation page,
       and the code page a returning email may get.
   - Amazon, Google, Microsoft (`adapters/bigtech.js`, Dec 2026): posting pages were copied from the live sites
     (Amazon `h1.title`, `.section` + h2, `#apply-button`; Google: the `[data-id]` box, h2 title, `corporate_fare` /
     `place` icons, h3 sections, `#apply-action-button` under a `<base>`). Microsoft's posting wasn't seen (its API
     refused scripted reads). Every form is behind the company's own sign-in and hasn't been seen live, so they're
     `generic: true`: `OA.generic` is on (generic labels), the form is the generic adapter's application area, and
     `mayAutoSubmit` is false, and Autopilot never presses Next / Continue there (`!OA.generic` in fillPage; the side
     panel's Continue is the user's own press). Sign-in is always the user's (no `accountForm`; sign-in hosts aren't in the manifest).
     Steps that swap in place are told apart by `stepName()` (the area's first heading). jobKey merges Amazon's
     posting and forms by job id and Microsoft's by `pid` / `/job/<id>`; Google's form has its own `jobId` token, so
     the posting (`oa-google-job:<jobId>`) and its address (`oa-google-posting:<jobId>`) are kept in the tab's
     sessionStorage, and the adapter's `jobUrl()` gives the posting's address on the form: one record, fit score,
     and tracker row, keyed by the posting's number. e2e mocks of the forms are made up. A Google form opened some
     other way (not from its posting in the same tab) still has its own record, and already-applied matching falls
     back to company + title there.
     To do live: the real forms, the confirmation pages, Microsoft's posting, then drop `generic: true` per site.
   - SAP SuccessFactors (`adapters/successfactors.js`), the classic career portal, structure copied from a live form
     (Komatsu, Dec 2026); the look-alike is `tests/fixtures/successfactors-apply.html` (made-up "Northwind"):
     - Ids are widget numbers ("244:_input") that differ per tenant and load: the adapter only uses suffixes.
     - Closed sections are display:none: `formRoot()` presses "Expand all sections" once per page.
     - Dropdowns (`input.rcmpaginatedselectinput`) open a list at the end of <body> that loads 100 options per page
       on scroll, each page a <ul> with the same id, so options are read from the scroller around them; then it
       types to filter. Some stay disabled until the one before them is answered (Race after Ethnicity, State after
       Country, School after State): a top-level pick waits up to 2.5s for a disabled dropdown in its section to
       turn on, so the fill's second pass gets it.
     - School and Area of Study match names strictly (a shared word like "Science" isn't a match) and fall back to
       "Other" plus the name in the row's "If other, enter ..." box. School needs the school's Country and State,
       which the profile doesn't have, so it's left for the user.
     - Gender is role=radio spans named by aria-labelledby, with "No Selection" ticked to start (not an answer).
     - Dates: a UI5 component (MM/dd/yyyy) whose <input> is two shadow roots deep; a month-only date gets day 01.
     - Attachments: "+" opens a dialog with the file input (`upload` on the field). "Save" (a draft) is never pressed.
     - "Acknowledgement" is consent: `CONSENT_RE` matches "acknowledgement", "acknowledgment", and "acknowledges" (the old `\backnowledge\b` matched none of them).
     - Not yet seen live: the sign-in page (needsSignIn waits for the user), the page after Apply, a resume parser,
       and the job description (the form has none, so auto-tailor uses the base resume). Branded career sites on a
       company's own domain (RMK, like komatsu.jobs) aren't covered; their Apply leads to this portal.
   - On every site: a honeypot (`OA.HONEYPOT_RE`, name/id/aria-label "honey pot") is never a field, and a
     marketing sign-up checkbox (`OA.isOptInField`) is never ticked, even with auto-consent on.
2. **Keep model IDs current.** The defaults (`claude-sonnet-5-5` / `claude-haiku-4-5`, `gpt-6.2-sol` / `gpt-6-luna`, `gemini-4-hydrogen` / `gemini-3.5-flash-lite`) and the dropdown lists in `models.js` were checked against the provider pages on 2026-12-06. When a provider retires a model, add it to `RETIRED` with the listed replacement, and update the name checks in `llm.js` (`isOpenaiReasoning`, `openaiFastEffort`, `geminiFastThinking`) for new families. GPT-6's JSON mode over Chat Completions (`response_format: json_object`) isn't confirmed in OpenAI's docs; check it with a real key.
3. Workday dates (`typeDate` in sections.js): a month part is entered together with its year, each part is focused right before its keys (no click; a scripted click moved focus to the year and "09" became 2009), old digits are cleared with Backspace, and the date is marked filled only if the box then shows it. The e2e mock routes keys by focus like the live widget appears to; confirm on a live form.
4. Workday "My Experience" on live tenants (structure seen Dec 2026, mocked as `WD_EXP_LIVE` in e2e): each section is `role="group"` named by its h4 (`aria-labelledby="Work-Experience-section"`, `Education-section`, `Websites-section`), entries are `role="group"` panels with ids like `workExperience-12--jobTitle`, each section's own Add is `data-automation-id="add-button"`, and School is a search-and-pick box inside `formField-school` (method "prompt"; typed text alone isn't a value). Still to verify live: the Workday "My Experience" (Add / Add Another, MM/YYYY date spinbuttons, school and field-of-study prompts) and Greenhouse employment/education ids. They're written from known DOM patterns and tested only against a mock Greenhouse form.
5. The side panel `oa:detect` (and Autofill) takes the first frame response; Submit already asks each frame on its own (`pageFrames`), which the others could reuse. Pages with several frames can be ambiguous, so consider `chrome.webNavigation` and per-frame targeting.
6. Add e2e mocks for Ashby and Workday, and an OpenAI/Gemini mock (including the PDF file part for resume parsing).
7. Verify the community feed URLs in `DEFAULT_SETTINGS.jobFeeds` each season; the repos rename yearly (they're editable in Settings → Job lists).
8. **Inbox check live test.** Two things are owner-verified only from a DevTools console so far, not from the extension itself: that the service worker's `fetch` with `credentials: "include"` carries the Gmail cookies (feed and print view), and that reading the feed and print view leaves emails unread. Check both from a loaded extension with a real account.
9. **Unknown sites** (generic adapter):
   - Outlines (green/purple/yellow) don't show inside shadow roots (`content.css` only styles the page). The side panel's "Show me" (`reveal`) does find fields in open shadow roots (it searches `OA.openRoots` and sets its outline inline there), but not in iframes.
   - Multi-step forms are filled one step at a time: the user presses Next, then Autofill again.
   - Only the Workable fixture and the first steps of Jobvite and Oracle were copied from live pages. The rest were built from known patterns (each header says which); re-check them against live sites.
10. Chrome Web Store: the submission material is in place (`store/`, `docs/privacy.html`, `npm run package`). It is listed **Public** from v1.0.0 (it held up on live Greenhouse and Lever applications). GitHub Pages (branch `main`, folder `/docs`) must be on: the listing links its privacy page. `npm run package` refuses while `docs/privacy.html` says `CONTACT_EMAIL`.

## Conventions
- Plain modern JS, no TypeScript, no framework. 2-space indent, double quotes, semicolons.
- Keep UI copy short and conversational. Avoid em dashes in user-facing text and docs (owner preference).
- Every new AI feature: put the prompt in `prompts.js` with `TRUTH_RULE`, route it through `complete`/`completeJSON`, and store results in per-job artifacts.
- Run `npm test` and `python3 tests/e2e.py` before committing, plus `python3 tests/generic_bench.py` when you touch core.js or generic.js, and `python3 tests/menu_race.py` when you touch any dropdown code (core.js comboboxes and ARIA widgets, workday.js menus). Extend e2e when you touch fill logic.
