// Structured resume <-> plain text. The user edits structured sections (Work Experience,
// Education, Projects, Skills). We generate the plain text the AI tailors from and the
// PDF writer renders. Users never have to write this format themselves.

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

const dates = (e) => [e.start, e.end].filter(Boolean).join(" - ");
const joinParts = (...parts) => parts.map((p) => (p || "").trim()).filter(Boolean).join(" | ");

export function hasStructuredResume(p) {
  return !!(p.experience?.length || p.education?.length || p.projects?.length || p.skills?.length);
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
    for (const e of p.education) {
      const degree = [e.degree, e.major && (e.degree ? `in ${e.major}` : e.major)].filter(Boolean).join(" ");
      lines.push("### " + joinParts(degree || e.school, degree ? e.school : "", dates(e)));
      if (e.gpa) lines.push(`- GPA: ${e.gpa}`);
      for (const b of e.bullets || []) if (b.trim()) lines.push("- " + b.trim());
    }
  }
  if (p.experience?.length) {
    lines.push("## Experience");
    for (const e of p.experience) {
      lines.push("### " + joinParts(e.title, e.company, dates(e)));
      for (const b of e.bullets || []) if (b.trim()) lines.push("- " + b.trim());
    }
  }
  if (p.projects?.length) {
    lines.push("## Projects");
    for (const e of p.projects) {
      lines.push("### " + joinParts(e.name, e.tech, dates(e)));
      for (const b of e.bullets || []) if (b.trim()) lines.push("- " + b.trim());
    }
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
export function syncDerived(profile) {
  const p = { ...profile };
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
  const job = p.experience?.find((e) => /present|current|now/i.test(e.end || "")) || p.experience?.[0];
  if (job) {
    p.currentCompany = job.company || p.currentCompany;
    p.currentTitle = job.title || p.currentTitle;
  }
  if (hasStructuredResume(p)) p.resumeText = profileToResumeText(p);
  return p;
}

// Merge AI-parsed resume data into a profile. Empty profile fields get filled; resume
// sections are replaced (the PDF is the source of truth for them).
export function mergeParsedResume(profile, parsed) {
  const p = { ...profile };
  const basics = ["firstName", "lastName", "email", "phone", "city", "state", "country", "linkedin", "github", "website"];
  for (const k of basics) if (!p[k] && parsed[k]) p[k] = String(parsed[k]).trim();
  const arr = (x) => (Array.isArray(x) ? x : []);
  const bullets = (x) => arr(x).map(String).filter((s) => s.trim());
  p.education = arr(parsed.education).map((e) => ({
    school: e.school || "", degree: e.degree || "", major: e.major || "", start: e.start || "", end: e.end || "", gpa: e.gpa || "", bullets: bullets(e.bullets),
  }));
  p.experience = arr(parsed.experience).map((e) => ({
    title: e.title || "", company: e.company || "", location: e.location || "", start: e.start || "", end: e.end || "", bullets: bullets(e.bullets),
  }));
  p.projects = arr(parsed.projects).map((e) => ({
    name: e.name || "", tech: e.tech || "", start: e.start || "", end: e.end || "", bullets: bullets(e.bullets),
  }));
  p.skills = arr(parsed.skills)
    .map((g) => (typeof g === "string" ? { label: "", items: [g] } : { label: g.label || "", items: bullets(g.items) }))
    .filter((g) => g.items.length);
  p.other = arr(parsed.other)
    .map((s) => ({ heading: s.heading || "", items: bullets(s.items) }))
    .filter((s) => s.heading && s.items.length);
  return syncDerived(p);
}
