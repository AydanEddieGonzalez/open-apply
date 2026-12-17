// Multiple profiles over one shared history (pure; no chrome.*).
//
// The base (storage `profile`) holds the shared personal fields and the history: every education,
// experience, project, and "other" entry the user has, each with a stable id, plus the union of
// skills and the followed companies. A profile (storage `profiles.list[i]`) picks entries from the
// history in its own order, may word an entry's bullets its own way, and has its own skills, job
// preferences, notes for the AI, cover letter defaults, and resume document.
//
// profileView(base, profile) is the profile object readers have always used; applyViewEdit maps an
// edited view back onto the base and the profile. Design: docs/superpowers/specs/2026-12-15-profiles-design.md

import { profileToResumeText, hasStructuredResume, sectionsFromParsed, keepOwnSkills } from "./resume.js";
import { roleMatchers, relevance, userDegreeLevel } from "./jobs.js";
import { escapeMarks } from "./marks.js";

export const KINDS = ["education", "experience", "projects", "other"];

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const FACTS = ["school", "degree", "major", "gpa", "gradMonth", "gradYear", "currentCompany", "currentTitle"];
const EDU_FACTS = ["school", "degree", "major", "gpa", "gradMonth", "gradYear"];
// View fields that are made from other data: never written back.
const DERIVED = new Set(["resumeText", "cv", "resumePdf", "profileId", "profileName", "resumeMismatch", ...FACTS]);
// View fields that belong to the profile, not the base.
// Resume document settings (the editor): summary, section order and hidden sections, a set size
// (null: fit to one page), a font, uploading the user's own PDF instead, and the one-time "now built" note.
const RESUME_OWN = ["summary", "sectionOrder", "hiddenSections", "resumeSize", "resumeFont", "ownPdf", "builtNoteSeen"];
const OWN = new Set(["skills", "preferences", "extraContext", "letter", "template", ...RESUME_OWN]);
// Contact fields a resume may fill when the base has them empty.
const BASICS = ["firstName", "lastName", "email", "phone", "city", "state", "country", "linkedin", "github", "website"];

const arr = (x) => (Array.isArray(x) ? x : []);
const same = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
const clone = (x) => (x == null ? x : structuredClone(x));

export function newId(prefix) {
  return prefix + "-" + Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);
}

// Every history entry gets an id if it has none. Existing ids never change.
export function withIds(base) {
  const out = { ...base };
  for (const kind of KINDS) {
    if (!Array.isArray(base?.[kind])) continue;
    out[kind] = base[kind].map((e) => (e?.id ? e : { ...e, id: newId(kind[0]) }));
  }
  return out;
}

// How late an education entry ends: under way ("Present", "Expected", or no end date at all, as a
// student's current school often has) is latest, then by date.
function endRank(end = "") {
  const s = String(end || "");
  const y = s.match(/\b(19|20)\d{2}\b/);
  if (!y) return !s.trim() || /\b(present|current|now|expected)\b/i.test(s) ? Infinity : -Infinity;
  const m = s.match(/[A-Za-z]{3,}/g)?.map((w) => MONTHS.findIndex((x) => x.toLowerCase().startsWith(w.toLowerCase().slice(0, 3)))).find((i) => i >= 0);
  return Number(y[0]) * 12 + (m ?? 0);
}

