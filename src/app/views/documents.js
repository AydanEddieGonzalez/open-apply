// Documents: uploaded resumes and cover letters, plus the tailored resumes and cover
// letters OpenApply generated for specific jobs.

import { h, icon, send, toast, menu, modal, field, timeAgo, fileToBase64, base64ToBlobUrl, downloadBase64, pageTitle } from "../ui.js";
import { store } from "../app.js";
import { saveDocuments, saveProfile, saveJobArtifacts, getAllJobArtifacts } from "../../lib/storage.js";
import { mergeParsedResume } from "../../lib/resume.js";
import { segmented } from "./job-detail.js";

const state = { kind: "resume", q: "" };

// All documents for a kind: uploads first, then generated ones newest first.
async function collect(kind) {
  const uploads = store.documents.filter((d) => d.kind === kind).map((d) => ({ ...d, origin: "upload" }));
  const all = await getAllJobArtifacts();
  const generated = [];
  for (const [k, art] of Object.entries(all)) {
    if (!art) continue;
    const job = art.job || {};
    const label = [job.company, job.title].filter(Boolean).join(" ") || k.slice(4);
    if (kind === "resume" && art.tailoredPdf) {
      generated.push({ id: k + ":r", key: k, kind, origin: "tailored", name: `Resume for ${label}`, base64: art.tailoredPdf, text: art.tailoredText, createdAt: art.updatedAt, url: "https://" + k.slice(4) });
    }
    if (kind === "cover" && art.coverLetterPdf) {
      generated.push({ id: k + ":c", key: k, kind, origin: "tailored", name: `Cover letter for ${label}`, base64: art.coverLetterPdf, text: art.coverLetter, createdAt: art.updatedAt, url: "https://" + k.slice(4) });
    }
  }
  generated.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
  return [...uploads, ...generated];
}

// Ask the AI to read a resume PDF and fill the profile's resume sections.
export async function importResume(doc) {
  const s = store.settings;
  if (!s.keys[s.provider]) {
    // Remember it: saving a key in Settings finishes the import.
    store.documents = store.documents.map((d) => (d.id === doc.id ? { ...d, pendingImport: true } : d));
    await saveDocuments(store.documents);
    toast("Resume saved. Add your AI key in Settings and OpenApply will fill your profile from it.", "", 6000);
    return false;
  }
  toast("Reading your resume and filling your profile…", "", 60000);
  const parsed = await send("parseResume", { base64: doc.base64, name: doc.name });
  const profile = mergeParsedResume(store.profile, parsed);
  await saveProfile(profile);
  store.profile = profile;
  // Keep the extracted text with the document for its thumbnail.
  store.documents = store.documents.map((d) => (d.id === doc.id ? { ...d, text: profile.resumeText, pendingImport: false } : d));
  await saveDocuments(store.documents);
  const n = (k) => profile[k]?.length || 0;
  toast(`Profile filled from your resume: ${n("experience")} experience${n("experience") === 1 ? "" : "s"}, ${n("education")} school${n("education") === 1 ? "" : "s"}, ${n("projects")} project${n("projects") === 1 ? "" : "s"}.`, "ok", 5000);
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
  if (kind !== "resume") toast("Cover letter uploaded.", "ok");
  else if (!isDefault) toast("Resume uploaded. Set it as default to fill your profile from it and use it for autofill.", "ok", 5000);
  else toast("Resume uploaded.", "ok");
  if (isDefault && autoImport) await importResume(doc).catch((e) => toast(e.message, "err"));
  return doc;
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
  if (params[0] === "cover") state.kind = "cover";
  const docs = await collect(state.kind);
  const q = state.q.toLowerCase();
  const shown = docs.filter((d) => !q || d.name.toLowerCase().includes(q));

  const search = h("input", { type: "search", placeholder: "Search documents", value: state.q, "aria-label": "Search documents" });
  search.oninput = () => {
    state.q = search.value;
    grid.replaceChildren(...cards());
  };

  const cards = () => {
    const qq = state.q.toLowerCase();
    return [
      h("button", { class: "doc-card new", onclick: () => uploadDocument(state.kind).then((d) => d && ctx.refresh()) },
        h("div", { class: "paper new" }, icon("plus", "xxl")),
        h("div", { class: "doc-name" }, state.kind === "resume" ? "New resume" : "New cover letter")
      ),
      ...docs.filter((d) => !qq || d.name.toLowerCase().includes(qq)).map((d) => docCard(d, ctx)),
    ];
  };
  const grid = h("div", { class: "doc-grid" }, cards());
  // The page re-renders on switch, so start the thumb where it last was and let it slide over.
  const kindIndex = state.kind === "resume" ? 0 : 1;
  const segFrom = state.segIndex ?? kindIndex;
  state.segIndex = kindIndex;

  return h("div", { class: "page wide" },
    pageTitle("Documents", "Your resumes and cover letters, plus the ones OpenApply tailored for each job."),
    h("div", { class: "docs-top" },
      h("label", { class: "search grow" }, icon("jobs", "sm"), search),
      segmented(["Resumes", "Cover letters"], kindIndex, (i) => {
        state.kind = i === 0 ? "resume" : "cover";
        ctx.refresh();
      }, { from: segFrom }),
      h("button", { class: "btn", onclick: () => uploadDocument(state.kind).then((d) => d && ctx.refresh()) }, icon("plus", "sm"), "Add")
    ),
    shown.length || !q ? grid : h("p", { class: "muted" }, "No documents match your search."),
    state.kind === "resume" ? h("p", { class: "muted small foot-note" }, "Tailored resumes are made per job from your profile and uploaded automatically when you autofill that job.") : null
  );
}

