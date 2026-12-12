// Repeatable sections (work experience, education): fill every entry from the profile.
// Config-driven, like a fill script: each section says where it lives, how to add another
// entry, and where each value goes. Adapters provide configs in `adapter.sections`.
//
// Section config:
// {
//   key: "experience" | "education",          profile array to read
//   items: (profile) => [...],                 entries built from other profile fields instead (websites)
//   label: "Work experience",                 shown in the side panel's checklist
//   heading: /work experience|employment/i,   finds the section by its heading when `container` misses
//   container: "css, css" | (root) => el,     section root (optional)
//   entry: "css",                             one element per entry, or:
//   anchor: "css",                            a field that appears once per entry (e.g. the job title input);
//                                             each entry is the largest ancestor holding just one anchor
//   add: "css" | /button text/,               the "Add" / "Add another" button inside the section
//   max: 8,
//   fields: [{ value: "title", path: "css with {i}", label: /job title/i, method: "text|select|combobox|check|listbox|prompt|date" }]
// }
// Paths starting with "/" or "./" are XPath; everything else is CSS. "{i}" is the entry index.
(() => {
  if (!window.OA || OA.fillSections) return;

  const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

  // "Sep 2026" | "09/2026" | "2026" | "Present" -> { month: 9, year: "2026", present }
  OA.parseResumeDate = (s) => {
    s = String(s || "").trim();
    if (!s) return {};
    if (/present|current|now|today/i.test(s)) return { present: true };
    let m = s.match(/^(\d{1,2})[/-](\d{4})$/);
    if (m) return { month: +m[1], year: m[2] };
    m = s.match(/^(\d{4})[/-](\d{1,2})([/-]\d{1,2})?$/); // ISO: 2026-09, 2026-09-01
    if (m) return { month: +m[2], year: m[1] };
    m = s.match(/^(\d{1,2})[/-]\d{1,2}[/-](\d{4})$/); // US month/day/year: 9/1/2026
    if (m) return { month: +m[1], year: m[2] };
    m = s.match(/([A-Za-z]{3,})\.?\s*,?\s*(\d{4})/);
    if (m) {
      const i = MONTHS.findIndex((x) => x.toLowerCase().startsWith(m[1].toLowerCase().slice(0, 3)));
      return { month: i >= 0 ? i + 1 : undefined, year: m[2] };
    }
    m = s.match(/(\d{4})/);
    return m ? { year: m[1] } : {};
  };

  const pad = (n) => (n ? String(n).padStart(2, "0") : "");

  // Common degree names on ATS dropdowns, so "Bachelor of Arts" can match "Bachelor's Degree".
  function degreeCandidates(d) {
    const s = String(d || "");
    const out = [s];
    if (/bachelor|\bb\.?(a|s|sc|eng)\b/i.test(s)) out.push("Bachelor's Degree", "Bachelor's", "Bachelors", "BA", "BS");
    else if (/master|\bm\.?(a|s|sc|eng)\b|mba/i.test(s)) out.push(/mba/i.test(s) ? "MBA" : "Master's Degree", "Master's", "Masters");
    else if (/ph\.?d|doctor/i.test(s)) out.push("Doctor of Philosophy (Ph.D.)", "Ph.D.", "PhD", "Doctorate");
    else if (/associate/i.test(s)) out.push("Associate's Degree", "Associate's");
    else if (/high school|diploma|ged/i.test(s)) out.push("High School", "High School Diploma");
    return out.filter(Boolean);
  }

  // Flatten one profile entry into the values a form asks for.
  OA.entryValues = (key, e) => {
    const start = OA.parseResumeDate(e.start);
    const end = OA.parseResumeDate(e.end);
    const base = {
      startMonth: start.month ? MONTHS[start.month - 1] : "",
      startMonthNum: pad(start.month),
      startYear: start.year || "",
      endMonth: end.month ? MONTHS[end.month - 1] : "",
      endMonthNum: pad(end.month),
      endYear: end.year || "",
      startDate: start.year ? [pad(start.month), start.year].filter(Boolean).join("/") : "",
      endDate: end.year ? [pad(end.month), end.year].filter(Boolean).join("/") : "",
      current: !!end.present,
    };
    if (key === "experience") {
      return { ...base, title: e.title, company: e.company, location: e.location, description: (e.bullets || []).map((b) => "• " + b).join("\n") };
    }
    if (key === "websites") return { url: e.url };
    return { ...base, school: e.school, degree: degreeCandidates(e.degree), major: e.major, gpa: e.gpa };
  };

  // Websites a form's repeatable "Websites" section gets: the profile's site and GitHub (LinkedIn has
  // its own field on these forms, and they ask for no social media here). Sites validate the URL,
  // so a bare "example.com" gets its https://.
  const withScheme = (u) => (u && !/^[a-z]+:\/\//i.test(u) ? "https://" + u : u);
  OA.profileWebsites = (p) => [...new Set([p.website, p.github].map((u) => withScheme((u || "").trim())).filter(Boolean))].map((url) => ({ url }));

  // ---------- Finding things ----------
  function query(root, path, i) {
    if (!path) return null;
    const p = path.replace(/\{i\}/g, i);
    if (p.startsWith("/") || p.startsWith("./")) {
      const r = document.evaluate(p.startsWith("/") && root !== document ? "." + p : p, root, null, XPathResult.FIRST_ORDERED_NODE_TYPE, null);
      return r.singleNodeValue;
    }
    try {
      return root.querySelector(p);
    } catch {
      return null;
    }
  }

  function findContainer(cfg, root) {
    const direct = typeof cfg.container === "function" ? cfg.container(root) : cfg.container && query(root, cfg.container);
    if (direct) return direct;
    const c = findByHeading(cfg, root);
    // The label-only fallback must land on a small section, never the whole form.
    if (c && cfg.generic && (c.querySelectorAll("input, select, textarea").length > 14 || c.querySelector("input[type='email'], input[type='file']"))) return null;
    return c;
  }

  function findByHeading(cfg, root) {
    if (!cfg.heading) return null;
    // A heading-ish element whose text names the section; the section is its nearest ancestor that also holds inputs.
    const heads = [...root.querySelectorAll("h1, h2, h3, h4, h5, legend, [role='heading'], label, span, div")].filter((el) => {
      const t = OA.text(el);
      return t.length < 60 && cfg.heading.test(t) && el.children.length <= 3;
    });
    for (const h of heads) {
      let node = h.parentElement;
      for (let k = 0; k < 6 && node; k++, node = node.parentElement) {
        if (node.querySelector("input, select, textarea, button") && !node.matches("form")) return node;
      }
    }
    return null;
  }

  function addButton(cfg, container) {
    if (typeof cfg.add === "string") {
      const b = query(container, cfg.add);
      if (b && OA.isVisible(b)) return b;
    }
    const re = cfg.add instanceof RegExp ? cfg.add : /^\+?\s*add( another| more| new)?\b/i;
    // Last matching button wins: "Add another" usually sits after the existing entries.
    const btns = [...container.querySelectorAll("button, a[role='button'], [role='button']")].filter((b) => OA.isVisible(b) && re.test(OA.text(b) || b.getAttribute("aria-label") || ""));
    return btns.pop() || null;
  }

  // Entry roots, in document order.
  function entries(cfg, container) {
    if (cfg.generic) return [container];
    if (cfg.entry) return [...container.querySelectorAll(cfg.entry)].filter(OA.isVisible);
    if (!cfg.anchor) return [];
    const anchors = [...container.querySelectorAll(cfg.anchor)].filter((el) => OA.isVisible(el) || el.type === "hidden");
    return anchors.map((a) => {
      let node = a;
      while (node.parentElement && node.parentElement !== container && anchors.filter((x) => node.parentElement.contains(x)).length === 1) node = node.parentElement;
      return node;
    });
  }

  // ---------- Setting values ----------
  async function apply(el, method, value) {
    const candidates = Array.isArray(value) ? value : [value];
    // A site's own pickers: one call with every candidate (SuccessFactors opens its long list once),
    // and its own date widget.
    if (method === "listbox" && siteAdapter?.pickListbox && siteAdapter.pickAll) return siteAdapter.pickListbox(el, candidates.filter((v) => v != null && v !== ""));
    if (method === "date" && siteAdapter?.setDate) return siteAdapter.setDate(el, String(candidates[0] ?? ""));
    if (method === "check") {
      const want = !!value;
      if (el.type === "checkbox") OA.setChecked(el, want);
      else if ((el.getAttribute("aria-checked") === "true") !== want) el.click();
      return want;
    }
    for (const v of candidates) {
      if (v == null || v === "") continue;
      if (method === "select" || (el.tagName === "SELECT" && !method)) {
        const opts = [...el.options];
        const idx = OA.matchOption(opts.map((o) => o.text.trim()), v);
        if (idx >= 0) {
          OA.setNativeValue(el, opts[idx].value);
          return true;
        }
      } else if (method === "combobox" || el.getAttribute("role") === "combobox") {
        if (await OA.fillCombobox(el, v)) return true;
      } else if (method === "listbox") {
        if (await pickFromListbox(el, v)) return true;
      } else if (method === "prompt") {
        if (await pickFromPrompt(el, v)) return true;
      } else if (method === "date") {
        return typeDate([[el, String(v)]]);
      } else {
        OA.setNativeValue(el, String(v));
        return true;
      }
    }
    return false;
  }

  // The adapter of the page being filled (set by fillSections). Workday's has its own dropdown and
  // search-prompt pickers (its menus and results need its React handlers and scoped lookups).
  let siteAdapter = null;

  // Workday-style dropdown: a button that opens a role=listbox.
  async function pickFromListbox(btn, value) {
    if (siteAdapter?.pickListbox) return siteAdapter.pickListbox(btn, value);
    btn.scrollIntoView({ block: "center" });
    btn.click();
    const opt = await OA.waitFor(() => {
      const opts = [...document.querySelectorAll("[role='listbox'] [role='option']")].filter(OA.isVisible);
      if (!opts.length) return null;
      const idx = OA.matchOption(opts.map(OA.text), value);
      return idx >= 0 ? opts[idx] : null;
    }, { timeout: 2500 });
    if (opt) {
      opt.click();
      await OA.sleep(250);
      return true;
    }
    document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    return false;
  }

  // Workday-style search prompt: type, Enter, pick the matching result.
  async function pickFromPrompt(input, value) {
    input.scrollIntoView({ block: "center" });
    if (siteAdapter?.addPromptValue) {
      const wrap = input.closest("[data-automation-id^='formField']") || input.closest("[data-automation-id='multiSelectContainer']");
      return siteAdapter.addPromptValue(input, wrap, value);
    }
    OA.setNativeValue(input, String(value), { commit: false });
    OA.key(input, "Enter");
    const opt = await OA.waitFor(() => {
      // Results only, never a pill already picked elsewhere on the page (see workday.js resultOptions).
      const opts = [...document.querySelectorAll("[data-automation-id='promptOption'], [role='option']")].filter(
        (o) => OA.isVisible(o) && !o.closest("[data-automation-id='selectedItem'], [data-automation-id='selectedItemList']") && !OA.isNoItems(o)
      );
      const idx = OA.matchOption(opts.map(OA.text), value);
      return idx >= 0 ? opts[idx] : null;
    }, { timeout: 3000 });
    if (opt) {
      OA.press(opt);
      await OA.sleep(250);
      return true;
    }
    return false;
  }

  // Segmented date inputs (Workday MM / YYYY spinbuttons) react to keystrokes, not value sets.
  // Workday keeps these inputs' value empty and draws the digits in a sibling "-display" element
  // (and aria-valuenow), so read it back the way the widget shows it. Checking el.value made it
  // look like the keys did nothing, the digits were typed a second time, and the date came out
  // scrambled ("MM/2009", "Invalid Date: 09/"). Exactly one way of entering the digits.
  function shownDigits(el) {
    const display = el.parentElement?.querySelector("[data-automation-id$='-display']");
    return el.getAttribute("aria-valuenow") || el.value || (display ? OA.text(display) : "");
  }
  const sameNumber = (a, b) => /\d/.test(a || "") && Number(String(a).replace(/\D/g, "")) === Number(b);

  // One date's parts (month, then year) are entered together, the way a person types "092025":
  // - No click. Workday's date box moves focus between its parts on a click (a script's click has no
  //   real position), and keys go to the focused part: the month's "09" landed in the year ("2009").
  // - Each part is focused right before its keys, and the date is left only once both are in.
  //   Leaving after the month made Workday check half a date ("Invalid Date: 09/").
  // - What's already in a part (the site's resume parser) is cleared first, or the digits pile up.
  // Returns whether the box now shows the date, so a date that didn't take is never marked filled.
  async function typeDate(parts) {
    parts = parts.filter(([el, d]) => el && d);
    if (!parts.length) return false;
    const ok = () => parts.every(([el, d]) => sameNumber(shownDigits(el), d));
    if (ok()) return true;
    const press = (el, k) => {
      if (document.activeElement !== el) OA.enter(el);
      OA.key(el, k);
      OA.key(el, k, "keyup");
    };
    for (let attempt = 0; attempt < 2 && !ok(); attempt++) {
      for (const [el, d] of parts) {
        if (sameNumber(shownDigits(el), d)) continue;
        OA.enter(el);
        for (let i = 0; i < 4 && /\d/.test(shownDigits(el)); i++) {
          press(el, "Backspace");
          await OA.sleep(30);
        }
        for (const ch of d) {
          press(el, ch);
          await OA.sleep(30);
        }
        await OA.sleep(60);
        // The keys did nothing at all (a plain text box, not a date widget): set the text instead.
        if (!/\d/.test(shownDigits(el))) OA.setNativeValue(el, d, { commit: false });
      }
    }
    const last = document.activeElement;
    if (parts.some(([el]) => el === last)) OA.leave(last);
    await OA.sleep(120);
    return ok();
  }

  function hasValue(el) {
    if (el.type === "checkbox" || el.type === "radio") return el.checked;
    if (el.tagName === "BUTTON") return !!OA.text(el) && !/^select( one)?$/i.test(OA.text(el));
    if (el.tagName === "SELECT") return el.selectedIndex > 0 && !!el.value;
    if (el.getAttribute("role") === "combobox") return OA.comboHasValue(el);
    return !!el.value?.trim();
  }

  // Label fallback: the first input in the entry whose label matches.
  function byLabel(group, re) {
    for (const el of group.querySelectorAll("input:not([type='hidden']), select, textarea, button[aria-haspopup='listbox']")) {
      if (!OA.isVisible(el) && el.type !== "checkbox") continue;
      if (re.test(OA.labelFor(el) || el.getAttribute("aria-label") || "")) return el;
    }
    return null;
  }

  async function fillEntry(cfg, group, i, values) {
    let filled = 0;
    for (const f of cfg.fields) {
      const v = values[f.value];
      if (f.method !== "check" && (v == null || v === "" || (Array.isArray(v) && !v[0]))) continue;
      if (f.method === "check" && !v) continue;
      if (f.skipIfCurrent && values.current) continue;
      const el = query(group, f.path, i) || (f.label && byLabel(group, f.label));
      if (!el || el.dataset.oaSectionDone) continue;
      // A month part goes in together with its year (startMonthNum + startYear): see typeDate.
      const yearOf = f.method === "date" && /MonthNum$/.test(f.value) && cfg.fields.find((y) => y.method === "date" && y.value === f.value.replace(/MonthNum$/, "Year"));
      if (yearOf) {
        const yearEl = values[yearOf.value] && query(group, yearOf.path, i);
        try {
          const parts = [[el, String(v)], [yearEl, String(values[yearOf.value] || "")]].filter(([p]) => p);
          // Not marked when it didn't take: the site flags it, and the next Autofill tries again.
          if (await typeDate(parts)) {
            for (const [p] of parts) {
              p.dataset.oaSectionDone = "1";
              OA.mark(p, "filled");
            }
            filled++;
          }
        } catch {}
        continue;
      }
      // A year part whose month is filled with it (above).
      if (f.method === "date" && /Year$/.test(f.value) && values[f.value.replace(/Year$/, "MonthNum")] && cfg.fields.some((m) => m.value === f.value.replace(/Year$/, "MonthNum"))) continue;
      if (f.method !== "check" && f.method !== "date" && hasValue(el)) continue;
      try {
        if (await apply(el, f.method, v)) {
          el.dataset.oaSectionDone = "1";
          // Outline just the checkbox's label, not the whole entry.
          OA.mark(f.method === "check" ? el.closest("label") || el : el, "filled");
          filled++;
          if (f.method === "check") await OA.sleep(300); // "currently work here" hides the end date
        }
      } catch {}
    }
    return filled;
  }

  // Which profile item goes in which entry. Sites that parse the uploaded resume (Workday) create and
  // half-fill entries in their own order; an entry that already names a company / school gets the
  // profile item it names, so its empty fields aren't filled from a different job. Empty entries
  // take the remaining items in order. A pre-filled entry matching nothing is left alone.
  const IDENTITY = { experience: ["company", "title"], education: ["school"], websites: ["url"] };
  function entryIdentity(cfg, group, i) {
    const vals = [];
    for (const f of cfg.fields) {
      if (!(IDENTITY[cfg.key] || []).includes(f.value)) continue;
      const el = query(group, f.path, i) || (f.label && byLabel(group, f.label));
      const v = el ? (el.tagName === "BUTTON" ? OA.text(el) : el.value) : "";
      if (v && !/^select( one)?$/i.test(v)) vals.push(OA.norm(v));
    }
    return vals.filter(Boolean);
  }
  function pairEntries(cfg, groups, list) {
    const used = new Set();
    const pairs = [];
    const free = [];
    groups.forEach((group, index) => {
      const ident = entryIdentity(cfg, group, index);
      if (!ident.length) return free.push({ group, index });
      const k = list.findIndex((item, j) => {
        if (used.has(j)) return false;
        const mine = (IDENTITY[cfg.key] || []).map((f) => OA.norm(item[f] || "")).filter(Boolean);
        return ident.some((a) => mine.some((b) => a === b || a.includes(b) || b.includes(a)));
      });
      if (k >= 0) {
        used.add(k);
        pairs.push({ group, index, item: list[k] });
      }
    });
    let next = 0;
    for (const { group, index } of free) {
      while (used.has(next)) next++;
      if (next >= list.length) break;
      used.add(next);
      pairs.push({ group, index, item: list[next] });
    }
    return pairs.sort((a, b) => a.index - b.index);
  }

  /**
   * Fill every repeatable section the adapter knows about.
   * Returns [{ label, wanted, entries, fields }] for the side panel's checklist.
   */
  OA.fillSections = async (adapter, profile, onStatus = () => {}) => {
    siteAdapter = adapter;
    const out = [];
    const root = adapter.formRoot();
    for (const cfg of [...(adapter.sections || []), ...GENERIC]) {
      const list = (cfg.items ? cfg.items(profile) : profile[cfg.key] || []).filter((e) => Object.values(e).some((v) => (Array.isArray(v) ? v.length : v)));
      if (!list.length || out.some((o) => o.key === cfg.key)) continue;
      const container = findContainer(cfg, root);
      if (!container) continue;
      let groups = entries(cfg, container);
      if (!groups.length && !cfg.add) continue;
      onStatus(`Adding your ${cfg.label.toLowerCase()}…`);
      const want = cfg.generic ? 1 : Math.min(list.length, cfg.max || 8);
      // Add entries until there's one per profile item.
      while (groups.length < want && !OA.stopRun) { // Autopilot's Pause stops between entries
        const btn = addButton(cfg, container);
        if (!btn) break;
        const before = groups.length;
        btn.scrollIntoView({ block: "center" });
        btn.click();
        const grew = await OA.waitFor(() => entries(cfg, container).length > before, { timeout: 4000 });
        if (!grew) break;
        await OA.sleep(cfg.settle ?? 250);
        groups = entries(cfg, container);
      }
      let fields = 0;
      const pairs = pairEntries(cfg, groups, list.slice(0, want));
      for (const { group, item, index } of pairs) {
        if (OA.stopRun) break;
        group.dataset.oaSection = cfg.key;
        fields += await fillEntry(cfg, group, index, OA.entryValues(cfg.key, item));
      }
      out.push({ key: cfg.key, label: cfg.label, wanted: want, entries: Math.min(groups.length, want), fields });
    }
    return out;
  };

  // Fallback for sites without a config: find the section by heading and match fields by label.
  const EXP_FIELDS = [
    { value: "title", label: /job title|^title|position|role/i },
    { value: "company", label: /company|employer|organi[sz]ation/i },
    { value: "location", label: /location|city/i },
    { value: "current", label: /current(ly)?( work| role| job| position| employed)|i (currently )?work here/i, method: "check" },
    { value: "startMonth", label: /start.*month|from.*month/i, method: "select" },
    { value: "startYear", label: /start.*year|from.*year/i, method: "select" },
    { value: "endMonth", label: /end.*month|to.*month/i, method: "select", skipIfCurrent: true },
    { value: "endYear", label: /end.*year|to.*year/i, method: "select", skipIfCurrent: true },
    { value: "startDate", label: /start date|from/i },
    { value: "endDate", label: /end date|^to\b/i, skipIfCurrent: true },
    { value: "description", label: /description|responsibilit|summary|duties/i },
  ];
  const EDU_FIELDS = [
    { value: "school", label: /school|university|college|institution/i },
    { value: "degree", label: /degree/i },
    { value: "major", label: /major|discipline|field of study|area of study/i },
    { value: "gpa", label: /\bgpa\b|grade/i },
    { value: "startMonth", label: /start.*month|from.*month/i, method: "select" },
    { value: "startYear", label: /start.*year|from.*year|first year/i, method: "select" },
    { value: "endMonth", label: /end.*month|to.*month|graduation month/i, method: "select" },
    { value: "endYear", label: /end.*year|to.*year|graduation year|last year/i, method: "select" },
  ];
  const GENERIC = [
    { key: "experience", label: "Work experience", heading: /^(work experience|employment( history)?|experience|work history)\*?$/i, fields: EXP_FIELDS, generic: true },
    { key: "education", label: "Education", heading: /^education\*?$/i, fields: EDU_FIELDS, generic: true },
  ];
  OA.SECTION_FIELDS = { experience: EXP_FIELDS, education: EDU_FIELDS };
})();
