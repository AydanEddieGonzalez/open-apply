# More job sources

Date: 2026-12-10. Status: design for review.

## Why

The owner wants more jobs to find and apply to. Today Jobs, Matches, and Autopilot's "Add best matches"
read two community lists (Simplify's Summer 2027 internships and new grad) and the companies the user
follows on Greenhouse, Lever, and Ashby.

## Goals

1. **Two more community internship lists**, on by default:
   - vanshb03's Summer 2027 list (same format as Simplify's): 1,810 internships not in Simplify's.
   - Boardsweep's Summer 2027 list (its own format): 701 more.
2. **Follow companies on Workday, SmartRecruiters, and Workable**: paste a careers link, the same way
   Greenhouse, Lever, and Ashby work today.
3. **Two general job boards**, off by default: Remotive (remote jobs) and Arbeitnow (mostly Europe).
   Both are free public JSON APIs.

## Non-goals and anti-goals

- No API keys, no server, and no new Chrome permissions. Every endpoint either allows cross-site
  reads (SmartRecruiters, Workable, Remotive, Arbeitnow) or is already in `host_permissions` (Workday).
- The same job from two lists must not show twice. (Separate openings at one company still group
  under "N openings", as today.)
- The Muse is left out: it refuses requests that don't come from its own site.

## Approaches

Picked: all three kinds of source, as the owner chose. Considered and dropped: general job boards on by
default (they're mostly full-time and remote, so they'd crowd out internships in Matches).

## Design

### Lists (`settings.jobFeeds`, src/lib/jobs.js)

- A feed gains `format`: `"simplify"` (the default; the current reader), `"boardsweep"`, `"remotive"`,
  or `"arbeitnow"`. One small reader per format maps a row to the job shape `fromCommunity` makes now:
  id, url, title, company, locations, posted, type, category, sponsorship, terms, source.
- New default feeds:

  | Feed | Format | Default |
  |---|---|---|
  | vanshb03 Summer 2027 internships | simplify | on |
  | Boardsweep Summer 2027 internships | boardsweep | on |
  | Remotive remote jobs | remotive | off |
  | Arbeitnow jobs | arbeitnow | off |

- **Existing users get the new feeds too.** Saved settings replace the default list today, so a user
  with saved settings would never see a new feed. Each default feed id the user has never had is
  appended once, and the ids are remembered in `settings.feedsSeen`, so a feed the user removed doesn't
  come back.
- **One job per posting across lists.** `loadJobs` already drops a second copy with the same `jobKey`.
  It also drops a job from a later list when an earlier list has the same company, title, and
  location. Lists are read in order, Simplify's first. Within one list, same-named rows stay separate
  openings (`groupOpenings`).
- The 6-hour cache and the 120-day age limit apply to every feed. Remotive asks for no more than a few
  calls a day, which the 6-hour cache keeps to.
- Jobs from Remotive show "via Remotive" as their source line (its terms ask for credit).

### Following on more systems (`companyFromLink`, `fetchCompanyJobs`, `fetchJobDetails`)

| System | Link pasted | List of jobs | One posting's description |
|---|---|---|---|
| Workday | `https://<tenant>.wdN.myworkdayjobs.com/<site>` (any page of it) | POST `/wday/cxs/<tenant>/<site>/jobs`, 20 per page, up to 200 jobs | the existing `fetchWorkdayPosting` |
| SmartRecruiters | `https://jobs.smartrecruiters.com/<Company>` | GET `api.smartrecruiters.com/v1/companies/<Company>/postings`, 100 per page, up to 300 | the existing `fetchSmartRecruitersPosting` |
| Workable | `https://apply.workable.com/<shortcode>` | GET `apply.workable.com/api/v1/widget/accounts/<shortcode>?details=true` (descriptions included) | from the list |

- Workday's "Posted 6 Days Ago" / "Posted 30+ Days Ago" is read as a date.
- Following works the same as today: the company's real name replaces the one guessed from the link
  when the system gives one.

### Privacy policy and store listing

- `docs/privacy.html` lists the new hosts read for public postings: the two GitHub lists already go
  through raw.githubusercontent.com, plus remotive.com, arbeitnow.com, apply.workable.com, and
  api.smartrecruiters.com (the last one is already used for postings).
- The store listing has no new permissions to justify.

## Testing

- **Unit** (tests/dashboard.test.mjs):
  - each format's reader on a small sample row;
  - the feed migration adds new defaults once and never re-adds a removed one;
  - cross-list dedupe (same company, title, and location from two lists is one job; two rows in one
    list stay two openings);
  - each new `companyFromLink`;
  - Workday's relative dates.
- **e2e:** the dashboard's Jobs page with a mocked second list and a mocked Workday company board
  (the existing GitHub feed mock, extended).

## Left to the builder

Where the per-format readers live inside jobs.js, and the exact paging limits.
