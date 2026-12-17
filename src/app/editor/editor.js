// The resume and cover letter editor: a pop-up with the document as blocks on the left (sections,
// entries, bullets; or a letter's paragraphs) and its PDF on the right, drawn again 500 ms after the
// last edit. Three kinds:
// - "profile": a profile's resume. Saves to the profile as you type (facts to the shared history,
//   wording to the profile; profileFnFor in blocks.js). The preview is drawn here.
// - "tailored": a job's tailored resume. Only the job's copy changes (saveArtifacts with tailoredDoc,
//   marked hand-edited); facts are fixed in the profile. The preview is the PDF the save returns.
// - "letter": a job's cover letter (saveArtifacts with coverLetter). Same preview.
// Nothing here touches the page or chrome until openEditor runs, so node tests can import it.

import { h, send as sendMessage, toast, setChildren } from "../ui.js";
import { getProfile, updateProfile, getJobArtifacts } from "../../lib/storage.js";
import { resumeDoc } from "../../lib/resume-doc.js";
import { RESUME_TEMPLATES, resumeTemplate } from "../../lib/resume-templates.js";
import { TEMPLATES as LETTER_TEMPLATES, templateOf as letterTemplateOf } from "../../lib/letter-templates.js";
import { renderResume, resumeDocInfo, loadBundledFonts } from "../../lib/pdf.js";
import { safeHref } from "../../lib/marks.js";
import { profileFnFor, sectionKeys, applyEdit, letterParts, joinLetter, blockLines, linesBlock, templateSwitch } from "./blocks.js";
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

/**
 * Preview frames load in any order: start() numbers a new one, loaded(n) says whether it may be
 * shown (no newer frame has been shown already).
 */
export function newestFrame() {
  let started = 0;
  let shown = 0;
  return {
    start: () => ++started,
    loaded(n) {
      if (n < shown) return false;
      shown = n;
      return true;
    },
  };
}

/**
 * A job's tailored resume being edited: edits change a copy of its doc (applyEdit), save() sends the
 * job's copy to the background (which redraws it and marks it hand-edited). Never the profile.
 */
export function tailoredSession({ url, art, send }) {
  let doc = structuredClone(art.tailoredDoc);
  let template = art.tailoredTemplate || null;
  let size = art.tailoredSize ?? null;
  return {
    get doc() { return doc; },
    get template() { return template; },
    get size() { return size; },
    edit(e) {
      if (e.type === "template") template = e.id;
      else if (e.type === "size") size = e.value ?? null;
      else doc = applyEdit(doc, e);
    },
    restore(snap) {
      ({ doc, template, size } = structuredClone(snap));
    },
    snapshot: () => structuredClone({ doc, template, size }),
    save: () => send("saveArtifacts", { url, patch: { tailoredDoc: doc, ...(template ? { tailoredTemplate: template } : {}), tailoredSize: size } }),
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
const TEXT_EDITS = new Set(["field", "bullet", "summary", "line"]);
const TITLES = { education: "Education", experience: "Experience", projects: "Projects", skills: "Skills" };

const fontsReady = () =>
  loadBundledFonts((p) => fetch(chrome.runtime.getURL(p)).then((r) => r.arrayBuffer()).then((b) => new Uint8Array(b)));
const hasEntries = (v) => ["education", "experience", "projects", "other"].some((k) => v[k]?.length);
const entryName = (kind, e) =>
  (kind === "experience" ? [e.title, e.company] : kind === "education" ? [e.school, e.degree] : [e.name]).filter(Boolean).join(", ") || `New ${KIND_WORD[kind] || "entry"}`;
const docEntryName = (e) => (e.heading ? e.heading.join(" | ") : entryName(e.kind, e.fields || {}));
const textKey = (e) => `${e.type}:${e.entryId || ""}:${e.field ?? e.index ?? ""}:${e.block ?? ""}:${e.line ?? ""}:${e.cell ?? ""}`;
const base64ToBytes = (b64) => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));

