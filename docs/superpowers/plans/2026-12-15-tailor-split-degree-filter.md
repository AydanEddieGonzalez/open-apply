# Tailoring Only in Autopilot + Degree-Level Filter Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Split `autoTailor` into an Autopilot switch and a manual-fill switch, and stop recommending jobs whose minimum degree is above the user's.

**Architecture:** A new `tailorOnFill` setting (migrated from `autoTailor`) and a pure `OA.tailorSwitch(settings, inRun)` that `fillPage` uses. Degree parsing lives in `src/lib/jobs.js` as pure functions (`degreeLevelOf`, `userDegreeLevel`, `degreeRequirement`, `degreeFits`); every recommendation path (autopick, alerts, For you, `nextMatch`) takes a `degreeLevel` and drops jobs that don't fit; Jobs hides them behind a link; `fit.js` and job-detail use the same requirement so they never disagree.

**Tech Stack:** Plain JS (ES modules for lib/app, classic scripts for content), `node:test`, Playwright e2e (`tests/e2e.py`).

**Spec:** `docs/superpowers/specs/2026-12-15-tailor-split-degree-filter-design.md`

## Global Constraints

- No build step, no runtime dependencies. 2-space indent, double quotes, semicolons.
- UI copy short and conversational, no em dashes.
- New installs: `autoTailor: true`, `tailorOnFill: false`. A saved `settings` without `tailorOnFill` gets `tailorOnFill = autoTailor`.
- The side panel's Tailor button always tailors (unchanged).
- Automatic tailoring still needs a key (`settings.hasKey`), a resume, and a description (unchanged).
- Degree levels: 0 None (high school / no degree), 1 Associate, 2 Bachelor's, 3 Master's (incl. MBA, M.Eng), 4 PhD (incl. doctorate).
- No education and no degree at all: level `null`, nothing filtered. When unsure, show the job.
- No AI calls for degree detection.
- Update `CLAUDE.md` for every behavior change (it documents `autoTailor`, fit, Matches, alerts, autopick).
- Before committing the last task: `npm test` and `python tests/e2e.py` (Windows: `python`).

## Review Focus

1. An existing user who had `autoTailor: false` upgrades: both switches must read off, not `tailorOnFill` defaulting somewhere to true. (Task 1 test.)
2. The side panel's Autofill pressed inside an Autopilot tab (a queue job that stopped for review) is part of the run and follows "Tailor in Autopilot". (Task 2 test.)
3. "Bachelor's degree or higher" / "Master's or above" must give the lower level, not the higher one. (Task 3 test.)
4. A job the last alert named (`isFresh` in `forYouList`) skips the type/category filters but must still pass the degree filter. (Task 4 test.)
5. A user whose education lists only a high school sees "Bachelor's required" jobs hidden, while a user with an empty profile sees everything. (Task 3 tests.)

---

### Task 1: The two tailoring settings

**Files:**
- Modify: `src/lib/storage.js` (`DEFAULT_SETTINGS` near line 23, `getSettings` near line 134)
- Modify: `src/app/views/autopilot.js:116`
- Modify: `src/app/views/profile.js:88`, `src/app/views/profile.js:760`
- Test: `tests/storage.test.mjs`

**Interfaces:**
- Produces: `settings.tailorOnFill: boolean` (always present after `getSettings()`); `settings.autoTailor` now means "Tailor in Autopilot".

- [ ] **Step 1: Write the failing tests** in `tests/storage.test.mjs`

```js
test("tailorOnFill: new installs start off, Autopilot on", async () => {
  store = {};
  const s = await getSettings();
  assert.equal(s.autoTailor, true);
  assert.equal(s.tailorOnFill, false);
});
test("tailorOnFill: an older setup keeps what autoTailor said", async () => {
  store = { settings: { autoTailor: true } };
  assert.equal((await getSettings()).tailorOnFill, true);
  store = { settings: { autoTailor: false } };
  const s = await getSettings();
  assert.equal(s.autoTailor, false);
  assert.equal(s.tailorOnFill, false);
});
test("tailorOnFill: a saved choice is kept", async () => {
  store = { settings: { autoTailor: true, tailorOnFill: false } };
  assert.equal((await getSettings()).tailorOnFill, false);
});
```

