// Cover letter templates: each one sets what the AI writes (the shape) and how the PDF looks.
// Pure data plus a few helpers, shared by the background (prompt, assembly, PDF) and the option
// forms in the dashboard and the side panel.
//
// content:
//   guide       what the AI writes, in the prompt's words
//   paragraphs  [min, max] paragraphs
//   bullets     [min, max] proof bullets, placed after paragraph `bulletsAfter`
//   rows        a "What you need | What I bring" table, [min, max] rows, after paragraph 0
//   projects    1-2 project blocks (name, link, what it shows), after paragraph 0
//   leadIns     each body paragraph starts with a short "Lead-in: " in bold
//   length      the default length for this template
// look:
//   header      "left" (big name, "Cover Letter" label, rule), "centered", "split" (name left, contact
//               right), "minimal", or "sidebar" (name, contact, skills in a left column)
//   font        a PDF family, or null for the resume's own font
//   size        body text size
//   leading     line height as a multiple of size (default 1.3)
//   rule        false: no rule under a centered header

export const TEMPLATES = [
  {
    id: "classic",
    name: "Classic",
    blurb: "Traditional paragraphs, centered header",
    content: { guide: "A traditional letter: an opening, two proof paragraphs, and a closing.", paragraphs: [4, 4], length: "standard" },
    look: { header: "centered", font: "times", size: 11.5 },
  },
  {
    id: "modern",
    name: "Modern",
    blurb: "Paragraphs with a few skimmable bullets",
    content: { guide: "An opening, one or two proof paragraphs, and a closing, with optional bullets for a reader who skims.", paragraphs: [3, 4], bullets: [0, 4], bulletsAfter: 1, length: "standard" },
    look: { header: "left", font: null, size: 11 },
  },
  {
    id: "bullets",
    name: "Bullet highlights",
    blurb: "Short intro, then your top proof points",
    content: { guide: "A short intro paragraph, then 3 to 5 bullets with the strongest proof points, then a short closing paragraph. Bullets are one line each and don't copy the resume word for word.", paragraphs: [2, 2], bullets: [3, 5], bulletsAfter: 0, length: "standard" },
    look: { header: "split", font: null, size: 11 },
  },
  {
    id: "tformat",
    name: "T-format",
    blurb: "Their needs next to your match, in a table",
    content: { guide: "A short intro paragraph, then a two-column table matching the posting's top requirements to the candidate's proof, then a short closing paragraph.", paragraphs: [2, 2], rows: [3, 5], length: "standard" },
    look: { header: "split", font: null, size: 11 },
  },
  {
    id: "problem",
    name: "Problem-solution",
    blurb: "Names a challenge and how you'd help",
    content: { guide: "Name one real challenge or goal the posting describes, then how the candidate would tackle it, then proof they've done similar work, then a closing. Every paragraph after the opening starts with a 2-4 word lead-in and a colon, like \"The challenge: \" or \"How I'd help: \".", paragraphs: [4, 4], leadIns: true, length: "standard" },
    look: { header: "left", font: null, size: 11 },
  },
  {
    id: "story",
    name: "Story",
    blurb: "Opens with a real moment from your work",
    content: { guide: "Open with one short, real moment from the candidate's resume (a project, a problem they solved), then connect it to this role and company, then a closing. Only use events the resume supports.", paragraphs: [3, 4], length: "standard" },
    look: { header: "centered", font: "times", size: 11.5, leading: 1.5, rule: false },
  },
  {
    id: "short",
    name: "Short and direct",
    blurb: "About 150 words, easy to read in an email",
    content: { guide: "Three tight paragraphs: who they are and the role, the single strongest proof, and a one-line next step with thanks.", paragraphs: [3, 3], length: "short" },
    look: { header: "minimal", font: null, size: 11 },
  },
  {
    id: "sidebar",
    name: "Sidebar",
    blurb: "Contact and skills in a side column",
    content: { guide: "An opening, one or two proof paragraphs, and a closing.", paragraphs: [3, 4], length: "standard" },
    look: { header: "sidebar", font: null, size: 10.5 },
  },
  {
    id: "projects",
    name: "Project spotlight",
    blurb: "Features one or two of your projects",
    content: { guide: "A short intro paragraph, then one or two of the candidate's real projects (from the resume) that fit this job best, each with what it shows about them, then a closing paragraph.", paragraphs: [2, 2], projects: true, length: "standard" },
    look: { header: "minimal", font: null, size: 11 },
  },
];