function docCard(d, ctx) {
  const text = d.text || (d.origin === "upload" && d.isDefault && d.kind === "resume" ? store.profile.resumeText : "");
  const more = h("button", { class: "icon-btn", "aria-label": `Actions for ${d.name}` }, icon("kebab"));
  const items = [
    { label: "Preview", onClick: () => window.open(base64ToBlobUrl(d.base64), "_blank") },
    { label: "Download", onClick: () => downloadBase64(d.base64, d.name.replace(/[^\w.-]+/g, "_") + ".pdf") },
  ];
  if (d.origin === "upload") {
    if (d.kind === "resume" && !d.isDefault) items.push({ label: "Set as default", onClick: () => setDefault(d, ctx) });
    if (d.kind === "resume") items.push({ label: "Fill profile from this resume", onClick: () => importResume(d).then(() => ctx.refresh()).catch((e) => toast(e.message, "err")) });
    items.push({ label: "Rename", onClick: () => rename(d, ctx) });
    items.push({ label: "Delete", danger: true, onClick: () => remove(d, ctx) });
  } else {
    items.push({ label: "Open job posting", onClick: () => window.open(d.url, "_blank", "noopener") });
    items.push({ label: "Delete", danger: true, onClick: () => removeGenerated(d, ctx) });
  }
  more.onclick = () => menu(more, items);
  return h("div", { class: "doc-card" },
    h("button", { class: "paper-btn", "aria-label": `Preview ${d.name}`, onclick: () => window.open(base64ToBlobUrl(d.base64), "_blank") },
      paper(text, d.kind),
      d.isDefault ? h("span", { class: "default-star", title: "Default resume" }, icon("star", "sm")) : null,
      d.origin === "tailored" ? h("span", { class: "tag-ai" }, "Tailored") : null
    ),
    h("div", { class: "doc-foot" },
      h("div", { class: "grow" }, h("div", { class: "doc-name" }, d.name), h("div", { class: "muted small" }, [timeAgo(d.createdAt), "PDF"].filter(Boolean).join(" · "))),
      more
    )
  );
}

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
  ctx.refresh();
}

async function removeGenerated(d, ctx) {
  if (!confirm(`Delete "${d.name}"?`)) return;
  const url = d.url;
  const patch = d.id.endsWith(":r") ? { tailoredText: null, tailoredPdf: null, tailoredNotes: null } : { coverLetter: null, coverLetterPdf: null };
  await saveJobArtifacts(url, patch);
  toast("Deleted.");
  ctx.refresh();
}
