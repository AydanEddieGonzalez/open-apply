// Structured resume <-> plain text. The user edits structured sections (Work Experience,
// Education, Projects, Skills). We generate the plain text the AI tailors from and the
// PDF writer renders. Users never have to write this format themselves.

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

const dates = (e) => [e.start, e.end].filter(Boolean).join(" - ");
const joinParts = (...parts) => parts.map((p) => (p || "").trim()).filter(Boolean).join(" | ");

export function hasStructuredResume(p) {
  return !!(p.experience?.length || p.education?.length || p.projects?.length || p.skills?.length);
}

// One entry's lines in the resume text format: its "### " heading, then its bullets. kind is the
// section: "education", "experience", or "projects". Shared with the CV-built resume (tailor.js).
export function entryLines(kind, e) {
  const bullets = (e.bullets || []).filter((b) => String(b || "").trim()).map((b) => "- " + String(b).trim());
  if (kind === "education") {
    const degree = [e.degree, e.major && (e.degree ? `in ${e.major}` : e.major)].filter(Boolean).join(" ");
    return ["### " + joinParts(degree || e.school, degree ? e.school : "", dates(e)), ...(e.gpa ? [`- GPA: ${e.gpa}`] : []), ...bullets];
  }
  if (kind === "projects") return ["### " + joinParts(e.name, e.tech, dates(e)), ...bullets];
  return ["### " + joinParts(e.title, e.company, dates(e)), ...bullets];
}

export function profileToResumeText(p) {
  const lines = [];
  const name = [p.firstName, p.lastName].filter(Boolean).join(" ");
  if (name) lines.push(name);
  const contact = [p.email, p.phone, [p.city, p.state].filter(Boolean).join(", "), p.linkedin, p.github, p.website]
    .map((s) => (s || "").replace(/^https?:\/\/(www\.)?/, "").replace(/\/$/, ""))
    .filter(Boolean);
  if (contact.length) lines.push(contact.join(" | "));

  if (p.education?.length) {
    lines.push("## Education");
    for (const e of p.education) lines.push(...entryLines("education", e));
  }
  if (p.experience?.length) {
    lines.push("## Experience");
    for (const e of p.experience) lines.push(...entryLines("experience", e));
  }
  if (p.projects?.length) {
    lines.push("## Projects");
    for (const e of p.projects) lines.push(...entryLines("projects", e));
  }
  if (p.skills?.length) {
    lines.push("## Skills");
    for (const g of p.skills) {
      if (typeof g === "string") lines.push(g);
      else if (g.items?.length) lines.push(g.label ? `${g.label}: ${g.items.join(", ")}` : g.items.join(", "));
    }
  }
  for (const s of p.other || []) {
    if (!s.heading || !s.items?.length) continue;
    lines.push("## " + s.heading);
    for (const b of s.items) if (b.trim()) lines.push("- " + b.trim());
  }
  return lines.join("\n");
}

// Keep the flat autofill fields (school, degree, current title, ...) in step with the
// structured sections, and regenerate resumeText. Returns a new profile object.
// prev: the profile before this edit, so content the user just deleted doesn't linger in the
// derived fields (which have no editor of their own).
export function syncDerived(profile, prev = null) {
  const p = { ...profile };
  if (prev?.education?.length && !p.education?.length) {
    for (const k of ["school", "degree", "major", "gpa", "gradMonth", "gradYear"]) p[k] = "";
  }
  if (prev && hasStructuredResume(prev) && !hasStructuredResume(p)) p.resumeText = "";
  const edu = p.education?.[0];
  if (edu) {
    p.school = edu.school || p.school;
    p.degree = edu.degree || p.degree;
    p.major = edu.major || p.major;
    p.gpa = edu.gpa || p.gpa;
    const m = (edu.end || "").match(/([A-Za-z]+)?\.?\s*(\d{4})/);
    if (m) {
      p.gradYear = m[2];
      const month = m[1] && MONTHS.find((x) => x.toLowerCase().startsWith(m[1].toLowerCase().slice(0, 3)));
      if (month) p.gradMonth = month;
    }
  }
  // Only a job that hasn't ended is "current". A past job must never answer "Current employer".
  if (p.experience?.length || prev?.experience?.length) {
    const job = (p.experience || []).find((e) => /\b(present|current|now)\b/i.test(e.end || ""));
    p.currentCompany = job?.company || "";
    p.currentTitle = job?.title || "";
  }
  if (hasStructuredResume(p)) p.resumeText = profileToResumeText(p);
  return p;
}

