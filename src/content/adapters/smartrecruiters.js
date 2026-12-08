// SmartRecruiters: jobs.smartrecruiters.com/<Company>/<id>-<slug> (posting) and
// /oneclick-ui/company/<Company>/publication/<uuid> (the form). The form is built from web components,
// every field inside its own shadow root (checked on a live form, Dec 2026).
// Its "Easy Apply" box reads an uploaded resume and fills the form, Experience and Education entries
// included, so the resume goes there first and the rest is filled after SmartRecruiters is done.
OA.registerAdapter({
  name: "smartrecruiters",
  // Its City box lists every town of that name ("Berkeley, MO, US" before "Berkeley, CA, US").
  cityWithState: true,
  detect: (loc) => loc.host === "jobs.smartrecruiters.com",

  isApplicationPage() {
    return /^\/oneclick-ui\//.test(location.pathname) || !!document.querySelector("oc-oneclick-form");
  },

  // The form page has no description and no company name: the background reads both from
  // SmartRecruiters' public posting API (fetchSmartRecruitersPosting), keyed by the URL.
  getJob() {
    const company = decodeURIComponent((location.pathname.match(/^\/(?:oneclick-ui\/company\/)?([^/]+)/) || [])[1] || "");
    const title = OA.text(document.querySelector("h1, [data-test='job-title'], .job-title"));
    const description = this.isApplicationPage() ? "" : OA.textWithoutForms(document.querySelector("[itemprop='description'], .job-sections, main"));
    return { title, company, description: description.slice(0, 20000) };
  },

  async goToApplication() {
    if (this.isApplicationPage()) return true;
    // The posting's "I'm interested" / "Apply" link leads to the form.
    const link = document.querySelector("a[href*='/oneclick-ui/']");
    if (link) {
      location.href = link.href;
      return "navigating";
    }
    return false;
  },

  formRoot() {
    return document.querySelector("oc-oneclick-form") || document;
  },

  // Every field lives in a shadow root. The Easy Apply box is a resume upload too (its section title
  // only says "Easy Apply"), and the first one filled, so SmartRecruiters reads the resume.
  extraFields(root) {
    // Screening questions' Yes/No answers are custom radios (spl-radio role=radio), not inputs.
    const fields = [...OA.openRoots(root).flatMap((r) => OA.collectFields(r)), ...OA.ariaFields(root)];
    const easy = document.querySelector("[data-test='apply-with-resume-container']");
    for (const f of fields) {
      if (f.kind !== "file" || !easy) continue;
      let host = f.el;
      while (host && host.getRootNode() !== document) host = host.getRootNode().host;
      if (host && (host === easy || easy.contains(host))) f.label = "Resume (Easy Apply reads it and fills the form)";
    }
    return fields.sort((a, b) => (/easy apply/i.test(b.label) ? 1 : 0) - (/easy apply/i.test(a.label) ? 1 : 0));
  },

  // SmartRecruiters reads the resume and fills the form, Experience and Education included.
  afterResumeUploadDelay: 6000,

  submitButton() {
    const SUBMIT = /^(submit|submit application|send application|apply)$/i;
    return [...this.formRoot().querySelectorAll("oc-button, spl-button, button")].find((b) => SUBMIT.test(OA.text(b)) && !b.closest("[data-test='apply-with-resume-container']")) || null;
  },

  isConfirmation() {
    return OA.saysThanks() && !document.querySelector("oc-oneclick-form");
  },
});
