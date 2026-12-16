// Documents: your uploaded resumes and cover letters, then a "Tailored for jobs" section with one
// card per job holding the resume and cover letter OpenApply made for it.

import { h, icon, send, toast, menu, modal, field, timeAgo, companyLogo, fileToBase64, base64ToBlobUrl, downloadBase64, pageTitle } from "../ui.js";
import { store } from "../app.js";
import { saveDocuments, updateProfile, saveJobArtifacts, getAllJobArtifacts } from "../../lib/storage.js";
import { sectionsFromParsed, profileToResumeText } from "../../lib/resume.js";
import { segmented } from "./job-detail.js";

const state = { kind: "resume", q: "" };

// The user's own uploads of one kind.
const uploadsOf = (kind) => store.documents.filter((d) => d.kind === kind);

// Jobs OpenApply tailored a resume or wrote a cover letter for, newest first. One entry per job.
async function tailoredJobs() {
  const all = await getAllJobArtifacts();
  const jobs = [];
  for (const [k, art] of Object.entries(all)) {
    if (!art || (!art.tailoredPdf && !art.coverLetterPdf)) continue;
    const job = art.job || {};
    const url = "https://" + k.slice(4);
    let host = "";
    try {
      host = new URL(url).host.replace(/^www\./, "");
    } catch {}
    jobs.push({ url, company: job.company || "", title: job.title || "", host, art, at: art.updatedAt || 0 });
  }
  return jobs.sort((a, b) => b.at - a.at);
}

// Ask the AI to read a resume PDF and fill the profile's resume sections.
export async function importResume(doc) {
  const s = store.settings;
  if (!s.keys[s.provider] && store.aiLocal?.state !== "available") {
    // Remember it: saving a key in Settings finishes the import.
    store.documents = store.documents.map((d) => (d.id === doc.id ? { ...d, pendingImport: true } : d));
    await saveDocuments(store.documents);
    toast("Resume saved. Add your AI key, or turn on Chrome's built-in AI, in Settings and OpenApply will fill your profile from it.", "", 6000);
    return false;
  }
  toast("Reading your resume and filling your profile…", "", 60000);
  // Read into the profile shown (background mergeResume): entries already in the history are updated,
  // never added twice.
  const { madeBy, ...profile } = await send("parseResume", { base64: doc.base64, name: doc.name, profileId: store.profile?.profileId });
  store.profile = profile;
  // Keep the extracted text with the document for its thumbnail.
  store.documents = store.documents.map((d) => (d.id === doc.id ? { ...d, text: profile.resumeText, pendingImport: false } : d));
  await saveDocuments(store.documents);
  const n = (k) => profile[k]?.length || 0;
  const local = madeBy === "chrome" ? " Read with Chrome's built-in AI, which is less accurate than an API key: check your profile." : "";
  toast(`Profile filled from your resume: ${n("experience")} experience${n("experience") === 1 ? "" : "s"}, ${n("education")} school${n("education") === 1 ? "" : "s"}, ${n("projects")} project${n("projects") === 1 ? "" : "s"}.${local}`, "ok", local ? 9000 : 5000);
  return true;
}

export function pickFile(accept = "application/pdf") {
  return new Promise((resolve) => {
    const input = h("input", { type: "file", accept });
    input.onchange = () => resolve(input.files[0] || null);
    input.click();
  });
}

// The default resume is the one autofill uploads, so it's also the one the profile is filled from
// (sections are replaced; contact info only fills blanks). Another resume uploaded alongside it
// is just stored. makeDefault: the upload replaces the default (Profile's "Upload resume").
export async function uploadDocument(kind, { autoImport = true, makeDefault = false } = {}) {
  const file = await pickFile();
  if (!file) return null;
  if (file.type !== "application/pdf") return toast("Upload a PDF file.", "err"), null;
  const hasDefault = store.documents.some((d) => d.kind === kind && d.isDefault);
  // A new CV is always the one in use (tailoring reads one CV); a new resume only when there's no default.
  // A CV becomes the one in use only once it's been read (useCv), so a failed read never leaves the
  // star on a CV whose sections aren't the ones tailoring uses.
  const isDefault = kind === "resume" && (makeDefault || !hasDefault);
  const doc = {
    id: "doc-" + Date.now().toString(36),
    kind,
    name: file.name.replace(/\.pdf$/i, ""),
    base64: await fileToBase64(file),
    createdAt: Date.now(),
    isDefault,
  };
  const others = isDefault ? store.documents.map((d) => (d.kind === kind ? { ...d, isDefault: false } : d)) : store.documents;
  store.documents = [doc, ...others];
  await saveDocuments(store.documents);
  if (kind === "cover") toast("Cover letter uploaded.", "ok");
  else if (kind === "cv") {
    await markCvInUse(doc);
    return doc;
  }
  else if (!isDefault) toast("Resume uploaded. Set it as default to fill your profile from it and use it for autofill.", "ok", 5000);
  else toast("Resume uploaded.", "ok");
  if (isDefault && autoImport) await importResume(doc).catch((e) => toast(e.message, "err"));
  return doc;
}