// The flat autofill facts, read from the whole history: the latest-ending school, and the job that
// hasn't ended (none: both ""). A past job must never answer "Current employer".
export function historyFacts(base = {}) {
  const facts = Object.fromEntries(FACTS.map((k) => [k, ""]));
  let edu = null;
  let best = -Infinity;
  for (const e of arr(base.education)) {
    if (!String(e?.school || "").trim()) continue; // a school just added, still blank
    const r = endRank(e?.end);
    if (!edu || r > best) [edu, best] = [e, r];
  }
  if (edu) {
    for (const k of ["school", "degree", "major", "gpa"]) facts[k] = edu[k] || "";
    const m = String(edu.end || "").match(/([A-Za-z]+)?\.?\s*(\d{4})/);
    if (m) {
      facts.gradYear = m[2];
      facts.gradMonth = (m[1] && MONTHS.find((x) => x.toLowerCase().startsWith(m[1].toLowerCase().slice(0, 3)))) || "";
    }
  }
  const job = arr(base.experience).find((e) => /\b(present|current|now)\b/i.test(e?.end || ""));
  facts.currentCompany = job?.company || "";
  facts.currentTitle = job?.title || "";
  return facts;
}

// The picks and bullet overrides, the parts of a profile that decide what its resume shows.
export function snapshotOf(profile = {}) {
  const picks = Object.fromEntries(KINDS.map((k) => [k, arr(profile.picks?.[k])]));
  const b = profile.bullets || {};
  const bullets = Object.fromEntries(Object.keys(b).sort().map((k) => [k, b[k]]));
  return JSON.stringify({ picks, bullets });
}

const isMismatch = (profile) => profile.resumeSnapshot != null && profile.resumeSnapshot !== snapshotOf(profile);

// The profile object readers use: the base's shared fields, the profile's picked entries (its own
// bullets where set), skills, preferences, notes, and resume.
// onlyProfile is accepted for symmetry with applyViewEdit; the view is the same either way.
export function profileView(base = {}, profile = {}, { resumePdf = null } = {}) {
  const view = clone(base);
  for (const kind of KINDS) {
    const byId = new Map(arr(base[kind]).map((e) => [e.id, e]));
    view[kind] = arr(profile.picks?.[kind])
      .map((id) => byId.get(id))
      .filter(Boolean)
      .map((e) => {
        const own = profile.bullets?.[e.id];
        return clone(own ? { ...e, bullets: own } : e);
      });
  }
  view.skills = clone(arr(profile.skills));
  view.preferences = { ...clone(profile.preferences || {}), companies: clone(arr(base.preferences?.companies)) };
  view.extraContext = profile.notes || "";
  view.letter = clone(profile.letter ?? null);
  view.template = profile.template ?? null;
  view.summary = profile.summary || "";
  view.sectionOrder = clone(profile.sectionOrder ?? null);
  view.hiddenSections = clone(arr(profile.hiddenSections));
  view.resumeSize = profile.resumeSize ?? null;
  view.resumeFont = profile.resumeFont ?? null; // one of the template's fonts; null: the template's own
  view.ownPdf = !!profile.ownPdf;
  view.builtNoteSeen = profile.builtNoteSeen ?? null;
  view.resumePdf = resumePdf;
  // Flat facts come from the whole history, so hiding a job never blanks "Current employer". With no
  // history of a kind, the base's own typed values stay.
  const facts = historyFacts(base);
  if (arr(base.education).length) for (const k of EDU_FACTS) view[k] = facts[k];
  if (arr(base.experience).length) {
    view.currentCompany = facts.currentCompany;
    view.currentTitle = facts.currentTitle;
  }
  view.cv = {
    education: clone(arr(base.education)),
    experience: clone(arr(base.experience)),
    projects: clone(arr(base.projects)),
    skills: clone(arr(base.skills)),
    other: clone(arr(base.other)),
  };
  // A resume kept only as pasted text (no sections anywhere) keeps that text.
  view.resumeText = hasStructuredResume(view) || hasStructuredResume(base) ? profileToResumeText(view) : base.resumeText || "";
  view.profileId = profile.id;
  view.profileName = profile.name;
  view.resumeMismatch = isMismatch(profile);
  return view;
}

const groups = (skills) => arr(skills).map((g) => (typeof g === "string" ? { label: "", items: [g] } : { label: g?.label || "", items: arr(g?.items) }));
// base's skills plus any item in `added` it doesn't have yet.
const unionSkills = (baseSkills, added) => keepOwnSkills(groups(baseSkills), added);

