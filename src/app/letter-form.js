// The cover letter options form, shown before a letter is written. Shared by the dashboard's job
// page and the side panel (plain DOM, styled by letter-form.css). The template list comes from
// letter-templates.js, so both places always show the same choices.
//
// letterForm({ profile, saved, onWrite }) returns the form element. saved: settings.letter.
// onWrite(options) runs when Write is pressed and resolves when the letter is done.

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

// One row of mutually exclusive choices, as radio buttons styled like a segmented control.
function segmented(name, entries, value, onChange) {
  return el("div", { class: "lf-seg", role: "radiogroup" },
    entries.map(([id, label]) => {
      const input = el("input", { type: "radio", name, value: id, id: `${name}-${id}`, checked: id === value, onchange: () => onChange(id) });
      return el("label", { for: `${name}-${id}` }, input, el("span", {}, label));
    })
  );
}

export function letterForm({ profile = {}, saved = {}, onWrite }) {
  const n = ++uid;
  const o = letterOptions(saved);
  const state = { ...o, focus: [], mention: "" };
  const values = {
    email: profile.email, phone: profile.phone, location: [profile.city, profile.state].filter(Boolean).join(", "),
    linkedin: profile.linkedin, github: profile.github, website: profile.website,
  };

  const blurb = el("p", { class: "lf-blurb" });
  const lengthWrap = el("div");
  const renderLength = () => lengthWrap.replaceChildren(segmented(`lf-len-${n}`, Object.entries(LENGTHS).map(([id, l]) => [id, l.label]), state.length, (v) => { state.length = v; }));
  const cards = TEMPLATES.map((t) => {
    const b = el("button", { type: "button", class: "lf-card", "aria-pressed": String(t.id === state.template), title: t.blurb, onclick: () => pick(t.id) }, templateThumb(t), el("span", { class: "lf-card-name" }, t.name));
    b.dataset.id = t.id;
    return b;
  });
  function pick(id) {
    state.template = id;
    state.length = templateOf(id).content.length;
    for (const c of cards) c.setAttribute("aria-pressed", String(c.dataset.id === id));
    blurb.textContent = templateOf(id).blurb + ".";
    renderLength();
  }
  blurb.textContent = templateOf(state.template).blurb + ".";
  renderLength();

  const header = el("div", { class: "lf-checks" },
    HEADER_ITEMS.map(([k, label]) => {
      const has = !!String(values[k] || "").trim();
      const input = el("input", { type: "checkbox", id: `lf-hd-${n}-${k}`, checked: has && state.header[k], disabled: !has, onchange: (e) => { state.header[k] = e.target.checked; } });
      return el("label", { for: `lf-hd-${n}-${k}`, class: has ? "" : "lf-off", title: has ? "" : "Not in your profile yet" }, input, label);
    })
  );

  const choices = focusChoices(profile);
  const groups = [...new Set(choices.map((c) => c.kind))];
  const focus = choices.length
    ? el("fieldset", { class: "lf-field" }, el("legend", {}, "Focus on ", el("span", { class: "lf-hint" }, "optional")),
        groups.map((g) => el("div", { class: "lf-group" },
          el("span", { class: "lf-group-name" }, g),
          el("div", { class: "lf-chips" }, choices.filter((c) => c.kind === g).map((c, i) => {
            const id = `lf-fo-${n}-${g}-${i}`;
            const input = el("input", { type: "checkbox", id, onchange: (e) => {
              state.focus = e.target.checked ? [...state.focus, c.label] : state.focus.filter((x) => x !== c.label);
            } });
            return el("label", { for: id, class: "lf-chip" }, input, el("span", {}, c.label));
          }))
        ))
      )
    : null;

  const mention = el("textarea", { id: `lf-mention-${n}`, rows: 2, maxLength: 300, placeholder: "Something true to work in, like a referral or why this team" });
  mention.addEventListener("input", () => { state.mention = mention.value; });

  const write = el("button", { type: "submit", class: "btn primary lf-write" }, "Write cover letter");
  const status = el("p", { class: "lf-status", role: "status" });
  const form = el("form", { class: "lf" },
    el("fieldset", { class: "lf-field" }, el("legend", {}, "Template"), el("div", { class: "lf-cards" }, cards), blurb),
    el("fieldset", { class: "lf-field" }, el("legend", {}, "Show in the header"), header),
    el("div", { class: "lf-row" },
      el("fieldset", { class: "lf-field" }, el("legend", {}, "Length"), lengthWrap),
      el("fieldset", { class: "lf-field" }, el("legend", {}, "Tone"), segmented(`lf-tone-${n}`, Object.entries(TONES).map(([id, t]) => [id, t.label]), state.tone, (v) => { state.tone = v; }))
    ),
    focus,
    el("div", { class: "lf-field" }, el("label", { for: `lf-mention-${n}`, class: "lf-legend" }, "Anything to mention? ", el("span", { class: "lf-hint" }, "optional")), mention),
    write,
    status
  );
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (write.disabled) return;
    write.disabled = true;
    const label = write.textContent;
    write.textContent = "Writing…";
    status.textContent = "";
    try {
      await onWrite(letterOptions(state, { focus: state.focus, mention: state.mention }));
    } catch (err) {
      status.textContent = err?.message || String(err);
    } finally {
      write.disabled = false;
      write.textContent = label;
    }
  });
  return form;
}