// Reads a CV PDF with the user's AI provider into profile.cv (the resume's sections are untouched).
export async function importCv(doc) {
  const s = store.settings;
  if (!s.keys[s.provider] && store.aiLocal?.state !== "available") {
    toast("CV saved. Add your AI key, or turn on Chrome's built-in AI, in Settings, then use Use this CV to read it.", "", 6000);
    return false;
  }
  toast("Reading your CV…", "", 60000);
  const parsed = await send("parseResume", { base64: doc.base64, name: doc.name });
  const cv = sectionsFromParsed(parsed);
  const profile = await updateProfile((latest) => ({ ...latest, cv }));
  store.profile = profile;
  store.documents = store.documents.map((d) => (d.id === doc.id ? { ...d, text: profileToResumeText({ ...profile, ...cv }) } : d));
  await saveDocuments(store.documents);
  const n = (k) => cv[k]?.length || 0;
  toast(`CV read: ${n("experience")} experience${n("experience") === 1 ? "" : "s"}, ${n("projects")} project${n("projects") === 1 ? "" : "s"}. Turn on "Pick the best experiences from my CV" in Settings to build resumes from it.`, "ok", 7000);
  return true;
}

export const providerName = () => ({ anthropic: "Anthropic", openai: "OpenAI", gemini: "Google Gemini" })[store.settings.provider] || store.settings.provider;

// Tiny rendering of resume text for the card thumbnail.
function paper(text, kind) {
  const lines = (text || "").split("\n").slice(0, 70);
  const p = h("div", { class: "paper " + (text ? "" : "blank") });
  if (!text) {
    p.append(icon("documents", "xl"));
    return p;
  }
  lines.forEach((l, i) => {
    if (kind === "resume" && i === 0) p.append(h("div", { class: "pp-name" }, l));
    else if (kind === "resume" && i === 1) p.append(h("div", { class: "pp-contact" }, l));
    else if (l.startsWith("## ")) p.append(h("div", { class: "pp-sec" }, l.slice(3)));
    else if (l.startsWith("### ")) p.append(h("div", { class: "pp-entry" }, l.slice(4).split(" | ").join("   ")));
    else if (l.startsWith("- ")) p.append(h("div", { class: "pp-bullet" }, l.slice(2)));
    else p.append(h("div", { class: "pp-line" }, l));
  });
  return p;
}