- [ ] **Step 2: Run** `node --test tests/storage.test.mjs`. Expected: the first two new tests FAIL (`tailorOnFill` undefined).

- [ ] **Step 3: Implement.** Add `tailorOnFill: false` to `DEFAULT_SETTINGS` (comment: manual fills: side panel Autofill, dashboard Apply, the shortcut). In `getSettings`, after the merge: when the saved `settings` object exists and has no own `tailorOnFill`, set `merged.tailorOnFill = merged.autoTailor`. Change `autoTailor`'s comment to "Autopilot: tailor before filling each queued job".

- [ ] **Step 4: UI rows.**
  - `autopilot.js:116`: title "Tailor in Autopilot", description "Rewrites your resume for each queued job before filling." (key stays `autoTailor`).
  - `profile.js:760`: key `tailorOnFill`, title "Tailor when I autofill", description "When you press Autofill or Apply, rewrite your resume's bullets for the job first. Autopilot has its own switch."
  - `profile.js:88`: "Resume tailoring" shows on when `s.autoTailor || s.tailorOnFill`.

- [ ] **Step 5: Run** `npm test`. Expected: all PASS.

- [ ] **Step 6: Commit** `feat(settings): split autoTailor into Autopilot and manual-fill switches`.

---

### Task 2: fillPage picks the right switch

**Files:**
- Modify: `src/content/core.js` (add `OA.tailorSwitch`)
- Modify: `src/content/content.js:50` (`fillPage`), `:86` (`wantTailor`)
- Test: `tests/fixes.test.mjs`, `tests/e2e.py`

**Interfaces:**
- Consumes: `settings.autoTailor`, `settings.tailorOnFill` (Task 1).
- Produces: `OA.tailorSwitch(settings, inRun: boolean) -> boolean`.

- [ ] **Step 1: Write the failing unit test** in `tests/fixes.test.mjs`

```js
test("tailoring follows the switch for how the fill started", () => {
  assert.equal(OA.tailorSwitch({ autoTailor: true, tailorOnFill: false }, false), false);
  assert.equal(OA.tailorSwitch({ autoTailor: true, tailorOnFill: false }, true), true);
  assert.equal(OA.tailorSwitch({ autoTailor: false, tailorOnFill: true }, false), true);
  assert.equal(OA.tailorSwitch({ autoTailor: false, tailorOnFill: true }, true), false);
});
```

- [ ] **Step 2: Run** `node --test tests/fixes.test.mjs`. Expected: FAIL (`OA.tailorSwitch is not a function`).

- [ ] **Step 3: Implement** `OA.tailorSwitch` in core.js (`!!(inRun ? settings.autoTailor : settings.tailorOnFill)`). In `fillPage`, before `wantTailor`: `const inRun = auto || parkedTab || (await OA.send("queueRun").catch(() => false));` and replace `settings.autoTailor` with `OA.tailorSwitch(settings, inRun)`. (`queueRun` is true for the run's tab, so the side panel's Autofill in an Autopilot tab counts as the run; a parked queue tab counts too.)

- [ ] **Step 4: Run** `node --test tests/fixes.test.mjs`. Expected: PASS.

- [ ] **Step 5: e2e.** In `tests/e2e.py`:
  - `SETTINGS` (line 117): add `"tailorOnFill": True` so the Greenhouse manual-fill check at line 1113 still holds.
  - Before that Greenhouse fill: set `tailorOnFill: false` in storage, run the same side panel fill once, and `check(not any("Tailor" in c for c in llm_calls), "manual fill with only the Autopilot switch on doesn't tailor")`. Then set `tailorOnFill: true` and continue with the existing fill and its checks.
  - Before the Lever queue run (line ~1207): set `tailorOnFill: false` (keep `autoTailor: true`), record `n = sum("Tailor" in c for c in llm_calls)`, and after the fill `check(sum("Tailor" in c for c in llm_calls) > n, "Autopilot tailors with only the Autopilot switch on")`. Restore `tailorOnFill: true` after.

- [ ] **Step 6: Run** `python tests/e2e.py`. Expected: all checks pass, including the two new ones.