export const TEMPLATE_IDS = TEMPLATES.map((t) => t.id);
export const templateOf = (id) => TEMPLATES.find((t) => t.id === id) || TEMPLATES.find((t) => t.id === "modern");

export const HEADER_ITEMS = [
  ["email", "Email"],
  ["phone", "Phone"],
  ["location", "Location"],
  ["linkedin", "LinkedIn"],
  ["github", "GitHub"],
  ["website", "Website"],
];

export const LENGTHS = {
  short: { label: "Short", words: "120-180" },
  standard: { label: "Standard", words: "250-350" },
  detailed: { label: "Detailed", words: "350-450" },
};

export const TONES = {
  formal: { label: "Formal", prompt: "Formal and polished, but still plain and specific.", signOff: "Sincerely," },
  warm: { label: "Warm", prompt: "Warm and personable, like a thoughtful note to a person.", signOff: "Best," },
  direct: { label: "Direct", prompt: "Direct and confident: short sentences, no filler.", signOff: "Thanks," },
};

export const LETTER_DEFAULTS = {
  template: "modern",
  header: { email: true, phone: true, location: false, linkedin: true, github: false, website: false },
  length: "standard",
  tone: "warm",
};

// Saved options (settings.letter) plus this letter's choices, checked. focus and mention are per
// letter and never saved.
export function letterOptions(saved = {}, override = {}) {
  const o = { ...LETTER_DEFAULTS, ...(saved || {}), ...(override || {}) };
  const header = { ...LETTER_DEFAULTS.header, ...(saved?.header || {}), ...(override?.header || {}) };
  // A length given with the options, else the template's own (Short and direct is short).
  const length = override?.length ?? saved?.length;
  return {
    template: templateOf(o.template).id,
    header: Object.fromEntries(HEADER_ITEMS.map(([k]) => [k, !!header[k]])),
    length: LENGTHS[length] ? length : templateOf(o.template).content.length,
    tone: TONES[o.tone] ? o.tone : LETTER_DEFAULTS.tone,
    focus: (Array.isArray(o.focus) ? o.focus : []).map((s) => String(s || "").trim()).filter(Boolean).slice(0, 8),
    mention: String(o.mention || "").trim().slice(0, 300),
  };
}

// What gets saved as the next letter's defaults.
export const savedLetterOptions = ({ template, header, length, tone }) => ({ template, header, length, tone });

// "Focus on" choices from the structured resume: jobs, projects, and skills.
export function focusChoices(profile = {}) {
  const out = [];
  for (const e of profile.experience || []) {
    const label = [e.title, e.company].filter(Boolean).join(", ");
    if (label) out.push({ kind: "Experience", label });
  }
  for (const e of profile.projects || []) if (e.name) out.push({ kind: "Projects", label: e.name });
  const skills = (profile.skills || []).flatMap((g) => (typeof g === "string" ? g.split(/,\s*/) : g.items || []));
  for (const s of [...new Set(skills.map((x) => String(x).trim()).filter(Boolean))].slice(0, 16)) out.push({ kind: "Skills", label: s });
  return out;
}

const bare = (s) => String(s || "").trim().replace(/^https?:\/\/(www\.)?/, "").replace(/\/$/, "");

// The letter's header lines from the profile: the name, then the chosen contact items joined by
// " | ". [] when the profile has no name (the caller falls back to the resume's own header).
export function letterHeader(profile = {}, header = LETTER_DEFAULTS.header) {
  const name = [profile.firstName, profile.lastName].filter(Boolean).join(" ").trim();
  if (!name) return [];
  const value = {
    email: profile.email,
    phone: profile.phone,
    location: [profile.city, profile.state].filter(Boolean).join(", "),
    linkedin: bare(profile.linkedin),
    github: bare(profile.github),
    website: bare(profile.website),
  };
  const items = HEADER_ITEMS.filter(([k]) => header?.[k]).map(([k]) => String(value[k] || "").trim()).filter(Boolean);
  return items.length ? [name, items.join(" | ")] : [name];
}

// Top skills for the sidebar column.
export function sidebarSkills(profile = {}) {
  return focusChoices(profile).filter((c) => c.kind === "Skills").map((c) => c.label).slice(0, 8);
}
