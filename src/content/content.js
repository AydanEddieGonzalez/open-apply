// Orchestrates detection, tailoring, filling, the review gate, and auto-apply runs on a page.
(() => {
  if (window.__oaContentLoaded) return;
  window.__oaContentLoaded = true;

  const adapter = OA.pickAdapter();
  // Unknown sites get the extra label fallbacks in core.js; the written adapters behave as before.
  // Adapters whose forms haven't been seen live (Amazon, Google, Microsoft) say generic: true for the same.
  OA.generic = adapter.name === "generic" || !!adapter.generic;
  // City search boxes that list every town of that name: search with the state too.
  OA.cityWithState = OA.generic || !!adapter.cityWithState;
  const isTop = window.top === window;
  const supported = adapter.name !== "generic";
  let running = false;
  let lastJob = null;
  let lastFill = null; // the last fill's result on this page: { summary, step, reviewStep, at }
  // For "Didn't work on this page?": how each field was filled and a salted fingerprint of the value
  // set (never the value), so the report can tell which ones the user changed afterwards. Memory only.
  const fillTrack = new WeakMap();
  const reportSalt = crypto.getRandomValues(new Uint32Array(2)).join("-");
  // Queue runs advance multi-step forms on their own; these stop a run that isn't getting anywhere.
  const MAX_AUTO_STEPS = 15;
  let autoSteps = 0;
  // The address a job is kept under: the page's own, unless the adapter knows a steadier one
  // (SuccessFactors' address holds a session token that changes per visit).
  const jobUrl = () => adapter.jobUrl?.() || location.href;
  const stepSignature = () => `${location.pathname}|${adapter.stepName?.() || ""}`;

  async function currentJob() {
    // An adapter can add what only its site's own API has (Oracle's form page shows no description).
    const scraped = { ...adapter.getJob(), ...((await adapter.jobDetails?.().catch(() => null)) || {}) };
    try {
      lastJob = await OA.send("saveJob", { url: jobUrl(), job: scraped });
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
    // A sign-in or create-account page is never filled as the application (its password boxes would
    // be "needs you" questions). In an Autopilot run, sign in or create the account, then fill.
    if (adapter.needsSignIn?.()) {
      if (!auto) return { filled: 0, ai: 0, missing: [], files: [], notes: [SIGN_IN_FIRST] };
      if (!(await waitForSignIn("queue"))) return { signIn: true };
      await OA.waitFor(() => OA.hasFields(collect, 2), { timeout: 15000 });
      return fillPage({ auto: auto && !parkedTab });
    }
    running = true;
    OA.stopRun = false; // a new fill (Autofill, Continue, Resume) starts fresh
    progress("Filling this application…");
    const pausedNow = (summary = { filled: 0, ai: 0, missing: [], files: [], notes: [] }) => {
      progress("Paused. Press Resume to carry on from here.");
      return { ...summary, paused: true };
    };
    try {
      const [settings, profile] = await Promise.all([OA.send("getSettings"), OA.send("getProfile", { url: jobUrl() })]);
      const job = await currentJob();
      const url = jobUrl();

      // Sites that read an uploaded resume into the form (afterResumeUploadDelay) get the files first,
      // so their parser can't overwrite what's filled after it. On the others nothing reads it, so the
      // slow AI work overlaps the filling: tailoring runs while the sections and profile rules fill,
      // and a cover letter for an upload box is written while the AI answers questions. Unknown sites
      // keep the files-first order (one of them may read resumes too).
      const overlap = !adapter.afterResumeUploadDelay && !OA.generic;

      // 1. Tailor resume first if enabled and not done for this job yet.
      const artifacts = await OA.send("getArtifacts", { url });
      // Again when the profile's resume changed since (a skill or job added): the old PDF lacks it.
      // Never over a tailored resume the user edited by hand.
      const stale = artifacts.tailoredStale && !artifacts.tailoredEdited;
      // Automatic tailoring needs a key: without one it would run on Chrome's slower built-in model
      // unasked (the side panel's Tailor button still uses it).
      // Part of an Autopilot run (stepping on, a parked job, or Autofill pressed in the run's tab):
      // "Tailor in Autopilot" decides. Any other fill: "Tailor when I autofill".
      const inRun = auto || parkedTab || (await OA.send("queueRun").catch(() => false));
      const wantTailor = OA.tailorSwitch(settings, inRun) && settings.hasKey && (!artifacts.tailoredPdf || stale) && profile.resumeText;
      // Settles (never rejects) once the tailored resume is saved, or tailoring failed. The AI answers
      // and the cover letter read the tailored resume, so both wait for it.
      let tailoring = Promise.resolve();
      let tailorStarted = false;
      // Without the posting's description the AI has nothing to tailor to: use the base resume.
      if (wantTailor && !job?.description?.trim()) {
        progress("Couldn't read this job's description, so your base resume is used. Tailor it from the side panel once the posting loads.");
      } else if (wantTailor) {
        progress("Tailoring your resume to this job…");
        tailorStarted = true;
        tailoring = OA.send("tailor", { url, job }).then(
          () => {},
          (e) => progress("Tailoring failed, using your base resume: " + e.message)
        );
      }
      if (!overlap) await tailoring;

      // The cover letter, found or written once for an upload box and a text box alike: { cl, error }.
      let letter = null;
      const coverLetter = () =>
        (letter ||= (async () => {
          await tailoring;
          const cl = await OA.send("getCoverLetterFile", { url });
          if (cl?.madeBy === "chrome") OA.markLocalAI(job);
          // Writing one by itself needs a key (Chrome's built-in model only runs on a click).
          if (cl || !settings.autoCoverLetter || !settings.hasKey) return { cl };
          progress("Writing a cover letter…");
          await OA.send("coverLetter", { url, job });
          return { cl: await OA.send("getCoverLetterFile", { url }) };
        })().catch((e) => ({ cl: null, error: e.message })));

      if (OA.stopRun) return pausedNow();
      let fields = collect();
      // notes: how a list field went (Workday skills: added 5 of 8, which weren't found), for the panel.
      const summary = { filled: 0, ai: 0, missing: [], files: [], notes: [] };
      // How each field was filled, for the side panel's field checklist.
      const how = new Map();
      const markAs = (f, kind) => {
        OA.mark(f.el, kind);
        how.set(f.el, kind);
      };

      // 2. Files (first, unless overlap: uploads can trigger resume parsing that overwrites fields).
      let uploadedResume = false;
      const letterBoxes = []; // overlap: cover letter upload boxes, filled once the letter is written
      const uploadLetter = async (f) => {
        const { cl, error } = await coverLetter();
        if (error) summary.missing.push("Cover letter (" + error + ")");
        if (cl) {
          if (await OA.putFile(f, cl)) {
            markAs(f, "filled");
            summary.files.push("Cover letter");
          }
        }
      };
      const uploadFiles = async (all) => {
        const fileFields = all.filter((f) => f.kind === "file");
        for (const f of fileFields) {
          if (OA.hasValue(f)) continue;
          if (OA.isResumeField(f) || (fileFields.length === 1 && !OA.isCoverLetterField(f) && !OA.isOtherDocField(f))) {
            const file = await OA.send("getResumeFile", { url });
            if (file && (await OA.putFile(f, file))) {
              markAs(f, "filled");
              summary.files.push(file.tailored ? "Tailored resume" : "Resume");
              // e.g. the uploaded resume went instead of a tailored one its PDF font couldn't draw.
              if (file.note) summary.notes.push(file.note);
              uploadedResume = true;
            }
          } else if (OA.isCoverLetterField(f)) {
            if (overlap) {
              coverLetter(); // started now, uploaded after the AI answers
              letterBoxes.push(f);
            } else await uploadLetter(f);
          }
        }
      };
      if (!overlap) await uploadFiles(fields);
      if (uploadedResume && adapter.afterResumeUploadDelay) {
        progress("Waiting for the site to read your resume…");
        await OA.sleep(adapter.afterResumeUploadDelay);
        fields = collect();
        // A site that read the resume may have redrawn its other upload box (SmartRecruiters' Resume
        // box, after its Easy Apply box read the file): put the resume back where it's still missing.
        for (const f of fields.filter((x) => x.kind === "file" && OA.isResumeField(x) && !OA.hasValue(x))) {
          const file = await OA.send("getResumeFile", { url });
          if (file && (await OA.putFile(f, file))) markAs(f, "filled");
        }
      }

      if (OA.stopRun) return pausedNow(summary);
      // 3. Repeatable sections: one work experience / education entry per profile item.
      summary.sections = await OA.fillSections(adapter, profile, progress).catch(() => []);
      for (const s of summary.sections) summary.filled += s.fields;
      if (summary.sections.length) fields = collect();

      if (OA.stopRun) return pausedNow(summary);
      // 4. Rule-based fill from profile.
      progress(overlap && tailorStarted ? "Filling in your info while your resume is tailored…" : "Filling in your info…");
      const pending = [];
      const letterAreas = []; // overlap: cover letter text boxes, filled once tailoring is done
      // One field from the profile rules; what they can't answer goes to pending (saved answers, AI).
      const fillFromRules = async (f, { letterReady = true } = {}) => {
        // A read-only date picker's box is the user's (flagged below when it's required and empty).
        if (f.kind === "file" || f.readOnly) return;
        // A list field (Workday's skills) the site's resume parser started is still topped up from
        // the profile: one chip there must not leave out every other skill.
        const prefilled = OA.hasValue(f);
        if (prefilled && !f.multi) return;
        // Fields inside a filled section entry belong to that entry, not to the flat profile rules or the AI.
        if (f.el.closest("[data-oa-section]")) return;
        // Marketing sign-ups are never ticked; consent / legal attestations only when the user opts in.
        if (OA.isOptInField(f)) return;
        if (OA.isConsentField(f)) {
          if (!settings.autoConsent) return; // left for the user
          // Turned on: agreed here (ticked, the agreeing option, or the name in a signature box). Never
          // passed on to the AI, which doesn't agree to anything for the user.
          if (!f.options && f.readOptions) f.options = await f.readOptions();
          else if (f.kind === "combobox" && !f.options) f.options = await OA.readComboOptions(f.el);
          // Read again with its options: a dropdown whose note only mentions consent is a normal question.
          if (OA.isConsentField(f)) {
            const agreed = OA.consentAnswer(f, profile);
            if (agreed !== undefined && (await OA.applyValue(f, agreed))) {
              markAs(f, "filled");
              summary.filled++;
            }
            return;
          }
        }
        // Cover letter textareas
        if (f.kind === "textarea" && OA.isCoverLetterField(f)) {
          // overlap: the letter waits for the tailored resume, so the box is filled after the rules.
          if (!letterReady) return void letterAreas.push(f);
          const { cl } = await coverLetter();
          if (cl?.text && (await OA.applyValue(f, cl.body || cl.text))) {
            markAs(f, "ai");
            summary.ai++;
            return;
          }
        }
        // Self-identification answers are picked from the options ("Race/Ethnicity" may list "Hispanic or Latino").
        if (!f.options && OA.isEeoField(f)) {
          if (f.readOptions) f.options = await f.readOptions();
          else if (f.kind === "combobox") {
            // One open: the answer is picked from the menu as it shows.
            let cv;
            const ok = await OA.fillCombobox(f.el, (texts) => {
              f.options = texts.length ? texts : null;
              cv = OA.ruleValue(f, profile);
              return cv;
            });
            if (ok) {
              markAs(f, "filled");
              summary.filled++;
            } else {
              if (typeof cv === "string" && cv.trim()) f.savedAnswer = cv;
              pending.push(f);
            }
            return;
          }
        }
        const v = OA.ruleValue(f, profile);
        if (v === OA.SKIP) return; // e.g. Address Line 2: optional, and must not get Line 1
        if (prefilled && !Array.isArray(v)) return; // a one-answer prompt that's already answered
        if (v !== undefined && (await OA.applyValue(f, v))) {
          markAs(f, "filled");
          summary.filled++;
        } else if (!prefilled) {
          // The profile knows the answer but its wording isn't one of the options (Workday's "Yes,
          // I am authorized..."): the AI only picks the option that means the same, as for a saved answer.
          if (typeof v === "string" && v.trim()) f.savedAnswer = v;
          pending.push(f);
        }
        if (f.report) summary.notes.push(f.report);
      };
      for (const f of fields) {
        if (OA.stopRun) return pausedNow(summary);
        await fillFromRules(f, { letterReady: !overlap });
      }
      // Questions an answer just revealed (Greenhouse shows Race only after "Hispanic or Latino?" = No): one more pass.
      {
        // New by element and by question: a field the site only redrew isn't asked twice.
        const seen = new Set(fields.map((f) => f.el));
        const asked = new Set(fields.map((f) => `${f.kind}|${f.label || f.name || ""}`));
        const revealed = collect().filter((f) => !seen.has(f.el) && !asked.has(`${f.kind}|${f.label || f.name || ""}`));
        for (const f of revealed) {
          if (OA.stopRun) return pausedNow(summary);
          await fillFromRules(f, { letterReady: !overlap });
        }
        if (revealed.length) fields = collect();
      }
      if (overlap) {
        // Tailoring ran alongside the rules: now the files go in (the tailored resume, if it worked).
        if (tailorStarted) progress("Finishing your tailored resume…");
        await tailoring;
        if (OA.stopRun) return pausedNow(summary);
        await uploadFiles(collect());
        for (const f of letterAreas) {
          if (OA.stopRun) return pausedNow(summary);
          await fillFromRules(f);
        }
      }

      // 4b. The user's own saved answers (Career hub -> Common questions) before the AI. Text goes in as
      // saved. A question with options takes the saved answer as is only when it's exactly one of the
      // options; otherwise the AI picks the option that means the same thing (the saved wording rarely
      // matches the option names, and guessing by words picked wrong ones).
      const useAI = !!settings.answerCustomQuestions;
      const optionsOf = async (f) => {
        if (!f.options && f.readOptions) f.options = await f.readOptions();
        else if (f.kind === "combobox" && !f.options) f.options = await OA.readComboOptions(f.el);
        return f.options || [];
      };
      const hasChoices = (f) => ["select", "radio", "checkbox", "combobox"].includes(f.kind) || !!f.readOptions;
      if (pending.length) {
        try {
          const { answers } = await OA.send("savedAnswers", { questions: pending.filter((f) => !f.savedAnswer).map((f) => ({ id: f.id, question: f.label || f.name || "" })) });
          for (const f of [...pending]) {
            const v = answers[f.id];
            if (v === undefined) continue;
            if (useAI && hasChoices(f)) {
              const opts = await optionsOf(f);
              const exact = opts.some((o) => OA.norm(o) === OA.norm(v));
              if (opts.length && !exact) {
                f.savedAnswer = v; // the AI picks (step 5)
                continue;
              }
            }
            if (await OA.applyValue(f, v)) {
              markAs(f, "filled");
              summary.filled++;
              pending.splice(pending.indexOf(f), 1);
            }
          }
        } catch {}
      }

      // 5. AI for everything the rules couldn't handle.
      if (OA.stopRun) return pausedNow(summary);
      if (settings.answerCustomQuestions && pending.length) {
        progress(`Answering ${pending.length} question${pending.length > 1 ? "s" : ""} with AI…`);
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
          ...(f.savedAnswer ? { savedAnswer: f.savedAnswer } : {}),
        }));
        try {
          const { answers, madeBy } = await OA.send("answerQuestions", { url, job, questions });
          if (OA.stopRun) return pausedNow(summary);
          const byId = new Map(answers.map((a) => [a.id, a.value]));
          for (const f of pending) {
            const v = byId.get(f.id);
            if (v !== undefined && v !== "" && (await OA.applyValue(f, v))) {
              markAs(f, f.savedAnswer ? "filled" : "ai"); // from the user's own answer, the AI only picked the option
              if (f.savedAnswer) summary.filled++;
              else summary.ai++;
              // Chrome's built-in model picked or wrote it (a saved answer's option included): hold.
              if (madeBy === "chrome") {
                summary.localAI = true;
                OA.markLocalAI(job);
              }
            }
          }
        } catch (e) {
          summary.missing.push("AI answers failed: " + e.message);
          // Without the AI, saved answers still go in the old way (matched to the options by their words).
          for (const f of pending) {
            if (f.savedAnswer && !OA.hasValue(f) && (await OA.applyValue(f, f.savedAnswer))) {
              markAs(f, "filled");
              summary.filled++;
            }
          }
        }
      }

      // overlap: the cover letter was written while the AI answered; it goes into its upload box now.
      for (const f of letterBoxes) {
        if (OA.stopRun) return pausedNow(summary);
        // Found again if the site redrew the box meanwhile.
        const box = f.el.isConnected ? f : collect().find((x) => x.kind === "file" && OA.isCoverLetterField(x) && !OA.hasValue(x));
        if (box && !OA.hasValue(box)) await uploadLetter(box);
      }

      // 6. Highlight anything required that's still empty. Only these hold up an Autopilot run: a
      // failed AI call or cover letter is listed for the user (summary.missing) but isn't a field,
      // and a required field it left empty is counted here anyway.
      let fieldsMissing = 0;
      for (const f of collect()) {
        if (OA.needsUser(f)) {
          markAs(f, "missing");
          summary.missing.push(f.label?.slice(0, 80) || f.name || "Unlabeled field");
          fieldsMissing++;
        }
      }

      // Questions OpenApply couldn't answer are the ones worth learning: when the user answers one,
      // it's saved to Common questions for next time.
      watchUnanswered();

      summary.fields = fieldChecklist(how, summary.sections);
      for (const f of collect()) {
        if (!OA.hasValue(f)) continue;
        const kind = how.get(f.el);
        const tracked = kind === "filled" || kind === "ai" ? kind : f.el.closest?.("[data-oa-section]") ? "section" : null;
        if (tracked) fillTrack.set(f.el, { how: tracked, fp: OA.reportFingerprint(OA.fieldValueText(f), reportSalt) });
      }
      // Kept for the side panel: switching tabs or reopening it shows this step's result again.
      lastFill = { summary, step: adapter.stepName?.() || "", reviewStep: !!adapter.isReviewStep?.(), at: stepSignature() };
      // Auto-advance / auto-submit only in queue runs, and only if no required field is empty.
      const ready = auto && !fieldsMissing;
      // Never on a form handled the generic way (unknown sites, and generic: true adapters): there a
      // "Continue" may be the real submit, so the user presses each step's button.
      const next = ready && adapter.multiStep && !OA.generic && !adapter.isReviewStep() ? adapter.nextButton() : null;
      // Answers from Chrome's built-in model (no key): the run stops at Submit for the user to check.
      // The background's record (queueHold) is the sturdy one: this page's job title can change between steps.
      const localHold = ready && !next && OA.mayAutoSubmit(adapter.name, settings) && (OA.usedLocalAI(job) || !!(await OA.send("queueHold").catch(() => false)));
      if (localHold) {
        summary.missing.push(OA.LOCAL_AI_REVIEW);
        summary.localHold = true;
      }
      // continuing: the run moves on to the next step by itself, so the queue keeps the job running
      // (a page load between steps then picks it up again) instead of waiting for the user.
      await OA.send("filled", { url, job, summary, continuing: !!next, fieldsMissing }).catch(() => {});
      watchForSubmit(job);

      // Paused (or stopped) while this page filled: no stepping on, no submitting.
      if (ready && !(await OA.send("queueRun").catch(() => false))) return summary;
      if (ready) {
        if (next) {
          if (++autoSteps > MAX_AUTO_STEPS) throw new Error(`Stopped after ${MAX_AUTO_STEPS} steps. Check the form and continue yourself.`);
          const before = stepSignature();
          rememberAnswers();
          if (!(await OA.clickInRun(next, 800))) return summary; // paused meanwhile
          running = false;
          // Workday saves the step before showing the next one, which can take a while.
          const moved = await OA.waitFor(() => stepSignature() !== before, { timeout: 15000, interval: 300 });
          // Still on the same step: the site rejected something (validation error). Don't click again.
          if (!moved) {
            throw new Error("The site didn't move to the next step. Check the page for errors, fix them, then continue.");
          }
          await OA.sleep(1200); // let the new step render
          await OA.waitFor(() => OA.hasFields(collect, 1), { timeout: 8000 });
          return fillPage({ auto: true });
        }
        if ((!adapter.multiStep || adapter.isReviewStep()) && OA.mayAutoSubmit(adapter.name, settings) && !localHold) {
          const btn = adapter.submitButton();
          if (btn) await OA.clickInRun(btn, 1500); // not if the user paused meanwhile
        }
      }
      return summary;
    } catch (e) {
      // A later step's fill runs inside this one (the return fillPage above), so the same error
      // reaches here twice: report it once.
      if (!e.oaReported) {
        progress("OpenApply hit a problem: " + e.message, "err");
        if (auto) {
          OA.send("autoRunError", { error: e.message }).catch(() => {});
          e.oaReported = true;
        }
      }
      throw e;
    } finally {
      running = false;
    }
  }

  // Every field on this step, once: { label, required, status } where status is "filled" (from the
  // profile), "ai", "prefilled" (already had a value), "missing" (required and empty), or "empty".
  // Section entries (work experience, education) are one line each.
  // id: the field's data-oa-id, so a click in the side panel can bring it into view (oa:reveal).
  // Required fields left empty inside a section entry are listed on their own, under the section.
  function fieldChecklist(how, sections = []) {
    const out = [];
    const seen = new Set();
    const SECTION_LABEL = Object.fromEntries(sections.map((s) => [s.key, s.label]));
    // Page order (adapters' custom widgets, like Workday dropdowns, are collected first).
    const inPageOrder = collect().sort((a, b) => (a.el.compareDocumentPosition(b.el) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1));
    for (const f of inPageOrder) {
      const raw = (f.label || f.name || "").replace(/\s*\*\s*$/, "").replace(/\s+/g, " ").trim().slice(0, 70);
      if (!raw) continue;
      const has = OA.hasValue(f) && !OA.isInvalid(f);
      const entry = f.el.closest("[data-oa-section]");
      if (entry) {
        if (!OA.needsUser(f)) continue; // the section's own line covers what's filled
        const section = SECTION_LABEL[entry.dataset.oaSection] || "Section";
        // A date part ("Month") reads better as its field ("From").
        const fieldLabel = OA.text(f.el.closest("[data-automation-id^='formField']")?.querySelector("label, legend")).replace(/\s*\*\s*$/, "");
        out.push({ label: `${section} · ${fieldLabel || raw}`, raw, required: true, status: "missing", id: f.id });
        continue;
      }
      const status = has ? how.get(f.el) === "ai" ? "ai" : how.get(f.el) === "filled" ? "filled" : "prefilled" : OA.needsUser(f) ? "missing" : "empty";
      // Two fields with one label (a widget and its hidden helper): one line, and if either still
      // needs the user, that's the line shown, so clicking it goes to the field that needs work.
      if (seen.has(raw)) {
        const prev = out.find((x) => x.raw === raw && !x.section);
        if (prev && status === "missing" && prev.status !== "missing") Object.assign(prev, { status, id: f.id, required: prev.required || !!f.required });
        continue;
      }
      seen.add(raw);
      out.push({ label: raw, raw, required: !!f.required, status, id: f.id });
    }
    for (const s of sections) {
      out.push({ label: `${s.label} (${s.entries} of ${s.wanted})`, required: false, status: s.entries >= s.wanted ? "filled" : "missing", section: s.key });
    }
    return out;
  }

  // Scrolls a field (or a section's first entry) into view and pulses it, for the side panel's checklist.
  function reveal({ id, section }) {
    const sel = id ? `[data-oa-id="${CSS.escape(id)}"]` : section && `[data-oa-section="${CSS.escape(section)}"]`;
    if (!sel) return false;
    // Fields inside web components (SmartRecruiters) are in shadow roots the page's query can't see.
    let el = document.querySelector(sel);
    if (!el && id) {
      for (const r of OA.openRoots(document)) if ((el = r.querySelector(sel))) break;
    }
    if (!el || !el.isConnected) return false;
    // Hidden inputs (file uploads, styled radios) show through their wrapper, out through shadow roots too.
    const up = (n) => n.parentElement || n.parentNode?.host || null;
    let target = el;
    while (up(target) && !OA.isVisible(target) && target !== document.body) target = up(target);
    // A radio / checkbox group reads better as a whole than as its first box.
    if (el.type === "radio" || el.type === "checkbox") target = el.closest("fieldset, [role='radiogroup'], [data-automation-id^='formField']") || target;
    target.scrollIntoView({ behavior: "smooth", block: "center" });
    // Smooth scrolling can stall (a background tab doesn't animate); if it didn't get there, jump.
    setTimeout(() => {
      const r = target.getBoundingClientRect();
      if (r.bottom < 0 || r.top > innerHeight) target.scrollIntoView({ behavior: "auto", block: "center" });
    }, 600);
    if (target.getRootNode() === document) {
      target.classList.remove("oa-flash");
      void target.offsetWidth; // restart the pulse when clicked twice
      target.classList.add("oa-flash");
      setTimeout(() => target.classList.remove("oa-flash"), 1700);
    } else {
      // content.css doesn't reach into a shadow root: the same outline, set on the element itself.
      if (!("_oaStyle" in target)) target._oaStyle = target.getAttribute("style"); // the site's own, kept across clicks
      target.style.setProperty("outline", "3px solid #2f6fe0", "important");
      target.style.setProperty("outline-offset", "3px", "important");
      clearTimeout(target._oaFlash);
      target._oaFlash = setTimeout(() => {
        const was = target._oaStyle;
        delete target._oaStyle;
        if (was === null) target.removeAttribute("style");
        else target.setAttribute("style", was);
      }, 1700);
    }
    if (!id || el.type === "file" || el.type === "hidden") return true;
    try {
      el.focus({ preventScroll: true });
    } catch {}
    return true;
  }

  // Everything OpenApply has to say about this page goes to the side panel: progress while filling,
  // problems, and "submitted". The one exception is the "Application sent" pop-up (submitted.js),
  // shown on the page after a confirmed submit. kind: "" | "ok" | "err".
  function progress(text, kind = "") {
    try {
      chrome.runtime.sendMessage({ type: "oa:progress", text, kind }).catch(() => {});
    } catch {}
  }
  OA.progress = progress; // adapters' slow widgets (Workday's skills list) say how far along they are

  // ---------------- Learning answers (Common questions) ----------------

  // The answer showing in a field, as text, or "" when there isn't one worth keeping.
  function answerText(f) {
    if (f.answerText) return f.answerText(); // adapter widgets (Workday's search-and-pick: the chips, not the search text)
    if (f.aria) return f.shownText(); // ARIA widgets on unknown sites: what the widget shows, never its markup
    const el = f.el;
    if (f.kind === "select") {
      const t = el.tagName === "SELECT" ? el.options[el.selectedIndex]?.text || "" : OA.text(el);
      return OA.hasValue(f) && !/^(select|choose)/i.test(t.trim()) ? t.trim() : "";
    }
    if (f.kind === "radio") {
      if (f.els) {
        const i = f.els.findIndex((e) => e.checked);
        return i >= 0 ? f.options?.[i] || "" : "";
      }
      const on = [...el.querySelectorAll("button")].find((b) => /active|selected/i.test(b.className) || b.getAttribute("aria-pressed") === "true");
      return on ? OA.text(on) : ""; // Ashby yes/no buttons
    }
    if (f.kind === "checkbox") {
      if (f.single) return el.checked ? "Yes" : ""; // an unchecked box isn't an answer
      return f.els.map((e, i) => (e.checked ? f.options[i] : "")).filter(Boolean).join(", ");
    }
    if (f.kind === "combobox") return OA.comboText(el); // react-select's chosen value, not a neighbor's
    if (f.kind === "text") return (el.value || "").trim().length <= 150 ? (el.value || "").trim() : "";
    return ""; // textareas (essays), files, custom widgets
  }

  // A question worth learning: one the profile doesn't cover, that isn't consent, an essay, a file, or
  // part of a work / education entry.
  function learnable(f) {
    const label = (f.label || "").replace(/\s*\*\s*$/, "").trim();
    return (
      !f.readOnly && // a date picker's read-only box: its date isn't a common answer
      f.el.type !== "password" && // never learn a password (the background also drops PIN / code / SSN-style questions)
      label.length >= 6 && label.length <= 200 &&
      !["textarea", "file"].includes(f.kind) &&
      !f.el.closest("[data-oa-section]") &&
      !OA.isConsentField(f) &&
      !OA.ruleCovers({ label, name: f.name })
    );
  }

  const toAnswer = (f) => {
    const a = answerText(f);
    const q = (f.label || "").replace(/\s*\*\s*$/, "").trim();
    return a ? { q, a, kind: /^(yes|no)$/i.test(a) ? "yesno" : "text" } : null;
  };

  // After a fill: every learnable question still empty is one OpenApply (and the AI) didn't know.
  // Mark it, and save the user's answer as soon as they give it (no need to wait for Submit).
  // One set of page-wide listeners covers every watched field, on every step: change (selects,
  // radios, checkboxes), focusout (text after typing), and click (button-style choices like Ashby's
  // yes/no, and Workday dropdowns whose options sit elsewhere on the page). Each answer is sent once,
  // and again only if it changes; all of a moment's answers go in one save.
  const watched = new Map(); // element -> field
  const lastSent = new WeakMap(); // element -> answer text last saved
  let saveTimer = null;
  let listening = false;

  function saveWatched() {
    const answers = [];
    for (const [el, f] of watched) {
      if (!el.isConnected) {
        watched.delete(el); // that step is gone
        continue;
      }
      const answer = toAnswer(f);
      if (!answer || lastSent.get(el) === answer.a) continue;
      lastSent.set(el, answer.a);
      answers.push(answer);
    }
    if (answers.length) OA.send("rememberAnswers", { answers }).catch(() => {});
  }
  const scheduleSave = (delay = 400) => {
    if (!watched.size) return;
    clearTimeout(saveTimer);
    saveTimer = setTimeout(saveWatched, delay);
  };

  function watchUnanswered() {
    for (const f of collect()) {
      if (OA.hasValue(f) || !learnable(f)) continue;
      f.el.dataset.oaAsk = "1";
      watched.set(f.el, f);
    }
    if (listening) return;
    listening = true;
    document.addEventListener("change", () => scheduleSave(), true);
    document.addEventListener("focusout", () => scheduleSave(), true);
    document.addEventListener("click", () => scheduleSave(700), true); // after the dropdown closes
  }

  // On submit / next step: the answers to questions OpenApply didn't know, all at once (the
  // per-field saves above cover most; this catches widgets that don't fire change events).
  let lastRemembered = 0;
  function rememberAnswers() {
    if (Date.now() - lastRemembered < 1500) return; // a click and a submit event for one action
    lastRemembered = Date.now();
    let answers = [];
    try {
      answers = collect()
        .filter((f) => f.el.dataset.oaAsk && learnable(f))
        .map(toAnswer)
        .filter(Boolean);
    } catch {}
    if (answers.length) OA.send("rememberAnswers", { answers }).catch(() => {});
  }

  // ---------------- Submit detection ----------------

  let watching = false;
  function watchForSubmit(job) {
    if (watching) return;
    watching = true;
    // Only the application form's own submit counts. This listens on every page of the site, so a
    // board's search box or Workday's sign-in form would otherwise count as applying, and the
    // page after it (Workday's candidate home lists "Application Submitted" jobs) as confirmation.
    const onSubmitIntent = (e) => {
      if (!adapter.isApplicationPage() || adapter.needsSignIn?.()) return;
      if (e?.type === "submit") {
        const root = adapter.formRoot();
        if (root !== document && !root.contains(e.target)) return;
      }
      rememberAnswers(); // before the page navigates away
      const pending = { url: jobUrl(), job: lastJob || job, t: Date.now() };
      try {
        sessionStorage.setItem("oaPendingSubmit", JSON.stringify(pending));
      } catch {}
      // Also kept by the background, per tab: a site that confirms on another domain (an embedded
      // form whose company sends you to its own "thanks" page) can't read this page's sessionStorage.
      OA.send("submitPending", { url: pending.url, job: pending.job }).catch(() => {});
      pollConfirmation();
    };
    // Only a click on something button-like can be a Submit or Next: other clicks (typing into the
    // form, opening dropdowns) skip looking the buttons up.
    const BUTTONISH = "button, [role='button'], input[type='submit'], input[type='button'], input[type='image'], a, [data-automation-id='click_filter']";
    const onButton = (e) =>
      (e.composedPath?.() || [e.target]).some((n) => n?.nodeType === 1 && (n.matches?.(BUTTONISH) || n.tagName.includes("-")));
    document.addEventListener(
      "click",
      (e) => {
        if (!onButton(e)) return;
        const btn = adapter.submitButton();
        if (btn && (e.target === btn || btn.contains(e.target))) onSubmitIntent();
        // Multi-step forms: this step's answers are kept when moving on (the step's fields go away).
        const next = adapter.multiStep && adapter.nextButton?.();
        if (next && next !== btn && (e.target === next || next.contains(e.target))) rememberAnswers();
      },
      true
    );
    document.addEventListener("submit", onSubmitIntent, true);
  }

  let reported = false;
  // A submit on this site in the last 10 minutes (the same limit checkConfirmation uses).
  const submitWasPending = () => {
    try {
      const p = JSON.parse(sessionStorage.getItem("oaPendingSubmit") || "null");
      return !!p && Date.now() - p.t <= 10 * 60 * 1000;
    } catch {
      return false;
    }
  };
  async function checkConfirmation() {
    if (reported) return;
    let pending = null;
    try {
      pending = JSON.parse(sessionStorage.getItem("oaPendingSubmit") || "null");
    } catch {}
    if (!pending || Date.now() - pending.t > 10 * 60 * 1000) return;
    // The page reads the whole text for a thank-you now, so the form itself must be gone too: a job
    // description that happens to say "application received" isn't a confirmation.
    // (Supported sites only: on any other site the "submit button" can be a search or newsletter box.)
    // A thank-you in a pop-up counts even with the form still behind it (Workday's confirmation dialog).
    const btn = supported && adapter.submitButton?.();
    const inDialog = supported && OA.dialogSaysThanks();
    if (btn && OA.isVisible(btn) && !adapter.confirmationUrl?.() && !inDialog) return;
    if (inDialog || adapter.isConfirmation()) {
      reported = true;
      sessionStorage.removeItem("oaPendingSubmit");
      const res = await OA.send("submitted", { url: pending.url, job: pending.job }).catch(() => null);
      progress("Application submitted. It's logged in your tracker.", "ok");
      // The one pop-up OpenApply puts on a page: "Application sent", then the tab closes.
      OA.showSubmitted?.(res?.celebrate || { url: pending.url, title: pending.job?.title, company: pending.job?.company });
    }
  }

  // Sites that confirm without loading a new page (the form swaps to "Thanks for applying") are
  // checked every second for a while after Submit; a real page load is checked when it boots.
  // Long enough for a slow save or a captcha the user has to solve first.
  const POLL_MS = 3 * 60 * 1000;
  let polling = false;
  function pollConfirmation() {
    if (polling || reported) return;
    polling = true;
    const start = Date.now();
    const tick = async () => {
      await checkConfirmation();
      if (!reported && Date.now() - start < POLL_MS) setTimeout(tick, 1000);
      else polling = false;
    };
    setTimeout(tick, 1500);
  }

  // Opens the application form. "here" = the form is on this page now, "navigating" = a real page
  // load is coming (the next page continues), "missing" = no form and nothing happened.
  // Single-page apps (Workday's "Apply Manually", apply modals) change the route without a page
  // load, so after the adapter says "navigating" we wait to see if the form shows up right here.
  // Slow sites draw the Apply button well after the page loads, so it's looked for again for up to
  // 20 seconds before the form counts as missing (one look made Autopilot skip jobs still loading).
  // patient: false for the side panel's Autofill, where the user is looking at a loaded page.
  async function reachForm({ patient = true } = {}) {
    const startUrl = location.href;
    const deadline = Date.now() + (patient ? 20000 : 0);
    let r = await adapter.goToApplication();
    while (r === false && Date.now() < deadline && !adapter.needsSignIn?.()) {
      await OA.sleep(1000);
      r = await adapter.goToApplication();
    }
    if (r === true) return "here";
    if (r !== "navigating") return "missing";
    const here = await OA.waitFor(() => adapter.isApplicationPage() && OA.hasFields(collect, 2), { timeout: 20000, interval: 300 });
    if (here) return "here";
    return location.href === startUrl ? "missing" : "navigating";
  }

  // ---------------- Auto-run (queue) ----------------

  // ---------------- Job-site accounts ----------------
  // On a sign-in page (Workday asks for an account per employer):
  // - a password OpenApply saved for this site: sign in with it, once per page load (a wrong
  //   password tried again and again can lock the account);
  // - none saved: open Create Account, fill the profile's email and a new password, which is saved
  //   in OpenApply's password list (encrypted on this device) before it's typed anywhere, and
  //   offered to Chrome's password manager. Terms boxes follow autoConsent. Create Account is
  //   pressed only in an Autopilot run with nothing left to agree to; otherwise the user presses it.
  // Returns a line for the user, or "" when there's no account form here.
  let accountTried = false;
  // Left open for the user by Autopilot ("move on when a job needs me"): from then on this tab fills
  // but never steps or submits by itself, like the dashboard's Apply.
  let parkedTab = false;
  async function handleAccount(mode) {
    const form = adapter.accountForm?.();
    if (!form || accountTried) return "";
    accountTried = true;
    let f = form;
    const saved = await OA.send("vaultFind").catch(() => null);
    if (saved?.password) {
      if (f.mode !== "signin" && f.toSignIn) {
        OA.press(f.toSignIn);
        await OA.waitFor(() => adapter.accountForm?.()?.mode === "signin", { timeout: 6000 });
        f = adapter.accountForm?.() || f;
      }
      if (f.mode !== "signin" || !f.email || !f.password) return "Sign in with the account OpenApply saved for this site (Profile, Passwords).";
      OA.setNativeValue(f.email, saved.email);
      OA.setNativeValue(f.password, saved.password);
      OA.press(f.submit);
      return "Signing in with the account OpenApply saved for this site.";
    }
    const [settings, profile] = await Promise.all([OA.send("getSettings"), OA.send("getProfile", { url: jobUrl() })]);
    const email = String(profile?.email || "").trim();
    if (!email.includes("@")) return "Add your email to your OpenApply profile, and it can create this account for you. Or sign in yourself.";
    if (f.mode !== "create" && f.toCreate) {
      OA.press(f.toCreate);
      await OA.waitFor(() => adapter.accountForm?.()?.mode === "create", { timeout: 6000 });
      f = adapter.accountForm?.() || f;
    }
    if (f.mode !== "create" || !f.email || !f.password || !f.verify) return "";
    // Saved first: if this fails, nothing is typed and no account is made.
    let made;
    try {
      made = await OA.send("vaultCreate", { email });
    } catch (e) {
      return `Couldn't save a password for this site (${e.message}), so no account was made. Create it yourself.`;
    }
    OA.setNativeValue(f.email, made.email);
    OA.setNativeValue(f.password, made.password);
    OA.setNativeValue(f.verify, made.password);
    [f.email, f.password, f.verify].forEach((el) => OA.mark(el, "filled"));
    offerToChrome(made.email, made.password);
    const open = f.consent && !f.consent.checked;
    if (open && settings.autoConsent) OA.setChecked(f.consent, true);
    else if (open) OA.mark(f.consent, "need");
    const saidYes = !f.consent || f.consent.checked;
    if (mode === "queue" && saidYes && f.submit) {
      OA.press(f.submit);
      return "Creating your account. The password is saved in OpenApply (Profile, Passwords), and Chrome may offer to save it too.";
    }
    return `Account details filled, with a new password saved in OpenApply (Profile, Passwords).${open && !settings.autoConsent ? " Check the terms box, then press" : " Press"} Create Account to finish. Chrome may offer to save the password too.`;
  }

  // Chrome's own password manager: shows its "Save password?" prompt for this site. Not every
  // setup allows it from an extension, so it never holds anything up.
  function offerToChrome(id, password) {
    try {
      if (!window.PasswordCredential || !navigator.credentials?.store) return;
      navigator.credentials.store(new PasswordCredential({ id, password, name: id })).catch(() => {});
      document.documentElement.dataset.oaCredentialOffered = "1"; // for tests: the offer was made
    } catch {}
  }

  // The site wants an account first. Waits (up to 30 minutes) for the user to sign in and reach the
  // form, after OpenApply signs in or creates the account where it can (handleAccount). The side
  // panel is usually closed during Autopilot, so the queue shows a note too.
  // Returns false if they didn't, and the queue job is marked as an error.
  // A verification email's link opens in a new tab; once signed in there, reloading this tab picks
  // the job up (it's still running).
  async function waitForSignIn(mode = "queue") {
    // Accounts are made or signed into only in an Autopilot run (here) or when the user presses the
    // side panel's Autofill (oa:fill). The dashboard's Apply and the shortcut leave it to the user.
    // The site sends the user back to the form after the sign-in, maybe at another address.
    OA.send("queueExpect", { sign: true }).catch(() => {});
    const said = mode === "queue" ? await handleAccount(mode).catch(() => "") : "";
    progress(said ? `${said} If the site emails you a verification link, open it, then come back and reload this tab.` : "Sign in or create an account on this site. OpenApply continues once you're on the application form. If the site emails you a verification link, open it, then come back and reload this tab.");
    OA.send("queueNote", { note: said || "Waiting for you to sign in or create an account. Verified in another tab? Reload this one." }).catch(() => {});
    // Still on the sign-in page after 45 seconds (a sign-in OpenApply pressed can take a while to
    // load): with "move on" on, this job is left open here and the run goes on in a new tab.
    const parkTimer = mode === "queue" && !parkedTab ? setTimeout(async () => {
      if (!adapter.needsSignIn()) return;
      const r = await OA.send("queuePark", { note: "Waiting for you to sign in. Left open in its own tab." }).catch(() => null);
      if (r?.parked) {
        parkedTab = true;
        progress("Left open for you: sign in here and OpenApply fills the form, but won't submit it. Autopilot went on to the next job.");
      }
    }, 45000) : 0;
    const ok = await OA.waitFor(() => !adapter.needsSignIn() && adapter.isApplicationPage(), { timeout: 30 * 60 * 1000, interval: 1500 });
    clearTimeout(parkTimer);
    if (!ok) {
      OA.send("autoRunError", { error: "Waited 30 minutes for you to sign in. Sign in, then start Autopilot again." }).catch(() => {});
      return false;
    }
    OA.send("queueNote", { note: "" }).catch(() => {});
    return true;
  }

  // mode "queue" = an Autopilot run (may step through and submit, per settings); "apply" = the
  // dashboard's Apply or the shortcut: open the form and fill it, then stop for the user.
  async function autoRun(mode = "queue") {
    // Let the page finish loading first (images, scripts the site draws its form with).
    await OA.waitFor(() => document.readyState === "complete", { timeout: 15000, interval: 250 });
    await OA.sleep(1500);
    // The confirmation page after a submit loads in the queue tab too. Never re-open the form from it.
    // Only after a submit (or on the site's own thank-you address): a posting that ends "Thank you
    // for applying!" isn't one, and stopping there left the Autopilot job "Filling" forever.
    if (adapter.isConfirmation() && (reported || submitWasPending() || adapter.confirmationUrl?.())) return;
    if (mode === "apply" && running) return; // the shortcut's fill is already going on this page
    await currentJob();
    if (adapter.needsSignIn?.() && !(await waitForSignIn(mode))) return;
    if (!adapter.isApplicationPage()) {
      // Apply may lead to another address (the job site's form, a sign-in): it's this job's page too.
      await OA.send("queueExpect").catch(() => {});
      const r = await reachForm();
      // Workday's Apply opens its sign-in panel without a page load, so no new page would pick
      // this up: wait for the sign-in right here, then fill.
      if (r !== "here" && adapter.needsSignIn?.()) {
        if (!(await waitForSignIn(mode))) return;
      } else if (r === "navigating") return; // the next page load picks up from here
      else if (r === "missing") {
        const error = "Couldn't find the application form on this page. It may have opened in a new tab.";
        progress(error, "err");
        OA.send("autoRunError", { error }).catch(() => {});
        return;
      }
      await OA.sleep(1500);
    }
    // Workday draws its sign-in panel well after the page loads, under /apply: wait for whichever
    // comes first, the sign-in panel or the form, so the account boxes are never filled as the form.
    await OA.waitFor(() => adapter.needsSignIn?.() || OA.hasFields(collect, 2), { timeout: 30000 });
    if (adapter.needsSignIn?.()) {
      if (!(await waitForSignIn(mode))) return;
      await OA.waitFor(() => OA.hasFields(collect, 2), { timeout: 15000 });
    }
    await fillPage({ auto: mode === "queue" && !parkedTab });
  }

  // The side panel just tailored a resume or wrote a cover letter: put it in this form's upload box,
  // replacing whatever is there. Returns { attached, field, reparse }.
  async function attachDocument(what) {
    if (!adapter.isApplicationPage()) return { attached: false };
    const url = jobUrl();
    const fileFields = collect().filter((f) => f.kind === "file");
    const only = fileFields.length === 1 && !OA.isCoverLetterField(fileFields[0]) && !OA.isOtherDocField(fileFields[0]) ? fileFields[0] : null;
    if (what === "resume") {
      const f = fileFields.find((x) => OA.isResumeField(x)) || only;
      const file = f && (await OA.send("getResumeFile", { url }));
      if (!file || !(await OA.putFile(f, file))) return { attached: false };
      OA.mark(f.el, "filled");
      // Lever, Ashby, and Workday read the new resume and may rewrite fields from it.
      // note: the uploaded resume went instead of the tailored one (its PDF font couldn't draw it).
      return { attached: true, field: "resume", reparse: !!adapter.afterResumeUploadDelay, tailored: !!file.tailored, ...(file.note ? { note: file.note } : {}) };
    }
    const cl = await OA.send("getCoverLetterFile", { url });
    if (!cl) return { attached: false };
    const box = fileFields.find((x) => OA.isCoverLetterField(x));
    if (box) {
      if (!(await OA.putFile(box, cl))) return { attached: false };
      OA.mark(box.el, "filled");
      return { attached: true, field: "cover" };
    }
    const area = collect().find((x) => x.kind === "textarea" && OA.isCoverLetterField(x));
    if (area && (await OA.applyValue(area, cl.body || cl.text))) {
      OA.mark(area.el, "ai");
      return { attached: true, field: "cover" };
    }
    return { attached: false };
  }

  // ---------------- Messages from the side panel ----------------

  // A company careers page that embeds a supported ATS form in an iframe: the iframe answers, so the
  // generic top frame must not also fill (two fills, two tailoring calls) or claim the page.
  const ATS_FRAME_RE = /^https:\/\/([a-z0-9-]+\.)*(greenhouse\.io|lever\.co|ashbyhq\.com|myworkdayjobs\.com|myworkdaysite\.com)\//i;
  const SIGN_IN_FIRST = "Sign in or create your account on this site first, then press Autofill again.";
  const hasAtsFrame = () => [...document.querySelectorAll("iframe[src]")].some((f) => ATS_FRAME_RE.test(f.src));

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    // Autopilot's Pause: a fill under way stops at its next checkpoint (between skills, section
    // entries, and the fill's own stages). Every frame hears it; none answers.
    if (msg.type === "oa:pause") {
      OA.stopRun = true;
      return false;
    }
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
        url: jobUrl(),
        frame: isTop ? "top" : "iframe",
        multiStep: !!adapter.multiStep,
        step: adapter.stepName?.() || "",
        reviewStep: !!adapter.isReviewStep?.(),
        filling: running,
        // Only while still on the step it was for (Workday changes steps without a page load).
        lastFill: lastFill && lastFill.at === stepSignature() ? lastFill : null,
      });
      currentJob().catch(() => {});
      return false;
    }
    // What the finder sees on this page, for the benchmark (tests/generic_bench.py). Read-only: field
    // descriptions only, never values or profile data. submitId is the data-oa-id put on the submit button.
    if (msg.type === "oa:fields") {
      const btn = adapter.submitButton?.();
      if (btn && !btn.dataset.oaId) btn.dataset.oaId = "oa-submit";
      const root = adapter.formRoot();
      sendResponse({
        adapter: adapter.name,
        area: root !== document,
        url: location.href,
        frame: isTop ? "top" : "iframe",
        submitId: btn?.dataset.oaId || null,
        fields: collect().map((f) => ({ id: f.id, kind: f.kind, label: f.label || "", required: !!f.required, options: f.options || null })),
      });
      return false;
    }
    // "Didn't work on this page?": a value-free outline of this step's form (OA.formOutline).
    if (msg.type === "oa:outline") {
      const fields = adapter.isApplicationPage() ? collect() : [];
      sendResponse(fields.length ? OA.formOutline(fields, {
        track: fillTrack,
        salt: reportSalt,
        meta: {
          version: chrome.runtime.getManifest().version, host: location.host, path: location.pathname, adapter: adapter.name,
          generic: !!OA.generic, step: adapter.stepName?.() || "", multiStep: !!adapter.multiStep, reviewStep: !!adapter.isReviewStep?.(),
        },
      }) : null);
      return false;
    }
    if (msg.type === "oa:reveal") {
      // Only the frame that has the field answers.
      if (!reveal(msg)) return false;
      sendResponse({ ok: true });
      return false;
    }
    // Side panel's "Submit application", pressed by the user after reviewing the page. Asked twice:
    // first (confirm: false) it only checks the form is ready and shows the Submit button; the
    // second press (confirm: true) clicks the site's own Submit once. Never while a required field
    // is empty, before a multi-step form's last step, or on a sign-in page. The click is caught by
    // watchForSubmit like the user's own: answers learned, then the confirmation, tracker, and pop-up.
    if (msg.type === "oa:submit") {
      (async () => {
        if (adapter.needsSignIn?.()) return sendResponse({ ok: false, error: SIGN_IN_FIRST });
        if (!adapter.isApplicationPage()) return sendResponse({ ok: false, error: "This isn't the application form. Autofill it first." });
        if (running) return sendResponse({ ok: false, error: "Still filling this page. Try again in a moment." });
        if (adapter.multiStep && !adapter.isReviewStep()) return sendResponse({ ok: false, error: "This isn't the last step yet. Press Continue application to get to Review." });
        const missing = collect().filter((f) => OA.needsUser(f));
        if (missing.length) {
          for (const f of missing) OA.mark(f.el, "missing");
          const names = missing.map((f) => f.label?.slice(0, 60) || f.name || "Unlabeled field");
          return sendResponse({ ok: false, missing: names, error: `Fill these in first: ${names.slice(0, 4).join(", ")}${names.length > 4 ? "…" : ""}` });
        }
        const btn = adapter.submitButton();
        if (!btn || !OA.isVisible(btn) || btn.disabled) return sendResponse({ ok: false, error: "Couldn't find the Submit button on this page. Click Submit on the page yourself." });
        btn.scrollIntoView({ behavior: "smooth", block: "center" });
        // generic: an unknown site's form (the side panel prefers an adapter's when two frames are ready).
        if (!msg.confirm) return sendResponse({ ok: true, ready: true, generic: !!OA.generic, company: (lastJob || adapter.getJob())?.company || "" });
        watchForSubmit(lastJob || adapter.getJob());
        await OA.sleep(300);
        btn.click(); // once: a second click could send the application twice
        sendResponse({ ok: true, submitted: true });
      })().catch((e) => sendResponse({ ok: false, error: e.message }));
      return true;
    }
    // Side panel's "Continue application": multi-step forms save this step, go to the next one,
    // and fill it. Single-page forms scroll to the submit button.
    if (msg.type === "oa:continue") {
      (async () => {
        if (adapter.needsSignIn?.()) return sendResponse({ ok: false, error: SIGN_IN_FIRST });
        // An Autopilot job that stopped for the user: once they've fixed things, Continue resumes the
        // run, which steps on and (only with auto-submit on, and nothing required empty) submits.
        if (await OA.send("queueRun").catch(() => false)) {
          const summary = await fillPage({ auto: true });
          // A run never steps on a form handled the generic way (generic: true sites): this press is the
          // user's, so their Next is pressed below, as without a run.
          const userSteps = OA.generic && adapter.multiStep && !adapter.isReviewStep();
          if (!userSteps) {
            // Not submitted by the run (auto-submit off, or something required is empty): the user
            // submits, so bring the button into view like the manual path does.
            if (!adapter.multiStep || adapter.isReviewStep()) adapter.submitButton()?.scrollIntoView({ behavior: "smooth", block: "center" });
            return sendResponse({ ok: true, summary, step: adapter.stepName?.() || "", reviewStep: !!adapter.isReviewStep?.() });
          }
        }
        if (!adapter.multiStep || adapter.isReviewStep()) {
          const btn = adapter.submitButton();
          btn?.scrollIntoView({ behavior: "smooth", block: "center" });
          return sendResponse({ ok: true, atSubmit: true });
        }
        const next = adapter.nextButton();
        if (!next) return sendResponse({ ok: false, error: "Couldn't find this step's Next button." });
        const before = stepSignature();
        rememberAnswers();
        next.click();
        const moved = await OA.waitFor(() => stepSignature() !== before, { timeout: 8000, interval: 250 });
        if (!moved) return sendResponse({ ok: false, error: "The site didn't move to the next step. Check the page for errors, fix them, then continue." });
        await OA.sleep(1200); // let the new step render
        await OA.waitFor(() => OA.hasFields(collect, 1), { timeout: 8000 });
        const summary = await fillPage({ auto: false });
        sendResponse({ ok: true, summary, step: adapter.stepName?.() || "", reviewStep: !!adapter.isReviewStep() });
      })().catch((e) => sendResponse({ ok: false, error: e.message }));
      return true;
    }
    if (msg.type === "oa:fill") {
      (async () => {
        // Workday's sign-in / create-account page sits under /apply too. Filling it like a form would
        // put profile answers into the account form and send its password boxes to the AI as
        // questions; the account helper fills only the account fields, and never presses Create here.
        if (adapter.needsSignIn?.()) {
          accountTried = false; // the user asked again
          const said = await handleAccount("apply").catch(() => "");
          return sendResponse({ ok: false, error: said || SIGN_IN_FIRST });
        }
        if (!adapter.isApplicationPage()) {
          const r = await reachForm({ patient: false });
          if (r === "navigating") return sendResponse({ ok: true, navigating: true });
          await OA.sleep(1200); // "missing": the user asked, so still fill whatever is on the page
        }
        const summary = await fillPage({ auto: false });
        sendResponse({ ok: true, summary, step: adapter.stepName?.() || "", reviewStep: !!adapter.isReviewStep?.() });
      })().catch((e) => sendResponse({ ok: false, error: e.message }));
      return true;
    }
    // Autopilot's Resume: the run carries on right here, on the page it was paused on. Only empty
    // fields are filled (what the user fixed stays), then it steps on or stops for review as before.
    if (msg.type === "oa:resume") {
      if (!adapter.isApplicationPage() && !adapter.needsSignIn?.()) return sendResponse({ ok: false }), false;
      sendResponse({ ok: true });
      fillPage({ auto: true }).catch(() => {});
      return false;
    }
    if (msg.type === "oa:attach") {
      attachDocument(msg.what)
        .then((r) => sendResponse({ ok: true, ...r }))
        .catch((e) => sendResponse({ ok: false, error: e.message }));
      return true;
    }
    return false;
  });

  // ---------------- Boot ----------------

  (async () => {
    if (!isTop && !supported) return;
    // The page after a Submit: checked now and then every second for a while, not just once. Sites
    // like Workday draw the page after it loads, so a single check saw an empty page and the submit
    // was never logged (no pop-up, no tracker, Autopilot stuck).
    checkConfirmation();
    try {
      if (sessionStorage.getItem("oaPendingSubmit")) pollConfirmation();
    } catch {}
    try {
      if (supported) await currentJob();
      // Learn the user's answers and notice a submit even if they never press Autofill. Every page
      // of a supported site, not just one that loads as the form: Ashby's Application tab and
      // Workday's steps arrive without a page load. (Submit is looked up at click time.)
      if (supported) watchForSubmit(lastJob);
      // Workday's "Save and Continue" and Ashby's Application tab change the page without loading a
      // new one, so the side panel never heard about it and kept the last step's checklist.
      if (supported) {
        // A new step must hold for two checks: a heading that flickers while the page redraws isn't one.
        let sig = stepSignature();
        let seen = sig;
        setInterval(() => {
          const now = stepSignature();
          const held = now === seen;
          seen = now;
          if (now === sig || !held) return;
          sig = now;
          try {
            chrome.runtime.sendMessage({ type: "oa:stepChanged" }).catch(() => {});
          } catch {}
        }, 1000);
      }
      const { autoRun: shouldRun } = await OA.send("contentReady", { url: location.href });
      if (shouldRun && (isTop || adapter.isApplicationPage())) autoRun(shouldRun === "apply" ? "apply" : "queue").catch((e) => !e.oaReported && OA.send("autoRunError", { error: e.message }).catch(() => {}));
    } catch {}
  })();
})();