const factsOf = (entry) => {
  const { id, bullets, ...facts } = entry || {};
  return facts;
};
// The facts a read resume actually states: a field it left empty never blanks the shared history.
const statedFacts = (entry) => Object.fromEntries(Object.entries(factsOf(entry)).filter(([, v]) => (Array.isArray(v) ? v.length : String(v ?? "").trim())));

// Where an entry's bullets go: the history (one profile, or wording equal to it) or the profile.
function placeBullets(hist, own, nextBullets, id, onlyProfile) {
  if (onlyProfile) {
    delete own[id];
    return { ...hist, bullets: nextBullets };
  }
  if (same(nextBullets, arr(hist.bullets))) delete own[id];
  else own[id] = nextBullets;
  return hist;
}

// Maps an edited view back: shared fields to the base, the profile's own fields to the profile,
// entry facts to the history (every profile sees them), bullets to the history or this profile.
// An entry without an id is new; one whose id the history no longer has is dropped.
// Only fields that differ from prevView are written, so a stale copy never undoes other changes.
export function applyViewEdit(base, profile, prevView, nextView, { onlyProfile = false } = {}) {
  const b = withIds(clone(base));
  const p = clone(profile);
  const changed = (k) => k in nextView && (!prevView || !same(prevView[k], nextView[k]));
  const own = { ...(p.bullets || {}) };

  for (const k of Object.keys(nextView)) {
    if (KINDS.includes(k) || OWN.has(k) || !changed(k)) continue;
    // A flat fact is the base's own only while the history has nothing to read it from.
    if (EDU_FACTS.includes(k) && !arr(b.education).length) b[k] = nextView[k];
    else if ((k === "currentCompany" || k === "currentTitle") && !arr(b.experience).length) b[k] = nextView[k];
    else if (!DERIVED.has(k)) b[k] = clone(nextView[k]);
  }

  for (const kind of KINDS) {
    if (!changed(kind)) continue;
    const history = arr(b[kind]).slice();
    const picks = [];
    for (const entry of arr(nextView[kind])) {
      const i = entry?.id ? history.findIndex((e) => e.id === entry.id) : -1;
      // An id the history no longer has was deleted everywhere meanwhile: it stays deleted.
      if (entry?.id && i < 0) continue;
      if (i < 0) {
        const added = { ...clone(entry), id: entry?.id || newId(kind[0]) };
        history.push(added);
        picks.push(added.id);
        continue;
      }
      let hist = { ...history[i], ...clone(factsOf(entry)), id: history[i].id };
      if (Array.isArray(entry.bullets)) hist = placeBullets(hist, own, clone(entry.bullets), hist.id, onlyProfile);
      history[i] = hist;
      picks.push(hist.id);
    }
    b[kind] = history;
    p.picks = { ...(p.picks || {}), [kind]: picks };
  }

  if (p.bullets || Object.keys(own).length) p.bullets = own;

  if (changed("skills")) {
    p.skills = clone(arr(nextView.skills));
    b.skills = unionSkills(b.skills, p.skills);
  }
  if (changed("preferences")) {
    const { companies, ...prefs } = clone(nextView.preferences || {});
    p.preferences = prefs;
    b.preferences = { ...(b.preferences || {}), companies: arr(companies) };
  }
  if (changed("extraContext")) p.notes = nextView.extraContext || "";
  if (changed("letter")) p.letter = clone(nextView.letter);
  if (changed("template")) p.template = nextView.template ?? null;
  for (const k of RESUME_OWN) if (changed(k)) p[k] = clone(nextView[k]);
  return { base: b, profile: p };
}

/**
 * Bullets written before formatting existed, made literal: a "*", "__" or "[" in them stays as
 * typed (escapeMarks). The history's bullets and "other" items, and every profile's own wording.
 */
