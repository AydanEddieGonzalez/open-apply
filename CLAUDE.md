# CLAUDE.md: OpenApply handoff

Context for Claude Code working in this repo. Read this before making changes.

## What this is

OpenApply is a Manifest V3 Chrome extension: an open-source, bring-your-own-API-key alternative to Simplify for job applications. Owner: Aydan Gonzalez (GitHub `AydanEddieGonzalez`), repo `AydanEddieGonzalez/open-apply`, MIT license.

It autofills job applications from a saved profile. It also tailors the resume per job with AI and uploads it as a PDF, answers custom questions with AI, writes cover letters, scores job fit, runs a queue of jobs (auto-apply), and tracks applications. AI providers: Anthropic, OpenAI, Gemini, called directly from the browser with the user's own key. There's no backend server.

**Status:** v0.1.0. It's built and passes unit tests plus a Playwright e2e test against mock Greenhouse and Lever pages with a mocked Anthropic API. **It has not been tested yet against live job sites or with real API keys.** That's the top priority.

## Non-negotiable product rules

1. **Review gate.** Never submit an application unless the user has explicitly enabled `settings.autoSubmit`. Even then, only submit in queue mode and only when no required field is empty. The default is to stop at the submit button.
2. **Never auto-check consent or legal attestations** ("I agree", "I certify", terms, signatures) unless `settings.autoConsent` is on. The regex is `CONSENT_RE` in `src/content/content.js`.
3. **No fabrication.** Every prompt in `src/lib/prompts.js` includes `TRUTH_RULE`. The AI may reorder, rephrase, and trim, but it must never invent employers, dates, skills, tools, or metrics. If a question can't be answered truthfully, leave it empty for the user. Don't weaken this.
4. **No LinkedIn Easy Apply automation.** Automating it violates LinkedIn's terms and risks account bans. This is a deliberate exclusion.
5. **Privacy.** All data stays in `chrome.storage.local`. Don't add analytics, telemetry, or any server. Export must keep excluding API keys.
6. **No build step and no runtime dependencies.** It's plain JS that loads unpacked. Keep it that way unless the owner asks otherwise.

## Architecture

```
manifest.json              MV3; content scripts auto-inject on Greenhouse/Lever/Ashby/Workday hosts
src/background.js          service worker (ES module). Message router `handlers` + queue runner
src/lib/llm.js             complete()/completeJSON() for anthropic | openai | gemini; parseJSONLoose()
src/lib/prompts.js         tailorResumePrompt, coverLetterPrompt, answerQuestionsPrompt, matchScorePrompt
src/lib/pdf.js             dependency-free PDF writer (Helvetica, WinAnsi). resumeToPdf(), letterToPdf()
src/lib/storage.js         settings, profile, per-job artifacts, tracker, queue; jobKey(url)
src/content/core.js        global `OA` namespace: field collection, label detection, option matching,
                           React-safe value setters, combobox handling, file upload, rule-based profile mapping
src/content/adapters/*.js  one adapter per site, registered via OA.registerAdapter()
src/content/content.js     fill pipeline, review banner, submit detection, queue auto-run, side panel messages
src/content/content.css    field outlines (green filled / purple AI / yellow missing) + banner
src/options/               settings page (provider + keys, profile, master resume, behavior, data)
src/sidepanel/             main UI: Apply / Queue / Tracker tabs
tests/unit.test.mjs        node:test, covering the PDF writer, jobKey, and JSON parsing
tests/e2e.py               Playwright: loads the extension in Chromium against a local HTTPS mock server
```

