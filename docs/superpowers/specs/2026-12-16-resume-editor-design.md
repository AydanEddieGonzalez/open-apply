# Resume and cover letter editor, with templates

Full design. Third of the five pieces agreed on 2026-12-15 (after the tailoring split and degree filter, PR #19, and multiple profiles, PR #20). Still to come: Settings.

## Why

Seeing a resume or cover letter today means downloading it or opening it in a new tab, and changing it means editing plain text with no idea how the page will look. The owner wants:
- one pop-up where you type and see the real PDF beside it, updating as you go;
- formatting tools (font, size, bold, italic, underline, link);
- resume templates you pick the way you already pick cover letter templates, with Jake's resume as a must and other common single-column ones beside it.

## Goals

- **One editor pop-up** for three kinds of document:
  - a profile's resume;
  - a job's tailored resume;
  - a job's cover letter.
- **Live preview:** the left side is the editor, the right side is the real PDF that autofill will upload. It's rebuilt about half a second after typing stops, and shows the page count ("1 page" or "2 pages").
- **Formatting:**
  - bold, italic, underline and link, inside bullets, the summary and letter paragraphs;
  - for the whole document: font (one of the template's allowed fonts) and base size.
- **Resume templates**, single column only. Picked in the editor. Each profile keeps its default (`profile.template`, already stored by the profiles work).
- **Where an edit lands (the owner picked option C):**
  - Editing **a profile's resume** changes that profile. Facts (title, company, dates, school, degree) change in the shared history, so they're fixed everywhere. Bullet wording becomes this profile's own wording. Order and which entries show are this profile's picks.
  - Editing **a job's tailored resume or cover letter** changes only that job's copy. It's marked as hand-edited, so automatic re-tailoring never overwrites it (today's `tailoredEdited` rule).
- **Built, not uploaded:** once the editor ships, a profile's resume is built from its entries and its template, as the profiles design decided. The uploaded PDF is only where the entries were read from. This retires the "doesn't match" note from the profiles work.
- **Opened from:**
  - the Career hub (Edit resume);
  - Documents (the profile resume, and each tailored file);
  - a job's page (Edit next to the tailored resume and the cover letter);
  - the side panel (Edit next to Tailor and Cover letter). It opens the dashboard's editor in its own window, because the panel is too narrow.

## Non-goals

- Two-column or sidebar resume templates. They read badly in applicant tracking systems, and the owner said single column only.
- Free-form layout (moving text anywhere, images, photos, colors per word).
- Editing an uploaded PDF itself. We build our own PDF from the entries.
- Real-time collaboration, version history beyond one Undo stack per editor session, spell check beyond the browser's own.

## Anti-goals

- **Lying.** The editor is the user's own words, so anything they type is theirs. But nothing automatic (tailoring, templates, links) may add an employer, date, skill or metric. `TRUTH_RULE` stays in every prompt. A link the AI adds must already appear in the profile or resume text (today's `realLink` rule).
- **A form and the resume disagreeing.** What the preview shows is exactly what autofill uploads, and the sections Workday's "My Experience" fills match the resume's entries (the profiles anti-goal still holds).
- **A one-job tweak leaking into every resume.** Job edits never touch the profile.
- **Unreadable PDFs.** Every template's text stays selectable and in reading order, with no text drawn as images, so applicant tracking systems read it.
- **Breaking current users.** Someone who never opens the editor keeps getting a correct resume uploaded (see Rollout).

## Constraints

- No build step, no runtime dependencies. The PDF writer (`src/lib/pdf.js`) stays dependency-free.
- Everything stays in `chrome.storage.local`; nothing leaves the browser. Fonts are bundled files in the extension, never fetched.
- Chrome shows a PDF inside an extension page from a blob URL in an `<iframe>`; that's the preview. No PDF.js.
- UI copy short and conversational, no em dashes.
- Font licenses must allow bundling: CMU Serif (Computer Modern Unicode) is under the SIL Open Font License, which does.

## Approaches considered

- **1. A document made of blocks, with the live PDF beside it (picked).** The left side looks like a document, but each line knows what it is: section heading, an entry's heading line, a bullet, the summary, a letter paragraph. Formatting lives inside a line. Each edit maps to exactly one entry, which makes option C reliable. Adding an entry or bullet is a "+" button, not typing a new heading.
- **2. One free-form text box.** You type anything, and OpenApply works out the entries from the text afterward. It feels freer, but reading the edits back into entries is guesswork, and a renamed heading or merged line breaks option C.
- **3. Edit right on the rendered page.** You click into the preview and type there. That needs a second layout engine in HTML that matches the PDF exactly. It's the most work, and the two would drift apart.

