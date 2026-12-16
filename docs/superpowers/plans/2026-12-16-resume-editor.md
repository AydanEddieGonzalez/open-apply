# Resume and Cover Letter Editor Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A pop-up block editor with a live PDF preview for a profile's resume, a job's tailored resume, and a job's cover letter, with inline formatting and five single-column resume templates (Jake's with an embedded CMU Serif).

**Architecture:** Formatting is stored as light marks inside existing text (`marks.js`). A resume is rendered from a structured **doc** (`resume-doc.js`) by a template (`resume-templates.js`) through a run-aware PDF writer (`pdf.js`, with italic, underline, links and an embedded TrueType font via `ttf.js`). Profiles' resumes are built on demand and cached in IndexedDB (`pdf-store.js`); tailored resumes keep a `tailoredDoc`. The editor (`src/app/editor/`) edits the doc block by block and routes each edit (option C): profile edits through the `updateProfile` lens, job edits to the job's artifacts.

**Tech Stack:** Plain JS (ES modules for lib/app/sidepanel), `node:test`, Playwright e2e (`tests/e2e.py`), Chrome's built-in PDF viewer in an `<iframe>` for the preview.

**Spec:** `docs/superpowers/specs/2026-12-16-resume-editor-design.md`

## Global Constraints

- No build step, no runtime dependencies; `pdf.js` stays dependency-free. 2-space indent, double quotes, semicolons. UI copy short, no em dashes.
- All data stays local: `chrome.storage.local` plus the extension's IndexedDB. Fonts are bundled files under `src/fonts/` (TrueType, with the OFL license file), never fetched from the web.
- Marks: `**bold**`, `*italic*`, `__underline__`, `[text](https://…)`; links only `https://` or `mailto:`. Marks live only inside bullet, summary and paragraph text; the `##` / `###` / `- ` resume format is unchanged.
- Templates are single column. Ids exactly: `jakes`, `classic`, `modern`, `compact`, `minimal`. Default for a profile with none: `classic` if `detectResumeFont` reads serif, else `modern`.
- Option C: profile resume edits go through `updateProfile(fn, { profileId })` (facts to the shared history, bullet text to the profile's override, order/hide/remove to picks); job edits never touch the profile.
- A job's tailored copy: heading fields read-only ("Fix in profile"); bullets, bullet order and summary editable; no adding or removing entries.
- "Fit to one page" on by default (shrink to the template's floor); a hand-picked size turns it off for that document.
- Profiles whose text trips `unrenderableChars` (name line, or more than 5 characters) keep uploading their own PDF (`ownPdf` on), with the note "Your resume uses characters our PDF fonts can't draw, so we'll keep uploading your own PDF."
- Pasted-only profiles (no entries) keep today's upload/text render; the editor offers "Read this into entries" first.
- `TRUTH_RULE` stays in every prompt; the AI never adds marks (its marks are stripped); AI links must pass `realLink`.
- Content scripts never receive `builtPdf`, `resumePdf`, `cv`, `answers`.
- Update `CLAUDE.md` and `docs/privacy.html` (built PDFs stored in IndexedDB). Before the last commit of each task: `npm test`; tasks touching UI or background also `python tests/e2e.py` (Windows: `python`).

## Review Focus

1. A current user who never opens the editor: after the update, autofill uploads a built resume that has every entry and bullet their old resume text had, fits one page as before, and uses a template matching their font. (Task 5 test.)
2. Existing bullets containing `*`, `__init__`, `[1]` or `C++` render literally, never as formatting. (Task 1 and Task 5 tests.)
3. Typing fast in the editor: the preview never ends up showing an older state than the stored text (renders that finish out of order are dropped). (Task 7 test.)
4. Pasting from Word or a web page into a bullet keeps only bold, italic, underline and links; a `javascript:` link is refused. (Task 7 test.)
5. The background learns an answer (profile write) while the user edits a bullet in the editor: both land. (Task 7 test.)

---

### Task 1: Inline marks (`src/lib/marks.js`)

**Files:**
- Create: `src/lib/marks.js`, `tests/marks.test.mjs`

**Interfaces:**
- Produces:
  - `parseMarks(s: string) -> Run[]`, `Run = { text, bold?, italic?, underline?, href? }`. Backslash escapes (`\*`, `\_`, `\[`, `\]`, `\\`) are literal.
  - `toMarks(runs: Run[]) -> string` (inverse; escapes literal mark characters).
  - `stripMarks(s) -> string` (plain text, escapes resolved).
  - `escapeMarks(s) -> string` (makes any existing text literal).
  - `safeHref(url) -> string | null` (`https://` or `mailto:` only).

- [ ] **Step 1: Write failing tests** `tests/marks.test.mjs`:
  - `parseMarks("Built **churn** model in *Python* with __SQL__")` gives 6 runs with the right flags.
  - `parseMarks("[site](https://a.dev)")` → `[{ text: "site", href: "https://a.dev" }]`; `parseMarks("[x](javascript:alert(1))")` → one plain run `"[x](javascript:alert(1))"`.
  - `stripMarks(escapeMarks("__init__ and *args [1] C++"))` returns the input unchanged, and `parseMarks(escapeMarks(s))` is a single plain run.
  - Round trip: for 10 mixed strings, `toMarks(parseMarks(s))` parses to the same runs.
  - Unclosed marks (`"a **b"`) are literal.
- [ ] **Step 2: Run** `node --test tests/marks.test.mjs`. Expected: FAIL (module missing).
- [ ] **Step 3: Implement** `src/lib/marks.js` as a small single-pass scanner (no regex nesting); nested bold+italic (`***x***`) is allowed.
- [ ] **Step 4: Run** `node --test tests/marks.test.mjs` then `npm test`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(editor): inline marks for bold, italic, underline and links`.

---

### Task 2: Run-aware PDF writer: italic, underline, links

**Files:**
- Modify: `src/lib/pdf.js`
- Test: `tests/pdfruns.test.mjs` (create)

**Interfaces:**
- Consumes: `parseMarks` (Task 1).
- Produces (in `pdf.js`):
  - `textWidth(s, size, style = {}, font = "helvetica")` where `style = { bold, italic }`; the old boolean third argument keeps working (`true` = bold).
  - `runsWidth(runs, size, font) -> number`, `wrapRuns(runs, size, maxWidth, font) -> Run[][]`.
  - Internal drawing of a run line: picks the font resource per style (Helvetica-Oblique, Helvetica-BoldOblique, Times-Italic, Times-BoldItalic, Courier-Oblique, Courier-BoldOblique), draws underline at the font's underline position, and adds a `/Annot` `/Subtype /Link` with `/A << /S /URI /URI (…) >>` over each linked run.
  - `resumeToPdf` and `letterToPdf` render marks in bullets, text and paragraphs (headers unchanged).

- [ ] **Step 1: Write failing tests** `tests/pdfruns.test.mjs`:
  - `resumeToPdf("Name\n## Experience\n- Built *fast* [site](https://a.dev)")` output (as latin1 string) contains `/Times-Italic` or `/Helvetica-Oblique`, `/Subtype /Link`, and `/URI (https://a.dev)`.
  - `textWidth("Hello", 10, { italic: true }, "times")` differs from upright Times; Helvetica oblique width equals upright.
  - A bullet `"\\*literal\\*"` draws `*literal*` and no italic font resource is added.
  - `pdfText` (from `pdftext.js`) of a PDF with marks returns the words without mark characters, in order.
- [ ] **Step 2: Run** `node --test tests/pdfruns.test.mjs`. Expected: FAIL.
- [ ] **Step 3: Implement** runs through `layout`, `layoutLetter`, `buildPdf`. Add a Times-Italic and Times-BoldItalic width table (standard AFM widths, chars 32-255 WinAnsi). Fonts are only listed in a page's resources when used.
- [ ] **Step 4: Run** `node --test tests/pdfruns.test.mjs` then `npm test` (unit.test, fonts.test, letters.test must stay green). Expected: PASS.
- [ ] **Step 5: Commit** `feat(pdf): italic, underline and links in resume and letter text`.

---

### Task 3: Embedded TrueType font (CMU Serif)

**Files:**
- Create: `src/lib/ttf.js`, `src/fonts/cmunrm.ttf`, `src/fonts/cmunbx.ttf`, `src/fonts/cmunti.ttf`, `src/fonts/cmunbi.ttf`, `src/fonts/OFL.txt`, `tests/ttf.test.mjs`
- Modify: `src/lib/pdf.js`, `store/zip.mjs` only if `src/fonts/` isn't already packaged (it is under `src/`)

**Interfaces:**
- Produces:
  - `readTtf(bytes: Uint8Array) -> { postscriptName, unitsPerEm, ascent, descent, capHeight, italicAngle, flags, bbox: [x1,y1,x2,y2], underlinePosition, underlineThickness, widths: number[256] }` (widths in 1/1000 em for WinAnsi codes 0-255 via `cmap` format 4 + `hmtx`). Throws `Error("not TrueType")` on CFF (`OTTO`).
  - `registerFont(family: string, style: "regular"|"bold"|"italic"|"boldItalic", bytes: Uint8Array)` in `pdf.js`: makes `family` usable anywhere a font name is (`textWidth`, `resumeToPdf`, `renderResume`). Embedded as `/TrueType` with `/FontDescriptor` and `/FontFile2` (whole file, Flate not required), WinAnsiEncoding, only when used in a PDF.
  - `loadBundledFonts(fetchBytes: (path) => Promise<Uint8Array>)` in `pdf.js`: registers `cmu` from the four files; background passes `(p) => fetch(chrome.runtime.getURL(p)).then(r => r.arrayBuffer()).then(b => new Uint8Array(b))`, tests pass `fs.readFile`.
- Font files: CMU Serif TTF (glyf outlines). If only OTF/CFF is available, convert once offline (e.g. fontforge) and commit the TTF; keep `OFL.txt`. Record total size in the commit message; if the four exceed 2 MB, ship regular + bold only and map italic styles to them (spec allows).

- [ ] **Step 1: Write failing tests** `tests/ttf.test.mjs`: `readTtf(cmunrm)` has `unitsPerEm > 0`, `widths[65] > 0`, `postscriptName` starts with `CMU`; after `loadBundledFonts`, `resumeToPdf(text, { font: "cmu" })` contains `/FontFile2` and `/BaseFont /CMU`, and `pdfText` reads its words back; a PDF without `cmu` contains no `/FontFile2`; `readTtf` of a byte array starting `OTTO` throws `not TrueType`.
- [ ] **Step 2: Run** `node --test tests/ttf.test.mjs`. Expected: FAIL.
- [ ] **Step 3: Implement** `ttf.js` (tables: head, hhea, hmtx, maxp, cmap 4, OS/2, post, name) and the embedding in `buildPdf`.
- [ ] **Step 4: Run** `node --test tests/ttf.test.mjs` then `npm test`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(pdf): embed CMU Serif for the Jake's template`.

---

### Task 4: Resume doc and templates

**Files:**
- Create: `src/lib/resume-doc.js`, `src/lib/resume-templates.js`, `tests/resume-templates.test.mjs`
- Modify: `src/lib/pdf.js` (`renderResume`), `src/lib/resume.js` (`profileToResumeText` uses `docToText`)

**Interfaces:**
- Consumes: Tasks 1-3.
- Produces:
  - `resumeDoc(view) -> Doc` in `resume-doc.js`. `Doc = { header: { name, contact: [{ text, href? }] }, summary: string, sections: [{ key: "education"|"experience"|"projects"|"skills"|"other:<i>", title, entries?: [{ id, kind, fields: { title, company, location, start, end, degree, major, school, gpa, name, tech }, bullets: string[] }], items?: string[] }] }`. Honors `view.summary`, `view.sectionOrder` (keys), `view.hiddenSections` (keys); defaults: no summary, today's order (education, experience, projects, skills, others), nothing hidden.
  - `docToText(doc) -> string` (today's `##`/`###`/`- ` format, marks kept; experience location added as a part only when set) and `docFromText(text) -> Doc` (for old `tailoredText`; entries get ids `t:<n>`).
  - `RESUME_TEMPLATES` (array, ids `jakes`, `classic`, `modern`, `compact`, `minimal`, each `{ id, name, blurb, look }`), `resumeTemplate(id) -> template` (unknown → `modern`), `defaultTemplateFor(font: "helvetica"|"times"|"courier") -> "classic"|"modern"`. `look = { font, fonts: string[], size, floor, margins: { x, top, bottom }, name: "centered-caps"|"centered"|"left", sectionTitle: "smallcaps-rule"|"rule"|"bold"|"light", heading: "two-line"|"one-line", bulletGap, rule, linkStyle: "plain"|"underline" }`. Jake's: `font: "cmu"`, `size: 11`, `floor: 9`, centered-caps name, smallcaps-rule titles, two-line headings.
  - `renderResume(doc, { template, size = null, fit = true, title = "Resume", font = null }) -> { bytes: Uint8Array, pages: number, size: number }` in `pdf.js`: with `fit`, steps from `look.size` down by 0.5 to `look.floor` until one page; otherwise renders at `size`.
  - `profileToResumeText(p)` becomes `docToText(resumeDoc(p))` with output identical to today for a profile with no summary/order/hidden fields.

- [ ] **Step 1: Write failing tests** `tests/resume-templates.test.mjs`:
  - For every template: `renderResume(resumeDoc(SAMPLE), { template: id })` returns `pages === 1`, and `pdfText` lists the name, every entry title and every bullet in document order.
  - Jake's output contains `/FontFile2`; `classic` contains `/Times-Roman`; `modern` contains `/Helvetica`.
  - `fit: false, size: 14` on a long sample gives `pages === 2`; `fit: true` gives 1 and `size >= look.floor`.
  - `resumeDoc` with `sectionOrder: ["experience","education"]` puts Experience first; `hiddenSections: ["projects"]` drops Projects; `summary: "Data person"` appears in `docToText` after the contact line as a plain paragraph.
  - `profileToResumeText(p)` equals the pre-change output for the existing `tests/dashboard.test.mjs` sample (snapshot string in the test).
  - `docToText(docFromText(t))` equals `t` for three existing tailored-text fixtures.
  - `defaultTemplateFor("times") === "classic"`, `defaultTemplateFor("helvetica") === "modern"`.
- [ ] **Step 2: Run** `node --test tests/resume-templates.test.mjs`. Expected: FAIL.
- [ ] **Step 3: Implement.** Jake's two-line heading: line 1 bold title (school for education) left, dates right; line 2 italic company/degree left, location right. Small caps: capitals at 100% and 80% size.
- [ ] **Step 4: Run** `node --test tests/resume-templates.test.mjs` then `npm test`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(resume): five single-column templates rendered from a resume doc`.

---

### Task 5: Built resumes for profiles (storage + background)

**Files:**
- Create: `src/lib/pdf-store.js`, `tests/built-resume.test.mjs`
- Modify: `src/lib/profiles.js` (own fields), `src/lib/storage.js` (migration: escape marks, pick template, set `ownPdf`), `src/background.js` (`builtResume`, `getResumeFile`, `getProfile` stripping), `CONTENT_MESSAGES` unchanged

**Interfaces:**
- Consumes: Tasks 1-4.
- Produces:
  - Profile fields (per profile, in `OWN` / `profileView` / `applyViewEdit`): `summary` (string), `sectionOrder` (string[] | null), `hiddenSections` (string[]), `resumeSize` (number | null; null = fit), `ownPdf` (boolean), `template` (exists). `view.resumeText` reflects summary, order and hidden sections (Task 4's `profileToResumeText`).
  - `pdf-store.js`: `getBuiltPdf(key) -> Promise<{ hash, base64, pages } | null>`, `putBuiltPdf(key, value) -> Promise<void>`, `deleteBuiltPdf(key)`; IndexedDB database `openapply-pdfs`, store `built`; falls back to `chrome.storage.local` key `builtPdf:<key>` without IndexedDB (node tests).
  - `builtResume(view) -> Promise<{ base64, pages, hash } | null>` in background.js: `null` for pasted-only views (no entries) and `ownPdf` views; hash = hash of `docToText(resumeDoc(view))` + template + size; cached under `profile:<profileId>`.
  - `getResumeFile` order: hand-edited or current tailored resume → `ownPdf` or unrenderable (uploaded PDF) → pasted-only (uploaded PDF, else today's text render) → `builtResume(view)`.
  - Migration in `getProfiles`' first run under this version (flag `profiles.marksVersion = 1`): `escapeMarks` on every history bullet, profile override, and existing `tailoredText` / `coverLetter` text is left alone (they're read as literal through Task 6's `docFromText` path, which escapes); each profile with no `template` gets `defaultTemplateFor(await detectResumeFont(...))` (cached font as today); each profile whose name line or text trips `unrenderableChars` gets `ownPdf: true`.
  - Career hub one-time note flag: `profile.builtNoteSeen` (false after migration for profiles with entries).

- [ ] **Step 1: Write failing tests** `tests/built-resume.test.mjs` (with the in-memory chrome mock from `tests/background.test.mjs`):
  - Review Focus 1: a pre-update profile (entries, Times uploaded resume, no template) → after migration `template === "classic"`; `getResumeFile` returns a PDF (not the uploaded one) whose `pdfText` contains every entry title and bullet, `pages === 1`.
  - Review Focus 2: a history bullet `"Wrote __init__ and *args [1] in C++"` → `pdfText` of the built PDF contains it verbatim.
  - A profile named "Иван" gets `ownPdf: true` and `getResumeFile` returns the uploaded PDF with the spec's note text.
  - A pasted-only profile returns its uploaded PDF; without one, today's text render.
  - Editing a bullet changes the hash and the next `getResumeFile` returns a different PDF; an unrelated settings change doesn't rebuild (put called once).
  - Web pages' `getProfile` never includes `builtPdf` or base64 PDF data.
- [ ] **Step 2: Run** `node --test tests/built-resume.test.mjs`. Expected: FAIL.
- [ ] **Step 3: Implement.** Bundled fonts load once per worker start (`loadBundledFonts`) before the first `renderResume` with `cmu`.
- [ ] **Step 4: Run** `npm test` and `python tests/e2e.py`. Expected: PASS (update e2e checks that compare the uploaded resume to `profile.resumePdf` where the built one is now correct).
- [ ] **Step 5: Commit** `feat(resume): build each profile's resume from its entries and template`.

---

### Task 6: Tailored resumes as docs

**Files:**
- Modify: `src/lib/tailor.js`, `src/background.js` (`tailor`, `getArtifacts`, `saveArtifacts`, `getResumeFile`), `tests/tailor.test.mjs`, `tests/background.test.mjs`

**Interfaces:**
- Consumes: Tasks 4-5.
- Produces:
  - `lockedDoc(view, entries, { template, size }) -> { doc, kept }` and `cvDoc({ view, cv, ranked, skills, template }) -> doc` in `tailor.js` (doc versions of `lockedResume` / `cvResume`; the text functions become `docToText` of them). `applyBullets` keeps a bullet's marks when every marked phrase still appears verbatim in the AI's rewrite; otherwise the rewrite is used unmarked. AI output passes `stripMarks` first.
  - Artifacts: `tailoredDoc`, `tailoredTemplate`, `tailoredSize` (null = fit). `tailoredText` = `docToText(tailoredDoc)`; `tailoredPdf` = `renderResume(tailoredDoc, …)`. Whole-text tailoring of a pasted-only resume keeps today's text path (no `tailoredDoc`).
  - `getArtifacts` builds `tailoredDoc` from `tailoredText` via `docFromText` (with `escapeMarks` on bullets) the first time it's read for an artifact that lacks one, without changing `tailoredPdf`.
  - `saveArtifacts({ url, tailoredDoc, tailoredTemplate, tailoredSize })` regenerates text and PDF and sets `tailoredEdited: true`.

- [ ] **Step 1: Write failing tests:** resume-mode tailoring stores `tailoredDoc` whose entries' `fields` equal the profile's and only bullets differ; a profile bullet `"Built **churn** model"` rewritten by the mock AI as `"Built a churn model fast"` comes back with `churn` still bold (the phrase survives), rewritten as `"Built a retention model"` comes back unmarked, and an AI rewrite containing its own `**x**` has those marks stripped; `saveArtifacts` with an edited `tailoredDoc` sets `tailoredEdited` and the PDF reflects the edit; a profile template change doesn't redraw a hand-edited tailored resume; an old artifact with only `tailoredText` gains `tailoredDoc` on `getArtifacts` and its PDF is unchanged.
- [ ] **Step 2: Run** `npm test`. Expected: the new tests FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `npm test` and `python tests/e2e.py`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(tailor): tailored resumes keep a doc and render with the profile's template`.

---

### Task 7: Editor core (profile resume)

**Files:**
- Create: `src/app/editor/editor.js`, `src/app/editor/blocks.js`, `src/app/editor/rich-line.js`, `src/app/editor/editor.css`, `tests/editor.test.mjs`
- Modify: `src/app/app.html` (stylesheet), `src/app/app.js` (route `#edit/...`)

**Interfaces:**
- Consumes: Tasks 1, 4, 5; `updateProfile`, `getProfile`, `getBase` (storage.js).
- Produces:
  - `openEditor({ kind: "profile", profileId }) -> Promise<void>` (dialog; resolves on close). Kinds `"tailored"` and `"letter"` are added in Task 8.
  - `blocks.js` (pure, tested): `applyEdit(doc, edit) -> doc` and `profileFnFor(edit) -> (view) => void` (the `updateProfile` fn). `edit` is one of `{ type: "field", entryId, field, value }`, `{ type: "bullet", entryId, index, value }`, `{ type: "addBullet", entryId, index }`, `{ type: "removeBullet", entryId, index }`, `{ type: "moveEntry", entryId, dir: -1|1 }`, `{ type: "removeEntry", entryId }`, `{ type: "addEntry", sectionKey, historyId? }`, `{ type: "summary", value }`, `{ type: "moveSection", key, dir }`, `{ type: "hideSection", key, hidden }`, `{ type: "template", id }`, `{ type: "size", value|null }`.
  - `rich-line.js`: `richLine({ value, onChange }) -> HTMLElement` (a contenteditable that shows marks as formatting; `onChange(marksString)`); `sanitizePaste(html) -> string` (marks only; `safeHref` on links).
  - `#edit/profile/<profileId>` route opens the dialog full-window (for the side panel's popup window); closing navigates to `#profile`.
  - Preview: renders via `renderResume` in the page (fonts loaded with `loadBundledFonts` and `fetch(chrome.runtime.getURL(...))`), 500 ms after the last edit; each render has a sequence number and a result older than the newest started render is dropped; the new blob loads in a hidden `<iframe>` that's swapped in on `load`. Page count chip: "1 page" (green) or "2 pages" with "Fit to one page".
  - Header copy: "Resume · <profile name>"; name/contact block read-only with "Edit in Career hub".

- [ ] **Step 1: Write failing tests** `tests/editor.test.mjs` (pure parts, node):
  - `profileFnFor({ type: "field", entryId, field: "end", value: "2026" })` applied through `updateProfile` changes the shared history entry (visible in a second profile's view).
  - `profileFnFor({ type: "bullet", ... })` sets the profile's override; setting it back to the shared wording drops the override.
  - `removeEntry` with 2 profiles unpicks; `addEntry` with `historyId` picks; without one adds a history entry and picks it.
  - Review Focus 5: run `updateProfile(profileFnFor(bulletEdit))` and a concurrent `updateProfile(v => { v.answers = [...] })`; both land.
  - `sanitizePaste('<b>a</b><span style="font-size:30px">b</span><a href="javascript:x">c</a><i>d</i>')` → `"**a**bc*d*"` (Review Focus 4).
  - A render-sequence helper `latestOnly()` (exported from editor.js) drops a result that resolves after a newer one (Review Focus 3).
- [ ] **Step 2: Run** `node --test tests/editor.test.mjs`. Expected: FAIL.
- [ ] **Step 3: Implement** the dialog per the spec's layout: toolbar B, I, U, Link (Ctrl/Cmd+B/I/U/K), Undo/Redo (session stack of docs), template picker (`RESUME_TEMPLATES`), font picker (template's `fonts`), size picker (`null` = "Fit"), section/entry move buttons, "+ bullet", "+ entry" (history entries not on this profile first, then "New"). Pasted-only views show "Read this into entries" (sends the existing `parseResume` message) instead of blocks.
- [ ] **Step 4: Run** `npm test`, `node --check` each new file, `python tests/e2e.py`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(editor): block editor with live PDF preview for a profile's resume`.

---

### Task 8: Editor for tailored resumes and cover letters

**Files:**
- Modify: `src/app/editor/editor.js`, `src/app/editor/blocks.js`, `src/background.js` (`saveArtifacts` letter marks, template switch), `src/lib/letter.js` (`letterBody` strips marks), `tests/editor.test.mjs`, `tests/letters.test.mjs`

**Interfaces:**
- Consumes: Tasks 6, 7; `saveArtifacts`, `getArtifacts`, `coverLetter` messages; `letter-templates.js`.
- Produces:
  - `openEditor({ kind: "tailored", url })`: header "Resume · <Company>, <Title>"; entry fields read-only with "Fix in profile" (opens `openEditor({ kind: "profile", profileId: art.profileId })`); no "+ entry" or remove; saves `saveArtifacts({ url, tailoredDoc, tailoredTemplate, tailoredSize })`.
  - `openEditor({ kind: "letter", url })`: header "Cover letter · <Company>"; header block read-only; paragraphs, bullets, T-format rows, project blocks and lead-ins as rich blocks; template picker of the 9 letter templates. Switching to a template with the same content shape redraws (`saveArtifacts({ url, coverLetter, coverLetterTemplate })`); a different shape (rows/projects/lead-ins) asks "Rewrite the letter for this template? The AI writes it again." and on yes sends `coverLetter` with the new template.
  - Routes `#edit/tailored/<encoded url>` and `#edit/letter/<encoded url>`.
  - `letterBody()` and form text boxes get `stripMarks` text.

- [ ] **Step 1: Write failing tests:** `applyEdit` on a tailored doc refuses `field`, `addEntry`, `removeEntry` (returns the doc unchanged); a tailored edit never calls `updateProfile` (spy); `letterBody("Dear X,\n\nI built **this**.")` has no `**`; `letterToPdf` of a letter with a link adds a `/Link`; a template switch between `classic` and `modern` keeps the text, `classic` → a rows template triggers the rewrite path.
- [ ] **Step 2: Run** `npm test`. Expected: new tests FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `npm test`, `python tests/e2e.py`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(editor): edit tailored resumes and cover letters in place`.

---

### Task 9: Entry points, Documents, Career hub

**Files:**
- Modify: `src/app/views/profile.js`, `src/app/views/documents.js`, `src/app/views/job-detail.js`, `src/sidepanel/sidepanel.js`, `src/app/app.css`, `src/sidepanel/sidepanel.css` (or its stylesheet)

**Interfaces:**
- Consumes: `openEditor` (Tasks 7, 8).
- Produces:
  - Career hub: "Edit resume" button at the top of the profile's sections; below it a switch "Upload my own PDF instead" (`ownPdf`; locked on with the unrenderable note when the migration set it); the one-time card "Your resume is now built from your profile. Open the editor to check it." with "Open editor" (clears `builtNoteSeen`). The profiles design's "doesn't match" note shows only when `ownPdf` is on.
  - Documents: each profile's resume card shows the built PDF (thumbnail via the same preview) with Edit, Preview, Download; uploaded PDFs move under "Uploaded" with "Read again"; each tailored file gets "Edit".
  - Job page: "Edit" next to the tailored resume and the cover letter "ready" lines.
  - Side panel: "Edit" next to Tailor and Cover letter results; opens `chrome.windows.create({ url: chrome.runtime.getURL("src/app/app.html#edit/tailored/" + encodeURIComponent(url)), type: "popup", width: 1200, height: 860 })` (letter: `#edit/letter/...`). The panel doesn't attach by itself afterwards; Re-add does.

- [ ] **Step 1: Write failing e2e checks** in `tests/e2e.py` (a new "editor" section, made-up profile data):
  - Career hub → Edit resume opens the dialog; typing into a bullet updates the stored profile view within 2s and the preview iframe's `src` changes.
  - Switching template to Jake's changes the preview; the built resume autofill uploads (Greenhouse mock) is the edited one (file size differs from before, `pdfText` via a page fetch contains the new bullet).
  - Job page → Edit on a tailored resume: the entry title field is not editable; editing a bullet saves `tailoredEdited: true`; the profile view's bullet is unchanged.
  - A link added with Ctrl+K produces `/URI` in the stored tailored PDF.
  - Side panel Edit opens a window whose URL has `#edit/tailored/`.
  - With one profile and no edits, the Career hub shows the one-time note once.
- [ ] **Step 2: Run** `python tests/e2e.py`. Expected: the new checks FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `npm test` and `python tests/e2e.py`. Expected: ALL PASSED.
- [ ] **Step 5: Docs:** `CLAUDE.md` (an "Editor and templates" section: marks, doc, templates, built resumes in IndexedDB, option C routing, getResumeFile order; update the Tailoring and "Dashboard and resume data" lines about `profile.resumePdf` being what autofill uploads); `docs/privacy.html` (built resume PDFs are stored in the extension's local database; fonts are bundled). Run `npm test` (store.test pins).
- [ ] **Step 6: Commit** `feat(editor): open the editor from the Career hub, Documents, job pages and the side panel`.
