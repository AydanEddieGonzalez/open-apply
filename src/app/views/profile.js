// Profile: the career hub. Left column is your card and section nav; right column is
// the section: Profile (resume sections), Personal Info, Job Preferences, or Settings.

import { h, icon, send, toast, modal, menu, field, chipsInput, toggleSwitch, fmtDate, base64ToBlobUrl, companyLogo, busy, tempObjectUrl, pageTitle, timeAgo } from "../ui.js";
import { openFeedbackDialog } from "../feedback-form.js";
import { store, go, multiProfile, reloadProfiles, hasAi } from "../app.js";
import { exportData, importData, updateProfile as saveProfilePatch, removeEntry, resumeDocFor, deleteHistoryEntry, updateProfiles, createProfile, renameProfile, deleteProfile, setActiveProfile, saveDocuments, updateSettings, getSettings, DEFAULT_PROFILE, DEFAULT_SETTINGS } from "../../lib/storage.js";
import { syncDerived } from "../../lib/resume.js";
import { keepSectionIds } from "../../lib/profiles.js";
import { withCommonQuestions, answersAfterEdit, COMMON_QUESTIONS } from "../../lib/answers.js";
import { companyFromLink, followCompany, followedLabel, JOB_TYPES, CATEGORIES } from "../../lib/jobs.js";
import { uploadDocument, importResume, providerName, uploadResumeFor } from "./documents.js";
import { startTour } from "../guide-ui.js";
import { localAiBox } from "../local-ai-ui.js";
import { TEMPLATES, LENGTHS, TONES, letterOptions, savedLetterOptions } from "../../lib/letter-templates.js";
import { modelChoices } from "../../lib/models.js";
import { siteKey } from "../../lib/vault.js";
import { unrenderableChars } from "../../lib/pdf.js";
import { openEditor } from "../editor/editor.js";
import { stripMarks, editableBullets, bulletsFromEditable } from "../../lib/marks.js";

const SECTIONS = [
  ["profile", "Profile", "Edit autofill information", "pencil"],
  ["personal", "Personal info", "Edit demographic data", "chart"],
  ["preferences", "Job preferences", "Refine your job search", "briefcase"],
  ["answers", "Common questions", "Answers reused on applications", "list"],
  ["passwords", "Passwords", "Accounts made on job sites", "key"],
  ["settings", "Settings", "AI provider and behavior", "gear"],
];

// Only the changed keys are written, onto the profile as it is in storage now: the page's copy can
// be older than an answer the background just learned, and writing it back whole would drop that.
// The edit goes to the profile shown (with more than one, shared fields still land on every profile).
async function updateProfile(patch, msg = "Saved.") {
  const p = await saveProfilePatch((latest) => syncDerived({ ...latest, ...patch }, latest), { profileId: store.profile?.profileId });
  store.profile = p;
  await reloadProfiles();
  if (msg) toast(msg, "ok");
}

// The profiles list and the history as stored now: the page reads picks, wording, and the history
// from them, and the storage listener that also reloads them may not have run before the redraw.

const activeProfile = () => store.profiles?.list?.find((p) => p.id === store.profile?.profileId) || null;
const shownName = () => store.profile?.profileName || activeProfile()?.name || "this profile";
const sharedNote = () => (multiProfile() ? h("p", { class: "shared-note muted small" }, icon("user", "sm"), "Shared by all profiles") : null);

export async function render(ctx, params) {
  const section = SECTIONS.some((s) => s[0] === params[0]) ? params[0] : "profile";
  const p = store.profile;
  const name = [p.firstName, p.lastName].filter(Boolean).join(" ") || "Your name";
  const headline = p.currentTitle ? `${p.currentTitle}${p.currentCompany ? " @ " + p.currentCompany : ""}` : p.school ? `${p.major || "Student"} @ ${p.school}` : "Add your experience to your profile";

  const status = h("select", { class: "status-chip", "aria-label": "Job search status", value: p.jobSearchStatus, onchange: (e) => updateProfile({ jobSearchStatus: e.target.value }, "") },
    ["Actively looking", "Open to offers", "Not looking"].map((s) => h("option", { value: s }, s))
  );

  const left = h("div", { class: "stack" },
    h("div", { class: "card hub" },
      h("button", { class: "icon-btn corner", title: "Edit contact info", "aria-label": "Edit contact info", onclick: () => editContact(ctx) }, icon("pencil")),
      h("div", { class: "hub-avatar" }, ((p.firstName[0] || "") + (p.lastName[0] || "")).toUpperCase() || icon("user")),
      h("div", { class: "profile-name" }, name),
      h("div", { class: "hub-headline" }, headline),
      h("div", { class: "hub-status" }, h("div", { class: "muted small strong" }, "Job search status"), status),
      h("hr"),
      h("h3", {}, "Career hub"),
      h("nav", { class: "hub-nav", "aria-label": "Profile sections" },
        SECTIONS.map(([id, title, desc, ic]) =>
          h("a", { href: "#profile/" + id, class: id === section ? "on" : "", "aria-current": id === section ? "page" : null },
            icon(ic), h("span", { class: "grow" }, h("strong", {}, title), h("span", {}, desc)), icon("right", "sm"))
        )
      )
    ),
    aiCard(ctx)
  );

  const right = { profile: profileSection, personal: personalSection, preferences: preferencesSection, answers: answersSection, passwords: passwordsSection, settings: settingsSection }[section](ctx);
  // #profile/settings/inbox (the "Check email" button with Inbox check off): straight to that card,
  // once the page is drawn (the router scrolls to the top first).
  if (section === "settings" && params[1] === "inbox") setTimeout(() => document.getElementById("inbox-check")?.scrollIntoView({ behavior: "smooth", block: "center" }), 150);
  return h("div", { class: "page wide profile-page" },
    pageTitle("Profile", "What OpenApply fills your applications with. Edit anything here.", profileSwitcher(ctx)),
    h("div", { class: "profile-grid" }, left, h("div", { class: "stack", "data-tour": section === "profile" ? "profile" : null }, right))
  );
}

// ---------- Profiles ----------
// With one profile only a small "New profile" link shows. With more, "Profile: <name> ▾" switches the
// profile this page shows (and autofill uses by default), and holds New profile, Rename, and Delete.
function profileSwitcher(ctx) {
  if (!multiProfile()) return h("button", { class: "link small new-profile-link", onclick: () => newProfileDialog(ctx) }, "New profile");
  const btn = h("button", { class: "btn profile-switch", "aria-haspopup": "menu" }, h("span", {}, "Profile: ", h("strong", {}, shownName())), icon("down", "sm"));
  btn.onclick = () =>
    menu(btn, [
      ...store.profiles.list.map((p) => ({
        label: p.id === store.profile.profileId ? [icon("check", "sm"), p.name] : p.name,
        onClick: () => switchTo(ctx, p.id),
      })),
      { label: [icon("plus", "sm"), "New profile"], onClick: () => newProfileDialog(ctx) },
      { label: "Rename", onClick: () => renameDialog(ctx) },
      { label: "Delete", danger: true, onClick: () => removeProfile(ctx) },
    ]);
  return btn;
}

async function switchTo(ctx, id) {
  if (id === store.profile?.profileId) return;
  await setActiveProfile(id);
  await reloadProfiles({ view: true });
  ctx.refresh();
}

function renameDialog(ctx) {
  const id = store.profile.profileId;
  const input = h("input", { value: shownName(), maxlength: 60 });
  modal("Rename profile", field("Name", input), [
    { label: "Cancel" },
    {
      label: "Save",
      primary: true,
      onClick: async () => {
        const name = input.value.trim();
        if (!name) return toast("Give it a name.", "err"), false;
        await renameProfile(id, name);
        await reloadProfiles({ view: true });
        toast("Renamed.", "ok");
        ctx.refresh();
      },
    },
  ]);
  setTimeout(() => input.select(), 0);
}

// The history and the documents stay: other profiles may use them.
async function removeProfile(ctx) {
  if (store.profiles.list.length < 2) return toast("Keep at least one profile.", "err");
  const name = shownName();
  if (!confirm(`Delete the profile "${name}"? Your history and documents stay.`)) return;
  await deleteProfile(store.profile.profileId);
  await reloadProfiles({ view: true });
  toast(`Deleted "${name}".`, "ok");
  ctx.refresh();
}

// Name it, then fill it from a resume (recommended) or copy the profile shown.
function newProfileDialog(ctx) {
  const input = h("input", { placeholder: "e.g. Data Science", maxlength: 60, "aria-label": "Profile name" });
  const from = shownName();
  const nameOf = () => {
    const name = input.value.trim();
    if (!name) toast("Give it a name first.", "err");
    return name;
  };
  let d;
  const upload = h("button", { class: "choice-btn" },
    h("strong", {}, "Upload a resume", h("span", { class: "tag" }, "Recommended")),
    h("span", { class: "muted small" }, "Your AI reads it into the new profile. Jobs already in your history aren't added twice."));
  // Both choices are off while one runs, so a second press can't make a second profile.
  const busyBoth = async (fn) => {
    if (upload.disabled) return;
    upload.disabled = copy.disabled = true;
    try {
      await fn();
    } finally {
      upload.disabled = copy.disabled = false;
    }
  };
  upload.onclick = () => busyBoth(async () => {
    const name = nameOf();
    if (!name) return;
    if (!hasAi()) return toast("Reading a resume needs an AI key, or Chrome's built-in AI. Add one in Settings, or start from a copy.", "err", 6000);
    const ok = await uploadResumeFor({ newProfileName: name });
    if (!ok) return;
    d.close();
    ctx.refresh();
  });
  const copy = h("button", { class: "choice-btn" },
    h("strong", {}, `Start from a copy of ${from}`),
    h("span", { class: "muted small" }, "Same entries, skills, and preferences. Change them after."));
  copy.onclick = () => busyBoth(async () => {
    const name = nameOf();
    if (!name) return;
    const id = await createProfile({ name, copyOf: store.profile.profileId });
    await setActiveProfile(id);
    await reloadProfiles({ view: true });
    d.close();
    toast(`Made "${name}".`, "ok");
    ctx.refresh();
  });
  d = modal("New profile", h("div", { class: "stack" },
    h("p", { class: "muted" }, "A profile is one version of you, like Product or Data Science, with its own entries, skills, and job preferences. Your contact info and answers are shared."),
    field("Name", input),
    h("div", { class: "choice-list" }, upload, copy)
  ), [{ label: "Cancel" }]);
  setTimeout(() => input.focus(), 0);
}