- [ ] **Step 7: Commit** `fix(autofill): tailor in manual fills only with "Tailor when I autofill" on`.

---

### Task 3: Degree parsing

**Files:**
- Modify: `src/lib/jobs.js` (next to `degreesFromText`, line ~867)
- Create: `tests/degree.test.mjs`

**Interfaces:**
- Produces (all exported from `src/lib/jobs.js`):
  - `DEGREE_NAMES = ["No degree", "Associate", "Bachelor's", "Master's", "PhD"]` (index = level)
  - `degreeLevelOf(s: string) -> 0..4 | null`: one degree string ("B.S. Computer Science", "MBA", "Ph.D.", "High School Diploma", "Associate of Arts"). "MS Excel"-style Microsoft products are not a Master's (reuse `degreesFromText`'s exclusion).
  - `userDegreeLevel(profile) -> 0..4 | null`: highest of `profile.degree` and every `profile.education[]` entry's `degree` (and its `school` when that names a high school). In-progress degrees count (no date check). Nothing readable: `null`.
  - `degreeRequirement(job, text = "") -> { min: 0..4 | null, preferred: 0..4 | null, equivalent: boolean }`
  - `degreeFits(job, level, text = "") -> boolean`: `true` when `level == null`, `min == null`, or `equivalent`; else `min <= level`.

`degreeRequirement` rules (the algorithm the tests pin):
1. `job.degrees` non-empty (community lists): `min` = lowest `degreeLevelOf` among them; `equivalent: false`; text is ignored.
2. Otherwise split `text` into lines, then sentences (`. ; ! ?`). A short line ending in ":" or matching a heading word is a heading: "preferred", "nice to have", "bonus", "desired" start a preferred section; "required", "minimum", "basic", "requirements", "qualifications", "must" start a required one.
3. A sentence naming degrees has the level of the lowest degree it names ("BS/MS/PhD" = 2, "Bachelor's degree or higher" = 2). It's preferred when in a preferred section or it says "preferred", "nice to have", "bonus", "a plus", "ideally", "desired"; otherwise required.
4. "or equivalent (practical|work|professional) experience", "equivalent combination", "no degree required" in any sentence: `equivalent: true`.
5. `min` = lowest required level; `preferred` = lowest preferred level.
6. Title: `\bph\.?d\b` in `job.title` with no other degree named in it: `min = 4` (unless rule 1 applies).

- [ ] **Step 1: Write the failing tests** in `tests/degree.test.mjs`

```js
import { test } from "node:test";
import assert from "node:assert/strict";
const { degreeLevelOf, userDegreeLevel, degreeRequirement, degreeFits } = await import("../src/lib/jobs.js");

test("degreeLevelOf", () => {
  assert.equal(degreeLevelOf("B.S. Computer Science"), 2);
  assert.equal(degreeLevelOf("Master of Business Administration (MBA)"), 3);
  assert.equal(degreeLevelOf("M.Eng"), 3);
  assert.equal(degreeLevelOf("Ph.D. Statistics"), 4);
  assert.equal(degreeLevelOf("High School Diploma"), 0);
  assert.equal(degreeLevelOf("Associate of Arts"), 1);
  assert.equal(degreeLevelOf("MS Excel"), null);
  assert.equal(degreeLevelOf(""), null);
});

test("userDegreeLevel: highest, in-progress counts, empty means unknown", () => {
  assert.equal(userDegreeLevel({ degree: "BS", education: [{ degree: "M.S. Data Science", end: "May 2030" }] }), 3);
  assert.equal(userDegreeLevel({ education: [{ school: "Lincoln High School", degree: "" }] }), 0);
  assert.equal(userDegreeLevel({}), null);
  assert.equal(userDegreeLevel({ degree: "", education: [] }), null);
});

test("degreeRequirement: required vs preferred", () => {
  assert.deepEqual(degreeRequirement({}, "Requirements:\nBachelor's degree in CS.\nPreferred:\nMaster's degree."), { min: 2, preferred: 3, equivalent: false });
  assert.equal(degreeRequirement({}, "Master's degree preferred. Bachelor's required.").min, 2);
  assert.equal(degreeRequirement({}, "PhD in Machine Learning is a plus.").min, null);
  assert.equal(degreeRequirement({}, "BS/MS/PhD in Computer Science.").min, 2);
  assert.equal(degreeRequirement({}, "Bachelor's degree or higher in a related field.").min, 2);
  assert.equal(degreeRequirement({}, "Master's or above required.").min, 3);
  assert.equal(degreeRequirement({}, "Proficiency in MS Excel required.").min, null);
});

test("degreeRequirement: equivalent experience, lists, titles", () => {
  assert.equal(degreeRequirement({}, "PhD or equivalent practical experience.").equivalent, true);
  assert.equal(degreeRequirement({ degrees: ["Master's", "PhD"] }, "").min, 3);
  assert.equal(degreeRequirement({ title: "Research Scientist Intern, PhD" }, "").min, 4);
});

test("degreeFits: every level, not just PhD", () => {
  assert.equal(degreeFits({}, 2, "Master's degree required."), false);
  assert.equal(degreeFits({}, 3, "Master's degree required."), true);
  assert.equal(degreeFits({}, 0, "Bachelor's degree required."), false);
  assert.equal(degreeFits({}, null, "Bachelor's degree required."), true);
  assert.equal(degreeFits({}, 2, "PhD or equivalent experience."), true);
  assert.equal(degreeFits({}, 2, "Bachelor's required. Master's preferred."), true);
});
```

