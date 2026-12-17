// The resume editor: a pop-up with the resume as blocks on the left (sections, entries, bullets)
// and its PDF on the right, drawn again 500 ms after the last edit. A profile's resume saves to the
// profile as you type (facts to the shared history, wording to the profile; profileFnFor in
// blocks.js). Nothing here touches the page or chrome until openEditor runs, so node tests can
// import latestOnly.

import { h, send, toast } from "../ui.js";
import { getProfile, updateProfile } from "../../lib/storage.js";
import { resumeDoc } from "../../lib/resume-doc.js";
import { RESUME_TEMPLATES, resumeTemplate } from "../../lib/resume-templates.js";
import { renderResume, loadBundledFonts } from "../../lib/pdf.js";
import { safeHref } from "../../lib/marks.js";
import { profileFnFor, sectionKeys } from "./blocks.js";
import { richLine } from "./rich-line.js";

/**
 * Keeps only the newest of overlapping async results: take(promise) resolves { ok: true, value }
 * when no newer promise was taken meanwhile, else { ok: false }.
 */
export function latestOnly() {
  let seq = 0;
  return (promise) => {
    const mine = ++seq;
    return Promise.resolve(promise).then(
      (value) => (mine === seq ? { ok: true, value } : { ok: false }),
      (error) => {
        if (mine !== seq) return { ok: false };
        throw error;
      }
    );
  };
}

const FONT_NAMES = { cmu: "CMU Serif", times: "Times", helvetica: "Helvetica", courier: "Courier" };
const SIZES = [null, 9, 9.5, 10, 10.5, 11, 11.5, 12];
const FIELDS = {
  experience: [["title", "Title"], ["company", "Company"], ["location", "Location"], ["start", "Start"], ["end", "End"]],
  education: [["school", "School"], ["degree", "Degree"], ["major", "Major"], ["start", "Start"], ["end", "End"], ["gpa", "GPA"]],
  projects: [["name", "Name"], ["tech", "Tools"], ["start", "Start"], ["end", "End"]],
};
const KIND_WORD = { experience: "job", education: "school", projects: "project" };
const RESUME_KEYS = ["education", "experience", "projects", "other", "summary", "sectionOrder", "hiddenSections", "template", "resumeFont", "resumeSize"];
const TEXT_EDITS = new Set(["field", "bullet", "summary"]);

const fontsReady = () =>
  loadBundledFonts((p) => fetch(chrome.runtime.getURL(p)).then((r) => r.arrayBuffer()).then((b) => new Uint8Array(b)));
const snapshot = (view) => structuredClone(Object.fromEntries(RESUME_KEYS.map((k) => [k, view[k] ?? null])));
const hasEntries = (v) => ["education", "experience", "projects", "other"].some((k) => v[k]?.length);
const entryName = (kind, e) =>
  (kind === "experience" ? [e.title, e.company] : kind === "education" ? [e.school, e.degree] : [e.name]).filter(Boolean).join(", ") || `New ${KIND_WORD[kind] || "entry"}`;

