// The cover letter pop-up, shown before a letter is written: a modal <dialog> with three steps and
// Back / Next. Shared by the dashboard's job page and the side panel (plain DOM, styled by
// letter-form.css). The template list comes from letter-templates.js, so both places always show
// the same choices.

import { TEMPLATES, HEADER_ITEMS, LENGTHS, TONES, letterOptions, focusChoices, templateOf } from "../lib/letter-templates.js";

let uid = 0;

function el(tag, props = {}, ...children) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v == null || v === false) continue;
    if (k === "class") e.className = v;
    else if (k.startsWith("on")) e.addEventListener(k.slice(2), v);
    else if (k in e && typeof v !== "string") e[k] = v;
    else e.setAttribute(k, v === true ? "" : v);
  }
  for (const c of children.flat()) if (c != null && c !== false) e.append(c.nodeType ? c : document.createTextNode(String(c)));
  return e;
}

// A tiny drawn page that shows a template's look: header, then its body shape.
export function templateThumb(t) {
  const look = t.look.header;
  const page = el("div", { class: `lf-thumb lf-h-${look}`, "aria-hidden": "true" });
  const bar = (w, cls = "") => el("i", { class: "lf-bar " + cls, style: `width:${w}%` });
  const head = el("div", { class: "lf-head" });
  if (look === "split") head.append(el("div", { class: "lf-split" }, bar(46, "lf-name"), el("div", { class: "lf-stack" }, bar(100, "lf-faint"), bar(100, "lf-faint"))));
  else if (look === "centered") head.append(bar(54, "lf-name lf-center"), bar(70, "lf-faint lf-center"));
  else if (look === "minimal") head.append(bar(36, "lf-name lf-small"), bar(60, "lf-faint"));
  else if (look === "left") head.append(bar(58, "lf-name"), bar(26, "lf-faint"));
  if (look !== "minimal" && look !== "sidebar" && t.look.rule !== false) head.append(el("i", { class: "lf-rule" }));
  if (t.look.leading > 1.4) page.classList.add("lf-roomy");
  const body = el("div", { class: "lf-body" });
  const para = (n) => { for (let i = 0; i < n; i++) body.append(bar(i === n - 1 ? 62 : 100)); body.append(el("i", { class: "lf-gap" })); };
  const c = t.content;
  para(c.length === "short" ? 2 : 3);
  if (c.rows) {
    const grid = el("div", { class: "lf-table" });
    for (let i = 0; i < 4; i++) grid.append(bar(100, i === 0 ? "lf-strong" : ""), bar(100, i === 0 ? "lf-strong" : ""));
    body.append(grid, el("i", { class: "lf-gap" }));
  } else if (c.projects) {
    for (let i = 0; i < 2; i++) body.append(bar(40, "lf-strong"), bar(34, "lf-faint"), bar(100), bar(70), el("i", { class: "lf-gap" }));
  } else if (c.bullets && c.bullets[0] > 0) {
    for (let i = 0; i < 4; i++) body.append(el("div", { class: "lf-bullet" }, el("b"), bar(i % 2 ? 70 : 88)));
    body.append(el("i", { class: "lf-gap" }));
  } else if (c.leadIns) {
    for (let i = 0; i < 2; i++) { body.append(el("div", { class: "lf-lead" }, bar(24, "lf-strong"), bar(70))); para(1); }
  } else if (c.length !== "short") para(c.bullets ? 2 : 3);
  if (c.bullets && c.bullets[0] === 0) body.append(el("div", { class: "lf-bullet" }, el("b"), bar(72)), el("div", { class: "lf-bullet" }, el("b"), bar(60)), el("i", { class: "lf-gap" }));
  para(2);
  if (look === "sidebar") {
    const side = el("div", { class: "lf-side" }, bar(80, "lf-name"), el("i", { class: "lf-gap" }), bar(90, "lf-faint"), bar(70, "lf-faint"), bar(80, "lf-faint"), el("i", { class: "lf-gap" }), bar(60, "lf-faint"), bar(75, "lf-faint"));
    page.append(side, body);
  } else page.append(head, body);
  if (t.look.font === "times") page.classList.add("lf-serif");
  return page;
}

