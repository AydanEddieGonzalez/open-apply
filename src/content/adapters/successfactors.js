// SAP SuccessFactors Recruiting, the classic career portal: career<N>.successfactors.com (.eu) and
// *.sapsf.com (.eu), /career, /portalcareer or /sfcareer ?career_ns=job_application&company=<tenant>&
// career_job_req_id=<id>. Structure copied from a live form (Dec 2026); the sign-in page and the page
// after Apply weren't seen.
// - One page: collapsible sections (`[id$=':section']`, closed ones are display:none) and one Apply
//   (`[id$=':_submitBtn']`). Its "Save" button saves a draft and is never pressed.
// - Every id is a widget number ("244:_input"), different per tenant and per page load: nothing here
//   uses a number, only the suffixes.
// - Dropdowns are `input.rcmpaginatedselectinput[role=combobox]` whose list opens in an overlay at the
//   end of <body> (`ul.sf-list-select[role=listbox]`, the id the box's aria-controls names). The list
//   loads 100 options at a time as it scrolls, and each page is its own <ul> with the same id, so the
//   options are read from the scroller around them. Some dropdowns stay disabled until the one before
//   them is answered (Race after Ethnicity; State after Country; School after State).
// - Gender is a radio group (role=radio) with "No Selection" ticked to start: that isn't an answer.
// - Dates are a UI5 web component (`ui5-date-picker-*`, MM/dd/yyyy) with the real <input> two shadow
//   roots deep.
// - Attachments have no file input until the "+" opens a dialog with one ("Upload from Device").
(() => {
  const NO_SEL = /^\s*no selection\s*$/i;
  const DATE_SEL = "ui5-date-picker-xweb-calendar-widget, [ui5-date-picker]";
  const byId = (id) => document.getElementById(id);
  const shown = (el) => !!el && !el.classList.contains("displayNone") && OA.isVisible(el);
  // "244:_input" -> "244"
  const num = (el) => (el?.id || "").match(/^(\d+):/)?.[1] || "";
  const comboValue = (el) => (NO_SEL.test(el.value || "") ? "" : (el.value || "").trim());
  // The question a dropdown asks: its aria-label ("Acknowledgement"), else its <label>.
  const comboLabel = (el) => (el.getAttribute("aria-label") || "").trim() || OA.labelFor(el);
  const optText = (li) => (li.querySelector("a[title]")?.getAttribute("title") || OA.text(li)).trim();

  // The open list of a dropdown: the scroller ("245:") around the <ul> its aria-controls names
  // ("245:_listSelect"). Every 100-option page is a <ul> with that same id, inside the scroller.
  function listOf(input) {
    const id = input.getAttribute("aria-controls") || `${Number(num(input)) + 1}:_listSelect`;
    const ul = byId(id);
    if (!ul || !OA.isVisible(ul)) return null;
    return byId(id.replace(/_listSelect$/, "")) || ul.closest(".sf-combo-listselect") || ul.parentElement;
  }
  const optionsIn = (scroller) => [...scroller.querySelectorAll("li[role='option']")];

  async function openList(input) {
    let list = listOf(input);
    if (list) return list;
    input.scrollIntoView?.({ block: "center" });
    // The arrow button opens it; the box's own click handler too, on sites without the button.
    const btn = byId(`${num(input)}:_selectButton`) || input.parentElement?.querySelector("button");
    OA.press(btn || input);
    list = await OA.waitFor(() => listOf(input), { timeout: 2000 });
    if (!list && btn) {
      OA.press(input);
      list = await OA.waitFor(() => listOf(input), { timeout: 1500 });
    }
    if (list) await OA.waitFor(() => optionsIn(list).length > 0, { timeout: 1500, interval: 100 });
    return list;
  }

  async function closeList(input, list) {
    if (!list || !listOf(input)) return;
    const esc = (el) => el.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", code: "Escape", keyCode: 27, which: 27, bubbles: true, cancelable: true }));
    esc(input);
    if (await OA.waitFor(() => !listOf(input), { timeout: 500, interval: 50 })) return;
    const btn = byId(`${num(input)}:_selectButton`);
    if (btn) OA.press(btn);
    await OA.waitFor(() => !listOf(input), { timeout: 500, interval: 50 });
  }

  // Scrolls the list to its end so the next page of options loads. True when more came in.
  async function loadMore(list) {
    const before = optionsIn(list).length;
    list.scrollTop = list.scrollHeight;
    list.dispatchEvent(new Event("scroll"));
    return !!(await OA.waitFor(() => optionsIn(list).length > before, { timeout: 1200, interval: 100 }));
  }

  // strict: the option holds the name whole ("Stanford" in "Stanford University"). For names (schools,
  // areas of study, degrees) a shared word isn't a match: "Cognitive Science" is not "Computer
  // Science", "Bachelor of Science" is not "Master of Science", and a wrong one is worse than none.
  const holdsName = (text, c) => {
    const b = OA.norm(c);
    return b.length >= 4 && ` ${OA.norm(text)} `.includes(` ${b} `);
  };
  // The option matching one of the candidates, among those loaded. "No Selection" is never an answer.
  // An option that is one of the candidates exactly beats a near match for an earlier candidate
  // ("Bachelor's Degree" over "Master of Science" for "Bachelor of Science"). exactOnly: just those.
  function findOption(list, candidates, strict, exactOnly = false) {
    const opts = optionsIn(list);
    const texts = opts.map((o) => (NO_SEL.test(optText(o)) ? "" : optText(o)));
    for (const c of candidates) {
      const idx = texts.findIndex((t) => t && OA.norm(t) === OA.norm(c));
      if (idx >= 0) return opts[idx];
    }
    if (exactOnly) return null;
    for (const c of candidates) {
      const idx = strict ? texts.findIndex((t) => t && holdsName(t, c)) : OA.matchOption(texts, c);
      if (idx >= 0 && texts[idx]) return opts[idx];
    }
    return null;
  }

  const typeKey = (el, type) => el.dispatchEvent(new KeyboardEvent(type, { key: "a", code: "KeyA", keyCode: 65, which: 65, bubbles: true, cancelable: true }));

  // Picks an option. value: a string, a list of candidates (the first that matches wins), or a
  // function of the options' texts (an EEO answer read from the options). Scrolls for more pages, then
  // types the answer to filter the list. Returns the picked text, or "" when nothing matched.
  async function pick(input, value, { wait = 4000, strict = false } = {}) {
    // A dropdown waiting on the one before it (State after Country) turns on once that's answered.
    if (input.disabled && !(await OA.waitFor(() => !input.disabled, { timeout: wait, interval: 150 }))) return "";
    const list = await openList(input);
    if (!list) return "";
    let candidates = value;
    if (typeof value === "function") {
      candidates = value(optionsIn(list).map(optText).filter((t) => t && !NO_SEL.test(t)));
    }
    candidates = (Array.isArray(candidates) ? candidates : [candidates]).filter((c) => c != null && String(c).trim());
    if (!candidates.length) {
      await closeList(input, list);
      return "";
    }
    // An exact option on a later page beats a near one on the first, so pages load until one turns up.
    // A page holds 100 options: fewer means it's the last, and there's nothing more to wait for.
    const more = () => optionsIn(list).length % 100 === 0;
    let opt = findOption(list, candidates, strict, true);
    for (let page = 0; !opt && page < 12 && more() && (await loadMore(list)); page++) opt = findOption(list, candidates, strict, true);
    if (!opt) opt = findOption(list, candidates, strict);
    if (!opt) {
      // Typing filters the list (its handlers listen on keydown / keyup).
      const was = input.value;
      OA.setNativeValue(input, String(candidates[0]), { commit: false });
      typeKey(input, "keydown");
      typeKey(input, "keyup");
      const l = await OA.waitFor(() => listOf(input), { timeout: 1500 });
      opt = l && (await OA.waitFor(() => findOption(l, candidates, strict), { timeout: 2000 }));
      if (!opt) {
        if (input.value !== was) OA.setNativeValue(input, was, { commit: false });
        await closeList(input, l || list);
        return "";
      }
    }
    const want = optText(opt);
    opt.scrollIntoView?.({ block: "nearest" });
    OA.press(opt);
    const ok = await OA.waitFor(() => OA.norm(comboValue(input)) === OA.norm(want), { timeout: 1500, interval: 100 });
    await closeList(input, listOf(input));
    return ok ? want : "";
  }

  // The "If other, enter ..." text box that goes with a dropdown: the next text box after it in its
  // row, when that box's label says "if other" and no other dropdown sits between them.
  function otherBox(input) {
    const row = input.closest("[id$=':_sectionComponent']") || input.closest("form") || document;
    const after = [...row.querySelectorAll("input.rcmpaginatedselectinput, input[type='text']:not(.rcmpaginatedselectinput)")].filter(
      (el) => input.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING
    );
    const next = after[0];
    if (!next || next.classList.contains("rcmpaginatedselectinput")) return null;
    return /^\W*if other/i.test(OA.labelFor(next)) ? next : null;
  }

  // A dropdown as a field the fill pipeline knows (kind "select", like core's ARIA dropdowns).
  function comboField(el) {
    const label = comboLabel(el);
    return {
      id: el.dataset.oaId || (el.dataset.oaId = `sf-${num(el) || Math.random().toString(36).slice(2)}`),
      kind: "select", aria: true, label, name: "", el,
      required: el.getAttribute("aria-required") === "true" || OA.isRequired(el, label),
      options: null, // read when needed: opening every list to list the fields would flash them all
      readOptions: async () => {
        const list = await openList(el);
        if (!list) return [];
        const texts = optionsIn(list).map(optText).filter((t) => t && !NO_SEL.test(t)).slice(0, 80);
        await closeList(el, list);
        return texts;
      },
      apply: async (value) => {
        // The next dropdown in this section, when it's off: it may be waiting on this one (Race on Ethnicity).
        const area = el.closest("[id$=':sectionContent']") || document;
        const all = [...area.querySelectorAll("input.rcmpaginatedselectinput")];
        const next = all[all.indexOf(el) + 1];
        const dependent = next?.disabled ? next : null;
        if (!(await pick(el, value))) return false;
        // It turns on a moment later: let it, so the fill's second pass finds it.
        if (dependent) await OA.waitFor(() => !dependent.disabled, { timeout: 2500, interval: 150 });
        return true;
      },
      hasValue: () => !!comboValue(el),
      shownText: () => comboValue(el),
    };
  }

  // A radio group: each role=radio names its words with aria-labelledby (a <label> beside it), and the
  // click handler is on the span around it (a click on the radio reaches it). "No Selection" ticked,
  // as Gender starts, is no answer.
  function radioField(group) {
    const radios = [...group.querySelectorAll("[role='radio']")];
    const text = (r) => OA.text(byId(r.getAttribute("aria-labelledby") || "")) || OA.text(r.parentElement);
    const texts = () => radios.map((r) => (NO_SEL.test(text(r)) ? "" : text(r)));
    const checked = () => radios.find((r) => r.getAttribute("aria-checked") === "true");
    const answer = () => (checked() && !NO_SEL.test(text(checked())) ? text(checked()) : "");
    const label = OA.text(byId(group.getAttribute("aria-labelledby") || "")) || (group.getAttribute("aria-label") || "").trim() || OA.labelFor(group);
    return {
      id: group.dataset.oaId || (group.dataset.oaId = `sf-radio-${num(group) || Math.random().toString(36).slice(2, 8)}`),
      kind: "radio", aria: true, label, name: "", el: group, els: radios,
      required: OA.isRequired(group, label),
      options: texts().filter(Boolean),
      apply: async (value) => {
        const idx = OA.matchOption(texts(), Array.isArray(value) ? value[0] : value);
        if (idx < 0 || !texts()[idx]) return false;
        if (radios[idx].getAttribute("aria-checked") !== "true") OA.press(radios[idx]);
        return !!(await OA.waitFor(() => radios[idx].getAttribute("aria-checked") === "true", { timeout: 800, interval: 100 }));
      },
      hasValue: () => !!answer(),
      shownText: answer,
    };
  }

  // MM/dd/yyyy (or the widget's own pattern) from a date the profile or the AI wrote. The first of the
  // month when there's no day ("09/2026"): a form that wants a day still gets the right month.
  function dateText(value, pattern) {
    const p = OA.dateParts(value);
    if (!p) return "";
    const d = String(p.d ?? 1).padStart(2, "0");
    const m = String(p.m).padStart(2, "0");
    return (pattern || "MM/dd/yyyy").replace(/yyyy/i, String(p.y)).replace(/MM/, m).replace(/dd/i, d);
  }
  const dateInput = (picker) => {
    const inner = picker.shadowRoot?.querySelector("[ui5-datetime-input], [ui5-input], ui5-datetime-input-xweb-calendar-widget");
    return inner?.shadowRoot?.querySelector("input") || picker.shadowRoot?.querySelector("input") || null;
  };
  const dateShown = (picker) => (picker.getAttribute("value") || dateInput(picker)?.value || "").trim();

  async function setDate(picker, value) {
    const text = dateText(value, picker.getAttribute("format-pattern"));
    const input = dateInput(picker);
    if (!text || !input) return false;
    if (dateShown(picker) === text) return true;
    picker.scrollIntoView?.({ block: "center" });
    input.focus();
    OA.setNativeValue(input, text, { commit: false });
    // UI5 takes the typed date on Enter or when the box loses focus.
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", code: "Enter", keyCode: 13, which: 13, bubbles: true, composed: true, cancelable: true }));
    input.dispatchEvent(new KeyboardEvent("keyup", { key: "Enter", code: "Enter", keyCode: 13, which: 13, bubbles: true, composed: true, cancelable: true }));
    input.dispatchEvent(new Event("change", { bubbles: true, composed: true }));
    input.blur();
    input.dispatchEvent(new FocusEvent("focusout", { bubbles: true, composed: true }));
    return !!(await OA.waitFor(() => dateShown(picker) === text, { timeout: 1500, interval: 100 }));
  }

  function dateField(picker) {
    const label = (picker.getAttribute("accessible-name") || picker.getAttribute("title") || "").trim() || OA.labelFor(picker);
    return {
      id: picker.dataset.oaId || (picker.dataset.oaId = `sf-date-${Math.random().toString(36).slice(2, 8)}`),
      kind: "text", inputType: "text", label, name: "", el: picker,
      required: picker.hasAttribute("required"),
      apply: (v) => setDate(picker, Array.isArray(v) ? v[0] : v),
      hasValue: () => !!dateShown(picker),
      shownText: () => dateShown(picker),
    };
  }

  // An attachment row (Resume, Cover letter, ...): "+" opens a dialog that holds the file input.
  function attachField(icon) {
    const n = num(icon);
    const box = icon.closest(".attachmentComponentInput");
    const labelEl = box?.previousElementSibling?.matches?.("label") ? box.previousElementSibling : null;
    const label = (OA.text(labelEl) || OA.text(byId(`${n}:_ariaAttachLabel`)).replace(/\brequired\b/i, "")).replace(/^[\s*]+|[\s:]+$/g, "").trim();
    const uploaded = () => shown(byId(`${n}:_attachSuccess`)) || shown(byId(`${n}:_attachDownloadLabel`));
    return {
      id: icon.dataset.oaId || (icon.dataset.oaId = `sf-file-${n}`),
      kind: "file", label, name: label, el: icon,
      required: /\*/.test(OA.text(labelEl)) || /\brequired\b/i.test(OA.text(byId(`${n}:_ariaAttachLabel`))),
      hasValue: uploaded,
      upload: async (file) => {
        if (!OA.isVisible(icon)) return false;
        const dialogs = () => [...document.querySelectorAll("[role='dialog']")].filter(OA.isVisible);
        const before = new Set(dialogs());
        icon.scrollIntoView?.({ block: "center" });
        OA.press(icon);
        // The dialog that just opened, and its "Upload from Device" input (shown or styled away).
        const input = await OA.waitFor(() => {
          for (const d of dialogs()) {
            if (before.has(d)) continue;
            const i = d.querySelector("input[type='file']");
            if (i) return i;
          }
          return null;
        }, { timeout: 3000 });
        if (!input) return false;
        const dialog = input.closest("[role='dialog']");
        await OA.uploadFile(input, file);
        const ok = !!(await OA.waitFor(uploaded, { timeout: 20000, interval: 250 }));
        // Still open (an error, or a site that keeps it up): close it so it can't cover the form.
        if (dialog && OA.isVisible(dialog)) {
          dialog.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", code: "Escape", keyCode: 27, which: 27, bubbles: true, cancelable: true }));
        }
        return ok;
      },
    };
  }

  // The tenant id, cleaned: "NorthwindLive" -> "Northwind", "acmeP" stays (too short a suffix to know).
  const cleanTenant = (t) => String(t || "").replace(/(live|prod|production|dev|test|stage|staging)$/i, "").replace(/[-_]+$/, "").trim();
  const params = () => new URLSearchParams(location.search);
  const tenant = () => byId("career_company")?.value || params().get("company") || byId("company")?.value || "";
  const reqId = () => byId("career_job_req_id")?.value || params().get("career_job_req_id") || "";

  OA.registerAdapter({
    name: "successfactors",
    detect: (loc) => /(^|\.)(successfactors|sapsf)\.(com|eu)$/.test(loc.host) && /^\/(portal|sf)?career/i.test(loc.pathname),

    isApplicationPage() {
      return !!document.querySelector("#rcmJobApplicationCtr, form#careerform [id$=':_submitBtn']");
    },

    // The sign-in page wasn't seen: a shown password box off the form means the user signs in.
    needsSignIn() {
      return !this.isApplicationPage() && [...document.querySelectorAll("input[type='password']")].some(OA.isVisible);
    },

    // The address a job is kept under: the session token in the page's own address changes per visit
    // and some links carry nothing else, so the company and job number come from the form's own
    // hidden fields (jobKey keys these by both).
    jobUrl() {
      const c = tenant();
      const id = reqId();
      if (!c || !id) return "";
      return `${location.origin}${location.pathname}?company=${encodeURIComponent(c)}&career_ns=job_application&career_job_req_id=${encodeURIComponent(id)}`;
    },

    // "Data Science Intern (37511)" on the form; the tab says "Career Opportunities: Apply for ...".
    getJob() {
      const strip = (t) => String(t || "").replace(/\s*\(\s*\d+\s*\)\s*$/, "").trim();
      let title = strip(OA.text(document.querySelector("#rcmJobApplicationCtr h1, [id^='pageTitle'] h1, h1")));
      if (!title) title = strip(document.title.replace(/^.*?apply for\s+/i, ""));
      // "About Northwind" in the footer, when it names the tenant; else the tenant id cleaned up.
      const t = cleanTenant(tenant());
      const about = [...document.querySelectorAll("h2, h3")]
        .map((h) => OA.text(h).match(/^about\s+(.{2,60})$/i)?.[1]?.trim())
        .find((name) => name && t && OA.norm(name).replace(/\s+/g, "").startsWith(OA.norm(t).replace(/\s+/g, "")));
      return { title, company: about || t, location: "" };
    },

    async goToApplication() {
      if (this.isApplicationPage()) return true;
      // Not on the form yet, so an "Apply" here is the posting's (the whole portal page may sit in one form).
      const btn = [...document.querySelectorAll("a, button, [role='button']")].find((b) => /^apply( now)?$/i.test(OA.text(b)) && OA.isVisible(b));
      if (!btn) return false;
      btn.click();
      return (await OA.waitFor(() => this.isApplicationPage(), { timeout: 8000 })) ? true : "navigating";
    },

    // Closed sections are display:none, so their fields would be missed: open them all, once per page
    // (the user may close one again while it's being filled).
    formRoot() {
      const form = document.querySelector("#rcmJobApplicationCtr") || document.querySelector("form#careerform") || document;
      if (!this._expanded && form !== document && form.querySelector(".sectionContentClosed")) {
        this._expanded = true;
        const all = document.querySelector("[id$=':_expandAllSections']");
        if (all && OA.isVisible(all)) all.click();
        // No "Expand all" (or it didn't take): each closed section's own toggle.
        for (const s of form.querySelectorAll("[id$=':sectionContent'].sectionContentClosed")) {
          const n = s.id.replace(/:sectionContent$/, "");
          byId(`${n}:topBar`)?.click();
        }
      }
      return form;
    },

    extraFields(root) {
      const out = [];
      // Dropdowns. Disabled ones wait for the answer they depend on; the fill's second pass gets them.
      for (const el of root.querySelectorAll("input.rcmpaginatedselectinput")) {
        el.dataset.oaClaimed = "1";
        if (el.disabled || !OA.isVisible(el)) continue;
        out.push(comboField(el));
      }
      // Radio groups (Gender).
      for (const g of root.querySelectorAll("[role='radiogroup']")) {
        if (OA.isVisible(g) && g.querySelector("[role='radio']")) out.push(radioField(g));
      }
      // Dates (outside the Work / Education rows, which the sections fill).
      for (const picker of root.querySelectorAll(DATE_SEL)) {
        if (picker.closest("[id$=':_sectionComponent']") || !OA.isVisible(picker)) continue;
        out.push(dateField(picker));
      }
      // Attachments.
      for (const icon of root.querySelectorAll("[id$=':_attachIcon']")) {
        if (!OA.isVisible(icon)) continue;
        out.push(attachField(icon));
      }
      return out;
    },

    // Section dropdowns (method "listbox") and dates (method "date") go through these. School and Area
    // of Study take "Other" plus the name in the "If other" box when the list doesn't have it.
    // Gets the whole list of candidates at once (pickAll): one open of the list, not one per spelling.
    pickAll: true,
    async pickListbox(input, value) {
      if (!input.matches?.("input.rcmpaginatedselectinput")) return false;
      const candidates = (Array.isArray(value) ? value : [value]).filter((v) => v != null && String(v).trim());
      if (!candidates.length) return false;
      const label = comboLabel(input);
      const isName = /school|institution|area of study|field of study|major|discipline/i.test(label);
      if (await pick(input, candidates, { strict: isName || /\bdegree\b/i.test(label) })) return true;
      if (!isName) return false;
      const box = otherBox(input);
      if (!box || (await pick(input, ["Other", "Others", "Not listed", "Other (not listed)"], { wait: 0 })) === "") return false;
      OA.setNativeValue(box, String(candidates[0]));
      OA.mark(box, "filled");
      return true;
    },

    setDate,

    afterResumeUploadDelay: 1500,

    sections: [
      {
        key: "experience",
        label: "Work experience",
        container: (root) => sectionBy(root, /work experience|employment history|work history|previous employ/i),
        entry: "[id$=':_sectionComponent']",
        add: "[id$=':_addRowBtn']",
        settle: 600,
        fields: [
          { value: "company", label: /^\W*(company|employer)( name)?\W*$/i },
          { value: "title", label: /^\W*(position|job title|title)\W*$/i },
          { value: "startDate", path: `:is(${DATE_SEL})[title*='start' i], :is(${DATE_SEL})[title*='from' i]`, method: "date" },
          { value: "endDate", path: `:is(${DATE_SEL})[title*='end' i]`, method: "date", skipIfCurrent: true },
        ],
      },
      {
        key: "education",
        label: "Education",
        container: (root) => sectionBy(root, /education/i),
        entry: "[id$=':_sectionComponent']",
        add: "[id$=':_addRowBtn']",
        settle: 600,
        fields: [
          { value: "school", label: /school|institution name|university|college/i, method: "listbox" },
          { value: "degree", label: /^\W*degree\b/i, method: "listbox" },
          { value: "major", label: /area of study|field of study|major|discipline/i, method: "listbox" },
          { value: "endDate", path: `:is(${DATE_SEL})[title*='complet' i], :is(${DATE_SEL})[title*='graduat' i], :is(${DATE_SEL})[title*='end' i]`, method: "date" },
        ],
      },
    ],

    submitButton() {
      const b = document.querySelector("[id$=':_submitBtn']");
      return b && OA.isVisible(b) ? b : null;
    },

    isConfirmation() {
      return OA.saysThanks() && !this.submitButton();
    },
  });

  // A form section ("[id$=':section']") by its heading's words.
  function sectionBy(root, re) {
    for (const s of root.querySelectorAll("[id$=':section']")) {
      const h = s.querySelector("h2, h3, .rcmFormSectionTitle");
      const words = OA.text(h?.querySelector("button > span:not(.hiddenAriaContent):not([aria-hidden='true'])") || h);
      if (re.test(words)) return s;
    }
    return null;
  }
})();