- [ ] **Step 2: Run** `node --test tests/degree.test.mjs`. Expected: FAIL (functions not exported).

- [ ] **Step 3: Implement** the four functions and `DEGREE_NAMES` in jobs.js per the rules above. Leave `degreesFromText` as is (other tests use it).

- [ ] **Step 4: Run** `npm test`. Expected: all PASS.

- [ ] **Step 5: Commit** `feat(jobs): read a job's minimum degree and the user's degree level`.

---

### Task 4: Filter recommendations by degree; fit and job-detail agree

**Files:**
- Modify: `src/lib/autopick.js` (`candidates`), `src/lib/alerts.js` (`newAlertJobs`, `forYouList`)
- Modify: `src/background.js` (`checkJobAlerts` ~line 178, `nextMatch` ~line 1565)
- Modify: `src/app/views/matches.js:45`, `src/app/views/autopilot.js` (`candidates` call ~186, `scoreJob` ~152)
- Modify: `src/lib/fit.js` (`degreeOk`, `quickFit`), `src/app/views/job-detail.js:275-282`
- Test: `tests/autopick.test.mjs`, `tests/alerts.test.mjs`, `tests/fit.test.mjs`

**Interfaces:**
- Consumes: `userDegreeLevel`, `degreeRequirement`, `degreeFits`, `degreeLevelOf`, `DEGREE_NAMES` (Task 3).
- Produces: optional `degreeLevel` (number | null, default `null` = no filtering) on `candidates({...})`, `newAlertJobs({...})`, `forYouList(all, {...})`. `scoreJob` returns `{ job, score: null, ai: false, aboveLevel: true }` for a fetched posting above the level (dropped by `pickBest`, since its score is null).

- [ ] **Step 1: Write the failing tests**
  - `tests/autopick.test.mjs`: `candidates({ jobs: [{ id: "a", url: "https://x.com/a", title: "Eng", degrees: ["Master's"] }, { id: "b", url: "https://x.com/b", title: "Eng", degrees: ["Bachelor's"] }], degreeLevel: 2 })` returns only `b`; with `degreeLevel: null` returns both.
  - `tests/alerts.test.mjs`: `newAlertJobs` with a followed company's job `degrees: ["PhD"]` and `degreeLevel: 2` puts it in neither list; `forYouList` with that job marked `isFresh` and `degreeLevel: 2` leaves it out (Review Focus 4).
  - `tests/fit.test.mjs`: `quickFit` on a 200+ char description containing "Bachelor's degree required. Master's degree preferred." for a profile with `degree: "BS"` has no gap mentioning a degree; on "Master's degree required." it has the gap `"Requires a Master's"`. Existing `degreeOk` tests (fit.test.mjs:42, fixes.test.mjs:304) keep passing.