/** Opens the editor. kind "profile" (profileId), "tailored" or "letter" (url). Resolves when closed. */
export async function openEditor({ kind = "profile", profileId, url, fullWindow = false } = {}) {
  if (kind === "profile") return profileEditor({ profileId, fullWindow });
  if (kind === "tailored") return tailoredEditor({ url, fullWindow });
  if (kind === "letter") return letterEditor({ url, fullWindow });
  throw new Error("Unknown editor: " + kind);
}

// ---------- The dialog every kind shares ----------
// The top bar, formatting and undo, pickers, blocks, and the preview with its page chip.
// onUndo(from, to): the kind's own undo. Returns the parts the kind fills.
function shell({ title, fullWindow, onUndo, onRedo, beforeClose }) {
  const take = latestOnly();
  const frames = newestFrame();
  let shownUrl = null;
  const format = (cmd) => {
    const line = document.activeElement?.closest?.(".ed-rich");
    if (!line) return toast("Click into a line first.");
    if (cmd === "link") {
      const href = safeHref((prompt("Link address (https:// or mailto:)") || "").trim());
      if (!href) return;
      document.execCommand("createLink", false, href);
    } else document.execCommand(cmd);
    line.dispatchEvent(new Event("input"));
  };
  const toolBtn = (label, cmd, tip) =>
    h("button", { class: "icon-btn ed-fmt", title: tip, "aria-label": tip, onmousedown: (ev) => ev.preventDefault(), onclick: () => format(cmd) }, label);
  const undoBtn = h("button", { class: "btn small ghost", title: "Undo (Ctrl+Z)", onclick: () => onUndo() }, "Undo");
  const redoBtn = h("button", { class: "btn small ghost", title: "Redo (Ctrl+Shift+Z)", onclick: () => onRedo() }, "Redo");
  const pickers = h("div", { class: "ed-pickers" });
  const blocks = h("div", { class: "ed-blocks" });
  const frameBox = h("div", { class: "ed-frame" });
  const chip = h("div", { class: "ed-chiprow" });
  const heading = h("h2", {}, title);
  const dialog = h(
    "dialog",
    { class: "ed-dialog" + (fullWindow ? " ed-full" : ""), "aria-label": title },
    h("div", { class: "ed-top" }, heading, h("button", { class: "btn primary", onclick: () => close() }, "Done")),
    h(
      "div",
      { class: "ed-toolbar" },
      h("div", { class: "ed-fmts" }, toolBtn("B", "bold", "Bold (Ctrl+B)"), toolBtn("I", "italic", "Italic (Ctrl+I)"), toolBtn("U", "underline", "Underline (Ctrl+U)"), toolBtn("Link", "link", "Link (Ctrl+K)")),
      h("div", { class: "ed-undo" }, undoBtn, redoBtn),
      pickers
    ),
    h("div", { class: "ed-main" }, blocks, h("div", { class: "ed-side" }, chip, frameBox))
  );
  dialog.addEventListener("keydown", (ev) => {
    if (!(ev.ctrlKey || ev.metaKey) || ev.target.matches?.("input, select")) return;
    const k = ev.key.toLowerCase();
    if (k === "k") format("link");
    else if (k === "z") (ev.shiftKey ? onRedo : onUndo)();
    else if (k === "y") onRedo();
    else return;
    ev.preventDefault();
  });

  /** Shows a PDF (bytes or base64) once it has loaded, over the one shown now. */
  function showPdf(pdf) {
    const bytes = typeof pdf === "string" ? base64ToBytes(pdf) : pdf;
    const blobUrl = URL.createObjectURL(new Blob([bytes], { type: "application/pdf" }));
    const next = h("iframe", { class: "ed-pdf ed-loading", title: "Preview" });
    const n = frames.start();
    next.dataset.n = n;
    next.addEventListener("load", () => {
      // A frame older than the one shown, loading late: dropped, never shown over it.
      if (!next.isConnected || !frames.loaded(n)) {
        next.remove();
        return URL.revokeObjectURL(blobUrl);
      }
      for (const old of frameBox.querySelectorAll("iframe")) if (Number(old.dataset.n) < n) old.remove();
      next.classList.remove("ed-loading");
      if (shownUrl) URL.revokeObjectURL(shownUrl);
      shownUrl = blobUrl;
    });
    next.src = blobUrl + "#toolbar=0&navpanes=0&view=FitH";
    frameBox.append(next);
  }
  /** Runs a preview job; only the newest one's PDF is shown. */
  async function preview(job, after) {
    let res;
    try {
      res = await take(job);
    } catch (e) {
      chip.replaceChildren(h("span", { class: "ed-chip bad" }, "Preview failed: " + e.message));
      return;
    }
    if (!res.ok || !dialog.isConnected || !res.value) return;
    if (res.value.pdf) showPdf(res.value.pdf);
    after?.(res.value);
  }
  function pageChip({ pages, size }, sizeSet, onFit) {
    const one = pages === 1;
    const fit = sizeSet && !one ? h("button", { class: "btn small", onclick: onFit }, "Fit to one page") : null;
    const note = !one && !sizeSet ? h("span", { class: "muted small" }, "Too long for one page even at the smallest size. Hide a section or trim bullets.") : null;
    setChildren(chip, h("span", { class: "ed-chip " + (one ? "good" : "warn") }, one ? "1 page" : `${pages} pages`), size ? h("span", { class: "muted small" }, `${size} pt`) : null, fit, note);
  }
  const setUndo = (canUndo, canRedo) => {
    undoBtn.disabled = !canUndo;
    redoBtn.disabled = !canRedo;
  };

  let resolveClosed;
  const closed = new Promise((r) => (resolveClosed = r));
  let closing = false;
  async function close() {
    if (closing) return;
    closing = true;
    try {
      await beforeClose?.();
    } finally {
      if (dialog.open) dialog.close();
    }
  }
  dialog.addEventListener("cancel", (ev) => {
    ev.preventDefault();
    close();
  });
  dialog.addEventListener("close", () => {
    if (shownUrl) URL.revokeObjectURL(shownUrl);
    dialog.remove();
    resolveClosed();
  });
  document.body.append(dialog);
  dialog.showModal();
  return { dialog, blocks, pickers, chip, heading, preview, pageChip, setUndo, close, closed, showPdf };
}

