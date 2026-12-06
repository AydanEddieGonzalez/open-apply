# CV Tailoring and Cover Letter Format Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Structure-locked resume tailoring by default, a CV the resume can be built from (strongest material, exactly one full page) behind a setting, and cover letters in the owner's fixed format.

**Architecture:** Pure logic in new `src/lib/tailor.js` (entry ids, bullet replacement, one-page guard, CV page fill) and `src/lib/letter.js` (cover letter assembly and salutation); `src/lib/pdf.js` gains a layout-measuring helper and a letter header/bullets. `src/background.js` `tailor` / `coverLetter` / `getArtifacts` switch on the mode. The CV lives in `profile.cv`, uploaded as a third Documents kind.

**Tech Stack:** Plain JS ES modules, MV3, node:test, Playwright e2e.

**Spec:** `docs/superpowers/specs/2026-12-06-cv-tailoring-cover-letter-design.md` (including "Builder-check calls").

## Global Constraints

- No build step, no dependencies, no new permissions; data in `chrome.storage.local`.
- Every prompt includes `TRUTH_RULE`; CV-built bullets come only from the CV; numbers only as written.
- A resume never spills onto page two in mode A beyond what the base resume already is; a CV-built resume is always one page at 10.5pt.
- Mode A: same sections, entries, order, header, and bullet count; only Experience and Projects bullets change.
- CV mode: header and Education (all CV education entries, CV order, reserved first) always present; Skills only from the CV.
- Salutation order: Outreach contact (hiring-manager, recruiter, team) → AI `salutationName` only if it appears verbatim in the job description → "Dear <Company> Hiring Team," → "Dear Hiring Manager,". Sign-off "Best," + name. Header = `resumeHead(profile.resumeText)` exactly.
- `settings.tailorFromCv` default `false`; label "Pick the best experiences from my CV for each job".
- Hand-edited tailored resumes (`tailoredEdited`) are never replaced automatically.
- UI copy short, no em dashes; 2-space indent, double quotes, semicolons. Update `docs/privacy.html`, `CLAUDE.md`.

## Review Focus

- AI returns bullets for an id that doesn't exist, or a different count for an entry: ignored / originals kept, never a crash.
- A CV entry whose bullets alone exceed a page (very long project): trimmed to fit or skipped, still exactly one page.
- A CV with less than a page of content: all of it, one page, no crash or loop.
- The AI's `salutationName` not in the job text (invented): falls back to "Dear <Company> Hiring Team,".
- Switching the CV setting on with no CV uploaded: mode A, no error.

---

### Task 1: PDF measuring and letter header/bullets (`src/lib/pdf.js`)

**Files:** Modify `src/lib/pdf.js`; Test `tests/unit.test.mjs`

**Interfaces — Produces:**
- `resumeLayoutInfo(text, { font = "helvetica", base = 10.5 } = {}) -> { pages: number, remaining: number }` (`remaining`: points left on the last page).
- `letterToPdf(text, opts)`: lines before the first blank line are the header (first line bold name, larger; the rest the contact line); `- ` lines are bullets.

- [ ] **Step 1: Failing tests** — `resumeLayoutInfo("A\n## Skills\nPython").pages === 1` and `.remaining > 500`; a text with 120 bullets has `pages > 1`; `letterToPdf("Ann Lee\na@b.co | 555\n\nDear X,\n\nPara.\n\n- one\n- two\n\nBest,\nAnn Lee")` yields a valid PDF whose content stream contains "Ann Lee", "a@b.co", "one" (use the existing PDF-parsing helpers in unit.test.mjs).
- [ ] **Step 2: Run** `node --test tests/unit.test.mjs` — Expected: FAIL.
- [ ] **Step 3: Implement** (reuse `parseResume` + `layout`; header/bullet blocks reuse the resume block types).
- [ ] **Step 4: Run** `npm test` — Expected: PASS.
- [ ] **Step 5: Commit** `feat(pdf): measure resume layout; cover letter header and bullets`

### Task 2: Structure-locked tailoring and CV page fill (`src/lib/tailor.js`)

**Files:** Create `src/lib/tailor.js`; Test `tests/tailor.test.mjs`

**Interfaces — Consumes:** Task 1 `resumeLayoutInfo`; `profileToResumeText` (resume.js). **Produces:**
- `tailorEntries(profile) -> Array<{ id, heading, bullets }>` with ids `exp:<i>`, `proj:<i>` (Experience and Projects only).
- `applyBullets(profile, entries) -> profile` (clone; for each known id, replace bullets only when the count matches and all are non-empty strings).
- `lockedResume(profile, entries, { font }) -> { text, kept: string[] }`: text of `applyBullets`; if `resumeLayoutInfo(text, { base: 8.5 }).pages > 1` while the base resume's is 1, restores originals for the entry whose total bullet length grew most, repeating until 1 page; `kept` lists restored ids.
- `cvEntries(cv) -> Array<{ id, section, heading, bullets }>` with ids `exp:<i>`, `proj:<i>`, `other:<s>:<i>` (each `other` item is its own entry, no bullets).
- `cvResume({ profile, cv, ranked, skills, font }) -> { text, used: string[] }`: header = `resumeHead(profile.resumeText)`; all `cv.education` first; then fill (spec "CV tailoring" steps 1-2) at base 10.5 using `resumeLayoutInfo`; sections ordered by their best-ranked entry; Skills last, only items present in `cv.skills` (case-insensitive), `skills` order first.
- `cvHash(profile) -> string` (hash of `JSON.stringify(profile.cv)` + header).

