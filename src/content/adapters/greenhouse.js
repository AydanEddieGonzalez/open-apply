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
    const description = OA.textWithoutForms(document.querySelector(".job__description, #content, #job-description, .job-post-content, main")) || "";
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

  // Employment and education blocks with "Add another" (new boards use react-select comboboxes;
  // classic boards use name="...[i]..." inputs). Labels are the fallback when ids differ.
  sections: [
    {
      key: "experience",
      label: "Work experience",
      heading: /^(employment|work experience|experience)\*?$/i,
      container: ".employment--container, #employment_section, fieldset.employment",
      anchor: "input[id^='company-name'], input[name*='[company_name]'], input[id*='employment_company_name']",
      add: /^\+?\s*add (another|employment|more)/i,
      fields: [
        { value: "company", path: "input[id^='company-name'], input[name*='[company_name]'], input[id*='company_name']", label: /company|employer/i },
        { value: "title", path: "input[id^='title-'], input[name*='[title]'], input[id*='employment_title']", label: /title/i },
        { value: "current", path: "input[type='checkbox'][id^='current-role'], input[type='checkbox'][name*='current']", label: /current(ly)? (role|work|employ)/i, method: "check" },
        { value: "startMonth", path: "[id^='start-date-month'], [name*='[start_date][month]']", label: /start.*month/i },
        { value: "startYear", path: "[id^='start-date-year'], [name*='[start_date][year]']", label: /start.*year/i },
        { value: "endMonth", path: "[id^='end-date-month'], [name*='[end_date][month]']", label: /end.*month/i, skipIfCurrent: true },
        { value: "endYear", path: "[id^='end-date-year'], [name*='[end_date][year]']", label: /end.*year/i, skipIfCurrent: true },
      ],
    },
    {
      key: "education",
      label: "Education",
      heading: /^education\*?$/i,
      container: ".education--container, #education_section, fieldset.education",
      anchor: "input[id^='school--'], input[id^='school-'], [id*='education_school_name'], [name*='[school_name_id]']",
      add: /^\+?\s*add (another|education|more)/i,
      fields: [
        { value: "school", path: "input[id^='school--'], input[id^='school-'], [id*='education_school_name'], [name*='[school_name_id]']", label: /school|university|college/i },
        { value: "degree", path: "input[id^='degree--'], input[id^='degree-'], select[id*='education_degree'], [name*='[degree_id]']", label: /degree/i },
        { value: "major", path: "input[id^='discipline--'], input[id^='discipline-'], select[id*='education_discipline'], [name*='[discipline_id]']", label: /discipline|major|field of study/i },
        { value: "startMonth", path: "[id^='start-month'], [id*='start_date_month']", label: /start.*month/i },
        { value: "startYear", path: "[id^='start-year'], [id*='start_date_year']", label: /start.*year/i },
        { value: "endMonth", path: "[id^='end-month'], [id*='end_date_month']", label: /end.*month|graduation month/i },
        { value: "endYear", path: "[id^='end-year'], [id*='end_date_year']", label: /end.*year|graduation year/i },
      ],
    },
  ],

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