// An undo stack of snapshots. Typing in one box is one step until a pause of a second or more.
function undoStack() {
  const undo = [];
  const redo = [];
  let lastKey = "";
  let lastAt = 0;
  return {
    undo,
    redo,
    remember(snap, key = "") {
      const now = Date.now();
      if (key && key === lastKey && now - lastAt < 1000) {
        lastAt = now;
        return;
      }
      lastKey = key;
      lastAt = now;
      undo.push(snap);
      if (undo.length > 100) undo.shift();
      redo.length = 0;
    },
    step(from, to, current) {
      if (!from.length) return null;
      lastKey = "";
      to.push(current);
      return from.pop();
    },
  };
}

// Saves that wait for a pause (text) and go one at a time.
function saver(run, { onError } = {}) {
  let chain = Promise.resolve();
  let timer = null;
  let dirty = false;
  const go = () => {
    clearTimeout(timer);
    if (!dirty) return chain;
    dirty = false;
    chain = chain.then(run).catch((e) => {
      onError?.(e);
      return null;
    });
    return chain;
  };
  return {
    later(ms = 400) {
      dirty = true;
      clearTimeout(timer);
      timer = setTimeout(go, ms);
    },
    now() {
      dirty = true;
      return go();
    },
    flush: go,
    get idle() { return chain; },
  };
}

const saveError = (e) => toast(e?.message || "Couldn't save that change.", "error");