// The name and contact lines above the first section.
export function resumeHead(text = "") {
  const i = text.search(/^## /m);
  return (i >= 0 ? text.slice(0, i) : "").trim();
}

// A resume with its name and contact lines replaced by head's. Unchanged when it has no sections.
export function withResumeHead(text = "", head = "") {
  const i = text.search(/^## /m);
  if (i < 0 || !head.trim()) return text;
  return head.trim() + "\n" + text.slice(i);
}

// Checks the AI's tailored resume before it can be uploaded anywhere. Strips code fences and chat
// preambles ("Here's your tailored resume:"), splits off the notes, and throws when the result is
// empty or clearly incomplete, so autofill falls back to the base resume instead.
export function cleanTailoredResume(out, masterText = "") {
  const [resumePart, notesPart = ""] = String(out || "").split("=== NOTES ===");
  let lines = resumePart.replace(/```[a-z]*\n?/gi, "").split(/\r?\n/);
  // Drop chatter before the first real resume line (the name, or the first section).
  const masterName = (masterText.split("\n").find((l) => l.trim()) || "").trim().toLowerCase();
  let start = lines.findIndex((l) => masterName && l.trim().replace(/^[#*\s]+|\*+$/g, "").toLowerCase() === masterName);
  if (start < 0) start = lines.findIndex((l) => l.trim() && !/:\s*$/.test(l.trim()) && !/^(here|sure|below|certainly|of course)\b/i.test(l.trim()));
  lines = start > 0 ? lines.slice(start) : lines;
  // A markdown "# Name" heading becomes the plain name line the PDF writer expects.
  if (lines[0] && /^#\s/.test(lines[0])) lines[0] = lines[0].replace(/^#\s+/, "");
  const text = lines.join("\n").trim();

  const sections = (text.match(/^## /gm) || []).length;
  const masterSections = (masterText.match(/^## /gm) || []).length;
  const tooShort = masterText.length > 600 && text.length < masterText.length * 0.35;
  if (!text || (masterSections && !sections) || tooShort) {
    throw new Error("The tailored resume came back incomplete, so your base resume is used instead.");
  }
  return { text, notes: notesPart.trim() };
}

// Merge AI-parsed resume data into a profile. Empty profile fields get filled; resume
// sections are replaced (the PDF is the source of truth for them).
// The sections of an AI-read resume or CV, cleaned into the profile's shapes. Shared by the resume
// import (mergeParsedResume) and the CV import (profile.cv).
export function sectionsFromParsed(parsed = {}) {
  const arr = (x) => (Array.isArray(x) ? x : []);
  const bullets = (x) => arr(x).map(String).filter((s) => s.trim());
  return {
    education: arr(parsed.education).map((e) => ({
      school: e.school || "", degree: e.degree || "", major: e.major || "", start: e.start || "", end: e.end || "", gpa: e.gpa || "", bullets: bullets(e.bullets),
    })),
    experience: arr(parsed.experience).map((e) => ({
      title: e.title || "", company: e.company || "", location: e.location || "", start: e.start || "", end: e.end || "", bullets: bullets(e.bullets),
    })),
    projects: arr(parsed.projects).map((e) => ({
      name: e.name || "", tech: e.tech || "", start: e.start || "", end: e.end || "", bullets: bullets(e.bullets),
    })),
    skills: arr(parsed.skills)
      .map((g) => (typeof g === "string" ? { label: "", items: [g] } : { label: g.label || "", items: bullets(g.items) }))
      .filter((g) => g.items.length),
    other: arr(parsed.other)
      .map((s) => ({ heading: s.heading || "", items: bullets(s.items) }))
      .filter((s) => s.heading && s.items.length),
  };
}

export function mergeParsedResume(profile, parsed) {
  const p = { ...profile };
  const basics = ["firstName", "lastName", "email", "phone", "city", "state", "country", "linkedin", "github", "website"];
  for (const k of basics) if (!p[k] && parsed[k]) p[k] = String(parsed[k]).trim();
  const s = sectionsFromParsed(parsed);
  Object.assign(p, s, { skills: keepOwnSkills(s.skills, profile.skills) });
  return syncDerived(p);
}

// Skills already in the profile that the newly read resume doesn't list (ones the user added by
// hand) are kept: in the group with the same label, or in their own group.
export function keepOwnSkills(parsed, existing) {
  const key = (s) => String(s || "").trim().toLowerCase();
  const have = new Set(parsed.flatMap((g) => g.items.map(key)));
  const out = parsed.map((g) => ({ ...g, items: [...g.items] }));
  for (const g of Array.isArray(existing) ? existing : []) {
    const group = typeof g === "string" ? { label: "", items: [g] } : g;
    const extra = (group.items || []).filter((s) => key(s) && !have.has(key(s)));
    if (!extra.length) continue;
    extra.forEach((s) => have.add(key(s)));
    const same = out.find((x) => key(x.label) === key(group.label));
    if (same) same.items.push(...extra);
    else out.push({ label: group.label || "", items: extra });
  }
  return out;
}
