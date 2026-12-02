// Greenhouse: boards.greenhouse.io (classic), job-boards.greenhouse.io (new), and /embed/job_app iframes.
OA.registerAdapter({
  name: "greenhouse",
  detect: (loc) => /(^|\.)greenhouse\.io$/.test(loc.host),

  form() {
    return document.querySelector("form#application-form, form#application_form, form[action*='applications'], #application form, form");
  },

  isApplicationPage() {
    const f = this.form();
    return !!(f && f.querySelector("input[type='file'], input[name*='first_name'], #first_name"));
  },

  getJob() {
    const title = OA.text(document.querySelector(".job__title h1, h1.app-title, .app-title, h1"));
    let company = OA.text(document.querySelector(".company-name, .job__header .company"))?.replace(/^at\s+/i, "");
    if (!company) {
      const og = document.querySelector("meta[property='og:site_name']")?.content;
      company = og || decodeURIComponent(location.pathname.split("/").filter(Boolean)[0] || "").replace(/[-_]/g, " ");
    }
    const description = OA.text(document.querySelector(".job__description, #content, #job-description, .job-post-content, main")) || "";
    const location_ = OA.text(document.querySelector(".job__location, .location"));
    return { title, company, description: description.slice(0, 20000), location: location_ };
  },

  async goToApplication() {
    const f = this.form();
    if (f) {
      f.scrollIntoView({ behavior: "smooth", block: "start" });
      return true;
    }
    const btn = [...document.querySelectorAll("a, button")].find((b) => /^apply( for this job| now)?$/i.test(OA.text(b)));
    if (btn) {
      btn.click();
      await OA.waitFor(() => this.form(), { timeout: 5000 });
      return true;
    }
    return false;
  },

  formRoot() {
    return this.form() || document;
  },

  extraFields() {
    return [];
  },

  submitButton() {
    const root = this.formRoot();
    return (
      root.querySelector("#submit_app, button[type='submit'], input[type='submit']") ||
      [...root.querySelectorAll("button")].find((b) => /submit/i.test(OA.text(b)))
    );
  },

  isConfirmation() {
    return /confirmation/.test(location.pathname) || /thank you for applying|application (has been )?(submitted|received)/i.test(document.body.innerText.slice(0, 5000));
  },
});