function bulletList({ list, entryId, onEdit, focusId, readOnly = false }) {
  const ul = h("ul", { class: "ed-bullets" });
  list.forEach((b, k) => {
    const line = richLine({
      value: b,
      label: `Bullet ${k + 1}`,
      onChange: (v) => onEdit({ type: "bullet", entryId, index: k, value: v }),
      onEnter: () => onEdit({ type: "addBullet", entryId, index: k + 1 }, { focus: [entryId, k + 1] }),
      onRemove: () => onEdit({ type: "removeBullet", entryId, index: k }, { focus: [entryId, k - 1] }),
    });
    line.dataset.entry = entryId;
    line.dataset.index = k;
    if (readOnly) line.contentEditable = "false";
    ul.append(h("li", {}, line, h("button", { class: "icon-btn ed-x", title: "Delete bullet", "aria-label": "Delete bullet", onclick: () => onEdit({ type: "removeBullet", entryId, index: k }) }, "×")));
  });
  return h("div", {}, ul, h("button", { class: "btn small ghost", onclick: () => onEdit({ type: "addBullet", entryId, index: list.length }, { focus: [entryId, list.length] }) }, "+ bullet"));
}

function focusLine(root, [entryId, index]) {
  root.querySelector(`.ed-rich[data-entry="${CSS.escape(String(entryId))}"][data-index="${Math.max(0, index)}"]`)?.focus();
}
const focusedLine = () => {
  const a = document.activeElement;
  return a?.dataset?.entry != null ? [a.dataset.entry, Number(a.dataset.index)] : null;
};

const moveBtns = (i, n, onMove, what = "") => [
  h("button", { class: "icon-btn", title: `Move ${what}up`, "aria-label": `Move ${what}up`, disabled: i === 0, onclick: () => onMove(-1) }, "↑"),
  h("button", { class: "icon-btn", title: `Move ${what}down`, "aria-label": `Move ${what}down`, disabled: i === n - 1, onclick: () => onMove(1) }, "↓"),
];

function sectionBox(title, tools, hidden) {
  return h("section", { class: "ed-section" + (hidden ? " hidden" : "") }, h("div", { class: "ed-section-head" }, h("h3", {}, title), h("span", { class: "ed-tools" }, tools)));
}

function readOnlyHeader(name, contact, link) {
  return h("div", { class: "ed-header" }, h("div", {}, h("div", { class: "ed-name" }, name || "Your name"), h("div", { class: "muted small" }, contact || "No contact details yet")), link);
}

function templatePicker(list, value, onPick) {
  return h("select", { "aria-label": "Template", value, onchange: (ev) => onPick(ev.target.value) }, list.map((x) => h("option", { value: x.id, title: x.blurb || "" }, x.name)));
}
function fontPicker(look, value, onPick) {
  return h("select", { "aria-label": "Font", value, disabled: look.fonts.length < 2, onchange: (ev) => onPick(ev.target.value) }, look.fonts.map((f) => h("option", { value: f }, FONT_NAMES[f] || f)));
}
function sizePicker(value, onPick) {
  return h(
    "select",
    { "aria-label": "Text size", value: String(value ?? ""), onchange: (ev) => onPick(ev.target.value ? Number(ev.target.value) : null) },
    SIZES.map((s) => h("option", { value: s == null ? "" : String(s) }, s == null ? "Fit" : `${s} pt`))
  );
}

