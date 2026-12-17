// Documents: your uploaded resumes and cover letters, then a "Tailored for jobs" section with one
// card per job holding the resume and cover letter OpenApply made for it.

import { h, icon, send, toast, menu, modal, field, timeAgo, companyLogo, fileToBase64, base64ToBlobUrl, downloadBase64, pageTitle } from "../ui.js";
import { store, multiProfile, profileName, reloadProfiles, hasAi } from "../app.js";
import { saveDocuments, updateBase, getDocuments, setActiveProfile, getProfiles, resumeDocFor, withDefaultDocument, withoutDocument, saveJobArtifacts, getAllJobArtifacts } from "../../lib/storage.js";
import { sectionsFromParsed, profileToResumeText } from "../../lib/resume.js";
import { addToHistory } from "../../lib/profiles.js";
import { segmented } from "./job-detail.js";
import { getProfile } from "../../lib/storage.js";
import { resumeDoc, docToText } from "../../lib/resume-doc.js";
import { stripMarks } from "../../lib/marks.js";
import { resumeTemplate } from "../../lib/resume-templates.js";
import { resumePreview, resumeFontFor, fillPreview, uploadPreview } from "../paper.js";
import { openEditor } from "../editor/editor.js";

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
    // The address it was saved from: its key may be a posting id (greenhouse.io/jobs/123), no page.
    const url = art.pageUrl || "https://" + k.slice(4);
    let host = "";
    try {
      host = new URL(url).host.replace(/^www\./, "");
    } catch {}
    jobs.push({ url, company: job.company || "", title: job.title || "", host, art, at: art.updatedAt || 0 });
  }
  return jobs.sort((a, b) => b.at - a.at);
}

// The profile a resume document belongs to: its own (if that profile is still there), else the one shown.
const profileOf = (doc) => (doc?.profileId && store.profiles?.list?.some((p) => p.id === doc.profileId) ? doc.profileId : store.profile?.profileId);

// Ask the AI to read a resume PDF and fill its profile's resume sections.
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
  const { madeBy, ...profile } = await send("parseResume", { base64: doc.base64, name: doc.name, profileId: profileOf(doc) });
  // The view returned is the document's profile, which may not be the one shown.
  await reloadProfiles({ view: true });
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
  // With 2+ profiles a resume belongs to the profile shown. With one, resumes stay untagged as before.
  if (kind === "resume" && multiProfile() && store.profile?.profileId) doc.profileId = store.profile.profileId;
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

// Resumes from Documents: with one profile, uploadDocument as always. With more, the user says whose
// it is first: the profile shown (the default) or a new profile made from it.
export function uploadResume() {
  if (!multiProfile()) return uploadDocument("resume");
  return new Promise((resolve) => {
    let done = false;
    const shown = store.profile?.profileName || profileName(store.profile?.profileId) || "this profile";
    const input = h("input", { placeholder: "e.g. Data Science", maxlength: 60, "aria-label": "New profile name" });
    const use = h("button", { class: "choice-btn", "data-choice": "use" },
      h("strong", {}, `Use for ${shown}`),
      h("span", { class: "muted small" }, "It becomes this profile's resume and fills its entries."));
    const make = h("button", { class: "choice-btn", "data-choice": "new" },
      h("strong", {}, "New profile from this resume"),
      h("span", { class: "muted small" }, "Name it below. Jobs already in your history aren't added twice."));
    // Both choices are off while one runs, so a second press can't read the resume twice. Nothing is
    // awaited before uploadResumeFor's file picker: Chrome only opens it during the click.
    const run = async (args) => {
      if (use.disabled) return;
      use.disabled = make.disabled = true;
      try {
        if (await uploadResumeFor(args)) {
          done = true;
          d.close();
        }
      } finally {
        use.disabled = make.disabled = false;
      }
    };
    use.onclick = () => run({ profileId: store.profile?.profileId });
    make.onclick = () => {
      const name = input.value.trim();
      if (!name) {
        toast("Give the new profile a name first.", "err");
        input.focus();
        return;
      }
      run({ newProfileName: name });
    };
    const d = modal("Upload a resume", h("div", { class: "stack" },
      h("div", { class: "choice-list" }, use, make),
      field("New profile name", input)
    ), [{ label: "Cancel" }]);
    d.addEventListener("close", () => resolve(done));
  });
}