function aiCard(ctx) {
  const s = store.settings;
  const hasKey = !!s.keys[s.provider];
  const local = !hasKey && store.aiLocal?.state === "available";
  const btn = h("button", { class: "btn block" }, "Test my key");
  btn.onclick = () =>
    busy(btn, "Testing…", async () => {
      await send("testKey");
      toast(`Your ${providerName()} key works.`, "ok");
    });
  return h("div", { class: "card ai-card" },
    h("div", { class: "ai-card-head" }, h("div", {}, h("div", { class: "muted small" }, "Your AI"), h("h2", {}, providerName())), h("span", { class: "ai-badge" }, icon("sparkle"))),
    h("p", { class: "muted small" }, hasKey ? `Using ${s.models[s.provider]}. Your key stays in this browser.` : local ? "Using Chrome's built-in AI on this computer. It's less accurate than an API key." : "Add an API key to tailor resumes, write cover letters, and answer questions."),
    h("ul", { class: "ai-feats" },
      [["Resume tailoring", s.autoTailor || s.tailorOnFill], ["AI response writer", s.answerCustomQuestions], ["Cover letters", true]].map(([t, on]) => h("li", { class: on ? "" : "off" }, icon(on ? "checkCircle" : "x", "sm"), t))
    ),
    hasKey ? btn : h("a", { class: "btn primary block", href: "#profile/settings" }, "Add API key")
  );
}

// ---------- Profile section ----------
function profileSection(ctx) {
  const p = store.profile;
  const s = store.settings;
  // This profile's own resume: the one autofill uploads for it.
  const resume = resumeDocFor(store.documents, activeProfile(), { onlyProfile: !multiProfile() });
  const upload = () => (multiProfile() ? uploadResumeFor({ profileId: p.profileId }) : uploadDocument("resume", { makeDefault: true })).then((d) => d && ctx.refresh());
  const covers = store.documents.filter((d) => d.kind === "cover").length;
  const extra = h("textarea", { rows: 4, value: p.extraContext, placeholder: "Why you like certain domains, availability, projects not on your resume…" });

  return [
    mismatchCard(ctx),
    h("div", { class: "card" },
      h("h2", { class: "big" }, "This profile is what OpenApply uses to fill your applications"),
      h("div", { class: "duo" },
        h("div", { class: "panel" },
          h("div", { class: "panel-head" }, icon("sparkle"), h("strong", { class: "grow" }, "Answer questions with AI"), toggleSwitch(s.answerCustomQuestions, async (v) => {
            store.settings = await updateSettings((s) => ({ ...s, answerCustomQuestions: v }));
          }, "Answer questions with AI")),
          h("div", { class: "panel-line" }, icon("documents", "sm"), "Custom questions answered from your resume"),
          h("div", { class: "panel-line" }, icon("shield", "sm"), "Never invents experience or skills")
        ),
        h("div", { class: "panel" },
          h("div", { class: "panel-head" }, icon("upload"), h("strong", { class: "grow" }, "Fill your profile from a resume"), h("button", { class: "btn primary", onclick: upload }, "Upload resume")),
          h("p", { class: "muted" }, "Upload a PDF and your AI reads it into the sections below. You can edit everything after.")
        )
      )
    ),
    builtNoteCard(ctx),
    resumeCard(ctx, resume, upload),
    h("div", { class: "card" },
      cardHead("Cover letter", () => go("#documents/cover")),
      docRow("cover", `${covers} uploaded cover letter${covers === 1 ? "" : "s"}`, "OpenApply also writes one per job from the job page", h("a", { class: "btn", href: "#documents/cover" }, "View cover letters")),
      h("hr"),
      h("h2", {}, "Extra context for AI"),
      h("p", { class: "muted" }, "Anything that helps answer custom questions. The AI won't claim anything that isn't here or on your resume."),
      extra,
      h("div", { class: "row" }, h("button", { class: "btn", onclick: () => updateProfile({ extraContext: extra.value }) }, "Save context"))
    ),
    h("div", { class: "card" },
      cardHead("Contact", () => editContact(ctx)),
      sharedNote(),
      h("div", { class: "kv" },
        kv("Name", [p.firstName, p.lastName].filter(Boolean).join(" ")),
        kv("Email", p.email),
        kv("Phone", p.phone),
        kv("Location", [p.city, p.state, p.country].filter(Boolean).join(", ")),
        kv("LinkedIn", p.linkedin),
        kv("GitHub", p.github),
        kv("Website", p.website)
      )
    ),
    entriesCard(ctx, "Work experience", "experience", (e) => [e.title, e.company, [e.start, e.end].filter(Boolean).join(" - "), e.location], EXP_FIELDS),
    entriesCard(ctx, "Education", "education", (e) => [e.school, [e.degree, e.major].filter(Boolean).join(", "), [e.start, e.end].filter(Boolean).join(" - "), e.gpa && `GPA ${e.gpa}`], EDU_FIELDS),
    entriesCard(ctx, "Projects", "projects", (e) => [e.name, e.tech, [e.start, e.end].filter(Boolean).join(" - ")], PROJ_FIELDS),
    skillsCard(ctx),
    cvCard(),
    p.other?.length || store.base?.other?.length ? otherCard(ctx) : null,
  ];
}

// The profile's entries changed since its resume PDF was read (added, removed, moved, or worded
// differently), so the PDF autofill uploads shows something else. Tailor makes one per job; Upload
// reads a new one into this profile.
function mismatchCard(ctx) {
  // Only with "Upload my own PDF instead" on: otherwise autofill uploads the resume built from the entries.
  if (!multiProfile() || !store.profile.resumeMismatch || !store.profile.ownPdf) return null;
  const upload = h("button", { class: "btn" }, "Upload");
  upload.onclick = () => uploadResumeFor({ profileId: store.profile.profileId }).then((ok) => ok && ctx.refresh());
  const tailor = h("button", { class: "btn primary", onclick: () => {
    go("#documents");
    setTimeout(() => document.getElementById("docs-tailored")?.scrollIntoView({ behavior: "smooth", block: "start" }), 300);
  } }, "Tailor");
  return h("div", { class: "card mismatch-card", role: "status" },
    icon("documents"),
    h("div", { class: "grow" },
      h("strong", {}, "Your resume PDF doesn't match this profile's entries."),
      h("div", { class: "muted small" }, "Autofill still uploads it. Tailor one for a job, or upload a resume that matches.")),
    h("div", { class: "row" }, tailor, upload));
}

// The editor for the profile shown; the page is drawn again from what it saved.
async function editResume(ctx) {
  await openEditor({ kind: "profile", profileId: store.profile?.profileId }).catch((e) => toast(e.message, "err"));
  await reloadProfiles({ view: true });
  ctx.refresh();
}

// A name (or a lot of words) the PDF fonts can't draw: the resume can't be built, so the upload stays.
const cantBuild = (p) => unrenderableChars([p.firstName, p.lastName].filter(Boolean).join(" ")) > 0 || unrenderableChars(p.resumeText) > 5;

// Shown once to people whose resume was their uploaded PDF before resumes were built from entries.
function builtNoteCard(ctx) {
  const p = store.profile;
  if (p.builtNoteSeen !== false || p.ownPdf) return null;
  const seen = () => updateProfile({ builtNoteSeen: true }, "");
  return h("div", { class: "card built-note", role: "status" },
    icon("documents"),
    h("div", { class: "grow" }, h("strong", {}, "Your resume is now built from your profile."), h("div", { class: "muted small" }, "Open the editor to check it.")),
    h("div", { class: "row" },
      h("button", { class: "btn", onclick: () => seen().then(() => ctx.refresh()) }, "Dismiss"),
      h("button", { class: "btn primary", onclick: () => seen().then(() => editResume(ctx)) }, "Open editor")));
}

// The resume autofill uploads: built from this profile's entries in its template (Edit resume), or
// the uploaded PDF with "Upload my own PDF instead" on.
function resumeCard(ctx, resume, upload) {
  const p = store.profile;
  const locked = cantBuild(p);
  const own = !!p.ownPdf || locked;
  const uploaded = resume
    ? docRow("resume", resume.name, `Uploaded ${fmtDate(resume.createdAt)}`, h("button", { class: "btn", onclick: () => window.open(base64ToBlobUrl(resume.base64), "_blank") }, "Preview"), own)
    : docRow("resume", "No PDF uploaded", own ? "Upload one for autofill to use" : "Optional: OpenApply builds your resume from this profile", h("button", { class: own ? "btn primary" : "btn", onclick: upload }, "Upload resume"));
  return h("div", { class: "card" },
    h("div", { class: "card-head" }, h("h2", {}, "Resume"), h("div", { class: "grow" }),
      h("button", { class: "btn primary", disabled: own, title: own ? "Your own PDF is uploaded instead" : null, onclick: () => editResume(ctx) }, icon("pencil", "sm"), "Edit resume")),
    h("p", { class: "muted small" }, own ? "Autofill uploads your own PDF." : "Autofill uploads a resume built from this profile, in its template. Edit the wording, order and look in the editor."),
    h("div", { class: "own-pdf-row" },
      h("div", { class: "grow" }, h("strong", {}, "Upload my own PDF instead"), locked ? h("div", { class: "muted small" }, "Your resume uses characters our PDF fonts can't draw, so we'll keep uploading your own PDF.") : null),
      locked ? h("span", { class: "tag" }, "On") : toggleSwitch(!!p.ownPdf, (v) => updateProfile({ ownPdf: v }, "").then(() => ctx.refresh()), "Upload my own PDF instead")),
    uploaded);
}

