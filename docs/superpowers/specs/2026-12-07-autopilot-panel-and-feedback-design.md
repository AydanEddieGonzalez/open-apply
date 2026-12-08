# Autopilot side panel + Feedback button (short design)

## Why
- Autopilot: while a run fills jobs, the owner wants the side panel already open on the job's tab and
  showing the Autopilot (queue) tab, so Stop is one click away when something needs fixing.
- Feedback: users should be able to report a problem from inside OpenApply and have it reach the
  owner by email, like Simplify's feedback button, without breaking the "no servers" privacy rule.

## Goals / non-goals
- Goal: the first Autopilot job opens with its panel showing the Autopilot tab; later jobs in that tab
  keep it open.
- Goal: a Feedback button that opens a filled-in email to the owner, which the user sends themselves.
- Non-goal: opening the panel in tabs Autopilot creates later without a click (the "move on" tab, or a
  new tab after the queue tab was closed). Chrome only allows `sidePanel.open` during a user click.
  Those tabs keep their "!" badge.
- Anti-goal: anything sent without the user seeing it; any new server or third-party service.

## Approaches (feedback)
- **A. The user's own email sends it (picked).** Opens a Gmail draft (fallback: a mailto link) to the
  owner with the message and the details shown in the form. No server; nothing leaves unseen. Costs
  one extra click (Send).
- B. One-click send through a form service (Formspree). Rejected: a third-party server gets every
  report, a new exception to the privacy rule.

The Autopilot part has one sensible way (Chrome's click rule decides it), described below.

## Design: Autopilot panel
- Start (dashboard Autopilot page and the side panel's Queue tab) creates the run's tab itself at
  `about:blank`, opens that tab's side panel in the `tabs.create` callback (still inside the click,
  like the dashboard's Apply), then sends `queueStart` with `{ tabId }`.
- `queueStart` uses that tab as `q.tabId` (instead of `null`); `advanceQueue` already reuses a live
  `q.tabId`, so the job loads there. Without a tabId it behaves as today.
- Leaving a supported site no longer closes the panel in the running queue's tab (today only Apply
  tabs are spared).
- The panel opens on the Autopilot tab when its tab is the running queue's tab: on load, and once
  when a run starts in its tab (a `queueChanged` that makes it the queue tab). It doesn't pull the user
  back on every queue change.
- My call: the panel's "Queue" tab is renamed "Autopilot", matching the dashboard.

## Design: Feedback
- A "Send feedback" button in the side panel (footer) and in the dashboard (Settings, plus the nav's
  help area if there's room). It opens a small form: what happened (text), and a checked
  "Include details" box showing exactly what's added: OpenApply version, browser (user agent), the
  current site's address (host + path, no query) and the last error shown, when there is one.
- "Open email" opens Gmail compose (`mail.google.com/mail/?view=cm`, to the owner's address,
  subject "OpenApply feedback", the body) in a new tab; a "Use another email app" mailto link and a
  "Copy" button sit next to it.
- The owner's address is the one already in `docs/privacy.html` (`ayedgondrop@gmail.com`), kept in
  one constant.
- Never included: the profile, resume, API keys, passwords, form contents, or the full URL's query.
- `docs/privacy.html` and `store/listing.md` get a line about feedback (sent only by the user, from
  their own email).

## Left to the builder
- Exact placement and styling, following the existing panel and dashboard styles.
- Tests: queueStart with a tabId, the panel-not-closed rule for the queue tab, the feedback email
  builder (what's in it, what never is), and an e2e check that the panel shows the Autopilot tab.
