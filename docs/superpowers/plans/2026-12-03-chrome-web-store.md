# Chrome Web Store Launch Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Everything an Unlisted Chrome Web Store submission needs: the new logo, a privacy policy and landing page on GitHub Pages, listing text with permission justifications, scripted screenshots and promo tile, and a one-command upload zip.

**Architecture:** No change to how the extension runs. New static pages in `docs/` (served by GitHub Pages), a new `store/` folder for listing text, asset and packaging scripts, and generated images. One new test file, `tests/store.test.mjs`, ties the policy, listing, zip, and icons to the code so they can't drift apart.

**Tech Stack:** Plain HTML/CSS for pages; Node 24 built-ins (`zlib.deflateRawSync`, `zlib.crc32`, `node:test`) for the zip and tests; Python Playwright (already used by `tests/e2e.py` and `tests/render_icons.py`) for icons and screenshots.

**Spec:** `docs/superpowers/specs/2026-12-03-chrome-web-store-design.md`

## Global Constraints

- No runtime dependencies and no build step for the extension (product rule 6). Scripts may only use Node built-ins and the Playwright already used by the tests.
- No competitor names (e.g. "Simplify") in the store listing, the pages, or `manifest.json`. The README may keep its comparison. (The `SimplifyJobs/...` feed URLs in `storage.js` are data sources, not copy, and stay.)
- No em dashes in user-facing copy (owner preference). Short, conversational copy.
- Brand green `#17804F`, dark `#0f6a40`, light `#d4eee0`. Logo: 32×32 grid, rounded square `rx="8"`.
- JS style: 2-space indent, double quotes, semicolons.
- Screenshots and the tile use made-up people and companies only. Never Aydan's name, email, or real employers.
- The privacy policy's contact email is the placeholder `CONTACT_EMAIL` until Aydan supplies a dedicated address. Packaging and the Pages launch refuse to run while it's there.
- Store limits: short description ≤ 132 characters; screenshots 1280×800; small promo tile 440×280; store icon 128×128 with the artwork inside a 96×96 area (16 px transparent padding).
- Turning on GitHub Pages and anything in the Chrome Web Store dashboard are outward actions: confirm with Aydan before doing them.

## Review Focus

1. **The privacy page drifts from the code.** Someone raises `TEXT_CAP` or flips the `showLogos` default and the policy still says the old thing. Expected: a test fails. (Task 3 pins `TEXT_CAP` and `showLogos`.)
2. **A permission is added to the manifest without a justification.** Expected: a test fails listing the missing one. (Task 4.)
3. **The zip is missing a file the manifest needs** (an icon, a content script, the side panel, a CSS file), so the store build won't load. Expected: a test checks every file the manifest references is in the zip. (Task 2.)
4. **The placeholder email ships.** Expected: `npm run package` exits non-zero with a message naming `CONTACT_EMAIL`. (Task 2.)
5. **The 16 px toolbar icon is unreadable**, or the store icon has no padding. Expected: icon sizes checked by test, and the 16 px render looked at by eye before moving on. (Task 1.)

---

### Task 1: New logo (B2) and store icon

**Files:**
- Modify: `src/icons/logo.svg` (replace)
- Modify: `tests/render_icons.py` (also write the padded store icon)
- Modify: `src/app/app.css:85` (comment describing the mark)
- Generated: `src/icons/icon16.png`, `icon48.png`, `icon128.png`, `store/assets/icon-store-128.png`
- Test: `tests/store.test.mjs` (create)

**Interfaces:**
- Produces: `pngSize(buffer) -> { width, height }` in `tests/store.test.mjs` (reads the IHDR chunk); later tasks' tests reuse it.

- [ ] **Step 1: Write the failing test** in `tests/store.test.mjs`

```js
test("icons: toolbar icons are 16/48/128 and the store icon is 128 with the new mark", () => {
  for (const s of [16, 48, 128]) assert.deepEqual(pngSize(fs.readFileSync(`src/icons/icon${s}.png`)), { width: s, height: s });
  assert.deepEqual(pngSize(fs.readFileSync("store/assets/icon-store-128.png")), { width: 128, height: 128 });
  const svg = fs.readFileSync("src/icons/logo.svg", "utf8");
  assert.match(svg, /M5\.8 18\.2 10\.2 22\.6 17\.4 15\.4/); // the check the plane takes off from
  assert.match(svg, /#17804F/i);
});
```

- [ ] **Step 2: Run it, expect FAIL** (`store/assets/icon-store-128.png` missing, old SVG path)

