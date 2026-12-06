# OpenApply

**An open-source, bring-your-own-API-key job application copilot for Chrome.** Like Simplify, but the AI features run on your own Anthropic, OpenAI, or Gemini key, so you can tailor every resume without a subscription.

- **Autofill** standard fields (name, contact, links, education, work authorization, EEO) from your profile
- **AI resume tailoring**: rewrites your resume's bullets for each job (your sections and experiences stay as they are) and uploads it as a clean, ATS-friendly PDF. Or add a **CV** with everything you've done, and each tailored resume is built from your strongest, most relevant experiences for the job, filling exactly one page
- **AI answers** for custom questions ("Why do you want to work here?", dropdowns, yes/no)
- **Cover letters** generated per job in a set format (your resume's header, a named greeting when OpenApply knows who to address, an opening, proof with numbers, a closing, "Best,"), uploaded or pasted into the form
- **Match score** with strengths, gaps, and an apply/stretch/skip verdict
- **Auto-apply queue**: paste a list of job links, and it opens, tailors, and fills each one in turn
- **Review gate**: it **stops before submit** by default. Nothing gets sent until you click Submit on the page, or press **Submit application** in the side panel and confirm
- **Tracker** with statuses and CSV export
- **Outreach**: finds people to write to about a job (a recruiter, the likely hiring manager, someone on the team, alumni of your school) with your AI's web search, each with the page they were found on. It drafts a short email to each, opens it in Gmail for you to send, and tracks who you emailed, follow-ups, and replies
- **Inbox check** (opt-in): once an hour, your AI reads replies from companies you applied to and moves the job in your tracker (Screen, Interviewing, Offer, or Rejected). Every move is flagged "Checked by AI" and can be undone
- **Dashboard** with Matches, Jobs, Autopilot, Tracker, Documents, and Profile, plus a daily streak and keyword match on every job

Jobs come from public community internship and new-grad lists (updated daily) and from companies you follow, read live from their public Greenhouse, Lever, and Ashby job boards. No account and no server.

Built-in support: **Greenhouse, Lever, Ashby, Workday (beta)**. Other sites work in best-effort generic mode once you allow it.

## Install from the Chrome Web Store

Coming soon: the store link goes here once the listing is live.

## Install (developer mode)

1. Clone this repo (or download the ZIP and unzip it).
2. Open `chrome://extensions`, turn on **Developer mode** (top right).
3. Click **Load unpacked** and pick the `open-apply` folder.
4. The dashboard opens on install. Pin OpenApply and click its icon any time to open the side panel on a job page.

## Setup (about 5 minutes)

The dashboard's Home page has a checklist for all of this.

1. **AI key** (Profile → Settings): paste a key and hit **Test**.
   - Anthropic: [console.anthropic.com](https://console.anthropic.com)
   - OpenAI: [platform.openai.com](https://platform.openai.com)
   - Gemini: [aistudio.google.com](https://aistudio.google.com) (has a free tier)
   Model names are editable, so you can switch to newer models without waiting for an update.
2. **Resume** (Documents → New Resume): upload your PDF. Your AI key reads it once and fills Work Experience, Education, Projects, and Skills on your profile. It copies what's there and adds nothing. Edit anything on the Profile page.
3. **Personal info**: work authorization and EEO answers ("Decline to self-identify" by default).
4. **Job preferences**: roles, job types, categories, locations, and companies to follow. These drive Matches.
5. **Behavior** (Profile → Settings): pick what runs automatically.

## Using it

**One job:** open a posting, open the side panel, click **Autofill & stop for review**. Green outline = filled from your profile, purple = written by AI, yellow = needs you. Check it, then submit.

**Finding jobs:** **Matches** shows one recommended job at a time. **Jobs** has search and filters. Each job shows the description, requirements at a glance, the skills you already have, and how many of its keywords your resume covers, with **Tailor my resume** right there.

**Many jobs:** use **Add to Autopilot** on any job (or paste links on the Autopilot page) and hit **Start Autopilot**. For each job, OpenApply opens the posting, goes to the form, tailors your resume, fills everything, and waits. When you submit, it logs the application and moves to the next one. Use **Skip** to pass on a job.

**Auto-submit** (Autopilot page or Settings → Behavior) lets queue mode submit on its own when no required field is left empty. It's off by default, and "I agree / I certify" checkboxes are never ticked unless you turn that on separately.

## Honesty guardrails

Every prompt tells the model never to invent employers, titles, dates, skills, tools, or metrics. It can reorder, rephrase, and emphasize what's already in your resume and "extra context". Questions it can't answer truthfully are left blank and highlighted for you. Tailoring also returns notes listing which requirements you *don't* appear to meet, so you can decide whether to apply.

## Privacy

- Your profile, resume, keys, and tracker live only in `chrome.storage.local` on your machine.
- AI requests go **directly** from your browser to the provider you picked. There's no OpenApply server.
- Export (Settings → Data) leaves your API keys out.
- With Inbox check on, OpenApply reads your Gmail's unread list on your machine, and only emails that look like replies about your applications, from companies in your tracker, are sent to your AI provider. It never writes to Gmail.
- Job listings are plain GET requests for public postings (GitHub raw files and the ATS job-board APIs). Nothing about you is sent.

The full privacy policy: [aydaneddiegonzalez.github.io/open-apply/privacy.html](https://aydaneddiegonzalez.github.io/open-apply/privacy.html).

## Site notes

| Site | Status | Notes |
|---|---|---|
| Greenhouse | ✅ | Classic, new boards, and embedded iframes |
| Lever | ✅ | Waits for Lever's resume parser before filling |
| Ashby | ✅ | Handles Ashby's Yes/No button questions |
| Workday | 🧪 Beta | You sign in or create the account yourself. Fills each step, can advance in queue mode, always stops on Review. Repeating "Add work experience" sections depend on Workday's own resume parsing |
| Other sites | ⚙️ | Settings → Data → "Allow on all sites", then "Try OpenApply on this page" |

LinkedIn Easy Apply isn't supported on purpose, since automating it violates LinkedIn's terms and can get accounts restricted.

## Development

```
src/
  background.js        service worker: LLM calls, tailoring, queue runner, tracker
  lib/llm.js           Anthropic / OpenAI / Gemini clients
  lib/prompts.js       all prompts (tailor, cover letter, questions, match)
  lib/pdf.js           dependency-free resume/letter PDF writer
  lib/storage.js       chrome.storage helpers (profile, documents, tracker, queue, streak)
  lib/jobs.js          job sources: community lists, followed companies, ATS description fetchers, local ranking
  lib/keywords.js      local skill keyword matching
  lib/resume.js        structured resume sections <-> resume text
  lib/inbox.js         Inbox check parsing: Gmail feed and print view, matching emails to tracked jobs, move rules
  lib/inbox-run.js     one Inbox check run: feed -> local match -> AI -> tracker move
  app/                 dashboard (app.js router, ui.js helpers, views/*.js)
  content/core.js      field discovery, label detection, option matching, React-safe setters
  content/adapters/    one file per site (greenhouse, lever, ashby, workday, generic)
  content/content.js   fill pipeline, review banner, submit detection, auto-run
  sidepanel/           on-page copilot UI
```

No build step and no dependencies. Edit, then hit reload on `chrome://extensions`.

**Tests**
```bash
node --test tests/*.test.mjs        # PDF writer, keywords, resume sections, job sources, streak
pip install playwright && python3 -m playwright install chromium
python3 tests/e2e.py                 # extension in Chromium: mock Greenhouse + Lever forms, job feed, dashboard
```

**Store release**
```bash
npm run package                      # dist/open-apply-<version>.zip, the Chrome Web Store upload
python3 store/make_assets.py         # store screenshots and promo tile into store/assets/
python3 tests/render_icons.py        # toolbar icons and the store icon, after editing src/icons/logo.svg
```
Listing text and permission justifications are in `store/listing.md`. The privacy policy and landing page are `docs/privacy.html` and `docs/index.html` (GitHub Pages).

Adding a site means writing an adapter in `src/content/adapters/` (see `lever.js` for a small one), registering it in `manifest.json`, and adding its host to `isSupportedHost` in `background.js`.

## License

MIT
