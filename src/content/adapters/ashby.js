// Ashby: jobs.ashbyhq.com/<company>/<id> (overview) and /<id>/application (form).
OA.registerAdapter({
  name: "ashby",
  detect: (loc) => loc.host === "jobs.ashbyhq.com",

  isApplicationPage() {
    return /\/application\/?$/.test(location.pathname) || !!document.querySelector("[class*='application-form'] input, form input[type='file']");
  },

  getJob() {
    const title = OA.text(document.querySelector("h1[class*='title'], h1"));
    const company = decodeURIComponent(location.pathname.split("/").filter(Boolean)[0] || "").replace(/[-_]/g, " ");
    const description = OA.textWithoutForms(document.querySelector("[class*='descriptionText'], [class*='_description'], #overview, main")) || "";
    const location_ = OA.text(document.querySelector("[class*='location'] p, [class*='_location']"));
    return { title, company, description: description.slice(0, 20000), location: location_ };
  },

  async goToApplication() {
    if (this.isApplicationPage()) return true;
    const tab = [...document.querySelectorAll("a, button")].find((a) => /^application$/i.test(OA.text(a)));
    if (tab) {
      tab.click();
      await OA.waitFor(() => this.isApplicationPage(), { timeout: 6000 });
      return true;
    }
    const parts = location.pathname.split("/").filter(Boolean);
    if (parts.length >= 2) {
      location.href = `${location.origin}/${parts[0]}/${parts[1]}/application`;
      return "navigating";
    }
    return false;
  },

  formRoot() {
    return document.querySelector("[class*='application-form'], form") || document;
  },

  // Ashby renders Yes/No questions as button pairs instead of radios.
  extraFields(root) {
    const fields = [];
    const groups = root.querySelectorAll("[class*='yesno' i], [class*='YesNo']");
    groups.forEach((g, i) => {
      const buttons = [...g.querySelectorAll("button")];
      if (buttons.length < 2) return;
      // Start above the group: closest() also tests the element itself, and the group is a div.
      const entry = g.parentElement?.closest("[class*='fieldEntry'], [class*='field-entry'], fieldset") || g.parentElement;
      const labelEl = [...(entry?.querySelectorAll("label, legend, [class*='label' i]") || [])].find((el) => !g.contains(el) && OA.text(el));
      const buttonText = new Set(buttons.map(OA.text));
      const label = OA.text(labelEl) || OA.text(entry).replace(/\s+/g, " ").split(" ").filter((w) => !buttonText.has(w)).join(" ").slice(0, 200);
      if (!g.dataset.oaId) g.dataset.oaId = "ay" + i + Math.random().toString(36).slice(2, 6);
      fields.push({
        id: g.dataset.oaId,
        kind: "radio",
        label,
        required: /\*/.test(label) || !!entry?.querySelector("[aria-required='true'], [class*='required' i]"),
        options: buttons.map(OA.text),
        el: g,
        apply: async (value) => {
          const idx = OA.matchOption(buttons.map(OA.text), value);
          if (idx < 0) return false;
          buttons[idx].click();
          return true;
        },
        hasValue: () => buttons.some((b) => /active|selected/i.test(b.className) || b.getAttribute("aria-pressed") === "true"),
      });
    });
    return fields;
  },

  afterResumeUploadDelay: 2500,

  submitButton() {
    return (
      document.querySelector(".ashby-application-form-submit-button, button[class*='submit' i]") ||
      [...document.querySelectorAll("button")].find((b) => /submit application/i.test(OA.text(b)))
    );
  },

  isConfirmation() {
    return /thank you for applying|application (was )?(successfully )?submitted|we.ve received your application/i.test(document.body.innerText.slice(0, 4000));
  },
});