function cardHead(title, onEdit, ic = "pencil") {
  return h("div", { class: "card-head" }, h("h2", {}, title), h("div", { class: "grow" }), onEdit ? h("button", { class: "icon-btn boxed", "aria-label": `Edit ${title}`, title: "Edit", onclick: onEdit }, icon(ic)) : null);
}

function docRow(kind, title, sub, action, isDefault) {
  return h("div", { class: "doc-row" },
    h("div", { class: "doc-tile " + kind }, icon("documents")),
    h("div", { class: "grow" }, h("div", { class: "doc-row-title" }, h("strong", {}, title), isDefault ? h("span", { class: "tag" }, "Default") : null), h("div", { class: "muted" }, sub)),
    action
  );
}

const kv = (k, v) => [h("div", { class: "muted" }, k), h("div", {}, v || h("span", { class: "muted" }, "Not set"))];

// Entry fields: [key, label, kind]
const EXP_FIELDS = [["title", "Title"], ["company", "Company"], ["location", "Location"], ["start", "Start (e.g. Sep 2026)"], ["end", "End (e.g. Present)"], ["bullets", "Bullets, one per line", "lines"]];
const EDU_FIELDS = [["school", "School"], ["degree", "Degree (e.g. Bachelor of Arts)"], ["major", "Major"], ["gpa", "GPA"], ["start", "Start"], ["end", "End (e.g. May 2030)"], ["bullets", "Details, one per line", "lines"]];
const PROJ_FIELDS = [["name", "Project name"], ["tech", "Tools (e.g. Python, PyTorch)"], ["start", "Start"], ["end", "End"], ["bullets", "Bullets, one per line", "lines"]];

function entriesCard(ctx, title, key, summary, fields) {
  const list = store.profile[key] || [];
  const own = activeProfile()?.bullets || {};
  return h("div", { class: "card" },
    cardHead(title, () => editEntry(ctx, key, title, fields, null), "plus"),
    list.length
      ? h("ul", { class: "entries" }, list.map((e, i) => {
          const [main, sub, dates, extra] = summary(e);
          return h("li", {},
            companyLogo(sub && key !== "projects" ? (key === "education" ? main : sub) : main, "sm", { logo: key === "experience" }),
            h("div", { class: "grow" },
              h("strong", {}, main || "Untitled"),
              sub ? h("div", {}, sub) : null,
              h("div", { class: "muted small" }, [dates, extra].filter(Boolean).join(" · ")),
              e.bullets?.length ? h("ul", { class: "bullets" }, e.bullets.map((b) => h("li", {}, stripMarks(b)))) : null,
              ownWording(ctx, e, own)
            ),
            h("div", { class: "entry-actions" },
              moveButtons(ctx, key, list, i, main),
              h("button", { class: "icon-btn", "aria-label": `Edit ${main}`, onclick: () => editEntry(ctx, key, title, fields, i) }, icon("pencil")),
              multiProfile() && e.id
                ? entryMenu(ctx, key, e, main)
                : h("button", { class: "icon-btn", "aria-label": `Delete ${main}`, onclick: async () => {
                    if (!confirm(`Delete ${main || "this entry"}?`)) return;
                    // With one profile it's deleted from the history too, so it never fills a form again.
                    if (e.id) {
                      await removeEntry(key, e.id);
                      await reloadProfiles({ view: true });
                      toast("Deleted.", "ok");
                    } else await updateProfile({ [key]: list.filter((_, j) => j !== i) }, "Deleted.");
                    ctx.refresh();
                  } }, icon("trash"))
            )
          );
        }))
      : h("p", { class: "muted" }, `No ${title.toLowerCase()} yet. Upload your resume or add one.`),
    h("button", { class: "btn ghost add-entry", onclick: () => editEntry(ctx, key, title, fields, null) }, icon("plus", "sm"), list.length ? `Add another ${SINGULAR[key]}` : `Add ${SINGULAR[key]}`),
    notHere(ctx, key, (e) => summary(e)[0])
  );
}

function moveButtons(ctx, key, list, i, main) {
  if (list.length < 2) return null;
  return [
    h("button", { class: "icon-btn", "aria-label": `Move ${main || "entry"} up`, title: "Move up", disabled: i === 0, onclick: () => move(ctx, key, i, -1) }, icon("up")),
    h("button", { class: "icon-btn", "aria-label": `Move ${main || "entry"} down`, title: "Move down", disabled: i === list.length - 1, onclick: () => move(ctx, key, i, 1) }, icon("down")),
  ];
}

// A picked entry's menu with more than one profile: take it off this profile (it stays in the
// history), or delete it from every profile.
function entryMenu(ctx, key, e, main) {
  const name = main || "this entry";
  const btn = h("button", { class: "icon-btn", "aria-label": `More for ${name}`, "aria-haspopup": "menu", title: "More" }, icon("kebab"));
  btn.onclick = () =>
    menu(btn, [
      { label: "Remove from this profile", onClick: async () => {
        await removeEntry(key, e.id, { profileId: store.profile.profileId });
        await reloadProfiles({ view: true });
        toast(`Removed from ${shownName()}. It's still under "Not on this profile".`, "ok");
        ctx.refresh();
      } },
      { label: "Delete everywhere", danger: true, onClick: async () => {
        if (!confirm(`Delete ${name} from every profile? This can't be undone.`)) return;
        await deleteHistoryEntry(key, e.id);
        await reloadProfiles({ view: true });
        toast("Deleted everywhere.", "ok");
        ctx.refresh();
      } },
    ]);
  return btn;
}

// An entry this profile words its own way: a way back to the wording every other profile uses.
function ownWording(ctx, e, own) {
  if (!multiProfile() || !e.id || !(e.id in own)) return null;
  return h("div", { class: "own-wording muted small" },
    "This profile's own wording. ",
    h("button", { class: "link small", onclick: async () => {
      const pid = store.profile.profileId;
      await updateProfiles((ps) => {
        const p = ps.list.find((x) => x.id === pid);
        if (p?.bullets) delete p.bullets[e.id];
      });
      await reloadProfiles({ view: true });
      toast("Using the shared wording.", "ok");
      ctx.refresh();
    } }, "Use the shared wording"));
}

// History entries this profile doesn't show (collapsed), each with "Add to this profile" and "Delete
// everywhere". Shown with one profile too when there are any (left by a deleted profile, or read from
// a CV): they still fill Current employer and feed whole-history tailoring, so they must be reachable.
// With none, nothing shows.
function notHere(ctx, key, title) {
  const picked = new Set((store.profile[key] || []).map((e) => e.id));
  const rest = (store.base?.[key] || []).filter((e) => e?.id && !picked.has(e.id));
  if (!rest.length) return null;
  return h("details", { class: "not-here" },
    h("summary", {}, `Not on this profile (${rest.length})`),
    h("ul", { class: "entries off" }, rest.map((e) => {
      const main = title(e) || "Untitled";
      return h("li", {},
        h("div", { class: "grow" }, h("strong", {}, main), key === "other" ? null : h("div", { class: "muted small" }, [e.company || e.degree || e.tech, [e.start, e.end].filter(Boolean).join(" - ")].filter(Boolean).join(" · "))),
        h("div", { class: "row" },
          h("button", { class: "btn small", onclick: (ev) => guarded(ev.currentTarget, () => addToProfile(ctx, key, e)) }, "Add to this profile"),
          h("button", { class: "btn small ghost", "aria-label": `Delete ${main} everywhere`, onclick: async () => {
            if (!confirm(`Delete ${main} from every profile? This can't be undone.`)) return;
            await deleteHistoryEntry(key, e.id);
            await reloadProfiles({ view: true });
            toast("Deleted everywhere.", "ok");
            ctx.refresh();
          } }, "Delete everywhere")));
    })));
}

// Runs fn with btn disabled, so a second press while it works does nothing.
async function guarded(btn, fn) {
  if (btn.disabled) return;
  btn.disabled = true;
  try {
    return await fn();
  } finally {
    btn.disabled = false;
  }
}

// Added at the end; move it up after. Its bullets aren't sent: wording this profile had for it before
// it was removed comes back, else the history's shows.
async function addToProfile(ctx, key, entry) {
  const { bullets, ...facts } = entry;
  store.profile = await saveProfilePatch((v) => (v[key]?.some((e) => e.id === entry.id) ? v : { ...v, [key]: [...(v[key] || []), structuredClone(facts)] }), { profileId: store.profile.profileId });
  await reloadProfiles();
  toast(`Added to ${shownName()}.`, "ok");
  ctx.refresh();
}

const SINGULAR = { experience: "experience", education: "school", projects: "project" };