- [ ] **Step 2: Run** `npm test`. Expected: the new tests FAIL.

- [ ] **Step 3: Implement the filters.** In `candidates`, `newAlertJobs` (applied to `fresh` before splitting), and `forYouList` (applied to every job, fresh included), drop jobs where `!degreeFits(j, degreeLevel)`. List rows carry no description, so these calls pass no text.

- [ ] **Step 4: Callers pass the level.** `checkJobAlerts` and `nextMatch` (background.js), `matches.js` (`forYouList`), and `autopilot.js` (`candidates`) pass `degreeLevel: userDegreeLevel(profile)`. `nextMatch` skips jobs failing `degreeFits(j, level)` alongside `matchesPrefs`. `scoreJob` in autopilot.js re-checks with the fetched text: `degreeFits(job, userDegreeLevel(profile), text)` false gives the `aboveLevel` result above.

- [ ] **Step 5: fit and job-detail.** Re-implement `degreeOk(degrees, profile)` as: user level `null` or no readable degrees gives `null`; else lowest `degreeLevelOf(degrees)` <= user level. In `quickFit`, replace the `degreesFromText`/`degreeOk` block with `degreeRequirement(job, text)`: `min == null` adds nothing; fits gives strength `` `Asks for a ${DEGREE_NAMES[min]}, which you have` ``; `equivalent` adds nothing to gaps; above level gives gap `` `Requires a ${DEGREE_NAMES[min]}` `` and `score -= 10`. In job-detail's glance: show `DEGREE_NAMES[min]` (plus " or equivalent experience" when `equivalent`, plus " (" + `DEGREE_NAMES[preferred]` + " preferred)" when `preferred > min`), status `degreeFits(...)` or `null` when either level is unknown; hide the row when `min` and `preferred` are both null.

- [ ] **Step 6: Run** `npm test`. Expected: all PASS.

- [ ] **Step 7: Commit** `feat(matches): don't recommend jobs above your degree level`.

---

### Task 5: Jobs tab hides them behind a link; docs

**Files:**
- Modify: `src/app/views/jobs.js` (`filtered()` line 32, list drawing)
- Modify: `CLAUDE.md`
- Test: `tests/dashboard.test.mjs`

**Interfaces:**
- Consumes: `degreeFits`, `userDegreeLevel` (Task 3).
- Produces: `splitByDegree(jobs, level) -> { shown: Job[], hidden: Job[] }` exported from `src/lib/jobs.js` (pure, so it's unit-tested).

- [ ] **Step 1: Write the failing test** in `tests/dashboard.test.mjs`: `splitByDegree([{ degrees: ["PhD"] }, { degrees: ["Bachelor's"] }, {}], 2)` gives `shown.length === 2`, `hidden.length === 1`; with level `null`, nothing hidden.

- [ ] **Step 2: Run** `node --test tests/dashboard.test.mjs`. Expected: FAIL.

- [ ] **Step 3: Implement** `splitByDegree`. In `jobs.js` view: `filtered()` applies it after the other filters (before `groupOpenings`); a module `state.showAboveLevel` (default false) shows all. When `hidden.length` and not showing, draw one muted link above the list: `` `${n} hidden: require a higher degree` ``; clicking sets `state.showAboveLevel = true` and redraws, and the link becomes "Hide jobs that require a higher degree".

- [ ] **Step 4: CLAUDE.md.** Update: `autoTailor` / `tailorOnFill` in the Fill pipeline step 1 and the side panel section; a short "Degree level" paragraph under Dashboard (levels, `userDegreeLevel` null = no filter, `degreeRequirement` required vs preferred vs equivalent, where it filters: Matches, Add best matches incl. the re-check, alerts, `nextMatch`, Jobs' link; the known limit for list rows); add `tests/degree.test.mjs` to the architecture list.

- [ ] **Step 5: Verify.** `npm test` (all PASS) and `python tests/e2e.py` (all checks pass). Load the extension, open Jobs with a profile holding a Bachelor's, and confirm the hidden link appears and toggles.

- [ ] **Step 6: Commit** `feat(jobs): hide jobs above your degree behind a link; docs`.
