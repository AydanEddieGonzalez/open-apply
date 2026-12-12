# Chrome Web Store listing

Text to paste into the Chrome Web Store developer dashboard. tests/store.test.mjs checks that the short description matches `manifest.json` and that every permission in the manifest has a justification here. Images are in `store/assets/` (made by `store/make_assets.py`).

## Name

OpenApply - AI Job Application Autofill, Resume Tailor & Tracker

## Short description

Open-source job application copilot: autofill, AI resume tailoring, cover letters, and tracking, with your own AI key.

## Full description

OpenApply fills in job applications for you, tailors your resume to each job, and keeps track of where you applied. It's free and open source, and the AI runs on your own Anthropic, OpenAI, or Google Gemini key, so there's no subscription and no account. No key yet? On computers that support it, OpenApply can use the AI built into Chrome instead, for free and on your computer (less accurate than a key).

What it does:
• Autofill: name, contact details, links, education, work history, work authorization, and voluntary self-identification questions, filled from your profile.
• Tailored resumes: rewrites your resume for each job using only what's true (it never invents employers, dates, or skills) and uploads it as a clean, ATS-friendly PDF in the same style as yours.
• Answers to custom questions, and cover letters written from your resume and the job post.
• Fit score: how well a job matches your resume, with strengths and gaps.
• Autopilot: line up jobs and OpenApply opens and fills each one in turn.
• Tracker: every job you save or apply to, from Applied to Offer, with a CSV export.
• Inbox check (optional, off by default): reads replies from companies you applied to in Gmail and moves those jobs forward in your tracker. Every move can be undone.
• Matches: jobs picked for you from public internship and new-grad lists and from companies you follow.

You stay in charge: OpenApply stops at the submit button so you can check everything first, unless you turn on auto-submit for Autopilot. It never ticks "I agree" or "I certify" boxes for you unless you turn that on.

Found a problem? Send feedback from the side panel or Settings: it opens an email you send yourself.

Private by design: no server and no account. Your profile, resumes, and tracker stay in your browser, and AI requests go straight from your browser to the provider you pick.

Works on Greenhouse, Lever, Ashby, Workday, SmartRecruiters, Oracle, and SAP SuccessFactors job pages, plus Amazon, Google, and Microsoft careers (beta), and on other sites when you choose "Try it anyway".

Open source (MIT): https://github.com/AydanEddieGonzalez/open-apply

## Category

Productivity (pick "Tools" or "Workflow & Planning", whichever the dashboard offers)

## Single purpose

OpenApply helps you fill in and keep track of your own job applications.

## Permission justifications

### storage
Saves your profile, resumes, job tracker, and settings in the browser. Nothing is stored anywhere else.

### unlimitedStorage
Your uploaded and tailored resume PDFs and the cached job lists (refreshed every few hours) can exceed the default storage limit.

### sidePanel
The side panel is the main interface on a job page: it shows the job, the autofill button, and what was filled.

### tabs
Opens a job in a new tab when you click Apply or run Autopilot, and reads the current tab's address so the side panel and the toolbar badge know whether you're on a supported job page.

### scripting
Adds the autofill script to a job page that was already open before OpenApply was installed or updated, and to other job sites when you choose "Try it on this page anyway".

### activeTab
Lets the keyboard shortcut and the toolbar button act on the job page you're looking at.

### alarms
Runs Inbox check once an hour when you've turned it on (it's off by default), and the job alerts check every 6 hours.

### notifications
Shows a job alert when new jobs match your roles or a company you follow. Checked every 6 hours while Chrome is open. You can turn it off in Settings or from the alert itself.

### https://api.anthropic.com/*
Sends AI requests (resume tailoring, cover letters, answers, fit scores) to Anthropic when you choose Anthropic and add your own key.

### https://api.openai.com/*
Sends AI requests to OpenAI when you choose OpenAI and add your own key.

### https://generativelanguage.googleapis.com/*
Sends AI requests to Google Gemini when you choose Gemini and add your own key.

### https://api.ashbyhq.com/*
Reads public job postings from the Ashby job boards of companies you follow.

### https://api.lever.co/*
Reads public job postings from the Lever job boards of companies you follow.

### https://boards-api.greenhouse.io/*
Reads public job postings and descriptions from the Greenhouse job boards of companies you follow.

### https://raw.githubusercontent.com/*
Reads the public, community-maintained internship and new-grad job lists hosted on GitHub.

### https://icons.duckduckgo.com/*
Shows company logos next to jobs. Can be turned off in Settings.

