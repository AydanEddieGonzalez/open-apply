// Oracle Recruiting Cloud ("Candidate Experience"): <tenant>.fa.<region>.oraclecloud.com/hcmUI/
// CandidateExperience/<lang>/sites/<site>/job/<id> (posting), then .../apply/email (email and terms, Next),
// then .../apply/section/1: one page with every section and one Submit (checked on a live form, Dec 2026).
// Plain HTML (no shadow roots): labels are <label for>, questions are real radios.
// Its "Import your profile from resume" box reads the resume and fills profile items (Education), so the
// resume goes there first, like SmartRecruiters' Easy Apply.
OA.registerAdapter({
  name: "oracle",
  detect: (loc) => /\.oraclecloud\.com$/.test(loc.host) && /\/hcmUI\/CandidateExperience\//.test(loc.pathname),
  multiStep: true,

  isApplicationPage() {
    return /\/apply(\/|$)/.test(location.pathname);
  },

  // "<Title> - <Company> Careers": the posting's own tab title, on the posting and the form.
  getJob() {
    const parts = document.title.split(/\s+-\s+/);
    const company = parts.length > 1 ? parts.pop().replace(/\s+(careers|jobs|career site)$/i, "").trim() : "";
    const title = parts.join(" - ").trim() || OA.text(document.querySelector(".app-header__current-page-title-container > div, h1.job-details__title"));
    const location_ = OA.text(document.querySelector(".posting-locations li, .job-details__location"));
    return { title, company, location: location_ };
  },

  // The form has no description: the posting's own public endpoint, on this same site (so the page may
  // read it), has the title, location, and description. Once per page.
  async jobDetails() {
    const m = location.pathname.match(/\/sites\/([^/]+)\/job\/(\d+)/);
    if (!m) return null;
    if (!this._details) {
      const url = `/hcmRestApi/resources/latest/recruitingCEJobRequisitionDetails?expand=all&onlyData=true&finder=ById;Id=%22${m[2]}%22,siteNumber=${encodeURIComponent(m[1])}`;
      this._details = fetch(url, { credentials: "omit", signal: AbortSignal.timeout(5000) })
        .then((r) => (r.ok ? r.json() : null))
        .then((d) => {
          const i = d?.items?.[0];
          if (!i) return null;
          const text = (html) => {
            const t = document.createElement("textarea"); // decodes entities; never rendered
            t.innerHTML = String(html || "").replace(/<(br|\/p|\/li|\/h\d|\/div)\b[^>]*>/gi, "\n").replace(/<li\b[^>]*>/gi, "- ").replace(/<[^>]+>/g, "");
            return t.value.replace(/\n{3,}/g, "\n\n").trim();
          };
          const description = [i.ExternalDescriptionStr, i.ExternalResponsibilitiesStr, i.ExternalQualificationsStr].map(text).filter(Boolean).join("\n\n");
          return { title: String(i.Title || "").trim(), location: String(i.PrimaryLocation || "").trim(), description: description.slice(0, 20000) };
        })
        .catch(() => null);
    }
    return this._details;
  },

  async goToApplication() {
    if (this.isApplicationPage()) return true;
    const btn = [...document.querySelectorAll("a, button")].find((b) => /^apply( now)?$/i.test(OA.text(b)) && OA.isVisible(b));
    if (!btn) return false;
    btn.click();
    // A single-page app: the form usually comes up without a page load.
    return (await OA.waitFor(() => this.isApplicationPage(), { timeout: 8000 })) ? true : "navigating";
  },

  formRoot() {
    return document.querySelector("main#main form, main form") || document;
  },

  extraFields(root) {
    const out = [];
    // Title (Mr., Ms., ...) is optional: nothing to guess about the user.
    root.querySelectorAll("input[name='title'][role='combobox']").forEach((el) => (el.dataset.oaClaimed = "skip"));
    // The resume import first, so Oracle reads the resume before the rest is filled. Not again once the
    // form has profile items (Education) or a file in it: reading it twice could add them twice.
    const imp = root.querySelector("input[type='file'].apply-flow-profile-import-awli__file-upload");
    const hasItems = !!root.querySelector(".apply-flow-profile-item-tile:not(.apply-flow-profile-item-tile__new-tile), [class*='profile-item-tile__content']");
    if (imp && !hasItems && !imp.files?.length) {
      out.push({ id: imp.dataset.oaId || (imp.dataset.oaId = "orc-import"), kind: "file", label: "Import your profile from resume", name: "resume-import", required: false, el: imp });
    } else if (imp) imp.dataset.oaClaimed = "skip";
    // Address Line 1 suggests addresses as you type, but takes what's typed: a text box, not a list to pick
    // from (a list's "nothing matched" would erase the street).
    for (const el of root.querySelectorAll("input[name='addressLine1']")) {
      out.push({
        id: el.dataset.oaId || (el.dataset.oaId = "orc-addr1"), kind: "text", inputType: "text", label: OA.labelFor(el), name: "addressLine1", required: OA.isRequired(el, OA.labelFor(el)), el,
        apply: async (v) => {
          OA.setNativeValue(el, String(v));
          await OA.sleep(300);
          OA.key(el, "Escape");
          return !!el.value;
        },
        hasValue: () => !!el.value.trim(),
      });
    }
    // The E-Signature's "Full Name" is a signature: consent, left to the user unless auto-consent is on.
    for (const el of root.querySelectorAll(".apply-flow-block--apply-flow-e-signature input[name='fullName']")) {
      out.push({ id: el.dataset.oaId || (el.dataset.oaId = "orc-esign"), kind: "text", inputType: "text", label: "E-Signature: Full Name", name: "fullName", required: true, el });
    }
    return out;
  },

  afterResumeUploadDelay: 6000,

  buttonByText(re) {
    return [...document.querySelectorAll("main button, .apply-flow-pagination button")].find((b) => re.test(OA.text(b)) && OA.isVisible(b) && !b.closest("[role='dialog'], oj-dialog")) || null;
  },

  // The email page's NEXT (and Next on a form split into pages); the last step has Submit only.
  nextButton() {
    return this.buttonByText(/^next\b/i);
  },

  isReviewStep() {
    return !this.nextButton();
  },

  stepName() {
    return /\/apply\/email/.test(location.pathname) ? "Email" : "Application";
  },

  submitButton() {
    return this.buttonByText(/^submit( application)?$/i);
  },

  confirmationUrl() {
    return /\/(thank-?you|confirmation)/i.test(location.pathname);
  },

  isConfirmation() {
    return this.confirmationUrl() || (OA.saysThanks() && !this.submitButton());
  },
});