// Order matters: applications fill entries top to bottom, so most recent goes first.
// The redraw replaces the buttons, so focus goes back to the moved entry's button (the other one
// once it reaches the top or bottom), for keyboard users.
async function move(ctx, key, i, dir) {
  const list = [...store.profile[key]];
  [list[i], list[i + dir]] = [list[i + dir], list[i]];
  const label = document.activeElement?.getAttribute?.("aria-label") || "";
  await updateProfile({ [key]: list }, "");
  await ctx.refresh();
  if (!/^Move .* (up|down)$/.test(label)) return;
  const find = (l) => [...document.querySelectorAll(".entry-actions button")].find((b) => b.getAttribute("aria-label") === l);
  const same = find(label);
  const other = find(label.replace(/ (up|down)$/, (m) => (m === " up" ? " down" : " up")));
  (same && !same.disabled ? same : other)?.focus();
}

function editEntry(ctx, key, title, fields, index) {
  const cur = index == null ? {} : store.profile[key][index];
  const inputs = {};
  const body = h("div", { class: "form-grid" },
    fields.map(([k, label, kind]) => {
      inputs[k] = kind === "lines" ? h("textarea", { rows: 6, value: editableBullets(cur[k] || []).join("\n") }) : h("input", { value: cur[k] || "" });
      return field(label, inputs[k], kind === "lines" ? "full" : "");
    })
  );
  if (key === "experience") {
    // "I currently work here" writes "Present" as the end date, which forms read as a current role.
    const isCurrent = /present|current|now/i.test(cur.end || "");
    const cb = h("input", { type: "checkbox", checked: isCurrent });
    const sync = () => {
      inputs.end.disabled = cb.checked;
      if (cb.checked) inputs.end.value = "Present";
      else if (/present/i.test(inputs.end.value)) inputs.end.value = "";
    };
    cb.onchange = sync;
    sync();
    body.insertBefore(h("label", { class: "check-row full" }, cb, "I currently work here"), inputs.bullets.closest(".field"));
  }
  // With more than one profile the facts are shared and the bullets are this profile's own.
  if (multiProfile() && index != null) body.append(h("p", { class: "muted small full" }, `Title, dates, and places change on every profile. Bullets change only on ${shownName()}.`));
  modal(index == null ? `Add ${title.toLowerCase()}` : `Edit ${title.toLowerCase()}`, body, [
    { label: "Cancel" },
    {
      label: "Save",
      primary: true,
      onClick: async () => {
        // The entry keeps its id, so the edit changes it in the history instead of adding a copy.
        const entry = cur.id ? { id: cur.id } : {};
        for (const [k, , kind] of fields) entry[k] = kind === "lines" ? bulletsFromEditable(inputs[k].value.split("\n").map((s) => s.replace(/^[-•*]\s*/, "").trim()).filter(Boolean), cur[k] || []) : inputs[k].value.trim();
        const list = [...(store.profile[key] || [])];
        if (index == null) list.unshift(entry);
        else list[index] = entry;
        await updateProfile({ [key]: list });
        ctx.refresh();
      },
    },
  ]);
}

// The CV (Documents, CVs tab): what it holds, read-only here. With "Tailor from my whole history" on
// in Settings, tailored resumes are built from it.
function cvCard() {
  const cv = store.profile.cv || {};
  const n = (k) => cv[k]?.length || 0;
  const plural = (k, word) => `${n(k)} ${word}${n(k) === 1 ? "" : "s"}`;
  const has = n("experience") || n("projects") || n("other");
  const how = store.settings.tailorFromCv ? "Tailored resumes are built from it." : 'Turn on "Tailor from my whole history" in Settings to build tailored resumes from it.';
  return h("div", { class: "card" },
    h("div", { class: "card-head" }, h("h2", {}, "CV"), h("a", { class: "btn", href: "#documents/cv", style: { marginLeft: "auto" } }, has ? "Manage CV" : "Add a CV")),
    h("p", { class: "muted" },
      has
        ? `${plural("experience", "experience")}, ${plural("projects", "project")}, ${plural("education", "school")}. ${how}`
        : "Everything you've done, even what doesn't fit on one page. OpenApply can build each tailored resume from it: the strongest, most relevant experiences for the job.")
  );
}

function skillsCard(ctx) {
  const groups = store.profile.skills || [];
  return h("div", { class: "card" },
    cardHead("Skills", () => editSkills(ctx)),
    groups.length
      ? groups.map((g) => h("div", { class: "skill-group" }, g.label ? h("div", { class: "muted small strong" }, g.label) : null, h("div", { class: "chips-wrap" }, g.items.map((s) => h("span", { class: "chip-sk have" }, s)))))
      : h("p", { class: "muted" }, "No skills yet. Upload your resume or add them.")
  );
}

function editSkills(ctx) {
  const groups = (store.profile.skills?.length ? store.profile.skills : [{ label: "", items: [] }]).map((g) => ({ ...g, items: [...g.items] }));
  const body = h("div", { class: "stack" });
  const draw = () =>
    body.replaceChildren(
      ...groups.map((g, i) =>
        h("div", { class: "skill-edit" },
          h("div", { class: "row" }, h("input", { value: g.label, placeholder: "Group (e.g. Languages)", "aria-label": "Group name", oninput: (e) => (g.label = e.target.value) }), h("button", { class: "icon-btn", "aria-label": "Remove group", onclick: () => (groups.splice(i, 1), draw()) }, icon("trash"))),
          chipsInput(g.items, (v) => (g.items = v), "Add a skill and press Enter")
        )
      ),
      h("button", { class: "btn ghost", onclick: () => (groups.push({ label: "", items: [] }), draw()) }, icon("plus", "sm"), "Add group")
    );
  draw();
  modal("Edit skills", body, [
    { label: "Cancel" },
    { label: "Save", primary: true, onClick: async () => (await updateProfile({ skills: groups.filter((g) => g.items.length) }), ctx.refresh()) },
  ]);
}

function otherCard(ctx) {
  const other = store.profile.other || [];
  return h("div", { class: "card" },
    cardHead("Other sections", () => {
      const ta = h("textarea", { rows: 12, value: other.map((s) => `${s.heading}\n${editableBullets(s.items).map((i) => "- " + i).join("\n")}`).join("\n\n") });
      modal("Edit other sections", h("div", {}, h("p", { class: "muted small" }, "One section per block: a heading line, then bullet lines starting with \"-\"."), ta), [
        { label: "Cancel" },
        {
          label: "Save",
          primary: true,
          onClick: async () => {
            const secs = ta.value.split(/\n\s*\n/).map((b) => b.split("\n").filter(Boolean)).filter((b) => b.length).map(([heading, ...items]) => ({ heading: heading.trim(), items: bulletsFromEditable(items.map((i) => i.replace(/^[-•*]\s*/, "").trim()).filter(Boolean), other.flatMap((o) => o.items || [])) }));
            await updateProfile({ other: keepSectionIds(other, secs) });
            ctx.refresh();
          },
        },
      ]);
    }),
    multiProfile()
      // With more than one profile each section can move, leave this profile, or go everywhere.
      ? h("ul", { class: "entries" }, other.map((s, i) =>
          h("li", {},
            h("div", { class: "grow" }, h("strong", {}, s.heading), h("ul", { class: "bullets" }, s.items.map((x) => h("li", {}, stripMarks(x))))),
            h("div", { class: "entry-actions" }, moveButtons(ctx, "other", other, i, s.heading), s.id ? entryMenu(ctx, "other", s, s.heading) : null))))
      : other.map((s) => h("div", { class: "skill-group" }, h("strong", {}, s.heading), h("ul", { class: "bullets" }, s.items.map((i) => h("li", {}, stripMarks(i)))))),
    notHere(ctx, "other", (e) => e.heading)
  );
}

function editContact(ctx) {
  const p = store.profile;
  const keys = [["firstName", "First name"], ["lastName", "Last name"], ["email", "Email"], ["phone", "Phone"], ["city", "City"], ["state", "State"], ["country", "Country"], ["linkedin", "LinkedIn URL"], ["github", "GitHub URL"], ["website", "Website / portfolio"]];
  const inputs = Object.fromEntries(keys.map(([k]) => [k, h("input", { name: k, value: p[k] || "" })]));
  modal("Edit contact info", h("div", { class: "form-grid" }, keys.map(([k, l]) => field(l, inputs[k]))), [
    { label: "Cancel" },
    {
      label: "Save",
      primary: true,
      onClick: async () => {
        await updateProfile(Object.fromEntries(keys.map(([k]) => [k, inputs[k].value.trim()])));
        ctx.refresh();
      },
    },
  ]);
}

// ---------- Personal info ----------
const PERSONAL = [
  ["Basics"],
  ["preferredName", "Preferred name"],
  ["pronouns", "Pronouns"],
  ["Address"],
  ["address", "Street address"],
  ["city", "City"],
  ["state", "State"],
  ["zip", "ZIP"],
  ["country", "Country"],
  ["Eligibility"],
  // The country the two answers below are about. Questions about any other country are left for you.
  ["authCountry", "Country these answers are for"],
  ["workAuthorized", "Authorized to work there?", ["Yes", "No"]],
  ["needsSponsorship", "Need visa sponsorship there?", ["No", "Yes"]],
  ["over18", "18 or older?", ["", "Yes", "No"]],
  ["willingToRelocate", "Willing to relocate?", ["Yes", "No"]],
  ["Voluntary self-identification"],
  ["gender", "Gender", ["Decline to self-identify", "Male", "Female", "Non-binary"]],
  ["hispanic", "Hispanic or Latino?", ["Decline to self-identify", "Yes", "No"]],
  // Forms that ask one combined "Race/Ethnicity" question get "Hispanic or Latino" when Hispanic is Yes.
  ["race", "Race", ["Decline to self-identify", "American Indian or Alaska Native", "Asian", "Black or African American", "Hispanic or Latino", "Native Hawaiian or Other Pacific Islander", "White", "Two or More Races"]],
  ["veteran", "Veteran status", ["I am not a protected veteran", "I identify as one or more of the classifications of protected veteran", "I don't wish to answer"]],
  ["disability", "Disability status", ["I do not want to answer", "No, I do not have a disability", "Yes, I have a disability (or previously had a disability)"]],
];

