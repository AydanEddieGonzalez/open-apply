// Tailoring a resume to a job, two ways (pure: the AI calls are in background.js).
//
// Structure-locked (default): the resume keeps its sections, entries, order, header, and number of
// bullets. Only the bullets of Experience and Projects entries are rewritten, and the resume never
// grows past the pages it already had.
//
// From the CV (settings.tailorFromCv): the AI ranks every CV entry for the job, and this file builds
// the resume in that order, measuring the real layout, until exactly one page is full. The header
// and all of Education always come first. Every bullet comes from the CV (the AI may rephrase it).

import { profileToResumeText, entryLines, resumeHead } from "./resume.js";
import { resumeLayoutInfo } from "./pdf.js";

const clean = (bullets) => (Array.isArray(bullets) ? bullets.map((b) => String(b ?? "").trim()) : []);

// ---------- Structure-locked ----------

// The entries whose bullets may be rewritten: Experience and Projects.
export function tailorEntries(profile) {
  return [
    ...(profile.experience || []).map((e, i) => ({ id: `exp:${i}`, heading: [e.title, e.company].filter(Boolean).join(" | "), bullets: e.bullets || [] })),
    ...(profile.projects || []).map((e, i) => ({ id: `proj:${i}`, heading: [e.name, e.tech].filter(Boolean).join(" | "), bullets: e.bullets || [] })),
  ];
}

const slot = (id) => {
  const m = /^(exp|proj):(\d+)$/.exec(String(id || ""));
  return m ? { key: m[1] === "exp" ? "experience" : "projects", i: Number(m[2]) } : null;
};

// A copy of the profile with new bullets for the entries given. An entry keeps its own bullets when
// the AI returned a different number of them, or an empty one: nothing is added or dropped.
export function applyBullets(profile, entries = []) {
  const out = { ...profile, experience: (profile.experience || []).map((e) => ({ ...e })), projects: (profile.projects || []).map((e) => ({ ...e })) };
  for (const { id, bullets } of entries || []) {
    const s = slot(id);
    const entry = s && out[s.key][s.i];
    const next = clean(bullets);
    if (!entry || next.length !== (entry.bullets || []).length || next.some((b) => !b)) continue;
    entry.bullets = next;
  }
  return out;
}

// The tailored resume text. If the new bullets would make it longer than the resume was (at the
// smallest font the PDF writer uses), the entries that grew most get their original bullets back,
// one at a time, until it fits. kept: the ids that were put back.
export function lockedResume(profile, entries, { font = "helvetica" } = {}) {
  const pagesOf = (text) => resumeLayoutInfo(text, { font, base: 8.5 }).pages;
  const limit = Math.max(1, pagesOf(profileToResumeText(profile)));
  const length = (p, id) => {
    const s = slot(id);
    return (p[s.key][s.i]?.bullets || []).join(" ").length;
  };
  let applied = applyBullets(profile, entries);
  const changed = (entries || []).map((e) => e.id).filter((id) => slot(id) && applied[slot(id).key][slot(id).i] && applied[slot(id).key][slot(id).i].bullets !== profile[slot(id).key][slot(id).i].bullets);
  const kept = [];
  let text = profileToResumeText(applied);
  while (pagesOf(text) > limit) {
    const next = changed.filter((id) => !kept.includes(id)).sort((a, b) => length(applied, b) - length(profile, b) - (length(applied, a) - length(profile, a)))[0];
    if (!next) break;
    kept.push(next);
    applied = applyBullets(profile, (entries || []).filter((e) => !kept.includes(e.id)));
    text = profileToResumeText(applied);
  }
  return { text, kept };
}

// ---------- From the CV ----------

// Every CV entry the AI may rank: Experience and Projects entries, and each item of the other
// sections (Leadership, Awards, ...) on its own.
export function cvEntries(cv = {}) {
  return [
    ...tailorEntries(cv).map((e) => ({ ...e, section: e.id.startsWith("exp") ? "experience" : "projects" })),
    ...(cv.other || []).flatMap((s, si) => (s.items || []).map((item, i) => ({ id: `other:${si}:${i}`, section: `other:${si}`, heading: s.heading, text: item, bullets: [] }))),
  ];
}

