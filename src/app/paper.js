// Paper sketches: a small page drawn from a resume doc or a letter's text, in the template's look
// (name style, section titles, one- or two-line headings, serif or sans). Shared by Documents and
// the side panel. Plain DOM, no helpers, so any page can import it. Styles: paper.css.

import { headingOf } from "../lib/pdf.js";
import { stripMarks } from "../lib/marks.js";

function el(tag, cls, ...kids) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  for (const k of kids.flat()) if (k != null && k !== false && k !== "") e.append(k instanceof Node ? k : String(k));
  return e;
}

const FONT_CLASS = { cmu: "pp-serif", times: "pp-serif", helvetica: "pp-sans" };

/** A resume doc in a template's look ({ name, sectionTitle, heading, font }). */
export function resumePaper(doc, look, font = look.font) {
  const p = el("div", `paper built-paper ${FONT_CLASS[font] || "pp-serif"} pp-name-${look.name} pp-sec-${look.sectionTitle}`);
  const { name = "", contact = [] } = doc.header || {};
  if (name) p.append(el("div", "pp-name", name));
  if (contact.length) p.append(el("div", "pp-contact", contact.map((c) => c.text).join(" | ")));
  if (doc.summary) p.append(el("div", "pp-line", stripMarks(doc.summary)));
  const row = (cls, left, right) => el("div", cls, el("span", "", left), right ? el("span", "pp-when", right) : null);
  for (const s of doc.sections || []) {
    p.append(el("div", "pp-sec", s.title));
    for (const e of s.entries || []) {
      const hd = headingOf(e);
      if (look.heading === "two-line" && e.kind !== "projects" && hd.secondary) {
        p.append(row("pp-entry", hd.primary, hd.dates), row("pp-entry pp-sub", hd.secondary, hd.location));
      } else {
        const lead = e.kind === "projects" && hd.secondary ? [hd.primary, el("i", "pp-tech", " | " + hd.secondary)] : [hd.primary, hd.secondary].filter(Boolean).join(", ");
        p.append(row("pp-entry", lead, hd.dates));
      }
      for (const b of e.bullets || []) p.append(el("div", "pp-bullet", stripMarks(b)));
    }
    for (const it of s.items || []) {
      const t = stripMarks(it);
      const m = !s.bulleted && /^([^:]{1,40}):\s+(.+)$/.exec(t);
      p.append(s.bulleted ? el("div", "pp-bullet", t) : el("div", "pp-line", m ? [el("b", "", m[1] + ": "), m[2]] : t));
    }
  }
  return p;
}

/** A letter's text as a page: header lines, then paragraphs. Bullets and T-format rows stay lines. */
export function letterPaper(text, { font = "times", header = "left" } = {}) {
  const p = el("div", `paper letter-paper ${FONT_CLASS[font] || "pp-serif"} pp-head-${header}`);
  const blocks = String(text || "").split(/\n\s*\n/).map((b) => b.split("\n").map((l) => stripMarks(l).trim()).filter(Boolean)).filter((b) => b.length);
  blocks.forEach((lines, i) => {
    const b = el("div", i === 0 && lines.length <= 4 && lines[0].length < 60 ? "pp-lhead" : "pp-para");
    lines.forEach((l, j) => b.append(el("div", i === 0 && j === 0 && b.className === "pp-lhead" ? "pp-lname" : "", l)));
    p.append(b);
  });
  return p;
}
