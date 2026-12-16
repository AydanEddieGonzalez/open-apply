# Multiple profiles (one shared history)

Full design. Second of the five pieces agreed on 2026-12-15 (after the tailoring split and degree filter, PR #19). Still to come: the resume editor and templates, then Settings.

## Why

People apply to more than one kind of job. Someone applying to product and data science roles keeps a product resume and a DS resume, and wants different skills, different experience emphasis, and different job preferences for each. Today OpenApply has one profile, so every application, tailored resume, and match uses the same resume and the same preferences.

## Goals

- **Several named profiles** ("Product", "Data Science"). Each has its own:
  - resume (the PDF uploaded and tailored from);
  - picks from the shared history (which jobs, projects, schools, and other items appear, in what order);
  - bullet wording, per entry, when it differs from the shared wording;
  - skills;
  - job preferences (roles, job types, categories, locations, remote);
  - cover letter defaults (and later, its resume template);
  - notes for the AI (today's `extraContext`).
- **One shared history**: every job, project, school, and other item the user has. Facts (title, company, dates, location, school, degree) live there once; fixing a date fixes it everywhere.
- **Shared everywhere** (facts about the person, not the kind of job): name, contact info, links, address, work authorization and sponsorship, EEO answers, salary and start date, Common answers, followed companies, job site passwords.
- **Choosing a profile:**
  - Autopilot asks which profile to use at Start when there's more than one, with "Best fit for each job" as the default.
  - The side panel has a profile switcher, preset to the profile that best fits the job.
  - The dashboard's Apply and job pages use the job's best-fit profile, which the user can change.
- **Matches and alerts** search with every profile's preferences. Each job shows which profile fits it, and Matches can be narrowed to one profile.
- **The tracker records the profile used** for each application.
- **Making a profile is uploading a resume**: "New profile", name it, upload that resume. OpenApply reads it, matches each entry to the shared history, adds what's new, and picks those entries for the profile.
- **Nothing changes for someone with one profile**: no switcher, no extra steps, same screens.

## Non-goals

- Separate personal details per profile (different names, emails, or work authorization).
- Separate tracker, queue, or Outreach per profile. They're shared, with a profile tag.
- Sharing profiles between users or devices (export/import still covers everything).
- The resume editor and templates (next design). This design only stores the template choice per profile.

## Anti-goals

- **A form and the resume disagreeing.** If the DS resume shows three jobs, the Workday "My Experience" section filled for that application shows the same three.
- **Lying.** A profile only picks and rephrases what's in the history. Tailoring keeps `TRUTH_RULE`, and nothing in a profile can add an employer, date, or skill that isn't in the history or that profile's own uploaded resume.
- **Breaking autofill for current users.** The migration is silent and lossless, and every code path that reads `profile` keeps working.
- **Wrong facts on forms.** A profile hiding the current job must not make "Current employer" blank. Facts come from the history, not the profile's picks.

## Constraints

- No build step, no runtime dependencies. All data in `chrome.storage.local`; nothing leaves the browser.
- Export includes profiles and still never includes API keys or passwords.
- Content scripts get the profile through the `getProfile` message (without `resumePdf`, `cv`, `answers`). That stays the only way.
- Read-modify-write goes through `withLock` (`updateProfile` and a new `updateProfiles`).
- UI copy short, no em dashes.

## Approaches considered

- **A. Shared history plus a view per profile (picked).** Entries get stable ids. A profile stores picks, bullet overrides, skills, preferences, resume, and defaults. `profileView(base, profile)` builds the same profile object every reader uses today. Autofill rules, tailoring, sections, fit, and prompts keep working, just handed the active profile's view.
- **B. Full copies with linked facts.** Each profile owns its sections, kept in step by a sync step. Simpler to read, but every fact fix has to spread to the copies, and that's where bugs hide.
- **C. Every reader understands profiles.** About 40 files change, and fill logic that already works gets put at risk.

The user picked A.

## Design

### Data

`profile` (storage key, unchanged name) stays the **base**: shared personal fields and the **shared history**:
- `education`, `experience`, `projects`, `other`: each entry gains a stable `id` (e.g. `"x-" + random`), given once and never reused.
- `skills`: the union of every profile's skills (the history's skill list).
- `cv` merges into the history (see CV below).
- `preferences.companies` (followed companies) stays here, shared.

New storage key `profiles`:

```
profiles: {
  active: "p-1",           // the profile the dashboard shows and the fallback everywhere
  list: [{
    id: "p-1",
    name: "My profile",
    picks: { education: [ids], experience: [ids], projects: [ids], other: [ids] },  // order = resume order
    bullets: { [entryId]: ["...", "..."] },   // this profile's wording; absent = the history's bullets
    skills: [{ label, items[] }],
    preferences: { roles, jobTypes, categories, locations, remote },
    resumeDocId: "doc-...",  // a Documents resume; absent = none uploaded
    letter: { ...LETTER_DEFAULTS },  // cover letter defaults (today's settings.letter)
    template: null,          // resume template id (used by the editor design)
    notes: "",               // notes for the AI (today's extraContext)
    createdAt,
  }]
}
```

New module `src/lib/profiles.js` (pure, unit-tested):
- `profileView(base, profile)`: the profile object readers use today. Sections are the picked entries in pick order, with the profile's bullets where set. `skills`, `preferences` (plus the base's `companies`), `extraContext` (= `notes`), and the resume come from the profile. **Flat facts** (`school`, `degree`, `major`, `gpa`, `gradMonth`, `gradYear`, `currentCompany`, `currentTitle`) come from the **whole history** (`syncDerived` over the history), so hiding a job never blanks "Current employer". `resumeText` is built from the view's sections (`profileToResumeText`). The view carries `profileId` and `profileName`.
- `profileForJob(job, profiles)`: the best-fit profile id for a job. A profile whose role matches the title as a whole word wins; else the best `relevance(job, prefs)`; ties go to `active`.
- `matchEntry(history, kind, entry)`: an existing history entry that is the same thing (experience: company + title; education: school + degree; projects: name; other: heading + first item), case- and punctuation-insensitive.
- `mergeResumeIntoHistory(base, profile, parsed, { onlyProfile })`: the uploaded resume is the newest source, so it wins:
  - Matched entries take the resume's facts (a "Present" that became "May 2026" updates the history, as an upload does today); new entries are added.
  - The profile's picks become exactly the resume's entries, in its order. Entries no longer on it stay in the history, unpicked (they show under "Not on this profile").
  - Bullets: with one profile (`onlyProfile`), the resume's bullets go into the history. With more, they become this profile's `bullets` where they differ from the history's.
  - The profile's `skills` become the resume's (keeping skills the user added by hand, as `keepOwnSkills` does today); new skills are added to the history's.
