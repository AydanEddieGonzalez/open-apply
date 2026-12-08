// Fallback for any other site: best-effort job scraping and form detection.
(() => {
  // Anything a person fills in: native fields plus the ARIA widgets custom forms are built from.
  const FIELD_SEL = "input:not([type='hidden']):not([type='submit']):not([type='button']):not([type='reset']):not([type='image']):not([type='search']), textarea, select, " +
    "[role='combobox'], [aria-haspopup='listbox'], [role='radiogroup'], [role='checkbox'], [role='switch']";
  const BUTTON_SEL = "button, input[type='submit'], [role='button']";
  const PERSON_RE = /e-?mail|phone|first.?name|last.?name|full.?name/i;
  // A search box or search region: whatever holds one is a site header or search bar, not the application.
  const SEARCH_SEL = "[role='search'], input[type='search']";
  const MAX_AGE = 2000; // ms: a safety net for changes the observer can't see (inside shadow roots and iframes)

  // A button's words, or its name when it shows only an icon or an arrow (aria-label="Search").
  const buttonText = (b) => {
    const t = b.tagName === "INPUT" ? (b.value || "").trim() : OA.text(b);
    if (/[\p{L}\p{N}]/u.test(t)) return t;
    return (b.getAttribute?.("aria-label") || b.getAttribute?.("title") || b.value || "").replace(/\s+/g, " ").trim();
  };
  // The next box out, through shadow hosts and same-origin iframes.
  const up = (el) => {
    if (el.parentElement) return el.parentElement;
    const r = el.getRootNode?.();
    if (r?.host) return r.host;
    try {
      return r?.defaultView?.frameElement || null;
    } catch {
      return null;
    }
  };
  // Every box around el, from its parent out to the page's <body>.
  const boxes = (el) => {
    const out = [];
    for (let e = up(el); e; e = up(e)) {
      out.push(e);
      if (e === document.body) break;
    }
    return out;
  };

  const jobTitle = () => OA.text(document.querySelector("h1")) || document.title;
  OA.applyJobTitle = jobTitle; // labelFor tells the form's title heading from a section with it

  let cache = null; // { area, fields, buttons, at }
  let observer = null;
  const watch = () => {
    if (observer || typeof MutationObserver === "undefined" || !document.documentElement) return;
    // New or removed elements, or a box shown or hidden, can move the application area.
    observer = new MutationObserver(() => (cache = null));
    observer.observe(document.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ["style", "hidden", "class", "aria-hidden", "open"] });
  };

  // The element holding the application: a <form> or any box with 3+ fields and a Submit / Next
  // button, and no password box or search / newsletter / sign-in button. The box with the most
  // fields wins (a <form> over a <div> with as many, else the deepest), so the climb stops below
  // the box that also holds the header search or the footer newsletter.
  function findArea() {
    const roots = [document, ...OA.openRoots(document)];
    const all = (sel) => roots.flatMap((r) => [...r.querySelectorAll(sel)]);
    const info = new Map(); // box -> { n, submit, decoy, password }
    const of = (e) => {
      let i = info.get(e);
      if (!i) info.set(e, (i = { n: 0, submit: false, decoy: false, password: false }));
      return i;
    };
    const fields = all(FIELD_SEL).filter((el) => (el.type === "file" || !el.disabled) && OA.isVisible(el));
    for (const el of fields) for (const b of boxes(el)) of(b).n++;
    const buttons = all(BUTTON_SEL);
    const submits = []; // Submit / Next buttons
    for (const btn of buttons) {
      const t = buttonText(btn);
      const submit = OA.SUBMIT_TEXT_RE.test(t) || OA.NEXT_TEXT_RE.test(t);
      const decoy = OA.DECOY_BUTTON_RE.test(t);
      if (!submit && !decoy) continue;
      if (submit) submits.push(btn);
      for (const b of boxes(btn)) {
        if (!info.has(b)) continue; // no field inside: never a candidate
        if (submit) of(b).submit = true;
        if (decoy) of(b).decoy = true;
      }
    }
    // A shown password box (sign-in, create account). A collapsed "create an account (optional)" part doesn't count.
    for (const pw of all("input[type='password']")) if (OA.isVisible(pw)) for (const b of boxes(pw)) if (info.has(b)) of(b).password = true;
    // A search region or search box is a decoy: a role="search" box always, and the boxes around
    // either up to the first one that holds an application of its own beside the search: 3+ fields
    // and a Submit / Next button outside it, and no separate application inside. A form's own
    // type="search" School box stops at the form, so the form still counts. A header search, or a
    // <form role="search"> job filter with an "Apply" button, reaches <body>, so <body> is out.
    const apps = [...info].filter(([, i]) => i.n >= 3 && i.submit && !i.decoy && !i.password).map(([b]) => b);
    for (const s of all(SEARCH_SEL)) {
      const around = boxes(s);
      const within = (el, box) => el === box || boxes(el).includes(box);
      const own = info.get(s)?.n || 0; // fields inside the search itself
      if (info.has(s)) info.get(s).decoy = true;
      for (const b of around) {
        const i = info.get(b);
        if (!i) continue;
        const holdsApp =
          i.n - own >= 3 &&
          submits.some((x) => within(x, b) && !within(x, s)) &&
          !apps.some((a) => a !== b && within(a, b) && !within(s, a) && !within(a, s));
        if (holdsApp) break;
        i.decoy = true;
      }
    }

    let best = null;
    let bestKey = null;
    const qualifies = (i) => i.n >= 3 && i.submit && !i.decoy && !i.password;
    for (const [box, i] of info) {
      if (!qualifies(i)) continue;
      const key = [i.n, box.tagName === "FORM" ? 1 : 0, boxes(box).length];
      if (!bestKey || key[0] > bestKey[0] || (key[0] === bestKey[0] && (key[1] > bestKey[1] || (key[1] === bestKey[1] && key[2] > bestKey[2])))) {
        best = box;
        bestKey = key;
      }
    }
    // A <form> inside the winner that holds most of its fields is the application; the rest are
    // boxes around it a decoy check didn't catch (a language picker, an unnamed newsletter box).
    if (best && best.tagName !== "FORM") {
      const n = info.get(best).n;
      let form = null;
      for (const [box, i] of info) {
        if (box.tagName === "FORM" && qualifies(i) && i.n * 3 >= n * 2 && boxes(box).includes(best) && (!form || i.n > info.get(form).n)) form = box;
      }
      if (form) best = form;
    }
    // No such box (a one-page "apply and create a password" form): the biggest <form> with 3+ shown
    // fields that isn't a search or newsletter, as before. Its password boxes are never collected.
    if (!best) {
      for (const [box, i] of info) {
        if (box.tagName === "FORM" && i.n >= 3 && !i.decoy && (!best || i.n > info.get(best).n)) best = box;
      }
    }
    const inside = (el) => best && (el === best || boxes(el).includes(best));
    return { area: best, fields: best ? fields.filter(inside) : [], buttons: best ? buttons.filter(inside) : [], at: Date.now() };
  }

  // Confirmation state. A thank-you only counts once the form is gone, but a form can vanish for a
  // moment (fields disabled while sending, a step hidden before the next shows), and postings say
  // "Thank you for applying" too. So the thank-you must be new since the form was last seen, and the
  // form must stay gone for two looks a second apart.
  const thanksIn = (text) => (text.match(new RegExp(OA.GENERIC_THANKS_RE.source, "gi")) || []).map((t) => t.toLowerCase().replace(/\s+/g, " "));
  const thanksWithArea = new Set(); // thank-you words on the page while the form was there
  let lastArea = null;
  let goneAt = 0; // first of the looks in a row that found the form gone
  let lastLook = 0;
  const GONE_MS = 1000;
  // The form last seen, still on the page with a field and its Submit showing (disabled or not).
  const areaStillThere = () => {
    if (!lastArea?.isConnected) return false;
    const shown = (sel) => [...lastArea.querySelectorAll(sel)].filter((el) => OA.isVisible(el));
    return shown(FIELD_SEL).length > 0 && shown(BUTTON_SEL).some((b) => OA.SUBMIT_TEXT_RE.test(buttonText(b)) || OA.NEXT_TEXT_RE.test(buttonText(b)));
  };

  function current() {
    watch();
    if (!cache || Date.now() - cache.at > MAX_AGE || (cache.area && !cache.area.isConnected)) {
      cache = findArea();
      if (cache.area) {
        lastArea = cache.area;
        for (const t of thanksIn(OA.pageText())) thanksWithArea.add(t);
      }
    }
    OA.applyArea = cache.area; // labelFor's section headings stay inside it
    return cache;
  }

  OA.registerAdapter({
    name: "generic",
    detect: () => true,

    bestArea() {
      return current().area;
    },

    isApplicationPage() {
      const { area, fields } = current();
      if (!area || fields.length < 3) return false;
      return fields.some((el) => el.type === "file") || fields.some((el) => PERSON_RE.test(OA.labelFor(el) || ""));
    },

    getJob() {
      const title = jobTitle();
      const company = document.querySelector("meta[property='og:site_name']")?.content || location.host.replace(/^www\.|^jobs\.|^careers\./, "").split(".")[0];
      const description = OA.textWithoutForms(document.querySelector("[class*='description' i], article, main")) || OA.textWithoutForms(document.body).slice(0, 15000);
      return { title, company, description: description.slice(0, 20000) };
    },

    async goToApplication() {
      if (this.isApplicationPage()) return true;
      // Only a link, or a plain button outside any form and outside the application area: a form's
      // own "Apply" is its submit button.
      const area = this.bestArea();
      const clickable = (b) => b.tagName === "A" || (b.type !== "submit" && !b.closest("form") && !(area && area.contains(b)));
      const btn = [...document.querySelectorAll("a, button")].find((b) => /^(apply|apply now|apply for this (job|role|position))$/i.test(OA.text(b)) && clickable(b));
      if (btn) {
        btn.click();
        return "navigating";
      }
      return false;
    },

    formRoot() {
      return this.bestArea() || document;
    },

    // Fields inside open shadow roots (web-component forms) and same-origin iframes (screening
    // questions): collectFields doesn't reach into either. Plus custom ARIA widgets (div dropdowns,
    // pill radio groups, switches) everywhere in the form.
    extraFields(root) {
      // Date groups first: they claim their Month / Day / Year boxes before anything collects them.
      const dates = OA.dateGroups(root);
      return [...dates, ...OA.openRoots(root).flatMap((r) => OA.collectFields(r)), ...OA.ariaFields(root)];
    },

    // Only inside the application area: anywhere else a "Submit" can be a search or newsletter box.
    submitButton() {
      const { area, buttons } = current();
      if (!area) return null;
      const live = buttons.filter((b) => b.isConnected);
      return (
        live.find((b) => b.matches("button[type='submit'], input[type='submit']") && !OA.NEXT_TEXT_RE.test(buttonText(b))) ||
        live.find((b) => OA.SUBMIT_TEXT_RE.test(buttonText(b))) ||
        null
      );
    },

    // content.js skips its own "Submit still showing" check off the supported sites, so it's done
    // here: thank-you words, plus a thank-you pop-up, or the form (or its Submit) gone with a
    // thank-you that's new since the form was there, on two looks a second apart (the poll's pace).
    isConfirmation() {
      const text = OA.pageText();
      if (!OA.GENERIC_THANKS_RE.test(text)) {
        goneAt = 0;
        return false;
      }
      if (OA.dialogSaysThanks()) return true;
      cache = null; // a fresh look: the form may have been swapped out a moment ago
      const btn = this.submitButton(); // with the form there, this also notes its thank-you words
      const gone = !(btn && OA.isVisible(btn)) && !areaStillThere();
      const fresh = thanksIn(text).some((t) => !thanksWithArea.has(t));
      if (!gone || !fresh) {
        goneAt = 0;
        return false;
      }
      // Consecutive looks only: a gone moment from long ago (before a pause in polling) starts over.
      if (!goneAt || Date.now() - lastLook > 3 * GONE_MS) goneAt = Date.now();
      lastLook = Date.now();
      return Date.now() - goneAt >= GONE_MS;
    },
  });
})();