/** Opens the editor for a profile's resume. Resolves when it's closed. */
export async function openEditor({ kind = "profile", profileId, fullWindow = false } = {}) {
  if (kind !== "profile") throw new Error("Unknown editor: " + kind);
  let view = await getProfile({ profileId });
  profileId = view.profileId || profileId;

  // ---------- Saving ----------
  // Text edits wait 400 ms (one write per pause, not per key); any other edit sends them first.
  // Writes go one at a time, each on the latest profile in storage.
  let chain = Promise.resolve();
  const pending = new Map();
  let flushTimer = null;
  const write = (fn) => {
    chain = chain.then(() => updateProfile(fn, { profileId })).catch((e) => {
      toast(e.message || "Couldn't save that change.", "error");
      return null;
    });
    return chain;
  };
  const flush = () => {
    clearTimeout(flushTimer);
    if (!pending.size) return chain;
    const edits = [...pending.values()];
    pending.clear();
    return write((v) => {
      for (const e of edits) profileFnFor(e)(v);
      return v;
    });
  };

  // ---------- Undo ----------
  const undo = [];
  const redo = [];
  let lastKey = "";
  let lastAt = 0;
  const remember = (key) => {
    const now = Date.now();
    // Typing in one box is one undo step until a pause of a second or more.
    if (key && key === lastKey && now - lastAt < 1000) {
      lastAt = now;
      return;
    }
    lastKey = key;
    lastAt = now;
    undo.push(snapshot(view));
    if (undo.length > 100) undo.shift();
    redo.length = 0;
  };
  const restore = async (from, to) => {
    if (!from.length) return;
    await flush();
    to.push(snapshot(view));
    const snap = from.pop();
    lastKey = "";
    const saved = await write((v) => Object.assign(v, structuredClone(snap)));
    if (saved) view = saved;
    drawAll();
  };

  /** One change: shown at once, saved (text after a pause), preview redrawn. */
  async function edit(e) {
    const text = TEXT_EDITS.has(e.type);
    remember(text ? `${e.type}:${e.entryId || ""}:${e.field ?? e.index ?? ""}` : "");
    view = profileFnFor(e)(structuredClone(view));
    if (text) {
      pending.set(`${e.type}:${e.entryId || ""}:${e.field ?? e.index ?? ""}`, e);
      clearTimeout(flushTimer);
      flushTimer = setTimeout(flush, 400);
      schedulePreview();
      return;
    }
    await flush();
    const saved = await write(profileFnFor(e));
    // A new entry gets its id from storage; the blocks are drawn again from what was saved.
    if (saved) view = saved;
    drawAll();
  }

  // ---------- Preview ----------
  const take = latestOnly();
  let previewTimer = null;
  let shownUrl = null;
  const schedulePreview = () => {
    clearTimeout(previewTimer);
    previewTimer = setTimeout(drawPreview, 500);
  };
  const template = () => resumeTemplate(view.template || "modern");
  const fontOf = () => {
    const { look } = template();
    return view.resumeFont && look.fonts.includes(view.resumeFont) ? view.resumeFont : look.font;
  };
  async function drawPreview() {
    const t = template();
    const font = fontOf();
    const size = view.resumeSize ?? null;
    const doc = resumeDoc(view);
    const job = (async () => {
      if (font === "cmu") await fontsReady();
      return renderResume(doc, { template: t.id, font, size, fit: size == null, title: "Resume" });
    })();
    let res;
    try {
      res = await take(job);
    } catch (e) {
      chip.replaceChildren(h("span", { class: "ed-chip bad" }, "Preview failed: " + e.message));
      return;
    }
    if (!res.ok || !dialog.isConnected) return;
    const out = res.value;
    const url = URL.createObjectURL(new Blob([out.bytes], { type: "application/pdf" }));
    const next = h("iframe", { class: "ed-pdf ed-loading", title: "Resume preview" });
    next.addEventListener("load", () => {
      if (!next.isConnected) return URL.revokeObjectURL(url);
      for (const old of frameBox.querySelectorAll("iframe")) if (old !== next) old.remove();
      next.classList.remove("ed-loading");
      if (shownUrl) URL.revokeObjectURL(shownUrl);
      shownUrl = url;
    });
    next.src = url + "#toolbar=0&navpanes=0&view=FitH";
    frameBox.append(next);
    drawChip(out);
  }
  function drawChip(out) {
    const one = out.pages === 1;
    const fit = view.resumeSize != null && !one && h("button", { class: "btn small", onclick: () => edit({ type: "size", value: null }) }, "Fit to one page");
    const note = !one && view.resumeSize == null && h("span", { class: "muted small" }, "Too long for one page even at the smallest size. Hide a section or trim bullets.");
    chip.replaceChildren(h("span", { class: "ed-chip " + (one ? "good" : "warn") }, one ? "1 page" : `${out.pages} pages`), h("span", { class: "muted small" }, `${out.size} pt`), fit, note);
  }

  // ---------- The blocks ----------
  function lineFor(value, onChange, extra = {}) {
    return richLine({ value, onChange, ...extra });
  }

  function entryBlock(kind, e, i, list) {
    const fields = FIELDS[kind] || [];
    const box = h("div", { class: "ed-entry" });
    const head = h(
      "div",
      { class: "ed-entry-head" },
      h("strong", {}, entryName(kind, e)),
      h(
        "span",
        { class: "ed-tools" },
        h("button", { class: "icon-btn", title: "Move up", "aria-label": "Move up", disabled: i === 0, onclick: () => edit({ type: "moveEntry", entryId: e.id, dir: -1 }) }, "↑"),
        h("button", { class: "icon-btn", title: "Move down", "aria-label": "Move down", disabled: i === list.length - 1, onclick: () => edit({ type: "moveEntry", entryId: e.id, dir: 1 }) }, "↓"),
        h("button", { class: "icon-btn", title: "Take off this resume", "aria-label": "Take off this resume", onclick: () => edit({ type: "removeEntry", entryId: e.id }) }, "×")
      )
    );
    const grid = h(
      "div",
      { class: "ed-fields" },
      fields.map(([f, label]) =>
        h(
          "label",
          { class: "ed-field" + (f === "start" || f === "end" || f === "gpa" ? " short" : "") },
          h("span", {}, label),
          h("input", { type: "text", value: e[f] || "", oninput: (ev) => edit({ type: "field", entryId: e.id, field: f, value: ev.target.value }) })
        )
      )
    );
    const bullets = h("ul", { class: "ed-bullets" });
    const list2 = kind === "other" ? e.items || [] : e.bullets || [];
    list2.forEach((b, k) => {
      const line = lineFor(b, (v) => edit({ type: "bullet", entryId: e.id, index: k, value: v }), {
        label: `Bullet ${k + 1}`,
        onEnter: () => edit({ type: "addBullet", entryId: e.id, index: k + 1 }).then(() => focusBullet(e.id, k + 1)),
        onRemove: () => edit({ type: "removeBullet", entryId: e.id, index: k }).then(() => focusBullet(e.id, k - 1)),
      });
      line.dataset.entry = e.id;
      line.dataset.index = k;
      bullets.append(
        h("li", {}, line, h("button", { class: "icon-btn ed-x", title: "Delete bullet", "aria-label": "Delete bullet", onclick: () => edit({ type: "removeBullet", entryId: e.id, index: k }) }, "×"))
      );
    });
    const add = h("button", { class: "btn small ghost", onclick: () => edit({ type: "addBullet", entryId: e.id, index: list2.length }).then(() => focusBullet(e.id, list2.length)) }, "+ bullet");
    box.append(head, kind === "other" ? null : grid, bullets, add);
    return box;
  }

  function focusBullet(entryId, index) {
    const line = blocks.querySelector(`.ed-rich[data-entry="${CSS.escape(String(entryId))}"][data-index="${Math.max(0, index)}"]`);
    line?.focus();
  }

  function addEntryMenu(kind) {
    const onThis = new Set((view[kind] || []).map((e) => e.id));
    const others = (view.cv?.[kind] || []).filter((e) => e.id && !onThis.has(e.id));
    const sel = h(
      "select",
      {
        class: "ed-add",
        "aria-label": `Add a ${KIND_WORD[kind]}`,
        onchange: (ev) => {
          const v = ev.target.value;
          ev.target.value = "";
          if (v === "new") edit({ type: "addEntry", sectionKey: kind });
          else if (v) edit({ type: "addEntry", sectionKey: kind, historyId: v });
        },
      },
      h("option", { value: "" }, `+ ${KIND_WORD[kind]}`),
      others.map((e) => h("option", { value: e.id }, entryName(kind, e))),
      h("option", { value: "new" }, `New ${KIND_WORD[kind]}`)
    );
    return sel;
  }

  function sectionBlock(key, title, i, keys, hidden) {
    const tools = h(
      "span",
      { class: "ed-tools" },
      h("button", { class: "icon-btn", title: "Move section up", "aria-label": "Move section up", disabled: i === 0, onclick: () => edit({ type: "moveSection", key, dir: -1 }) }, "↑"),
      h("button", { class: "icon-btn", title: "Move section down", "aria-label": "Move section down", disabled: i === keys.length - 1, onclick: () => edit({ type: "moveSection", key, dir: 1 }) }, "↓"),
      h("button", { class: "btn small ghost", onclick: () => edit({ type: "hideSection", key, hidden: !hidden }) }, hidden ? "Show" : "Hide")
    );
    const box = h("section", { class: "ed-section" + (hidden ? " hidden" : "") }, h("div", { class: "ed-section-head" }, h("h3", {}, title), tools));
    if (hidden) return box;
    if (FIELDS[key]) {
      (view[key] || []).forEach((e, k, list) => box.append(entryBlock(key, e, k, list)));
      box.append(addEntryMenu(key));
    } else if (key === "skills") {
      box.append(h("p", { class: "muted small" }, "Skills are edited in the Career hub."));
    } else if (key.startsWith("other:")) {
      const e = (view.other || [])[Number(key.slice(6))];
      if (e) box.append(entryBlock("other", e, 0, [e]));
    }
    return box;
  }

  function titleOf(key) {
    if (key.startsWith("other:")) return (view.other || [])[Number(key.slice(6))]?.heading || "Other";
    return { education: "Education", experience: "Experience", projects: "Projects", skills: "Skills" }[key] || key;
  }

  function drawBlocks() {
    const name = [view.firstName, view.lastName].filter(Boolean).join(" ");
    const contact = resumeDoc(view).header.contact.map((c) => c.text).join(" · ");
    const header = h(
      "div",
      { class: "ed-header" },
      h("div", {}, h("div", { class: "ed-name" }, name || "Your name"), h("div", { class: "muted small" }, contact || "No contact details yet")),
      h("a", { href: "#profile", onclick: () => close() }, "Edit in Career hub")
    );
    if (!hasEntries(view)) {
      const read = view.resumePdf?.base64
        ? h("button", {
            class: "btn primary",
            onclick: async (ev) => {
              ev.target.disabled = true;
              ev.target.textContent = "Reading…";
              try {
                await send("parseResume", { base64: view.resumePdf.base64, name: view.resumePdf.name, profileId });
                view = await getProfile({ profileId });
                drawAll();
              } catch (e) {
                toast(e.message, "error");
                ev.target.disabled = false;
                ev.target.textContent = "Read this into entries";
              }
            },
          }, "Read this into entries")
        : h("a", { class: "btn primary", href: "#documents", onclick: () => close() }, "Upload your resume");
      blocks.replaceChildren(
        header,
        h("div", { class: "card ed-empty-state" }, h("p", {}, "This resume is kept as plain text, so it can't be edited here yet. Read it into entries and each job, school and project becomes its own block."), read)
      );
      return;
    }
    const summary = h(
      "section",
      { class: "ed-section" },
      h("div", { class: "ed-section-head" }, h("h3", {}, "Summary")),
      lineFor(view.summary || "", (v) => edit({ type: "summary", value: v }), { placeholder: "Optional: one or two lines at the top", label: "Summary" })
    );
    const hidden = new Set(view.hiddenSections || []);
    const keys = sectionKeys(view);
    blocks.replaceChildren(header, summary, ...keys.map((k, i) => sectionBlock(k, titleOf(k), i, keys, hidden.has(k))));
  }

  function drawPickers() {
    const t = template();
    const tpl = h(
      "select",
      { "aria-label": "Template", value: t.id, onchange: (ev) => edit({ type: "template", id: ev.target.value }) },
      RESUME_TEMPLATES.map((x) => h("option", { value: x.id, title: x.blurb }, x.name))
    );
    const font = h(
      "select",
      { "aria-label": "Font", value: fontOf(), disabled: t.look.fonts.length < 2, onchange: (ev) => edit({ type: "font", value: ev.target.value }) },
      t.look.fonts.map((f) => h("option", { value: f }, FONT_NAMES[f] || f))
    );
    const size = h(
      "select",
      { "aria-label": "Text size", value: String(view.resumeSize ?? ""), onchange: (ev) => edit({ type: "size", value: ev.target.value ? Number(ev.target.value) : null }) },
      SIZES.map((s) => h("option", { value: s == null ? "" : String(s) }, s == null ? "Fit" : `${s} pt`))
    );
    pickers.replaceChildren(tpl, font, size);
    undoBtn.disabled = !undo.length;
    redoBtn.disabled = !redo.length;
  }

  function drawAll() {
    const active = document.activeElement;
    const keep = active?.dataset?.entry != null ? [active.dataset.entry, active.dataset.index] : null;
    drawPickers();
    drawBlocks();
    if (keep) focusBullet(keep[0], Number(keep[1]));
    schedulePreview();
  }

  // ---------- Formatting ----------
  const format = (cmd) => {
    const line = document.activeElement?.closest?.(".ed-rich");
    if (!line) return toast("Click into a bullet first.");
    if (cmd === "link") {
      const url = safeHref((prompt("Link address (https:// or mailto:)") || "").trim());
      if (!url) return;
      document.execCommand("createLink", false, url);
    } else document.execCommand(cmd);
    line.dispatchEvent(new Event("input"));
  };
  const toolBtn = (label, cmd, title) =>
    h("button", { class: "icon-btn ed-fmt", title, "aria-label": title, onmousedown: (ev) => ev.preventDefault(), onclick: () => format(cmd) }, label);

  // ---------- The dialog ----------
  const undoBtn = h("button", { class: "btn small ghost", title: "Undo (Ctrl+Z)", onclick: () => restore(undo, redo) }, "Undo");
  const redoBtn = h("button", { class: "btn small ghost", title: "Redo (Ctrl+Shift+Z)", onclick: () => restore(redo, undo) }, "Redo");
  const pickers = h("div", { class: "ed-pickers" });
  const blocks = h("div", { class: "ed-blocks" });
  const frameBox = h("div", { class: "ed-frame" });
  const chip = h("div", { class: "ed-chiprow" });
  const toolbar = h(
    "div",
    { class: "ed-toolbar" },
    h("div", { class: "ed-fmts" }, toolBtn("B", "bold", "Bold (Ctrl+B)"), toolBtn("I", "italic", "Italic (Ctrl+I)"), toolBtn("U", "underline", "Underline (Ctrl+U)"), toolBtn("Link", "link", "Link (Ctrl+K)")),
    h("div", { class: "ed-undo" }, undoBtn, redoBtn),
    pickers
  );
  const dialog = h(
    "dialog",
    { class: "ed-dialog" + (fullWindow ? " ed-full" : ""), "aria-label": "Resume editor" },
    h(
      "div",
      { class: "ed-top" },
      h("h2", {}, `Resume · ${view.profileName || "My profile"}`),
      h("button", { class: "btn primary", onclick: () => close() }, "Done")
    ),
    toolbar,
    h("div", { class: "ed-main" }, blocks, h("div", { class: "ed-side" }, chip, frameBox))
  );
  dialog.addEventListener("keydown", (ev) => {
    const mod = ev.ctrlKey || ev.metaKey;
    if (!mod) return;
    const k = ev.key.toLowerCase();
    const inBox = ev.target.matches?.("input, select");
    if (k === "k" && !inBox) {
      ev.preventDefault();
      format("link");
    } else if (k === "z" && !inBox) {
      ev.preventDefault();
      restore(ev.shiftKey ? redo : undo, ev.shiftKey ? undo : redo);
    } else if (k === "y" && !inBox) {
      ev.preventDefault();
      restore(redo, undo);
    }
  });

  let resolveClosed;
  const closed = new Promise((r) => (resolveClosed = r));
  let closing = false;
  async function close() {
    if (closing) return;
    closing = true;
    await flush();
    await chain;
    if (dialog.open) dialog.close();
  }
  dialog.addEventListener("cancel", (ev) => {
    ev.preventDefault();
    close();
  });
  dialog.addEventListener("close", () => {
    clearTimeout(previewTimer);
    if (shownUrl) URL.revokeObjectURL(shownUrl);
    dialog.remove();
    resolveClosed();
  });

  document.body.append(dialog);
  dialog.showModal();
  drawAll();
  return closed;
}