// Picks a resume PDF and reads it into a profile: profileId's, or a new one named newProfileName, which
// then becomes the one shown. The PDF becomes that profile's resume (its default); other profiles'
// resumes stay as they are. Returns false when nothing was read. Documents and the Career hub share it.
export async function uploadResumeFor({ profileId, newProfileName }) {
  if (!hasAi()) return toast("Reading a resume needs an AI key, or Chrome's built-in AI. Add one in Settings.", "err", 6000), false;
  const file = await pickFile();
  if (!file) return false;
  if (file.type !== "application/pdf") return toast("Upload a PDF file.", "err"), false;
  const base64 = await fileToBase64(file);
  const name = file.name.replace(/\.pdf$/i, "");
  toast("Reading your resume…", "", 60000);
  let view, madeBy;
  try {
    ({ madeBy, ...view } = await send("parseResume", { base64, name, profileId, newProfileName }));
  } catch (e) {
    toast(e.message, "err");
    return false;
  }
  const pid = view.profileId;
  // Tagged with its profile only with 2+ profiles; with one, every resume is its (one default).
  const onlyProfile = (await getProfiles()).list.length === 1;
  const doc = { id: "doc-" + Date.now().toString(36), kind: "resume", name, base64, createdAt: Date.now(), isDefault: true, text: view.resumeText };
  if (!onlyProfile) doc.profileId = pid;
  store.documents = withDefaultDocument([doc, ...(await getDocuments())], doc.id, { onlyProfile });
  await saveDocuments(store.documents); // makes it this profile's resume (resumeDocId)
  if (newProfileName) await setActiveProfile(pid);
  await reloadProfiles({ view: true });
  const n = (k) => view[k]?.length || 0;
  const local = madeBy === "chrome" ? " Read with Chrome's built-in AI, which is less accurate than an API key: check your profile." : "";
  toast(`${newProfileName ? `Made "${newProfileName}"` : "Read your resume"}: ${n("experience")} experience${n("experience") === 1 ? "" : "s"}, ${n("education")} school${n("education") === 1 ? "" : "s"}, ${n("projects")} project${n("projects") === 1 ? "" : "s"}.${local}`, "ok", local ? 9000 : 5000);
  return true;
}

