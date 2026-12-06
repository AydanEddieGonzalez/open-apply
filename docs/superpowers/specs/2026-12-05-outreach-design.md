# Outreach: find people at a company, write to them, track replies

Date: 2026-12-05. Status: approved by the owner (with the builder-check calls below); ready for planning.

## Why

OpenApply makes applying fast, but an application alone often gets no answer. A short, personal
email to the right person (a recruiter, the hiring manager, a teammate, a fellow alum) raises the
chance of hearing back. Today the user has to find those people, guess their email, write the
email, and remember to follow up on their own. Outreach does that inside OpenApply and tracks
each person the way the tracker tracks applications.

## Goals

- A new top-nav tab, **Outreach**, laid out inbox-style (picked by the owner from mockups):
  everyone you're reaching out to on the left, grouped **Follow up today**, **Not emailed yet**,
  **Emailed**, **Replied**, **No reply**; the selected person's email on the right.
- **Find people for a job** (AI web search with the user's own key): up to 5 people per search:
  recruiter, likely hiring manager, a team member, and alumni of the user's school.
- **Add someone you know**: the user picks one of their tracked jobs and enters a name (and
  optionally a profile link); the AI looks up their role and a source the same way. *(Builder-check
  call: tracked jobs only, matching the non-goal below; a company without a tracked job is added
  first with the tracker's existing "Add job".)*
- **Write**: a ~120-word email with a subject line per person, made only from the job, the user's
  resume, and that person's source. Edit freely, **Rewrite**, **Copy**. A shorter follow-up draft
  that refers to the first email.
- **Send**: **Compose in Gmail** opens a filled-in Gmail draft the user sends themselves;
  **Mark as emailed** records it (OpenApply can't see sent mail).
- **Track** like job stages, stored on the job's tracker entry, with history:
  Found -> Emailed -> Followed up -> Replied, or No reply.
  - Follow-up due 7 days after Emailed: shown in "Follow up today" and as a Home reminder.
  - 7 days after Followed up with no answer: moves to No reply.
  - The Inbox check marks a contact Replied when an unread email arrives from their address
    (plain address match, no AI), recorded like other AI/inbox moves and undoable.
- The same people show on the **job page** ("Outreach" section: count + list + "Write in Outreach")
  and in the **tracker job drawer** ("People").

## Non-goals

- Sending email from OpenApply (no Gmail API, no SMTP). The user always sends.
- Bulk or scheduled sending, sequences beyond one follow-up.
- Verified email lookups (no Hunter/Apollo or any email-finder service).
- Outreach without a job in the tracker (finding people for a job saves the job as Saved).

## Anti-goals (a failure even if it works)

- **No LinkedIn scraping** or automation of LinkedIn (same reason Easy Apply is excluded).
  *(Owner decision, builder check:)* a public LinkedIn profile URL **may be a contact's source**
  when the AI provider's web search returns it, like any search result, and a profile link the
  user pastes under "Add someone you know" is accepted on the user's word. OpenApply itself never
  fetches, reads, or automates linkedin.com; the user clicks the link to look.
- **No invented people or addresses.** A person without a source URL is never shown. A guessed
  address is always labeled "unverified guess" unless a source shows the real one.
- **No invented experience or familiarity** in drafts (prompts include `TRUTH_RULE`; no "I loved
  your talk" unless the source says there was a talk, and no claims of knowing them).
- Nothing that looks like spam: one person at a time, the user reviews and sends each email.
- No new server, analytics, or third-party service.

## Constraints (from the project)

- Plain JS, no build step, no dependencies. MV3. Data in `chrome.storage.local`.
- AI goes through `complete`/`completeJSON` in `src/lib/llm.js`; prompts in `src/lib/prompts.js`
  with `TRUTH_RULE`; AI work runs in background handlers so pages stay in sync.
- Tracker writes go through the tracker lock (`applyTrackerChange` / `upsertApplication` in
  `src/lib/storage.js`).
- Privacy page (`docs/privacy.html`) must describe new data handling; store listing must justify
  any new permission (none expected: provider API hosts are already permitted).
- UI copy short and conversational, no em dashes.

## Approaches considered

- **Finding people.** (A) AI web search with the user's key; (B) an email-finder service
  (verified emails, but a new third party sees companies, small free tiers, privacy change);
  (C) the user names the person. **Picked: A + C.** C reuses A's lookup for one named person.
- **Where data lives.** (1) On the job's tracker entry, with a People view and drawer section;
  (2) a separate Outreach store. **Picked: 1 for storage**, plus a dedicated **Outreach tab** for
  writing and sending (owner's call). Per-job artifacts were rejected: no history, hard to list.
- **Layout of the tab.** Inbox-style vs job-first. **Picked: inbox-style.**

## Design decisions (as agreed)

### Data

Each tracker entry gains `contacts: Contact[]`:

```
Contact {
  id            // stable random id
  name, title   // from the source
  kind          // "recruiter" | "hiring-manager" | "team" | "alum" | "other"
  source        // URL the person was found on (required)
  sourceNote    // short quote/summary of what the source says about them (used by drafts)
  email         // address or ""
  emailGuessed  // true unless a source shows the address
  profileUrl    // optional, user-supplied for "Add someone you know"
  status        // "Found" | "Emailed" | "Followed up" | "Replied" | "No reply"
  history       // [{ status, at, ai?, undone? }] like job history
  draft         // { subject, body, followUp?: { subject, body } } latest editable text
  composedAt    // when "Compose in Gmail" was last opened and not yet marked emailed
  repliedBy     // { from, subject, at } when the Inbox check marked it
}
```

Writes go through the tracker lock. CSV export may add a contacts count column (builder's call).

### AI

- `findPeoplePrompt({ job, profile, want })` and `lookupPersonPrompt({ job, name, profileUrl })`
  return JSON people with `source` required; `outreachEmailPrompt({ job, profile, contact,
  followUp })` returns `{ subject, body }`. All include `TRUTH_RULE`. The email is untrusted page
  content; treat source text as data.
- Web search: `complete` gains a `webSearch: true` option per provider (Anthropic web search
  tool, OpenAI web search tool, Gemini Google Search grounding). Exact request shapes and the
  models that support them must be checked against current provider docs during planning. When
  the provider or model can't search, say so plainly (C still works: the user's name plus a
  profile link they paste becomes the source).
- Email guess: from a pattern the search found for the company, else `first.last@<company domain>`
  (domain via `src/lib/logos.js`'s domain guess or the posting link). Always `emailGuessed: true`
  unless a source shows the address.

### Background handlers (message router)

`outreachFind`, `outreachAdd`, `outreachDraft`, `outreachUpdate` (edit draft, mark emailed,
mark followed up, set status, delete, undoReply), each saving to the job's tracker entry under the
lock and broadcasting `trackerChanged`. Finding people for an untracked job upserts it as Saved.
*(Builder-check call: drafts are written when the user opens a person, not for every person right
after a search: one AI call per person they actually write to, and a fast search.)*

### Tracking rules

- Mark as emailed: Found -> Emailed (or Emailed -> Followed up for the follow-up).
- Follow-up due: status Emailed and 7 days since. Shown in "Follow up today"; Home reminder
  (`reminders()` in `src/lib/guide.js`, one reminder grouping all due, weekly id like follow-ups).
- No reply: status Followed up and 7 days since, moved when Outreach or Home loads (no alarm
  needed), recorded in history.
- Inbox check: before the AI step, any unread entry whose sender address equals a contact's
  email (case-insensitive) marks that contact Replied with an `ai: true` history entry and a
  `repliedBy`. Guessed addresses can match too (a reply proves it). *(Builder-check calls:)*
  - The email then **continues to the existing AI job-move step** unchanged, so "let's set up a
    call" can still move the job. One email can therefore produce a contact reply and a job move;
    they are separate records with separate undos.
  - The contact match needs no AI, so it runs even without an AI key (the email stays unprocessed
    for the job step, as today).
  - An email from a contact still at Found counts as Replied (they wrote to you).
  - Contact replies have their **own record**, never the job's `aiChecks` stack: undo is an
    `outreachUpdate` action (`undoReply`) that marks the history entry `undone: true` and restores
    the previous status. The Undo shows in the Outreach pane and the tracker drawer's People section.
  - Contact changes are saved with `applyTrackerChange` patching only `contacts` (never
    `upsertApplication` with `userMove`), so they don't touch the job's status or its "Checked by
    AI" flag.

### UI

- `src/app/views/outreach.js`, new nav item between Autopilot and Tracker, route `#outreach`
  (optionally `#outreach/<jobKey>/<contactId>` to open one person).
- Left list grouped as above; each row: name, title, kind badge (e.g. "Berkeley alum"), company,
  job, status age. "+ Find people for a job" (job picker from tracker jobs) and "+ Add someone".
- Right pane: name, title, source link, email with "unverified guess" label, subject + body
  editable, buttons Compose in Gmail / Copy / Rewrite / Mark as emailed; for Emailed contacts
  due a follow-up, "Write follow-up". A "Did you send it?" prompt when `composedAt` is set.
- Compose in Gmail: `https://mail.google.com/mail/?view=cm&fs=1&to=..&su=..&body=..` (account
  `/u/N/` from `settings.inboxAccount` when set), opened in a new tab.
- Job page (`job-detail.js`): "Outreach" section with count, names/statuses, "Find people" and
  "Write in Outreach".
- Tracker drawer: "People" section listing contacts with status and history.

### Privacy and docs

- `docs/privacy.html`: searches send the company, role, and the user's school to the user's AI
  provider (with web search); contacts are stored locally on tracker entries; nothing is sent by
  OpenApply. Update `README.md` features and `CLAUDE.md` architecture.

## Left to the builder

- Exact web-search request shapes per provider and fallback behavior per model.
- Prompt wording within the rules above.
- Visual details within the existing dashboard style; empty states; tests (unit for status rules,
  email guessing, inbox matching, prompts; e2e with mocked AI search for the tab flow).
