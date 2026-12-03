// Lever: jobs.lever.co/<company>/<id> (posting) and /<id>/apply (form).
OA.registerAdapter({
  name: "lever",
  detect: (loc) => /^jobs(\.eu)?\.lever\.co$/.test(loc.host),

  isApplicationPage() {
    return /\/apply\/?$/.test(location.pathname) || !!document.querySelector("form#application-form, .application-form form, form[action*='apply']");
  },

  getJob() {
    const title = OA.text(document.querySelector(".posting-headline h2, .posting-header h2, h2"));
    const companySlug = location.pathname.split("/").filter(Boolean)[0] || "";
    let company = document.title.split(" - ")[0];
    if (!company || company === title) company = companySlug.replace(/[-_]/g, " ");
    const description = [...document.querySelectorAll("[data-qa='job-description'], .posting-page .section-wrapper .section, .section.page-centered")]
      .map(OA.textWithoutForms)
      .filter(Boolean)
      .join("\n\n");
    const location_ = OA.text(document.querySelector(".posting-categories .location, .sort-by-location"));
    return { title, company, description: description.slice(0, 20000), location: location_ };
  },

  async goToApplication() {
    if (this.isApplicationPage()) return true;
    const parts = location.pathname.split("/").filter(Boolean);
    if (parts.length >= 2) {
      location.href = `${location.origin}/${parts[0]}/${parts[1]}/apply`;
      return "navigating";
    }
    return false;
  },

  formRoot() {
    return document.querySelector("form#application-form, .application-form form, form") || document;
  },

  extraFields() {
    return [];
  },

  // Lever parses the uploaded resume and overwrites some fields, so give it time first.
  afterResumeUploadDelay: 3500,

  submitButton() {
    return document.querySelector("#btn-submit, [data-qa='btn-submit'], button[type='submit']");
  },

  isConfirmation() {
    return /\/thanks/.test(location.pathname) || /application submitted|thanks for applying/i.test(document.body.innerText.slice(0, 3000));
  },
});
