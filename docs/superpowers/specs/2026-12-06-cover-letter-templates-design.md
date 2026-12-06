# Cover letter templates

## Why

Today every cover letter has one shape and one look. The owner wants to pick a template per letter, each based on a well-known cover letter format, and to answer a few fixed questions before it's written: how it looks (which contact items show) and what it's about.

## Goals

- At least 8 templates. Each sets both the content shape (what the AI writes) and the PDF look.
- A fixed options form, the same for every job, shown before writing: template, header items, length, tone, focus, mention.
- Works in the dashboard's job page and the side panel.
- Autofill (no form) uses the saved defaults. The last options used become the defaults.

## Non-goals

- AI-written questions per job (option B in the discussion; maybe later as "suggest a focus").
- Color, photos, icons, or new fonts. The PDF writer stays dependency-free with Helvetica, Times, and Courier.

## Anti-goals

- Weakening `TRUTH_RULE`. Project links, names, and facts come only from the user's materials.
- A form that blocks autofill or the queue.

## Approaches

1. **Templates as data (picked).** One config entry per template (content rules + look). One assembler (`letter.js`) and one PDF layout (`pdf.js`) read it. New templates are mostly config, and tests loop over all of them.
2. Each template as its own module with its own prompt and layout. More freedom, 9x the code.
3. Look and shape chosen separately. More combinations, some of which look bad, and one more choice in the form.

## Templates

| id | Name | Shape | Look |
|---|---|---|---|
| classic | Classic | opening, 2 proof paragraphs, closing | Times, centered header |
| modern | Modern | opening, 1-2 proof paragraphs + optional bullets, closing | big name left, "Cover Letter" label, rule (today's look) |
| bullets | Bullet highlights | short intro, 3-5 proof bullets, short close | split header (name left, contact right) |
| tformat | T-format | intro, "What you need / What I bring" table (3-5 rows), close | split header, ruled two-column table |
| problem | Problem-solution | names a challenge from the posting, how they'd tackle it, proof; each body paragraph starts with a short lead-in | big name left, bold lead-ins |
| story | Story | opens with a real moment from the resume, ties it to the role | Times, centered header, roomier |
| short | Short and direct | about 150 words, 3 paragraphs | minimal header |
| sidebar | Sidebar | standard body | left column: name, contact items, top skills; letter on the right |
| projects | Project spotlight | intro, 1-2 projects (name, link, what it shows), close | minimal header, project names bold, links gray |

## Options

`settings.letter = { template, header: { email, phone, location, linkedin, github, website }, length, tone }`, saved on every write from the form.
- **length:** short (120-180 words), standard (250-350), detailed (350-450). Picking a template sets its default length.
- **tone:** formal, warm, or direct. It also picks the sign-off: Sincerely, Best, or Thanks.
- **focus** (per letter, not saved): checkboxes from `experience`, `projects`, and `skills` (`focusChoices(profile)`). Hidden without a structured resume.
- **mention** (per letter, not saved): free text up to 300 characters. The prompt says it's true because the user wrote it.

## How it's built

- `src/lib/letter-templates.js` (pure): `TEMPLATES`, `LETTER_DEFAULTS`, `letterOptions(saved, override)`, `focusChoices(profile)`, `letterHeader(profile, header)`.
- `coverLetterPrompt` takes `template` and `options`. Every template keeps `TRUTH_RULE`. The JSON adds `rows` (T-format) or `projects` (spotlight) when the template uses them.
- `assembleLetter` places paragraphs, bullets, rows, and projects per template, and drops a greeting or sign-off the AI wrote anyway. Project links are kept only if they appear in the user's profile or resume text.
- **Header:** built from profile fields filtered by the toggles. Falls back to `resumeHead` for pasted-only resumes.
  - A header is detected in saved text (`letterBody`, `letterToPdf`) either when its second line is a contact line or when the next block is a date, so any mix of toggles works.
- Plain-text conventions, so hand edits keep the layout:
  - T-format rows are `need | proof` lines under a header row.
  - A project block is name, link, then text.
  - Lead-ins are `Lead-in: text`.
- The artifact stores `coverLetterTemplate`. `saveArtifacts` rebuilds the PDF with that template, so edited letters keep their look.
- **Font:** the template's font if it sets one, otherwise the resume font.
- **UI:** `src/app/letter-form.js` (plain DOM) plus `src/app/letter-form.css`, used by both `job-detail.js` and the side panel. Templates are shown as small drawn page thumbnails.

## Left to the builder

Exact spacing, thumbnail drawing, and copy, within the conventions (short copy, no em dashes).
