// A resume as a document: the header, an optional summary, and sections of entries or items, in
// the profile's order. Templates render from it (renderResume in pdf.js), the editor edits it, and
// docToText writes the "## / ### / - " text the AI and older readers use.
//
// Doc = { header: { name, contact: [{ text, href? }] }, summary, sections: [{ key, title,
//   entries?: [{ id, kind, fields, bullets, heading? }], items?: string[], bulleted? }] }
// key: "education" | "experience" | "projects" | "skills" | "other:<i>". An entry read back from
// text (docFromText) keeps its heading parts as written in `heading`, so its text is unchanged.

import { entryLines } from "./resume.js";
import { safeHref } from "./marks.js";

const DEFAULT_ORDER = ["education", "experience", "projects", "skills"];
const TITLES = { education: "Education", experience: "Experience", projects: "Projects", skills: "Skills" };
const FIELDS = ["title", "company", "location", "start", "end", "degree", "major", "school", "gpa", "name", "tech"];
const bare = (s) => String(s || "").replace(/^https?:\/\/(www\.)?/, "").replace(/\/$/, "").trim();
const DOMAIN_RE = /^[\w-]+(\.[\w-]+)+(\/\S*)?$/;

function contactItem(text) {
  if (/^[^\s@|]+@[^\s@|]+\.[^\s@|]+$/.test(text)) return { text, href: safeHref("mailto:" + text) };
  if (DOMAIN_RE.test(text) && /[a-z]/i.test(text)) return { text, href: safeHref("https://" + text) };
  return { text };
}
const clean = (item) => (item.href ? item : { text: item.text });

function entry(kind, e, i) {
  const fields = {};
  for (const k of FIELDS) fields[k] = String(e[k] ?? "");
  const bullets = (e.bullets || []).map((b) => String(b || "").trim()).filter(Boolean);
  return { id: e.id ?? `${kind}:${i}`, kind, fields, bullets };
}

function skillLines(skills) {
  const out = [];
  for (const g of skills) {
    if (typeof g === "string") out.push(g);
    else if (g.items?.length) out.push(g.label ? `${g.label}: ${g.items.join(", ")}` : g.items.join(", "));
  }
  return out;
}

/** The resume document for a profile view (honors summary, sectionOrder and hiddenSections). */
export function resumeDoc(view = {}) {
  const name = [view.firstName, view.lastName].filter(Boolean).join(" ");
  const contact = [view.email, view.phone, [view.city, view.state].filter(Boolean).join(", "), view.linkedin, view.github, view.website]
    .map(bare)
    .filter(Boolean)
    .map((t) => clean(contactItem(t)));
  const byKey = {};
  for (const kind of ["education", "experience", "projects"]) {
    if (view[kind]?.length) byKey[kind] = { key: kind, title: TITLES[kind], entries: view[kind].map((e, i) => entry(kind, e, i)) };
  }
  if (view.skills?.length) byKey.skills = { key: "skills", title: TITLES.skills, items: skillLines(view.skills), bulleted: false };
  const others = [];
  (view.other || []).forEach((s, i) => {
    if (!s.heading || !s.items?.length) return;
    const key = `other:${i}`;
    byKey[key] = { key, title: s.heading, ...(s.id ? { entryId: s.id } : {}), items: s.items.map((b) => String(b).trim()).filter(Boolean), bulleted: true };
    others.push(key);
  });
  const hidden = new Set(view.hiddenSections || []);
  const order = [...new Set([...(view.sectionOrder || []), ...DEFAULT_ORDER, ...others])];
  return {
    header: { name, contact },
    summary: String(view.summary || "").trim(),
    sections: order.filter((k) => byKey[k] && !hidden.has(k)).map((k) => byKey[k]),
  };
}

/** The doc as resume text ("## " sections, "### " entries, "- " bullets), marks kept. */
export function docToText(doc) {
  const lines = [];
  if (doc.header?.name) lines.push(doc.header.name);
  if (doc.header?.contact?.length) lines.push(doc.header.contact.map((c) => c.text).join(" | "));
  if (doc.summary) lines.push(doc.summary);
  for (const s of doc.sections || []) {
    lines.push("## " + s.title);
    for (const e of s.entries || []) {
      if (e.heading) lines.push("### " + e.heading.join(" | "), ...e.bullets.map((b) => "- " + b));
      else lines.push(...entryLines(e.kind, { ...e.fields, bullets: e.bullets }));
    }
    for (const it of s.items || []) lines.push(s.bulleted ? "- " + it : it);
  }
  return lines.join("\n");
}

const keyFor = (title, others) => {
  const k = Object.keys(TITLES).find((key) => TITLES[key].toLowerCase() === title.trim().toLowerCase());
  return k || `other:${others}`;
};

// Fields for an entry read from text: the first part leads, the last is the dates when there are 3+.
function fieldsFromParts(kind, parts) {
  const fields = Object.fromEntries(FIELDS.map((k) => [k, ""]));
  const dates = parts.length >= 3 ? parts[parts.length - 1] : "";
  const middle = parts.slice(1, parts.length >= 3 ? -1 : undefined).join(", ");
  if (kind === "projects") Object.assign(fields, { name: parts[0] || "", tech: middle, start: dates });
  else if (kind === "education") Object.assign(fields, { degree: parts[0] || "", school: middle, start: dates });
  else Object.assign(fields, { title: parts[0] || "", company: middle, start: dates });
  return fields;
}

/**
 * A doc from resume text (an older tailored resume). Blank lines are dropped; a plain line under an
 * entry becomes one of its bullets.
 */
export function docFromText(text) {
  const lines = String(text || "").split(/\r?\n/).filter((l) => l.trim());
  const doc = { header: { name: "", contact: [] }, summary: "", sections: [] };
  let i = 0;
  if (lines[0] && !lines[0].startsWith("#")) doc.header.name = lines[i++];
  if (lines[i] && !lines[i].startsWith("#")) doc.header.contact = lines[i++].split(" | ").map((t) => clean(contactItem(t)));
  const summary = [];
  while (lines[i] && !lines[i].startsWith("## ")) summary.push(lines[i++]);
  doc.summary = summary.join("\n");
  let section = null;
  let current = null;
  let n = 0;
  let others = 0;
  for (; i < lines.length; i++) {
    const l = lines[i];
    if (l.startsWith("## ")) {
      const title = l.slice(3);
      const key = keyFor(title, others);
      if (key.startsWith("other:")) others++;
      section = { key, title, entries: [], items: [] };
      doc.sections.push(section);
      current = null;
    } else if (!section) continue;
    else if (l.startsWith("### ")) {
      const heading = l.slice(4).split(" | ");
      const kind = ["education", "projects"].includes(section.key) ? section.key : "experience";
      current = { id: `t:${n++}`, kind, heading, fields: fieldsFromParts(kind, heading), bullets: [] };
      section.entries.push(current);
    } else if (current) current.bullets.push(l.startsWith("- ") ? l.slice(2) : l);
    else if (!section.items.length) {
      section.bulleted = l.startsWith("- ");
      section.items.push(section.bulleted ? l.slice(2) : l);
    } else section.items.push(section.bulleted && l.startsWith("- ") ? l.slice(2) : l);
  }
  for (const s of doc.sections) {
    if (!s.entries.length) delete s.entries;
    if (!s.items.length) delete s.items;
  }
  return doc;
}