Run: `node --test tests/store.test.mjs`

- [ ] **Step 3: Replace `src/icons/logo.svg` with B2**

Copy symbol `p-check` from `.superpowers/brainstorm/387-1796356898/content/plane-variations.html`, inlining the `plane-top` and `plane-bottom` paths it `<use>`s (an icon file can't reference the mockup's defs). Keep the comment style of the old file: one line saying what the mark is (a check with a paper plane taking off from it) and that it's the source for the PNGs and the UI marks. Update the matching comment at `src/app/app.css:85`.

- [ ] **Step 4: Extend `tests/render_icons.py`** to also write `store/assets/icon-store-128.png`: the SVG rendered at 96×96, centered on a transparent 128×128 canvas (`<body style="margin:0;padding:16px">` in a 128×128 viewport, `omit_background=True`). Create `store/assets/` if missing. Update the docstring and the final print line.

- [ ] **Step 5: Run `python tests/render_icons.py`**, then `node --test tests/store.test.mjs`. Expected: PASS.

- [ ] **Step 6: Look at the 16 px icon** (open `src/icons/icon16.png` zoomed, and load the extension unpacked to see it in the toolbar on light and dark themes). If the plane is a blur, enlarge the plane group's `scale` (`.58`) or thicken the check, re-render, and look again. Show Aydan the result before committing.

- [ ] **Step 7: Commit**

```bash
git add src/icons tests/render_icons.py src/app/app.css store/assets/icon-store-128.png tests/store.test.mjs
git commit -m "New logo: a paper plane taking off from a check"
```

---

### Task 2: Upload zip (`npm run package`)

**Files:**
- Create: `store/zip.mjs` (dependency-free zip writer)
- Create: `store/package.mjs` (builds the upload zip)
- Modify: `package.json` (`"package": "node store/package.mjs"`)
- Modify: `.gitignore` (add `dist/`)
- Delete: `open-apply.tgz` (stray, untracked)
- Test: `tests/store.test.mjs`

**Interfaces:**
- Produces: `zip(entries: { name: string, data: Buffer }[]) -> Buffer` from `store/zip.mjs` (DEFLATE via `zlib.deflateRawSync`, CRC via `zlib.crc32`, local headers + central directory + end record; names use `/`; a fixed DOS date of 1980-01-01 so builds are reproducible).
- Produces: `packageExtension({ root = repo root, outDir = "dist" } = {}) -> Promise<string>` from `store/package.mjs`; returns the zip path `dist/open-apply-<version>.zip`. Throws `Error` with a message for: manifest and `package.json` versions differ; `docs/privacy.html` contains `CONTACT_EMAIL` (or is missing). When run as a script (`import.meta.main`, Node 24), prints the path or the error and exits 1 on error.
- Produces: `listZip(buffer) -> string[]` test helper in `tests/store.test.mjs` (walks the central directory; reads names only).
- Contents: `manifest.json`, `LICENSE`, and every file under `src/`. Nothing else.

- [ ] **Step 1: Write the failing tests**

```js
test("zip: round-trips names and contents", async () => {
  const buf = zip([{ name: "a.txt", data: Buffer.from("hello") }, { name: "dir/b.txt", data: Buffer.alloc(5000, 120) }]);
  assert.deepEqual(listZip(buf), ["a.txt", "dir/b.txt"]);
});

test("package: refuses while the privacy page still has the placeholder email", async () => {
  // Point root at a temp copy whose docs/privacy.html contains CONTACT_EMAIL.
  await assert.rejects(packageExtension({ root: tmpWithPlaceholder, outDir: tmpOut }), /CONTACT_EMAIL/);
});

test("package: refuses when manifest and package.json versions differ", async () => {
  await assert.rejects(packageExtension({ root: tmpWithVersions("0.1.0", "0.2.0"), outDir: tmpOut }), /version/i);
});

test("package: the zip has every file the manifest needs and nothing outside src", async () => {
  const names = listZip(fs.readFileSync(await packageExtension({ root: tmpReady, outDir: tmpOut })));
  const m = JSON.parse(fs.readFileSync("manifest.json", "utf8"));
  const needed = [
    ...Object.values(m.icons), m.background.service_worker, m.side_panel.default_path, m.options_page,
    ...m.content_scripts.flatMap((c) => [...(c.js || []), ...(c.css || [])]),
  ];
  for (const f of needed) assert.ok(names.includes(f), `missing ${f}`);
  assert.ok(names.includes("manifest.json") && names.includes("LICENSE"));
  assert.ok(names.every((n) => n === "manifest.json" || n === "LICENSE" || n.startsWith("src/")), "only manifest, LICENSE, src/");
});
```

