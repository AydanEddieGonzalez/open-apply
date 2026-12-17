// SmartRecruiters: jobs.smartrecruiters.com/<Company>/<id>-<slug> (posting) and
// /oneclick-ui/company/<Company>/publication/<uuid> (the form). The form is built from web components,
// every field inside its own shadow root (checked on a live form, Dec 2026).
// Its "Easy Apply" box reads an uploaded resume and fills the form, Experience and Education entries
// included, so the resume goes there first and the rest is filled after SmartRecruiters is done.
(() => {
const PUB_RE = /^\/oneclick-ui\/company\/[^/]+\/publication\/([0-9a-f-]{36})/i;
const postingNote = (pub) => "oa-sr-posting:" + pub.toLowerCase();
// On a posting page (/<Company>/<id>-<slug>): remember it as the job of the form its Apply link opens.
function notePosting() {
  if (!/^\/[^/]+\/\d{6,}(-|\/|$)/.test(location.pathname)) return;
  const pub = (document.querySelector("a[href*='/oneclick-ui/']")?.getAttribute("href") || "").match(/\/publication\/([0-9a-f-]{36})/i)?.[1];
  if (!pub) return;
  try {
    sessionStorage.setItem(postingNote(pub), location.origin + location.pathname);
  } catch {}
}

OA.registerAdapter({
  name: "smartrecruiters",
  // Its City box lists every town of that name ("Berkeley, MO, US" before "Berkeley, CA, US").
  cityWithState: true,
  // Step 1 (your details, Next) and sometimes step 2 (/screening, "Preliminary questions", Submit).
  multiStep: true,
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

  // The form's address shows only its publication's id (and /screening on step 2), never the posting's,
  // so the posting page notes which form its Apply link opens (this tab's sessionStorage: same site),
  // and the form is kept under the posting's address: one record, fit score, and tracker row for both.
  // A form opened some other way returns "" (its own address; storage keys it by the publication id).
  jobUrl() {
    const pub = location.pathname.match(PUB_RE)?.[1];
    if (!pub) {
      notePosting();
      return "";
    }
    try {
      return sessionStorage.getItem(postingNote(pub)) || "";
    } catch {
      return "";
    }
  },

  async goToApplication() {
    if (this.isApplicationPage()) return true;
    // The posting's "I'm interested" / "Apply" link leads to the form.
    const link = document.querySelector("a[href*='/oneclick-ui/']");
    if (link) {
      notePosting();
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
    // Once the form has Experience or Education entries (read from the resume before, or typed in),
    // reading the resume again would redo or duplicate them: Easy Apply is left alone then.
    const filledIn = !!document.querySelector("oc-experience-entry, oc-education-entry");
    const easy = document.querySelector("[data-test='apply-with-resume-container']");
    const inEasy = (f) => {
      let host = f.el;
      while (host && host.getRootNode() !== document) host = host.getRootNode().host;
      return !!(easy && host && (host === easy || easy.contains(host)));
    };
    const out = [];
    for (const f of fields) {
      if (f.kind !== "file" || !inEasy(f)) out.push(f);
      else if (!filledIn) out.unshift(Object.assign(f, { label: "Resume (Easy Apply reads it and fills the form)" }));
    }
    return out;
  },

  // SmartRecruiters reads the resume and fills the form, Experience and Education included.
  afterResumeUploadDelay: 6000,

  // The footer's buttons are spl-button components: the real <button> is in their shadow root, and a
  // click on it reaches the site's own handler on the component.
  footerButton(re) {
    const host = [...document.querySelectorAll("oc-button, spl-button")].find(
      (b) => re.test(OA.text(b)) && OA.isVisible(b) && !b.closest("[data-test='apply-with-resume-container'], oc-experience-entry, oc-education-entry")
    );
    if (!host) return null;
    const spl = host.matches("spl-button") ? host : host.querySelector("spl-button");
    return spl?.shadowRoot?.querySelector("button") || spl || host;
  },

  nextButton() {
    return this.footerButton(/^(next|continue)$/i);
  },

  // The last step is the one with Submit and no Next (a one-step form's only step, or /screening).
  isReviewStep() {
    return !this.nextButton();
  },

  stepName() {
    return /\/screening\/?$/.test(location.pathname) ? OA.text(document.querySelector("oc-screening-questions h2")) || "Preliminary questions" : "Your details";
  },

  submitButton() {
    return this.footerButton(/^(submit|submit application|send application)$/i);
  },

  isConfirmation() {
    return OA.saysThanks() && !document.querySelector("oc-oneclick-form");
  },
});
})();
