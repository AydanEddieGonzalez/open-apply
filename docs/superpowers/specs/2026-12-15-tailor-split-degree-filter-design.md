# Tailoring only in Autopilot + degree-level filter

Short design (two small changes). First of five pieces agreed on 2026-12-15; the others (profiles, the resume editor and templates, Settings) get their own designs.

## 1. Tailoring only in Autopilot

**Why.** `settings.autoTailor` is one switch shown in two places (Autopilot page and Settings → Applying), and `fillPage` (content.js, `wantTailor`) tailors on every fill whatever started it. Turning tailoring on "for Autopilot" turns it on for every manual Autofill too, which costs API calls and time the user didn't ask for.

**Design.**
- Two settings:
  - `autoTailor`: "Tailor in Autopilot". Shown on the Autopilot page only. Used when the fill is a queue run.
  - `tailorOnFill`: "Tailor when I autofill". Shown in Settings → Applying only. Used for the side panel's Autofill, the dashboard's Apply (`autoRun: "apply"`), and the Alt+Shift+F shortcut.
- `wantTailor` checks the switch that matches how the fill started (queue run or not). Everything else about it stays (needs a key, a resume, no fresh tailored PDF, a description).
- The side panel's Tailor button always tailors: pressing it is the request.
- Migration: a saved `settings` without `tailorOnFill` gets `tailorOnFill = autoTailor`, so existing users keep what they had. New installs: `autoTailor: true`, `tailorOnFill: false`.
- Profile page's "AI features" list (`profile.js`, "Resume tailoring") shows on when either is on.

**Tests.** Unit: the migration and defaults. e2e: a manual Autofill with only `autoTailor` on never calls the tailor endpoint; a queue run with only `autoTailor` on does; a manual fill with `tailorOnFill` on does.

## 2. Don't recommend jobs above the user's degree level

**Why.** Users shouldn't be shown jobs that require a PhD when they don't have one. Today `fit.js` notes a degree gap but nothing is filtered, and `degreesFromText` treats "PhD preferred" and "Bachelor's or PhD" as requirements.

**Goals.** Matches / For you, Add best matches, and job alerts never show a job whose *minimum* degree is above the user's. No sign of the hidden ones there. The Jobs tab (browse everything) hides them too, with a small "N hidden: require a higher degree" link that shows them, so a wrong guess can be caught.

**Non-goals.** No AI call per job (thousands of jobs, costs money). No filtering on years of experience.

**Anti-goal.** Hiding a job the user qualifies for. When unsure, show the job.

**Design.**
- Levels, low to high: None (high school or no degree) < Associate < Bachelor's < Master's (incl. MBA, M.Eng) < PhD (incl. doctorate). Every level works the same way, not just PhD: with a Bachelor's, "Master's required" jobs are hidden; with no degree, "Bachelor's required" jobs are hidden.
- `userDegreeLevel(profile)`: the highest of `profile.degree` and `profile.education[].degree`. A degree in progress (end date in the future) counts, so a PhD student sees "currently enrolled in a PhD program" internships. Education entries that hold only high school (or no degree) give None. No education and no degree at all: `null` (not filled in yet), and nothing is filtered.
- `degreeRequirement(job, text)` in jobs.js returns `{ min, preferred, equivalent }`:
  - A list's `degrees` field is the set of accepted degrees: `min` is the lowest in it.
  - From text, sentence by sentence (bullets count as sentences): a sentence with "preferred", "nice to have", "bonus", "a plus", "ideally", or under a "Preferred / Nice to have" heading is preferred; otherwise required. Degrees named together ("Bachelor's or Master's", "BS/MS/PhD") give the lowest as that sentence's level. `min` is the lowest required level.
  - "or equivalent experience" / "or equivalent practical experience" near a degree sets `equivalent: true`.
  - Titles: "PhD" in the title ("PhD Intern", "Research Scientist, PhD") sets `min: PhD`.
- A job is above the user's level when `min` > the user's level and `equivalent` is false. An `equivalent` job stays, and job-detail's glance says "PhD or equivalent experience".
- Applied in one place: a `degreeFits(job, level)` check next to `matchesPrefs`, called by Matches, `autopick.candidates`, `alerts` (`newAlertJobs`, `forYouList`), and the background's use at background.js:1572. The Jobs view filters with it and draws the hidden-count link.
- `fit.js` uses `degreeRequirement` too, so the fit score and the filter never disagree; "Asks for PhD" gaps only come from required degrees.

**Known limit.** Community list rows have no description, only a title and (often) the `degrees` field, so in Matches a PhD requirement that's only in the description isn't caught. Add best matches fetches each posting before scoring, so it re-checks with the full text and drops what's above the user's level.

**Tests.** Unit: `degreeRequirement` on required vs preferred, "or" lists, slash lists, headings, equivalent experience, titles, Microsoft "MS Excel" not a Master's; `userDegreeLevel` incl. in-progress degrees and empty profiles (no filtering); `autopick` and `alerts` skip above-level jobs.

## Approaches considered
- Tailoring: one sensible way (split the switch by how the fill started). A single switch with a "where" dropdown was considered and is no simpler.
- Degree: local parsing (picked) vs asking the AI per job (too costly at list scale) vs only using the lists' `degrees` field (misses followed companies' jobs, which have descriptions).

## Left to the builder
Exact regexes and the sentence splitter; the Jobs view link's placement and wording (short, no em dashes).
