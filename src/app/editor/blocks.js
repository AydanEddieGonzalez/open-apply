// The editor's edits (pure). One edit is one change the user made:
//   { type: "field", entryId, field, value }       an entry's heading fact (title, dates, ...)
//   { type: "bullet", entryId, index, value }      one bullet's text, with marks
//   { type: "addBullet", entryId, index }          an empty bullet at index
//   { type: "removeBullet", entryId, index }
//   { type: "moveEntry", entryId, dir: -1 | 1 }
//   { type: "removeEntry", entryId }               off this profile (the history keeps it)
//   { type: "addEntry", sectionKey, historyId? }   a history entry, or a new one
//   { type: "summary", value }
//   { type: "moveSection", key, dir }  { type: "hideSection", key, hidden }
//   { type: "template", id }  { type: "font", value | null }  { type: "size", value | null }
// profileFnFor(edit) is the updateProfile fn for a profile's resume: it changes the latest view in
// storage (so a change made meanwhile elsewhere is kept), and the lens sends facts to the shared
// history and wording to the profile. applyEdit(doc, edit) changes a copy of a resume doc (a job's
// tailored copy): wording, order and hiding only; its facts and entries come from the profile.

import { resumeDoc } from "../../lib/resume-doc.js";
import { hasHeader } from "../../lib/letter.js";
import { templateOf } from "../../lib/letter-templates.js";

const KINDS = ["education", "experience", "projects", "other"];
const BLANK = {
  education: { school: "", degree: "", major: "", start: "", end: "", gpa: "", bullets: [] },
  experience: { title: "", company: "", location: "", start: "", end: "", bullets: [] },
  projects: { name: "", tech: "", start: "", end: "", bullets: [] },
};

const listOf = (kind) => (kind === "other" ? "items" : "bullets");

function findInView(view, id) {
  for (const kind of KINDS) {
    const i = (view[kind] || []).findIndex((e) => e?.id === id);
    if (i >= 0) return { kind, i, entry: view[kind][i] };
  }
  return null;
}

// A list edit (bullet text, add, remove) on an array: returns the new array.
function listEdit(list, edit) {
  const out = [...(list || [])];
  if (edit.type === "bullet") out[edit.index] = edit.value;
  else if (edit.type === "addBullet") out.splice(Math.max(0, Math.min(edit.index ?? out.length, out.length)), 0, "");
  else if (edit.type === "removeBullet") out.splice(edit.index, 1);
  return out;
}

const swap = (list, i, j) => {
  if (j < 0 || j >= list.length) return list;
  const out = [...list];
  [out[i], out[j]] = [out[j], out[i]];
  return out;
};

/** The section keys in the order the resume shows them, hidden ones included. */
export function sectionKeys(view) {
  return resumeDoc({ ...view, hiddenSections: [] }).sections.map((s) => s.key);
}

export function profileFnFor(edit) {
  return (view) => {
    const t = edit.type;
    if (t === "summary") view.summary = edit.value || "";
    else if (t === "template") view.template = edit.id || null;
    else if (t === "font") view.resumeFont = edit.value || null;
    else if (t === "size") view.resumeSize = edit.value ?? null;
    else if (t === "hideSection") {
      const hidden = new Set(view.hiddenSections || []);
      if (edit.hidden) hidden.add(edit.key);
      else hidden.delete(edit.key);
      view.hiddenSections = [...hidden];
    } else if (t === "moveSection") {
      const keys = sectionKeys(view);
      const i = keys.indexOf(edit.key);
      if (i >= 0) view.sectionOrder = swap(keys, i, i + edit.dir);
    } else if (t === "addEntry") {
      const kind = edit.sectionKey;
      if (!BLANK[kind]) return view;
      const fromHistory = edit.historyId && (view.cv?.[kind] || []).find((e) => e.id === edit.historyId);
      if (fromHistory && (view[kind] || []).some((e) => e.id === edit.historyId)) return view;
      view[kind] = [...(view[kind] || []), fromHistory ? structuredClone(fromHistory) : structuredClone(BLANK[kind])];
    } else {
      const at = findInView(view, edit.entryId);
      if (!at) return view;
      const { kind, i, entry } = at;
      if (t === "field") view[kind][i] = { ...entry, [edit.field]: edit.value };
      else if (t === "bullet" || t === "addBullet" || t === "removeBullet") view[kind][i] = { ...entry, [listOf(kind)]: listEdit(entry[listOf(kind)], edit) };
      else if (t === "moveEntry") view[kind] = swap(view[kind], i, i + edit.dir);
      else if (t === "removeEntry") view[kind] = view[kind].filter((_, k) => k !== i);
    }
    return view;
  };
}

