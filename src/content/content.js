// Orchestrates detection, tailoring, filling, the review gate, and auto-apply runs on a page.
(() => {
  if (window.__oaContentLoaded) return;
  window.__oaContentLoaded = true;

  const adapter = OA.pickAdapter();
  const isTop = window.top === window;
  const supported = adapter.name !== "generic";
  let running = false;
  let lastJob = null;
  // Queue runs advance multi-step forms on their own; these stop a run that isn't getting anywhere.
  const MAX_AUTO_STEPS = 15;
  let autoSteps = 0;
  const stepSignature = () => `${location.pathname}|${adapter.stepName?.() || ""}`;

  async function currentJob() {
    const scraped = adapter.getJob();
    try {
      lastJob = await OA.send("saveJob", { url: location.href, job: scraped });
    } catch {
      lastJob = scraped;
    }
    return lastJob;
  }

  function collect() {
    const root = adapter.formRoot();
    const extra = adapter.extraFields ? adapter.extraFields(root) : [];
    const base = OA.collectFields(root);
    const extraEls = new Set(extra.map((f) => f.el));
    return [...extra, ...base.filter((f) => !extraEls.has(f.el))];
  }

  // ---------------- Core fill ----------------

  async function fillPage({ auto = false } = {}) {
    if (running) return { busy: true };
    running = true;
    const banner = OA.banner({ title: "OpenApply is filling this application…", lines: ["Hang tight. Don't click around until it's done."] });
    try {
      const [settings, profile] = await Promise.all([OA.send("getSettings"), OA.send("getProfile")]);
      const job = await currentJob();
      const url = location.href;

      // 1. Tailor resume first if enabled and not done for this job yet.
      let artifacts = await OA.send("getArtifacts", { url });
      if (settings.autoTailor && !artifacts.tailoredPdf && profile.resumeText) {
        status(banner, "Tailoring your resume to this job…");
        try {
          artifacts = await OA.send("tailor", { url, job });
        } catch (e) {
          status(banner, "Tailoring failed, using your base resume: " + e.message);
        }
      }

      let fields = collect();
      const summary = { filled: 0, ai: 0, missing: [], files: [] };

      // 2. Files first (uploads can trigger resume parsing that overwrites fields).
      const fileFields = fields.filter((f) => f.kind === "file");
      let uploadedResume = false;
      for (const f of fileFields) {
        if (OA.hasValue(f)) continue;
        if (OA.isResumeField(f) || (fileFields.length === 1 && !OA.isCoverLetterField(f) && !OA.isOtherDocField(f))) {
          const file = await OA.send("getResumeFile", { url });
          if (file) {
            await OA.uploadFile(f.el, file);
            OA.mark(f.el, "filled");
            summary.files.push(file.tailored ? "Tailored resume" : "Resume");
            uploadedResume = true;
          }
        } else if (OA.isCoverLetterField(f)) {
          let cl = await OA.send("getCoverLetterFile", { url });
          if (!cl && settings.autoCoverLetter) {
            status(banner, "Writing a cover letter…");
            try {
              await OA.send("coverLetter", { url, job });
              cl = await OA.send("getCoverLetterFile", { url });
            } catch (e) {
              summary.missing.push("Cover letter (" + e.message + ")");
            }
          }
          if (cl) {
            await OA.uploadFile(f.el, cl);
            OA.mark(f.el, "filled");
            summary.files.push("Cover letter");
          }
        }
      }
      if (uploadedResume && adapter.afterResumeUploadDelay) {
        status(banner, "Waiting for the site to read your resume…");
        await OA.sleep(adapter.afterResumeUploadDelay);
        fields = collect();
      }

      // 3. Repeatable sections: one work experience / education entry per profile item.
      summary.sections = await OA.fillSections(adapter, profile, (t) => status(banner, t)).catch(() => []);
      for (const s of summary.sections) summary.filled += s.fields;
      if (summary.sections.length) fields = collect();

      // 4. Rule-based fill from profile.
      status(banner, "Filling in your info…");
      const pending = [];
      for (const f of fields) {
        if (f.kind === "file") continue;
        if (OA.hasValue(f)) continue;
        // Fields inside a filled section entry belong to that entry, not to the flat profile rules or the AI.
        if (f.el.closest("[data-oa-section]")) continue;
        // Consent / legal attestations are never auto-checked unless the user opts in.
        if (!settings.autoConsent && OA.isConsentField(f)) {
          continue; // left for the user
        }
        // Cover letter textareas
        if (f.kind === "textarea" && OA.isCoverLetterField(f)) {
          let cl = await OA.send("getCoverLetterFile", { url });
          if (!cl && settings.autoCoverLetter) {
            try {
              await OA.send("coverLetter", { url, job });
              cl = await OA.send("getCoverLetterFile", { url });
            } catch {}
          }
          if (cl?.text && (await OA.applyValue(f, cl.text))) {
            OA.mark(f.el, "ai");
            summary.ai++;
            continue;
          }
        }
        const v = OA.ruleValue(f, profile);
        if (v !== undefined && (await OA.applyValue(f, v))) {
          OA.mark(f.el, "filled");
          summary.filled++;
        } else {
          pending.push(f);
        }
      }

      // 5. AI for everything the rules couldn't handle.
      if (settings.answerCustomQuestions && pending.length) {
        status(banner, `Answering ${pending.length} question${pending.length > 1 ? "s" : ""} with AI…`);
        for (const f of pending) {
          if (!f.options && f.readOptions) f.options = await f.readOptions();
          else if (f.kind === "combobox" && !f.options) f.options = await OA.readComboOptions(f.el);
        }
        const questions = pending.map((f) => ({
          id: f.id,
          type: f.kind,
          question: f.label || f.name || "(unlabeled field)",
          required: !!f.required,
          ...(f.options?.length ? { options: f.options } : {}),
        }));
        try {
          const { answers } = await OA.send("answerQuestions", { url, job, questions });
          const byId = new Map(answers.map((a) => [a.id, a.value]));
          for (const f of pending) {
            const v = byId.get(f.id);
            if (v !== undefined && v !== "" && (await OA.applyValue(f, v))) {
              OA.mark(f.el, "ai");
              summary.ai++;
            }
          }
        } catch (e) {
          summary.missing.push("AI answers failed: " + e.message);
        }
      }

      // 6. Highlight anything required that's still empty.
      for (const f of collect()) {
        if (f.required && !OA.hasValue(f)) {
          OA.mark(f.el, "missing");
          summary.missing.push(f.label?.slice(0, 80) || f.name || "Unlabeled field");
        }
      }

      await OA.send("filled", { url, job, summary }).catch(() => {});
      watchForSubmit(job);
      showReview(summary, settings, { auto });

      // Auto-advance / auto-submit only in queue runs, and only if nothing required is missing.
      if (auto && !summary.missing.length) {
        if (adapter.multiStep && !adapter.isReviewStep()) {
          const next = adapter.nextButton();
          if (next) {
            if (++autoSteps > MAX_AUTO_STEPS) throw new Error(`Stopped after ${MAX_AUTO_STEPS} steps. Check the form and continue yourself.`);
            const before = stepSignature();
            await OA.sleep(800);
            next.click();
            running = false;
            await OA.sleep(3000);
            // Still on the same step: the site rejected something (validation error). Don't click again.
            if (stepSignature() === before) {
              throw new Error("The site didn't move to the next step. Check the page for errors, fix them, then continue.");
            }
            return fillPage({ auto: true });
          }
        } else if (settings.autoSubmit) {
          const btn = adapter.submitButton();
          if (btn) {
            await OA.sleep(1500);
            btn.click();
          }
        }
      }
      return summary;
    } catch (e) {
      OA.banner({ title: "OpenApply hit a problem", lines: [e.message] });
      if (auto) OA.send("autoRunError", { error: e.message }).catch(() => {});
      throw e;
    } finally {
      running = false;
    }
  }

  function status(banner, text) {
    const ul = banner?.querySelector("ul");
    if (ul) ul.innerHTML = `<li>${escapeHtml(text)}</li>`;
  }

  function showReview(summary, settings, { auto }) {
    const lines = [];
    if (summary.files.length) lines.push("Uploaded: " + summary.files.join(", "));
    for (const s of summary.sections || []) {
      lines.push(`${s.label}: ${s.entries} of ${s.wanted} ${s.entries === s.wanted ? "added" : "added (add the rest yourself)"}`);
    }
    if (summary.missing.length) {
      lines.push("Needs you (amber outline):");
      summary.missing.slice(0, 6).forEach((m) => lines.push("• " + m));
      if (summary.missing.length > 6) lines.push(`• …and ${summary.missing.length - 6} more`);
    }
    const willAutoSubmit = auto && settings.autoSubmit && !summary.missing.length;
    lines.push(willAutoSubmit ? "Auto-submit is on, submitting shortly." : "Review everything, then click Submit yourself.");
    const actions = [
      {
        label: "Scroll to submit",
        primary: true,
        onClick: () => adapter.submitButton()?.scrollIntoView({ behavior: "smooth", block: "center" }),
      },
    ];
    if (adapter.multiStep && !adapter.isReviewStep()) {
      actions.push({ label: "Next step + fill", onClick: async () => { adapter.nextButton()?.click(); await OA.sleep(3000); fillPage(); } });
    }
    OA.banner({
      title: "Ready for review",
      lines,
      actions,
      tally: { filled: summary.filled, ai: summary.ai, missing: summary.missing.length },
    });
  }

  // ---------------- Submit detection ----------------

  let watching = false;
  function watchForSubmit(job) {
    if (watching) return;
    watching = true;
    const onSubmitIntent = () => {
      try {
        sessionStorage.setItem("oaPendingSubmit", JSON.stringify({ url: location.href, job, t: Date.now() }));
      } catch {}
      setTimeout(checkConfirmation, 4000);
      setTimeout(checkConfirmation, 9000);
    };
    document.addEventListener(
      "click",
      (e) => {
        const btn = adapter.submitButton();
        if (btn && (e.target === btn || btn.contains(e.target))) onSubmitIntent();
      },
      true
    );
    document.addEventListener("submit", onSubmitIntent, true);
  }

  let reported = false;
  async function checkConfirmation() {
    if (reported) return;
    let pending = null;
    try {
      pending = JSON.parse(sessionStorage.getItem("oaPendingSubmit") || "null");
    } catch {}
    if (!pending || Date.now() - pending.t > 10 * 60 * 1000) return;
    if (adapter.isConfirmation()) {
      reported = true;
      sessionStorage.removeItem("oaPendingSubmit");
      await OA.send("submitted", { url: pending.url, job: pending.job }).catch(() => {});
      OA.banner({ title: "Application submitted ✓", lines: ["Logged to your OpenApply tracker."] });
    }
  }

  // Opens the application form. "here" = the form is on this page now, "navigating" = a real page
  // load is coming (the next page continues), "missing" = no form and nothing happened.
  // Single-page apps (Workday's "Apply Manually", apply modals) change the route without a page
  // load, so after the adapter says "navigating" we wait to see if the form shows up right here.
  async function reachForm() {
    const startUrl = location.href;
    const r = await adapter.goToApplication();
    if (r === true) return "here";
    if (r !== "navigating") return "missing";
    const here = await OA.waitFor(() => adapter.isApplicationPage() && collect().length >= 2, { timeout: 10000, interval: 300 });
    if (here) return "here";
    return location.href === startUrl ? "missing" : "navigating";
  }

  // ---------------- Auto-run (queue) ----------------

  async function autoRun() {
    await OA.sleep(1500);
    // The confirmation page after a submit loads in the queue tab too. Never re-open the form from it.
    if (adapter.isConfirmation()) return;
    await currentJob();
    if (adapter.needsSignIn?.()) {
      OA.banner({
        title: "Sign in to continue",
        lines: ["This site needs you to sign in or create an account.", "OpenApply will continue once you're on the application form."],
      });
      const ok = await OA.waitFor(() => !adapter.needsSignIn() && adapter.isApplicationPage(), { timeout: 10 * 60 * 1000, interval: 1500 });
      if (!ok) return;
    }
    if (!adapter.isApplicationPage()) {
      const r = await reachForm();
      if (r === "navigating") return; // the next page load picks up from here
      if (r === "missing") {
        OA.send("autoRunError", { error: "Couldn't find the application form on this page. It may have opened in a new tab." }).catch(() => {});
        return;
      }
      await OA.sleep(1500);
    }
    await OA.waitFor(() => collect().length >= 2, { timeout: 15000 });
    await fillPage({ auto: true });
  }

  // ---------------- Messages from the side panel ----------------

  // A company careers page that embeds a supported ATS form in an iframe: the iframe answers, so the
  // generic top frame must not also fill (two fills, two tailoring calls) or claim the page.
  const ATS_FRAME_RE = /^https:\/\/([a-z0-9-]+\.)*(greenhouse\.io|lever\.co|ashbyhq\.com|myworkdayjobs\.com|myworkdaysite\.com)\//i;
  const hasAtsFrame = () => [...document.querySelectorAll("iframe[src]")].some((f) => ATS_FRAME_RE.test(f.src));

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    // Only the frame that actually hosts a supported page (or the top frame) answers.
    if (!isTop && !supported) return false;
    if (!isTop && supported && !adapter.isApplicationPage()) return false;
    if (isTop && !supported && hasAtsFrame()) return false;

    if (msg.type === "oa:detect") {
      const job = adapter.getJob();
      sendResponse({
        adapter: adapter.name,
        isApplicationPage: adapter.isApplicationPage(),
        fieldCount: adapter.isApplicationPage() ? collect().length : 0,
        job,
        url: location.href,
        frame: isTop ? "top" : "iframe",
      });
      currentJob().catch(() => {});
      return false;
    }
    if (msg.type === "oa:fill") {
      (async () => {
        if (!adapter.isApplicationPage()) {
          const r = await reachForm();
          if (r === "navigating") return sendResponse({ ok: true, navigating: true });
          await OA.sleep(1200); // "missing": the user asked, so still fill whatever is on the page
        }
        const summary = await fillPage({ auto: false });
        sendResponse({ ok: true, summary });
      })().catch((e) => sendResponse({ ok: false, error: e.message }));
      return true;
    }
    if (msg.type === "oa:goToApplication") {
      adapter.goToApplication().then((r) => sendResponse({ ok: !!r }));
      return true;
    }
    if (msg.type === "oa:submit") {
      const btn = adapter.submitButton();
      if (btn) {
        btn.scrollIntoView({ block: "center" });
        btn.click();
      }
      sendResponse({ ok: !!btn });
      return false;
    }
    return false;
  });

  // ---------------- Boot ----------------

  (async () => {
    if (!isTop && !supported) return;
    checkConfirmation();
    try {
      if (supported) await currentJob();
      const { autoRun: shouldRun } = await OA.send("contentReady", { url: location.href });
      if (shouldRun && (isTop || adapter.isApplicationPage())) autoRun().catch((e) => OA.send("autoRunError", { error: e.message }).catch(() => {}));
    } catch {}
  })();

  function escapeHtml(s) {
    return String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
  }
})();