function profileForm(spec) {
  const p = store.profile;
  const form = h("form", { class: "form-grid", onsubmit: (e) => e.preventDefault() });
  for (const [key, label, options] of spec) {
    if (!label) {
      form.append(h("h3", { class: "full" }, key));
      continue;
    }
    // An option "" shows as "Not set" (left blank on applications until the user picks).
    const values = [...new Set([...options || [], p[key]].filter((o) => o != null && (o !== "" || options?.includes(""))))];
    const input = options
      ? h("select", { name: key, value: p[key] ?? "" }, values.map((o) => h("option", { value: o }, o || "Not set")))
      : h("input", { name: key, value: p[key] ?? "" });
    form.append(field(label, input));
  }
  return form;
}

function saveForm(form, ctx) {
  const patch = {};
  for (const el of form.elements) if (el.name) patch[el.name] = el.value.trim();
  return updateProfile(patch).then(() => ctx.refresh());
}

function personalSection(ctx) {
  const form = profileForm(PERSONAL);
  return [
    h("div", { class: "card" },
      h("h2", {}, "Personal info"),
      h("p", { class: "muted" }, "Used for eligibility and voluntary self-identification questions. Declining is always an option."),
      sharedNote(),
      form,
      h("div", { class: "row end" }, h("button", { class: "btn primary", onclick: () => saveForm(form, ctx) }, "Save personal info"))
    ),
  ];
}

// ---------- Common questions ----------
// Questions applications often ask that aren't in the profile ("Are you willing to travel?").
// Two tabs: Your answers (the built-in questions and your own) and Learned (answers saved when you
// submitted an application, with when). Keep moves a learned answer to Your answers; removing one
// means it isn't learned again. Answers fill those questions before the AI is asked; a blank one is
// skipped. Edits on both tabs are saved together.
const answersTab = { on: "yours" };

function answersSection(ctx) {
  const shown = store.profile.answers || [];
  const rows = withCommonQuestions(shown).map((x) => ({ ...x }));
  const deleted = []; // learned rows the user removed: not learned again
  const list = h("div", { class: "qa-list" });
  const intro = h("p", { class: "muted qa-intro" });
  const addBtn = h("button", { class: "btn ghost", onclick: () => {
    rows.push({ q: "", a: "", kind: "text", custom: true });
    draw();
    list.querySelector(".qa-row:last-child input")?.focus();
  } }, icon("plus", "sm"), "Add a question");
  const tabs = h("div", { class: "qa-tabs", role: "tablist", "aria-label": "Common questions" });

  const answerInput = (r) =>
    r.kind === "yesno"
      ? h("select", { "aria-label": r.q || "Answer", value: r.a, onchange: (e) => (r.a = e.target.value) }, ["", "Yes", "No"].map((o) => h("option", { value: o }, o || "No answer")))
      : h("input", { "aria-label": r.q || "Answer", value: r.a, placeholder: "Your answer", oninput: (e) => (r.a = e.target.value) });
  const remove = (r) => {
    deleted.push(...rows.splice(rows.indexOf(r), 1));
    draw();
  };

  function yourRow(r) {
    const question = r.custom
      ? h("input", { class: "qa-q-input", value: r.q, placeholder: "The question, as applications ask it", "aria-label": "Question", oninput: (e) => (r.q = e.target.value) })
      : h("div", { class: "qa-q" }, r.q, r.kept ? h("span", { class: "tag" }, "From an application") : null);
    return h("div", { class: "qa-row" },
      question,
      answerInput(r),
      r.custom || r.kept || !COMMON_QUESTIONS.some((c) => c.q === r.q) // built-in questions stay listed
        ? h("button", { class: "icon-btn", "aria-label": `Remove ${r.q || "question"}`, title: "Remove", onclick: () => remove(r) }, icon("trash"))
        : h("span", { class: "qa-spacer", "aria-hidden": "true" }));
  }

  function learnedRow(r) {
    return h("div", { class: "qa-row qa-learned" },
      h("div", { class: "qa-q" }, r.q, h("span", { class: "qa-meta muted small" }, r.updatedAt ? `Learned ${fmtDate(r.updatedAt)}` : "Learned from an application")),
      answerInput(r),
      h("div", { class: "qa-actions" },
        h("button", { class: "btn small", title: "Move to Your answers", onclick: () => {
          r.learned = false;
          r.kept = true;
          draw();
          toast("Moved to Your answers. Save to keep it.");
        } }, "Keep"),
        h("button", { class: "icon-btn", "aria-label": `Remove ${r.q}`, title: "Remove, and don't learn it again", onclick: () => remove(r) }, icon("trash"))));
  }

  function draw() {
    const learned = rows.filter((r) => r.learned);
    const yours = rows.filter((r) => !r.learned);
    tabs.replaceChildren(
      ...[["yours", "Your answers", yours.length], ["learned", "Learned", learned.length]].map(([id, label, n]) =>
        h("button", { type: "button", role: "tab", class: "qa-tab", id: "qa-tab-" + id, "aria-selected": String(answersTab.on === id), onclick: () => ((answersTab.on = id), draw()) },
          label, h("span", { class: "count" }, n))));
    if (answersTab.on === "learned") {
      intro.textContent = "Answers OpenApply saved from applications you submitted. Check them, keep the good ones, and remove any you don't want reused. Removed ones aren't learned again.";
      list.replaceChildren(...(learned.length
        ? learned.map(learnedRow)
        : [h("div", { class: "qa-empty muted" }, "Nothing learned yet. When you answer a new question on an application and submit it, your answer shows up here.")]));
      addBtn.hidden = true;
    } else {
      intro.textContent = "Answer the questions applications keep asking. Autofill uses these before asking the AI.";
      list.replaceChildren(...yours.map(yourRow));
      addBtn.hidden = false;
    }
  }
  draw();

  const save = async () => {
    // Keep answered questions and the user's own (even blank, so they stay listed); built-in
    // questions left blank come back from the defaults anyway.
    const answers = rows
      .filter((r) => r.q.trim() && (String(r.a).trim() || r.learned || r.custom || r.kept))
      .map(({ q, a, kind, learned, updatedAt }) => ({ q: q.trim(), a: String(a).trim(), kind, ...(learned ? { learned, ...(updatedAt ? { updatedAt } : {}) } : {}) }));
    // Answers learned while this page was open aren't in the rows; keep them.
    const before = new Set(shown.map((x) => x.q));
    store.profile = await saveProfilePatch((latest) => {
      const prev = latest.answers || [];
      const learnedSince = prev.filter((x) => !x.ignored && !before.has(x.q) && !answers.some((r) => r.q === x.q));
      return { ...latest, answers: answersAfterEdit([...answers, ...learnedSince], prev, deleted) };
    });
    toast("Saved.", "ok");
    ctx.refresh();
  };

  return [
    h("div", { class: "card" },
      h("h2", {}, "Common questions"),
      sharedNote(),
      tabs,
      intro,
      list,
      h("div", { class: "row" }, addBtn, h("div", { class: "grow" }), h("button", { class: "btn primary", onclick: save }, "Save answers"))
    ),
  ];
}

