# No-key AI: Chrome's built-in model when there's no API key

Date: 2026-12-11. Status: draft for owner approval.

## Why

Most people who install OpenApply from the store won't have an Anthropic, OpenAI, or Google key, and won't get one on day one. Today every AI feature stops with "No API key set". The owner wants someone without a key to still get the AI features, told plainly that results are less accurate than with a key.

## Goals

- With no key for the chosen provider, AI features run on Chrome's built-in model (Gemini Nano, via the Prompt API's `LanguageModel`). It's free, needs no key, and runs on the device.
- Every result made this way says so, with a way to add a key: "Made with Chrome's built-in AI, which is less accurate than an API key." plus an "Add a key" link.
- Resume import works without a key: OpenApply reads the PDF's text itself, and the built-in model sorts it into profile sections.
- People with a key see no change.

## Non-goals

- No new paid or free cloud provider (OpenRouter, Ollama). OpenRouter still needs a key, and Ollama needs an install.
- Web search features without a key. Outreach's Find people and Add someone need a key.
- Making Nano as good as the cloud models. The note is the answer to the quality gap.

## Anti-goals (a failure even if it technically works)

- A quality drop the user isn't told about: every built-in result carries the note.
- Starting a multi-GB model download without the user's click. Chrome also requires a click for the first download.
- Anything leaving the device that didn't before. This path sends nothing anywhere.
- Weakening `TRUTH_RULE`, the eligibility rules, or the review gate. The built-in model gets the same prompts and the same post-checks (`withoutGuessedEligibility` and so on).
- Moving a tracker job on a guess. Inbox check's AI step stays key-only (below).

## Constraints (from Chrome's docs, checked 2026-12-11)

Source: developer.chrome.com/docs/extensions/ai/prompt-api (updated Oct 21, 2026) and /docs/ai/get-started.

- **Available to extensions since Chrome 138, desktop only:** Windows 10/11, macOS 13+, Linux, and Chromebook Plus. Not Android or iOS. No manifest permission is needed; the old `aiLanguageModelOriginTrial` permission has expired.
- **Hardware:**
  - 22 GB free on the Chrome profile's disk; the model is removed below 10 GB.
  - Either a GPU with more than 4 GB of VRAM, or 16 GB of RAM and 4 CPU cores.
  - An unmetered connection for the first download.
  - A machine that falls short gets `availability() === "unavailable"`.
- **"Not available in Web Workers for now."** The docs don't mention extension service workers; we assume the background service worker can't use it.
- **The first `create()` downloads the model and needs user activation** (a click on the page). Progress comes from `create({ monitor })` and `downloadprogress` events.
- **Session API:** `session.prompt(text, { responseConstraint })` accepts a JSON Schema. A session has `contextWindow` and `contextUsage`, plus `measureContextUsage()`; the size isn't documented, so measure it. Overflow drops older turns and raises `QuotaExceededError`.
- **Languages and inputs:** `expectedInputs` / `expectedOutputs` languages are en, ja, es, de, fr. Input can be text, image, or audio; there's no PDF input.
- **Project rules:** no build step, no dependencies, no server, no em dashes in UI copy, `docs/privacy.html` updated, and each new permission documented in `store/listing.md`.

## Approaches considered

1. **Built-in model as the stand-in, resume import still needs a key.** Smaller, but a no-key user starts from an empty profile.
2. **(Chosen by the owner)** **The same, plus resume import without a key.** A local PDF text reader feeds the built-in model. Some PDFs (scanned, odd encodings) can't be read, and those get a clear message.
3. **Dropped:**
   - OpenRouter free models still need an account and a key.
   - Local Ollama needs an install and settings changes: too much for most users.

## Design

### Which model runs

- `complete()` in `llm.js` picks the backend:
  1. If the chosen provider has a key, that provider, exactly as today.
  2. Otherwise, if the built-in model is `"available"`, the new `"chrome"` backend.
  3. Otherwise the same "No API key set" error as today, reworded to mention the built-in option when this computer could download it.
