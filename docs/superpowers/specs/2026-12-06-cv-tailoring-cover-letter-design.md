# CV-based tailoring, structure-locked tailoring, and the cover letter format

Date: 2026-12-06. Status: approach approved by the owner ("Lets do A, start building").

## Why

Today tailoring gives the AI the whole resume and lets it reorder and drop content, so entries can
go missing and the layout drifts from the user's own resume. The owner wants:

1. Tailoring that keeps the user's resume exactly as it is and only rewrites the descriptions.
2. A **CV**: the user's full list of everything they've done (more than fits on a page). With a
   setting on, tailoring builds the resume from the CV: the strongest, most relevant material for
   the job, reordered freely, always filling exactly one page, "to give the person the highest
   chance of getting the role".
3. Cover letters in a fixed format (below).

## Goals

### A. Structure-locked tailoring (default; the CV setting off)
- Same sections, same entries, same order, same header, same number of bullets per entry.
- Only the bullet text under experience-like entries (Experience, Projects, and entries in other
  sections that have bullets) is rewritten for the job. Skills, education lines, and headings are
  untouched.
- Still one page (the existing font step-down in `resumeToPdf` stays).

### B. CV tailoring (setting "Pick the best experiences from my CV for each job" on)
- Source: the user's CV (`profile.cv`, same section shapes as the resume).
- Everything can change and be reordered: which entries appear, their order, which bullets, the
  order of sections. Two things always stay: the name/contact header, and an Education section
  (owner-confirmed proposal; its entries come from the CV and can be reordered).
- The result is **exactly one full page**: as much of the strongest material as fits, no spill to
  page two, no half-empty page (unless the whole CV is shorter than a page; then all of it).
- Skills: only skills present in the CV, ordered by relevance to the job.
- With the setting on but no CV, tailoring falls back to A and the setting row says "Add a CV in
  Documents first".

### C. Cover letter format (owner's spec, verbatim intent)
- **Header**: matches the resume header: name, then phone | email | portfolio/LinkedIn on one line.
  Plain text, ATS-friendly.
- **Salutation**: a specific person when known ("Dear Jordan Lee,"); otherwise "Dear <Company>
  Hiring Team," (or "Dear Hiring Manager," when the company is unknown).
- **Opening (paragraph 1)**: the role applied for, how they found it (or a referral) when known,
  why this company/role caught their eye.
- **Value & Proof (paragraphs 2-3)**: top skills tied to the job with concrete examples and numbers
  from the resume; no generic fluff ("hardworking", "results-driven"); optional short bullets.
- **Closing (final paragraph)**: enthusiasm, a clear next step, thanks.
- **Sign-off**: "Best," then the user's name.

## Non-goals
- A full CV editor in this change (see "Left to the builder").
- Multi-page resumes or CV PDFs as an output. The CV is an input only.
- Changing what fills form fields (autofill still uses the profile).

## Anti-goals
- **No fabrication** (`TRUTH_RULE`): every entry and bullet on a CV-built resume comes from the CV,
  rephrased at most; numbers only as the CV states them. A cover letter never invents metrics.
- Never a resume that spills onto page two or drops below the readable font floor (8.5pt, as today).
- Never silently dropping the user's entries in mode A.

## Constraints
- Plain JS, no build step, no dependencies; data in `chrome.storage.local`; no new permissions.
- AI calls through `complete`/`completeJSON`; prompts in `src/lib/prompts.js` with `TRUTH_RULE`;
  results in per-job artifacts (`tailoredText`, `tailoredPdf`, `coverLetter`, `coverLetterPdf`).
- Hand-edited tailored resumes (`tailoredEdited`) are still never replaced automatically.
- Privacy page (`docs/privacy.html`) must mention the CV (stored locally, sent to the user's AI
  provider when tailoring).

## Approaches considered (CV mode)
- **A (picked): the AI ranks, OpenApply fills the page.** One AI call returns CV entries ranked by
  strength for the job, each with bullets rewritten for it (strongest first). OpenApply assembles
  the resume in rank order and measures the real PDF layout, adding entries/bullets until the page
  is full and trimming the weakest bullets of the last entry if it would spill.
- B: the AI writes the whole resume and OpenApply checks the length and retries. Rejected: AIs judge
  length poorly (2-3 tries), slower, costlier, still not exactly one page.
- C: local keyword ranking, no AI. Rejected: keyword overlap is a poor judge of "strongest".

Modes A and the cover letter have one sensible way each:
- Structure lock: the AI returns only new bullets per entry id; OpenApply rebuilds the resume from
  the structured profile (`profileToResumeText` with replaced bullets). The AI never sees the
  layout, so it can't change it.
- Cover letter: the AI returns only `{ salutation?, paragraphs[], bullets[] }`; OpenApply adds the
  header (from the profile, same fields as the resume header) and the sign-off, so the format
  always holds.

## Design decisions

### Data
- `profile.cv = { education: [], experience: [], projects: [], skills: [], other: [] }`, the same
  entry shapes as the resume sections (`src/lib/storage.js` DEFAULT_PROFILE comments).