export async function render(ctx, params) {
  // The address says which list shows (#documents/cover), so a later visit to #documents is resumes.
  state.kind = params[0] === "cover" || params[0] === "cv" ? params[0] : "resume";
  const uploads = uploadsOf(state.kind);
  const jobs = await tailoredJobs();
  const isResume = state.kind === "resume";

  const search = h("input", { type: "search", placeholder: "Search documents", value: state.q, "aria-label": "Search documents" });
  search.oninput = () => {
    state.q = search.value;
    drawUploads();
    drawTailored();
  };
  const matches = (...texts) => {
    const q = state.q.trim().toLowerCase();
    return !q || texts.some((t) => (t || "").toLowerCase().includes(q));
  };

  // Your uploads: the "New" card, then each upload (paper thumbnails).
  const grid = h("div", { class: "doc-grid" });
  const uploadsBody = h("div", {});
  const drawUploads = () => {
    const shown = uploads.filter((d) => matches(d.name));
    grid.replaceChildren(
      h("button", { class: "doc-card new", "data-tour": isResume ? "new-resume" : null, onclick: () => uploadDocument(state.kind).then((d) => d && ctx.refresh()) },
        h("div", { class: "paper new" }, icon("plus", "xxl")),
        h("div", { class: "doc-name" }, { resume: "New resume", cover: "New cover letter", cv: "New CV" }[state.kind])
      ),
      ...shown.map((d) => docCard(d, ctx))
    );
    uploadsBody.replaceChildren(state.q.trim() && !shown.length && uploads.length ? h("p", { class: "muted" }, "None of your uploads match your search.") : grid);
  };

  // Tailored for jobs: one card per job with its tailored resume and cover letter.
  const tailoredBody = h("div", {});
  const count = h("span", { class: "docs-count" });
  const drawTailored = () => {
    const shown = jobs.filter((j) => matches(j.company, j.title, j.host));
    count.textContent = shown.length === jobs.length ? String(jobs.length) : `${shown.length} of ${jobs.length}`;
    tailoredBody.replaceChildren(
      !jobs.length
        ? h("div", { class: "tailor-empty" }, icon("documents", "lg"), h("p", {}, "Nothing tailored yet. When you autofill a job, OpenApply tailors your resume for it and it shows up here."))
        : shown.length
          ? h("div", { class: "tailor-grid" }, shown.map((j) => tailoredCard(j, ctx)))
          : h("p", { class: "muted" }, "No tailored documents match your search.")
    );
  };
  drawUploads();
  drawTailored();

  // The page re-renders on switch, so start the thumb where it last was and let it slide over.
  const kindIndex = { resume: 0, cover: 1, cv: 2 }[state.kind];
  const segFrom = state.segIndex ?? kindIndex;
  state.segIndex = kindIndex;

  return h("div", { class: "page wide" },
    pageTitle("Documents", "Your resumes, cover letters, and CV, plus the ones OpenApply tailored for each job."),
    h("div", { class: "docs-top" },
      h("label", { class: "search grow" }, icon("jobs", "sm"), search),
      segmented(["Resumes", "Cover letters", "CVs"], kindIndex, (i) => {
        ctx.go(["#documents", "#documents/cover", "#documents/cv"][i]);
      }, { from: segFrom }),
      h("button", { class: "btn", onclick: () => uploadDocument(state.kind).then((d) => d && ctx.refresh()) }, icon("plus", "sm"), "Add")
    ),
    h("section", { class: "docs-sec", "aria-labelledby": "docs-yours" },
      h("div", { class: "docs-sec-head" }, h("h2", { id: "docs-yours" }, { resume: "Your resumes", cover: "Your cover letters", cv: "Your CV" }[state.kind])),
      uploadsBody
    ),
    h("section", { class: "docs-sec", "aria-labelledby": "docs-tailored" },
      h("div", { class: "docs-sec-head" }, h("h2", { id: "docs-tailored" }, "Tailored for jobs"), count),
      h("p", { class: "muted small docs-sec-sub" }, "Made from your profile for one job each. Autofill uploads them on that job's application."),
      tailoredBody
    )
  );
}

// One job's tailored documents: which job (logo, company, title), a button per file, and actions.
function tailoredCard(j, ctx) {
  const { art } = j;
  const company = j.company || j.host || "Job";
  const slugCo = company.replace(/\W+/g, "_");
  const files = [
    art.tailoredPdf && { kind: "resume", label: "Resume", base64: art.tailoredPdf, file: `Resume_${slugCo}.pdf` },
    art.coverLetterPdf && { kind: "cover", label: "Cover letter", base64: art.coverLetterPdf, file: `Cover_Letter_${slugCo}.pdf` },
  ].filter(Boolean);
  const preview = (f) => window.open(base64ToBlobUrl(f.base64), "_blank");

  const more = h("button", { class: "icon-btn", "aria-label": `Actions for ${company} documents` }, icon("kebab"));
  more.onclick = () =>
    menu(more, [
      ...files.map((f) => ({ label: `Download ${f.label.toLowerCase()}`, onClick: () => downloadBase64(f.base64, f.file) })),
      { label: "Open job posting", onClick: () => window.open(j.url, "_blank", "noopener") },
      ...files.map((f) => ({ label: `Delete ${f.label.toLowerCase()}`, danger: true, onClick: () => removeTailored(j, f, ctx) })),
    ]);

  return h("article", { class: "tailor-card", "aria-label": `${company}${j.title ? ", " + j.title : ""}` },
    h("div", { class: "tailor-head" },
      companyLogo(company, "", { url: j.url, logo: !!j.company }),
      h("div", { class: "tailor-text" },
        h("div", { class: "tailor-co" }, company),
        h("div", { class: "tailor-title" }, j.title || "Untitled job")
      ),
      more
    ),
    h("div", { class: "tailor-files" },
      files.map((f) => h("button", { class: "tailor-file " + f.kind, title: `Preview the ${f.label.toLowerCase()}`, onclick: () => preview(f) }, icon("documents", "sm"), f.label))
    ),
    h("div", { class: "muted small" }, j.at ? `Tailored ${timeAgo(j.at)}` : "")
  );
}