- `defaultProfileFromBase(base, settings, documents)`: the migration (below).

### Which profile a request uses

Background resolves the profile with `profileFor({ url, tabId })`, in this order:
1. The Autopilot run's choice for this item (`item.profileId`), when the tab is the queue tab or the item's parked tab.
2. The job's own choice (`artifacts.profileId`), set when the user picks a profile in the side panel or on the job page.
3. `profileForJob` on the job's saved info (title, and the posting when saved).
4. `profiles.active`.

The first time a job is tailored, filled, or scored, the resolved id is saved as `artifacts.profileId`, so later requests for that job (Tailor then Autofill) can't land on different profiles when preferences change in between. The side panel and job page show that saved choice.

Every handler that reads the profile for a job uses it: `getProfile` from a content script (by `contentUrl(sender)`), `tailor`, `coverLetter`, `answerQuestions`, `matchScore`, `getResumeFile` (the profile's resume PDF), `outreachDraft`. Extension pages asking `getProfile` with no job get the active view; with `{ profileId }` they get that view. Handlers that write facts (`learnAnswer`, contact info) write to the base.

### Autopilot

- **Start** with more than one profile opens a small choice: "Use: Best fit for each job / Product / Data Science". The choice is saved on each pending item as `profileId` (best fit resolves per item at Start, so the list shows it).
- Each queue row shows its profile as a small tag, changeable from the row's menu.
- Add best matches scores each job with its best-fit profile's view and tags the picks with it.

### Side panel

- With more than one profile, the header shows a profile switcher, preset by `profileFor` for the tab's job.
- Switching saves `artifacts.profileId` for this job. A tailored resume or cover letter made with another profile shows as stale (the existing `tailoredStale` path, since the resume body changes) and Tailor makes a new one.
- Autofill, Tailor, Cover letter, and the AI answers all use the chosen profile.
- **Re-add resume / Re-add cover letter** buttons (agreed in brainstorming) put the current file back into the form's upload box, for when a site's parser wiped it or the user swapped files. They use the existing `oa:attach`.

### Career hub (Profile page)

- With more than one profile, a switcher sits at the top: "Profile: Data Science ▾", plus "New profile".
- **Shared facts** (personal info, authorization, EEO, salary, links) show once, labeled "Shared by all profiles".
- **Experience, Education, Projects, Other** show the profile's picks first, in order, and below them "Not on this profile" (collapsed): history entries this profile doesn't show, each with "Add to this profile". Each picked entry has "Remove from this profile" (never deletes from the history) and drag to reorder.
- Editing an entry's facts (title, company, dates) edits the history: every profile sees it. Editing its bullets edits this profile's wording, with "Use the shared wording" to drop the override. With one profile, bullets edit the history directly (no override).
- Deleting from the history lives in the entry's menu, "Delete everywhere", with a confirm, since it removes the entry from every profile.
- **Skills and job preferences** are this profile's.
- **New profile**: name it, then "Upload a resume" (recommended) or "Start from a copy of <current profile>". The upload runs `parseResume` and `mergeResumeIntoHistory`, then switches to the new profile.
- Rename and delete live in the switcher's menu. The last profile can't be deleted. Deleting a profile never deletes history entries or documents.

### Documents

- A resume document gains `profileId`. Each profile has its own default resume (`isDefault` per profile). Uploading a resume while a profile is shown offers "Use for <profile>" (default) or "New profile from this resume".
- `profile.resumePdf` (the base mirror) goes away from the base; the view carries the profile's resume as `resumePdf`, so autofill's upload path is unchanged.
- **CV**: an uploaded CV merges into the shared history without picking anything.

### Tailoring

- **Default: the profile's entries only.** Tailoring rewrites the bullets of the profile's picked entries and keeps its length (today's structure-locked mode, run on the profile's view). A DS resume never gains a job the user left off it.
- **Opt-in: "Tailor from my whole history"** (today's `settings.tailorFromCv`, renamed): the CV mode, given the whole history with the profile's picks ranked first, built to one full page.
- Stale checks (`tailoredMode`, `tailoredBody`) work per job as today; the job's profile is part of what makes the body.

### When a profile's entries and its PDF disagree

Adding, removing, or reordering a profile's entries (or copying a profile) can leave its uploaded PDF showing something else, while autofill fills Workday's sections from the entries.
- **Until the resume editor ships:** autofill still uploads the profile's PDF (or the tailored one). The Profile page shows "Your resume PDF doesn't match this profile's entries" with Tailor and Upload. A copied profile keeps the same `resumeDocId` and shows that note once its entries change.
- **Once the editor ships** (next design): a profile's resume is built from its entries and its template, and the uploaded PDF is only where the entries were read from. That keeps them in step for good.
- How "doesn't match" is decided: the picks' ids and order (plus overridden bullets) differ from what they were when the PDF was read in (`resumeSnapshot`, saved on the profile at upload).

### Matches, Jobs, alerts, fit

- `matchesPrefs` and `relevance` take the union: a job passes if any profile's preferences pass, and its relevance is the best over profiles. Each card and row shows the best-fit profile's name when there's more than one profile.
- Matches gets a profile filter ("All profiles" / each), saved per visit.
- Alerts use the union, and the notification text is unchanged.
- The quick fit and the AI fit score use the job's profile (`profileFor`), and the cache key includes `profileId` and that profile's resume hash.
- The degree filter uses the **history's** highest degree (all profiles share one education).

### Tracker and Outreach

- `upsertApplication` records `profileId` when a job is tracked from a fill or submit. The tracker shows the profile's name on each row and its detail, and can filter by it.
- Outreach drafts use the job's profile.

### Cover letter defaults

The `coverLetter` handler saves the options used as the **job's profile's** `letter` (not `settings.letter`). Autofill's letters use the job's profile's defaults. Settings → Cover letters edits the profile currently shown in the dashboard, labeled with its name when there's more than one.

### Migration

On first read after the update (`getProfiles`, inside the `profiles` lock, checked again so a concurrent save is never overwritten):
- History entries get ids.
- One profile "My profile" picks every entry in its current order, with no bullet overrides. It takes `skills`, `preferences` (minus `companies`), `extraContext` (as `notes`), the default resume document (`resumeDocId`), and `settings.letter` as `letter`.
- `profile.cv` entries merge into the history unpicked (with the history's own entries winning on match).
- No downgrade support (Chrome offers none): the migration removes the base's `skills`, `preferences` (except `companies`), `extraContext`, and `resumePdf`. `getDocuments`' older migration from `profile.resumePdf` runs before this one, so it keeps working.

### Export and import

Export adds `profiles`. Import of an old export (no `profiles`) runs the same migration. Passwords and keys stay out, as today.

## Decided by the user

- Shared history that every profile draws from (approach A).
- Per profile: resume, skills, experience emphasis, job preferences.
- Autopilot lets you pick the profile when there's more than one; the side panel has a profile switcher.
- Shared: personal info, contact, authorization, EEO, salary and start date, Common answers, passwords; followed companies.
- Bullet wording can differ per profile; facts are shared.
- Making a profile is uploading that resume; the first upload is the first profile.
- Autofill's repeatable sections use the profile's picks (the form matches the resume).
- Tailoring uses the profile's entries by default; "Tailor from my whole history" is opt-in (decided after the builder check).
- Until the editor ships, a profile whose entries no longer match its PDF shows a note with Tailor and Upload; after it, the resume is built from the entries and template (decided after the builder check).
- Matches and alerts search with every profile's preferences, tagging each job with its best-fit profile; the tracker records the profile used.
- The side panel gets Re-add resume / Re-add cover letter buttons.

## My calls (correct any)

- Notes for the AI (`extraContext`) are per profile: they're usually about the kind of job ("I'm moving into product").
- Flat facts (current employer, school, degree, graduation) come from the whole history, not the profile's picks.
- Autopilot's default is "Best fit for each job".
- A CV merges into the history, and "Tailor from CV" becomes "Tailor from my whole history".
- The degree filter uses the history's highest degree.
- The last profile can't be deleted, and deleting a profile never deletes history or documents.
- Re-uploading a resume to a profile: the resume wins (facts update the history, picks become its entries, leftovers stay in the history unpicked).
- The best-fit profile is saved on the job the first time it's used.
- No downgrade support; the migration removes the moved fields from the base.
- A letter written for a job updates that job's profile's defaults; Settings → Cover letters edits the profile shown.

## Left to the builder

- Id format, exact module boundaries inside `profiles.js`, and the lock layout (`profiles` lock next to `profile`).
- Matching tolerances in `matchEntry` beyond case and punctuation.
- Copy for the new controls (short, no em dashes), and where the profile tag sits on cards and rows.
- e2e: a two-profile run (Autopilot best fit picks a different resume for two jobs; a side panel switch re-tailors; a DS-only job fills Workday sections from the DS picks).