// ---------- Job preferences ----------
function preferencesSection(ctx) {
  const prefs = structuredClone(store.profile.preferences || DEFAULT_PROFILE.preferences);
  const toggles = (opts, list) =>
    h("div", { class: "toggle-pills" },
      opts.map((o) => {
        const b = h("button", { class: "pill-toggle " + (list.includes(o) ? "on" : ""), "aria-pressed": String(list.includes(o)) }, o);
        b.onclick = () => {
          const i = list.indexOf(o);
          i >= 0 ? list.splice(i, 1) : list.push(o);
          b.classList.toggle("on", i < 0);
          b.setAttribute("aria-pressed", String(i < 0));
        };
        return b;
      })
    );
  const extra = profileForm([["startDate", "Available start date"], ["salaryExpectation", "Salary / hourly expectation"], ["howHeard", "How did you hear about us (default answer)"]]);

  const save = async () => {
    await updateProfile({ preferences: prefs });
    const patch = {};
    for (const el of extra.elements) if (el.name) patch[el.name] = el.value.trim();
    await updateProfile(patch, "");
    store.jobsPromise = null; // new followed companies or prefs: reload the job list
    toast("Preferences saved. Your matches are updated.", "ok");
    ctx.refresh();
  };

  // Followed companies
  const linkInput = h("input", { placeholder: "Careers link, e.g. https://jobs.ashbyhq.com/ramp", "aria-label": "Company careers link" });
  const companyList = h("ul", { class: "company-list" });
  const drawCompanies = () =>
    companyList.replaceChildren(
      ...prefs.companies.map((c, i) =>
        h("li", {}, companyLogo(c.name, "sm"), h("div", { class: "grow" }, h("strong", {}, c.name), h("div", { class: "muted small" }, followedLabel(c))),
          h("button", { class: "icon-btn", "aria-label": `Unfollow ${c.name}`, onclick: () => (prefs.companies.splice(i, 1), drawCompanies()) }, icon("x")))
      )
    );
  drawCompanies();
  const addBtn = h("button", { class: "btn" }, "Follow");
  addBtn.onclick = () =>
    busy(addBtn, "Checking…", async () => {
      const link = companyFromLink(linkInput.value.trim());
      if (!link) throw new Error("Paste a careers link from Greenhouse, Lever, Ashby, Workday, SmartRecruiters, or Workable, like https://boards.greenhouse.io/stripe.");
      if (prefs.companies.some((x) => x.kind === link.kind && x.board === link.board)) throw new Error("You already follow that company.");
      const { company: c, jobs: found } = await followCompany(linkInput.value.trim());
      prefs.companies.push(c);
      linkInput.value = "";
      drawCompanies();
      toast(`Following ${c.name}: ${found.length} open role${found.length === 1 ? "" : "s"}. Save to update your jobs.`, "ok");
    });

  return [
    h("div", { class: "card", "data-tour": "prefs" },
      h("h2", {}, "Job preferences"),
      h("p", { class: "muted" }, multiProfile() ? `${shownName()}'s roles and places. They shape your Matches and the relevance order on Jobs.` : "These shape your Matches and the relevance order on Jobs."),
      h("div", { class: "pref" }, h("h3", {}, "Roles you want"), chipsInput(prefs.roles, (v) => (prefs.roles = v), "e.g. Software Engineer, Data Science")),
      h("div", { class: "pref" }, h("h3", {}, "Job types"), toggles(JOB_TYPES, prefs.jobTypes)),
      h("div", { class: "pref" }, h("h3", {}, "Categories"), toggles(CATEGORIES, prefs.categories)),
      h("div", { class: "pref" }, h("h3", {}, "Locations"), chipsInput(prefs.locations, (v) => (prefs.locations = v), "e.g. San Francisco, New York, Remote")),
      h("div", { class: "setting-row" }, h("div", { class: "grow" }, h("strong", {}, "Open to remote"), h("div", { class: "muted small" }, "Remote jobs get a small boost in your matches.")), toggleSwitch(prefs.remote, (v) => (prefs.remote = v), "Open to remote")),
      h("div", { class: "pref" }, h("h3", {}, "Application defaults"), sharedNote(), extra),
      h("div", { class: "row end" }, h("button", { class: "btn primary", onclick: save }, "Save preferences"))
    ),
    h("div", { class: "card" },
      h("h2", {}, "Companies you follow"),
      h("p", { class: "muted" }, "Their open roles show up in Jobs and Matches, read live from their public job boards."),
      sharedNote(),
      h("div", { class: "row" }, linkInput, addBtn),
      companyList,
      h("div", { class: "row end" }, h("button", { class: "btn primary", onclick: save }, "Save companies"))
    ),
  ];
}

// ---------- Settings ----------
// ---------- Settings ----------
// One card per area, each with the same head (icon, title, one line on what it's for), and a row
// of links at the top to jump between them. Toggles save as they change; the AI card has its own
// Save because a key is typed.

const PROVIDERS = [
  { id: "anthropic", name: "Anthropic", product: "Claude", ph: "sk-ant-...", keyUrl: "https://console.anthropic.com/settings/keys" },
  { id: "openai", name: "OpenAI", product: "GPT", ph: "sk-...", keyUrl: "https://platform.openai.com/api-keys" },
  { id: "gemini", name: "Google", product: "Gemini", ph: "AIza...", keyUrl: "https://aistudio.google.com/app/apikey", badge: "Free tier" },
];

// Saves one or more settings onto the live copy (so a change made elsewhere since render isn't lost).
async function saveSetting(patch, msg = "Saved.") {
  store.settings = await updateSettings((s) => ({ ...s, ...patch }));
  if (msg) toast(msg, "ok");
}

function settingsCard(id, ic, title, desc, ...children) {
  return h("section", { class: "card set-card", id: "set-" + id, "aria-labelledby": `set-${id}-title` },
    h("header", { class: "set-head" },
      h("span", { class: "set-ic" }, icon(ic)),
      h("div", {}, h("h2", { id: `set-${id}-title` }, title), h("p", { class: "muted small" }, desc))),
    ...children);
}

function settingRow(k, title, desc, { onChange, warn } = {}) {
  const s = store.settings;
  return h("div", { class: "setting-row" + (warn && s[k] ? " warn" : "") },
    h("div", { class: "grow" }, h("strong", {}, title), h("div", { class: "muted small" }, desc)),
    toggleSwitch(!!s[k], async (v) => {
      await saveSetting({ [k]: v });
      onChange?.(v);
    }, title));
}

// A model dropdown (models.js) with "Custom model ID" for anything else; quick pickers also offer
// "Same as the main model" (saved as ""). value() is what gets saved.
function modelPicker(id, provider, current, { quick = false } = {}) {
  const list = modelChoices(provider, { quick });
  const known = list.some((m) => m.id === current);
  const custom = h("input", { id: id + "-custom", value: known ? "" : current, placeholder: "Model ID", spellcheck: false, "aria-label": "Custom model ID", hidden: known || (quick && !current) });
  const select = h("select", { id, value: known ? current : quick && !current ? "" : "custom" },
    quick ? h("option", { value: "" }, "Same as the main model") : null,
    list.map((m) => h("option", { value: m.id }, m.note ? `${m.name} (${m.note})` : m.name)),
    h("option", { value: "custom" }, "Custom model ID…"));
  select.addEventListener("change", () => {
    custom.hidden = select.value !== "custom";
    if (!custom.hidden) custom.focus();
  });
  return {
    el: h("div", { class: "model-picker" }, select, custom),
    value: () => (select.value === "custom" ? custom.value.trim() : select.value),
  };
}

const rowGroup = (title, ...rows) => h("div", { class: "set-group" }, h("h3", {}, title), ...rows);

function settingsSection(ctx) {
  const index = [["ai", "AI provider"], ["applying", "Applying"], ["letters", "Cover letters"], ["jobs", "Jobs"], ["inbox-check", "Inbox check"], ["data", "Data"]];
  const jump = h("nav", { class: "set-index", "aria-label": "Settings sections" },
    index.map(([id, label]) => h("button", { type: "button", class: "filter-pill", onclick: () => document.getElementById(id === "inbox-check" ? id : "set-" + id)?.scrollIntoView({ behavior: "smooth", block: "start" }) }, label)));
  return [jump, aiSettingsCard(ctx), applyingCard(ctx), lettersCard(), jobsCard(), inboxCard(), dataCard(ctx)];
}

// The AI provider: pick one of three, then its key. Every provider's fields stay in the form (only
// the picked one shows), so switching back and forth never loses a typed key.
function aiSettingsCard(ctx) {
  const s = store.settings;
  let picked = s.provider;
  const keyInputs = {};
  const modelInputs = {};
  const fastInputs = {};

  const panes = PROVIDERS.map((p) => {
    keyInputs[p.id] = h("input", { id: "key-" + p.id, type: "password", placeholder: p.ph, autocomplete: "off", spellcheck: false, value: s.keys[p.id] || "" });
    modelInputs[p.id] = modelPicker("model-" + p.id, p.id, s.models[p.id] || "");
    fastInputs[p.id] = modelPicker("fast-model-" + p.id, p.id, s.fastModels?.[p.id] || "", { quick: true });
    const reveal = h("button", { type: "button", class: "btn small key-reveal", "aria-label": `Show ${p.name} key` }, "Show");
    reveal.onclick = () => {
      const shown = keyInputs[p.id].type === "text";
      keyInputs[p.id].type = shown ? "password" : "text";
      reveal.textContent = shown ? "Show" : "Hide";
      reveal.setAttribute("aria-label", `${shown ? "Show" : "Hide"} ${p.name} key`);
    };
    return h("div", { class: "key-pane", "data-provider": p.id, hidden: p.id !== picked },
      h("label", { class: "field", for: "key-" + p.id },
        h("span", { class: "key-label" }, `${p.name} API key`, h("a", { class: "link small", href: p.keyUrl, target: "_blank", rel: "noopener" }, "Get a key", icon("external", "sm")))),
      h("div", { class: "key-input" }, keyInputs[p.id], reveal),
      h("p", { class: "muted small" }, "Stored only in this browser and sent only to ", p.name, ". Exports never include it."),
      h("details", { class: "key-advanced" },
        h("summary", {}, "Models"),
        h("div", { class: "form-grid" },
          h("div", { class: "field" }, h("label", { for: "model-" + p.id }, "Main model"), modelInputs[p.id].el, h("span", { class: "muted small field-note" }, "Tailoring, cover letters, and answers.")),
          h("div", { class: "field" }, h("label", { for: "fast-model-" + p.id }, "Quick model"), fastInputs[p.id].el, h("span", { class: "muted small field-note" }, "Fit scores and other short jobs."))))
    );
  });

  const status = h("span", { class: "key-status" });
  const showStatus = () => {
    const has = !!keyInputs[picked].value.trim();
    status.className = "key-status " + (has ? "ok" : "off");
    status.replaceChildren(icon(has ? "checkCircle" : "key", "sm"), has ? "Key added" : "No key yet");
  };
  const tiles = h("div", { class: "provider-tiles", role: "radiogroup", "aria-label": "Provider", "data-tour": "key" },
    PROVIDERS.map((p) => {
      const input = h("input", { type: "radio", name: "provider", value: p.id, id: "provider-" + p.id, checked: p.id === picked, onchange: () => pick(p.id) });
      const saved = !!s.keys[p.id];
      return h("label", { class: "provider-tile", for: "provider-" + p.id },
        input,
        h("span", { class: "provider-body" },
          h("strong", {}, p.name, p.badge ? h("span", { class: "provider-badge" }, p.badge) : null),
          h("span", { class: "muted small" }, p.product),
          saved ? h("span", { class: "provider-saved" }, icon("check", "sm"), "Key saved") : null));
    }));
  function pick(id) {
    picked = id;
    for (const pane of panes) pane.hidden = pane.dataset.provider !== id;
    showStatus();
  }
  for (const p of PROVIDERS) keyInputs[p.id].addEventListener("input", showStatus);
  showStatus();

  // Only the AI fields come from this card. Everything else is taken from the live settings, so
  // a behavior toggled after this page rendered (e.g. "I agree" boxes) isn't reverted by Save.
  const saveAi = async () => {
    const next = await updateSettings((s) => {
      s.provider = picked;
      for (const { id } of PROVIDERS) {
        s.keys = { ...s.keys, [id]: keyInputs[id].value.trim() };
        s.models = { ...s.models, [id]: modelInputs[id].value() || DEFAULT_SETTINGS.models[id] };
        s.fastModels = { ...s.fastModels, [id]: fastInputs[id].value() };
      }
      return s;
    });
    store.settings = next;
    // A resume uploaded before there was a key gets read now.
    const pending = next.keys[next.provider] && store.documents.find((d) => d.kind === "resume" && d.pendingImport);
    if (pending) await importResume(pending).catch((e) => toast(e.message, "err"));
  };
  const saveBtn = h("button", { class: "btn primary" }, "Save");
  saveBtn.onclick = () => busy(saveBtn, "Saving…", async () => {
    await saveAi();
    toast("Saved.", "ok");
    ctx.refresh();
  });
  const testBtn = h("button", { class: "btn" }, "Save and test");
  testBtn.onclick = () =>
    busy(testBtn, "Testing…", async () => {
      await saveAi();
      await send("testKey");
      toast(`Your ${providerName()} key works.`, "ok");
    });

  return settingsCard("ai", "sparkle", "AI provider", "Bring your own key. You only need one. Requests go straight from your browser to the provider.",
    h("div", { class: "set-group" }, h("h3", {}, "Provider"), tiles),
    ...panes,
    h("div", { class: "set-actions" }, status, h("div", { class: "row" }, testBtn, saveBtn)),
    // No key: Chrome's built-in AI instead (it runs on this computer and is less accurate).
    s.keys[s.provider]
      ? null
      : localAiBox({
          onChange: async (state) => {
            if (state !== "available") return;
            const pending = store.documents.find((d) => d.kind === "resume" && d.pendingImport);
            if (pending) await importResume(pending).catch((e) => toast(e.message, "err"));
          },
        })
  );
}

