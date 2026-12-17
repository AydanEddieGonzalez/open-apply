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
// tailored copy).

import { resumeDoc } from "../../lib/resume-doc.js";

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
  } else if (["field", "bullet", "addBullet", "removeBullet", "moveEntry", "removeEntry"].includes(t)) {
    const at = findInDoc(next, edit.entryId);
    if (!at) return next;
    const { section, i, entry } = at;
    if (!entry) {
      if (t !== "field") section.items = listEdit(section.items, edit);
    } else if (t === "field") entry.fields = { ...entry.fields, [edit.field]: edit.value };
    else if (t === "moveEntry") section.entries = swap(section.entries, i, i + edit.dir);
    else if (t === "removeEntry") section.entries = section.entries.filter((_, k) => k !== i);
    else entry.bullets = listEdit(entry.bullets, edit);
  }
  return next;
}
