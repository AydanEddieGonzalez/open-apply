// Cover letters in a fixed format: the resume's header, a salutation, an opening, one or two
// "value and proof" paragraphs (with optional bullets), a closing, and "Best," with the name. The AI
// writes only the paragraphs and bullets; the rest is put together here, so the format always holds.

import { resumeHead } from "./resume.js";

const KIND_ORDER = ["hiring-manager", "recruiter", "team"];

// "Dear <name>," for a person the user is writing to about this job (Outreach), or a name the AI
// read in the posting (only if it's really there, so it can't be invented). Otherwise the team, or
// the hiring manager when the company isn't known.
export function salutation({ job = {}, contacts = [], salutationName = "" } = {}) {
  for (const kind of KIND_ORDER) {
    const c = (contacts || []).find((x) => x?.kind === kind && String(x.name || "").trim());
    if (c) return `Dear ${c.name.trim()},`;
  }
  const name = String(salutationName || "").trim();
  // The whole name, as its own words ("Sam" isn't in "Samsung").
  const esc = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\s+/g, "\\s+");
  if (name && new RegExp(`(^|[^\\p{L}\\p{N}])${esc}(?![\\p{L}\\p{N}])`, "iu").test(String(job.description || ""))) return `Dear ${name},`;
  const company = String(job.company || "").trim();
  return company ? `Dear ${company} Hiring Team,` : "Dear Hiring Manager,";
}

// A letter without its header (the first block, when its second line is a contact line, the same
// rule letterToPdf uses). For a form's cover letter text box; works on hand-edited letters too.
export function letterBody(text = "") {
  const parts = String(text).split(/\n\s*\n/);
  const head = (parts[0] || "").split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  return head.length >= 2 && /@| \| /.test(head[1]) ? parts.slice(1).join("\n\n").trim() : String(text).trim();
}

// out: the AI's { salutationName, paragraphs, bullets }. text: the whole letter (what the PDF shows);
// body: without the header lines, for a form's cover letter text box.
export function assembleLetter({ profile = {}, job = {}, contacts = [], out = {} }) {
  // A greeting or sign-off the AI wrote anyway is dropped: both are added here.
  const greeting = /^(dear|hi|hello|to whom)\b[^\n]{0,60},?$/i;
  const signOff = /^(best|sincerely|regards|best regards|thanks|thank you|warmly|cheers),?(\s*\n[^\n]{0,60})?$/i;
  const paragraphs = (out.paragraphs || []).map((p) => String(p || "").trim()).filter((p) => p && !greeting.test(p) && !signOff.test(p));
  const bullets = (out.bullets || []).map((b) => String(b || "").replace(/^[-•]\s*/, "").trim()).filter(Boolean).slice(0, 4);
  const parts = [salutation({ job, contacts, salutationName: out.salutationName })];
  paragraphs.forEach((p, i) => {
    parts.push(p);
    if (i === 1 && bullets.length) parts.push(bullets.map((b) => "- " + b).join("\n"));
  });
  const name = [profile.firstName, profile.lastName].filter(Boolean).join(" ");
  parts.push(`Best,\n${name}`.trim());
  const body = parts.join("\n\n");
  const head = resumeHead(profile.resumeText || "");
  return { text: head ? `${head}\n\n${body}` : body, body };
}