// Reads a CV PDF with the user's AI provider into the shared history: entries the history doesn't have
// yet are added, none picked by any profile (each profile's entries stay as they are). Reading the same
// CV again adds nothing. Returns the CV's text for its thumbnail (markCvInUse saves it), or false.
async function importCv(doc) {
  if (!hasAi()) {
    toast("CV saved. Add your AI key, or turn on Chrome's built-in AI, in Settings, then use Read into my history.", "", 6000);
    return false;
  }
  toast("Reading your CV…", "", 60000);
  const parsed = await send("parseResume", { base64: doc.base64, name: doc.name });
  const cv = sectionsFromParsed(parsed);
  let added = 0;
  await updateBase((base) => {
    const out = addToHistory(base, cv);
    added = out.added;
    return out.base;
  });
  await reloadProfiles({ view: true });
  const what = added ? `${added} new entr${added === 1 ? "y" : "ies"} added to your history` : "everything in it was already in your history";
  toast(`CV read: ${what}. Turn on "Tailor from my whole history" in Settings to build resumes from it.`, "ok", 7000);
  return profileToResumeText({ ...store.profile, ...cv });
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
    else if (l.startsWith("### ")) {
      // Title and place on the left, dates on the right, as the PDF draws them.
      const parts = l.slice(4).split(" | ").filter(Boolean);
      const right = parts.length > 1 ? parts.pop() : "";
      p.append(h("div", { class: "pp-entry" }, h("span", {}, parts.join(", ")), right ? h("span", { class: "pp-when" }, right) : null));
    }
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
  const uploadsBody = h("div", {});
  const add = () => (isResume ? uploadResume() : uploadDocument(state.kind)).then((d) => d && ctx.refresh());
  const drawUploads = () => {
    const shown = uploads.filter((d) => matches(d.name));
    const newCard = h("button", { class: "doc-card new", "data-tour": isResume ? "new-resume" : null, onclick: add },
      h("div", { class: "paper new" }, icon("plus", "xxl")),
      h("div", { class: "doc-name" }, { resume: "New resume", cover: "New cover letter", cv: "New CV" }[state.kind])
    );
    if (state.q.trim() && !shown.length && uploads.length) return uploadsBody.replaceChildren(h("p", { class: "muted" }, "None of your uploads match your search."));
    // With 2+ profiles, resumes show under the profile they belong to.
    if (isResume && multiProfile()) return uploadsBody.replaceChildren(...resumeGroups(shown, newCard, ctx));
    uploadsBody.replaceChildren(h("div", { class: "doc-grid" }, newCard, ...shown.map((d) => docCard(d, ctx))));
  };

  // Tailored for jobs: one row per job with its tailored resume and cover letter. The newest
  // TAILOR_SHOWN show until "Show all"; a search always shows every match.
  const tailoredBody = h("div", {});
  const count = h("span", { class: "docs-count" });
  const drawTailored = () => {
    const shown = jobs.filter((j) => matches(j.company, j.title, j.host));
    count.textContent = shown.length === jobs.length ? String(jobs.length) : `${shown.length} of ${jobs.length}`;
    const cut = !state.allTailored && !state.q.trim() && shown.length > TAILOR_SHOWN;
    const more = cut ? h("button", { class: "set-action setting-row tailor-more", onclick: () => { state.allTailored = true; drawTailored(); } }, `Show all ${shown.length}`) : null;
    tailoredBody.replaceChildren(
      !jobs.length
        ? h("div", { class: "tailor-empty" }, icon("documents", "lg"), h("p", {}, "Nothing tailored yet. When you autofill a job, OpenApply tailors your resume for it and it shows up here."))
        : shown.length
          ? h("div", { class: "card tailor-list" }, (cut ? shown.slice(0, TAILOR_SHOWN) : shown).map((j) => tailoredRow(j, ctx)), more)
          : h("p", { class: "muted" }, "No tailored documents match your search.")
    );
  };
  drawUploads();
  drawTailored();
  // The built resumes redraw in place when a profile changes anywhere (the editor's window, another tab).
  const built = isResume ? h("div", {}, await builtSection(ctx)) : null;
  if (built) {
    let timer = null;
    const onStore = (e) => {
      if (!e.detail.some((k) => k === "profile" || k === "profiles" || k === "documents")) return;
      clearTimeout(timer);
      timer = setTimeout(async () => {
        if (!built.isConnected) return;
        const fresh = await builtSection(ctx).catch(() => null);
        if (built.isConnected) built.replaceChildren(...(fresh ? [fresh] : []));
      }, 400);
    };
    document.addEventListener("oa:store", onStore);
    addEventListener("hashchange", () => document.removeEventListener("oa:store", onStore), { once: true });
  }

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
      h("button", { class: "btn", onclick: add }, icon("plus", "sm"), "Add")
    ),
    built,
    h("section", { class: "docs-sec", "aria-labelledby": "docs-yours" },
      h("div", { class: "docs-sec-head" }, h("h2", { id: "docs-yours" }, { resume: "Uploaded", cover: "Your cover letters", cv: "Your CV" }[state.kind])),
      uploadsBody
    ),
    h("section", { class: "docs-sec", "aria-labelledby": "docs-tailored" },
      h("div", { class: "docs-sec-head" }, h("h2", { id: "docs-tailored" }, "Tailored for jobs"), count),
      h("p", { class: "muted small docs-sec-sub" }, "Made from your profile for one job each. Autofill uploads them on that job's application."),
      tailoredBody
    )
  );
}

// Resumes grouped by profile, the one shown first (it holds the New card even with no resume yet).
// Resumes from before profiles serve every profile without its own; a deleted profile's stay unused.
function resumeGroups(docs, newCard, ctx) {
  const shownId = store.profile?.profileId;
  const list = [...store.profiles.list].sort((a, b) => (b.id === shownId) - (a.id === shownId));
  const ids = new Set(list.map((p) => p.id));
  const groups = list.map((p) => ({ id: p.id, title: p.name, docs: docs.filter((d) => d.profileId === p.id) }));
  groups.push({ title: "Older uploads", note: "Used by any profile without its own resume.", docs: docs.filter((d) => !d.profileId) });
  groups.push({ title: "Not on a profile", note: "Its profile was deleted.", docs: docs.filter((d) => d.profileId && !ids.has(d.profileId)) });
  return groups
    .filter((g) => g.docs.length || g.id === shownId)
    .map((g) => h("div", { class: "doc-group" },
      h("h3", { class: "doc-group-head" }, g.title, g.note ? h("span", { class: "muted small" }, g.note) : null),
      h("div", { class: "doc-grid" }, g.id === shownId ? newCard : null, ...g.docs.map((d) => docCard(d, ctx)))
    ));
}

// Opens the editor on a job's tailored resume or cover letter, then draws the page again.
async function editTailored(j, f, ctx) {
  await openEditor({ kind: f.kind === "resume" ? "tailored" : "letter", url: j.url }).catch((e) => toast(e.message, "err"));
  ctx.refresh();
}

