// Fallback for any other site: best-effort job scraping and form detection.
OA.registerAdapter({
  name: "generic",
  detect: () => true,

  bestForm() {
    const forms = [...document.querySelectorAll("form")].filter((f) => f.querySelectorAll("input, textarea, select").length >= 3);
    forms.sort((a, b) => b.querySelectorAll("input, textarea, select").length - a.querySelectorAll("input, textarea, select").length);
    return forms[0] || null;
  },

  isApplicationPage() {
    const f = this.bestForm();
    return !!(f && (f.querySelector("input[type='file']") || /email/i.test(f.innerHTML)));
  },

  getJob() {
    const title = OA.text(document.querySelector("h1")) || document.title;
    const company = document.querySelector("meta[property='og:site_name']")?.content || location.host.replace(/^www\.|^jobs\.|^careers\./, "").split(".")[0];
    const description = OA.textWithoutForms(document.querySelector("[class*='description' i], article, main")) || OA.textWithoutForms(document.body).slice(0, 15000);
    return { title, company, description: description.slice(0, 20000) };
  },

  async goToApplication() {
    if (this.isApplicationPage()) return true;
    // Only a link, or a plain button outside any form: a form's own "Apply" is its submit button.
    const FIELDS = "input:not([type='hidden']), textarea, select";
    const insideFields = (b) => {
      for (let e = b.parentElement; e; e = e.parentElement) if (e.querySelectorAll(FIELDS).length >= 3) return true;
      return false;
    };
    const clickable = (b) => b.tagName === "A" || (b.type !== "submit" && !b.closest("form") && !insideFields(b));
    const btn = [...document.querySelectorAll("a, button")].find((b) => /^(apply|apply now|apply for this (job|role|position))$/i.test(OA.text(b)) && clickable(b));
    if (btn) {
      btn.click();
      return "navigating";
    }
    return false;
  },

  formRoot() {
    return this.bestForm() || document;
  },

  // Fields inside open shadow roots (web-component forms) and same-origin iframes (screening
  // questions): collectFields doesn't reach into either.
  extraFields(root) {
    return OA.openRoots(root).flatMap((r) => OA.collectFields(r));
  },

  submitButton() {
    const root = this.formRoot();
    // The text fallback must read like a submit button, not "Apply filters" or "Submit a referral".
    const SUBMIT_TEXT = /^(submit|send|apply)( (my|your))?( application| now)?!?$/i;
    return root.querySelector("button[type='submit'], input[type='submit']") || [...root.querySelectorAll("button")].find((b) => SUBMIT_TEXT.test(OA.text(b)));
  },

  isConfirmation() {
    return OA.saysThanks();
  },
});