- [ ] **Step 1: Failing tests** — ids and replacement (`exp:0` bullets replaced; a count mismatch keeps originals; unknown id ignored; Education/Skills unchanged); `lockedResume` restores the longest-grown entry when new bullets would spill (use a profile near one page and 3x-longer bullets) and the result is 1 page; `cvResume` with a CV of 12 entries x 4 bullets is exactly 1 page with `remaining` < one line (~14pt) and starts with the ranked order; a CV smaller than a page returns everything in 1 page; a ranked entry whose bullets alone exceed a page is trimmed or skipped and the result is still 1 page; skills not in the CV are dropped; every output bullet appears in `ranked` (truth).
- [ ] **Step 2: Run** `node --test tests/tailor.test.mjs` — Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `npm test` — Expected: PASS.
- [ ] **Step 5: Commit** `feat(tailor): structure-locked bullets and one-page CV fill`

### Task 3: Cover letter assembly (`src/lib/letter.js`) and prompts

**Files:** Create `src/lib/letter.js`; Modify `src/lib/prompts.js`; Test `tests/tailor.test.mjs`

**Interfaces — Produces:**
- `salutation({ job, contacts, salutationName }) -> string` (rules in Global Constraints).
- `assembleLetter({ profile, job, contacts, out }) -> { text, body }` where `out = { salutationName, paragraphs: string[], bullets: string[] }`; `text` = header lines, blank, salutation, paragraphs (bullets as `- ` lines after paragraph 2, max 4), "Best,", full name; `body` = the same without header lines.
- Prompts (all with `TRUTH_RULE`): `tailorBulletsPrompt({ profile, job, entries })` → `{ entries:[{id,bullets}], notes:[] }`, "keep each bullet about as long as the original, same number of bullets"; `tailorFromCvPrompt({ profile, job, entries, skills })` → `{ ranked:[{id,bullets}], skills:[], notes:[] }`, strongest first, bullets only from the CV; `coverLetterPrompt({ profile, job, resumeText, contacts, foundVia })` now returns JSON `{ salutationName, paragraphs, bullets }` per the owner's format (opening: role, how found when `foundVia` given, why this company; 1-2 value & proof paragraphs with concrete numbers from the resume, no generic fluff; closing with next step and thanks).

- [ ] **Step 1: Failing tests** — salutation: contact hiring-manager "Jordan Lee" → "Dear Jordan Lee,"; no contacts + `salutationName` in description → used; not in description → "Dear Acme Hiring Team,"; no company → "Dear Hiring Manager,"; `assembleLetter` text starts with the resume header lines, ends "Best,\nAnn Lee", has "- " bullets after paragraph 2, `body` has no header; prompts contain TRUTH_RULE text ("Never invent employers") and their JSON shapes.
- [ ] **Step 2–4:** run (FAIL), implement, `npm test` (PASS).
- [ ] **Step 5: Commit** `feat(letters): cover letter format and tailoring prompts`

### Task 4: Background modes and staleness

**Files:** Modify `src/background.js` (`tailor`, `coverLetter`, `getArtifacts`, `getCoverLetterFile`), `src/content/content.js` (cover letter textarea uses `cl.body || cl.text`), `src/lib/storage.js` (`settings.tailorFromCv: false`, `profile.cv` default); Test `tests/background.test.mjs`

**Interfaces — Consumes:** Tasks 2-3. **Produces:** artifacts gain `tailoredMode: "resume" | "cv"`, `tailoredCvHash`; cover letter artifacts gain `coverLetterBody`; `getCoverLetterFile` returns `{ name, base64, text, body }`.

- [ ] **Step 1: Failing tests** — with structured profile + mocked AI returning new bullets for `exp:0`: tailored text keeps every section/entry and only `exp:0` bullets change; `tailoredMode === "resume"`; with `tailorFromCv` on and a `profile.cv`: AI receives the CV entries, `tailoredMode === "cv"`, text contains a CV-only entry; setting on but no CV → mode "resume"; `getArtifacts` is stale after toggling the setting and after `profile.cv` changes (cv mode); profile with only pasted `resumeText` still uses the old whole-text path; `coverLetter` stores text with header and "Dear Acme Hiring Team,", and an Outreach contact on the job becomes the salutation.
- [ ] **Step 2–4:** run (FAIL), implement, `npm test` (PASS).
- [ ] **Step 5: Commit** `feat(tailor): resume and CV modes, cover letter format in the background`

### Task 5: CV in Documents, Profile, and Settings; docs

**Files:** Modify `src/app/views/documents.js` (kind `"cv"`, segment "CVs", import into `profile.cv` via `parseResume`, removing it clears `profile.cv`), `src/app/views/profile.js` (read-only CV card with counts, Replace/Remove; settings row `tailorFromCv`, note "Add a CV in Documents first" when `profile.cv` is empty), `docs/privacy.html`, `CLAUDE.md`, `README.md`; Test `tests/e2e.py`, `tests/store.test.mjs`

- [ ] **Step 1: Failing tests** — e2e: Documents shows "CVs"; uploading a PDF there (mock parse) fills `profile.cv.experience`; Settings shows the CV toggle; turning it on and tailoring from the side panel/dashboard yields a CV-built PDF (artifact `tailoredMode == "cv"`); store test: privacy page mentions the CV is sent to your AI provider when tailoring.
- [ ] **Step 2–4:** run (FAIL), implement, `npm test` and `python tests/e2e.py` (PASS, ALL PASSED).
- [ ] **Step 5: Commit** `feat(cv): CV in Documents, Profile, and Settings`
