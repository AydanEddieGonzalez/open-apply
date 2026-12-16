// Instant fit score, computed locally from the posting and the profile. No AI call and no cost,
// so it can show the moment a job opens. When the AI fit score is on, its result replaces this.

import { keywordMatch } from "./keywords.js";
import { experienceLevel, sponsorshipFromText, degreeLevelOf, userDegreeLevel, degreeRequirement, DEGREE_NAMES } from "./jobs.js";

// Does the candidate's level reach the lowest of these degrees? null = can't tell.
export function degreeOk(degrees, profile) {
  const mine = userDegreeLevel(profile);
  const asked = degrees.map(degreeLevelOf).filter((x) => x != null);
  if (mine == null || !asked.length) return null;
  return Math.min(...asked) <= mine;
}

// job: { title, type, degrees?, sponsorship? }, text: plain-text description.
// Returns { score, verdict, strengths, gaps, source: "quick" } or null when there's nothing to score.
// degreeLevel: the user's level from the whole history (a profile's view holds only its own schools);
// left out, it's read from the profile.
export function quickFit(job, text, profile, { degreeLevel } = {}) {
  text = text || "";
  if (text.length < 200 || !(profile.resumeText || profile.skills?.length)) return null;

  const km = keywordMatch(text, profile);
  const strengths = [];
  const gaps = [];
  let score = km.total ? 35 + 60 * (km.found / km.total) : 60;

  if (km.total) {
    const have = km.skills.filter((s) => s.have).map((s) => s.name);
    const missing = km.skills.filter((s) => !s.have).map((s) => s.name);
    if (have.length) strengths.push(`${km.found} of ${km.total} listed skills are on your resume (${have.slice(0, 3).join(", ")})`);
    if (missing.length) gaps.push(`Not on your resume: ${missing.slice(0, 3).join(", ")}`);
  }

  const wantTypes = profile.preferences?.jobTypes || [];
  if (job.type && wantTypes.length) {
    if (wantTypes.includes(job.type)) strengths.push(`${job.type} matches what you're looking for`);
    else {
      score -= 10;
      gaps.push(`${job.type} isn't one of your job types`);
    }
  }
  if (experienceLevel({ type: job.type, title: job.title || "" }) === "Senior" && (profile.experience || []).length < 3) {
    score -= 20;
    gaps.push("Senior role; your resume shows less experience");
  }

  // The required degree only: "preferred" is no gap, and equivalent experience counts.
  const { min, equivalent } = degreeRequirement(job, text);
  const mine = degreeLevel !== undefined ? degreeLevel : userDegreeLevel(profile);
  if (min != null && mine != null) {
    const a = (l) => `${/^[AEIOU]/.test(DEGREE_NAMES[l]) ? "an" : "a"} ${DEGREE_NAMES[l]}`;
    if (min <= mine) {
      if (min > 0) strengths.push(`Asks for ${a(min)}, which you have`);
    } else if (!equivalent) {
      score -= 10;
      gaps.push(`Requires ${a(min)}`);
    }
  }

  const sponsor = job.sponsorship || sponsorshipFromText(text);
  if (profile.needsSponsorship === "Yes" && sponsor && !/offers/i.test(sponsor)) {
    score -= 35;
    gaps.unshift(sponsor);
  }

  score = Math.round(Math.max(5, Math.min(97, score)));
  return {
    score,
    verdict: score >= 70 ? "apply" : score >= 45 ? "stretch" : "skip",
    strengths: strengths.slice(0, 3),
    gaps: gaps.slice(0, 3),
    source: "quick",
  };
}

function hashText(s) {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0;
  return (h >>> 0).toString(36);
}

// Short stable hash of the resume, so a saved AI score is redone after the resume changes.
export function resumeHash(profile) {
  return hashText(profile.resumeText || "");
}

// The same, without the name and contact lines at the top: a new phone number doesn't need a new
// tailored resume (the contact lines are swapped in without the AI), a new skill or job does.
export function resumeBodyHash(profile) {
  const s = profile.resumeText || "";
  const i = s.search(/^## /m);
  return hashText(i >= 0 ? s.slice(i) : s);
}