export function escapeHistoryMarks(base = {}, list = []) {
  const esc = (xs) => arr(xs).map((x) => (typeof x === "string" ? escapeMarks(x) : x));
  const b = { ...base };
  for (const kind of ["education", "experience", "projects"]) if (Array.isArray(b[kind])) b[kind] = b[kind].map((e) => ({ ...e, bullets: esc(e.bullets) }));
  if (Array.isArray(b.other)) b.other = b.other.map((o) => ({ ...o, items: esc(o.items) }));
  const profiles = list.map((p) => (p.bullets ? { ...p, bullets: Object.fromEntries(Object.entries(p.bullets).map(([id, xs]) => [id, esc(xs)])) } : p));
  return { base: b, list: profiles };
}

const norm = (s) => String(s || "").toLowerCase().replace(/[^a-z0-9]/g, "");
const entryKey = (kind, e = {}) => {
  if (kind === "experience") return norm(e.company) + "|" + norm(e.title);
  if (kind === "education") return norm(e.school) + "|" + norm(e.degree);
  if (kind === "projects") return norm(e.name);
  return norm(e.heading) + "|" + norm(arr(e.items)[0]);
};

// The history entry that is the same thing as entry (experience: company + title; education: school
// + degree; projects: name; other: heading + first item), ignoring case and punctuation.
export function matchEntry(history, kind, entry) {
  const key = entryKey(kind, entry);
  if (!key.replace(/\|/g, "")) return null;
  return arr(history).find((e) => entryKey(kind, e) === key)?.id ?? null;
}

// An uploaded resume is the newest source, so it wins: matched entries take the facts it states, new ones are
// added, the profile picks exactly its entries in its order (the rest stay in the history, unpicked).
export function mergeResumeIntoHistory(base, profile, parsed = {}, { onlyProfile = false } = {}) {
  const b = withIds(clone(base));
  const p = clone(profile);
  const own = { ...(p.bullets || {}) };
  const s = sectionsFromParsed(parsed);
  for (const kind of KINDS) {
    const history = arr(b[kind]).slice();
    const picks = [];
    for (const entry of s[kind]) {
      const id = matchEntry(history.filter((e) => !picks.includes(e.id)), kind, entry);
      if (!id) {
        const added = { ...entry, id: newId(kind[0]) };
        history.push(added);
        picks.push(added.id);
        continue;
      }
      const i = history.findIndex((e) => e.id === id);
      let hist = { ...history[i], ...statedFacts(entry), id };
      if (Array.isArray(entry.bullets)) hist = placeBullets(hist, own, entry.bullets, id, onlyProfile);
      history[i] = hist;
      picks.push(id);
    }
    b[kind] = history;
    p.picks = { ...(p.picks || {}), [kind]: picks };
  }
  if (p.bullets || Object.keys(own).length) p.bullets = own;
  p.skills = keepOwnSkills(s.skills, p.skills);
  b.skills = unionSkills(b.skills, p.skills);
  for (const k of BASICS) if (!b[k] && parsed[k]) b[k] = String(parsed[k]).trim();
  p.resumeSnapshot = snapshotOf(p);
  return { base: b, profile: p };
}

// A CV's sections join the history without any profile picking them: an entry the history already has
// (matchEntry) stays as it is, so reading the same CV again adds nothing. Its skills join the union.
// Returns the next base and how many entries were added.
export function addToHistory(base, sections = {}) {
  const b = withIds(clone(base));
  let added = 0;
  for (const kind of KINDS) {
    const history = arr(b[kind]).slice();
    for (const entry of arr(sections[kind])) {
      if (matchEntry(history, kind, entry)) continue;
      history.push({ ...clone(entry), id: newId(kind[0]) });
      added++;
    }
    b[kind] = history;
  }
  if (arr(sections.skills).length) b.skills = unionSkills(b.skills, sections.skills);
  return { base: b, added };
}

