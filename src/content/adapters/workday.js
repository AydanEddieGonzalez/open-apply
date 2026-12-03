// Workday: *.myworkdayjobs.com / *.myworkdaysite.com. Multi-step, account-gated, custom widgets.
// Beta: fills the current step, can advance steps, and always stops on the Review step.
OA.registerAdapter({
  name: "workday",
  multiStep: true,
  detect: (loc) => /\.myworkday(jobs|site)\.com$/.test(loc.host),

  q(sel) {
    return document.querySelector(sel);
  },

  isApplicationPage() {
    return /\/apply/.test(location.pathname) && !this.needsSignIn();
  },

  needsSignIn() {
    return !!document.querySelector("[data-automation-id='signInContent'], [data-automation-id='createAccountLink'], input[type='password']");
  },

  getJob() {
    const title = OA.text(this.q("[data-automation-id='jobPostingHeader'], h2[data-automation-id*='title'], h1"));
    const company = location.host.split(".")[0].replace(/[-_]/g, " ");
    const description = OA.text(this.q("[data-automation-id='jobPostingDescription']")) || "";
    const location_ = OA.text(this.q("[data-automation-id='locations']"));
    return { title, company, description: description.slice(0, 20000), location: location_ };
  },

  async goToApplication() {
    if (/\/apply/.test(location.pathname)) return true;
    const apply = this.q("[data-automation-id='adventureButton'], a[data-automation-id*='apply' i]");
    if (!apply) return false;
    apply.click();
    const manual = await OA.waitFor("[data-automation-id='applyManually']", { timeout: 6000 });
    if (manual) manual.click();
    return "navigating";
  },

  // The first container that actually holds the form's controls. Tenants differ, and an empty
  // match (a header <main>, a wrapper rendered before the step) made the page look like 0 fields.
  formRoot() {
    const candidates = document.querySelectorAll("[data-automation-id='applyFlowPage'], [data-automation-id='applyFlowContainer'], main");
    for (const c of candidates) if (c.querySelector("input, textarea, select, button[aria-haspopup='listbox']")) return c;
    return document;
  },

  stepName() {
    const active = this.q("[data-automation-id='progressBarActiveStep']");
    return OA.text(active) || OA.text(this.q("h2"));
  },

  // Only Workday's own step marker counts: the h2 fallback in stepName() can be the job title
  // ("Code Review Engineer"), which would stop a run early.
  isReviewStep() {
    return /review/i.test(OA.text(this.q("[data-automation-id='progressBarActiveStep']"))) || !!this.q("[data-automation-id='reviewJobApplicationPage']");
  },

  // Escape first; click the button again only if the list really is still open (clicking it
  // blindly would re-open a list that Escape already closed).
  async closeListbox(btn) {
    const isOpen = () => [...document.querySelectorAll("[role='listbox']")].some(OA.isVisible);
    (document.activeElement || document.body).dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    await OA.sleep(150);
    if (isOpen()) {
      btn.click();
      await OA.sleep(150);
    }
  },

  // Types one value into a Workday search prompt, presses Enter, and picks the matching result.
  // strict (lists like skills): only an actual match counts. Otherwise a lone result is taken,
  // which suits single questions whose wording differs from the profile's answer.
  // Workday takes two Enters: the first searches, the second picks the highlighted result (a click
  // on the result doesn't always register). So: Enter, arrow down to the matching result, Enter,
  // and check it really was added; a click is only the fallback.
  async addPromptValue(inp, wrap, value, { strict = false } = {}) {
    const selected = () => [...(wrap?.querySelectorAll("[data-automation-id='selectedItem']") || [])];
    const already = (v) => selected().some((el) => OA.norm(OA.text(el)) === OA.norm(v) || OA.norm(OA.text(el)).startsWith(OA.norm(v) + " "));
    if (already(value)) return true;
    const before = selected().length;
    const key = (k) => inp.dispatchEvent(new KeyboardEvent("keydown", { key: k, code: k, bubbles: true, cancelable: true }));
    const options = () => [...document.querySelectorAll("[data-automation-id='promptOption'], [role='option']")].filter(OA.isVisible);

    OA.setNativeValue(inp, String(value), { commit: false });
    key("Enter"); // 1st Enter: search
    let opts = [];
    const idx = await OA.waitFor(() => {
      opts = options();
      const i = OA.matchOption(opts.map(OA.text), value);
      return i >= 0 ? i + 1 : !strict && opts.length === 1 ? 1 : 0; // +1 so a match at 0 is truthy
    }, { timeout: 3000 }).then((i) => (i ? i - 1 : -1));
    if (idx < 0) {
      // No match: clear what was typed so the next value starts fresh.
      OA.setNativeValue(inp, "", { commit: false });
      key("Escape");
      return false;
    }
    // Move the highlight to the match. The highlighted result carries aria-selected (or
    // aria-activedescendant on the input); with none highlighted yet, the first ArrowDown lands on result 0.
    const active = () => {
      const id = inp.getAttribute("aria-activedescendant");
      return opts.findIndex((o) => (id && o.id === id) || o.getAttribute("aria-selected") === "true");
    };
    for (let guard = 0; active() !== idx && guard < opts.length + 1; guard++) {
      key(active() < idx ? "ArrowDown" : "ArrowUp");
      await OA.sleep(40);
    }
    key("Enter"); // 2nd Enter: pick it
    let added = await OA.waitFor(() => selected().length > before, { timeout: 1500 });
    if (!added && options()[idx]) {
      options()[idx].click(); // fallback: a site where clicking the result is what picks it
      added = await OA.waitFor(() => selected().length > before, { timeout: 1500 });
    }
    await OA.sleep(150);
    return !!added || already(value);
  },

  // Workday dropdowns are buttons that open a listbox.
  extraFields(root) {
    const fields = [];
    root.querySelectorAll("button[aria-haspopup='listbox']").forEach((btn) => {
      if (!OA.isVisible(btn)) return;
      const wrap = btn.closest("[data-automation-id^='formField'], [data-automation-id*='formField']") || btn.parentElement?.parentElement;
      const label = OA.text(wrap?.querySelector("label, legend")) || btn.getAttribute("aria-label") || "";
      if (!btn.dataset.oaId) btn.dataset.oaId = "wd" + Math.random().toString(36).slice(2, 8);
      const current = () => OA.text(btn);
      fields.push({
        id: btn.dataset.oaId,
        kind: "select",
        label,
        required: /\*/.test(label) || btn.getAttribute("aria-required") === "true",
        el: btn,
        options: null, // read lazily
        readOptions: async () => {
          btn.click();
          const list = await OA.waitFor(() => document.querySelector("[role='listbox'] [role='option']"), { timeout: 2500 });
          const labels = list ? [...document.querySelectorAll("[role='listbox'] [role='option']")].map(OA.text).filter(Boolean) : [];
          await this.closeListbox(btn);
          return labels.slice(0, 80);
        },
        apply: async (value) => {
          btn.scrollIntoView({ block: "center" });
          btn.click();
          const ok = await OA.waitFor(() => {
            const opts = [...document.querySelectorAll("[role='listbox'] [role='option']")].filter(OA.isVisible);
            if (!opts.length) return null;
            const idx = OA.matchOption(opts.map(OA.text), value);
            return idx >= 0 ? opts[idx] : null;
          }, { timeout: 3000 });
          if (ok) {
            ok.click();
            await OA.sleep(250);
            return true;
          }
          await this.closeListbox(btn);
          return false;
        },
        hasValue: () => !!current() && !/^select( one)?$/i.test(current()),
      });
    });
    // Multi-select prompt inputs (e.g. "How did you hear about us?")
    root.querySelectorAll("[data-automation-id='multiselectInputContainer'] input, input[data-automation-id='searchBox']").forEach((inp) => {
      if (!OA.isVisible(inp)) return;
      const wrap = inp.closest("[data-automation-id^='formField']");
      const label = OA.text(wrap?.querySelector("label, legend")) || inp.getAttribute("aria-label") || "";
      if (!inp.dataset.oaId) inp.dataset.oaId = "wm" + Math.random().toString(36).slice(2, 8);
      inp.dataset.oaClaimed = "1";
      fields.push({
        id: inp.dataset.oaId,
        kind: "combobox",
        label,
        required: /\*/.test(label),
        el: inp,
        // One value ("How did you hear about us?") or a list (Workday's "Type to Add Skills"):
        // each is typed, searched with Enter, and its matching result picked.
        apply: async (value) => {
          const values = Array.isArray(value) ? value : [value];
          let added = 0;
          for (const v of values.slice(0, 25)) if (await this.addPromptValue(inp, wrap, v, { strict: values.length > 1 })) added++;
          return added > 0;
        },
        hasValue: () => !!wrap?.querySelector("[data-automation-id='selectedItem']"),
      });
    });
    return fields;
  },

  // Workday re-parses the uploaded resume on "My Experience".
  afterResumeUploadDelay: 4000,

  // "My Experience" step: one panel per job or school, created with the section's Add button.
  // Dates are MM / YYYY spinbuttons that only react to keystrokes, hence method "date".
  sections: [
    {
      key: "experience",
      label: "Work experience",
      heading: /^work experience$/i,
      container: "[data-automation-id='workExperienceSection']",
      anchor: "input[data-automation-id='jobTitle'], input[id$='--jobTitle']",
      add: /^add( another)?$/i,
      settle: 600,
      fields: [
        { value: "title", path: "input[data-automation-id='jobTitle'], input[id$='--jobTitle']", label: /job title/i },
        { value: "company", path: "input[data-automation-id='company'], input[id$='--companyName']", label: /company/i },
        { value: "location", path: "input[data-automation-id='location'], input[id$='--location']", label: /location/i },
        { value: "current", path: "input[data-automation-id='currentlyWorkHere'], input[id$='--currentlyWorkHere']", label: /currently work here/i, method: "check" },
        { value: "startMonthNum", path: "[data-automation-id='formField-startDate'] input[data-automation-id='dateSectionMonth-input'], [id$='--startDate-dateSectionMonth-input']", method: "date" },
        { value: "startYear", path: "[data-automation-id='formField-startDate'] input[data-automation-id='dateSectionYear-input'], [id$='--startDate-dateSectionYear-input']", method: "date" },
        { value: "endMonthNum", path: "[data-automation-id='formField-endDate'] input[data-automation-id='dateSectionMonth-input'], [id$='--endDate-dateSectionMonth-input']", method: "date", skipIfCurrent: true },
        { value: "endYear", path: "[data-automation-id='formField-endDate'] input[data-automation-id='dateSectionYear-input'], [id$='--endDate-dateSectionYear-input']", method: "date", skipIfCurrent: true },
        { value: "description", path: "textarea[data-automation-id='description'], textarea[id$='--roleDescription']", label: /role description|description/i },
      ],
    },
    {
      key: "education",
      label: "Education",
      heading: /^education$/i,
      container: "[data-automation-id='educationSection']",
      anchor: "[data-automation-id='formField-schoolItem'], [data-automation-id='formField-school'], input[id$='--schoolName']",
      add: /^add( another)?$/i,
      settle: 600,
      fields: [
        { value: "school", path: "[data-automation-id='formField-schoolItem'] input", method: "prompt" },
        { value: "school", path: "[data-automation-id='formField-school'] input, input[id$='--schoolName']", label: /school|university/i },
        { value: "degree", path: "[data-automation-id='formField-degree'] button[aria-haspopup='listbox'], button[id$='--degree']", method: "listbox" },
        { value: "major", path: "[data-automation-id='formField-fieldOfStudy'] input", method: "prompt" },
        { value: "gpa", path: "[data-automation-id='formField-gradeAverage'] input, input[id$='--gradeAverage']", label: /gpa|grade average/i },
        { value: "startYear", path: "[data-automation-id='formField-firstYearAttended'] input[data-automation-id='dateSectionYear-input'], [id$='--firstYearAttended-dateSectionYear-input']", method: "date" },
        { value: "endYear", path: "[data-automation-id='formField-lastYearAttended'] input[data-automation-id='dateSectionYear-input'], [id$='--lastYearAttended-dateSectionYear-input']", method: "date" },
      ],
    },
  ],

  nextButton() {
    return this.q("[data-automation-id='bottom-navigation-next-button'], button[data-automation-id='pageFooterNextButton']");
  },

  submitButton() {
    const b = this.nextButton();
    return b && /submit/i.test(OA.text(b)) ? b : null;
  },

  isConfirmation() {
    return /application submitted|successfully submitted|thank you for applying/i.test(document.body.innerText.slice(0, 4000));
  },
});