`tmpWithPlaceholder`, `tmpWithVersions`, `tmpReady`: small helpers in the test that copy `manifest.json`, `package.json`, `LICENSE`, `src/` into `fs.mkdtempSync` and write a `docs/privacy.html` (with or without `CONTACT_EMAIL`), adjusting versions where asked.

- [ ] **Step 2: Run, expect FAIL** (modules don't exist). Run: `node --test tests/store.test.mjs`

- [ ] **Step 3: Implement `zip()` in `store/zip.mjs`** (store method 8 = deflate; fall back to method 0 when deflating doesn't shrink the file).

- [ ] **Step 4: Implement `packageExtension()` in `store/package.mjs`.** Walk `src/` recursively, sort names, skip nothing inside `src/`. Write to `outDir`, creating it.

- [ ] **Step 5: Run the tests, expect PASS.** Then build for real and verify with an independent unzipper:

```bash
npm run package        # expected now: exits 1 naming CONTACT_EMAIL (Task 3 adds the page with the placeholder)
python -m zipfile -t dist/open-apply-0.1.0.zip   # after the email is set: "Done testing"
```

- [ ] **Step 6: Add `dist/` to `.gitignore`, delete `open-apply.tgz`, add the npm script.**

- [ ] **Step 7: Commit**

```bash
git add store/zip.mjs store/package.mjs package.json .gitignore tests/store.test.mjs
git commit -m "npm run package: build the Chrome Web Store zip"
```

---

### Task 3: Privacy policy and landing page (GitHub Pages)

**Files:**
- Create: `docs/privacy.html`, `docs/index.html`, `docs/site.css`, `docs/_config.yml` (no `.nojekyll`: the config's `exclude` needs Jekyll)
- Test: `tests/store.test.mjs`

**Interfaces:**
- Consumes: `TEXT_CAP` (const in `src/lib/inbox-run.js`, currently 4000) and `DEFAULT_SETTINGS.showLogos` (in `src/lib/storage.js`, currently `true`). The test reads both from the source so the page can't drift.
- Produces: the page URL `https://aydaneddiegonzalez.github.io/open-apply/privacy.html` (used by Task 4 and Task 6).

- [ ] **Step 1: Write the failing tests**

```js
test("privacy page: states what the code does", () => {
  const page = fs.readFileSync("docs/privacy.html", "utf8");
  const text = page.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
  const cap = Number(fs.readFileSync("src/lib/inbox-run.js", "utf8").match(/TEXT_CAP = (\d+)/)[1]);
  assert.ok(text.includes(cap.toLocaleString("en-US")), `mentions the ${cap} character limit`);
  for (const s of ["Anthropic", "OpenAI", "Google", "Inbox check", "Gmail", "DuckDuckGo", "Limited Use", "your own key", "no server"])
    assert.ok(text.toLowerCase().includes(s.toLowerCase()), `mentions ${s}`);
  const logosOn = /showLogos: true/.test(fs.readFileSync("src/lib/storage.js", "utf8"));
  assert.ok(text.includes(logosOn ? "on by default" : "off by default"), "logo default matches the code");
  assert.match(page, /CONTACT_EMAIL|mailto:/); // placeholder until Aydan's address exists
  assert.doesNotMatch(text, /simplify/i);
  assert.doesNotMatch(text, /—/); // no em dashes
});

test("pages: design docs are kept off the site", () => {
  assert.match(fs.readFileSync("docs/_config.yml", "utf8"), /exclude:\s*\n\s*-\s*superpowers/);
  assert.match(fs.readFileSync("docs/index.html", "utf8"), /privacy\.html/);
});
```

- [ ] **Step 2: Run, expect FAIL.** Run: `node --test tests/store.test.mjs`

- [ ] **Step 3: Write `docs/privacy.html`.** Content is the bulleted list under "The policy must say" in the spec (section 2), in plain words, in that order, with: a "Last updated: <date>" line; each AI provider's privacy policy linked (anthropic.com/legal/privacy, openai.com/policies/privacy-policy, policies.google.com/privacy); the Inbox check section stating exactly what's sent (sender, subject, date, the feed snippet, and at most the newest 4,000 characters) and that it's off by default and needs a separate Gmail permission; the Limited Use sentence word for word:

> The use of information received by OpenApply will adhere to the Chrome Web Store User Data Policy, including the Limited Use requirements.

Contact: `CONTACT_EMAIL` (literally, as a `mailto:` link) and the repo's GitHub issues. Before writing each claim, confirm it in the code (the spec names where).

- [ ] **Step 4: Write `docs/index.html`** (what OpenApply does in a few lines, the new logo, "Add to Chrome" link with a placeholder `#` until the store link exists, links to the GitHub repo and the privacy page) and `docs/site.css` (shared by both pages; system font stack, brand green, readable at phone width, light and dark via `prefers-color-scheme`). `docs/_config.yml`:

```yaml
exclude:
  - superpowers
```

- [ ] **Step 5: Run the tests, expect PASS.** Open both pages locally in a browser at desktop and phone width and read the policy through once against the spec.

- [ ] **Step 6: Commit**

```bash
git add docs/privacy.html docs/index.html docs/site.css docs/_config.yml tests/store.test.mjs
git commit -m "Privacy policy and landing page for GitHub Pages"
```

---

### Task 4: Store listing text and permission justifications

**Files:**
- Create: `store/listing.md`
- Modify: `manifest.json` (`description`, ≤ 132 characters)
- Test: `tests/store.test.mjs`

**Interfaces:**
- Consumes: the privacy URL from Task 3.
- Format pinned for the test: in `store/listing.md`, the short description is the paragraph under `## Short description`; each permission gets a `### <permission or host pattern>` heading under `## Permission justifications`, exactly as written in `manifest.json` (e.g. `### storage`, `### https://jobs.lever.co/*`, `### <all_urls>`).

- [ ] **Step 1: Write the failing tests**

```js
test("listing: short description fits and matches the manifest", () => {
  const md = fs.readFileSync("store/listing.md", "utf8");
  const short = md.split("## Short description")[1].split("\n## ")[0].trim();
  const m = JSON.parse(fs.readFileSync("manifest.json", "utf8"));
  assert.ok(short.length <= 132, `${short.length} chars`);
  assert.equal(m.description, short);
});

test("listing: every permission has a justification", () => {
  const md = fs.readFileSync("store/listing.md", "utf8");
  const m = JSON.parse(fs.readFileSync("manifest.json", "utf8"));
  const all = [...m.permissions, ...m.host_permissions, ...m.optional_host_permissions];
  const missing = all.filter((p) => !md.includes(`### ${p}\n`));
  assert.deepEqual(missing, []);
});

test("listing: no competitor names, no em dashes, links the privacy page", () => {
  const md = fs.readFileSync("store/listing.md", "utf8");
  assert.doesNotMatch(md, /simplify/i);
  assert.doesNotMatch(md, /—/);
  assert.match(md, /aydaneddiegonzalez\.github\.io\/open-apply\/privacy\.html/);
});
```

- [ ] **Step 2: Run, expect FAIL.**

- [ ] **Step 3: Write `store/listing.md`** with these sections, in this order: `## Name` (OpenApply), `## Short description`, `## Full description` (what it does, bring-your-own-key, review gate: it stops at Submit unless the user turns on auto-submit for Autopilot; supported sites; open source link), `## Category`, `## Single purpose` (one sentence: helping the user fill in and track their own job applications), `## Permission justifications` (one `###` per permission; `<all_urls>` = optional, asked only when the user chooses "Try it on this page anyway"; `https://mail.google.com/*` = optional, asked only when the user turns on Inbox check), `## Data usage` (the privacy tab answers: data types handled, not sold, not used for unrelated purposes, not used for creditworthiness), `## Privacy policy URL`, `## Visibility` (Unlisted). Set `manifest.json`'s `description` to the short description, e.g. "Open-source job application copilot: autofill, AI resume tailoring, cover letters, and tracking, with your own AI key." (117 characters).

- [ ] **Step 4: Run `npm test`, expect all PASS** (the manifest change touches nothing else, but run the whole suite).

- [ ] **Step 5: Commit**

```bash
git add store/listing.md manifest.json tests/store.test.mjs
git commit -m "Store listing text and permission justifications"
```

---

### Task 5: Screenshots and promo tile

**Files:**
- Create: `store/make_assets.py`
- Create: `store/demo-greenhouse.html` (a styled, believable mock job application for a made-up company, "Northwind Labs")
- Generated: `store/assets/screenshot-1.png` … `screenshot-5.png` (1280×800), `store/assets/promo-small.png` (440×280)
- Test: `tests/store.test.mjs`

**Interfaces:**
- Consumes from `tests/e2e.py` (import it as a module; its `main()` only runs as `__main__`): `start_mock_server()`, `PAGES`, `JSON_PAGES`, `mock_anthropic`, `SETTINGS`. The script adds `store/demo-greenhouse.html` to `PAGES` at `/northwind/jobs/1` before starting the server (the handler reads `PAGES` per request). It does **not** use `e2e.PROFILE` (real name); it sets its own fictional profile: Jordan Rivera, jordan@example.com, a made-up school and employer.
- Launch flags: copy the `launch_persistent_context` arguments from `tests/e2e.py` (`channel="chromium"`, `--host-resolver-rules`, `--no-proxy-server`, proxy env stripped).

- [ ] **Step 1: Write the failing test**

```js
test("store assets: five 1280x800 screenshots and a 440x280 tile", () => {
  for (let i = 1; i <= 5; i++) assert.deepEqual(pngSize(fs.readFileSync(`store/assets/screenshot-${i}.png`)), { width: 1280, height: 800 });
  assert.deepEqual(pngSize(fs.readFileSync("store/assets/promo-small.png")), { width: 440, height: 280 });
});
```

- [ ] **Step 2: Run, expect FAIL.**

- [ ] **Step 3: Write `store/demo-greenhouse.html`** (looks like a modern job board form: company header, job title, a few standard fields, a dropdown, a yes/no question, a "Why us?" textarea, a resume upload, a Submit button) and **`store/make_assets.py`**, which:
  1. sets the fictional profile, settings, a small tracker (6 to 10 made-up applications across stages), and dismissed walkthrough state (`guide: { tour: "done", dismissed: {...all reminder ids it would show} }`) so no pop-up covers the shots;
  2. asserts in storage that `profile.firstName == "Jordan"` before taking any screenshot;
  3. takes, at a 1280×800 viewport: (1) the demo form filled, with the side panel page open beside it (render the side panel page into the right 400 px by composing two pages, or open the panel page at 400×800 and paste both into one image with Playwright's `page.set_content` of a 1280×800 layout holding the two PNGs side by side); (2) the side panel checklist; (3) Matches with a fit score; (4) Tracker board; (5) Home with "Your search" and "Up next";
  4. makes the promo tile from an inline HTML layout: the logo, "OpenApply", and a short line ("Apply faster with your own AI key"), brand green.

- [ ] **Step 4: Run `python store/make_assets.py`**, then `node --test tests/store.test.mjs`. Expected: PASS. Open every image and check: no "Aydan", no real company, no walkthrough pop-up or reminder card over the content, text readable.

- [ ] **Step 5: Show Aydan the images.** Captions on the screenshots are his call; add them only if he asks.

- [ ] **Step 6: Commit**

```bash
git add store/make_assets.py store/demo-greenhouse.html store/assets tests/store.test.mjs
git commit -m "Scripted store screenshots and promo tile"
```

---

### Task 6: Docs, then launch Pages (with Aydan)

**Files:**
- Modify: `README.md` (Install from the Chrome Web Store, with a placeholder line until the link exists; keep developer-mode install; link the privacy policy)
- Modify: `CLAUDE.md` (architecture: `docs/` pages, `store/`; commands: `npm run package`, `python tests/render_icons.py` now also writes the store icon, `python store/make_assets.py`; rule: update `docs/privacy.html` whenever data handling changes; status line: Unlisted on the store once submitted)

- [ ] **Step 1: Update README and CLAUDE.md.** Run `npm test` and `python tests/e2e.py`. Expected: all pass (e2e is untouched by this plan but must still pass with the new icons).

- [ ] **Step 2: Commit**

```bash
git add README.md CLAUDE.md
git commit -m "Docs: store listing, privacy policy, packaging"
```

- [ ] **Step 3: When Aydan has his OpenApply email:** replace `CONTACT_EMAIL` in `docs/privacy.html`, run `npm run package` (expected: prints `dist/open-apply-0.1.0.zip`), `python -m zipfile -t` it (expected: "Done testing"), commit.

- [ ] **Step 4: Ask Aydan, then turn on Pages** (branch `main`, folder `/docs`):

```bash
gh api -X POST repos/AydanEddieGonzalez/open-apply/pages -f "source[branch]=main" -f "source[path]=/docs"
```

Expected: after a minute, `https://aydaneddiegonzalez.github.io/open-apply/privacy.html` loads and `.../superpowers/` returns 404.

- [ ] **Step 5: Hand over to Aydan** the zip, `store/listing.md`, and `store/assets/` for the store dashboard (create item, upload, paste, set Unlisted, fill the privacy tab, submit).