function applyingCard(ctx) {
  return settingsCard("applying", "briefcase", "Applying", "What OpenApply does on its own while it fills an application.",
    rowGroup("Resume",
      settingRow("tailorOnFill", "Tailor when I autofill", "When you press Autofill or Apply, rewrite your resume's bullets for the job first. Autopilot has its own switch."),
      settingRow("tailorFromCv", "Tailor from my whole history", "Picks the best of everything you've done for each job, not just this profile's entries.")),
    rowGroup("Questions",
      settingRow("answerCustomQuestions", "Answer custom questions with AI", "Questions it can't answer truthfully are left for you."),
      settingRow("autoConsent", "Check \"I agree\" and \"I certify\" boxes", "When off, you check them yourself during review.")),
    rowGroup("Submitting",
      settingRow("autoSubmit", "Auto-submit in Autopilot", "Submits only when nothing required is missing. When off, OpenApply always stops for your review.", { warn: true, onChange: () => ctx.refresh() }))
  );
}

// The defaults the cover letter pop-up starts with (and autofill uses): the shown profile's (the
// settings' only before a profile has its own). The pop-up saves the last choices there too.
function lettersCard() {
  const current = () => store.profile?.letter ?? store.settings.letter;
  const o = letterOptions(current());
  const save = async (patch) => {
    const letter = savedLetterOptions({ ...letterOptions(current()), ...patch });
    store.profile = await saveProfilePatch((v) => ({ ...v, letter }), { profileId: store.profile?.profileId });
    toast("Saved.", "ok");
  };
  const select = (id, label, entries, value, key) =>
    field(label, h("select", { id, value, onchange: (e) => save({ [key]: e.target.value }) }, entries.map(([v, text]) => h("option", { value: v }, text))));
  return settingsCard("letters", "documents", "Cover letters", "Defaults for new letters. Your last choices in the cover letter window are saved here.",
    settingRow("autoCoverLetter", "Write a cover letter when asked", "Only when the form has a cover letter field. It uses the defaults below."),
    multiProfile() ? h("h3", { class: "letter-for" }, `Defaults for ${shownName()}`) : null,
    h("div", { class: "form-grid three" },
      select("letter-template", "Template", TEMPLATES.map((t) => [t.id, t.name]), o.template, "template"),
      select("letter-length", "Length", Object.entries(LENGTHS).map(([id, l]) => [id, `${l.label} (${l.words} words)`]), o.length, "length"),
      select("letter-tone", "Tone", Object.entries(TONES).map(([id, t]) => [id, t.label]), o.tone, "tone"))
  );
}

function jobsCard() {
  const feeds = store.settings.jobFeeds || DEFAULT_SETTINGS.jobFeeds;
  const feedInputs = feeds.map((f) => h("input", { value: f.url, "aria-label": `${f.name} list URL`, spellcheck: false }));
  const saveLists = h("button", { class: "btn primary" }, "Save lists");
  saveLists.onclick = async () => {
    await saveSetting({ jobFeeds: feeds.map((f, i) => ({ ...f, url: feedInputs[i].value.trim() })) }, "Saved. Jobs will reload.");
    store.jobsPromise = null;
  };
  const refresh = h("button", { class: "btn" }, "Refresh jobs now");
  refresh.onclick = () => busy(refresh, "Refreshing…", async () => {
    store.jobsPromise = null;
    const { jobs } = await import("../app.js");
    const c = await jobs({ force: true });
    toast(`Loaded ${c.jobs.length.toLocaleString()} jobs.`, "ok");
  });
  return settingsCard("jobs", "jobs", "Jobs", "How jobs are found and shown in Matches and Jobs.",
    rowGroup("Showing jobs",
      settingRow("autoFitScore", "Score my fit with AI automatically", "When you open a job, the quick model scores it once and saves the result. Off shows only the free instant estimate."),
      settingRow("showLogos", "Show company logos", "Icons come from DuckDuckGo's icon service, which sees the names of companies you browse. Off shows initials."),
      settingRow("jobAlerts", "Job alerts", "A notification when new jobs match your roles or a company you follow. Checks every 6 hours while Chrome is open.")),
    rowGroup("Job lists",
      h("p", { class: "muted small set-note" }, "Public community lists OpenApply reads. Change a link if a list moves."),
      feeds.map((f, i) =>
        h("div", { class: "setting-row" },
          h("div", { class: "grow" }, h("strong", {}, f.name), feedInputs[i]),
          toggleSwitch(f.enabled !== false, (v) => (feeds[i] = { ...feeds[i], enabled: v }), `Use ${f.name} list`)
        )
      ),
      h("div", { class: "row" }, saveLists, refresh))
  );
}

// ---------- Passwords ----------
// Accounts OpenApply made on job sites (Workday asks for one per employer), with the password it
// generated: encrypted on this device, never exported. Built for a long list: the company name from
// the tracker, search, sort, and 50 rows at a time. Reveal shows a password for 20 seconds.
const pwView = { q: "", sort: "new", shown: 50 };
const MASK = "••••••••••••";