function findInDoc(doc, id) {
  for (const s of doc.sections) {
    const i = (s.entries || []).findIndex((e) => e.id === id);
    if (i >= 0) return { section: s, i, entry: s.entries[i] };
    if (s.entryId === id) return { section: s, i: -1, entry: null };
  }
  return null;
}

export function applyEdit(doc, edit) {
  const next = structuredClone(doc);
  const t = edit.type;
  if (t === "summary") next.summary = edit.value || "";
  else if (t === "moveSection") {
    const i = next.sections.findIndex((s) => s.key === edit.key);
    if (i >= 0) next.sections = swap(next.sections, i, i + edit.dir);
  } else if (t === "hideSection") {
    if (edit.hidden) next.sections = next.sections.filter((s) => s.key !== edit.key);
  } else if (["bullet", "addBullet", "removeBullet", "moveEntry"].includes(t)) {
    const at = findInDoc(next, edit.entryId);
    if (!at) return next;
    const { section, i, entry } = at;
    if (!entry) {
      if (t !== "moveEntry") section.items = listEdit(section.items, edit);
    } else if (t === "moveEntry") section.entries = swap(section.entries, i, i + edit.dir);
    else entry.bullets = listEdit(entry.bullets, edit);
  }
  return next;
}

// ---------- Cover letters ----------
// A letter is the header, date, recipient and greeting (read-only in the editor), the body's blocks
// (paragraphs, bullets, table rows, project blocks, lead-ins; separated by blank lines), and the
// sign-off with the name (read-only).
const GREETING_RE = /^(dear|hi|hello|to whom)\b/i;
const SIGN_OFF_RE = /^(best|sincerely|regards|best regards|kind regards|thanks|thank you|warmly|cheers|all the best),?$/i;

/** { head, blocks, tail } of a letter's text. */
export function letterParts(text = "") {
  const parts = String(text).replace(/\r\n/g, "\n").split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean);
  let start = parts.findIndex((p) => GREETING_RE.test(p) && !p.includes("\n"));
  if (start < 0) start = hasHeader(parts) ? 0 : -1;
  let end = parts.length;
  for (let i = parts.length - 1; i > start; i--) if (SIGN_OFF_RE.test(parts[i])) { end = i; break; }
  return { head: parts.slice(0, start + 1).join("\n\n"), blocks: parts.slice(start + 1, end), tail: parts.slice(end).join("\n\n") };
}

/** The letter's text again (empty blocks dropped). */
export function joinLetter({ head = "", blocks = [], tail = "" }) {
  return [head, ...blocks.map((b) => String(b).trim()), tail].filter(Boolean).join("\n\n");
}

/** A block's lines: { kind: "bullet" | "row" | "line", cells }. */
export function blockLines(block = "") {
  return String(block).split("\n").map((l) => {
    const m = l.match(/^[-•]\s+(.*)$/);
    if (m) return { kind: "bullet", cells: [m[1]] };
    const cells = l.split(" | ");
    return cells.length === 2 ? { kind: "row", cells } : { kind: "line", cells: [l] };
  });
}

/** The block's text from its lines (a cell's own " | " would make a new column, so it becomes " / "). */
export function linesBlock(lines = []) {
  return lines
    .map((l) => {
      const cells = l.cells.map((c) => String(c).replace(/\n/g, " ").replace(/ \| /g, " / "));
      return l.kind === "bullet" ? "- " + cells[0] : l.kind === "row" ? cells.join(" | ") : cells[0];
    })
    .join("\n");
}

// The structure a letter template's text has (letter-templates.js content).
const shapeOf = (id) => {
  const c = templateOf(id).content;
  return c.rows ? "rows" : c.projects ? "projects" : c.leadIns ? "leadIns" : "plain";
};

/** "redraw" when the text fits the new template as it is, "rewrite" when the AI must write it again. */
export const templateSwitch = (from, to) => (shapeOf(from) === shapeOf(to) ? "redraw" : "rewrite");