// Mutually exclusive choices as radio buttons, styled as a row of equal-width tiles. Each entry is
// [id, label, hint].
function choiceRow(name, entries, value, onChange) {
  return el("div", { class: "lf-tiles", role: "radiogroup" },
    entries.map(([id, label, hint]) => {
      const input = el("input", { type: "radio", name, value: id, id: `${name}-${id}`, checked: id === value, onchange: () => onChange(id) });
      return el("label", { for: `${name}-${id}`, class: "lf-tile" }, input, el("span", { class: "lf-tile-body" }, el("strong", {}, label), hint ? el("small", {}, hint) : null));
    })
  );
}

const STEPS = ["Template", "Look and tone", "What to say"];

// Opens the cover letter pop-up: three steps (template, look and tone, what to say), then Write.
// saved: settings.letter. onWrite(options) runs on Write; the pop-up closes once it resolves, and
// shows the error and stays open if it throws.
export function openLetterDialog({ profile = {}, saved = {}, onWrite }) {
  // One at a time: a second click while it's open (or while it's writing) brings back the same one.
  const openOne = document.querySelector(".lf-dialog");
  if (openOne) return openOne;
  const n = ++uid;
  const state = { ...letterOptions(saved), focus: [], mention: "" };
  const values = {
    email: profile.email, phone: profile.phone, location: [profile.city, profile.state].filter(Boolean).join(", "),
    linkedin: profile.linkedin, github: profile.github, website: profile.website,
  };
  let step = 0;
  let busy = false;

  // Step 1: template cards, and the picked one's description.
  const blurb = el("p", { class: "lf-blurb" });
  const cards = TEMPLATES.map((t) => {
    const b = el("button", { type: "button", class: "lf-card", "aria-pressed": String(t.id === state.template), onclick: () => pick(t.id) }, templateThumb(t), el("span", { class: "lf-card-name" }, t.name));
    b.dataset.id = t.id;
    return b;
  });
  const lengthWrap = el("div");
  const renderLength = () => lengthWrap.replaceChildren(choiceRow(`lf-len-${n}`, Object.entries(LENGTHS).map(([id, l]) => [id, l.label, `${l.words} words`]), state.length, (v) => { state.length = v; }));
  function pick(id) {
    state.template = id;
    state.length = templateOf(id).content.length;
    for (const c of cards) c.setAttribute("aria-pressed", String(c.dataset.id === id));
    blurb.replaceChildren(el("strong", {}, templateOf(id).name), ". ", templateOf(id).blurb + ".");
    renderLength();
  }
  pick(state.template);

  // Step 2: header items, length, tone.
  const header = el("div", { class: "lf-toggles" },
    HEADER_ITEMS.map(([k, label]) => {
      const has = !!String(values[k] || "").trim();
      const id = `lf-hd-${n}-${k}`;
      const input = el("input", { type: "checkbox", id, checked: has && state.header[k], disabled: !has, onchange: (e) => { state.header[k] = e.target.checked; } });
      return el("label", { for: id, class: "lf-toggle" + (has ? "" : " lf-off"), title: has ? "" : "Add it to your profile to show it" }, input, el("span", {}, label));
    })
  );
  const tone = choiceRow(`lf-tone-${n}`, Object.entries(TONES).map(([id, t]) => [id, t.label, `Signs "${t.signOff}"`]), state.tone, (v) => { state.tone = v; });

  // Step 3: focus and mention.
  const choices = focusChoices(profile);
  const groups = [...new Set(choices.map((c) => c.kind))];
  const focus = choices.length
    ? el("section", { class: "lf-section" }, el("h3", {}, "Focus on ", el("span", { class: "lf-hint" }, "optional")),
        el("p", { class: "lf-sub" }, "Pick what the letter should be about. Leave it empty to let it choose."),
        groups.map((g) => el("div", { class: "lf-group" },
          el("span", { class: "lf-group-name" }, g),
          el("div", { class: "lf-chips" }, choices.filter((c) => c.kind === g).map((c, i) => {
            const id = `lf-fo-${n}-${g}-${i}`;
            const input = el("input", { type: "checkbox", id, onchange: (e) => {
              state.focus = e.target.checked ? [...state.focus, c.label] : state.focus.filter((x) => x !== c.label);
            } });
            return el("label", { for: id, class: "lf-chip", title: c.label }, input, el("span", {}, c.label));
          }))
        ))
      )
    : null;
  const mention = el("textarea", { id: `lf-mention-${n}`, rows: 3, maxLength: 300, placeholder: "Something true to work in, like a referral or why this team" });
  mention.addEventListener("input", () => { state.mention = mention.value; });
  const summary = el("p", { class: "lf-summary" });

  const panes = [
    el("div", { class: "lf-pane" }, el("div", { class: "lf-cards" }, cards), blurb),
    el("div", { class: "lf-pane" },
      el("section", { class: "lf-section" }, el("h3", {}, "Show in the header"), header),
      el("section", { class: "lf-section" }, el("h3", {}, "Length"), lengthWrap),
      el("section", { class: "lf-section" }, el("h3", {}, "Tone"), tone)
    ),
    el("div", { class: "lf-pane" },
      focus,
      el("section", { class: "lf-section" }, el("label", { for: `lf-mention-${n}`, class: "lf-h3" }, "Anything to mention? ", el("span", { class: "lf-hint" }, "optional")), mention),
      summary
    ),
  ];

  const title = el("h2", { class: "lf-title", id: `lf-title-${n}` }, "Cover letter");
  const stepLabel = el("p", { class: "lf-step" });
  const dots = el("div", { class: "lf-dots", "aria-hidden": "true" }, STEPS.map(() => el("i")));
  const close = el("button", { type: "button", class: "lf-close", "aria-label": "Close", onclick: () => !busy && dialog.close() }, "×");
  const back = el("button", { type: "button", class: "btn lf-back", onclick: () => go(step - 1) }, "Back");
  const next = el("button", { type: "submit", class: "btn primary lf-next" });
  const status = el("p", { class: "lf-status", role: "status" });
  const body = el("div", { class: "lf-body-scroll" }, panes);
  const form = el("form", { class: "lf", method: "dialog" },
    el("header", { class: "lf-top" }, el("div", {}, title, stepLabel), close),
    body,
    el("footer", { class: "lf-foot" }, status, el("div", { class: "lf-foot-row" }, dots, el("div", { class: "lf-actions" }, back, next)))
  );
  const dialog = el("dialog", { class: "lf-dialog", "aria-labelledby": `lf-title-${n}` }, form);

  function go(i) {
    step = Math.max(0, Math.min(STEPS.length - 1, i));
    panes.forEach((p, j) => { p.hidden = j !== step; });
    [...dots.children].forEach((d, j) => d.classList.toggle("on", j <= step));
    stepLabel.textContent = `Step ${step + 1} of ${STEPS.length} · ${STEPS[step]}`;
    back.hidden = step === 0;
    next.textContent = step === STEPS.length - 1 ? "Write cover letter" : "Next";
    status.textContent = "";
    if (step === STEPS.length - 1) summary.textContent = `${templateOf(state.template).name} · ${LENGTHS[state.length].label} · ${TONES[state.tone].label}`;
    body.scrollTop = 0;
  }

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (busy) return;
    if (step < STEPS.length - 1) return go(step + 1);
    busy = true;
    next.disabled = back.disabled = close.disabled = true;
    next.textContent = "Writing…";
    status.textContent = "";
    try {
      await onWrite(letterOptions(state, { focus: state.focus, mention: state.mention }));
      dialog.close();
    } catch (err) {
      status.textContent = err?.message || String(err);
    } finally {
      busy = false;
      next.disabled = back.disabled = close.disabled = false;
      next.textContent = "Write cover letter";
    }
  });
  dialog.addEventListener("cancel", (e) => { if (busy) e.preventDefault(); });
  dialog.addEventListener("click", (e) => { if (e.target === dialog && !busy) dialog.close(); });
  dialog.addEventListener("close", () => dialog.remove());

  go(0);
  document.body.append(dialog);
  dialog.showModal();
  return dialog;
}
