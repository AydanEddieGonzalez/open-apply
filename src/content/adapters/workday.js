// Workday: *.myworkdayjobs.com / *.myworkdaysite.com. Multi-step, account-gated, custom widgets.
// Beta: fills the current step, can advance steps, and always stops on the Review step.
OA.registerAdapter({
  name: "workday",
  multiStep: true,
  detect: (loc) => /\.myworkday(jobs|site)\.com$/.test(loc.host),

  q(sel) {
    return document.querySelector(sel);
  },

  isApplicationPage() {
    return /\/apply/.test(location.pathname) && !this.needsSignIn();
  },

  needsSignIn() {
    return !!document.querySelector("[data-automation-id='signInContent'], [data-automation-id='createAccountLink'], input[type='password']");
  },

  // The sign-in or create-account form, for content.js handleAccount: mode "create" when there's a
  // password and a verify box, "signin" with one password box. Workday's own automation ids first,
  // then labels and button text. Its buttons sit under a "click_filter" div that takes the click.
  accountForm() {
    const shown = (sel) => [...document.querySelectorAll(sel)].filter(OA.isVisible);
    const byText = (re) => shown("button, a, [role='button']").find((b) => re.test(OA.text(b)));
    const passwords = shown("input[type='password']");
    const password = shown("[data-automation-id='password']")[0] || passwords[0] || null;
    const verify = shown("[data-automation-id='verifyPassword']")[0] || passwords.find((p) => p !== password) || null;
    if (!password) return null;
    const email = shown("[data-automation-id='email'], input[type='email'], input[autocomplete='email'], input[autocomplete='username']")[0] || null;
    const mode = verify ? "create" : "signin";
    // A button's own click_filter: a sibling in a wrapper that holds only this button (a filter found
    // higher up belongs to another button: Create Account would press Sign In).
    const target = (b) => {
      if (!b) return null;
      const wrap = b.parentElement;
      const own = wrap && wrap.querySelectorAll("button, a, [role='button']").length === 1
        ? [...wrap.children].find((c) => c !== b && c.dataset?.automationId === "click_filter")
        : null;
      return own || b;
    };
    const submit = mode === "create"
      ? shown("[data-automation-id='createAccountSubmitButton']")[0] || byText(/^create account$/i)
      : shown("[data-automation-id='signInSubmitButton']")[0] || byText(/^sign in$/i);
    const consent = mode === "create"
      ? shown("[data-automation-id='createAccountCheckbox']")[0] || shown("input[type='checkbox']").find((c) => OA.CONSENT_RE.test(OA.labelFor(c) || OA.text(c.closest("label, div")))) || null
      : null;
    return {
      mode,
      email,
      password,
      verify: mode === "create" ? verify : null,
      consent,
      submit: target(submit),
      toCreate: mode === "signin" ? target(shown("[data-automation-id='createAccountLink']")[0] || byText(/create account/i)) : null,
      toSignIn: mode === "create" ? target(shown("[data-automation-id='signInLink']")[0] || byText(/^(already have an account\?\s*)?sign in$/i)) : null,
    };
  },

  // On the application steps the only h1 is the careers site's banner ("T-MOBILE CAREERS") and there's
  // no description: the title is left empty there, and the background fills title, company, and
  // description from Workday's job endpoint (saveJob). The host's tenant id is only a fallback name.
  getJob() {
    const onForm = /\/apply/.test(location.pathname);
    const title = OA.text(this.q("[data-automation-id='jobPostingHeader'], h2[data-automation-id*='title']")) || (onForm ? "" : OA.text(this.q("h1")));
    const company = location.host.split(".")[0].replace(/[-_]/g, " ");
    const description = OA.text(this.q("[data-automation-id='jobPostingDescription']")) || "";
    const location_ = OA.text(this.q("[data-automation-id='locations']"));
    return { title, company, description: description.slice(0, 20000), location: location_ };
  },

  async goToApplication() {
    if (/\/apply/.test(location.pathname)) return true;
    const apply = this.q("[data-automation-id='adventureButton'], a[data-automation-id*='apply' i]");
    if (!apply) return false;
    apply.click();
    const manual = await OA.waitFor("[data-automation-id='applyManually']", { timeout: 6000 });
    if (manual) manual.click();
    return "navigating";
  },

  // The first container that actually holds the form's controls. Tenants differ, and an empty
  // match (a header <main>, a wrapper rendered before the step) made the page look like 0 fields.
  formRoot() {
    const candidates = document.querySelectorAll("[data-automation-id='applyFlowPage'], [data-automation-id='applyFlowContainer'], main");
    for (const c of candidates) if (c.querySelector("input, textarea, select, button[aria-haspopup='listbox']")) return c;
    return document;
  },

  // The progress bar's step, else the step's own heading. Not a heading in a pop-up or an error
  // box: one appearing would look like a new step, and the side panel would drop its checklist.
  stepName() {
    const active = this.q("[data-automation-id='progressBarActiveStep']");
    if (OA.text(active)) return OA.text(active);
    const root = this.formRoot();
    const h2 = [...root.querySelectorAll("h2")].find(
      (h) => OA.isVisible(h) && !h.closest("[role='dialog'], [role='alertdialog'], [role='alert'], [data-automation-id*='error' i], [data-automation-id*='popup' i]")
    );
    return OA.text(h2);
  },

  // Only Workday's own step marker counts: the h2 fallback in stepName() can be the job title
  // ("Code Review Engineer"), which would stop a run early.
  isReviewStep() {
    return /review/i.test(OA.text(this.q("[data-automation-id='progressBarActiveStep']"))) || !!this.q("[data-automation-id='reviewJobApplicationPage']");
  },

  // Escape first; click the button again only if the list really is still open (clicking it
  // blindly would re-open a list that Escape already closed).
  async closeListbox(btn) {
    OA.key(document.activeElement || document.body, "Escape");
    await OA.sleep(150);
    if (this.menuOptions(btn).length) {
      btn.click();
      await OA.sleep(150);
    }
    delete btn._oaMenu;
  },

  // Open menus on the page, newest last. Workday's picked answers are pills in a role=listbox
  // (selectedItemList) too, so those aren't menus.
  openLists(btn) {
    return [...document.querySelectorAll("[role='listbox']")].filter(
      (l) => OA.isVisible(l) && !l.matches("[data-automation-id='selectedItemList']") && !l.closest("[data-automation-id='selectedItemList'], [data-automation-id='selectedItem']") && !l.contains(btn)
    );
  },
  // The menu this dropdown button opened, never another one: the list its aria-controls names, else
  // the list that showed up when openMenu clicked it, else (only while the button says it's open) the
  // newest open list. The last dropdown's menu stays on the page for a moment after its pick; taking
  // "the newest open list" then picked the next question's answer in the last question's menu (a
  // sponsorship "No" became "No, I'm not authorized to work in the US").
  menuFor(btn) {
    const id = btn.getAttribute("aria-controls");
    const own = id && document.getElementById(id);
    if (own) return OA.isVisible(own) ? own : null;
    if (btn._oaMenu && OA.isVisible(btn._oaMenu)) return btn._oaMenu;
    if (btn.getAttribute("aria-expanded") !== "true") return null;
    return this.openLists(btn).pop() || null; // menus are added at the end of the page: the last one is the newest
  },
  menuOptions(btn) {
    const list = this.menuFor(btn);
    return list ? [...list.querySelectorAll("[role='option']")].filter((o) => OA.isVisible(o) && !OA.isNoItems(o)) : [];
  },
  async openMenu(btn) {
    if (this.menuOptions(btn).length) return true;
    // Another dropdown's menu still closing: let it go first, so the one that shows up next is this one's.
    await OA.waitFor(() => !this.openLists(btn).length, { timeout: 1000 });
    const before = new Set(this.openLists(btn));
    const opened = () => {
      if (!this.menuFor(btn)) btn._oaMenu = this.openLists(btn).filter((l) => !before.has(l)).pop();
      return this.menuOptions(btn).length;
    };
    btn.scrollIntoView({ block: "center" });
    btn.click();
    if (await OA.waitFor(opened, { timeout: 1200 })) return true;
    // A bare click didn't open it: Workday's own handler, then a full press.
    if (!OA.mainCall("click", btn)?.ok) OA.press(btn);
    return !!(await OA.waitFor(opened, { timeout: 1500 }));
  },
  // Opens a dropdown button and picks the option matching value. The pick goes through Workday's own
  // onClick handler first (a script's click on an option often doesn't register: the rows act on
  // mouse-down), then a click, then a full press, each only while the last one didn't take. Done
  // means the button now shows the option.
  async pickListbox(btn, value) {
    await this.openMenu(btn);
    const opt = await OA.waitFor(() => {
      const opts = this.menuOptions(btn);
      const i = OA.matchOption(opts.map(OA.text), value);
      return i >= 0 ? opts[i] : null;
    }, { timeout: 3000 });
    if (!opt) {
      await this.closeListbox(btn);
      return false;
    }
    const want = OA.norm(OA.text(opt));
    const took = () => !!want && OA.norm(OA.text(btn)).includes(want);
    const steps = [() => OA.mainCall("click", opt)?.ok, () => (opt.click(), true), () => (OA.press(opt), true)];
    for (const step of steps) {
      if (took()) break;
      if (!opt.isConnected || !this.menuOptions(btn).includes(opt)) break; // the menu closed: something was picked
      if (step()) await OA.waitFor(took, { timeout: 800 });
    }
    if (!took() && this.menuOptions(btn).length) await this.closeListbox(btn);
    await OA.sleep(150);
    delete btn._oaMenu; // Workday may reuse the same menu element for the next dropdown
    return took();
  },

  // Searches one value in a Workday search prompt and picks the matching result.
  // strict (lists like skills): only an actual match counts. Otherwise a lone result is taken,
  // which suits single questions whose wording differs from the profile's answer.
  // The search runs through the box's own React handler (workday-main.js): Workday doesn't see text
  // typed from a content script, so a typed search came back "No Items.". Without the helper (or the
  // handler) it's typed and Enter is pressed, as before.
  // Picking: the result's own onClick handler first. Then Workday's two-Enter way: arrow to the
  // matching result and press Enter, but only once the site shows it highlighted (aria-selected /
  // aria-activedescendant); without that marker the arrows are blind and Enter could add a different
  // result, so the result is pressed instead. Each only while the last one didn't take.
  // A list of values for one search-and-pick box (Workday's skills): each is searched and picked in
  // turn, which takes a while, so the side panel shows how far along it is, and a Pause stops it
  // between values. report says how it went: which values this site's catalog didn't have.
  async addPromptValues(inp, wrap, values, name = "Skills") {
    const list = values.slice(0, 25);
    let added = 0;
    const missed = [];
    let paused = false;
    for (const [n, v] of list.entries()) {
      if (OA.stopRun) {
        paused = true;
        break;
      }
      if (list.length > 3) OA.progress?.(`Adding ${name.toLowerCase()}: ${n + 1} of ${list.length}…`);
      if (await this.addPromptValue(inp, wrap, v, { strict: values.length > 1 })) added++;
      else missed.push(v);
    }
    const report = `${name}: added ${added} of ${list.length}` +
      (paused ? ". Paused before the rest" : "") +
      (missed.length ? `. Not found here: ${missed.slice(0, 6).join(", ")}${missed.length > 6 ? "…" : ""}` : "");
    return { added, report };
  },

  async addPromptValue(inp, wrap, value, { strict = false } = {}) {
    // strict: the same skill, never a different one that starts the same ("React" is not
    // "React Native", "Java" is not "Java EE"). Adding those would claim a skill the user doesn't have.
    const same = strict
      ? (a, b) => OA.sameSkill(a, b) || OA.sameSkill(b, a)
      : (a, b) => {
          a = OA.norm(a);
          b = OA.norm(b);
          return !!a && !!b && (a === b || a.startsWith(b + " ") || b.startsWith(a + " "));
        };
    const already = (v) => this.picks(wrap, inp).some((t) => same(t, v));
    if (already(value)) return true;
    const before = this.pickCount(wrap, inp);
    const key = (k) => OA.key(inp, k);
    const options = () => this.resultOptions(inp);
    const pick = (opts) => {
      if (strict) return opts.findIndex((o) => OA.sameSkill(OA.text(o), value));
      const i = OA.matchOption(opts.map(OA.text), value);
      return i >= 0 ? i : opts.length === 1 ? 0 : -1;
    };

    // What the result list shows, as text: the results, or "No Items." (Workday's row for an empty
    // search, which is never a result).
    const listText = () => {
      const opts = options();
      return opts.length ? opts.map(OA.text).join("|") : this.saysNoItems(inp) ? "(no items)" : "";
    };
    const beforePicks = this.picks(wrap, inp);
    // The last search's results stay up until the new ones arrive: don't match against those.
    const stale = listText();
    const viaReact = OA.mainCall("key", inp, { text: String(value), key: "Enter" });
    if (!viaReact?.ok) {
      OA.setNativeValue(inp, String(value), { commit: false });
      key("Enter"); // 1st Enter: search
    }
    let label = "";
    let autoPicked = false;
    const t0 = Date.now();
    // A new result list with no match that stays put a while is the answer: no need to wait out the
    // whole timeout. The search is a request to Workday's server (skillsearch?search=...), which can
    // take seconds, and the list says "No Items." until it answers: so "No Items." only counts once
    // it has stayed 3 seconds, a list of other results after 0.8.
    let noMatch = { list: "", since: 0 };
    let settled = false;
    const found = await OA.waitFor(() => {
      // Workday adds a lone exact result by itself on Enter: that's a pick, checked below.
      if (this.pickCount(wrap, inp) > before) return (autoPicked = true);
      const opts = options();
      const list = listText();
      // (Unless the list stays the same a while: a search can come back with the same results.)
      if (stale && list === stale && Date.now() - t0 < 1000) return false;
      const i = pick(opts);
      if (i >= 0) {
        label = OA.text(opts[i]);
        return true;
      }
      // The last skill's results (often left open after a pick) never count as "no match" for this
      // one: a slow search would end the wait before its own results arrived.
      if (!list || list === stale) return false;
      if (noMatch.list !== list) noMatch = { list, since: Date.now() };
      else if (Date.now() - noMatch.since > (list === "(no items)" ? 3000 : 800)) settled = true;
      return settled;
    }, { timeout: 7000, interval: 100 });
    if (autoPicked) {
      // Only this value counts. A different one Workday picked on its own ("React Native" for
      // "React") is taken off again: it would claim something the user doesn't have.
      const added = this.picks(wrap, inp).filter((t) => !beforePicks.includes(t));
      if (!strict || !added.length || added.some((t) => same(t, value))) return true;
      for (const t of added) await this.removePick(wrap, inp, t);
      return false;
    }
    if (!found || settled) {
      // No match: clear what was typed so the next value starts fresh.
      OA.setNativeValue(inp, "", { commit: false });
      key("Escape");
      return false;
    }
    // The result is looked up again by its text every time: Workday can redraw the list while the
    // highlight moves, and an element read before the redraw is no longer on the page.
    const target = () => options().find((o) => OA.text(o) === label) || null;
    // Live Workday results are checkbox rows: picking one ticks it, and pressing it again UNticks it.
    // So a result already ticked counts as picked and is never pressed.
    if (target() && this.isChecked(target())) return true;
    // Added means a new pick for this result, not just any new pick. Where the field doesn't show its
    // picks as text (only the hidden "N items selected" count), a higher count after choosing this
    // result is the sign.
    const addedIt = () => {
      const t = target();
      if (t && this.isChecked(t)) return true; // the row's own checkbox: the surest sign
      if (this.pickCount(wrap, inp) <= before) return false;
      const texts = this.picks(wrap, inp);
      return !texts.length || texts.some((t) => same(t, label) || same(t, value));
    };
    // 1. The result's own handler.
    const first = target();
    if (first && OA.mainCall("click", first)?.ok && (await OA.waitFor(addedIt, { timeout: 1500 }))) {
      await OA.sleep(150);
      return true;
    }
    if (addedIt()) return true;
    // Workday marks the highlighted result on its row (li menuItem data-automation-selected="true"),
    // others on the option itself (aria-selected) or the input (aria-activedescendant).
    const highlighted = () => {
      const id = inp.getAttribute("aria-activedescendant");
      return (
        options().find((o) => {
          const row = o.closest?.("[data-automation-id='menuItem'], [role='option']");
          return (id && (o.id === id || row?.id === id)) || o.getAttribute("aria-selected") === "true" || row?.getAttribute("aria-selected") === "true" || row?.getAttribute("data-automation-selected") === "true";
        }) || null
      );
    };
    let onTarget = false;
    for (let guard = 0; guard < 30; guard++) {
      const t = target();
      const hl = highlighted();
      if (!t) break;
      if (hl === t) {
        onTarget = true;
        break;
      }
      if (!hl && guard > 0) break; // the site doesn't mark the highlight: stop arrowing, click instead
      const opts = options();
      key(!hl || opts.indexOf(hl) < opts.indexOf(t) ? "ArrowDown" : "ArrowUp");
      await OA.sleep(60);
    }
    let added = false;
    if (onTarget) {
      key("Enter"); // 2nd Enter: pick it
      added = await OA.waitFor(addedIt, { timeout: 1500 });
    }
    // Only press a result that isn't ticked yet: the Enter may have picked it already.
    if (!added && target() && !this.isChecked(target())) {
      // A full press (pointer and mouse down, up, click): result lists often pick on mousedown, so
      // the input doesn't lose focus first. A bare click() was all this sent before.
      OA.press(target());
      added = await OA.waitFor(addedIt, { timeout: 1500 });
    }
    await OA.sleep(150);
    return !!added || already(value);
  },

  // The search results of this prompt only. Workday draws every answer already picked anywhere on
  // the page as a pill that is itself role=option with a promptOption inside ("United States of
  // America (+1)" from the phone code), so a plain search for options found those first: a search
  // with no results "picked" the phone code's pill, and a skill could match an earlier skill's pill.
  // Results open in the popup tied to the widget (data-associated-widget = its multiselect id).
  resultOptions(inp) {
    const id = inp?.getAttribute?.("data-uxi-multiselect-id");
    const all = [...document.querySelectorAll("[data-automation-id='promptOption'], [role='option']")].filter(
      (o) => !o.closest?.("[data-automation-id='selectedItem'], [data-automation-id='selectedItemList']") && OA.isVisible(o)
    );
    // Tied to this widget: a popup marked with its id, or result rows (promptLeafNode) carrying it.
    const own = id ? all.filter((o) => o.closest?.(`[data-associated-widget="${CSS.escape(id)}"], [data-uxi-multiselect-id="${CSS.escape(id)}"]`)) : [];
    const found = own.length ? own : all;
    // A result is listed twice (the role=option row and the promptOption text inside it). Keep the
    // innermost: that's where a real click lands, and handlers on either one still hear it.
    // Workday's "No Items." row (an empty search) is never a result: a lone one was taken as the answer.
    return found.filter((o) => !found.some((x) => x !== o && o.contains?.(x)) && !OA.isNoItems(o));
  },
  // The prompt's result list says "No Items." (its search found nothing).
  saysNoItems(inp) {
    const id = inp?.getAttribute?.("data-uxi-multiselect-id");
    return [...document.querySelectorAll("[data-automation-id='promptOption'], [role='option']")].some(
      (o) => OA.isNoItems(o) && OA.isVisible(o) && (!id || o.closest?.(`[data-associated-widget="${CSS.escape(id)}"], [data-uxi-multiselect-id="${CSS.escape(id)}"]`))
    );
  },
  // Takes a pick off again (its pill's delete button), for a result Workday added on its own that
  // isn't the user's.
  async removePick(wrap, inp, text) {
    const chip = this.chips(wrap, inp).find((c) => OA.text(c) === text);
    const del = chip?.querySelector("[data-automation-id='DELETE_charm'], [data-automation-id*='delete' i], [aria-label*='delete' i], [aria-label*='remove' i], button");
    if (!del) return false;
    if (!OA.mainCall("click", del)?.ok) OA.press(del);
    return !!(await OA.waitFor(() => !this.picks(wrap, inp).includes(text), { timeout: 1500 }));
  },

  // A result row that's ticked (live Workday: promptLeafNode data-automation-checked="Checked", a
  // checkbox inside, and the row's aria-label "Python checked" vs "Python not checked").
  isChecked(o) {
    const leaf = o.closest?.("[data-automation-id='promptLeafNode']");
    const row = o.closest?.("[data-automation-id='menuItem'], [role='option']");
    if (/^checked$/i.test(leaf?.getAttribute("data-automation-checked") || "")) return true;
    if ((leaf || row)?.querySelector?.("input[type='checkbox']")?.checked) return true;
    const aria = row?.getAttribute("aria-label") || "";
    return /\bchecked$/i.test(aria) && !/\bnot checked$/i.test(aria);
  },

  // This prompt's picked pills: inside its question, or in the selectedItemList Workday ties to the
  // widget by id (which can sit outside the question's wrapper).
  chips(wrap, inp) {
    const id = inp?.getAttribute?.("data-uxi-multiselect-id");
    const linked = id ? [...document.querySelectorAll(`[data-automation-id='selectedItemList'][data-uxi-multiselect-id="${CSS.escape(id)}"] [data-automation-id='selectedItem']`)] : [];
    return [...new Set([...(wrap?.querySelectorAll("[data-automation-id='selectedItem']") || []), ...linked])];
  },

  // What's picked in a search-and-pick field, as text: the pills, or the selection label next to the
  // search box. Never what's typed in the box.
  picks(wrap, inp) {
    const chips = this.chips(wrap, inp).map(OA.text).filter(Boolean);
    if (chips.length) return chips;
    const label = OA.text(wrap?.querySelector("[data-automation-id='promptSelectionLabel']"));
    return label ? [label] : [];
  },
  // How many are picked. Workday announces it in a hidden line ("0 items selected") even where the
  // picks aren't drawn as chips.
  pickCount(wrap, inp) {
    const chips = this.chips(wrap, inp).length;
    const m = OA.text(wrap?.querySelector("[data-automation-id='promptAriaInstruction']")).match(/(\d+)\s+items?\s+selected/i);
    return Math.max(chips, m ? Number(m[1]) : 0, chips ? 0 : this.picks(wrap, inp).length);
  },

  promptAnswer(wrap, inp) {
    return this.picks(wrap, inp).join(", ");
  },

  // Workday dropdowns are buttons that open a listbox.
  extraFields(root) {
    const fields = [];
    root.querySelectorAll("button[aria-haspopup='listbox']").forEach((btn) => {
      if (!OA.isVisible(btn)) return;
      const wrap = btn.closest("[data-automation-id^='formField'], [data-automation-id*='formField']") || btn.parentElement?.parentElement;
      const label = OA.text(wrap?.querySelector("label, legend")) || btn.getAttribute("aria-label") || "";
      if (!btn.dataset.oaId) btn.dataset.oaId = "wd" + Math.random().toString(36).slice(2, 8);
      const current = () => OA.text(btn);
      fields.push({
        id: btn.dataset.oaId,
        kind: "select",
        label,
        required: /\*/.test(label) || btn.getAttribute("aria-required") === "true",
        el: btn,
        options: null, // read lazily
        // Only this button's menu (menuFor): never another list's options or a pill list.
        readOptions: async () => {
          const labels = (await this.openMenu(btn)) ? this.menuOptions(btn).map(OA.text).filter(Boolean) : [];
          await this.closeListbox(btn);
          return labels.slice(0, 80);
        },
        apply: (value) => this.pickListbox(btn, value),
        hasValue: () => !!current() && !/^select( one)?$/i.test(current()),
      });
    });
    // Multi-select prompt inputs (e.g. "How did you hear about us?")
    root.querySelectorAll("[data-automation-id='multiselectInputContainer'] input, input[data-automation-id='searchBox']").forEach((inp) => {
      if (!OA.isVisible(inp)) return;
      // The question's wrapper (its label); the widget's own box when a tenant has no formField wrapper.
      const wrap = inp.closest("[data-automation-id^='formField']") || inp.closest("[data-automation-id='multiSelectContainer']");
      const label = OA.text(wrap?.querySelector("label, legend")) || inp.getAttribute("aria-label") || "";
      if (!inp.dataset.oaId) inp.dataset.oaId = "wm" + Math.random().toString(36).slice(2, 8);
      inp.dataset.oaClaimed = "1";
      const field = {
        id: inp.dataset.oaId,
        kind: "combobox",
        label,
        required: /\*/.test(label),
        el: inp,
        multi: true, // topped up from the profile even when some chips are already there
        // One value ("How did you hear about us?") or a list (Workday's "Type to Add Skills"):
        // each is typed, searched with Enter, and its matching result picked.
        apply: async (value) => {
          const values = Array.isArray(value) ? value : [value];
          const name = label.replace(/^\s*type to add\s*/i, "").replace(/\s*\*\s*$/, "") || "Skills";
          const { added, report } = await this.addPromptValues(inp, wrap, values, name);
          if (values.length > 1) field.report = report;
          return added > 0;
        },
        hasValue: () => this.pickCount(wrap, inp) > 0,
        answerText: () => this.promptAnswer(wrap, inp),
      };
      fields.push(field);
    });
    return fields;
  },

  // Workday re-parses the uploaded resume on "My Experience".
  afterResumeUploadDelay: 4000,

  // "My Experience" step: one panel per job or school, created with the section's Add button.
  // Dates are MM / YYYY spinbuttons that only react to keystrokes, hence method "date".
  sections: [
    {
      key: "experience",
      label: "Work experience",
      heading: /^work experience$/i,
      // Live tenants: a role=group named by its h4 ("Work-Experience-section"); older ones: an automation id.
      container: "[role='group'][aria-labelledby='Work-Experience-section'], [data-automation-id='workExperienceSection']",
      anchor: "input[data-automation-id='jobTitle'], input[id$='--jobTitle']",
      add: /^add( another)?$/i,
      settle: 600,
      fields: [
        { value: "title", path: "input[data-automation-id='jobTitle'], input[id$='--jobTitle']", label: /job title/i },
        { value: "company", path: "input[data-automation-id='company'], input[id$='--companyName']", label: /company/i },
        { value: "location", path: "input[data-automation-id='location'], input[id$='--location']", label: /location/i },
        { value: "current", path: "input[data-automation-id='currentlyWorkHere'], input[id$='--currentlyWorkHere']", label: /currently work here/i, method: "check" },
        { value: "startMonthNum", path: "[data-automation-id='formField-startDate'] input[data-automation-id='dateSectionMonth-input'], [id$='--startDate-dateSectionMonth-input']", method: "date" },
        { value: "startYear", path: "[data-automation-id='formField-startDate'] input[data-automation-id='dateSectionYear-input'], [id$='--startDate-dateSectionYear-input']", method: "date" },
        { value: "endMonthNum", path: "[data-automation-id='formField-endDate'] input[data-automation-id='dateSectionMonth-input'], [id$='--endDate-dateSectionMonth-input']", method: "date", skipIfCurrent: true },
        { value: "endYear", path: "[data-automation-id='formField-endDate'] input[data-automation-id='dateSectionYear-input'], [id$='--endDate-dateSectionYear-input']", method: "date", skipIfCurrent: true },
        { value: "description", path: "textarea[data-automation-id='description'], textarea[id$='--roleDescription']", label: /role description|description/i },
      ],
    },
    {
      key: "education",
      label: "Education",
      heading: /^education$/i,
      container: "[role='group'][aria-labelledby='Education-section'], [data-automation-id='educationSection']",
      anchor: "[data-automation-id='formField-schoolItem'], [data-automation-id='formField-school'], input[id$='--schoolName']",
      add: /^add( another)?$/i,
      settle: 600,
      fields: [
        // Live tenants: School is a search-and-pick box (formField-school holding a multiSelectContainer);
        // typed text alone is never a value there. Only a plain School box takes the name as text.
        { value: "school", path: "[data-automation-id='formField-schoolItem'] input, [data-automation-id='formField-school'] [data-automation-id='multiSelectContainer'] input", method: "prompt" },
        { value: "school", path: "[data-automation-id='formField-school'] input:not([data-automation-id='multiSelectContainer'] input), input[id$='--schoolName']", label: /school|university/i },
        { value: "degree", path: "[data-automation-id='formField-degree'] button[aria-haspopup='listbox'], button[id$='--degree']", method: "listbox" },
        { value: "major", path: "[data-automation-id='formField-fieldOfStudy'] input", method: "prompt" },
        { value: "gpa", path: "[data-automation-id='formField-gradeAverage'] input, input[id$='--gradeAverage']", label: /gpa|grade average/i },
        { value: "startYear", path: "[data-automation-id='formField-firstYearAttended'] input[data-automation-id='dateSectionYear-input'], [id$='--firstYearAttended-dateSectionYear-input']", method: "date" },
        { value: "endYear", path: "[data-automation-id='formField-lastYearAttended'] input[data-automation-id='dateSectionYear-input'], [id$='--lastYearAttended-dateSectionYear-input']", method: "date" },
      ],
    },
    {
      // "Websites": empty until its Add button makes a "Websites 1" entry with a URL box.
      key: "websites",
      label: "Websites",
      items: (p) => OA.profileWebsites(p),
      heading: /^websites$/i,
      container: "[role='group'][aria-labelledby='Websites-section'], [data-automation-id='websiteSection'], [data-automation-id='websitesSection']",
      anchor: "input[data-automation-id='website'], input[id$='--url'], input[type='url'], input[type='text']",
      add: /^add( another)?$/i,
      settle: 600,
      fields: [{ value: "url", path: "input[data-automation-id='website'], input[id$='--url'], input[type='url'], input[type='text']", label: /\burl\b|website/i }],
    },
  ],

  nextButton() {
    return this.q("[data-automation-id='bottom-navigation-next-button'], button[data-automation-id='pageFooterNextButton']");
  },

  submitButton() {
    const b = this.nextButton();
    return b && /submit/i.test(OA.text(b)) ? b : null;
  },

  // After Submit, Workday shows a thank-you (on the page or in a dialog), or takes you to your
  // candidate home (/userHome), which lists the job as "Application Submitted". Landing there only
  // counts right after a Submit in this tab: signing in can land there too.
  confirmationUrl() {
    if (!/\/(userHome|candidateHome)\b/i.test(location.pathname)) return false;
    try {
      return !!sessionStorage.getItem("oaPendingSubmit");
    } catch {
      return false;
    }
  },
  isConfirmation() {
    return this.confirmationUrl() || OA.saysThanks() || OA.dialogSaysThanks();
  },
});