- Documents gets a third kind, `"cv"` (Documents tab: Resumes | Cover letters | CVs). Uploading a
  CV parses it with the existing `parseResume` AI path into `profile.cv` (replacing the previous
  CV's sections, keeping nothing from the resume). Removing the CV document clears `profile.cv`.
- `settings.tailorFromCv` (default `false`), toggled in Settings next to "Tailor my resume to each
  job", label "Pick the best experiences from my CV for each job".

### Structure-locked tailoring (A)
- Entries get stable ids for the call (e.g. `exp:0`, `proj:2`, `other:1:0`).
- Prompt `tailorBulletsPrompt({ profile, job, entries })` → JSON
  `{ entries: [{ id, bullets: [] }], notes: [] }`.
- Rebuild: for each entry, take the AI's bullets when the count matches the original; otherwise
  keep the originals for that entry (never add or drop bullets). Text built with the existing
  `profileToResumeText` from a clone of the profile with replaced bullets. Notes go to
  `tailoredNotes` as today.
- A profile without structured sections (only pasted `resumeText`) keeps today's whole-text
  tailoring.

### CV tailoring (B)
- Prompt `tailorFromCvPrompt({ profile, job, cv })` → JSON
  `{ ranked: [{ id, bullets: [] }], skills: [], notes: [] }`: every CV entry it judges worth
  including, strongest first, bullets strongest first, all from the CV.
- Assembly (pure, in a new `src/lib/cvfit.js`): sections in the order their best-ranked entry
  appears, Education always present; entries in rank order; then fill:
  1. Add entries one by one in rank order, each with all its returned bullets; if it doesn't fit,
     retry it with fewer bullets (down to 1), else skip it and try the next.
  2. Stop when nothing more fits. The page is "full" when the remaining space is below about one
     line, or every ranked bullet is in.
- Fit is measured with the PDF layout at the resume's normal size (10.5pt); the step-down font in
  `resumeToPdf` is never needed for a CV-built resume. `src/lib/pdf.js` exports a measuring helper
  (e.g. `resumeLayoutInfo(text, { font, base }) -> { pages, lastPageRemaining }`).
- Skills line: the AI's `skills`, filtered to skills present in the CV, written as one or two lines.

### Cover letter (C)
- Prompt `coverLetterPrompt` changes to return JSON `{ salutationName, paragraphs: [], bullets: [] }`
  (3-4 paragraphs: opening, 1-2 value & proof, closing; bullets optional, 0-4, placed after the
  first value paragraph). Includes the job's source when known ("found it on <community list /
  their careers page>") and the Outreach contacts on that job so it can address one.
- Salutation chosen in code: an Outreach contact on the job (hiring manager, then recruiter, then
  team) → "Dear <name>,"; else "Dear <Company> Hiring Team,"; else "Dear Hiring Manager,".
- Text stored in `coverLetter` as plain text: header line(s), blank line, salutation, paragraphs,
  bullets as "- " lines, "Best," and the name. `letterToPdf` renders the header (bold name +
  contact line) and "- " bullets; the existing editing flow keeps working on the text.
- A form's cover letter **textarea** gets the letter without the header lines.

## Left to the builder
- Exact prompt wording within the rules above; the measuring helper's shape.
- CV in Profile: a read-only "CV" card listing its sections and entry counts, with "Replace CV" /
  "Remove CV" (no full editor in this change).
- Tests: unit (id mapping and bullet replacement, count mismatch keeps originals, CV fill always
  one page and full, skips oversize entries, truth: no bullet not in CV text, cover letter assembly
  and salutation choice, letterToPdf header and bullets), background (tailor modes, fallback when no
  CV), e2e where the existing tailor and cover letter flows run.

## Builder-check calls (made by the designer; the owner can override)
1. **Mode A stays on one page.** The prompt asks for bullets about as long as the originals. After
   rebuilding, if the resume would still need more than one page at the 8.5pt floor, the entries
   whose new bullets grew the most get their original bullets back, one entry at a time, until it
   fits. A base resume that is already longer than a page stays as long as it is (today's behavior).
2. **Staleness.** A tailored resume records which mode made it (`tailoredMode: "resume" | "cv"`).
   Mode "resume" keeps `tailoredBody = resumeBodyHash(profile)`; mode "cv" stores a hash of
   `profile.cv` plus the header instead. It's stale when the mode no longer matches the setting or
   its source hash changed. Not hand-edited stale resumes are re-tailored on the next autofill, as
   today; hand-edited ones only show the side panel's "out of date" note.
3. **What counts as an "experience".** Mode A rewrites bullets of Experience and Projects entries
   only. Education bullets, Skills, and the `other` sections (flat item lists) are left as they are.
   In CV mode every Experience and Projects entry and every `other` item is rankable on its own; an
   `other` section with no chosen items is left out. Skills follow the rule in Goals B.
4. **Salutation.** A name from an Outreach contact on the job (hiring manager first, then recruiter,
   then team; any stage). Otherwise the AI's `salutationName`, but only if that exact name appears in
   the job description (so it can't be invented). Otherwise "Dear <Company> Hiring Team,", or "Dear
   Hiring Manager," when the company is unknown.
5. **Header.** The cover letter header is the resume's header exactly: the same lines, fields, and
   order as `resumeHead(profile.resumeText)`, since the owner's rule is "match your resume's header".
6. **Education in CV mode.** All CV education entries are included first, in their CV order, before
   the fill starts; their space is reserved. The fill then uses what's left of the page.
