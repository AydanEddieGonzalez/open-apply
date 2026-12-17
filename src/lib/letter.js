// Cover letters, put together per template (letter-templates.js): the header, the date, the person
// and company, a salutation, the AI's paragraphs with the template's bullets, table rows, or project
// blocks, then the tone's sign-off and the name. The AI writes only the body; the rest is added
// here, so the format always holds.
//
// Plain-text conventions the PDF layout reads back (so hand edits keep the look):
// - "- " lines are bullets
// - a T-format table is a block of "need | proof" lines under a "What you need | What I bring" row
// - a project block is its name, an optional link line, then what it shows

import { resumeHead } from "./resume.js";
import { escapeMarks, stripMarks } from "./marks.js";
import { letterOptions, letterHeader, templateOf, TONES } from "./letter-templates.js";

const KIND_ORDER = ["hiring-manager", "recruiter", "team"];

// "Dear <name>," for a person the user is writing to about this job (Outreach), or a name the AI
// read in the posting (only if it's really there, so it can't be invented). Otherwise the team, or
// the hiring manager when the company isn't known.
// The person the letter is to, or "" when there's no one known.
export function recipientName({ job = {}, contacts = [], salutationName = "" } = {}) {
  for (const kind of KIND_ORDER) {
    const c = (contacts || []).find((x) => x?.kind === kind && String(x.name || "").trim());
    if (c) return c.name.trim();
  }
  const name = String(salutationName || "").trim();
  // The whole name, as its own words ("Sam" isn't in "Samsung").
  const esc = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\s+/g, "\\s+");
  return name && new RegExp(`(^|[^\\p{L}\\p{N}])${esc}(?![\\p{L}\\p{N}])`, "iu").test(String(job.description || "")) ? name : "";
}

export function salutation(opts = {}) {
  const name = recipientName(opts);
  if (name) return `Dear ${name},`;
  const company = String(opts.job?.company || "").trim();
  return company ? `Dear ${company} Hiring Team,` : "Dear Hiring Manager,";
}

// A letter without its header (hasHeader, the same rule letterToPdf uses), as plain text (no
// formatting marks). For a form's cover letter text box; works on hand-edited letters too.
export function letterBody(text = "") {
  const parts = String(text).split(/\n\s*\n/);
  const body = hasHeader(parts) ? parts.slice(1).join("\n\n").trim() : String(text).trim();
  return body.split("\n").map(stripMarks).join("\n");
}

// The AI's words as letter text: a **bold** pair it added is dropped, any other * _ [ stays literal.
const literal = (s) => escapeMarks(String(s).replace(/\*\*([^*\n]+)\*\*/g, "$1"));

export const DATE_RE = /^(January|February|March|April|May|June|July|August|September|October|November|December) \d{1,2}, \d{4}$/;
// The first block is the header when its second line is a contact line, or when the next block is
// the date (a header with only the name, or one contact item and no " | ").
export function hasHeader(parts) {
  const head = (parts[0] || "").split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  if (head.length >= 2 && /@| \| /.test(head[1])) return true;
  return head.length >= 1 && head.length <= 3 && DATE_RE.test(String(parts[1] || "").trim());
}

