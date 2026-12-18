// Shared helpers for content scripts. Classic script (content scripts can't be ES modules),
// so everything hangs off a single global namespace.
(() => {
  if (window.OA) return;
  const OA = (window.OA = { adapters: [], version: "1.0.0" });

  OA.sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  OA.send = (type, payload = {}) =>
    new Promise((resolve, reject) => {
      chrome.runtime.sendMessage({ type, ...payload }, (res) => {
        if (chrome.runtime.lastError) return reject(new Error(chrome.runtime.lastError.message));
        if (!res) return reject(new Error("No response from background"));
        if (!res.ok) return reject(new Error(res.error));
        resolve(res.data);
      });
    });

  OA.waitFor = async (fn, { timeout = 8000, interval = 150 } = {}) => {
    const start = Date.now();
    while (Date.now() - start < timeout) {
      try {
        const v = typeof fn === "string" ? document.querySelector(fn) : fn();
        if (v) return v;
      } catch {}
      await OA.sleep(interval);
    }
    return null;
  };

  OA.text = (el) => (el?.innerText || el?.textContent || "").replace(/\s+/g, " ").trim();
  // Description text without any application form inside it. On apply pages the description's
  // wrapper (#content, main) often holds the form too, and its labels aren't the job description.
  OA.textWithoutForms = (el) => {
    if (!el) return "";
    if (!el.querySelector("form, input, select, textarea")) return OA.text(el);
    const c = el.cloneNode(true);
    c.querySelectorAll("form, input, select, textarea, label, button, fieldset, script, style").forEach((n) => n.remove());
    return (c.textContent || "").replace(/\s+/g, " ").trim();
  };
  OA.norm = (s) =>
    (s || "")
      .toLowerCase()
      .normalize("NFD")
      .replace(/[̀-ͯ]/g, "")
      .replace(/[^\p{L}\p{N}+#]+/gu, " ") // letters and digits from any script, not just a-z
      .trim();

  OA.isVisible = (el) => {
    if (!el || !el.isConnected) return false;
    if (el.type === "file") return true; // file inputs are usually hidden behind a button
    const style = getComputedStyle(el);
    if (style.display === "none" || style.visibility === "hidden") return false;
    const r = el.getBoundingClientRect();
    return r.width > 0 || r.height > 0 || el.offsetParent !== null;
  };

  // Button words, for finding an application area on unknown sites. Whole text only: "Apply filters"
  // and "Submit a referral" aren't a form's submit button.
  OA.SUBMIT_TEXT_RE = /^(submit|submit (my )?application|send application|apply|apply now|complete application|finish)!?$/i;
  OA.NEXT_TEXT_RE = /^(next|continue|save (and|&) continue|next step)$/i;
  // A box holding one of these is a header search, a newsletter, or a sign-in, not the application.
  OA.DECOY_BUTTON_RE = /^(subscribe|sign up|search|sign in|log in|login|go)$/i;

  // ---------------- Shadow roots and frames ----------------

  // The document or open shadow root an element lives in. Ids and label[for] are looked up there:
  // a field inside a web component's shadow root (or a same-origin iframe) has its label beside it.
  OA.rootOf = (el) => el.getRootNode();
  const byId = (el, id) => {
    const r = OA.rootOf(el);
    try {
      return r.getElementById?.(id) ?? r.querySelector("#" + CSS.escape(id));
    } catch {
      return null;
    }
  };
  const labelOf = (el) => {
    if (!el.id) return null;
    try {
      return OA.rootOf(el).querySelector(`label[for="${CSS.escape(el.id)}"]`);
    } catch {
      return null;
    }
  };

  // Every open shadow root under root (recursively), plus the document of each same-origin iframe
  // under it and the roots inside those. A cross-origin frame throws or gives null, and is skipped.
  OA.openRoots = (root) => {
    const out = [];
    const walk = (r) => {
      for (const el of r.querySelectorAll("*")) {
        if (el.shadowRoot) {
          out.push(el.shadowRoot);
          walk(el.shadowRoot);
        }
        if (el.tagName === "IFRAME") {
          let doc = null;
          try {
            doc = el.contentDocument;
          } catch {}
          if (doc?.documentElement) {
            out.push(doc);
            walk(doc);
          }
        }
      }
    };
    walk(root);
    return out;
  };

  // A quick upper bound on how many fields a full collection could find: every box, dropdown, and
  // widget an adapter collects (ARIA comboboxes, radio groups, checkboxes, switches, Workday's listbox
  // buttons, Ashby's yes/no groups), shown or not. Waiting for a form polls this, and only runs the
  // full collection (labels, shadow roots, iframes) once it could pass. Open shadow roots and
  // same-origin iframes are only walked while the page itself has fewer than `enough`.
  const FIELD_LIKE_SEL =
    "input:not([type='hidden']), textarea, select, [role='combobox'], [role='radiogroup'], [role='radio'], [role='checkbox'], [role='switch'], [role='listbox'], button[aria-haspopup], [class*='yesno' i]";
  OA.roughFieldCount = (root = document, enough = 2) => {
    let n = root.querySelectorAll(FIELD_LIKE_SEL).length;
    if (n >= enough) return n;
    for (const r of OA.openRoots(root)) {
      n += r.querySelectorAll(FIELD_LIKE_SEL).length;
      if (n >= enough) break;
    }
    return n;
  };
  // collect() finds at least n fields, without running it while the page clearly has fewer.
  OA.hasFields = (collect, n, root = document) => OA.roughFieldCount(root, n) >= n && collect().length >= n;

  // ---------------- Label detection ----------------

  // Text that says what a field is, not just that it's required.
  OA.isRealLabel = (text) => {
    const t = (text || "").replace(/\s+/g, " ").trim();
    return !!t && t.length <= 120 && !/^\*?\s*(\(?(required|optional)\)?)?\s*\*?$/i.test(t);
  };
  // Labels that mean nothing without their section ("Name" under "Emergency contact").
  OA.GENERIC_LABEL_RE = /^(name|email|email address|phone|phone number|date|start|start date|end|end date|title|company|school)$/i;
  OA.APPLICANT_HEADING_RE = /personal|contact (info|details|information)|your (info|details)|about you|applicant|candidate/i;
  OA.SECTION_SEP = " \u00B7 ";
  const isGenericLabel = (label) => OA.GENERIC_LABEL_RE.test((label || "").replace(/[*:]/g, "").replace(/\s+/g, " ").trim());
  OA.withSection = (label, heading) => {
    heading = (heading || "").replace(/\s+/g, " ").trim();
    if (!heading || !isGenericLabel(label) || OA.APPLICANT_HEADING_RE.test(heading)) return label;
    return `${heading}${OA.SECTION_SEP}${label}`;
  };
  // The heading of a label made by withSection ("" when there's none).
  const SCHOOL_WORK_SECTION_RE = /\b(education|experience|employment|work history|school)\b/i;
  const sectionOf = (label) => {
    const i = (label || "").indexOf(OA.SECTION_SEP);
    return i < 0 ? "" : label.slice(0, i);
  };

  const HEADING_SEL = "h1, h2, h3, h4, legend, [role='heading']";
  const AREA_FIELD_SEL = "input:not([type='hidden']), textarea, select, [role='combobox'], [role='radiogroup'], [role='checkbox'], [role='switch']";
  // A heading that titles the form rather than a section: "Apply for ...", or one naming the job.
  OA.isTitleHeading = (text, jobTitle) => {
    const t = (text || "").replace(/\s+/g, " ").trim().toLowerCase();
    const job = (jobTitle || "").replace(/\s+/g, " ").trim().toLowerCase();
    return /^apply\b/.test(t) || (!!job && t.includes(job));
  };
  // The nearest heading before el inside the application area (generic.js keeps it in
  // OA.applyArea, and the job title in OA.applyJobTitle): the last one before it in the closest box
  // that has any. The area's leading heading (before its first field) is the form's title, not a
  // section, when it reads like one: "Apply for ...", the job title, or the page's h1. There's no
  // section without a known area.
  function sectionHeading(el) {
    const area = OA.applyArea;
    if (!area || !area.contains(el)) return "";
    for (let node = el.parentElement; node; node = node.parentElement) {
      const before = [...node.querySelectorAll(HEADING_SEL)].filter((h) => !h.contains(el) && h.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING);
      if (before.length) {
        const h = before[before.length - 1];
        const first = area.querySelector(AREA_FIELD_SEL);
        const text = OA.text(h);
        const leading = first && h.compareDocumentPosition(first) & Node.DOCUMENT_POSITION_FOLLOWING;
        if (leading && (h === h.ownerDocument.querySelector("h1") || OA.isTitleHeading(text, OA.applyJobTitle?.()))) return "";
        return text;
      }
      if (node === area) break;
    }
    return "";
  }
  // Text right before el (its previous sibling, else its parent's), when it reads as a label.
  function precedingText(el) {
    const prev = el.previousElementSibling || el.parentElement?.previousElementSibling;
    if (!prev || prev.matches("input, textarea, select") || prev.querySelector("input, textarea, select")) return "";
    const forId = prev.tagName === "LABEL" && prev.getAttribute("for");
    if (forId && forId !== el.id) return "";
    const t = OA.text(prev);
    return OA.isRealLabel(t) ? t : "";
  }
  // A checkbox or switch's words when nothing labels it: its own text (a role=checkbox holding
  // "I agree to ..."), else the text right after it, up to the next field or line break. Agreement
  // boxes are often written this way, and an unlabeled one would skip the consent check.
  function toggleText(el) {
    if (el.type !== "checkbox" && !/^(checkbox|switch)$/.test(el.getAttribute("role") || "")) return "";
    const clean = (t) => (t || "").replace(/\s+/g, " ").trim().slice(0, 300);
    if (el.tagName !== "INPUT") {
      const own = clean(OA.text(el));
      if (OA.isRealLabel(own.slice(0, 120))) return own;
    }
    let t = "";
    for (let n = el.nextSibling; n; n = n.nextSibling) {
      if (n.nodeType === 1 && (n.tagName === "BR" || n.matches(AREA_FIELD_SEL) || n.querySelector(AREA_FIELD_SEL))) break;
      if (n.nodeType === 1 || n.nodeType === 3) t += " " + (n.nodeType === 1 ? OA.text(n) : n.textContent);
    }
    t = clean(t);
    return OA.isRealLabel(t.slice(0, 120)) ? t : "";
  }
  function describedBy(el) {
    const ids = el.getAttribute("aria-describedby");
    if (!ids) return "";
    const t = ids.split(/\s+/).map((id) => OA.text(byId(el, id))).filter(Boolean).join(" ");
    return OA.isRealLabel(t) && t.length <= 80 ? t : "";
  }

  // The text a site put inside the web component(s) around a field, outside their shadow roots
  // (the question a <slot> shows). The nearest component with any text, up to three out.
  OA.hostText = (el) => {
    let r = el.getRootNode();
    for (let i = 0; i < 3 && r?.host; i++, r = r.host.getRootNode()) {
      const t = (r.host.textContent || "").replace(/\s+/g, " ").trim();
      if (t) return t.slice(0, 600);
    }
    return "";
  };

  OA.labelFor = (el) => {
    const parts = [];
    const add = (t) => {
      t = (t || "").replace(/\s+/g, " ").trim();
      if (t && !parts.includes(t)) parts.push(t);
    };
    if (el.getAttribute("aria-labelledby")) {
      for (const id of el.getAttribute("aria-labelledby").split(/\s+/)) add(OA.text(byId(el, id)));
    }
    const forLabel = labelOf(el);
    if (forLabel) add(OA.text(forLabel));
    const wrapLabel = el.closest("label");
    if (wrapLabel && !parts.length) add(OA.text(wrapLabel));
    add(el.getAttribute("aria-label"));
    if (!parts.length) {
      // Walk up a few levels looking for a label-ish element.
      let node = el.parentElement;
      for (let i = 0; i < 5 && node && !parts.length; i++, node = node.parentElement) {
        const lab = node.querySelector(
          ":scope > label, :scope > legend, :scope > [class*='label' i], :scope > [class*='question' i], :scope > [data-automation-id*='label' i]"
        );
        if (lab && !lab.contains(el)) add(OA.text(lab));
      }
    }
    // A field inside a web component whose <label> only shows "*": the question is text the site put in
    // the component itself, shown through a <slot> (SmartRecruiters' screening questions).
    if (el.getRootNode() !== document) {
      const shown = parts.join(" ");
      if (/^[\s*:]*$/.test(shown)) {
        const q = OA.hostText(el);
        if (q) parts.splice(0, parts.length, q + (shown.includes("*") ? " *" : ""));
      }
    }
    // Unknown sites: a lone "*" or "Required" isn't a label; look at the description, the text
    // before the field, and the section heading.
    if (OA.generic) {
      if (parts.length && !OA.isRealLabel(parts.join(" ")) && parts.join(" ").length <= 120) parts.length = 0;
      if (!parts.length) add(describedBy(el));
      if (!parts.length) add(toggleText(el));
      if (!parts.length) add(precedingText(el));
      if (parts.length) {
        const label = parts.join(" ");
        const withHeading = isGenericLabel(label) ? OA.withSection(label, sectionHeading(el)) : label;
        parts.length = 0;
        parts.push(withHeading);
      }
    }
    if (!parts.length) add(el.getAttribute("placeholder"));
    if (!parts.length) add(el.getAttribute("name"));
    return parts.join(" ").slice(0, 500);
  };

  // An upload box's own label is often just its button ("Attach", "Upload", "Choose file"), with the
  // real question ("Resume/CV *") on the group around it. Greenhouse's new boards do this, and the
  // resume slot went unrecognized. Look past button words to the group's label or heading.
  const UPLOAD_WORDS_RE = /^(attach|upload|browse|choose|select|add)( (a |your )?(file|files|document|resume))?$|^(choose|select) (a )?file|^drag|^drop /i;
  function fileLabel(el, label) {
    if (label && !UPLOAD_WORDS_RE.test(label.trim())) return label;
    const group = el.closest("[role='group'][aria-labelledby], fieldset");
    if (group) {
      const ids = group.getAttribute("aria-labelledby");
      const t = ids ? ids.split(/\s+/).map((id) => OA.text(byId(group, id))).join(" ") : OA.text(group.querySelector(":scope > legend"));
      if (t?.trim()) return t.replace(/\s+/g, " ").trim().slice(0, 500);
    }
    // Walk up: the closest label-like element (or heading) before the box that isn't a button word.
    // Closest = the last one before it, so a cover letter box doesn't take the resume's label above it.
    // Out through shadow roots too: an upload component (SmartRecruiters' dropzone) keeps its input and
    // "Choose a file" label in its own shadow root, with the real label ("Resume *") outside it.
    // Such a section title is often a component that draws its heading in its own shadow root.
    const up = (n) => n.parentElement || n.parentNode?.host || null;
    const headingHost = (c) => !!c.shadowRoot?.querySelector("h1, h2, h3, h4, h5, h6") && OA.text(c).length < 80;
    // The box itself, or the host it sits in, as seen from the tree a label candidate is in.
    const inTree = (root) => {
      let x = el;
      while (x && x.getRootNode() !== root) x = x.getRootNode().host || null;
      return x;
    };
    let node = up(el);
    for (let i = 0; i < 6 && node; i++, node = up(node)) {
      const me = inTree(node.getRootNode());
      if (!me) break;
      const before = [...node.querySelectorAll(":scope > label, :scope > legend, :scope > [class*='label' i], :scope > h3, :scope > h4, :scope > [id*='label' i]"), ...[...node.children].filter(headingHost)]
        .filter((lab) => !lab.contains(me) && lab.compareDocumentPosition(me) & Node.DOCUMENT_POSITION_FOLLOWING && !lab.querySelector("input, button"))
        .map((lab) => OA.text(lab).replace(/\s+/g, " ").trim())
        .filter((t) => t && !UPLOAD_WORDS_RE.test(t));
      if (before.length) return before[before.length - 1].slice(0, 500);
    }
    return label;
  }

  OA.isRequired = (el, label) =>
    !!(el.required || el.getAttribute("aria-required") === "true" || /\*\s*$|\(required\)|\*\s/.test(label || ""));

  // ---------------- Field collection ----------------

  let idCounter = 0;
  const tag = (el) => {
    if (!el.dataset.oaId) el.dataset.oaId = "f" + ++idCounter;
    return el.dataset.oaId;
  };

  /**
   * Collect fillable fields under root. Returns descriptors:
   * { id, kind, label, name, required, options?, el, els?, apply?(value), readOptions?() }
   * kinds: text | textarea | select | radio | checkbox | file | combobox | custom
   */
  OA.collectFields = (root = document) => {
    const fields = [];
    const seenGroups = new Set();
    const inputs = root.querySelectorAll("input, textarea, select");
    for (const el of inputs) {
      if (el.closest("[data-oa-ui]") || el.dataset.oaClaimed) continue;
      // A honeypot: a box people never see, there to catch bots (Oracle's "honey-pot"). Never a field.
      if (OA.HONEYPOT_RE.test(`${el.name || ""} ${el.id || ""} ${el.getAttribute("aria-label") || ""}`)) continue;
      const type = (el.type || "").toLowerCase();
      if (["hidden", "submit", "button", "reset", "image", "search"].includes(type)) continue;
      // Unknown sites: a password box is never a question for the rules or the AI.
      if (OA.generic && type === "password") continue;
      // Stand-ins a widget hides from everyone (react-select's "required" input next to each Greenhouse
      // dropdown): not a question of their own. Listing them doubled every dropdown in the checklist.
      if (el.getAttribute("aria-hidden") === "true" && el.tabIndex < 0 && type !== "file" && type !== "checkbox" && type !== "radio") continue;
      // A read-only box is never typed into. One kind is still collected: a date picker's box (the
      // site fills it from its calendar), so a required one left empty is flagged for the user.
      const readOnlyDate = !el.disabled && el.readOnly && type !== "file" && mayBeDatePicker(el, type);
      if ((el.disabled || el.readOnly) && type !== "file" && !readOnlyDate) continue;
      if (!OA.isVisible(el)) continue;
      if (readOnlyDate) {
        const label = OA.labelFor(el);
        if (OA.isRequired(el, label) && isDateLike(el, label)) {
          fields.push({ id: tag(el), kind: "text", inputType: type || "text", label, name: el.name, required: true, el, readOnly: true });
        }
        continue;
      }

      if (type === "radio" || type === "checkbox") {
        // Another box of a named group already collected: skip it before looking the group up again
        // (that lookup for every box made long radio lists slow). The name is that group's key.
        if (el.name && seenGroups.has(`${type}:${el.name}`)) continue;
        // A group shares a name. When it doesn't (Ashby names each checkbox after its own option),
        // boxes inside the same small fieldset are one question ("Which terms are you available
        // for?"), not a yes/no each.
        const named = el.name ? [...root.querySelectorAll(`input[type="${type}"][name="${CSS.escape(el.name)}"]`)] : [el];
        const box = named.length === 1 && choiceGroup(el, type);
        const groupKey = box || (el.name ? `${type}:${el.name}` : null);
        const groupEls = box ? [...box.querySelectorAll(`input[type="${type}"]`)] : named;
        if (groupKey && seenGroups.has(groupKey)) continue;
        if (groupKey) seenGroups.add(groupKey);
        const container = commonGroupContainer(groupEls);
        const groupLabel = groupLabelFor(container, groupEls) || OA.labelFor(el);
        const options = groupEls.map((g) => optionLabel(g));
        if (type === "checkbox" && groupEls.length === 1) {
          fields.push({ id: tag(el), kind: "checkbox", label: OA.labelFor(el), name: el.name, required: OA.isRequired(el, OA.labelFor(el)), options: ["Yes", "No"], el, els: groupEls, single: true });
        } else {
          fields.push({ id: tag(el), kind: type, label: groupLabel, name: el.name, required: groupEls.some((g) => g.required) || /\*/.test(groupLabel), options, el, els: groupEls });
        }
        continue;
      }

      const label = OA.labelFor(el);
      if (el.tagName === "SELECT") {
        const options = [...el.options].map((o) => o.text.trim()).filter((t) => t && !/^(select|choose|--|please select)/i.test(t));
        fields.push({ id: tag(el), kind: "select", label, name: el.name, required: OA.isRequired(el, label), options, el });
      } else if (type === "file") {
        const fl = fileLabel(el, label);
        // The id is the best hint some sites give (Greenhouse: id="resume", id="cover_letter").
        fields.push({ id: tag(el), kind: "file", label: fl, name: el.name || el.id, required: OA.isRequired(el, fl), el });
      } else if (el.getAttribute("role") === "combobox" || el.closest("[class*='select__control']")) {
        fields.push({ id: tag(el), kind: "combobox", label, name: el.name, required: OA.isRequired(el, label), el });
      } else if (el.tagName === "TEXTAREA") {
        fields.push({ id: tag(el), kind: "textarea", label, name: el.name, required: OA.isRequired(el, label), el });
      } else {
        fields.push({ id: tag(el), kind: "text", inputType: type || "text", label, name: el.name, required: OA.isRequired(el, label), el });
      }
    }
    return fields;
  };

  // A read-only input that may be a date picker's box: a plain input (not a dropdown, a choice, or a file).
  const mayBeDatePicker = (el, type) =>
    el.tagName === "INPUT" && ["", "text", "date", "month", "week", "datetime-local"].includes(type) && el.getAttribute("role") !== "combobox";
  // Words that say date, in what people read, and in the box's own name, id, or class ("startDate",
  // "react-datepicker", never the "date" in "candidate" or "update").
  const DATE_WORDS_RE = /\bdates?\b|birth|\bdob\b|calendar|\b(mm|dd)\s*[-/.]\s*(dd|mm|yy)|\byyyy\b/i;
  const DATE_ATTR_RE = /(^|[^a-zA-Z])date|Date|birth|Birth|\b[Dd]ob\b|[Cc]alendar|[Pp]icker/;
  const isDateLike = (el, label) =>
    ["date", "month", "week", "datetime-local"].includes((el.type || "").toLowerCase()) ||
    /dialog|grid/i.test(el.getAttribute("aria-haspopup") || "") ||
    DATE_WORDS_RE.test(`${label || ""} ${el.placeholder || ""} ${el.getAttribute("aria-label") || ""}`) ||
    DATE_ATTR_RE.test(`${el.name || ""} ${el.id || ""} ${el.getAttribute("class") || ""}`);

  // The fieldset (or role=group) holding a checkbox / radio and its sibling options, when it holds
  // only choices: several of them, and no text boxes or dropdowns (that would be a whole form section).
  function choiceGroup(el, type) {
    const box = el.closest("fieldset, [role='group'], [role='radiogroup']");
    if (!box) return null;
    const choices = box.querySelectorAll(`input[type="${type}"]`);
    if (choices.length < 2 || choices.length > 40) return null;
    if (box.querySelector("textarea, select, input:not([type='checkbox']):not([type='radio']):not([type='hidden'])")) return null;
    return box;
  }

  function commonGroupContainer(els) {
    if (els.length === 1) return els[0].closest("fieldset, [role='radiogroup'], [role='group']") || els[0].parentElement?.parentElement;
    let node = els[0].parentElement;
    while (node && !els.every((e) => node.contains(e))) node = node.parentElement;
    return node;
  }

  function groupLabelFor(container, els) {
    if (!container) return "";
    const legend = container.querySelector("legend");
    if (legend) return OA.text(legend);
    const lb = container.getAttribute("aria-labelledby");
    if (lb) return OA.text(byId(container, lb));
    if (container.getAttribute("aria-label")) return container.getAttribute("aria-label");
    // The group around the choices names its question (Oracle: role=radiogroup aria-labelledby, with the
    // options' own labels beside the radios inside it).
    const group = els[0].closest("[role='radiogroup'][aria-labelledby], [role='group'][aria-labelledby]");
    if (group && els.every((e) => group.contains(e))) {
      const t = group.getAttribute("aria-labelledby").split(/\s+/).map((id) => OA.text(byId(group, id))).join(" ").trim();
      if (t) return t;
    }
    // Look at the container's previous sibling or parent label. Not one option's own label ("Yes").
    const ownLabel = (lab) => lab.matches("label[for]") && els.some((e) => e.id && e.id === lab.htmlFor);
    let node = container;
    for (let i = 0; i < 4 && node; i++, node = node.parentElement) {
      const lab = [...node.querySelectorAll(":scope > label, :scope > [class*='label' i], :scope > [class*='question' i]")].find((l) => !ownLabel(l));
      if (lab && !els.some((e) => lab.contains(e))) return OA.text(lab);
      const prev = node.previousElementSibling;
      if (prev && OA.text(prev).length < 400 && !els.some((e) => prev.contains(e))) return OA.text(prev);
    }
    return "";
  }

  function optionLabel(input) {
    const l = labelOf(input);
    if (l) return OA.text(l);
    const wrap = input.closest("label");
    if (wrap) return OA.text(wrap);
    if (input.getAttribute("aria-label")) return input.getAttribute("aria-label");
    const next = input.nextElementSibling;
    if (next) return OA.text(next);
    return input.value;
  }

  // ---------------- Option matching ----------------

  const SYNONYMS = {
    yes: ["yes", "y", "true", "i am", "i do", "i have", "i will"],
    no: ["no", "n", "false", "i am not", "i do not", "i don t", "i will not", "i have not"],
    decline: ["decline", "prefer not", "do not wish", "don t wish", "choose not", "not to answer", "do not want", "don t want", "rather not", "not disclose", "i don t want to answer", "wish not to", "not to disclose", "not to say", "not specified", "undisclosed", "not declared"],
  };
  OA.isDeclineText = (s) => {
    const v = OA.norm(String(s ?? ""));
    return !!v && SYNONYMS.decline.some((d) => v.includes(d));
  };
  // A negative answer: "No", "I am not a protected veteran", "Not Hispanic or Latino", "I don't have...".
  const NEG_RE = /(^| )(no|not|non|don t|do not|doesn t|haven t|have not|never|neither)( |$)/;
  const negative = (normed) => NEG_RE.test(normed);

  const US_STATES = {
    al: "alabama", ak: "alaska", az: "arizona", ar: "arkansas", ca: "california", co: "colorado", ct: "connecticut", de: "delaware",
    dc: "district of columbia", fl: "florida", ga: "georgia", hi: "hawaii", id: "idaho", il: "illinois", in: "indiana", ia: "iowa",
    ks: "kansas", ky: "kentucky", la: "louisiana", me: "maine", md: "maryland", ma: "massachusetts", mi: "michigan", mn: "minnesota",
    ms: "mississippi", mo: "missouri", mt: "montana", ne: "nebraska", nv: "nevada", nh: "new hampshire", nj: "new jersey",
    nm: "new mexico", ny: "new york", nc: "north carolina", nd: "north dakota", oh: "ohio", ok: "oklahoma", or: "oregon",
    pa: "pennsylvania", ri: "rhode island", sc: "south carolina", sd: "south dakota", tn: "tennessee", tx: "texas", ut: "utah",
    vt: "vermont", va: "virginia", wa: "washington", wv: "west virginia", wi: "wisconsin", wy: "wyoming", pr: "puerto rico",
  };
  const STATE_CODES = Object.fromEntries(Object.entries(US_STATES).map(([code, name]) => [name, code]));
  let _aliasing = false;

  const STOPWORDS = new Set(["a", "an", "the", "of", "in", "and", "or", "to", "for", "at", "on", "with", "s", "my", "your"]);

  OA.matchOption = (options, value) => {
    if (value == null || value === "" || !options?.length) return -1;
    const v = OA.norm(String(value));
    if (!v) return -1; // "-", "?", "N/A"-like punctuation: matching it would pick an arbitrary option
    const opts = options.map((o) => OA.norm(o));
    let i = opts.indexOf(v);
    if (i >= 0) return i;
    // US states: a profile's "CA" must find "California" (and "California" find "CA").
    // Codes only as written ("CA", "OR"), so words like "in", "or", "me" aren't read as states.
    const state = (/^[A-Z]{2}$/.test(String(value).trim()) && US_STATES[v]) || STATE_CODES[v];
    if (state && !_aliasing) {
      _aliasing = true;
      try {
        i = OA.matchOption(options, state);
      } finally {
        _aliasing = false;
      }
      if (i >= 0) return i;
    }
    // Decline-style answers
    if (SYNONYMS.decline.some((s) => v.includes(s))) {
      i = opts.findIndex((o) => SYNONYMS.decline.some((s) => o.includes(s)));
      if (i >= 0) return i;
    }
    // Yes / No. "No" first: "i do not" also starts with the "yes" phrase "i do". A negative answer
    // never falls through to Yes ("I am not a veteran" also starts with the "yes" phrase "i am").
    for (const key of ["no", "yes"]) {
      if (SYNONYMS[key].some((s) => v === s || v.startsWith(s + " "))) {
        i = opts.findIndex((o) => o === key || o.startsWith(key + " ") || o.startsWith(key + ","));
        if (i >= 0) return i;
        if (key === "no") break;
      }
    }
    // Prefix / containment on whole words, so "man" never matches "woman" or "asian" "caucasian".
    // A multi-word value may end mid-word ("san francisco ca" -> "san francisco california").
    const words = (s) => ` ${s} `;
    const prefixOf = (a, b) => b.startsWith(a + " ") || (a.includes(" ") && b.startsWith(a));
    i = opts.findIndex((o) => o && (prefixOf(v, o) || prefixOf(o, v)));
    if (i >= 0) return i;
    // Containment, but never across a "not": "Hispanic or Latino" isn't "White (Not Hispanic or Latino)",
    // and "I am not a protected veteran" isn't "Protected veteran". The closest fit wins, not the first:
    // "Native Hawaiian or Other Pacific Islander" over "Other".
    const vNeg = negative(v);
    // "(Not Hispanic or Latino)" after a race qualifies it; it doesn't make "White" a negative answer.
    const hisp = /hispanic|latin/.test(v);
    const optNeg = (o) => negative(hisp ? o : o.replace(/\b(not|non) hispanic( or latin[a-z]*)?/g, " "));
    let bestFit = 0;
    i = -1;
    opts.forEach((o, idx) => {
      if (!o || optNeg(o) !== vNeg) return;
      let fit = 0;
      if (words(o).includes(words(v))) fit = v.length / o.length;
      else if (o.length > 3 && words(v).includes(words(o))) fit = o.length / v.length;
      if (fit > bestFit) [bestFit, i] = [fit, idx];
    });
    if (i >= 0) return i;
    // Token overlap, ignoring filler words ("master of science" must not match "master of business administration").
    const content = (s) => s.split(" ").filter((t) => t && !STOPWORDS.has(t));
    const vList = content(v);
    const vt = new Set(vList);
    let best = -1;
    let bestScore = 0;
    opts.forEach((o, idx) => {
      const ot = content(o);
      if (!ot.length || !vt.size || optNeg(o) !== vNeg) return;
      const overlap = ot.filter((t) => vt.has(t)).length / Math.max(ot.length, vt.size);
      // Half the words in common counts only when it's the first word, the one that says what kind:
      // "master of science" is "master's degree", but not "bachelor of science"; "electrical
      // engineering" isn't "mechanical engineering".
      if (overlap <= 0.5 && ot[0] !== vList[0]) return;
      if (overlap > bestScore) {
        bestScore = overlap;
        best = idx;
      }
    });
    return bestScore >= 0.5 ? best : -1;
  };

  // ---------------- Dates ----------------

  OA.MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];
  // "June", "Jun", "Sept" -> 6, 6, 9. At least three letters, so "Ju" isn't a month.
  const monthNumber = (name) => {
    const n = String(name || "").toLowerCase().replace(/\.$/, "");
    return n.length >= 3 ? OA.MONTHS.findIndex((m) => m.startsWith(n)) + 1 : 0;
  };

  // { y, m, d } from a date the profile or the AI wrote, d null when there's no day. Null for anything
  // that isn't a real date ("ASAP", "Summer 2027", "Next week", February 30th).
  OA.dateParts = (value) => {
    const s = String(value ?? "").trim();
    let y, m, d = null, x;
    if ((x = s.match(/^(\d{4})-(\d{1,2})(?:-(\d{1,2}))?$/))) [y, m, d] = [+x[1], +x[2], x[3] ? +x[3] : null];
    else if ((x = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/))) [y, m, d] = [+x[3], +x[1], +x[2]];
    else if ((x = s.match(/^(\d{1,2})\/(\d{4})$/))) [y, m] = [+x[2], +x[1]];
    else if ((x = s.match(/^([a-z]+)\.?\s+(?:(\d{1,2}),?\s+)?(\d{4})$/i))) [y, m, d] = [+x[3], monthNumber(x[1]), x[2] ? +x[2] : null];
    else return null;
    if (!(m >= 1 && m <= 12) || y < 1900 || y > 2100) return null;
    if (d !== null && !(d >= 1 && d <= new Date(Date.UTC(y, m, 0)).getUTCDate())) return null;
    return { y, m, d };
  };

  const pad2 = (n) => String(n).padStart(2, "0");
  // What a native <input type=date> ("YYYY-MM-DD", the 1st when there's no day) or type=month
  // ("YYYY-MM") takes. Null when the value isn't a date.
  OA.isoDate = (value, type) => {
    const p = OA.dateParts(value);
    if (!p) return null;
    return type === "month" ? `${p.y}-${pad2(p.m)}` : `${p.y}-${pad2(p.m)}-${pad2(p.d ?? 1)}`;
  };

  // Asks the page-side helper (workday-main.js, Workday only) to call a widget's own React handler.
  // { ok, how } or null when there's no helper (other sites) or no answer. The helper answers inside
  // the dispatch, so the reply is already here when dispatchEvent returns.
  OA.mainCall = (op, el, args = {}) => {
    if (typeof document === "undefined" || !document.dispatchEvent || !el?.dataset) return null;
    const id = Math.random().toString(36).slice(2);
    let res = null;
    const on = (e) => {
      try {
        const r = JSON.parse(e.detail);
        if (r.id === id) res = r;
      } catch {}
    };
    document.addEventListener("oa-wd-res", on);
    try {
      document.dispatchEvent(new CustomEvent("oa-wd-req", { detail: JSON.stringify({ id, op, sel: OA.mainSelector(el), ...args }) }));
    } finally {
      document.removeEventListener("oa-wd-res", on);
    }
    return res;
  };
  // A search list's placeholder row for an empty search ("No Items."), never an option to pick.
  OA.isNoItems = (o) => /^(no (items|results|matches|options)( found)?|nothing found)\.?$/i.test(OA.text(o));
  // A selector the helper can find el by (it can't be handed the element across worlds).
  OA.mainSelector = (el) => {
    if (!el.dataset.oaTarget) el.dataset.oaTarget = Math.random().toString(36).slice(2, 10);
    return `[data-oa-target="${el.dataset.oaTarget}"]`;
  };

  // The same skill, for lists where a near match would claim a skill the user doesn't have: equal,
  // or one is the other plus a bracketed qualifier ("Go" and "Go (Programming Language)"). Never a
  // longer name that starts the same ("React Native" for "React", "Java EE" for "Java").
  OA.sameSkill = (a, b) => {
    const base = (s) => OA.norm(String(s || "").replace(/\s*[([][^()[\]]*[)\]]\s*$/, ""));
    const na = OA.norm(a);
    const nb = OA.norm(b);
    if (!na || !nb) return false;
    return na === nb || base(a) === nb || na === base(b);
  };

  // ---------------- Setting values (React/Vue-safe) ----------------

  // Calls fn and reports whether the element received `type` meanwhile.
  function fired(el, type, fn) {
    let seen = false;
    const on = () => (seen = true);
    el.addEventListener(type, on, true);
    try {
      fn();
    } finally {
      el.removeEventListener(type, on, true);
    }
    return seen;
  }

  // Focus that the page always hears about. When the page doesn't have focus (you clicked
  // Autofill in the side panel), Chrome moves focus silently: no focus/blur events at all. Workday
  // saves a field on blur, so the box would show the text while Workday still says "required".
  OA.enter = (el) => {
    if (!fired(el, "focus", () => el.focus({ preventScroll: true }))) {
      el.dispatchEvent(new FocusEvent("focus"));
      el.dispatchEvent(new FocusEvent("focusin", { bubbles: true }));
    }
  };
  OA.leave = (el) => {
    if (!fired(el, "blur", () => el.blur())) {
      el.dispatchEvent(new Event("change", { bubbles: true }));
      el.dispatchEvent(new FocusEvent("blur"));
      el.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
    }
  };

  // commit: leave the field afterwards, which is when Workday (and React onBlur) saves its value.
  // Search-as-you-type fields pass commit: false so their option list can open.
  OA.setNativeValue = (el, value, { commit = true } = {}) => {
    const text = String(value);
    OA.enter(el);
    // Text fields: insert the way typing does. execCommand goes through the browser's editing
    // path, so the page gets real (isTrusted) beforeinput/input events. Workday ignores the
    // script-made events below: the box shows the text but its form state stays empty.
    if (el.tagName !== "SELECT" && text && insertLikeTyping(el, text)) {
      if (commit) OA.leave(el);
      return;
    }
    const proto = el.tagName === "TEXTAREA" ? HTMLTextAreaElement.prototype : el.tagName === "SELECT" ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
    if (setter) setter.call(el, text);
    else el.value = text;
    // composed: a field inside a shadow root lets the page's listeners outside it hear the events too.
    const input = el.tagName === "SELECT" ? new Event("input", { bubbles: true, composed: true }) : new InputEvent("input", { bubbles: true, composed: true, inputType: "insertText", data: text });
    el.dispatchEvent(input);
    el.dispatchEvent(new Event("change", { bubbles: true, composed: true }));
    if (commit) OA.leave(el);
  };

  // Replaces the field's text via the browser's own editing (select all, then insertText).
  // Returns false where that isn't possible (no focus, unsupported input type, page blocked it).
  function insertLikeTyping(el, text) {
    if (document.activeElement !== el) return false;
    try {
      el.select();
    } catch {
      return false;
    }
    let ok = false;
    try {
      ok = document.execCommand("insertText", false, text);
    } catch {}
    // Sites may reformat what was typed (a phone mask), so only require that something landed.
    return ok && !!el.value;
  }

  OA.setChecked = (el, checked) => {
    if (el.checked === checked) return;
    el.click();
    if (el.checked !== checked) {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "checked").set;
      setter.call(el, checked);
      el.dispatchEvent(new Event("change", { bubbles: true }));
    }
  };

  // A press the way a real mouse does it: pointer and mouse down, up, then click. react-select (Greenhouse's
  // dropdowns) opens its menu on the pointer/mouse sequence; a lone mousedown or click left it shut.
  OA.press = (el) => {
    const r = el.getBoundingClientRect();
    const at = { bubbles: true, cancelable: true, composed: true, view: window, button: 0, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2 };
    const pointer = (type, buttons) => {
      try {
        el.dispatchEvent(new PointerEvent(type, { ...at, buttons, pointerType: "mouse", isPrimary: true }));
      } catch {}
    };
    pointer("pointerdown", 1);
    el.dispatchEvent(new MouseEvent("mousedown", { ...at, buttons: 1 }));
    pointer("pointerup", 0);
    el.dispatchEvent(new MouseEvent("mouseup", { ...at, buttons: 0 }));
    el.dispatchEvent(new MouseEvent("click", { ...at, buttons: 0 }));
  };

  // A key press with the legacy keyCode / which set too: widgets that check e.keyCode === 13 ignore a
  // KeyboardEvent built with only `key`, so Enter never searched and arrows never moved.
  const KEY_CODES = { Enter: 13, Escape: 27, ArrowUp: 38, ArrowDown: 40, Tab: 9, Backspace: 8 };
  OA.key = (el, key, type = "keydown") => {
    const keyCode = KEY_CODES[key] ?? (/^\d$/.test(key) ? 48 + Number(key) : key.length === 1 ? key.toUpperCase().charCodeAt(0) : 0);
    const code = /^\d$/.test(key) ? "Digit" + key : key;
    return el.dispatchEvent(new KeyboardEvent(type, { key, code, keyCode, which: keyCode, bubbles: true, cancelable: true }));
  };

  // Opens a dropdown's menu and returns its options (empty if none showed up in time).
  async function openMenu(input, timeout = 1500) {
    input.scrollIntoView({ block: "center" });
    // A box whose menu can only be found page-wide (it names none that's on the page now): the last
    // dropdown's menu may still be closing. Let it go, then note what's showing, so this box only
    // takes options that appear once it opens (see visibleOptions).
    if (!ownLists(input).length && !isMenuCombo(input)) {
      await OA.waitFor(() => !pageOptions().length, { timeout: 800, interval: 100 });
      shownBefore.set(input, new Set(pageOptions()));
    }
    OA.enter(input);
    if (!visibleOptions(input).length) OA.press(input);
    if (!visibleOptions(input).length) input.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", code: "ArrowDown", keyCode: 40, bubbles: true, cancelable: true }));
    return (await OA.waitFor(() => {
      const o = visibleOptions(input);
      return o.length ? o : null;
    }, { timeout })) || [];
  }

  function closeMenu(input) {
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", code: "Escape", keyCode: 27, bubbles: true, cancelable: true }));
    OA.leave(input);
    shownBefore.delete(input);
  }

  // Picks the option matching value. The open menu's own options are tried first, so an answer worded
  // differently from the option ("Yes, I'm a US citizen" vs "Yes") still lands; typing to search is for
  // menus that only load results as you type (School, Location).
  // An option drawn in a shadow root shows its words through a <slot>, and innerText leaves slotted
  // text out: read the component it's drawn in instead (SmartRecruiters' location list).
  const optText = (o) => {
    let t = OA.text(o);
    for (let h = o; !t && h; ) {
      h = h.getRootNode().host || null;
      t = h ? (h.textContent || "").replace(/\s+/g, " ").trim() : "";
    }
    return t;
  };
  // value may be a function of the menu's option texts (an EEO answer picked from its options): the
  // menu opens once, since a second open can't tell this menu from the one left over from the first.
  OA.fillCombobox = async (input, value) => {
    const shown = await openMenu(input, 1200);
    if (typeof value === "function") {
      value = value(shown.map(optText).filter(Boolean));
      if (Array.isArray(value)) value = value[0];
      if (value == null || value === "") {
        closeMenu(input);
        return false;
      }
    }
    const pick = (opts) => {
      const idx = OA.matchOption(opts.map(optText), value);
      return idx >= 0 ? opts[idx] : null;
    };
    let optionEl = pick(shown);
    if (!optionEl) {
      OA.setNativeValue(input, String(value), { commit: false });
      optionEl = await OA.waitFor(() => pick(visibleOptions(input)), { timeout: 3500 });
    }
    if (optionEl) {
      optionEl.scrollIntoView({ block: "nearest" });
      OA.press(optionEl);
      await OA.sleep(200);
      if (visibleOptions(input).length) closeMenu(input);
      return OA.comboHasValue(input) || !isMenuCombo(input);
    }
    // Nothing matched: clear what was typed, so the box doesn't look answered when it isn't.
    if (input.value) OA.setNativeValue(input, "", { commit: false });
    closeMenu(input);
    return false;
  };

  OA.readComboOptions = async (input) => {
    const opts = await openMenu(input);
    const labels = opts.map(optText).filter(Boolean).slice(0, 60);
    closeMenu(input);
    await OA.sleep(100);
    return labels;
  };

  // The options of this dropdown's own menu. Searching the whole page found other widgets' options
  // first: Greenhouse's phone field keeps ~245 hidden country <li role="option"> on the page, so every
  // dropdown was matched against "Afghanistan … Zimbabwe" and nothing got picked.
  const OPTION_SEL = "[role='option'], .select__option, [data-automation-id='promptOption']";
  const onScreen = (o) => {
    if (!OA.isVisible(o)) return false;
    const r = o.getBoundingClientRect();
    if (!(r.width > 0 && r.height > 0)) return false;
    // Inside a collapsed list (height 0, overflow hidden), like a closed country picker.
    for (let p = o.parentElement, i = 0; p && i < 3; p = p.parentElement, i++) {
      if (p.getBoundingClientRect().height === 0 && getComputedStyle(p).overflow !== "visible") return false;
    }
    return true;
  };
  // An id looked up from the element's own root outward: web components (SmartRecruiters) put the
  // search box in one shadow root and the listbox it controls in the component around it.
  const idOutward = (el, id) => {
    for (let r = el.getRootNode(); r; r = r.host?.getRootNode() || null) {
      let hit = null;
      try {
        hit = r.getElementById?.(id) ?? r.querySelector("#" + CSS.escape(id));
      } catch {}
      if (hit) return hit;
    }
    return null;
  };
  // Options inside a list, also when each one draws its role=option in its own shadow root.
  const deepOptions = (list) => {
    const out = [...list.querySelectorAll(OPTION_SEL)];
    if (out.length) return out;
    const walk = (root) => root.querySelectorAll("*").forEach((n) => {
      if (!n.shadowRoot) return;
      out.push(...n.shadowRoot.querySelectorAll(OPTION_SEL));
      walk(n.shadowRoot);
    });
    walk(list);
    return out;
  };
  // The menus a box names (aria-controls / aria-owns, react-select's listbox id), or the menu in its
  // react-select shell, that are on the page now.
  function ownLists(input) {
    const ids = [input.getAttribute("aria-controls"), input.getAttribute("aria-owns")].filter(Boolean).join(" ").split(/\s+/).filter(Boolean);
    if (input.id) ids.push(`react-select-${input.id}-listbox`);
    const lists = [...new Set(ids.map((id) => document.getElementById(id) || (OA.rootOf(input) !== document ? idOutward(input, id) : null)).filter(Boolean))];
    // react-select without those ids: the menu sits next to the control, inside the same shell.
    const shell = input.closest(".select__control")?.parentElement;
    if (!lists.length && shell) lists.push(...shell.parentElement.querySelectorAll(".select__menu, [role='listbox']"));
    return lists;
  }
  // Every option showing on the page. Not a picked answer's pill (Workday draws those as role=option too).
  const pageOptions = () =>
    [...document.querySelectorAll(OPTION_SEL)].filter((o) => onScreen(o) && !o.closest("[data-automation-id='selectedItem'], [data-automation-id='selectedItemList']"));
  // box -> the options already showing when openMenu opened it (another dropdown's, still closing).
  const shownBefore = new WeakMap();
  function visibleOptions(input) {
    if (input) {
      const lists = ownLists(input);
      if (lists.length) return lists.flatMap(deepOptions).filter(onScreen);
      // A react-select's options are only ever in its own menu: none open means none.
      if (isMenuCombo(input)) return [];
    }
    // Page-wide, but never the options of a menu that was showing before this box opened: the last
    // dropdown's menu stays up for a moment after its pick, and taking an answer from it changed that
    // dropdown (the sponsorship "No" picked "No, I'm not authorized to work in the US").
    const before = input && shownBefore.get(input);
    return pageOptions().filter((o) => !before?.has(o));
  }

  // ---------------- ARIA widgets (unknown sites) ----------------

  // Custom forms built from divs and buttons: a dropdown (role=combobox, or a button that opens a
  // listbox), a radio group, a lone checkbox or switch. Each becomes a field of an existing kind, so
  // the consent check, the rules, and the AI treat it like the native one. Only the generic adapter
  // asks for these (its extraFields); the known sites' adapters handle their own widgets.
  const ARIA_PLACEHOLDER_RE = /^(select|choose|please select|--)/i;
  // A hidden form input inside a custom widget only carries its value: the widget is still the field.
  const NATIVE_SEL = "input:not([type='hidden']), textarea, select";
  // A composed Escape: heard by the page's listeners even from inside a shadow root.
  const escape = (el) =>
    el.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", code: "Escape", keyCode: 27, which: 27, bubbles: true, cancelable: true, composed: true }));
  const isChecked = (el) => el.getAttribute("aria-checked") === "true";
  const ariaText = (el) => OA.text(el) || (el.getAttribute("aria-label") || "").trim() || OA.text(el.shadowRoot?.querySelector("label"));
  const idsText = (el, attr) =>
    (el.getAttribute(attr) || "").split(/\s+/).filter(Boolean).map((id) => OA.text(byId(el, id))).filter(Boolean).join(" ");
  const shownListboxes = (el) =>
    [...new Set([document, OA.rootOf(el)])].flatMap((r) => [...r.querySelectorAll("[role='listbox']")]).filter((l) => OA.isVisible(l));

  // The dropdown's own listbox while it's open: the one it names (aria-controls / aria-owns), else
  // the nearest listbox that wasn't showing before it was pressed.
  // The ids a widget names as its popup.
  const idList = (el) => `${el.getAttribute("aria-controls") || ""} ${el.getAttribute("aria-owns") || ""}`.split(/\s+/).filter(Boolean);
  function ariaListbox(el, before) {
    for (const id of idList(el)) {
      const l = byId(el, id) || document.getElementById(id);
      // Still showing while its trigger says closed: a close animation (MUI keeps it ~200ms), not open.
      if (l) return OA.isVisible(l) && el.getAttribute("aria-expanded") !== "false" ? l : null;
    }
    if (!before) return null;
    const r = el.getBoundingClientRect();
    const dist = (l) => {
      const b = l.getBoundingClientRect();
      return Math.hypot(b.left - r.left, b.top - r.bottom);
    };
    const fresh = shownListboxes(el).filter((l) => !before.has(l));
    return fresh.sort((a, b) => dist(a) - dist(b))[0] || null;
  }
  const listOptions = (list) =>
    [...list.querySelectorAll("[role='option']")].filter((o) => OA.isVisible(o) && o.getAttribute("aria-disabled") !== "true");

  // Opens the dropdown (unless it's already open: a second press would toggle it shut) and returns
  // { list, options, before }, or null when no listbox showed up in time.
  async function openAriaList(el) {
    let list = ariaListbox(el, null);
    let before = null;
    if (!list) {
      before = new Set(shownListboxes(el));
      el.scrollIntoView?.({ block: "center" });
      OA.press(el);
      list = await OA.waitFor(() => ariaListbox(el, before), { timeout: 1500 });
    }
    if (!list) return null;
    // Options can arrive a moment after the list itself.
    await OA.waitFor(() => listOptions(list).length > 0, { timeout: 500, interval: 100 });
    return { list, options: listOptions(list), before };
  }
  // Closes the menu. A list can stay mounted for its exit animation, so wait for it to go before
  // pressing the trigger: pressing a closing menu's trigger opens it again.
  const listGone = (list) => !list.isConnected || !OA.isVisible(list);
  async function closeAriaList(el, list) {
    if (!list || listGone(list)) return;
    if (el.getAttribute("aria-expanded") !== "false") escape(el);
    if (await OA.waitFor(() => listGone(list), { timeout: 400, interval: 50 })) return;
    // Escape ignored and the trigger still says open: the trigger toggles it shut.
    if (el.getAttribute("aria-expanded") !== "false") {
      OA.press(el);
      await OA.waitFor(() => listGone(list), { timeout: 400, interval: 50 });
    }
  }

  function ariaSelect(el) {
    const label = OA.labelFor(el);
    const shown = () => OA.text(el);
    const hasValue = () => !!shown() && !ARIA_PLACEHOLDER_RE.test(shown());
    return {
      id: tag(el), kind: "select", aria: true, label, name: el.getAttribute("name") || "", required: OA.isRequired(el, label), el,
      options: null, // read lazily: opening a menu just to list fields would flash every dropdown
      readOptions: async () => {
        const open = await openAriaList(el);
        if (!open) return [];
        const texts = open.options.map(OA.text).filter(Boolean).slice(0, 80);
        await closeAriaList(el, open.list);
        return texts;
      },
      apply: async (value) => {
        const open = await openAriaList(el);
        if (!open) return false;
        const texts = open.options.map(OA.text);
        const idx = OA.matchOption(texts, Array.isArray(value) ? value[0] : value);
        if (idx < 0) {
          // No option means this: close the menu and leave the dropdown empty.
          await closeAriaList(el, open.list);
          return false;
        }
        const option = open.options[idx];
        option.scrollIntoView?.({ block: "nearest" });
        OA.press(option);
        const want = OA.norm(texts[idx]);
        const ok = !!(await OA.waitFor(() => OA.norm(shown()).includes(want), { timeout: 600, interval: 100 }));
        await closeAriaList(el, open.list);
        return ok;
      },
      hasValue,
      shownText: () => (hasValue() ? shown() : ""),
    };
  }

  function ariaRadioGroup(group) {
    // The radios can be slotted in from outside the group's shadow root (SmartRecruiters' spl-radio).
    let radios = [...group.querySelectorAll("[role='radio']")];
    if (!radios.length) {
      radios = [...group.querySelectorAll("slot")]
        .flatMap((s) => s.assignedElements({ flatten: true }))
        .flatMap((e) => (e.matches("[role='radio']") ? [e] : [...e.querySelectorAll("[role='radio']")]));
    }
    radios = radios.filter((r) => OA.isVisible(r));
    if (!radios.length) return null;
    let label = idsText(group, "aria-labelledby") || (group.getAttribute("aria-label") || "").trim() || OA.labelFor(group);
    if (/^[\s*:]*$/.test(label) && group.getRootNode() !== document) label = (OA.hostText(group) || label) + (label.includes("*") ? " *" : "");
    const checked = () => radios.find(isChecked);
    return {
      id: tag(group), kind: "radio", aria: true, label, name: "", required: OA.isRequired(group, label), el: group,
      options: radios.map(ariaText),
      apply: async (value) => {
        const idx = OA.matchOption(radios.map(ariaText), Array.isArray(value) ? value[0] : value);
        if (idx < 0) return false;
        if (!isChecked(radios[idx])) OA.press(radios[idx]);
        return !!(await OA.waitFor(() => isChecked(radios[idx]), { timeout: 400, interval: 100 }));
      },
      hasValue: () => !!checked(),
      shownText: () => (checked() ? ariaText(checked()) : ""),
    };
  }

  function ariaCheckbox(el) {
    const label = OA.labelFor(el);
    return {
      id: tag(el), kind: "checkbox", single: true, aria: true, label, name: el.getAttribute("name") || "", required: OA.isRequired(el, label), el,
      options: ["Yes", "No"],
      apply: async (value) => {
        const v = Array.isArray(value) ? value[0] : value;
        const want = v === true || OA.matchOption(["Yes", "No"], v) === 0;
        if (isChecked(el) !== want) OA.press(el);
        return !!(await OA.waitFor(() => isChecked(el) === want, { timeout: 400, interval: 100 }));
      },
      hasValue: () => isChecked(el),
      shownText: () => (isChecked(el) ? "Yes" : ""), // an unchecked box isn't an answer
    };
  }

  // A toggle button that belongs to a native combobox (Headless UI: an input role=combobox with an
  // arrow button beside it for the same listbox). The input is the field; collecting the button too
  // would answer the question twice.
  function togglesNativeCombo(el) {
    if (el.parentElement?.querySelector(":scope > input[role='combobox']")) return true;
    const ids = idList(el);
    if (!ids.length) return false;
    return [...OA.rootOf(el).querySelectorAll("input[aria-controls], input[aria-owns]")].some((i) => idList(i).some((id) => ids.includes(id)));
  }

  OA.ariaFields = (root = document) => {
    const fields = [];
    const seen = new Set();
    const usable = (el) =>
      !seen.has(el) &&
      !el.matches(NATIVE_SEL) &&
      !el.querySelector(NATIVE_SEL) &&
      !el.parentElement?.closest("[role='combobox']") && // a combobox's own toggle button: the combobox is the field
      !el.closest("[data-oa-ui]") &&
      el.getAttribute("aria-disabled") !== "true" &&
      !el.disabled &&
      OA.isVisible(el);
    for (const r of [root, ...OA.openRoots(root)]) {
      for (const el of r.querySelectorAll("[role='combobox'], button[aria-haspopup='listbox']")) {
        if (!usable(el) || togglesNativeCombo(el)) continue;
        seen.add(el);
        fields.push(ariaSelect(el));
      }
      for (const g of r.querySelectorAll("[role='radiogroup']")) {
        if (!usable(g)) continue;
        seen.add(g);
        const f = ariaRadioGroup(g);
        if (f) fields.push(f);
      }
      // Alone: not a choice inside a menu, list, or grid (a multi-select's options).
      for (const el of r.querySelectorAll("[role='checkbox'], [role='switch']")) {
        if (!usable(el) || el.closest("[role='listbox'], [role='menu'], [role='grid'], [role='tree'], [role='option'], [role='radiogroup']")) continue;
        seen.add(el);
        fields.push(ariaCheckbox(el));
      }
    }
    return fields;
  };

  // ---------------- Month / Day / Year groups (unknown sites) ----------------

  // Which part of a date a select or box is: by its options (twelve month names, 1-31, years), else by
  // its name, id, placeholder, or aria-label, split into words ("startMonth" -> start, month).
  const DATE_HINTS = { m: ["month", "mm", "mon"], d: ["day", "dd"], y: ["year", "yyyy", "yy"] };
  const hintWords = (el) =>
    ["name", "id", "placeholder", "aria-label"]
      .map((a) => el.getAttribute(a) || "")
      .join(" ")
      .replace(/([a-z])([A-Z])/g, "$1 $2")
      .toLowerCase()
      .split(/[^a-z]+/);
  const optionTexts = (sel) => [...sel.options].map((o) => o.text.trim()).filter(Boolean);
  function datePartKind(el) {
    if (el.tagName === "SELECT") {
      const texts = optionTexts(el);
      const nums = texts.filter((t) => /^\d+$/.test(t)).map(Number);
      if (texts.filter(monthNumber).length >= 12) return "m";
      if (texts.filter((t) => /^\d{4}$/.test(t)).length >= 2) return "y";
      if (nums.length >= 28 && Math.max(...nums) <= 31) return "d";
    }
    const words = hintWords(el);
    return Object.keys(DATE_HINTS).find((k) => DATE_HINTS[k].some((h) => words.includes(h))) || null;
  }

  // The option (or text) for one part's number. A month select that lists month names is matched by
  // name only: JS-built ones often number their values from 0 (January = "0"), so value "6" is July.
  // Otherwise by number in the option's text, then its value. A year box that takes 2 digits (YY,
  // maxlength 2) gets 2.
  function datePartValue(el, kind, n) {
    if (el.tagName !== "SELECT") {
      if (kind !== "y") return pad2(n);
      return el.maxLength === 2 || hintWords(el).includes("yy") ? pad2(n % 100) : String(n);
    }
    const opts = [...el.options];
    if (kind === "m" && opts.filter((x) => monthNumber(x.text.trim())).length >= 12) {
      return opts.find((x) => monthNumber(x.text.trim()) === n)?.value ?? null;
    }
    const o = opts.find((x) => /^\d+$/.test(x.text.trim()) && +x.text.trim() === n) || opts.find((x) => x.value !== "" && /^\d+$/.test(x.value) && +x.value === n);
    return o ? o.value : null;
  }

  // What a part shows, or "" while it's empty. A select counts only with a number or a month name
  // picked: placeholders often carry a value too ("Month" = "-1", "Day" = "0").
  const partText = (el) => {
    if (el.tagName !== "SELECT") return (el.value || "").trim();
    const t = el.options[el.selectedIndex]?.text.trim() || "";
    return /^\d+$/.test(t) || monthNumber(t) ? t : "";
  };

  /**
   * A date asked as three boxes side by side (Month / Day / Year selects or inputs, one parent and
   * nothing else in it), as one text field. Its parts are tagged data-oa-claimed="date", so
   * collectFields leaves them out and a later call finds the same group again.
   */
  OA.dateGroups = (root = document) => {
    const fields = [];
    const seen = new Set();
    const controls = (node) => [...node.querySelectorAll("input, select, textarea")].filter((e) => !["hidden", "submit", "button", "reset", "image"].includes((e.type || "").toLowerCase()));
    for (const r of [root, ...OA.openRoots(root)]) {
      for (const first of r.querySelectorAll("select, input")) {
        const box = first.parentElement;
        if (!box || seen.has(box)) continue;
        seen.add(box);
        const parts = controls(box);
        const partLike = (p) => p.parentElement === box && (p.tagName === "SELECT" || (p.tagName === "INPUT" && ["text", "number", "tel"].includes((p.type || "text").toLowerCase())));
        if (parts.length !== 3 || !parts.every(partLike)) continue;
        if (box.closest("[data-oa-ui]") || parts.some((p) => (p.dataset.oaClaimed && p.dataset.oaClaimed !== "date") || p.disabled || !OA.isVisible(p))) continue;
        const byKind = {};
        for (const p of parts) byKind[datePartKind(p)] = p;
        if (!byKind.m || !byKind.d || !byKind.y) continue;
        for (const p of parts) p.dataset.oaClaimed = "date";
        const label = OA.labelFor(box);
        const hasValue = () => parts.every((p) => !!partText(p));
        fields.push({
          id: tag(box), kind: "text", label, name: "", required: parts.some((p) => p.required) || OA.isRequired(box, label), el: box, els: parts,
          apply: async (value) => {
            const p = OA.dateParts(Array.isArray(value) ? value[0] : value);
            if (!p || p.d === null) return false;
            const want = { m: p.m, y: p.y, d: p.d };
            // Every part must have its option before any is set: a half-filled date is worse than none.
            if (["m", "y", "d"].some((k) => datePartValue(byKind[k], k, want[k]) === null)) return false;
            // Month and year first: some sites rebuild the day list for them.
            for (const k of ["m", "y", "d"]) {
              const v = datePartValue(byKind[k], k, want[k]);
              if (v === null) return false;
              OA.setNativeValue(byKind[k], v);
            }
            return hasValue();
          },
          hasValue,
          answerText: () => {
            if (!hasValue()) return "";
            const [m, d, y] = ["m", "d", "y"].map((k) => partText(byKind[k]));
            return monthNumber(m) ? `${m} ${d}, ${y}` : `${m}/${d}/${y}`;
          },
        });
      }
    }
    return fields;
  };

  OA.uploadFile = async (input, file) => {
    const bin = atob(file.base64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    const f = new File([bytes], file.name, { type: "application/pdf" });
    const dt = new DataTransfer();
    dt.items.add(f);
    input.files = dt.files;
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.dispatchEvent(new Event("change", { bubbles: true }));
    // Some uploaders only listen for drop events on a dropzone. Drop only on a real dropzone (not a
    // "dropdown" or "backdrop"), and only if the change event didn't already register the file,
    // or uploaders that handle both would attach it twice.
    const zone = input.closest("[class*='dropzone' i], [class*='drop-zone' i], [class*='file-drop' i], [data-automation-id*='drop' i]");
    if (zone) {
      await OA.sleep(400);
      if (!OA.text(document.body).includes(file.name)) {
        try {
          zone.dispatchEvent(new DragEvent("drop", { bubbles: true, dataTransfer: dt }));
        } catch {}
      }
    }
    return true;
  };

  // Puts a file in an upload field: the field's own upload (SuccessFactors opens a dialog for its input
  // first), else its <input type=file>.
  OA.putFile = (field, file) => (field.upload ? field.upload(file) : OA.uploadFile(field.el, file));

  /** Apply a value to a collected field. Returns true if something was set. */
  OA.applyValue = async (field, value) => {
    // A read-only date picker's box is the user's to fill from its calendar: never typed into.
    if (field.readOnly) return false;
    if (value == null || value === "" || (Array.isArray(value) && !value.length)) return false;
    if (field.apply) return field.apply(value);
    const el = field.el;
    switch (field.kind) {
      case "text":
      case "textarea": {
        // A native date box takes only "YYYY-MM-DD" ("YYYY-MM" for month); typed text never lands.
        if (field.inputType === "date" || field.inputType === "month") {
          const iso = OA.isoDate(Array.isArray(value) ? value[0] : value, field.inputType);
          if (!iso) return false;
          OA.setNativeValue(el, iso);
          return el.value === iso;
        }
        OA.setNativeValue(el, Array.isArray(value) ? value.join(", ") : String(value));
        return true;
      }
      case "select": {
        const opts = [...el.options];
        const idx = OA.matchOption(opts.map((o) => o.text.trim()), value);
        if (idx < 0) return false;
        OA.setNativeValue(el, opts[idx].value);
        return true;
      }
      case "radio": {
        const idx = OA.matchOption(field.options, value);
        if (idx < 0) return false;
        OA.setChecked(field.els[idx], true);
        return true;
      }
      case "checkbox": {
        if (field.single) {
          const yes = OA.matchOption(["Yes", "No"], Array.isArray(value) ? value[0] : value) === 0 || value === true;
          OA.setChecked(el, yes);
          return true;
        }
        const values = Array.isArray(value) ? value : [value];
        let any = false;
        for (const v of values) {
          const idx = OA.matchOption(field.options, v);
          if (idx >= 0) {
            OA.setChecked(field.els[idx], true);
            any = true;
          }
        }
        return any;
      }
      case "combobox":
        return OA.fillCombobox(el, value);
      default:
        return false;
    }
  };

  // A react-select style combobox shows its choice in a sibling "single-value" element. Look a few
  // levels up for it, but stop at a wrapper that also holds another dropdown: that value isn't ours.
  // A pick-from-a-menu dropdown (react-select): its <input> only holds search text. What was picked
  // shows in a separate element, so typed text alone isn't an answer.
  const isMenuCombo = (el) => !!el.closest(".select__control, [class*='value-container' i], [class*='ValueContainer']");
  OA.comboText = (el) => {
    if (el.value?.trim() && !isMenuCombo(el)) return el.value.trim();
    let node = el.parentElement;
    for (let i = 0; i < 4 && node; i++, node = node.parentElement) {
      const others = [...node.querySelectorAll("input[role='combobox'], [role='combobox'] input")].some((x) => x !== el);
      if (others) break;
      const single = node.querySelector("[class*='single-value'], [class*='singleValue']");
      if (single && OA.text(single)) return OA.text(single);
    }
    return "";
  };
  OA.comboHasValue = (el) => !!OA.comboText(el);

  // An upload box that already shows a file. Workday (and other React uploaders) take the file and
  // empty the <input>, listing it next to the box instead ("Resume.pdf · Successfully Uploaded!"),
  // so input.files alone read as "required and empty" and a refill uploaded it again.
  // Looks a few levels up, stopping before a wrapper that holds another upload box, another question
  // (a second label), or a form section. A file name needs a character right before the dot, so
  // "Accepted: .pdf, .docx" doesn't count. Neither does a sample or template link next to the box
  // ("Download sample_resume.pdf"). Other links do: some sites show the uploaded file as one.
  const FILE_SHOWN_RE = /[\w)-]\.(pdf|docx?|rtf|odt|txt|pages)\b|successfully uploaded/i;
  const SAMPLE_LINK_RE = /sample|template|example/i;
  const isSampleLink = (a) => a.matches("a[href]") && SAMPLE_LINK_RE.test(`${a.textContent} ${a.getAttribute("href")}`);
  const textWithoutLinks = (node) => {
    let out = "";
    const walk = (n) => {
      if (n.nodeType === 3) out += n.nodeValue + " ";
      else if (n.nodeType === 1 && !n.matches("script, style") && !isSampleLink(n)) n.childNodes.forEach(walk);
    };
    walk(node);
    return out.replace(/\s+/g, " ");
  };
  OA.fileShown = (input) => {
    let node = input.parentElement;
    for (let i = 0; i < 3 && node && node !== document.body; i++, node = node.parentElement) {
      if ([...node.querySelectorAll("input[type='file']")].some((x) => x !== input)) break;
      if (node.querySelectorAll("input:not([type='file']), textarea, select").length > 3) break;
      if (node.querySelectorAll("label, legend").length > 1) break;
      const text = textWithoutLinks(node);
      if (text.length < 600 && FILE_SHOWN_RE.test(text)) return true;
    }
    return false;
  };

  // The site itself flags the value as wrong (e.g. Workday's "Invalid Date").
  OA.isInvalid = (field) => [field.el, ...(field.els || [])].some((e) => e?.getAttribute?.("aria-invalid") === "true");
  // Needs the user: required and empty, or filled but rejected by the site.
  OA.needsUser = (field) => (field.required && !OA.hasValue(field)) || (OA.hasValue(field) && OA.isInvalid(field));

  OA.hasValue = (field) => {
    if (field.hasValue) return field.hasValue();
    const el = field.el;
    switch (field.kind) {
      case "radio":
      case "checkbox":
        return field.els.some((e) => e.checked);
      case "file":
        return el.files?.length > 0 || OA.fileShown(el);
      case "select":
      {
        if (el.selectedIndex < 0 || !el.value) return false;
        const t = (el.options[el.selectedIndex]?.text || "").trim();
        return t !== "" && !/^(select|choose|please (select|choose)|--|-$|none selected)/i.test(t);
      }
      case "combobox":
        return OA.comboHasValue(el);
      default:
        // Spin buttons (Workday's MM / YYYY date parts) keep value empty and show the number in aria-valuenow.
        return !!el.value?.trim() || (el.getAttribute("role") === "spinbutton" && !!el.getAttribute("aria-valuenow"));
    }
  };

  // ---------------- Site report ("Didn't work on this page?") ----------------
  // A form outline the user can attach to a Feedback email: each field's shape and what OpenApply did
  // to it, never a value. Values are only compared through a salted fingerprint kept in memory.

  // Emails, phone numbers, and long numbers out of labels, options, and the path.
  OA.scrubReportText = (s) =>
    String(s || "")
      .replace(/[\w.+-]+@[\w-]+(\.[\w-]+)+/g, "[email]")
      .replace(/\+?\d[\d\s().-]{7,}\d/g, (m) => (m.replace(/\D/g, "").length >= 9 ? "[phone]" : m))
      .replace(/\d{6,}/g, "[number]");

  // 8 hex chars, FNV-1a over the salt and the normalized value: equal values match, nothing reads back.
  OA.reportFingerprint = (value, salt) => {
    const s = `${salt}\u0000${String(value || "").trim().replace(/\s+/g, " ").toLowerCase()}`;
    let h = 0x811c9dc5;
    for (let i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 0x01000193) >>> 0;
    }
    return h.toString(16).padStart(8, "0");
  };

  // What a widget shows as its answer (ARIA radios and listboxes, Workday buttons and prompts,
  // react-select, date groups), where el.value says nothing. "" when it shows none.
  const shownAnswer = (field) => {
    const hook = field.answerText?.() || field.shownText?.();
    if (hook) return String(hook);
    const el = field.el;
    if (!el || (field.hasValue && !field.hasValue())) return "";
    if (field.kind === "combobox") return OA.comboText(el) || "";
    if (field.kind === "select" && !el.options) return OA.text(el); // a listbox button shows its pick
    return "";
  };

  // The field's current value as text, only ever fingerprinted.
  OA.fieldValueText = (field) => {
    const el = field.el;
    // Uploaders often empty the input once they take the file, so only "has one" counts.
    if (field.kind === "file") return OA.hasValue(field) ? "file" : "";
    const shown = shownAnswer(field);
    if (shown) return shown;
    if (field.kind === "radio" || field.kind === "checkbox") return (field.els || [el]).filter((e) => e?.checked).map((e) => e.value).join("|");
    if (field.kind === "select" && el?.options) return el.options[el.selectedIndex]?.text || "";
    return el?.value || el?.getAttribute?.("aria-valuenow") || "";
  };

  const REPORT_TYPES = new Set(["textarea", "select", "combobox", "radio", "checkbox", "file"]);
  const REPORT_INPUTS = new Set(["email", "tel", "date", "number", "url"]);
  // A label can hold the field's own answer (Workday's aria-label "Degree Bachelor of Science Required",
  // an aria-labelledby that names the button itself), so what the field shows is taken out first.
  const reportLabel = (field) => {
    let s = String(field.label || field.name || "");
    const shown = (() => {
      try {
        return shownAnswer(field) || (field.kind === "text" || field.kind === "textarea" ? field.el?.value || "" : "");
      } catch {
        return "";
      }
    })().trim();
    // Whole words only: a "No" answer leaves "Notice period" alone.
    if (shown.length >= 2) s = s.replace(new RegExp(`(^|[^\\p{L}\\p{N}])${shown.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?=[^\\p{L}\\p{N}]|$)`, "giu"), "$1 ");
    return OA.scrubReportText(s.replace(/\s*\*\s*$/, "").replace(/\s+/g, " ").trim()).slice(0, 160);
  };

  // fields: collectFields' shape; track: el -> { how, fp } from the last fill; meta: where it is.
  OA.formOutline = (fields, { track, salt, meta = {} }) => {
    const out = [];
    for (const f of fields) {
      if (f.inputType === "password" || OA.HONEYPOT_RE.test(`${f.label || ""} ${f.name || ""}`)) continue;
      const type = f.kind === "text" ? (REPORT_INPUTS.has(f.inputType) ? f.inputType : "text") : REPORT_TYPES.has(f.kind) ? f.kind : "other";
      const has = OA.hasValue(f);
      const t = track?.get(f.el);
      let status;
      if (t && ["filled", "ai", "section"].includes(t.how)) status = !has || OA.reportFingerprint(OA.fieldValueText(f), salt) !== t.fp ? "changed" : t.how;
      else status = has ? "prefilled" : OA.needsUser(f) ? "missing" : "empty";
      const item = { label: reportLabel(f), type, required: !!f.required, section: f.el?.closest?.("[data-oa-section]")?.dataset?.oaSection || "", status };
      if (type === "combobox") item.search = true;
      else if (Array.isArray(f.options) && (type === "select" || type === "radio" || (type === "checkbox" && !f.single))) {
        item.options = f.options.slice(0, 60).map((o) => OA.scrubReportText(o).slice(0, 160));
      }
      out.push(item);
    }
    return {
      v: 1,
      openapply: meta.version || "",
      host: OA.scrubReportText(meta.host),
      path: OA.scrubReportText(meta.path),
      adapter: meta.adapter || "",
      generic: !!meta.generic,
      step: OA.scrubReportText(meta.step),
      multiStep: !!meta.multiStep,
      reviewStep: !!meta.reviewStep,
      fields: out,
    };
  };

  // ---------------- Rule-based mapping from profile ----------------

  // ---------------- Voluntary self-identification (EEO) ----------------
  // Answers are picked from the field's own options when they're known: a combined "Race/Ethnicity"
  // list gets "Hispanic or Latino" for someone who said Yes to Hispanic (EEO-1 counts Hispanic first),
  // "Man" stands for "Male", and Yes/No lists get the answer's meaning.
  const HISP_RE = /hispanic|latin[oaxe]/;
  const RACE_OPT_RE = /\b(white|caucasian|black|african american|asian|american indian|alaska native|native hawaiian|pacific islander|two or more|multiracial)\b/;
  const PLACEHOLDER_RE = /^(select|choose|please (select|choose)|pick|none selected)\b/;
  const realOptions = (opts) => (opts || []).filter((o) => OA.norm(o) && !PLACEHOLDER_RE.test(OA.norm(o)));
  const eeoOptions = (f) => (Array.isArray(f?.options) && f.options.length && !(f.kind === "checkbox" && f.single) ? f.options : null);
  const isHispYes = (p) => /^yes\b/i.test(String(p.hispanic || "").trim()) || HISP_RE.test(OA.norm(p.race));
  const isHispNo = (p) => /^no\b/i.test(String(p.hispanic || "").trim());
  // The race the user picked, "" when declined or not set (or when it's "Hispanic or Latino" itself).
  const raceOf = (p) => (OA.isDeclineText(p.race) || HISP_RE.test(OA.norm(p.race)) ? "" : String(p.race || "").trim());

  // "yes" | "no" | "decline" | "" for an answer or an option.
  const polarity = (s) => {
    const v = OA.norm(String(s ?? ""));
    if (!v) return "";
    if (OA.isDeclineText(v)) return "decline";
    if (/^no\b/.test(v) || negative(v)) return "no";
    if (/^(yes|i am|i have|i identify|i m)\b/.test(v)) return "yes";
    return "";
  };
  // An option that says yes without saying "yes" ("Protected veteran", "I have a disability").
  const optionPolarity = (o) => polarity(o) || (OA.norm(o) ? "yes" : "");

  const GENDER_ALIASES = { male: ["man", "cisgender man", "cis man"], man: ["male"], female: ["woman", "cisgender woman", "cis woman"], woman: ["female"], "non binary": ["nonbinary", "genderqueer", "gender non conforming", "non conforming"], nonbinary: ["non binary"] };

  // The option for the user's answer: its words first, then its aliases, then its meaning (the
  // only yes / no / decline option). -1 when nothing fits.
  OA.eeoPick = (opts, value, { aliases = true } = {}) => {
    if (!opts?.length || value == null || value === "") return -1;
    let i = OA.matchOption(opts, value);
    if (i >= 0) return i;
    if (aliases) {
      for (const alt of GENDER_ALIASES[OA.norm(value)] || []) {
        i = OA.matchOption(opts, alt);
        if (i >= 0) return i;
      }
    }
    const want = polarity(value);
    if (!want) return -1;
    const real = realOptions(opts);
    const same = real.filter((o) => optionPolarity(o) === want);
    if (same.length === 1 || (want === "decline" && same.length)) return opts.indexOf(same[0]);
    return -1;
  };

  // Which question a list of options answers, when that's clear from the options alone.
  const kindFromOptions = (opts) => {
    const real = realOptions(opts).map(OA.norm);
    if (!real.length) return null;
    const kinds = [];
    if (real.filter((o) => RACE_OPT_RE.test(o)).length >= 2) kinds.push("race");
    else if (real.some((o) => HISP_RE.test(o)) && real.every((o) => HISP_RE.test(o) || OA.isDeclineText(o))) kinds.push("hispanic");
    if (real.some((o) => /veteran/.test(o))) kinds.push("veteran");
    if (real.some((o) => /disabilit/.test(o))) kinds.push("disability");
    if (real.filter((o) => /\b(male|female|man|woman|non ?binary)\b/.test(o)).length >= 2) kinds.push("gender");
    return kinds.length === 1 ? kinds[0] : null;
  };

  const optionText = (opts, i) => (i >= 0 ? opts[i] : undefined);
  const hispanicOption = (opts) => opts.find((o) => HISP_RE.test(OA.norm(o)) && !negative(OA.norm(o)) && !OA.isDeclineText(o));
  const notHispanicOption = (opts) => opts.find((o) => HISP_RE.test(OA.norm(o)) && negative(OA.norm(o)));

  function raceAnswer(p, f, opts) {
    const race = raceOf(p);
    const hispYes = isHispYes(p);
    if (!opts) return race || (hispYes ? "Hispanic or Latino" : p.race);
    const hisp = hispanicOption(opts);
    // "Check all that apply": Hispanic and the race both.
    if (f?.kind === "checkbox" && !f.single) {
      const out = [];
      if (hispYes && hisp) out.push(hisp);
      if (race) {
        const i = OA.eeoPick(opts, race, { aliases: false });
        if (i >= 0) out.push(opts[i]);
      }
      if (!out.length && OA.isDeclineText(p.race)) {
        const i = OA.eeoPick(opts, p.race, { aliases: false });
        if (i >= 0) out.push(opts[i]);
      }
      return out.length ? out : undefined;
    }
    if (hispYes && hisp) return hisp;
    if (race) return optionText(opts, OA.eeoPick(opts, race, { aliases: false })) || race;
    // A list of only "Hispanic or Latino" / "Not Hispanic or Latino" asks the Hispanic question.
    if (!realOptions(opts).some((o) => RACE_OPT_RE.test(OA.norm(o)))) return hispanicAnswer(p, f, opts);
    return optionText(opts, OA.eeoPick(opts, p.race || "Decline to self-identify", { aliases: false })) || p.race;
  }

  function hispanicAnswer(p, f, opts) {
    const value = isHispYes(p) ? "Yes" : p.hispanic;
    if (!opts) return value;
    // A "Hispanic or Latino?" label over a list of races is the combined question.
    if (realOptions(opts).filter((o) => RACE_OPT_RE.test(OA.norm(o))).length >= 2) return raceAnswer(p, f, opts);
    if (isHispYes(p)) return hispanicOption(opts) || optionText(opts, OA.eeoPick(opts, "Yes", { aliases: false })) || value;
    if (isHispNo(p)) return notHispanicOption(opts) || optionText(opts, OA.eeoPick(opts, value, { aliases: false })) || value;
    return optionText(opts, OA.eeoPick(opts, value, { aliases: false })) || value;
  }

  // kind: the question the label asks; the options can say otherwise ("Ethnicity" over a list of races).
  OA.eeoAnswer = (kind, p, f) => {
    const opts = eeoOptions(f);
    const k = (opts && kindFromOptions(opts)) || kind;
    if (k === "race") return raceAnswer(p, f, opts);
    if (k === "hispanic") return hispanicAnswer(p, f, opts);
    const value = p[k];
    if (!value || !opts) return value;
    return optionText(opts, OA.eeoPick(opts, value, { aliases: k === "gender" })) || value;
  };

  // A choice whose options are only Yes / No (and maybe decline): "Do you have a LinkedIn?", "May we
  // email you?". A profile value (a URL, an address, a school's name) is never its answer.
  OA.isYesNoChoice = (f) => {
    const opts = realOptions(f?.options);
    return opts.length > 0 && opts.every((o) => /^(yes|no)\b/.test(OA.norm(o)) || OA.isDeclineText(o));
  };

  const AUTH_RE = /authori[sz]ed|authori[sz]ation to work|legally (able|eligible|permitted)|eligib\w* to work|right to work|work authori/i;

  const FORMER_NAME_RE = /\b(previous|former|prior|maiden|birth|other)\b.{0,12}\bnames?\b|\balias/i;
  const RULES = [
    { re: /preferred.{0,10}name|nick ?name/i, get: (p) => p.preferredName || p.firstName },
    // A short "Skills" field (Workday's "Type to Add Skills"): every skill on the profile.
    { re: /^\s*(type to )?add skills?\b|^\s*skills?\s*\*?\s*$/i, get: (p) => profileSkills(p) },
    { re: /\bpronoun/i, get: (p) => p.pronouns },
    { re: /sponsor/i, get: (p, label) => sponsorshipAnswer(p, label) },
    { re: AUTH_RE, get: (p, label) => authorizationAnswer(p, label) },
    // "Are you at least 18?": Personal info. Not set: a saved Common answer, else left for the user
    // (the AI never guesses eligibility, see ELIGIBILITY_RE in prompts.js).
    { re: /\b18\b.{0,25}(years|older|age)|(at least|over) (18|eighteen)|eighteen years|legal (working )?age|age of majority/i, get: (p) => p.over18 || undefined },
    // Demographic questions with no profile answer (sexual orientation, transgender) are left for the
    // user: they match no rule, and the AI never answers them without a saved answer (prompts.js).
    { re: /hispanic|latin[oax]/i, get: (p, _l, f) => OA.eeoAnswer("hispanic", p, f), eeo: true },
    { re: /\brace\b|ethnic/i, get: (p, _l, f) => OA.eeoAnswer("race", p, f), eeo: true },
    // Not a spouse's or family member's service.
    { re: /veteran/i, not: /spouse|dependent|family member|relative/i, get: (p, _l, f) => OA.eeoAnswer("veteran", p, f), eeo: true },
    // Not "Do you need an accommodation for a disability?"
    { re: /disabilit/i, not: /accommodat/i, get: (p, _l, f) => OA.eeoAnswer("disability", p, f), eeo: true },
    // Not "Is your gender identity the same as the sex you were assigned at birth?" (a transgender
    // question), sexual orientation, or a sex offender registry question.
    { re: /\bgender\b|\bsex\b/i, not: /assigned at birth|same as|transgender|\btrans\b|orientation|offender|harass/i, get: (p, _l, f) => OA.eeoAnswer("gender", p, f), eeo: true },
    // Not a former name ("Previous First Name", "Maiden name", "Other names used"): the profile has the current one.
    { re: /first.?name|given.?name|legal.?first/i, not: FORMER_NAME_RE, get: (p) => p.firstName, person: true, value: true },
    { re: /last.?name|family.?name|surname|legal.?last/i, not: FORMER_NAME_RE, get: (p) => p.lastName, person: true, value: true },
    { re: /^(full |legal |your )?name\s*\*?$|full.?name|legal name/i, not: FORMER_NAME_RE, get: (p) => [p.firstName, p.lastName].filter(Boolean).join(" "), person: true, value: true },
    // Before the email, phone, and link rules: "How did you hear about us? (LinkedIn, email,
    // referral)" asks for a source.
    { re: /how did you (hear|find|learn)|hear about|where did you (hear|find|see)|where you (saw|found|heard)|referral source|^source\b/i, get: (p) => p.howHeard },
    { re: /e-?mail/i, get: (p) => p.email, person: true, value: true },
    // "Mobile" / "Cell" only as a short label or next to "phone"/"number", not "mobile development" or "excellence".
    // Fields next to the phone/address ones that must not get the phone number or street address.
    { re: /phone (device )?type|device type/i, get: () => "Mobile" },
    { re: /country (phone )?code|phone (country )?code|dialing code/i, get: (p) => p.country },
    { re: /\bextension\b|^\s*ext\.?\s*\*?$/i, get: () => OA.SKIP },
    { re: /address line ?2|^\s*(apt|apartment|suite|unit)\b/i, get: (p) => p.address2 || OA.SKIP },
    // Not a second number ("Alternate Phone"): the profile has one.
    { re: /\b(tele)?phone\b|^\s*(mobile|cell)\b.{0,15}$|\b(mobile|cell) ?(phone|number|no\b|#)/i, not: /\b(alternate|alternative|secondary|additional|second|other)\b/i, get: (p) => p.phone, person: true, value: true },
    { re: /linked\s?in/i, get: (p) => p.linkedin, value: true },
    { re: /github/i, get: (p) => p.github, value: true },
    { re: /portfolio|personal (web)?site|website|blog|other (url|link)/i, get: (p) => p.website || p.github, value: true },
    { re: /relocat/i, get: (p) => p.willingToRelocate },
    // The profile holds what the user wants, not what they're paid now (many places bar asking it).
    { re: /salary|compensation|pay (expectation|requirement)|desired pay/i, not: /\b(current|previous|past|prior|last|present|most recent)\b.{0,12}(base )?(salary|compensation|pay)\b/i, get: (p) => p.salaryExpectation, value: true },
    // Not a date inside an education or work entry ("Education · Start date").
    // Today's date ("Today's date", "Date signed"). A bare "Date" only in a signature block: elsewhere
    // it may be any date (a start date, a date in an education entry).
    { re: /today'?s date|current date|date of application/i, get: (p, label, f) => OA.todayFor(f) },
    { re: /start date|available to start|earliest (start|availability)|when can you start/i, get: (p, label) => (SCHOOL_WORK_SECTION_RE.test(sectionOf(label)) ? undefined : p.startDate), value: true },
    { re: /\bgpa\b|grade point/i, get: (p) => p.gpa, value: true },
    { re: /graduation (year)|grad(uation)? year|class of/i, get: (p) => p.gradYear, value: true },
    { re: /graduation|expected grad/i, get: (p) => [p.gradMonth, p.gradYear].filter(Boolean).join(" "), value: true },
    // Not a high school: the profile's school is the user's college.
    { re: /school|university|college|institution/i, not: /high ?school|secondary school/i, get: (p) => p.school, value: true },
    { re: /\bdegree\b/i, get: (p) => p.degree, value: true },
    { re: /\bmajor\b|field of study|discipline|area of study/i, get: (p) => p.major, value: true },
    { re: /current (company|employer)|most recent (company|employer)/i, get: (p) => p.currentCompany, value: true },
    { re: /current (job )?title|current role|most recent title/i, get: (p) => p.currentTitle, value: true },
    // Not "Postal address".
    { re: /zip|postal ?code|post ?code|^\s*postal\s*\*?\s*$/i, get: (p) => p.zip, value: true },
    // A city search box that lists every town of that name ("Berkeley, MO, US" first; unknown sites and
    // SmartRecruiters): search with the state too, so the right one is picked. Not a city of birth.
    { re: /\bcity\b/i, not: /birth/i, get: (p, _label, f) => (OA.cityWithState && f?.kind === "combobox" && p.city && p.state ? `${p.city}, ${p.state}` : p.city), value: true },
    // Not "Please state why...".
    { re: /\bstate\b|province|region/i, not: /\bstate (why|your|the|any|how|whether|if|briefly|in detail|what|which)\b|birth/i, get: (p) => p.state, value: true },
    // Where the user lives, not their citizenship or birthplace (eligibility, left for the user).
    { re: /country/i, not: /citizen|nationality|birth|passport|issu(ed|ing)/i, get: (p) => p.country, value: true },
    { re: /street|address line|^address/i, get: (p) => p.address, value: true },
    // Where the user lives, not where they'd like to work ("Preferred office location").
    { re: /location|where (are you|do you) (located|live|based)|current(ly)? (located|based)/i, not: /prefer|desired|which (of (our|the|these) )?(office|location|site)|office location|work location|job location|open to|willing/i, get: (p) => [p.city, p.state].filter(Boolean).join(", "), value: true },
  ];

  // The profile's eligibility answers are about one country (Personal info's authCountry, the US when
  // not set). A question that names another country is left for the AI (which is told the same) or
  // the user. "US" is matched in capitals only: "Can you legally work for us?" names no country.
  const COUNTRIES = [
    [/^(united states( of america)?|u\.?s\.?a?\.?|america)$/i, { test: (s) => /\bU\.?S\.?A?\b|\bAmerica|\bAMERICA/.test(s) || /united states|\bu\.s\.(a\.?)?|\busa\b/i.test(s) }],
    [/^canada$/i, /\bcanad/i],
    [/^(united kingdom|u\.?k\.?|great britain|britain|england|scotland|wales)$/i, /united kingdom|\bu\.?k\.?\b|britain|england|scotland|wales/i],
    [/^(european union|eu|europe)$/i, /europe|european union|\beu\b/i],
    ...["ireland", "germany", "france", "netherlands", "belgium", "austria", "spain", "italy", "switzerland", "sweden", "denmark", "norway", "finland", "poland", "portugal", "greece", "czech", "romania", "ukraine", "turkey", "india", "pakistan", "bangladesh", "singapore", "malaysia", "indonesia", "vietnam", "thailand", "australia", "new zealand", "japan", "china", "hong kong", "korea", "taiwan", "israel", "saudi arabia", "mexico", "brazil", "argentina", "chile", "colombia", "philippines", "nigeria", "kenya", "egypt", "south africa"]
      .map((c) => [new RegExp(`^${c}$`, "i"), new RegExp(`\\b${c}\\b`, "i")]),
    [/^(uae|united arab emirates|dubai)$/i, /\buae\b|united arab emirates|dubai/i],
  ];
  // The profile's country as [name test, label test]. One not in the list is matched by its own name.
  const homeCountry = (p) => {
    const name = String(p?.authCountry || "").trim() || "United States";
    return COUNTRIES.find(([is]) => is.test(name)) || [null, new RegExp(`\\b${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "i")];
  };
  const foreignCountry = (label, p) => {
    const home = homeCountry(p);
    if (home[1].test(label)) return false;
    return COUNTRIES.some((c) => c !== home && c[1].test(label));
  };
  const flip = (yn) => (yn === "Yes" ? "No" : yn === "No" ? "Yes" : undefined);
  // The question itself, without a note after it: "Will you need TI to sponsor you? Answer 'no' if you
  // can renew employment authorization without TI sponsorship" asks the plain sponsorship question.
  const question = (label) => (label.includes("?") ? label.slice(0, label.indexOf("?") + 1) : label);

  function sponsorshipAnswer(p, label) {
    if (foreignCountry(label, p)) return undefined;
    // "Do you have authorization to work in the US? (e.g. US Citizen, Employer Sponsored Visa Holder)":
    // "sponsor" is only in the examples, so it's the authorization question.
    if (!/sponsor/i.test(question(label)) && AUTH_RE.test(question(label))) return authorizationAnswer(p, label);
    // "Can you work without sponsorship?" asks the opposite of "Do you need sponsorship?"
    if (/without|not (need|require)/i.test(question(label))) return flip(p.needsSponsorship);
    return p.needsSponsorship;
  }

  function authorizationAnswer(p, label) {
    if (foreignCountry(label, p)) return undefined;
    // "Will you require work authorization?" is a sponsorship question.
    if (/\b(require|need)\w*\b.{0,40}authori/i.test(question(label))) return p.needsSponsorship;
    return p.workAuthorized;
  }

  // Today's date, in the format the box shows (its placeholder, helper text, or label): a native date
  // box takes ISO; text boxes DD/MM/YYYY, YYYY-MM-DD, or else MM/DD/YYYY.
  // A signature block's own section ("Attestation", "Acknowledgement"), never "Certifications".
  const SIGN_SECTION_RE = /signature|e-?sign|attest\w*|acknowledg\w*|consent/i;
  // The date a signature is given: "Date signed", "Signature date", or a bare "Date" in a signature
  // block. It's part of the signature, so it follows auto-consent (left for the user when off).
  OA.isSignatureDate = (f) => {
    const label = f.label || "";
    if (!(f.inputType === "date" || /\bdate\b/i.test(label)) || /\b(birth|start|end|graduat|available|expir|issue)/i.test(label)) return false;
    if (SCHOOL_WORK_SECTION_RE.test(sectionOf(label)) || /certif|licen[cs]e/i.test(sectionOf(label))) return false;
    if (/signature date|date signed|date of (signature|signing)/i.test(label) || SIGN_SECTION_RE.test(sectionOf(label))) return true;
    return /^\s*date\s*\*?\s*$/i.test(label) && nextToSignature(f.el);
  };
  // A bare "Date" box whose row (up to two levels up) is a signature line.
  const nextToSignature = (el) => {
    for (let n = el?.parentElement, i = 0; n && i < 2; n = n.parentElement, i++) if (/signature|e-?sign/i.test(OA.text(n))) return true;
    return false;
  };
  OA.todayFor = (field, now = new Date()) => {
    const y = now.getFullYear();
    const m = String(now.getMonth() + 1).padStart(2, "0");
    const d = String(now.getDate()).padStart(2, "0");
    if (field?.inputType === "date") return `${y}-${m}-${d}`;
    const el = field?.el;
    let helper = "";
    try {
      helper = (el?.getAttribute?.("aria-describedby") || "").split(/\s+/).filter(Boolean).map((id) => OA.text(document.getElementById(id))).join(" ");
    } catch {}
    const hint = `${el?.placeholder || ""} ${helper} ${field?.label || ""}`;
    if (/\by{2,4}\s*[-/.]\s*mm\b/i.test(hint)) return `${y}-${m}-${d}`;
    if (/\bdd\s*[-/.]\s*mm\b/i.test(hint)) return `${d}/${m}/${y}`;
    return `${m}/${d}/${y}`;
  };

  // A rule's "leave this field empty on purpose" answer: not filled, and not sent to the AI either.
  OA.SKIP = Symbol("skip");

  const profileSkills = (p) => {
    const all = (p.skills || []).flatMap((g) => (typeof g === "string" ? [g] : g.items || [])).map((s) => String(s).trim()).filter(Boolean);
    return all.length ? [...new Set(all)] : undefined;
  };

  // Whether a profile rule handles this question at all (even when that profile value is empty):
  // such questions belong in the profile, not in Common questions.
  OA.ruleCovers = (field) => {
    const label = field.label || "";
    const name = field.name || "";
    if (RULES.some((r) => (r.re.test(label) && !r.not?.test(label)) || (!label && r.re.test(name)))) return true;
    return /^(name|org)$|linkedin|github|(portfolio|other|website).*url/i.test(name);
  };

  // A self-identification question: its answer is picked from its options, so they're read first.
  OA.isEeoField = (f) => RULES.some((r) => r.eeo && r.re.test(f?.label || "") && !r.not?.test(f?.label || ""));

  // A field about another person: a referrer, a reference, an emergency contact, a manager. The
  // profile's name, email, and phone are the user's own, so they never go here.
  const OTHER_PERSON_RE = new RegExp(
    String.raw`\b(referr(al|er)|references?( \d)?|recruiter|emergency|supervisor|manager|spouse|parent|guardian|relative)('s|s')?\s+(contact|(full |first |last )?name|e-?mail|phone|number)\b` +
      String.raw`|\b(name|e-?mail|phone|number|contact)\s+of\s+(your |the |a |an )?(referr|reference|recruiter|emergency|supervisor|manager|spouse|parent|guardian|relative)` +
      String.raw`|emergency contact|referred (you|by)|who referred`,
    "i"
  );

  const FOLLOW_UP_RE = /^\W*if\b/i;
  const ORG_PLACE_RE = /\b(company|employer|organi[sz]ation|school|institution|university|college|education(al)?|qualification)\b.{0,20}\b(city|state|province|region|country|address|zip|postal|location)\b/i;

  // A section about someone else ("References · Email", "Supervisor · Phone").
  // "Manager's details" is someone else's; a bare "Manager" is often the job title's.
  const OTHER_PERSON_SECTION_RE = /\b(emergency|references?|referr\w*|supervisor|guardian|next of kin|spouse|parent|recruiter|hiring manager|manager['\u2019]s)\b/i;

  OA.ruleValue = (field, profile) => {
    const label = field.label || "";
    const name = field.name || "";
    if (OTHER_PERSON_RE.test(label) || OTHER_PERSON_SECTION_RE.test(sectionOf(label))) return undefined;
    // A box that follows up one answer of the question before it ("If selected 'Other', please specify",
    // "If you have relatives employed here, provide their full name"): never a profile field.
    if ((field.kind === "text" || field.kind === "textarea") && FOLLOW_UP_RE.test(label)) return undefined;
    // An employer's or school's place ("Company City", "Education/Qualification Country") isn't the user's.
    if (ORG_PLACE_RE.test(label)) return undefined;
    // Long essay-style prompts should go to the AI, not keyword rules (except EEO/authorization).
    const longLabel = label.length > 160;
    // A long disclaimer that names several of race, gender, veteran status, disability... asks about
    // one of them, and the words don't say which: the options do ("I am not a protected veteran"),
    // else the AI reads it with the dropdown's options.
    if (longLabel && RULES.filter((r) => r.eeo && r.re.test(label)).length > 1) {
      const kind = eeoOptions(field) && kindFromOptions(field.options);
      return kind ? OA.eeoAnswer(kind, profile, field) || undefined : undefined;
    }
    for (const rule of RULES) {
      if (longLabel && !rule.eeo && !/sponsor|authori|18/.test(rule.re.source)) continue;
      if (rule.re.test(label) || (!label && rule.re.test(name))) {
        if (label && rule.not?.test(label)) return undefined; // looks like this rule's question, isn't
        // A Yes/No choice ("Do you have a LinkedIn profile?", "May we email you?") never takes a URL or an address.
        if (rule.value && OA.isYesNoChoice(field)) return undefined;
        // A school's or employer's name, email, or phone ("Employment history · Phone") isn't the user's.
        if (rule.person && SCHOOL_WORK_SECTION_RE.test(sectionOf(label))) return undefined;
        const v = rule.get(profile, label || name, field);
        if (v) return v;
        return undefined;
      }
    }
    // name-attribute fallbacks (Lever: name="name", "email", "phone", "org", "urls[LinkedIn]")
    if (/^name$/i.test(name)) return [profile.firstName, profile.lastName].filter(Boolean).join(" ");
    if (/^org$/i.test(name)) return profile.currentCompany || profile.school;
    if (/linkedin/i.test(name)) return profile.linkedin;
    if (/github/i.test(name)) return profile.github;
    if (/portfolio|other|website/i.test(name) && /url/i.test(name)) return profile.website;
    return undefined;
  };

  // Consent / legal attestations are never filled unless the user opts in (settings.autoConsent).
  OA.CONSENT_RE = /\b(i agree|agree to|i accept|accept the|acknowledg(e[sd]?|e?ments?)|consent|terms (and|&) conditions|privacy (policy|notice)|data (processing|protection)|gdpr|certify|attest|i confirm|confirm that|hereby|i understand|i declare|i (hereby )?authori[sz]e|i have read|i('|’)ve read|by (checking|clicking|submitting|signing)|electronic signature|signature|e-?sign)\b/i;
  const AGREE_OPTION_RE = /\b(agree|accept|acknowledg(e[sd]?|e?ments?)|consent|certify|confirm|understand)\b/i;
  // A field counts as consent only when the field itself is the agreement: a checkbox, a signature
  // box, or a choice whose options agree / say Yes. An EEO dropdown whose disclaimer happens to
  // mention "consent" is still a normal question.
  OA.isConsentField = (f) => {
    if (OA.isSignatureDate(f)) return true; // signed along with the signature: same rule
    if (!OA.CONSENT_RE.test(f.label || "")) return false;
    if (f.kind === "checkbox" || f.kind === "text" || f.kind === "textarea") return true;
    const opts = f.options || [];
    if (!opts.length) return true;
    return opts.some((o) => AGREE_OPTION_RE.test(o)) || opts.every((o) => /^(yes|no)\b/i.test(o.trim()));
  };

  // What "agree" is for a consent field, used only when the user turned on auto-consent: a checkbox is
  // ticked (in a group, only the options that agree), a choice takes its agreeing option (else Yes), a
  // signature box takes the user's name (initials when it asks for them). undefined: nothing to put in
  // (a date, a free-text box that isn't a signature), left for the user. Never sent to the AI, which
  // doesn't agree to anything on the user's behalf.
  const DISAGREE_RE = /\b(not|don'?t|do not|disagree|decline|refuse|no)\b/i;
  const agrees = (o) => AGREE_OPTION_RE.test(o) && !DISAGREE_RE.test(o);
  OA.consentAnswer = (f, profile = {}) => {
    const name = [profile.firstName, profile.lastName].filter(Boolean).join(" ");
    if (f.kind === "checkbox") {
      if (f.single) return "Yes";
      const opts = (f.options || []).filter(agrees);
      return opts.length ? opts : undefined;
    }
    if (f.kind === "text" || f.kind === "textarea") {
      if (f.inputType === "date" || /\bdate\b/i.test(f.label || "")) return OA.todayFor(f); // the date it's signed: today
      if (/initials/i.test(f.label || "")) return [profile.firstName, profile.lastName].filter(Boolean).map((w) => w[0].toUpperCase()).join("") || undefined;
      return /signature|e-?sign|sign (here|below)|full (legal )?name|legal name|type your (full )?name/i.test(f.label || "") ? name || undefined : undefined;
    }
    const opts = f.options || [];
    return opts.find(agrees) || opts.find((o) => /^yes\b/i.test(o.trim())) || undefined;
  };

  OA.HONEYPOT_RE = /honey.?pot/i;
  // A sign-up for marketing (emails, newsletters, job alerts, a talent community): never ticked, even
  // with auto-consent on, which is for the agreements an application requires.
  OA.isOptInField = (f) =>
    f.kind === "checkbox" && /\b(marketing|newsletters?|promotional|job alerts?|talent (community|network)|receive (emails|updates|communications|news))\b/i.test(f.label || "");
  OA.isResumeField = (f) => /resume|cv\b|curriculum/i.test(f.label + " " + f.name) && !/cover/i.test(f.label + " " + f.name);
  OA.isCoverLetterField = (f) => /cover.?letter/i.test(f.label + " " + f.name);
  // Upload fields that want some other document. A lone file field only gets the resume when it isn't one of these.
  OA.isOtherDocField = (f) =>
    /transcript|portfolio|writing sample|work sample|sample of|certificat|reference|recommendation|letter|photo|headshot|passport|visa|\bid\b|identification|diploma|license|licence|additional|supporting|other (doc|file)/i.test(
      f.label + " " + (f.name || "")
    );

  // ---------------- UI helpers ----------------

  OA.mark = (el, status) => {
    if (!el) return;
    // A choice outlines its whole question (the fieldset of options), not just its first option's row.
    const choice = el.type === "radio" || el.type === "checkbox";
    const target = el.type === "file" ? el.closest("div") || el : choice ? choiceGroup(el, el.type) || el.closest("fieldset, [role='radiogroup'], div") || el : el;
    target.classList.remove("oa-filled", "oa-ai", "oa-missing");
    if (status) target.classList.add("oa-" + status);
  };

  // ---------------- Confirmation ----------------

  // What sites say once an application went through. Read from the whole page: a thank-you modal or
  // toast is often added at the end of <body>, past the first few thousand characters.
  OA.THANKS_RE = /thank(s| you) for (applying|your application|submitting)|application (has been |was )?(successfully )?(submitted|received|sent)|(we('|’)ve|we have) (successfully )?received your application|successfully (submitted|applied)|your application is (in|complete)/i;
  // Unknown sites word it in more ways. Kept apart so the four supported sites keep THANKS_RE as is;
  // "Thanks for your interest" counts only with a received / submitted after it (postings say it too).
  OA.GENERIC_THANKS_RE = new RegExp(
    OA.THANKS_RE.source + "|" +
      /application has been received|we('ve| have) received your application|you('ve| have) successfully applied|thank(s| you) for your interest\b.{0,120}\b(received|submitted)|your application (has been|was) (sent|submitted|received)/.source,
    "i"
  );
  OA.pageText = () => (document.body?.innerText || "").slice(0, 60000);
  OA.saysThanks = (re = OA.THANKS_RE) => re.test(OA.pageText());
  // A thank-you in a pop-up over the form (Workday can show "Application Submitted" / "Congratulations"
  // in a dialog with the review page still behind it, Submit button and all).
  OA.dialogSaysThanks = () =>
    [...document.querySelectorAll("[role='dialog'], [role='alertdialog'], [aria-modal='true'], [data-automation-id*='popup' i], [data-automation-id*='dialog' i], [data-automation-id*='congrat' i]")].some(
      (d) => OA.isVisible(d) && (OA.THANKS_RE.test(OA.text(d)) || /\bcongratulations\b/i.test(OA.text(d)))
    );

  OA.registerAdapter = (a) => OA.adapters.push(a);
  // The review gate for unknown sites: Autopilot may press Submit only where an adapter was written for the site.
  // Never on unknown sites, nor on sites whose forms are still handled the generic way (generic: true).
  // Autopilot's own click on Next or Submit: after the wait, only if the run is still going (the user
  // may have pressed Pause meanwhile) and this page is still the queued job's. Returns whether it
  // clicked. click: true tells the run a page this click loads (the next step, a thank-you page) is the job's.
  OA.clickInRun = async (btn, wait = 0) => {
    await OA.sleep(wait);
    if (!(await OA.send("queueRun", { click: true }).catch(() => false))) return false;
    btn.click();
    return true;
  };
  // Answers written by Chrome's built-in model (no API key) are weaker, so a queue run never submits a
  // job that has them: it stops for the user like a missing field. Kept in the tab's sessionStorage per
  // job, since a multi-step form submits on a later step (sometimes after a page load).
  OA.LOCAL_AI_REVIEW = "Check the AI answers: made without an API key";
  const localAIKey = (job) => "oa-local-ai:" + String(job?.title || "").trim().toLowerCase() + "|" + String(job?.company || "").trim().toLowerCase();
  OA.markLocalAI = (job) => {
    try {
      sessionStorage.setItem(localAIKey(job), "1");
    } catch {}
  };
  OA.usedLocalAI = (job) => {
    try {
      return sessionStorage.getItem(localAIKey(job)) === "1";
    } catch {
      return false;
    }
  };

  // Automatic tailoring has two switches: "Tailor in Autopilot" (autoTailor) for a queue run, and
  // "Tailor when I autofill" (tailorOnFill) for the side panel's Autofill, Apply, and the shortcut.
  OA.tailorSwitch = (settings, inRun) => !!(inRun ? settings?.autoTailor : settings?.tailorOnFill);
  OA.mayAutoSubmit = (adapterName, settings) => !!settings?.autoSubmit && adapterName !== "generic" && !OA.adapters.find((a) => a.name === adapterName)?.generic;
  OA.pickAdapter = () => OA.adapters.find((a) => a.name !== "generic" && a.detect(location)) || OA.adapters.find((a) => a.name === "generic");
})();