// "acme.wd5.myworkdayjobs.com" -> the tracked company for that site, else "Acme".
function siteCompany(site) {
  const app = store.tracker.find((a) => a.company && siteKey(a.url) === site);
  if (app) return app.company;
  const [host, tenant] = site.split("/");
  const word = tenant || host.replace(/^www\./, "").split(".")[0];
  return word.replace(/[-_]+/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
}

function passwordsSection(ctx) {
  const body = h("div", { class: "pw-body" }, h("p", { class: "muted small" }, "Loading…"));
  const count = h("span", { class: "muted small" });
  const search = h("input", { type: "search", class: "pw-search", placeholder: "Search by company, site, or email", "aria-label": "Search passwords", value: pwView.q });
  const sort = h("select", { "aria-label": "Sort", value: pwView.sort, onchange: (e) => ((pwView.sort = e.target.value), draw()) },
    h("option", { value: "new" }, "Newest first"),
    h("option", { value: "az" }, "Company A to Z"));
  let entries = [];
  search.addEventListener("input", () => {
    pwView.q = search.value;
    pwView.shown = 50;
    draw();
  });

  function row(e) {
    const value = h("code", { class: "pw-value" }, MASK);
    let timer = 0;
    const hide = () => {
      value.textContent = MASK;
      value.classList.remove("on");
      revealBtn.replaceChildren(icon("eye"));
      revealBtn.setAttribute("aria-label", `Show the password for ${e.company}`);
    };
    const revealBtn = h("button", { class: "icon-btn", title: "Show", "aria-label": `Show the password for ${e.company}` }, icon("eye"));
    revealBtn.onclick = async () => {
      if (value.classList.contains("on")) return hide();
      try {
        value.textContent = await send("vaultReveal", { id: e.id });
        value.classList.add("on");
        revealBtn.replaceChildren(icon("eyeOff"));
        revealBtn.setAttribute("aria-label", `Hide the password for ${e.company}`);
        clearTimeout(timer);
        timer = setTimeout(hide, 20000);
      } catch (err) {
        toast(err.message, "err");
      }
    };
    const copyBtn = h("button", { class: "icon-btn", title: "Copy password", "aria-label": `Copy the password for ${e.company}` }, icon("copy"));
    copyBtn.onclick = async () => {
      try {
        await navigator.clipboard.writeText(await send("vaultReveal", { id: e.id }));
        toast(`Password for ${e.company} copied.`, "ok");
      } catch (err) {
        toast(err.message, "err");
      }
    };
    const delBtn = h("button", { class: "icon-btn", title: "Delete", "aria-label": `Delete the password for ${e.company}` }, icon("trash"));
    delBtn.onclick = () =>
      modal("Delete this password?", h("p", {}, `Your account at ${e.company} stays. Save the password somewhere else first (like Chrome's password manager), or you'll need to reset it.`), [
        { label: "Cancel" },
        { label: "Delete", onClick: async () => { await send("vaultDelete", { id: e.id }); load(); } },
      ]);
    return h("div", { class: "pw-row", role: "row" },
      h("div", { class: "pw-co", role: "cell" }, companyLogo(e.company, "sm"), h("div", { class: "pw-co-text" }, h("strong", {}, e.company), h("span", { class: "muted small" }, e.site))),
      h("div", { class: "pw-email", role: "cell" }, e.email, h("span", { class: "muted small pw-date" }, `Saved ${timeAgo(e.createdAt)}`)),
      h("div", { class: "pw-secret", role: "cell" }, value),
      h("div", { class: "pw-actions", role: "cell" }, revealBtn, copyBtn, delBtn));
  }

  function draw() {
    if (!entries.length) {
      count.textContent = "";
      body.replaceChildren(h("div", { class: "pw-empty" },
        h("span", { class: "set-ic" }, icon("key")),
        h("strong", {}, "No saved passwords yet"),
        h("p", { class: "muted small" }, "When Autopilot or the side panel's Autofill creates an account on a job site, its password is saved here. Chrome offers to save it too.")));
      return;
    }
    const q = pwView.q.trim().toLowerCase();
    let list = q ? entries.filter((e) => `${e.company} ${e.site} ${e.email}`.toLowerCase().includes(q)) : [...entries];
    if (pwView.sort === "az") list.sort((a, b) => a.company.localeCompare(b.company));
    count.textContent = q ? `${list.length} of ${entries.length}` : `${entries.length} saved`;
    if (!list.length) return body.replaceChildren(h("p", { class: "muted pw-none" }, `Nothing matches "${pwView.q.trim()}".`));
    const more = list.length > pwView.shown
      ? h("button", { class: "btn ghost pw-more", onclick: () => ((pwView.shown += 50), draw()) }, `Show ${Math.min(50, list.length - pwView.shown)} more`)
      : null;
    body.replaceChildren(h("div", { class: "pw-table", role: "table", "aria-label": "Saved passwords" }, ...list.slice(0, pwView.shown).map(row)), ...(more ? [more] : []));
  }

  const load = () =>
    send("vaultList")
      .then((list) => {
        entries = list.map((e) => ({ ...e, company: siteCompany(e.site) }));
        draw();
      })
      .catch((err) => body.replaceChildren(h("p", { class: "muted small" }, err.message)));
  load();

  return [
    h("div", { class: "card pw-card", id: "passwords" },
      h("header", { class: "set-head" },
        h("span", { class: "set-ic" }, icon("key")),
        h("div", { class: "grow" }, h("h2", {}, "Passwords"), h("p", { class: "muted small" }, "Accounts OpenApply created on job sites. Encrypted on this device, never exported, and offered to Chrome's password manager too."))),
      h("div", { class: "pw-tools" }, search, sort, count),
      body),
  ];
}

// Opt-in Gmail reply check. Nothing is fetched from Gmail while the toggle is off.
function inboxCard() {
  const box = h("div", { class: "inbox-body" });
  const sw = toggleSwitch(!!store.settings.inboxCheck, (v) => onToggle(v), "Check my inbox for replies");
  const input = sw.querySelector("input");
  const setToggle = (v) => (input.checked = v);

  const lastLine = (last) => {
    if (!last) return null;
    if (last.error) return h("div", { class: "muted small" }, last.error);
    const n = last.found || 0;
    const time = new Date(last.at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
    return h("div", { class: "muted small" }, `Checked ${time}, ${n ? `${n} ${n === 1 ? "reply" : "replies"} found` : "no replies"}`);
  };

  const showEnabled = async () => {
    const acct = store.settings.inboxAccount;
    const state = await send("inboxState").catch(() => null);
    const checkBtn = h("button", { class: "btn" }, "Check now");
    checkBtn.onclick = () =>
      busy(checkBtn, "Checking…", async () => {
        await send("inboxCheckNow");
        await showEnabled();
      });
    box.replaceChildren(
      acct ? h("div", { class: "muted small" }, `Signed in as ${acct.address}`) : null,
      lastLine(state && state.lastCheck),
      h("div", { class: "row" }, checkBtn)
    );
  };

  // After a failure the toggle shows what's actually saved, whatever the click asked for.
  const resync = async (e) => {
    toast(e.message, "err");
    try {
      store.settings = await getSettings();
    } catch {}
    setToggle(!!store.settings.inboxCheck);
    if (store.settings.inboxCheck) await showEnabled().catch(() => {});
    else box.replaceChildren();
  };

  const enable = async (account) => {
    try {
      store.settings = await send("inboxSetEnabled", { enabled: true, account });
      setToggle(true);
      await showEnabled();
    } catch (e) {
      await resync(e);
    }
  };

  const fail = (msg) => {
    setToggle(false);
    box.replaceChildren(h("div", { class: "muted small" }, msg));
  };

  const onToggle = async (on) => {
    if (!on) {
      try {
        store.settings = await send("inboxSetEnabled", { enabled: false, account: null });
        box.replaceChildren();
      } catch (e) {
        await resync(e);
      }
      return;
    }
    // Must be the first call in the click handler, before any await.
    const granted = await chrome.permissions.request({ origins: ["https://mail.google.com/*"] });
    if (!granted) return fail("Gmail access is needed for this.");
    try {
      const accounts = await send("inboxAccounts");
      if (!accounts || !accounts.length) return fail("Sign in to Gmail in this browser, then try again.");
      if (accounts.length === 1) return await enable(accounts[0]);
      const pick = h("select", { "aria-label": "Gmail account" }, accounts.map((a, i) => h("option", { value: i }, a.address)));
      const onBtn = h("button", { class: "btn primary" }, "Turn on");
      onBtn.onclick = () => busy(onBtn, "Turning on…", () => enable(accounts[Number(pick.value)]));
      box.replaceChildren(h("div", { class: "row" }, pick, onBtn));
    } catch (e) {
      fail(e.message);
    }
  };

  if (store.settings.inboxCheck) showEnabled();

  const card = settingsCard("inbox", "mail", "Inbox check", "Moves jobs in your tracker when a company replies. Off until you turn it on.",
    h("div", { class: "setting-row" },
      h("div", { class: "grow" },
        h("strong", {}, "Check my inbox for replies"),
        h("div", { class: "muted small" }, "Once an hour, OpenApply looks at your unread Gmail. Only emails that look like replies about your applications, from companies you're tracking, are read by your AI provider.")),
      sw),
    box
  );
  card.id = "inbox-check"; // #profile/settings/inbox scrolls here
  return card;
}

function dataCard(ctx) {
  const perm = h("span", { class: "muted small" });
  const grant = h("button", { class: "btn" }, "Allow on all sites");
  chrome.permissions.contains({ origins: ["<all_urls>"] }).then((has) => {
    grant.disabled = has;
    perm.textContent = has ? "Enabled on all sites" : "";
  });
  grant.onclick = async () => {
    const ok = await chrome.permissions.request({ origins: ["<all_urls>"] });
    toast(ok ? "Enabled on all sites." : "Not granted.", ok ? "ok" : "err");
    ctx.refresh();
  };
  const importInput = h("input", { type: "file", accept: "application/json", hidden: true });
  importInput.onchange = async () => {
    try {
      // An older export (one flat profile) is migrated like an update, so its entries show.
      await importData(JSON.parse(await importInput.files[0].text()), { prepare: (p) => syncDerived(p) });
      toast("Imported.", "ok");
      setTimeout(() => location.reload(), 600);
    } catch (e) {
      toast("Import failed: " + e.message, "err");
    }
  };
  const action = (title, desc, ...controls) =>
    h("div", { class: "setting-row" }, h("div", { class: "grow" }, h("strong", {}, title), h("div", { class: "muted small" }, desc)), h("div", { class: "row" }, ...controls));
  const card = settingsCard("data", "shield", "Data", "Everything stays in this browser. Nothing is sent to OpenApply.",
    action("Back up your data", "Your profiles, tracker, and documents as a file. API keys and saved passwords are never included.",
      h("button", { class: "btn", onclick: async () => {
        // As stored now, not this page's copy: answers learned on an application since it opened are kept.
        const blob = new Blob([JSON.stringify(await exportData(), null, 2)], { type: "application/json" });
        h("a", { href: tempObjectUrl(blob), download: "openapply-export.json" }).click();
      } }, "Export data"),
      h("button", { class: "btn", onclick: () => importInput.click() }, "Import"),
      importInput),
    action("Other job sites", "Greenhouse, Lever, Ashby, and Workday work out of the box. To autofill anywhere else, allow OpenApply on all sites.", perm, grant),
    action("Feedback", "Something broke, or you have an idea? This opens an email to the developer that you send yourself.",
      h("button", { class: "btn", onclick: () => openFeedbackDialog() }, "Send feedback")),
    action("Tour", "Walk through setup again, including the side panel tips on your next application.",
      h("button", { class: "btn", onclick: () => startTour({ replay: true }) }, "Replay the tour"))
  );
  card.classList.add("data-card");
  return card;
}