### Content scripts
They are classic scripts, not ES modules (MV3 content scripts can't be modules). They load in order: `core.js`, then the adapters, then `content.js`, all sharing `window.OA`. `background.js` has a `CONTENT_FILES` list for injecting on generic sites. **If you add a content file, update both `manifest.json` and `CONTENT_FILES`.**

### Adapter interface
Each adapter in `src/content/adapters/` implements:
- `name`, `detect(location)`
- `isApplicationPage()`, `getJob()` returning `{title, company, description, location}`
- `goToApplication()`, which returns `true` once on the form, or `"navigating"` if it changed pages (the next page load continues via `contentReady`)
- `formRoot()`, `extraFields(root)` for custom widgets (Ashby yes/no buttons, Workday listbox buttons), `submitButton()`, `isConfirmation()`
- Optional: `afterResumeUploadDelay` (ms to wait for the site's resume parser), `multiStep`, `nextButton()`, `isReviewStep()`, `needsSignIn()` (Workday)

To add a site: write the adapter, add it to `manifest.json` (matches + js), add it to `CONTENT_FILES`, and add its host to `isSupportedHost()` in `background.js`.

### Fill pipeline (`fillPage` in content.js)
1. Tailor the resume if `autoTailor` is on and no tailored PDF exists for this job.
2. Upload files first (resume, cover letter), then wait `afterResumeUploadDelay` because Lever, Ashby, and Workday parse resumes and overwrite fields.
3. Fill from rules (`OA.ruleValue`, the `RULES` array in core.js). Order matters: sponsorship comes before authorization, and EEO comes before name rules.
4. Send everything left over to `answerQuestions` (AI) with options read from selects, radios, and comboboxes.
5. Mark required-but-empty fields, show the review banner, and report `filled` to the background.
6. Queue mode only: advance Workday steps, or auto-submit if enabled and nothing is missing.

### Per-job artifacts
These are keyed by `jobKey(url)`, which strips the query, hash, and any trailing `/apply...` or `/application...`, so a posting page and its form share one record (tailored resume text and PDF, cover letter, match score, scraped job info). The job description is captured on the posting page and reused on the form page.

### Queue
The queue lives in `chrome.storage.local.queue`. `advanceQueue()` creates the tab at `about:blank`, **saves `tabId` before navigating** (this fixed a race), then navigates. Content scripts call `contentReady`, and the background replies `autoRun: true` if the tab is the queue tab. Submit detection uses a `sessionStorage` flag plus `isConfirmation()` on the next page, then `submitted` moves the queue forward.

## Commands

```bash
npm test                                   # unit tests (node --test tests/*.test.mjs)
python3 tests/e2e.py                       # e2e; needs `pip install playwright` + chromium
```
To load it manually: open `chrome://extensions`, turn on Developer mode, use Load unpacked on the repo root, and reload after edits.

### e2e gotchas (learned the hard way)
- Extensions need `channel="chromium"` in `launch_persistent_context`.
- Mock pages are served by a local **threaded** HTTPS server, with `--host-resolver-rules` mapping the real ATS hostnames so manifest matches fire. Playwright `route()` doesn't reliably intercept tabs created by the extension. A single-threaded server deadlocks on keep-alive TLS.
- Pass `--no-proxy-server` and strip proxy env vars, or the mapped hosts fail with `ERR_TUNNEL_CONNECTION_FAILED`.
- **Never `time.sleep()` in the sync Playwright API while routes are active.** It blocks route handlers (the Anthropic mock), so use `page.wait_for_timeout()`.
- `window.*` from `page.evaluate` is the main world, not the content script's isolated world. Check DOM effects instead (e.g. `#oa-banner`).

## Known gaps / next steps (priority order)

1. **Live-site testing.** Try real Greenhouse (both `boards.` and `job-boards.`, plus embedded iframes on company sites), Lever, Ashby, and Workday postings. Expect selector fixes, especially:
   - Greenhouse new boards use react-select comboboxes (location, school, degree). Check that `OA.fillCombobox` picks options.
   - Ashby's class names are hashed (`_yesno_abc12`), so the adapter matches `[class*='yesno' i]`. Verify that.
   - Workday's `data-automation-id` selectors and the step flow are the most fragile.
2. **Verify model IDs.** The defaults in `storage.js` (`claude-sonnet-5-5`, `gpt-5-mini`, `gemini-2.5-flash`) are editable in settings, but check that they're current.
3. Workday "My Experience" repeatable sections (Add work experience / education) aren't filled. It relies on Workday's resume parser.
4. Parse an uploaded PDF resume into `resumeText` (right now the user pastes text). Would need pdf.js vendored in, while keeping zero deps if possible.
5. The side panel `oa:detect` takes the first frame response. Pages with several frames can be ambiguous, so consider `chrome.webNavigation` and per-frame targeting.
6. Add e2e mocks for Ashby and Workday, and an OpenAI/Gemini mock.
7. Prep for Chrome Web Store publishing: a privacy policy page, screenshots, a narrower `optional_host_permissions` story, and a store description. The owner has already published a Gmail summarizer extension, so he knows the process.

## Conventions
- Plain modern JS, no TypeScript, no framework. 2-space indent, double quotes, semicolons.
- Keep UI copy short and conversational. Avoid em dashes in user-facing text and docs (owner preference).
- Every new AI feature: put the prompt in `prompts.js` with `TRUTH_RULE`, route it through `complete`/`completeJSON`, and store results in per-job artifacts.
- Run `npm test` and `python3 tests/e2e.py` before committing. Extend e2e when you touch fill logic.