// Each profile's resume as autofill uploads it: built from its entries in its template, with Edit,
// Preview and Download. A profile on "Upload my own PDF instead" says so.
async function builtSection(ctx) {
  const list = store.profiles?.list?.length ? store.profiles.list : [{ id: store.profile?.profileId, name: store.profile?.profileName }];
  // A profile with no template yet gets the one the background picks (classic for a serif upload).
  const views = await Promise.all(list.map(async (p) => {
    const v = await getProfile({ profileId: p.id }).catch(() => null);
    if (!v || v.template || v.ownPdf || !["education", "experience", "projects", "other"].some((k) => v[k]?.length)) return v;
    await send("builtResume", { profileId: v.profileId }).catch(() => null);
    return getProfile({ profileId: v.profileId }).catch(() => v);
  }));
  const cards = views.filter(Boolean).map((v) => builtCard(v, ctx));
  if (!cards.length) return null;
  return h("section", { class: "docs-sec", "aria-labelledby": "docs-built" },
    h("div", { class: "docs-sec-head" }, h("h2", { id: "docs-built" }, multiProfile() ? "Built from your profiles" : "Built from your profile")),
    h("p", { class: "muted small docs-sec-sub" }, "What autofill uploads when a job has no tailored resume. Edit the wording, order and look."),
    h("div", { class: "doc-grid" }, cards));
}

// A sketch of the built resume in its template's look: name style, section titles, one- or
// two-line headings and font. Drawn from the doc, so it changes as soon as the profile does.
function builtPaper(v) {
  const template = v.template || "modern";
  return fillPreview(h("div", { class: "paper" }), resumePreview(resumeDoc(v), { template, size: v.resumeSize ?? null, font: resumeFontFor(v, template) }));
}

function builtCard(v, ctx) {
  const entries = ["education", "experience", "projects", "other"].some((k) => v[k]?.length);
  const name = multiProfile() ? `${v.profileName} resume` : "Your resume";
  const pdf = async () => {
    const b = await send("builtResume", { profileId: v.profileId });
    if (!b?.base64) throw new Error("This profile uploads your own PDF.");
    return b.base64;
  };
  const edit = async () => {
    await openEditor({ kind: "profile", profileId: v.profileId }).catch((e) => toast(e.message, "err"));
    await reloadProfiles({ view: true });
    ctx.refresh();
  };
  const fileName = [v.firstName, v.lastName, "Resume"].filter(Boolean).join("_").replace(/[^\w.-]+/g, "_") + ".pdf";
  const sub = v.ownPdf ? "Uploads your own PDF instead" : entries ? resumeTemplate(v.template || "modern").name : "No entries yet";
  return h("div", { class: "doc-card built" },
    h("button", { class: "paper-btn", "aria-label": `Edit ${name}`, disabled: !!v.ownPdf, onclick: edit }, entries ? builtPaper(v) : paper("", "resume")),
    h("div", { class: "doc-foot" },
      h("div", { class: "grow" }, h("div", { class: "doc-name" }, name), h("div", { class: "muted small" }, sub)),
      h("div", { class: "row built-actions" },
        h("button", { class: "btn small", disabled: !!v.ownPdf, onclick: edit }, "Edit"),
        h("button", { class: "btn small ghost", disabled: !!v.ownPdf || !entries, onclick: () => pdf().then((b) => window.open(base64ToBlobUrl(b), "_blank")).catch((e) => toast(e.message, "err")) }, "Preview"),
        h("button", { class: "btn small ghost", disabled: !!v.ownPdf || !entries, onclick: () => pdf().then((b) => downloadBase64(b, fileName)).catch((e) => toast(e.message, "err")) }, "Download"))));
}

const TAILOR_SHOWN = 10;

// One job's tailored documents on one line: logo, company · title, a chip per file (opens the
// editor), when, and a menu with preview, download, the posting, and delete.
function tailoredRow(j, ctx) {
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
      ...files.map((f) => ({ label: `Preview ${f.label.toLowerCase()}`, onClick: () => preview(f) })),
      ...files.map((f) => ({ label: `Download ${f.label.toLowerCase()}`, onClick: () => downloadBase64(f.base64, f.file) })),
      { label: "Open job posting", onClick: () => window.open(j.url, "_blank", "noopener") },
      ...files.map((f) => ({ label: `Delete ${f.label.toLowerCase()}`, danger: true, onClick: () => removeTailored(j, f, ctx) })),
    ]);

  return h("article", { class: "tailor-row", "aria-label": `${company}${j.title ? ", " + j.title : ""}` },
    companyLogo(company, "", { url: j.url, logo: !!j.company }),
    h("div", { class: "tailor-text" },
      h("span", { class: "tailor-co" }, company),
      h("span", { class: "tailor-title" }, j.title || "Untitled job")),
    h("div", { class: "tailor-files" },
      files.map((f) => h("button", { class: "tailor-file " + f.kind, "aria-label": `Edit the ${f.label.toLowerCase()} for ${company}`, onclick: () => editTailored(j, f, ctx) },
        f.kind === "cover" ? "Letter" : f.label))),
    h("span", { class: "tailor-when muted small", title: j.at ? new Date(j.at).toLocaleString() : "" }, j.at ? timeAgo(j.at) : ""),
    more
  );
}