// out: the AI's { salutationName, paragraphs, bullets, rows, projects }. options: letterOptions().
// text: the whole letter (what the PDF shows); body: without the header lines, for a form's text box.
// Laid out like a business letter: header, the date, the person (when known) and company, the
// greeting, the body, the sign-off and the name on its own line.
export function assembleLetter({ profile = {}, job = {}, contacts = [], out = {}, now = Date.now(), options = {} }) {
  const o = letterOptions(options);
  const c = templateOf(o.template).content;
  // A greeting or sign-off the AI wrote anyway is dropped: both are added here.
  const greeting = /^(dear|hi|hello|to whom)\b[^\n]{0,60},?$/i;
  const signOff = /^(best|sincerely|regards|best regards|kind regards|thanks|thank you|warmly|cheers),?(\s*\n[^\n]{0,60})?$/i;
  const clean = (x) => String(x || "").replace(/\s+/g, " ").trim();
  const cell = (x) => clean(x).replace(/\|/g, "/");
  const paragraphs = (out.paragraphs || []).map((p) => String(p || "").trim()).filter((p) => p && !greeting.test(p) && !signOff.test(p)).map(literal);
  const bullets = c.bullets ? (out.bullets || []).map((b) => clean(b).replace(/^[-•]\s*/, "")).filter(Boolean).slice(0, c.bullets[1]).map(literal) : [];
  const rows = c.rows ? (out.rows || []).map((r) => [cell(r?.need), cell(r?.proof)]).filter(([n, p]) => n && p).slice(0, c.rows[1]).map((r) => r.map(literal)) : [];
  const projects = c.projects ? (out.projects || []).map((p) => ({ name: clean(p?.name), link: realLink(p?.link, profile), text: clean(p?.text) })).filter((p) => p.name && p.text && realProject(p.name, profile)).slice(0, 2).map((p) => ({ ...p, name: literal(p.name), text: literal(p.text) })) : [];

  const who = { job, contacts, salutationName: out.salutationName };
  const date = new Date(now).toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric" });
  const to = [recipientName(who), String(job.company || "").trim()].filter(Boolean).join("\n");
  const parts = [date, ...(to ? [to] : []), salutation(who)];
  const extras = [];
  if (bullets.length) extras.push({ after: c.bulletsAfter ?? 1, blocks: [bullets.map((b) => "- " + b).join("\n")] });
  if (rows.length) extras.push({ after: 0, blocks: [["What you need | What I bring", ...rows.map((r) => r.join(" | "))].join("\n")] });
  if (projects.length) extras.push({ after: 0, blocks: projects.map((p) => [p.name, p.link, p.text].filter(Boolean).join("\n")) });
  // Each extra goes after its paragraph, or before the closing when there are fewer paragraphs.
  const at = (e) => Math.min(e.after, Math.max(paragraphs.length - 2, 0));
  paragraphs.forEach((p, i) => {
    parts.push(p);
    for (const e of extras) if (i === at(e)) parts.push(...e.blocks);
  });
  if (!paragraphs.length) for (const e of extras) parts.push(...e.blocks);
  const name = [profile.firstName, profile.lastName].filter(Boolean).join(" ");
  parts.push(TONES[o.tone].signOff);
  if (name) parts.push(name);
  const body = parts.join("\n\n");
  const headLines = letterHeader(profile, o.header);
  // The resume's own header when the profile has no name or contact fields at all (a pasted resume).
  const hasContact = ["email", "phone", "city", "linkedin", "github", "website"].some((k) => String(profile[k] || "").trim());
  const head = headLines.length && hasContact ? headLines.join("\n") : resumeHead(profile.resumeText || "") || headLines.join("\n");
  return { text: head ? `${head}\n\n${body}` : body, body };
}

const escRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// A project the AI named, kept only when it's one of the candidate's: a project entry, or a whole
// phrase in the resume text.
function realProject(name, profile = {}) {
  const n = name.toLowerCase();
  if ((profile.projects || []).some((p) => String(p?.name || "").trim().toLowerCase() === n)) return true;
  return new RegExp(`(^|[^\\p{L}\\p{N}])${escRe(name)}(?![\\p{L}\\p{N}])`, "iu").test(String(profile.resumeText || ""));
}

// A project link the AI gave, kept only when it's in the candidate's own materials, whole: a
// shortened "github.com/ann" doesn't pass because "github.com/annlee" is there.
function realLink(link, profile = {}) {
  const bare = (s) => String(s || "").trim().replace(/^https?:\/\/(www\.)?/i, "").replace(/\/$/, "");
  const l = bare(link).toLowerCase();
  if (l.length < 4 || /\s/.test(l)) return "";
  const mine = [profile.github, profile.website, profile.linkedin, profile.resumeText, profile.extraContext].map((x) => String(x || "").toLowerCase()).join(" ");
  return new RegExp(`${escRe(l)}(?=$|[\\s/|)])`).test(mine) ? bare(link) : "";
}