### https://boards.greenhouse.io/*
Fills in job applications on Greenhouse.

### https://job-boards.greenhouse.io/*
Fills in job applications on Greenhouse's newer job boards.

### https://boards.eu.greenhouse.io/*
Fills in job applications on Greenhouse (EU).

### https://job-boards.eu.greenhouse.io/*
Fills in job applications on Greenhouse's newer job boards (EU).

### https://jobs.lever.co/*
Fills in job applications on Lever.

### https://jobs.eu.lever.co/*
Fills in job applications on Lever (EU).

### https://jobs.ashbyhq.com/*
Fills in job applications on Ashby.

### https://*.myworkdayjobs.com/*
Fills in job applications on Workday, where each company has its own subdomain.

### https://*.myworkdaysite.com/*
Fills in job applications on Workday sites that use this domain.

### https://jobs.smartrecruiters.com/*
Fills in job applications on SmartRecruiters.

### https://*.oraclecloud.com/hcmUI/CandidateExperience/*
Fills in job applications on Oracle Recruiting Cloud career sites (only their application pages).

### https://*.successfactors.com/career*
Fills in job applications on SAP SuccessFactors career sites (only their career pages).

### https://*.successfactors.com/portalcareer*
Fills in job applications on SAP SuccessFactors career sites (only their career pages).

### https://*.successfactors.com/sfcareer*
Fills in job applications on SAP SuccessFactors career sites (only their career pages).

### https://*.successfactors.eu/career*
Fills in job applications on SAP SuccessFactors career sites (EU) (only their career pages).

### https://*.successfactors.eu/portalcareer*
Fills in job applications on SAP SuccessFactors career sites (EU) (only their career pages).

### https://*.successfactors.eu/sfcareer*
Fills in job applications on SAP SuccessFactors career sites (EU) (only their career pages).

### https://*.sapsf.com/career*
Fills in job applications on SAP SuccessFactors career sites on this domain (only their career pages).

### https://*.sapsf.com/portalcareer*
Fills in job applications on SAP SuccessFactors career sites on this domain (only their career pages).

### https://*.sapsf.com/sfcareer*
Fills in job applications on SAP SuccessFactors career sites on this domain (only their career pages).

### https://*.sapsf.eu/career*
Fills in job applications on SAP SuccessFactors career sites on this domain (EU) (only their career pages).

### https://*.sapsf.eu/portalcareer*
Fills in job applications on SAP SuccessFactors career sites on this domain (EU) (only their career pages).

### https://*.sapsf.eu/sfcareer*
Fills in job applications on SAP SuccessFactors career sites on this domain (EU) (only their career pages).

### https://www.amazon.jobs/*
Fills in job applications on Amazon's career site, and reads the job's description from its posting.

### https://account.amazon.jobs/*
Fills in job applications on Amazon's career site (its application pages).

### https://www.google.com/about/careers/applications/*
Fills in job applications on Google's career site (only its careers pages), and reads the job's description from its posting.

### https://apply.careers.microsoft.com/*
Fills in job applications on Microsoft's career site, and reads the job's description from its posting.

### https://jobs.careers.microsoft.com/*
Microsoft's older career site address, which sends you to the one above.

### <all_urls>
Optional, and only requested when you click "Try it on this page anyway" on a job site OpenApply doesn't support yet. Used only to fill in the application on that page.

### https://mail.google.com/*
Optional, and only requested when you turn on Inbox check. Reads the list of unread emails through your existing Gmail login, and opens only emails from companies in your tracker, to update your applications. Nothing in Gmail is changed.

## Data usage (privacy tab)

Data handled:
- Personally identifiable information: your name, email, phone, address, and links, which you enter to fill applications.
- Personal communications: only with Inbox check on, emails from companies in your tracker.
- Website content: job postings and application forms on the job pages you open.
- Authentication information: your own AI provider key, stored only in your browser and sent only to that provider.
- Health information: only the optional voluntary self-identification answers (such as disability status) that some applications ask for. They default to "I do not want to answer", are stored in your browser, and go only to the application forms you fill in.

Certifications (all true):
- I do not sell or transfer user data to third parties, outside of the approved use cases.
- I do not use or transfer user data for purposes that are unrelated to my item's single purpose.
- I do not use or transfer user data to determine creditworthiness or for lending purposes.

Remote code: No. All code is in the package.

## Privacy policy URL

https://aydaneddiegonzalez.github.io/open-apply/privacy.html

## Visibility

Unlisted (switch to Public once it holds up on real job sites).