The owner picked 1.

## Design

### The editor pop-up

A large `<dialog>` in the dashboard (same family as the cover letter pop-up in `letter-form.js`), about 90% of the window:

```
┌ Resume · Data Science ─────────── Template: Jake's ▾  Font ▾  10.5 ▾  ✕ ┐
│ B I U 🔗   Undo Redo                  │  ┌────────────────────┐          │
│ EXPERIENCE                            │  │  (live PDF page)   │          │
│ Data Intern · Acme · Jun–Aug 2026     │  │                    │          │
│  • Built churn model in **Python**…   │  │                    │          │
│  + bullet                             │  └────────────────────┘          │
│ + entry                               │                  1 page ✓        │
└───────────────────────────────────────┴──────────────────────────────────┘
```

- **Header:** what's being edited ("Resume · Data Science", "Resume · Acme, Data Intern", "Cover letter · Acme"), the template picker, font, size, close.
- **Saving:** edits save as you go, the same moment the preview rebuilds. There's no Save button. Closing the pop-up keeps everything. Undo and Redo cover this session.
- **Blocks (resume):**
  - **Header:** name and contact line, read-only here, with "Edit in Career hub". These are shared facts and live on the Personal info page.
  - **Summary:** one rich-text paragraph, optional.
  - **Sections:** Education, Experience, Projects, Skills, then the profile's Other sections, in the profile's order. A section can be moved up or down, and hidden for this profile.
  - **Entries:** a heading line split into its fields (title, company, location, dates for a job; degree, school, dates, GPA for a school; name, tech, dates for a project). Fields are plain text, with no bold or links. Below it are bullets, each a rich-text line. Entries can be moved up or down, and removed from this profile. "+ entry" offers the history's entries not on this profile first, then "New".
  - **Skills:** one line per group ("Languages: Python, SQL") or a plain list, as the profile has them.
- **Blocks (cover letter):** the header (read-only), then paragraphs and bullets as rich-text blocks, using the existing template structure: T-format rows, project blocks, lead-ins. The template picker shows the 9 existing cover letter templates.
- **Formatting toolbar:** B, I, U and Link (a small pop-over with the URL). Keyboard shortcuts are Ctrl/Cmd+B, I, U, K. A link must be `https://` or `mailto:`. Pasting keeps only bold, italic, underline and links, as plain text plus those marks.
- **Page fit:** the bottom right says "1 page" in green, or "2 pages" with "Fit to one page", which steps the size down to the template's floor (today's auto-shrink, now visible). It never cuts content.
- **Side panel:** "Edit" opens `app.html#edit/<kind>/<id>` in a popup window (`chrome.windows.create({ type: "popup" })`), where the same dialog fills the window. The panel picks up the result through storage (the file is re-attached only when the user presses Re-add).

### Inline formatting in stored text

Formatting is stored as light marks inside the existing text so every reader keeps working:
- `**bold**`, `*italic*`, `__underline__`, `[text](https://…)`.
- The resume text format (`## ` sections, `### ` entries, `- ` bullets) is unchanged. Marks only appear inside bullet, summary and paragraph text.
- One shared helper (new, `src/lib/marks.js`) parses marks into runs (`{ text, bold, italic, underline, href }`), turns runs back into marks, and strips marks for places that need plain text: autofill text boxes, form text areas, `letterBody()`, the AI prompts' inputs where formatting is noise.
- Tailoring keeps formatting: `applyBullets` carries a bullet's marks over when the AI's rewrite contains the same marked words; otherwise the bullet comes back unformatted. The AI never adds marks.
- Profile data: bullets in the shared history and profile overrides may now carry marks. `syncDerived` and the autofill rules strip them.

### PDF writer additions (`src/lib/pdf.js`)