function docCard(d, ctx) {
  const text = d.text || (d.isDefault && d.kind === "resume" ? store.profile.resumeText : "");
  const more = h("button", { class: "icon-btn", "aria-label": `Actions for ${d.name}` }, icon("kebab"));
  const items = [
    { label: "Preview", onClick: () => window.open(base64ToBlobUrl(d.base64), "_blank") },
    { label: "Download", onClick: () => downloadBase64(d.base64, d.name.replace(/[^\w.-]+/g, "_") + ".pdf") },
  ];
  if (d.kind === "resume" && !d.isDefault) items.push({ label: "Set as default", onClick: () => setDefault(d, ctx) });
  if (d.kind === "resume") items.push({ label: "Fill profile from this resume", onClick: () => importResume(d).then(() => ctx.refresh()).catch((e) => toast(e.message, "err")) });
  if (d.kind === "cv") items.push({ label: d.isDefault ? "Read this CV again" : "Use this CV", onClick: () => useCv(d, ctx) });
  items.push({ label: "Rename", onClick: () => rename(d, ctx) });
  items.push({ label: "Delete", danger: true, onClick: () => remove(d, ctx) });
  more.onclick = () => menu(more, items);
  return h("div", { class: "doc-card" },
    h("button", { class: "paper-btn", "aria-label": `Preview ${d.name}`, onclick: () => window.open(base64ToBlobUrl(d.base64), "_blank") },
      paper(text, d.kind),
      d.isDefault ? h("span", { class: "default-star", title: d.kind === "cv" ? "The CV in use" : "Default resume" }, icon("star", "sm")) : null
    ),
    h("div", { class: "doc-foot" },
      h("div", { class: "grow" }, h("div", { class: "doc-name" }, d.name), h("div", { class: "muted small" }, [timeAgo(d.createdAt), "PDF"].filter(Boolean).join(" · "))),
      more
    )
  );
}

// The CV tailoring reads: this one (the others stay stored).
async function useCv(d, ctx) {
  await markCvInUse(d);
  ctx.refresh();
}

// Reads the CV, and only when that worked makes it the one in use (the star).
async function markCvInUse(d) {
  const ok = await importCv(d).catch((e) => (toast(e.message, "err"), false));
  if (!ok) return false;
  store.documents = store.documents.map((x) => (x.kind === "cv" ? { ...x, isDefault: x.id === d.id } : x));
  await saveDocuments(store.documents);
  return true;
}

const EMPTY_CV = { education: [], experience: [], projects: [], skills: [], other: [] };

async function setDefault(d, ctx) {
  store.documents = store.documents.map((x) => (x.kind === "resume" ? { ...x, isDefault: x.id === d.id } : x));
  await saveDocuments(store.documents);
  toast("Default resume updated.");
  // The profile follows the default resume, so tailoring starts from the same resume autofill uploads.
  await importResume(store.documents.find((x) => x.id === d.id)).catch((e) => toast(e.message, "err"));
  ctx.refresh();
}

function rename(d, ctx) {
  const input = h("input", { value: d.name });
  modal("Rename document", field("Name", input), [
    { label: "Cancel" },
    {
      label: "Save",
      primary: true,
      onClick: async () => {
        store.documents = store.documents.map((x) => (x.id === d.id ? { ...x, name: input.value.trim() || x.name } : x));
        await saveDocuments(store.documents);
        ctx.refresh();
      },
    },
  ]);
}

async function remove(d, ctx) {
  if (!confirm(`Delete "${d.name}"?`)) return;
  let docs = store.documents.filter((x) => x.id !== d.id);
  if (d.isDefault) {
    const next = docs.find((x) => x.kind === d.kind);
    if (next) docs = docs.map((x) => (x.id === next.id ? { ...x, isDefault: true } : x));
  }
  store.documents = docs;
  await saveDocuments(docs);
  toast("Deleted.");
  // The CV in use was deleted: the next one is read instead, or the profile's CV is cleared.
  // The CV in use was deleted: its sections go first, then the next CV is read if there is one (if
  // that fails, there's simply no CV, never the deleted one).
  if (d.kind === "cv" && d.isDefault) {
    store.profile = await updateProfile((latest) => ({ ...latest, cv: EMPTY_CV }));
    store.documents = store.documents.map((x) => (x.kind === "cv" ? { ...x, isDefault: false } : x));
    await saveDocuments(store.documents);
    const next = store.documents.find((x) => x.kind === "cv");
    if (next) await markCvInUse(next);
  }
  ctx.refresh();
}

// Deletes one of a job's tailored files. Autofill makes a new one next time if tailoring is on.
async function removeTailored(j, f, ctx) {
  const name = `the ${f.label.toLowerCase()} for ${j.company || j.host || "this job"}`;
  if (!confirm(`Delete ${name}?`)) return;
  const patch = f.kind === "resume" ? { tailoredText: null, tailoredPdf: null, tailoredNotes: null } : { coverLetter: null, coverLetterPdf: null };
  await saveJobArtifacts(j.url, patch);
  toast("Deleted.");
  ctx.refresh();
}