// The first read after the update: one profile, "My profile", showing everything the user had.
export function migrateToProfiles(base = {}, settings = {}, documents = []) {
  const b = withIds(clone(base));
  const picks = Object.fromEntries(KINDS.map((k) => [k, arr(b[k]).map((e) => e.id)]));
  // The CV's entries join the history unpicked; the history's own entry wins on a match.
  const cv = base.cv || {};
  for (const kind of KINDS) b[kind] = addToHistory(b, { [kind]: cv[kind] }).base[kind];
  const { companies, ...prefs } = clone(base.preferences || {});
  const resume = arr(documents).find((d) => d?.kind === "resume" && d.isDefault) || arr(documents).find((d) => d?.kind === "resume");
  const profile = {
    id: newId("p"),
    name: "My profile",
    picks,
    bullets: {},
    skills: clone(arr(base.skills)),
    preferences: prefs,
    letter: clone(settings?.letter ?? null),
    template: null,
    notes: base.extraContext || "",
    createdAt: Date.now(),
  };
  if (resume) profile.resumeDocId = resume.id;
  b.skills = unionSkills(base.skills, arr(cv.skills));
  b.preferences = { companies: arr(companies) };
  delete b.cv;
  delete b.extraContext;
  delete b.resumePdf;
  return { base: b, profiles: { active: profile.id, list: [profile] } };
}

// Other sections edited as text come back without ids: each takes the id of the section with the same
// heading, else of the first one left over in order (a renamed heading); only what's left after that is
// new. Without this every save would add them all to the history again.
export function keepSectionIds(prev = [], next = []) {
  const kept = new Set(arr(next).map((s) => s?.id).filter(Boolean));
  const left = arr(prev).filter((e) => e?.id && !kept.has(e.id));
  const take = (e) => left.splice(left.indexOf(e), 1)[0];
  const out = arr(next).map((s) => {
    if (s?.id) return s;
    const same = left.find((e) => norm(e.heading) === norm(s?.heading));
    return same ? { ...s, id: take(same).id } : s;
  });
  return out.map((s) => (s?.id || !left.length ? s : { ...s, id: left.shift().id }));
}

export function prefsList(profiles) {
  return arr(profiles?.list).map((p) => p.preferences || {});
}

// The best-fit profile for a job: the first whose role is in the title as a whole word, else the best
// relevance; ties and no info go to the active profile. text (the posting) is not used yet.
export function profileForJob(job = {}, profiles = {}, text = "") {
  const list = arr(profiles.list);
  const active = profiles.active;
  const j = { title: "", locations: [], posted: Date.now(), ...job };
  j.title = String(j.title || "");
  j.locations = arr(j.locations);
  const title = j.title.toLowerCase();
  if (!title.trim() || !list.length) return active;
  const byRole = list.filter((p) => roleMatchers(p.preferences || {}).whole.some((re) => re.test(title)));
  if (byRole.length) return byRole[0].id;
  const scores = list.map((p) => relevance(j, p.preferences || {}));
  const top = Math.max(...scores);
  const best = list.filter((_, i) => scores[i] === top);
  return best.length === 1 ? best[0].id : active;
}

// The user's highest degree for the degree filter, from the whole history (every profile shares one
// education; a view holds only the schools its profile picks). With no history, the base's typed
// degree, as a view would show it. With one profile that picks every school, the same as the view's.
export function historyDegreeLevel(base = {}) {
  return userDegreeLevel(arr(base.education).length ? { education: base.education } : base);
}

// What profileForJob reads from a job, for OpenApply's pages to send with saveJob, matchScore, tailor,
// and coverLetter: the background then picks the same best fit as the page that showed the job.
export function fitInputs(job = {}) {
  const out = {};
  for (const k of ["title", "company", "type", "category", "remote", "posted"]) if (job[k]) out[k] = job[k];
  if (Array.isArray(job.locations) && job.locations.length) out.locations = [...job.locations];
  return out;
}