- `settings.provider` and `settings.keys` don't change. There's no "chrome" choice in the provider dropdown: the built-in model is the fallback, not a fourth provider. (Builder's call: this keeps keyed users untouched.)
- Results record how they were made. AI results already saved in per-job artifacts gain `madeBy: "chrome"`, so the note can show later.

### Where the model runs

**Spike result (2026-12-11, Playwright Chromium 159, a test extension):**
- `typeof LanguageModel === "function"` in the extension's background service worker.
- It's also defined in an offscreen document (reason `WORKERS` accepted).
- `availability()` answered `"unavailable"` in both, since that browser has no model.

So the background calls `LanguageModel` directly: no offscreen document and no new permission. The download still happens from a click on the Settings page (same extension origin, same model). The text below about the offscreen document is kept only as the fallback if a real Chrome turns out to differ. Whether a real download and prompt work is checked by hand at the end.

Chrome says the Prompt API isn't available in workers. So the background asks a hidden extension page:

- **Offscreen document:** `src/offscreen/ai.html` + `ai.js`, created on demand with `chrome.offscreen.createDocument` and closed after a few idle minutes. It holds one `LanguageModel` session per call (or a reused base session cloned per call; builder's call), runs the prompt, and replies. This needs the `offscreen` permission, with an entry in `store/listing.md`.
- **Spike first (Task 0):** before building on it, confirm on the owner's real Chrome (Playwright's Chromium has no model):
  1. Is `LanguageModel` available in the service worker? If so, skip the offscreen document.
  2. Is it available in an offscreen document?
  3. Which offscreen `reasons` value does Chrome accept for this (no AI reason exists)?
  4. How big is `contextWindow` on that machine?

  **If neither the worker nor offscreen works, stop and come back to the owner before building anything else (owner's decision).** A page-only fallback can't serve the dashboard's Apply or the Alt+Shift+F shortcut. Record the spike's result in this doc.

### Turning it on (the download)

- **Settings → AI:**
  - With no key, a "Chrome's built-in AI" box shows the state from `availability()`:
    - `unavailable`: "Not available on this computer" with the short reason (needs 22 GB free, a recent desktop Chrome, a strong enough computer).
    - `downloadable`: a **Turn on** button. Its click calls `create()` on that page and shows progress.
    - `downloading`: progress.
    - `available`: "On. Less accurate than an API key."
  - The key fields stay as they are.
- **Walkthrough:** the first tour step (key) adds "No key? Use Chrome's built-in AI" with the same button, when the model isn't `unavailable`.
- **Home reminder:** the "Add your AI key" reminder (`guide.js` `no-key`) becomes "Using Chrome's built-in AI. Add a key for better results" while the built-in model is on.

### Prompt fit

- Before prompting, measure with `measureContextUsage`. If it's too long, shrink the job description first (`focusDescription` in fit.js already keeps the parts that matter).
- If it's still too long, fail with: "This is too long for Chrome's built-in AI. Add an API key for this one."
- `effort`, `fast`, and `stable` (caching) are ignored on this backend.
- **JSON:** `completeJSON` keeps its parse and one retry. Passing a JSON Schema via `responseConstraint` is the builder's call per prompt; a loose `{ type: "object" }` at least keeps output parseable.

### Features without a key

| Feature | Without a key |
|---|---|
| Answer custom questions (autofill) | Built-in. Eligibility rules unchanged. The side panel's result says "less accurate" |
| Fit score | Built-in (fast call), labeled as such; quickFit still shows instantly |
| Tailored resume | Built-in for structure-locked bullets and pasted text. CV mode only if it fits the context; else the too-long message |
| Cover letter | Built-in, with the note under the letter |
| Outreach email draft | Built-in, with the note |
| Outreach Find people / Add someone | "Needs an API key (it searches the web)" |
| Inbox check (job moves) | Stays key-only. A wrong move to Rejected is too costly for a weaker model. Contact-reply marking already needs no AI |
| Resume import | Local text reading + built-in sorting (below) |
| Test key | N/A |

### Only on a click (owner's decision)

- Without a key, the automatic AI features don't run on the built-in model:
  - `autoFitScore`: the instant `quickFit` score still shows.
  - `autoTailor`.
  - Autopilot's "Add best matches" AI scoring, which uses `quickFit` instead.
- What the user clicks does run on it: Tailor, Cover letter, Get AI fit score, the AI answers in Autofill, and Draft email.
- This keeps a slow local model from piling up calls the user didn't ask for.

### Autopilot stops for review (owner's decision)

- With `autoSubmit` on, a queue run never auto-submits a form where any answer came from the built-in model. It stops at Submit like a missing field, with the item note "Check the AI answers: made without an API key".
- The fill result carries `madeBy: "chrome"` from content.js into the submit check (`mayAutoSubmit` / the queue's review status).
- With a key, nothing changes.

### The rest of the UI (builder-check call)

- Pages that check for a key today before any AI call treat "built-in model available" like a key:
  - documents.js resume import;
  - profile.js's "Add an API key" card;
  - the side panel's "Add your API key" problem;
  - job-detail.js and sidepanel.js `aiOn`.
- They read a small stored state, `aiLocal: { state, checkedAt }` in `chrome.storage.local`. Settings' box and the offscreen page write it.
- Without it, no-key users would be blocked before the fallback ever runs.

### When a key is added later (builder-check call)

- Fit scores made by the built-in model are redone with the key next time they're shown: the cached score counts as stale when `madeBy: "chrome"` and a key exists. Scores are cheap and use the fast model.
- Tailored resumes and cover letters are kept, with their note. The existing Tailor and Write again buttons redo them with the key.
- Nothing is redone silently at a cost beyond fit scores.

Copy rules:
- The note's wording is the same everywhere: "Made with Chrome's built-in AI, which is less accurate than an API key." plus an "Add a key" link to `#profile/settings`.
- Short and plain, no em dashes.

### Resume import without a key

- **`src/lib/pdftext.js`** (new): `pdfText(base64) -> string`, a dependency-free text reader.
  - It inflates FlateDecode content streams, reusing the inflate and object-stream approach in fonts.js.
  - It reads text-showing operators (`Tj`, `TJ`, `'`, `"`) inside `BT`/`ET`.
  - It maps glyphs through each font's `/ToUnicode` CMap when present (bfchar and bfrange); otherwise it takes the bytes as WinAnsi.
  - It breaks lines on `Td`/`TD`/`T*`/`Tm` moves.
- **`parseResume` without a key:**
  1. `pdfText` runs. Under ~200 readable characters (scanned, image-only, or an unreadable encoding) gives "Couldn't read the text in this PDF. Add an API key, or fill in your profile by hand."
  2. Otherwise the text goes to the built-in model with `parseResumePrompt`'s text variant (same shape, same `TRUTH_RULE`, "the resume text below" instead of "the attached PDF").
  3. If a whole resume doesn't fit the context, sort it in parts: header + education, experience, projects + skills, then merge.
- The keyed path is unchanged: the PDF goes to the provider as today.
- **Tests:** fixture PDFs made by our own `pdf.js` writer (WinAnsi), plus one hand-made PDF with a ToUnicode CMap and a compressed content stream. No real person's resume.

### Privacy and store

- **`docs/privacy.html`:**
  - Without a key, AI features run on Chrome's built-in model on your computer and nothing is sent.
  - Chrome downloads that model from Google when you click Turn on; that download is covered by Google's terms.
  - Resume text is read locally.
- **`store/listing.md`:** an `### offscreen` entry if the offscreen document is used. The listing text can say AI features work without a key on supported computers, with lower accuracy.

### Testing

- **Unit:**
  - backend choice (key → provider; no key + available → chrome; no key + unavailable → the error);
  - the too-long path;
  - `madeBy` recorded;
  - `pdfText` on fixtures;
  - no-key `parseResume`, including the unreadable-PDF message.
  - Fake `LanguageModel` and offscreen messaging in the node chrome mock.
- **e2e:** Playwright's Chromium has no model. A test-only fake `LanguageModel` is put into the offscreen page, as e2e already does with mocks. It checks that autofill answers come back with the note in the side panel, and that a no-key resume import fills the profile. Builder's call on how to inject it.
- **By hand (owner):** the spike, the real download from Settings, and one real autofill and one resume import on a real Chrome.

## Left to the builder

- Session reuse versus a session per call.
- JSON Schemas per prompt.
- The offscreen idle timeout.
- The note's exact placement in each view.
- How e2e injects the fake model.
- How `pdfText` treats Type3 fonts and odd encodings: best effort, falling back to the unreadable message.

## Open questions for the owner

None yet. The spike's answers go into "Where the model runs".