// ---------- A profile's resume ----------
async function profileEditor({ profileId, fullWindow }) {
  let view = await getProfile({ profileId });
  profileId = view.profileId || profileId;
  // The background picks a template on the first build (classic for a serif upload): ask it first, so
  // the editor shows the look autofill uploads.
  if (!view.template && !view.ownPdf && ["education", "experience", "projects", "other"].some((k) => view[k]?.length)) {
    await sendMessage("builtResume", { profileId }).catch(() => null);
    view = await getProfile({ profileId });
  }
  const snapshot = () => structuredClone(Object.fromEntries(RESUME_KEYS.map((k) => [k, view[k] ?? null])));
  const history = undoStack();

  // Text edits wait 400 ms (one write per pause); any other edit sends them first. Each write runs
  // on the latest profile in storage, so a change made meanwhile elsewhere is kept.
  const pending = new Map();
  const writer = saver(async () => {
    const edits = [...pending.values()];
    pending.clear();
    if (edits.length) await updateProfile((v) => edits.reduce((acc, e) => profileFnFor(e)(acc), v), { profileId });
  }, { onError: saveError });
  const write = async (fn) => {
    await writer.flush();
    await writer.idle;
    try {
      return await updateProfile(fn, { profileId });
    } catch (e) {
      saveError(e);
      return null;
    }
  };

  const restore = async (from, to) => {
    const snap = history.step(from, to, snapshot());
    if (!snap) return;
    const saved = await write((v) => Object.assign(v, structuredClone(snap)));
    if (saved) view = saved;
    drawAll();
  };
  const ui = shell({
    title: `Resume · ${view.profileName || "My profile"}`,
    fullWindow,
    onUndo: () => restore(history.undo, history.redo),
    onRedo: () => restore(history.redo, history.undo),
    beforeClose: async () => {
      await writer.flush();
      await writer.idle;
    },
  });

  async function edit(e, { focus } = {}) {
    const text = TEXT_EDITS.has(e.type);
    history.remember(snapshot(), text ? textKey(e) : "");
    view = profileFnFor(e)(structuredClone(view));
    if (text) {
      pending.set(textKey(e), e);
      writer.later();
      schedulePreview();
      return;
    }
    const saved = await write(profileFnFor(e));
    // A new entry gets its id from storage; the blocks are drawn again from what was saved.
    if (saved) view = saved;
    drawAll(focus);
  }

  let previewTimer = null;
  const schedulePreview = () => {
    clearTimeout(previewTimer);
    previewTimer = setTimeout(drawPreview, 500);
  };
  ui.closed.then(() => clearTimeout(previewTimer));
  const template = () => resumeTemplate(view.template || "modern");
  const fontOf = () => {
    const { look } = template();
    return view.resumeFont && look.fonts.includes(view.resumeFont) ? view.resumeFont : look.font;
  };
  function drawPreview() {
    const t = template();
    const font = fontOf();
    const size = view.resumeSize ?? null;
    const doc = resumeDoc(view);
    const job = (async () => {
      if (font === "cmu") await fontsReady();
      const out = renderResume(doc, { template: t.id, font, size, fit: size == null, title: "Resume" });
      return { pdf: out.bytes, pages: out.pages, size: out.size };
    })();
    ui.preview(job, (out) => ui.pageChip(out, view.resumeSize != null, () => edit({ type: "size", value: null })));
  }

  function entryBlock(kind, e, i, list) {
    const head = h("div", { class: "ed-entry-head" }, h("strong", {}, entryName(kind, e)), h("span", { class: "ed-tools" }, moveBtns(i, list.length, (dir) => edit({ type: "moveEntry", entryId: e.id, dir })), h("button", { class: "icon-btn", title: "Take off this resume", "aria-label": "Take off this resume", onclick: () => edit({ type: "removeEntry", entryId: e.id }) }, "×")));
    const grid = h(
      "div",
      { class: "ed-fields" },
      (FIELDS[kind] || []).map(([f, label]) =>
        h("label", { class: "ed-field" + (f === "start" || f === "end" || f === "gpa" ? " short" : "") }, h("span", {}, label), h("input", { type: "text", value: e[f] || "", oninput: (ev) => edit({ type: "field", entryId: e.id, field: f, value: ev.target.value }) }))
      )
    );
    return h("div", { class: "ed-entry" }, head, kind === "other" ? null : grid, bulletList({ list: kind === "other" ? e.items || [] : e.bullets || [], entryId: e.id, onEdit: edit }));
  }

  function addEntryMenu(kind) {
    const onThis = new Set((view[kind] || []).map((e) => e.id));
    const others = (view.cv?.[kind] || []).filter((e) => e.id && !onThis.has(e.id));
    return h(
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
  }

  const titleOf = (key) => (key.startsWith("other:") ? (view.other || [])[Number(key.slice(6))]?.heading || "Other" : TITLES[key] || key);

  function sectionBlock(key, i, keys, hidden) {
    const box = sectionBox(titleOf(key), [...moveBtns(i, keys.length, (dir) => edit({ type: "moveSection", key, dir }), "section "), h("button", { class: "btn small ghost", onclick: () => edit({ type: "hideSection", key, hidden: !hidden }) }, hidden ? "Show" : "Hide")], hidden);
    if (hidden) return box;
    if (FIELDS[key]) {
      (view[key] || []).forEach((e, k, list) => box.append(entryBlock(key, e, k, list)));
      box.append(addEntryMenu(key));
    } else if (key === "skills") box.append(h("p", { class: "muted small" }, "Skills are edited in the Career hub."));
    else if (key.startsWith("other:")) {
      const e = (view.other || [])[Number(key.slice(6))];
      if (e) box.append(entryBlock("other", e, 0, [e]));
    }
    return box;
  }

  function drawBlocks() {
    const name = [view.firstName, view.lastName].filter(Boolean).join(" ");
    const contact = resumeDoc(view).header.contact.map((c) => c.text).join(" · ");
    const header = readOnlyHeader(name, contact, h("a", { href: "#profile", onclick: () => ui.close() }, "Edit in Career hub"));
    if (!hasEntries(view)) {
      const read = view.resumePdf?.base64
        ? h("button", {
            class: "btn primary",
            onclick: async (ev) => {
              const btn = ev.currentTarget;
              btn.disabled = true;
              btn.textContent = "Reading…";
              try {
                await sendMessage("parseResume", { base64: view.resumePdf.base64, name: view.resumePdf.name, profileId });
                view = await getProfile({ profileId });
                drawAll();
              } catch (e) {
                toast(e.message, "error");
                btn.disabled = false;
                btn.textContent = "Read this into entries";
              }
            },
          }, "Read this into entries")
        : h("a", { class: "btn primary", href: "#documents", onclick: () => ui.close() }, "Upload your resume");
      ui.blocks.replaceChildren(header, h("div", { class: "card ed-empty-state" }, h("p", {}, "This resume is kept as plain text, so it can't be edited here yet. Read it into entries and each job, school and project becomes its own block."), read));
      return;
    }
    const summary = sectionBox("Summary", []);
    summary.append(richLine({ value: view.summary || "", onChange: (v) => edit({ type: "summary", value: v }), placeholder: "Optional: one or two lines at the top", label: "Summary" }));
    const hidden = new Set(view.hiddenSections || []);
    const keys = sectionKeys(view);
    ui.blocks.replaceChildren(header, summary, ...keys.map((k, i) => sectionBlock(k, i, keys, hidden.has(k))));
  }

  function drawAll(focus = focusedLine()) {
    const t = template();
    ui.pickers.replaceChildren(
      templatePicker(RESUME_TEMPLATES, t.id, (id) => edit({ type: "template", id })),
      fontPicker(t.look, fontOf(), (value) => edit({ type: "font", value })),
      sizePicker(view.resumeSize, (value) => edit({ type: "size", value }))
    );
    ui.setUndo(history.undo.length, history.redo.length);
    drawBlocks();
    if (focus) focusLine(ui.blocks, focus);
    schedulePreview();
  }
  drawAll();
  return ui.closed;
}

// ---------- A job's tailored resume ----------
async function tailoredEditor({ url, fullWindow }) {
  const art = await sendMessage("getArtifacts", { url });
  if (!art?.tailoredDoc) throw new Error("Tailor the resume for this job first.");
  const job = art.job || {};
  const session = tailoredSession({ url, art: { ...art, tailoredTemplate: art.tailoredTemplate || "modern" }, send: sendMessage });
  const history = undoStack();
  const take = latestOnly();
  const writer = saver(async () => {
    const res = await take(session.save());
    if (res.ok && res.value?.tailoredPdf) {
      ui.showPdf(res.value.tailoredPdf);
      drawChip();
    }
  }, { onError: saveError });
  const restore = (from, to) => {
    const snap = history.step(from, to, session.snapshot());
    if (!snap) return;
    session.restore(snap);
    writer.now();
    drawAll();
  };
  const ui = shell({
    title: `Resume · ${[job.company, job.title].filter(Boolean).join(", ") || "this job"}`,
    fullWindow,
    onUndo: () => restore(history.undo, history.redo),
    onRedo: () => restore(history.redo, history.undo),
    beforeClose: async () => {
      await writer.flush();
      await writer.idle;
    },
  });

  function edit(e, { focus } = {}) {
    const text = TEXT_EDITS.has(e.type);
    history.remember(session.snapshot(), text ? textKey(e) : "");
    session.edit(e);
    writer.later(text ? 500 : 0);
    if (!text) drawAll(focus);
  }
  function drawChip() {
    const info = resumeDocInfo(session.doc, { template: session.template, size: session.size, fit: session.size == null });
    ui.pageChip(info, session.size != null, () => edit({ type: "size", value: null }));
  }

  const fixInProfile = () => h("button", { class: "btn small ghost", onclick: () => openEditor({ kind: "profile", profileId: art.tailoredProfileId || art.profileId || undefined }) }, "Fix in profile");

  function drawBlocks() {
    const d = session.doc;
    const header = readOnlyHeader(d.header?.name, (d.header?.contact || []).map((c) => c.text).join(" · "), fixInProfile());
    const summary = sectionBox("Summary", []);
    summary.append(richLine({ value: d.summary || "", onChange: (v) => edit({ type: "summary", value: v }), placeholder: "Optional: one or two lines at the top", label: "Summary" }));
    const boxes = d.sections.map((s, i) => {
      const box = sectionBox(s.title, [...moveBtns(i, d.sections.length, (dir) => edit({ type: "moveSection", key: s.key, dir }), "section "), h("button", { class: "btn small ghost", onclick: () => edit({ type: "hideSection", key: s.key, hidden: true }) }, "Hide")]);
      (s.entries || []).forEach((e, k) => {
        const head = h("div", { class: "ed-entry-head" }, h("strong", {}, docEntryName(e)), h("span", { class: "ed-tools" }, moveBtns(k, s.entries.length, (dir) => edit({ type: "moveEntry", entryId: e.id, dir }))));
        box.append(h("div", { class: "ed-entry" }, head, bulletList({ list: e.bullets || [], entryId: e.id, onEdit: edit })));
      });
      if (s.items) {
        if (s.entryId) box.append(bulletList({ list: s.items, entryId: s.entryId, onEdit: edit }));
        else box.append(h("ul", { class: "ed-plain" }, s.items.map((it) => h("li", {}, it))), h("p", { class: "muted small" }, "Skills come from your profile."));
      }
      return box;
    });
    ui.blocks.replaceChildren(header, h("p", { class: "muted small" }, "Changes here are for this job only. Dates, titles and schools are fixed in your profile."), summary, ...boxes);
  }

  function drawAll(focus = focusedLine()) {
    const t = resumeTemplate(session.template);
    ui.pickers.replaceChildren(
      templatePicker(RESUME_TEMPLATES, t.id, (id) => edit({ type: "template", id })),
      sizePicker(session.size, (value) => edit({ type: "size", value }))
    );
    ui.setUndo(history.undo.length, history.redo.length);
    drawBlocks();
    if (focus) focusLine(ui.blocks, focus);
  }
  drawAll();
  if (art.tailoredPdf) ui.showPdf(art.tailoredPdf);
  drawChip();
  return ui.closed;
}

// ---------- A job's cover letter ----------
async function letterEditor({ url, fullWindow }) {
  let art = await getJobArtifacts(url);
  if (!art?.coverLetter) throw new Error("Write the cover letter for this job first.");
  const job = art.job || {};
  let parts = letterParts(art.coverLetter);
  let template = art.coverLetterTemplate || "classic";
  const history = undoStack();
  const take = latestOnly();
  const snap = () => structuredClone({ parts, template });
  const writer = saver(async () => {
    const res = await take(sendMessage("saveArtifacts", { url, patch: { coverLetter: joinLetter(parts), coverLetterTemplate: template } }));
    if (res.ok && res.value?.coverLetterPdf) ui.showPdf(res.value.coverLetterPdf);
  }, { onError: saveError });
  const restore = (from, to) => {
    const s = history.step(from, to, snap());
    if (!s) return;
    ({ parts, template } = s);
    writer.now();
    drawAll();
  };
  const ui = shell({
    title: `Cover letter · ${job.company || "this job"}`,
    fullWindow,
    onUndo: () => restore(history.undo, history.redo),
    onRedo: () => restore(history.redo, history.undo),
    beforeClose: async () => {
      await writer.flush();
      await writer.idle;
    },
  });

  // Letter edits: { type: "line", block, line, cell, value }, addBlock, removeBlock, moveBlock.
  function edit(e) {
    const text = e.type === "line";
    history.remember(snap(), text ? textKey(e) : "");
    const blocks = [...parts.blocks];
    if (text) {
      const lines = blockLines(blocks[e.block]);
      lines[e.line].cells[e.cell] = e.value;
      blocks[e.block] = linesBlock(lines);
    } else if (e.type === "addBlock") blocks.splice(e.at, 0, "New paragraph.");
    else if (e.type === "removeBlock") blocks.splice(e.at, 1);
    else if (e.type === "moveBlock") {
      const j = e.at + e.dir;
      if (j >= 0 && j < blocks.length) [blocks[e.at], blocks[j]] = [blocks[j], blocks[e.at]];
    }
    parts = { ...parts, blocks };
    writer.later(text ? 500 : 0);
    if (!text) drawAll();
  }

  async function pickTemplate(id) {
    if (id === template) return;
    if (templateSwitch(template, id) === "redraw") {
      history.remember(snap());
      template = id;
      writer.now();
      return drawAll();
    }
    if (!confirm("Rewrite the letter for this template? The AI writes it again.")) return drawAll();
    await writer.flush();
    await writer.idle;
    ui.blocks.replaceChildren(h("p", { class: "muted" }, "Writing the letter again…"));
    try {
      art = await sendMessage("coverLetter", { url, job, options: { template: id } });
      parts = letterParts(art.coverLetter);
      template = art.coverLetterTemplate || id;
      history.undo.length = 0;
      history.redo.length = 0;
      if (art.coverLetterPdf) ui.showPdf(art.coverLetterPdf);
    } catch (e) {
      toast(e.message, "error");
    }
    drawAll();
  }

  function blockBox(block, i, n) {
    const lines = blockLines(block);
    const rows = lines.map((l, k) => {
      const cells = l.cells.map((c, j) => {
        const line = richLine({ value: c, label: `Paragraph ${i + 1}`, onChange: (v) => edit({ type: "line", block: i, line: k, cell: j, value: v }) });
        line.dataset.entry = `b${i}`;
        line.dataset.index = k * 2 + j;
        return line;
      });
      return h("div", { class: "ed-letter-line ed-" + l.kind }, l.kind === "bullet" ? h("span", { class: "ed-dot" }, "•") : null, cells);
    });
    const tools = h("span", { class: "ed-tools" }, moveBtns(i, n, (dir) => edit({ type: "moveBlock", at: i, dir })), h("button", { class: "icon-btn", title: "Delete this part", "aria-label": "Delete this part", onclick: () => edit({ type: "removeBlock", at: i }) }, "×"));
    return h("div", { class: "ed-letter-block" }, h("div", { class: "ed-letter-lines" }, rows), tools);
  }

  function drawAll(focus = focusedLine()) {
    ui.pickers.replaceChildren(templatePicker(LETTER_TEMPLATES, letterTemplateOf(template).id, pickTemplate));
    ui.chip.replaceChildren(h("span", { class: "muted small" }, letterTemplateOf(template).blurb || letterTemplateOf(template).name));
    ui.setUndo(history.undo.length, history.redo.length);
    const head = h("pre", { class: "ed-letter-fixed" }, parts.head || "");
    const tail = h("pre", { class: "ed-letter-fixed" }, parts.tail || "");
    const n = parts.blocks.length;
    ui.blocks.replaceChildren(
      head,
      h("p", { class: "muted small" }, "The header, greeting and sign-off come from your profile and the job."),
      ...parts.blocks.map((b, i) => blockBox(b, i, n)),
      h("button", { class: "btn small ghost", onclick: () => edit({ type: "addBlock", at: n }) }, "+ paragraph"),
      tail
    );
    if (focus) focusLine(ui.blocks, focus);
  }
  drawAll();
  if (art.coverLetterPdf) ui.showPdf(art.coverLetterPdf);
  return ui.closed;
}
