// Amazon, Google, and Microsoft run their own career sites. Their posting pages were copied from the live
// sites (Dec 2026). Their application forms sit behind each company's sign-in and haven't been seen live yet,
// so the form itself is handled like an unknown site: the generic adapter's application-area search,
// labels, and confirmation check (`generic: true` turns on core.js's extra label rules, and Autopilot
// never auto-submits). What each adapter adds: the posting's title, company, and description, the site's
// own Apply button, sign-in waiting, and Next / Continue between steps.
// Sign-in is always the user's: OpenApply never signs into or creates a Google, Microsoft, or Amazon account.
(() => {
  const generic = () => OA.adapters.find((a) => a.name === "generic");
  const shown = (sel, root = document) => [...root.querySelectorAll(sel)].filter((el) => OA.isVisible(el));
  const SIGN_IN_RE = /^(sign in|log ?in|sign in to apply|sign in or create an account|create (an )?account)$/i;
  const NEXT_RE = /^(next|continue|save (and|&) continue|next step|save and next)$/i;
  const SUBMIT_RE = /^(submit|submit (my )?application|send application|complete application)!?$/i;

  // The text of a posting's sections, under their own headings ("About the job", "Basic Qualifications").
  const sectionsText = (els) =>
    els
      .map((el) => OA.textWithoutForms(el))
      .filter(Boolean)
      .join("\n\n")
      .slice(0, 20000);

  // A password box, or (on an apply address) a sign-in button with no application form on the page.
  const signInShown = (onApply) => {
    if (shown("input[type='password']").length) return true;
    if (!onApply || generic().bestArea()) return false;
    return shown("main a, main button, [role='main'] a, [role='main'] button, form button").some((b) => SIGN_IN_RE.test(OA.text(b)));
  };

  // Shared by the three: the form is found the generic way, Next and Submit are read inside it.
  const base = {
    generic: true,
    multiStep: true,

    isApplicationPage() {
      if (this.needsSignIn()) return false;
      return (this.onApplyPath() && !!generic().bestArea()) || generic().isApplicationPage();
    },

    needsSignIn() {
      return signInShown(this.onApplyPath());
    },

    formRoot() {
      return generic().formRoot();
    },

    extraFields(root) {
      return generic().extraFields(root);
    },

    buttonByText(re) {
      const area = generic().bestArea() || document.querySelector("main, [role='main']") || document.body;
      const roots = [area, ...OA.openRoots(area)];
      return roots.flatMap((r) => shown("button, [role='button'], input[type='submit']", r)).find((b) => re.test(OA.text(b) || b.value || "")) || null;
    },

    nextButton() {
      return this.buttonByText(NEXT_RE);
    },

    isReviewStep() {
      return !this.nextButton();
    },

    // The step's headings: a form that swaps steps in place keeps its address, so content.js tells one
    // step from the next by these (all of them: a form can keep its own title above every step).
    stepName() {
      const area = generic().bestArea();
      return area ? shown("h1, h2, h3, legend, [role='heading']", area).map((h) => OA.text(h)).filter(Boolean).join(" · ").slice(0, 200) : "";
    },

    submitButton() {
      return this.buttonByText(SUBMIT_RE) || generic().submitButton();
    },

    confirmationUrl() {
      return /\/(thank-?you|confirmation|application-submitted|submitted)(\/|$)/i.test(location.pathname);
    },

    isConfirmation() {
      return this.confirmationUrl() || generic().isConfirmation();
    },

    // The posting's own Apply link or button (a link loads the form; a button may open it in place).
    async clickApply(btn) {
      if (!btn) return generic().goToApplication();
      btn.click();
      if (btn.tagName === "A" && btn.getAttribute("href") && !btn.getAttribute("href").startsWith("#")) return "navigating";
      return (await OA.waitFor(() => this.isApplicationPage() || this.needsSignIn(), { timeout: 8000 })) ? true : "navigating";
    },
  };

  // ---------------- Amazon ----------------
  // Posting: www.amazon.jobs/<lang>/jobs/<id>/<slug> (h1.title, .section blocks with h2 headings, #apply-button).
  // Apply: www.amazon.jobs/applicant/jobs/<id>/apply or account.amazon.jobs/jobs/<id>/apply, after an
  // amazon.jobs sign-in (passport.amazon.jobs). storage.js's jobKey gives all of them one record per job,
  // so the description read on the posting is there on the form.
  OA.registerAdapter({
    ...base,
    name: "amazon",
    detect: (loc) => /(^|\.)amazon\.jobs$/.test(loc.host),

    onApplyPath() {
      return /\/apply(\/|$)/.test(location.pathname) || /^\/applicant\//.test(location.pathname);
    },

    needsSignIn() {
      if (location.host.startsWith("passport.") || /\/(login|sign-?in)(\/|$)/i.test(location.pathname)) return true;
      return signInShown(this.onApplyPath());
    },

    getJob() {
      const title = document.querySelector("h1.title")?.getAttribute("title") || OA.text(document.querySelector("h1.title, h1"));
      const sections = [...document.querySelectorAll(".section")].filter((s) => s.querySelector(":scope > h2") || s.classList.contains("description"));
      const location_ = OA.text(document.querySelector(".association-content li"));
      return { title: /apply|application/i.test(title) && this.onApplyPath() ? "" : title, company: "Amazon", description: sectionsText(sections), location: location_ };
    },

    async goToApplication() {
      if (this.isApplicationPage()) return true;
      return this.clickApply(document.querySelector("#apply-button"));
    },
  });

  // ---------------- Google ----------------
  // Posting: www.google.com/about/careers/applications/jobs/results/<id>-<slug>. The job's box carries
  // data-id; its h2 is the title, the "corporate_fare" icon's text the company (Google, YouTube, ...),
  // and divs with an h3 (About the job, Minimum qualifications, Responsibilities) the description.
  // Apply: .../applications/apply?jobId=<token>, after a Google sign-in. That page has no description,
  // and its jobId isn't the posting's id, so the posting (and its address) is kept in this tab's
  // sessionStorage under the Apply link's jobId and read back on the form.
  const googleIcon = (name) => [...document.querySelectorAll("i.google-material-icons, i[class*='material-icons']")].find((i) => i.textContent.trim() === name);
  const googleKey = (jobId) => "oa-google-job:" + jobId;
  const googlePostingKey = (jobId) => "oa-google-posting:" + jobId;
  const googleApplyId = () => {
    const apply = document.querySelector("#apply-action-button, a[aria-label='Apply'][href*='apply']");
    return apply ? new URL(apply.getAttribute("href"), location.href).searchParams.get("jobId") : "";
  };
  const GOOGLE_POSTING_RE = /\/applications\/jobs\/results\/\d+/;
  // On a posting page: remember its address as the job of the form its Apply link opens.
  const noteGooglePosting = () => {
    const jobId = GOOGLE_POSTING_RE.test(location.pathname) && googleApplyId();
    if (!jobId) return;
    try {
      sessionStorage.setItem(googlePostingKey(jobId), location.origin + location.pathname);
    } catch {}
  };

  OA.registerAdapter({
    ...base,
    name: "google",
    detect: (loc) => /^(www\.)?google\.com$/.test(loc.host) && /^\/about\/careers\/applications\//.test(loc.pathname),

    onApplyPath() {
      return /\/applications\/apply(\/|$)/.test(location.pathname);
    },

    getJob() {
      if (this.onApplyPath()) {
        const params = new URLSearchParams(location.search);
        let saved = null;
        try {
          saved = JSON.parse(sessionStorage.getItem(googleKey(params.get("jobId"))) || "null");
        } catch {}
        return { title: saved?.title || params.get("title") || "", company: saved?.company || "Google", description: saved?.description || "", location: saved?.location || "" };
      }
      const box = document.querySelector("[data-id] h2")?.closest("[data-id]") || document;
      const title = OA.text(box.querySelector("h2"));
      const iconText = (name) => {
        const i = googleIcon(name);
        return i ? OA.text(i.parentElement).replace(name, "").trim() : "";
      };
      const sections = [...box.querySelectorAll("div > h3:first-child")].map((h) => h.parentElement);
      const job = { title, company: iconText("corporate_fare") || "Google", description: sectionsText(sections), location: iconText("place") };
      const jobId = googleApplyId();
      if (jobId && title) {
        try {
          sessionStorage.setItem(googleKey(jobId), JSON.stringify(job));
        } catch {}
      }
      noteGooglePosting();
      return job;
    },

    // The form's address names only its own token, so it's kept under the posting's address when the
    // tab came from it: one record, fit score, and tracker row for both. A form opened some other way
    // returns "" (its own address and key; already-applied matching falls back to company + title).
    jobUrl() {
      if (!this.onApplyPath()) {
        noteGooglePosting();
        return "";
      }
      try {
        return sessionStorage.getItem(googlePostingKey(new URLSearchParams(location.search).get("jobId"))) || "";
      } catch {
        return "";
      }
    },

    async goToApplication() {
      if (this.isApplicationPage()) return true;
      this.getJob(); // keeps the posting for the form page
      return this.clickApply(document.querySelector("#apply-action-button, a[aria-label='Apply'][href*='apply']"));
    },
  });

  // ---------------- Microsoft ----------------
  // apply.careers.microsoft.com (Eightfold; jobs.careers.microsoft.com redirects there): a posting is
  // /careers/job/<id> or /careers?pid=<id>. Only the page itself is read (its job API is for its own app).
  OA.registerAdapter({
    ...base,
    name: "microsoft",
    detect: (loc) => /^(apply|jobs)\.careers\.microsoft\.com$/.test(loc.host),

    onApplyPath() {
      return /\/apply(\/|$)/i.test(location.pathname) || /[?&](apply|step)=/i.test(location.search);
    },

    getJob() {
      const title = OA.text(document.querySelector("main h1, h1"));
      const desc = document.querySelector("[class*='job-description' i], [class*='jobDescription'], [data-test-id*='description' i], [class*='description' i]");
      return {
        title: /^(careers|search jobs|apply)$/i.test(title) ? "" : title,
        company: "Microsoft",
        description: OA.textWithoutForms(desc || document.querySelector("main")).slice(0, 20000),
        location: OA.text(document.querySelector("[class*='location' i]")),
      };
    },

    async goToApplication() {
      if (this.isApplicationPage()) return true;
      const btn = shown("a, button").find((b) => /^(apply|apply now|apply for this (job|role|position))$/i.test(OA.text(b)) && !b.closest("form"));
      return this.clickApply(btn);
    },
  });
})();
