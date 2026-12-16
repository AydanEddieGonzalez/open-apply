// Resume templates, single column only (they read cleanly in applicant tracking systems). Each is
// an id, a name, a one-line blurb, and a look that renderResume (pdf.js) draws:
//   font: the family it starts in; fonts: the ones the editor offers ("cmu" is the bundled CMU Serif)
//   size / floor: the base size, and the smallest "Fit to one page" may step down to
//   margins: { x, top, bottom } in points
//   name: "centered-caps" (small caps) | "centered" (bold) | "left" (bold)
//   sectionTitle: "smallcaps-rule" | "rule" (bold capitals over a rule) | "bold" | "light" (gray capitals)
//   heading: "two-line" (title and dates, then company and location in italics) | "one-line"
//   leading: line height per point of size; bulletGap / entryGap: extra points after a bullet / entry
//   rule: a rule under bold section titles; linkStyle: "underline" | "plain"

export const RESUME_TEMPLATES = [
  {
    id: "jakes",
    name: "Jake's",
    blurb: "The classic LaTeX look: serif, small caps, two-line headings",
    look: { font: "cmu", fonts: ["cmu"], size: 11, floor: 9, margins: { x: 40, top: 36, bottom: 36 }, name: "centered-caps", sectionTitle: "smallcaps-rule", heading: "two-line", leading: 1.2, bulletGap: 0, entryGap: 2, rule: true, linkStyle: "underline" },
  },
  {
    id: "classic",
    name: "Classic",
    blurb: "Times, centered name, rules under section titles",
    look: { font: "times", fonts: ["times", "cmu", "helvetica"], size: 10.5, floor: 8.5, margins: { x: 50, top: 48, bottom: 48 }, name: "centered", sectionTitle: "rule", heading: "one-line", leading: 1.28, bulletGap: 0, entryGap: 0, rule: true, linkStyle: "plain" },
  },
  {
    id: "modern",
    name: "Modern",
    blurb: "Helvetica, name on the left, bold section titles",
    look: { font: "helvetica", fonts: ["helvetica", "times"], size: 10.5, floor: 8.5, margins: { x: 50, top: 48, bottom: 48 }, name: "left", sectionTitle: "bold", heading: "one-line", leading: 1.28, bulletGap: 0, entryGap: 1, rule: true, linkStyle: "plain" },
  },
  {
    id: "compact",
    name: "Compact",
    blurb: "Smaller and tighter, for a lot of experience",
    look: { font: "helvetica", fonts: ["helvetica", "times"], size: 9.5, floor: 8, margins: { x: 40, top: 36, bottom: 36 }, name: "left", sectionTitle: "bold", heading: "one-line", leading: 1.18, bulletGap: 0, entryGap: 0, rule: true, linkStyle: "plain" },
  },
  {
    id: "minimal",
    name: "Minimal",
    blurb: "No rules, more space, light section titles",
    look: { font: "helvetica", fonts: ["helvetica", "times"], size: 10.5, floor: 9, margins: { x: 60, top: 56, bottom: 56 }, name: "left", sectionTitle: "light", heading: "one-line", leading: 1.4, bulletGap: 1.5, entryGap: 3, rule: false, linkStyle: "plain" },
  },
];

const BY_ID = Object.fromEntries(RESUME_TEMPLATES.map((t) => [t.id, t]));

/** The template with this id; an unknown id gets Modern. */
export const resumeTemplate = (id) => BY_ID[id] || BY_ID.modern;

/** The template for a profile with none set: serif resumes get Classic, others Modern. */
export const defaultTemplateFor = (font) => (font === "times" ? "classic" : "modern");