- **Runs:** layout and wrapping work on runs instead of plain strings, so one line can mix regular, bold, italic and bold italic. Width tables exist for each style.
- **Italic:** the built-in families have obliques and italics (Helvetica-Oblique, Helvetica-BoldOblique, Times-Italic, Times-BoldItalic, Courier-Oblique, Courier-BoldOblique). Their widths match the upright ones for Helvetica and Courier; Times italic needs its own width table.
- **Underline:** a thin line under the run, at the font's underline position.
- **Links:** a `/Link` annotation with `/URI` over the run's box. Link text is drawn as normal text, underlined only if the template says so.
- **Embedded font (for Jake's):** CMU Serif Roman, Bold, Italic and Bold Italic as TrueType files bundled under `src/fonts/`. The writer embeds the whole file (`/FontFile2`), with widths read from the font's `hmtx` and `cmap` tables by a small dependency-free reader, and WinAnsi encoding like the built-in fonts. Each family is embedded only when used. Subsetting is left out to keep the code small; a resume PDF grows by the font files' size (expected well under 2 MB with four styles). If that turns out too large, embed only Roman and Bold and draw Jake's italics in Roman (builder's call after measuring).
- **Small caps headings** (Jake's section titles): drawn as capitals at two sizes.
- `resumeLayoutInfo` and the one-page fill used by tailoring work the same with every template.

### Resume templates (`src/lib/resume-templates.js`, new)

Same shape as `letter-templates.js`: an id, a name, a one-line blurb, and a `look`. `tests/` loops over every template (one page with a sample resume, text extractable in order, every font and style renders).

| id | Name | Look |
|---|---|---|
| `jakes` | Jake's | CMU Serif, centered name in large small caps, contact line with links, section titles in small caps with a full-width rule under them, entry heading on two lines (bold title and dates right-aligned; italic company and location right-aligned), tight bullets |
| `classic` | Classic | Times, centered name, rules under section titles, one-line entry headings. Close to today's Times output |
| `modern` | Modern | Helvetica, name on the left, bold section titles, one-line headings with dates right-aligned. Close to today's default output |
| `compact` | Compact | Helvetica at a smaller base size with tight spacing, for people with a lot of experience |
| `minimal` | Minimal | Helvetica, no rules, generous spacing, light section titles |

- A `look` sets: font family (or a list the user can choose from), base size and floor, margins, name style, section title style, entry heading layout (one line or two), bullet style, rule on or off, and how links show.
- The template the profile had nothing set for: `modern` if the uploaded resume read as sans serif, `classic` if serif (today's `detectResumeFont` picks the same way), so a current user's first built resume looks like their own font.

### Where edits go (option C)

- **Profile resume:** every edit goes through `updateProfile(fn, { profileId })`, the lens from the profiles work:
  - entry fields → the shared history entry (fixing a date fixes it in every profile);
  - bullet text → this profile's bullet override for that entry (a bullet edited back to the shared wording drops the override, as "Use the shared wording" does);
  - order, hide, remove → this profile's picks;
  - "+ entry → New" → a new history entry, picked by this profile;
  - summary, section order and hidden sections → this profile (new fields `summary`, `sectionOrder`, `hiddenSections` on the profile).
- **Tailored resume:** the editor works on a structured copy kept on the job's artifacts (`tailoredDoc`: the same blocks, built from `tailoredText` on first open). Saving writes `tailoredDoc`, regenerates `tailoredText` and `tailoredPdf`, and sets `tailoredEdited: true`. The template and font used are kept on the artifacts (`tailoredTemplate`), so a later profile template change doesn't redraw a hand-edited resume.
- **Cover letter:** the editor edits `coverLetter` (text with marks) and saves with `coverLetterEdited: true`. `coverLetterTemplate` already exists.

### What autofill uploads (rollout)

- After this ships, the resume autofill uploads for a profile is built from its entries and template. It's built on demand and cached on the profile (`builtPdf`, rebuilt when the entries, overrides, template or font change).
- A tailored resume still wins for its job, as today.
- **Existing users:** their profile has no template yet. The first time a resume is needed, OpenApply picks the template from their font (above), builds the resume, and uses it. The Career hub shows once: "Your resume is now built from your profile. Open the editor to check it." with Open editor.
- **Keep my own PDF (my call):** a profile can turn on "Upload my own PDF instead" (Career hub, below the resume). Then autofill uploads the uploaded PDF, as before, and the profiles design's "doesn't match" note comes back for that profile. This is for people whose resume design can't be made with a single-column template. Off by default.

### Side effects on other features

- Documents: each profile's resume card shows the built PDF with Edit, Preview and Download. Uploaded PDFs list under "Uploaded" (where entries were read from), with Read again.
- Tailoring (resume mode and CV mode) renders with the profile's template, not just its font.
- Cover letters keep using `letter-templates.js` and `letterToPdf`; they gain inline marks and the embedded-font support only where a template asks for it.
- Export includes the new profile fields and artifacts fields. Fonts aren't user data and aren't exported.

### Settled after the builder check (my calls)

- **What templates render from:** structured blocks, not the `###` text. A profile resume renders from the profile view's entries (all fields, including location). A tailored resume renders from `tailoredDoc`, which resume-mode and CV-mode tailoring now produce directly (the AI still only returns bullets and order, so its contract doesn't change). `tailoredText` stays, generated from the blocks, for readers that want text. Text-only sources keep today's text renderer, styled by the template as far as positions allow: whole-text tailoring of a pasted-only resume, and older `tailoredText` artifacts with no `tailoredDoc` (opening one in the editor builds `tailoredDoc` from its text once).
- **A job's copy can't change facts.** In a tailored resume, the entry heading fields (title, company, dates, school, degree) are read-only with "Fix in profile", which opens the profile's editor. Bullets, bullet order and the summary are editable. Entries can't be added or removed in a job copy. This keeps the uploaded resume and the form autofill types in agreement. CV-mode tailoring still chooses which entries appear, as today.
- **Section order, hidden sections and summary** change the PDF and `view.resumeText` (so the AI reads what the resume says). They don't change what autofill fills: Workday's "My Experience" and Education keep filling from the profile's picks, since a hidden section on the page doesn't make the form's required section optional.
- **Characters the fonts can't draw:** a profile whose name or text has characters WinAnsi can't draw (today's `unrenderableChars` rule in `resumePdfFor`: the name line, or more than 5 characters) keeps uploading its own PDF automatically ("Upload my own PDF instead" turns on for it, with the note "Your resume uses characters our PDF fonts can't draw, so we'll keep uploading your own PDF."). A Unicode font is out of scope.
- **Pasted-only profiles** (resume text, no entries) keep today's behavior: their uploaded PDF if there is one, else today's text render. The editor opens with "Read this into entries" (the existing resume reader, AI or the no-key path) before it can edit.
- **One page:** "Fit to one page" is on by default for every resume, built or tailored, so autofill keeps uploading one page as today (shrinking down to the template's floor). Choosing a size by hand turns it off for that document, and the page count then shows 2 pages if it runs over. The size and the fit setting are stored per profile and per tailored copy.
- **Marks in existing text:** reading old text never invents formatting: when a profile or artifact is first read under this version, `*`, `_`, `[` and `]` in its bullets are escaped (`\*`), so `__init__` stays literal. Marks the AI writes in its output are stripped.
- **Where built PDFs live:** `builtPdf` and PDFs with embedded fonts go in the extension's IndexedDB (like the jobs cache), keyed by profile id or job key, so megabytes don't go through every page's `storage.onChanged`. `chrome.storage.local` keeps only a hash saying which build is current.
- **Font format:** CMU Serif must be TrueType (`.ttf`, `glyf` outlines) for `/FontFile2`. If only the OpenType/CFF versions are available, convert once offline and commit the TTF, keeping the OFL license file next to it.
- **Switching a cover letter's template** redraws the same text in the new look. The text is regenerated only when the new template needs a different shape (rows, projects, lead-ins), and then only after a confirm, since the AI writes it again.

## Decided by the owner

- A pop-up editor with the PDF side by side, with formatting tools (font, bold, italic, underline, link).
- Templates picked like cover letter templates, Jake's included, other common ones too, single column only, a default per profile.
- Option C: profile resume edits change the profile; job edits stay with the job.
- Approach 1: the block editor.
- (Profiles design) once the editor ships, a profile's resume is built from its entries and template.

## Left to the builder

- The exact block model and how the contenteditable lines map to runs (one contenteditable per rich line is the expected shape).
- The debounce time (about 500 ms) and how the preview iframe swaps without flicker (load the new blob in a second iframe, then swap).
- Width table data for Times italic and CMU Serif.
- The exact spacing numbers of each template, checked against a real copy of each look.
- e2e coverage: open the editor from the Career hub, type a bullet, see the preview update and the stored profile change; edit a job's tailored resume and confirm the profile didn't change; switch template; a link becomes a PDF link annotation.