const SECTION_TITLE = { experience: "Experience", projects: "Projects" };

// The resume built from the CV: the user's own header, all of Education, then the ranked entries in
// order (each section placed where its best entry ranks), then Skills. Fills exactly one page at the
// normal size: each entry goes in with as many of its bullets as fit; one that can't fit at all is
// skipped. used: the ids that made it, in order.
export function cvResume({ profile, cv = {}, ranked = [], skills = [], font = "helvetica" }) {
  const byId = new Map(cvEntries(cv).map((e) => [e.id, e]));
  const head = resumeHead(profile.resumeText || "") || profileToResumeText({ ...profile, education: [], experience: [], projects: [], skills: [], other: [] });
  const cvSkills = (cv.skills || []).flatMap((g) => (typeof g === "string" ? [g] : g.items || [])).map((s) => String(s).trim()).filter(Boolean);
  const pickedSkills = (skills || []).map((s) => cvSkills.find((c) => c.toLowerCase() === String(s).trim().toLowerCase())).filter(Boolean);
  const skillLine = [...new Set(pickedSkills.length ? pickedSkills : cvSkills)].join(", ");

  const render = (chosen) => {
    const lines = [head];
    if ((cv.education || []).length) lines.push("## Education", ...cv.education.flatMap((e) => entryLines("education", e)));
    const order = [];
    for (const c of chosen) if (!order.includes(c.section)) order.push(c.section);
    for (const section of order) {
      const items = chosen.filter((c) => c.section === section);
      if (section.startsWith("other:")) {
        lines.push("## " + items[0].heading, ...items.map((c) => "- " + c.text));
      } else {
        lines.push("## " + SECTION_TITLE[section]);
        for (const c of items) {
          const src = cv[section][Number(c.id.split(":")[1])];
          lines.push(...entryLines(section, { ...src, bullets: c.bullets }));
        }
      }
    }
    if (skillLine) lines.push("## Skills", skillLine);
    return lines.join("\n");
  };
  const fits = (chosen) => resumeLayoutInfo(render(chosen), { font, base: 10.5 }).pages === 1;

  let chosen = [];
  const seen = new Set();
  for (const r of ranked || []) {
    const e = byId.get(r?.id);
    if (!e || seen.has(e.id)) continue;
    seen.add(e.id);
    // Never more bullets than the CV entry has (the AI may rephrase and drop, not add), and none for
    // an entry the CV gives none: anything extra would be text that isn't in the user's CV.
    const own = e.bullets || [];
    const bullets = e.section.startsWith("other:") ? [] : clean(r.bullets).filter(Boolean).slice(0, own.length);
    const all = bullets.length ? bullets : own;
    for (let k = all.length; k >= (all.length ? 1 : 0); k--) {
      const next = [...chosen, { ...e, bullets: all.slice(0, k) }];
      if (fits(next)) {
        chosen = next;
        break;
      }
    }
  }
  return { text: render(chosen), used: chosen.map((c) => c.id) };
}

// Changes when the CV or the resume's header changes: a CV-built resume made before is out of date.
// Entry ids (given to every entry when profiles came in) aren't content: a CV with ids hashes the same
// as it did without them.
export function cvHash(profile) {
  const noIds = (list) => (Array.isArray(list) ? list.map((e) => (e && typeof e === "object" && !Array.isArray(e) ? (({ id, ...rest }) => rest)(e) : e)) : list);
  const cv = Object.fromEntries(Object.entries(profile.cv || {}).map(([k, v]) => [k, noIds(v)]));
  const s = JSON.stringify(cv) + "\n" + resumeHead(profile.resumeText || "");
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0;
  return (h >>> 0).toString(36);
}