function docCard(d, ctx) {
  // No text of its own: the resume of the profile shown borrows that profile's resume text.
  const shownProfile = store.profiles?.list?.find((p) => p.id === store.profile?.profileId);
  const text = d.text || (d.kind === "resume" && resumeDocFor(store.documents, shownProfile, { onlyProfile: !multiProfile() })?.id === d.id ? store.profile.resumeText : "");
  const more = h("button", { class: "icon-btn", "aria-label": `Actions for ${d.name}` }, icon("kebab"));
  const items = [
    { label: "Preview", onClick: () => window.open(base64ToBlobUrl(d.base64), "_blank") },
    { label: "Download", onClick: () => downloadBase64(d.base64, d.name.replace(/[^\w.-]+/g, "_") + ".pdf") },
  ];
  if (d.kind === "resume" && !d.isDefault) items.push({ label: "Set as default", onClick: () => setDefault(d, ctx) });
  if (d.kind === "resume") items.push({ label: "Read again", onClick: () => importResume(d).then(() => ctx.refresh()).catch((e) => toast(e.message, "err")) });
  if (d.kind === "cv") items.push({ label: d.isDefault ? "Read this CV again" : "Read into my history", onClick: () => useCv(d, ctx) });
  items.push({ label: "Rename", onClick: () => rename(d, ctx) });
  items.push({ label: "Delete", danger: true, onClick: () => remove(d, ctx) });
  more.onclick = () => menu(more, items);
  return h("div", { class: "doc-card" },
    h("button", { class: "paper-btn", "aria-label": `Preview ${d.name}`, onclick: () => window.open(base64ToBlobUrl(d.base64), "_blank") },
      text ? fillPreview(h("div", { class: "paper" }), uploadPreview({ text, base64: d.base64, kind: d.kind })) : paper("", d.kind),
      d.isDefault ? h("span", { class: "default-star", title: d.kind === "cv" ? "The CV read last" : multiProfile() ? "This profile's resume" : "Default resume" }, icon("star", "sm")) : null
    ),
    h("div", { class: "doc-foot" },
      h("div", { class: "grow" }, h("div", { class: "doc-name" }, d.name), h("div", { class: "muted small" }, [timeAgo(d.createdAt), "PDF"].filter(Boolean).join(" · "))),
      more
    )
  );
}

// Reads this CV into the history (the others' entries stay there too).
async function useCv(d, ctx) {
  await markCvInUse(d);
  ctx.refresh();
}

// Reads the CV, and only when that worked gives it the star (the CV read last).
async function markCvInUse(d) {
  const text = await importCv(d).catch((e) => (toast(e.message, "err"), false));
  if (text === false) return false;
  // One write for the text and the star: a second could be undone by the page's reload of the first.
  store.documents = store.documents.map((x) => (x.kind === "cv" ? { ...x, isDefault: x.id === d.id, ...(x.id === d.id ? { text } : {}) } : x));
  await saveDocuments(store.documents);
  return true;
}

async function setDefault(d, ctx) {
  store.documents = withDefaultDocument(store.documents, d.id, { onlyProfile: !multiProfile() });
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

// A CV's entries were read into the shared history, so deleting the PDF leaves them there (they're
// removed from the Career hub). The star moves to the next document of its kind (a resume's, within
// its profile), without reading anything.
async function remove(d, ctx) {
  const cv = d.kind === "cv";
  if (!confirm(cv ? `Delete "${d.name}"? Its entries stay in your history.` : `Delete "${d.name}"?`)) return;
  const docs = withoutDocument(store.documents, d.id, { onlyProfile: !multiProfile() });
  store.documents = docs;
  await saveDocuments(docs);
  toast(cv ? "Deleted. Its entries stay in your history." : "Deleted.");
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
