import { quickFit } from "../lib/fit.js";
import { typeFromTitle, looksLikeJob } from "../lib/jobs.js";
import { attachLogo } from "../lib/logos.js";
import { trackerCsv } from "../lib/csv.js";
import { STAGES, APPLIED_STAGES } from "../lib/tracker.js";
import { panelTip } from "../lib/guide.js";
import { getGuide, updateGuide, getProfile, getProfiles, getSettings, getBase } from "../lib/storage.js";
import { historyDegreeLevel } from "../lib/profiles.js";
import { openLetterDialog } from "../app/letter-form.js";
import { startAutopilot } from "../app/autopilot-start.js";
import { statusLabel } from "../lib/queue-labels.js";
import { openFeedbackDialog } from "../app/feedback-form.js";
import { localNote, refreshAiLocal } from "../app/local-ai-ui.js";
import { resumePreview, letterPreview, letterFont, resumeFontFor, fillPreview } from "../app/paper.js";
import { docFromText } from "../lib/resume-doc.js";
import { sidebarSkills } from "../lib/letter-templates.js";
import { stripMarks } from "../lib/marks.js";
import { pickSubmitFrame } from "../lib/submit-frame.js";

const $ = (id) => document.getElementById(id);
const send = (type, payload = {}) =>
  chrome.runtime.sendMessage({ type, ...payload }).then((res) => {
    if (!res?.ok) throw new Error(res?.error || "Unknown error");
    return res.data;
  });

let current = { tabId: null, url: null, info: null };
// Each tab has its own panel (background.js), which says which tab in its URL. Without one (opened
// directly, as the tests do) it follows the active tab.
const ownTabId = Number(new URLSearchParams(location.search).get("tabId")) || null;
let filling = false; // a fill this panel started is running; its own response draws the result
// The job this panel shows, as the background needs it to pick the job's profile: its address, and
// the tab (in Autopilot's tab the run's item decides the profile, as it does for the page's fill).
const jobRef = () => ({ url: current.url, tabId: current.tabId });

// ---------- Tabs ----------
// A thumb slides under the active tab. Its position comes from the live layout, so a click
// mid-slide simply retargets from wherever it is.
const tabsEl = document.querySelector(".tabs");
function placeThumb(animate = true) {
  const b = tabsEl.querySelector("button.active");
  if (!b?.offsetWidth) return;
  tabsEl.classList.toggle("still", !animate);
  tabsEl.style.setProperty("--x", `${b.offsetLeft}px`);
  tabsEl.style.setProperty("--w", `${b.offsetWidth}px`);
  tabsEl.classList.add("ready");
  if (!animate) requestAnimationFrame(() => tabsEl.classList.remove("still"));
}
new ResizeObserver(() => placeThumb(false)).observe(tabsEl);


addEventListener("scroll", () => $("chrome").classList.toggle("scrolled", scrollY > 2), { passive: true });

function showTab(name) {
  const b = document.querySelector(`nav button[data-tab="${name}"]`);
  if (!b || b.classList.contains("active")) return;
  document.querySelectorAll("nav button").forEach((x) => x.classList.toggle("active", x === b));
  placeThumb();
  document.querySelectorAll(".tab").forEach((t) => t.classList.toggle("active", t.id === "tab-" + name));
  if (name === "tracker") renderTracker();
  if (name === "queue") renderQueue();
}
document.querySelectorAll("nav button").forEach((b) => b.addEventListener("click", () => showTab(b.dataset.tab)));

// This panel's tab is where Autopilot is running: show the Autopilot tab (with Pause), once per run,
// so it doesn't pull the user away from Apply on every queue update.
let shownRun = null;
function followRun(q) {
  if (!q.running || ownTabId == null || q.tabId !== ownTabId) {
    if (!q.running) shownRun = null;
    return;
  }
  if (shownRun === q.tabId) return;
  shownRun = q.tabId;
  showTab("queue");
}
const openApp = (route = "home") => chrome.tabs.create({ url: chrome.runtime.getURL(`src/app/app.html#${route}`) });
$("open-settings").onclick = () => openApp("profile/settings");
$("open-app").onclick = () => openApp("home");
$("open-feedback").onclick = () => openFeedbackDialog({ pageUrl: current.url || "", lastError });
// "Didn't work on this page?": the Feedback pop-up with a value-free outline of the form (oa:outline).
$("report-page").onclick = async () => {
  const outline = await chrome.tabs.sendMessage(current.tabId, { type: "oa:outline" }).catch(() => null);
  if (!outline) return setStatus("No form found on this page to report.", "err");
  openFeedbackDialog({ pageUrl: current.url || "", lastError, outline });
};

let lastError = ""; // the last problem the panel showed, offered in Feedback
function setStatus(text, kind = "") {
  if (kind === "err" && text) lastError = text;
  const el = $("apply-status");
  el.textContent = text;
  el.className = "status " + kind;
  el.style.animation = "none"; // replay the fade for each new message
  void el.offsetWidth;
  el.style.animation = "";
}

async function busy(btn, label, fn) {
  const target = btn.querySelector(".label") || btn;
  const old = target.textContent;
  btn.disabled = true;
  target.textContent = label;
  try {
    return await fn();
  } catch (e) {
    setStatus(e.message, "err");
  } finally {
    btn.disabled = false;
    target.textContent = old;
  }
}

// Company tile: the company's icon when available (lib/logos.js), otherwise initials on a color
// picked from the name. Same palette and hash as the dashboard's companyLogo() in src/app/ui.js,
// so a company looks the same in both places. url = the posting link, if known.
const LOGO_COLORS = ["#2f6f5e", "#3b5f9e", "#8a4f9e", "#a4543c", "#2f7d8c", "#7a6a2d", "#5a5f6e", "#9a3f62", "#4f7a34", "#3d4e8a"];
function paintAvatar(el, name, url = "") {
  const n = (name || "").trim();
  el.textContent = "";
  el.style.background = "";
  el.classList.remove("has-img");
  delete el.dataset.logo;
  if (!n) return;
  let hash = 0;
  for (const c of n) hash = (hash * 31 + c.charCodeAt(0)) >>> 0;
  const words = n.split(/\s+/).filter((w) => /[A-Za-z0-9]/.test(w));
  const initials = Object.assign(document.createElement("span"), { className: "co-initials", textContent: (words.length > 1 ? words[0][0] + words[1][0] : n.slice(0, 2)).toUpperCase() });
  el.append(initials);
  el.style.background = LOGO_COLORS[hash % LOGO_COLORS.length];
  attachLogo(el, n, url);
}

function avatar(name, url = "") {
  const d = document.createElement("div");
  d.className = "avatar";
  d.setAttribute("aria-hidden", "true");
  paintAvatar(d, name, url);
  return d;
}

// Fill result: the tally bar (from profile / AI / needs you, matching the outlines on the page)
// and every field on this step, grouped into Required and Optional, like a checklist.
const FIELD_STATUS = { filled: "From your profile", ai: "Answered by AI", prefilled: "Already filled", missing: "Needs you", empty: "Left empty" };
function renderChecklist(s) {
  const box = $("checklist");
  const fields = s.fields || [];
  const f = s.filled || 0;
  const a = s.ai || 0;
  const m = s.missing?.length || 0;
  box.hidden = !(fields.length || f + a + m);
  if (box.hidden) return;
  $("check-title").textContent = m ? `Autofill done, ${m} need${m === 1 ? "s" : ""} you` : "Autofill complete!";

  const sub = $("check-sub");
  sub.replaceChildren();
  const bar = document.createElement("div");
  bar.className = "tally-bar";
  const legend = document.createElement("div");
  legend.className = "tally-legend";
  for (const [cls, n, label] of [["f", f, "from profile"], ["a", a, "by AI"], ["m", m, "need you"]]) {
    if (n) bar.appendChild(Object.assign(document.createElement("i"), { className: cls, style: `flex:${n}` }));
    const span = document.createElement("span");
    span.className = cls;
    span.append(Object.assign(document.createElement("b"), { textContent: n }), label);
    legend.appendChild(span);
  }
  sub.append(bar, legend);
  if (s.files?.length) sub.append(Object.assign(document.createElement("div"), { className: "check-files", textContent: "Uploaded: " + s.files.join(", ") }));
  if (s.localAI) sub.append(localNote({ newTab: true }));

  const body = $("check-body");
  body.replaceChildren();
  const done = (x) => x.status !== "missing" && x.status !== "empty";
  for (const [title, list] of [["Required", fields.filter((x) => x.required)], ["Optional", fields.filter((x) => !x.required)]]) {
    if (!list.length) continue;
    const h = document.createElement("div");
    h.className = "check-group";
    h.append(title + " ", Object.assign(document.createElement("span"), { textContent: `(${list.filter(done).length} of ${list.length} filled)` }));
    const ul = document.createElement("ul");
    ul.className = "check-list";
    for (const x of list) {
      const li = document.createElement("li");
      li.className = x.status;
      // Each item is a button that brings the field into view on the page.
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "check-item";
      btn.title = `${FIELD_STATUS[x.status] || ""}. Show on page`;
      btn.append(x.label);
      if (x.status === "ai") btn.append(Object.assign(document.createElement("span"), { className: "tag", textContent: "AI" }));
      btn.onclick = () => revealOnPage(x);
      li.append(btn);
      ul.appendChild(li);
    }
    body.append(h, ul);
  }
  // Problems that aren't a single field (an AI failure, a cover letter that couldn't be written).
  // One that does name a field on the page still gets a button that goes to it.
  const extra = (s.missing || []).filter((t) => !fields.some((x) => x.status === "missing" && t.startsWith(x.raw || x.label)));
  if (extra.length) {
    const ul = document.createElement("ul");
    ul.className = "check-list";
    for (const t of extra) {
      const li = Object.assign(document.createElement("li"), { className: "missing" });
      const field = fields.find((x) => x.id && x.raw && t.replace(/\*/g, "").trim().startsWith(x.raw));
      if (field) {
        const btn = Object.assign(document.createElement("button"), { type: "button", className: "check-item", title: "Needs you. Show on page" });
        btn.append(t.replace(/\s*\*\s*$/, ""));
        btn.onclick = () => revealOnPage({ ...field, label: t });
        li.append(btn);
      } else li.textContent = t;
      ul.appendChild(li);
    }
    body.append(ul);
  }
  // How list fields went (Workday skills: added 5 of 8, and which ones the site didn't have).
  if (s.notes?.length) {
    const ul = Object.assign(document.createElement("ul"), { className: "check-list" });
    for (const t of s.notes) ul.appendChild(Object.assign(document.createElement("li"), { className: "note", textContent: t }));
    body.append(ul);
  }
}

async function revealOnPage(item) {
  try {
    const res = await chrome.tabs.sendMessage(current.tabId, { type: "oa:reveal", id: item.id, section: item.section });
    if (!res?.ok) throw new Error();
    setStatus("");
  } catch {
    setStatus(`Couldn't find "${item.label}" on the page. It may be on another step.`, "err");
  }
}

$("check-toggle").onclick = () => {
  const open = $("check-toggle").getAttribute("aria-expanded") !== "true";
  $("check-toggle").setAttribute("aria-expanded", String(open));
  $("check-body").hidden = !open;
};

// The bottom button walks through the application: fill this page, continue to the next step
// (multi-step forms like Workday), then submit. Submitting only happens on the user's press, and
// only after a second press to confirm (submitFlow).
let confirmUntil = 0; // the second press submits until then...
let confirmTab = null; // ...in this tab only
let confirmFrame = 0; // ...and in the frame whose form the first press found ready
let confirmTimer = null;
function setMode(mode) {
  current.mode = mode;
  const label = {
    goto: "Go to application & autofill",
    fill: "Autofill this page",
    continue: "Continue application ›",
    review: Date.now() < confirmUntil && confirmTab === current.tabId ? "Click again to submit" : "Submit application",
  }[mode];
  $("btn-fill").querySelector(".label").textContent = label;
  $("btn-refill").hidden = mode === "fill" || mode === "goto";
}
const afterFill = (res) => setMode(current.info?.multiStep && !res.reviewStep ? "continue" : "review");

// ---------- Setup check ----------
async function checkSetup() {
  const [settings, profile] = await Promise.all([send("getSettings"), send("getProfile", current.url ? jobRef() : {})]);
  const problems = [];
  // No key is fine when Chrome's built-in AI is on (less accurate, and the results say so).
  const noAI = !settings.keys[settings.provider] && (await refreshAiLocal().catch(() => "unavailable")) !== "available";
  if (noAI) problems.push(`Add your ${settings.provider} API key, or turn on Chrome's built-in AI`);
  if (!profile.firstName || !profile.email) problems.push("Fill in your profile");
  if (!profile.resumeText) problems.push("Upload your resume");
  const w = $("setup-warning");
  if (problems.length) {
    w.hidden = false;
    w.innerHTML = "";
    const p = document.createElement("strong");
    p.textContent = "Finish setup to start applying";
    const ul = document.createElement("ul");
    for (const t of problems) ul.appendChild(Object.assign(document.createElement("li"), { textContent: t }));
    const b = document.createElement("button");
    b.className = "btn small";
    b.textContent = "Finish setup";
    b.onclick = () => openApp(noAI ? "profile/settings" : !profile.resumeText ? "documents" : "profile");
    w.append(p, ul, b);
  } else w.hidden = true;
}

// ---------- Detect current page ----------
// Pages the manifest's content scripts are meant to run on.
const contentMatchers = chrome.runtime
  .getManifest()
  .content_scripts.flatMap((c) => c.matches)
  .map((m) => new RegExp("^" + m.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*") + "$"));
const isSupportedUrl = (url) => contentMatchers.some((re) => re.test(url || ""));

// Tab switches and page loads can start a new refresh before the last one finished. Each refresh
// gets a number, and one that's been overtaken stops instead of drawing an older page's details.
let refreshGen = 0;
async function refresh() {
  const gen = ++refreshGen;
  const stale = () => gen !== refreshGen;
  const tab = ownTabId ? await chrome.tabs.get(ownTabId).catch(() => null) : (await chrome.tabs.query({ active: true, currentWindow: true }))[0];
  if (!tab || stale()) return;
  current = { tabId: tab.id, url: tab.url, info: null, mode: "fill", profile: null };
  // A fill still running on another tab mustn't leave this tab's button stuck on "Filling…".
  $("btn-fill").disabled = false;
  $("btn-refill").disabled = false;
  $("stay-notice").hidden = true;
  $("site").textContent = "Checking this page…";
  $("job-title").textContent = "";
  $("job-company").textContent = "";
  $("job-meta").textContent = "";
  $("job-salary").textContent = "";
  paintAvatar($("job-avatar"), "");
  $("checklist").hidden = true;
  $("unsupported").hidden = true;
  $("applied-note").hidden = true;
  $("guide-tip").hidden = true;
  $("actions").hidden = true;
  $("action-bar").hidden = true;
  $("match").hidden = true;
  $("profile-pick").hidden = true;
  $("readd").hidden = true;
  setStatus("");

  if (!/^https?:/.test(tab.url || "")) {
    $("site").textContent = "Open a job posting to get started.";
    return;
  }
  let info = null;
  try {
    info = await chrome.tabs.sendMessage(tab.id, { type: "oa:detect" });
  } catch {}
  if (stale()) return;
  // A supported page with no live content script: it was open before the extension was installed,
  // updated, or reloaded. Inject (we already have permission there) instead of asking for more.
  if (!info && isSupportedUrl(tab.url)) {
    try {
      await send("injectInto", { tabId: tab.id });
      await new Promise((r) => setTimeout(r, 300));
      info = await chrome.tabs.sendMessage(tab.id, { type: "oa:detect" });
    } catch {}
    if (stale()) return;
  }
  // A site no adapter knows: once OpenApply may run there ("Allow on all sites"), a page that looks
  // like a job is tried by itself, the way "Try it anyway" does. Other pages keep the button, so
  // ordinary pages (news, email) never get job records.
  const allowedHere = () => chrome.permissions.contains({ origins: [new URL(tab.url).origin + "/*"] }).catch(() => false);
  if (!info && looksLikeJob(tab.url) && (await allowedHere())) {
    try {
      await send("injectInto", { tabId: tab.id });
      await new Promise((r) => setTimeout(r, 300));
      info = await chrome.tabs.sendMessage(tab.id, { type: "oa:detect" });
    } catch {}
    if (stale()) return;
  }
  if (!info) {
    $("site").textContent = new URL(tab.url).host;
    $("unsupported").hidden = false;
    // Before the permission: one click allows every site, and job pages are tried by themselves after.
    $("enable-here").textContent = (await allowedHere()) ? "Try it on this page anyway" : "Allow on all sites";
    return;
  }
  current.info = info;
  // The Now card's Continue / Submit depends on this page (last step or not): draw it again now.
  renderQueue();
  current.url = info.url || tab.url;
  const labels = { greenhouse: "Greenhouse", lever: "Lever", ashby: "Ashby", workday: "Workday (beta)", generic: "Generic site" };
  const site = labels[info.adapter] || info.adapter;
  const where = info.step ? `${site} application · ${info.step}` : `${site} application`;
  $("site").textContent = info.isApplicationPage ? where : `${site} job posting`;
  $("job-title").textContent = info.job?.title || "";
  $("job-company").textContent = info.job?.company || "";
  paintAvatar($("job-avatar"), info.job?.company || info.job?.title, current.url);
  $("actions").hidden = false;
  $("action-bar").hidden = false;
  setMode(info.isApplicationPage ? "fill" : "goto");
  // This page was already filled (this step, on multi-step forms): show that result and pick up
  // where it left off ("Continue application") instead of starting over.
  if (info.lastFill) {
    renderChecklist(info.lastFill.summary || {});
    afterFill(info.lastFill);
  }
  if (!info.filling) renderTip(!!info.lastFill).catch(() => {});
  if (info.filling) setStatus("Autofill is still running on this page.");
  showApplied(current.url, stale).catch(() => {});
  const art = await loadArtifacts();
  if (art && !stale()) drawProfilePick().catch(() => {});
  if (art && !stale()) autoFit(art).catch(() => {});
}

// "You already applied" when this job is in the tracker at Applied or later.
async function showApplied(url, stale) {
  const app = await send("trackedJob", { url });
  if (stale() || !app || !APPLIED_STAGES.has(app.status)) return;
  const when = app.appliedAt ? ` on ${new Date(app.appliedAt).toLocaleDateString(undefined, { month: "short", day: "numeric" })}` : "";
  $("applied-text").textContent = app.status === "Applied" ? `You applied to this job${when}.` : `You applied to this job${when}. It's at ${app.status} in your tracker.`;
  $("applied-note").hidden = false;
}

// Draws the saved tailored resume, cover letter, and fit score for the page the panel shows.
// Returns null if the panel moved to another page while it was loading.
async function loadArtifacts() {
  const url = current.url;
  const [art, profile] = await Promise.all([send("getArtifacts", jobRef()), send("getProfile", jobRef())]);
  if (current.url !== url) return null;
  current.profile = profile;
  if (art.tailoredText) {
    $("tailored").hidden = false;
    // The first page as the PDF draws it; a click opens the editor (as in Documents).
    const template = art.tailoredTemplate || profile?.template || "modern";
    fillPreview($("tailored-paper"), resumePreview(art.tailoredDoc || docFromText(art.tailoredText), { template, size: art.tailoredSize ?? null, font: resumeFontFor(profile, template) }));
    const outdated = art.tailoredStale ? "Made from an older version of your resume. Tailor again to include your latest profile." : "";
    $("tailored-notes").textContent = [outdated, art.tailoredNotes].filter(Boolean).join("\n\n");
    $("tailored-local").replaceChildren(...(art.tailoredMadeBy === "chrome" ? [localNote({ newTab: true })] : []));
  } else $("tailored").hidden = true;
  if (art.coverLetter) {
    $("cover").hidden = false;
    fillPreview($("cover-paper"), letterFont(profile).then((font) => letterPreview(art.coverLetter, { template: art.coverLetterTemplate || "modern", font, skills: sidebarSkills(profile || {}) })));
    current.coverText = art.coverLetter;
    $("cover-local").replaceChildren(...(art.coverLetterMadeBy === "chrome" ? [localNote({ newTab: true })] : []));
  } else $("cover").hidden = true;
  if (art.match) renderMatch(art.match);
  renderJobMeta(art.job || {});
  renderReadd(art, profile);
  return art;
}

// Posted date, location, and pay, when the dashboard saw them for this job.
function renderJobMeta(saved) {
  const j = { ...saved, ...Object.fromEntries(Object.entries(job()).filter(([, v]) => v)) };
  // Form pages (Workday's steps) often don't show the job title; use what the posting page saved.
  if (!$("job-title").textContent && saved.title) $("job-title").textContent = saved.title;
  if (saved.company && (!$("job-company").textContent || $("job-company").textContent === job().company)) $("job-company").textContent = saved.company;
  const posted = saved.posted ? `Posted ${new Date(saved.posted).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" })}` : "";
  $("job-meta").textContent = [j.location, posted].filter(Boolean).join(" · ");
  $("job-salary").textContent = saved.salary || "";
}

// ---------- Fit score (automatic) ----------
// The free local estimate shows at once; the AI score (one call per job, cached) replaces it.
async function autoFit(art) {
  const url = current.url;
  const j = job();
  const [settings, profile, base] = await Promise.all([send("getSettings"), current.profile || send("getProfile", jobRef()), getBase()]);
  if (current.url !== url) return; // the panel moved on to another page meanwhile
  const saved = art.job?.description || "";
  const text = (j.description || "").length >= saved.length ? j.description || "" : saved;
  // The degree from the whole history: a profile's view holds only the schools it shows.
  const quick = quickFit({ title: j.title || "", type: typeFromTitle(j.title || "") }, text, profile, { degreeLevel: historyDegreeLevel(base) });
  const aiOn = !!(settings.autoFitScore && settings.keys[settings.provider] && profile.resumeText && (text || "").length >= 200);
  // With the AI score on, "Loading" until it arrives (no quick estimate that changes a second later).
  if (!art.match) {
    if (aiOn) renderMatch(null);
    else if (quick) renderMatch(quick);
  }
  if (!aiOn) return;
  try {
    const m = await send("matchScore", { ...jobRef(), job: j });
    if (current.url === url) renderMatch(m);
  } catch (e) {
    if (current.url !== url) return;
    if (art.match) renderMatch(art.match);
    else if (quick) renderMatch(quick, { note: "AI score unavailable right now" });
    else $("match").hidden = true;
  }
}

const VERDICTS = { apply: "Good fit, apply", stretch: "Stretch", skip: "Probably skip" };

// m = null shows a pending ring. An existing ring stays in the DOM and only its --p changes,
// so it sweeps from the old score to the new one instead of refilling from zero.
function renderMatch(m, { note = "" } = {}) {
  const el = $("match");
  el.hidden = false;
  let ring = el.querySelector(".ring:not(.pending)");
  if (!m || !ring) {
    el.innerHTML = `<div class="match-top"><div class="ring"><span></span></div><div class="match-info"></div></div>`;
    ring = el.querySelector(".ring");
  } else el.querySelectorAll(":scope > h4, :scope > ul").forEach((n) => n.remove());
  const info = el.querySelector(".match-info");
  const line = (cls, text) => info.appendChild(Object.assign(document.createElement("div"), { className: cls, textContent: text }));
  info.replaceChildren();
  if (!m) {
    ring.classList.add("pending");
    line("verdict", "Loading your fit score…");
    return;
  }
  const score = Number(m.score);
  const known = m.score != null && Number.isFinite(score);
  ring.className = "ring" + (known && score < 50 ? " low" : known && score < 75 ? " mid" : "");
  ring.style.setProperty("--p", known ? Math.max(0, Math.min(100, score)) : 0);
  ring.querySelector("span").textContent = known ? score : "?";
  line("verdict", VERDICTS[m.verdict] || "Fit score");
  line("match-sub", m.source === "quick" ? "Quick estimate from your resume" : "AI fit score out of 100");
  if (note) line("match-sub", note);
  for (const [label, arr, cls] of [["Strengths", m.strengths, ""], ["Gaps", m.gaps, "gap"]]) {
    if (!arr?.length) continue;
    const h = document.createElement("h4");
    h.textContent = label;
    const ul = document.createElement("ul");
    for (const x of arr) ul.appendChild(Object.assign(document.createElement("li"), { textContent: x, className: cls }));
    el.append(h, ul);
  }
}

// ---------- Apply actions ----------
const job = () => current.info?.job || {};

async function runFill(type) {
  setStatus("");
  $("stay-text").textContent = "Keep this tab open until autofill is done.";
  $("stay-notice").hidden = false;
  // The result belongs to the tab it ran in. If the panel switched tabs meanwhile, don't draw it
  // here: that tab's page keeps it, and the panel shows it on coming back.
  const tabId = current.tabId;
  const moved = () => current.tabId !== tabId;
  filling = true;
  $("guide-tip").hidden = true; // no tips while it fills
  try {
    const res = await chrome.tabs.sendMessage(tabId, { type });
    if (moved()) return;
    if (!res?.ok) throw new Error(res?.error || "Fill failed");
    if (res.navigating) return setStatus("Opening the application form. Click Autofill again once it loads.");
    if (res.atSubmit) return setStatus("Everything's on this page. Check it over, then press Submit application.", "ok");
    if (res.summary?.busy) return setStatus("Already filling this page.");
    if (res.step) $("site").textContent = $("site").textContent.replace(/ · .*$/, "") + " · " + res.step;
    renderChecklist(res.summary || {});
    afterFill(res);
    renderTip(true).catch(() => {});
    await loadArtifacts();
  } catch (e) {
    if (!moved()) throw e;
  } finally {
    filling = false;
    if (!moved()) $("stay-notice").hidden = true;
  }
}

// Puts a just-made resume or cover letter into the form's upload box on this page (replacing
// what's there). Returns the status line to show.
// again: the Re-add buttons (the file was made earlier; it may be the uploaded resume, not a tailored one).
async function attachToForm(what, { again = false } = {}) {
  let res = null;
  try {
    res = await chrome.tabs.sendMessage(current.tabId, { type: "oa:attach", what });
  } catch {}
  const label = what !== "resume" ? "Cover letter" : res?.tailored === false || (again && !res?.attached) ? "Your resume" : "Tailored resume";
  if (again && (!res?.ok || !res.attached)) return `Couldn't add it to the form. If the page shows a file, remove it, then try again.`;
  if (!res?.ok || !res.attached) {
    // On the form, a slot that already shows an uploaded file may have no box left to swap into.
    return current.info?.isApplicationPage
      ? `${label} ready, but it couldn't be added to the form. If the page shows an older file, remove it, then press Autofill.`
      : `${label} ready. It gets uploaded when you autofill the application.`;
  }
  const note = res.note ? ` ${res.note}` : "";
  if (res.reparse) return `${label} added to the form. The site may update some fields from it, so give them a quick look.${note}`;
  return `${label} added to the form.${note}`;
}

// Re-add resume / Re-add cover letter: on the form, when the job has that file.
function renderReadd(art, profile) {
  const onForm = !!current.info?.isApplicationPage;
  const resume = onForm && !!(art.tailoredPdf || profile?.resumePdf?.base64 || profile?.resumeText);
  const cover = onForm && !!art.coverLetterPdf;
  // Written for another profile (and not edited by hand): Re-add says so instead of attaching it.
  current.coverStale = !!art.coverLetterStale && !art.coverLetterEdited;
  $("readd-resume").hidden = !resume;
  $("readd-cover").hidden = !cover;
  $("readd").hidden = !resume && !cover;
}
const readd = (what, btn) =>
  busy(btn, "Adding…", async () => {
    if (what === "cover" && current.coverStale) {
      const name = current.profile?.profileName;
      return setStatus(`The cover letter was written for another profile, so it wasn't added. Write a new one for ${name || "this one"}.`, "err");
    }
    const ok = await attachToForm(what, { again: true });
    setStatus(ok, /^Couldn't/.test(ok) ? "err" : "ok");
  });
$("readd-resume").onclick = () => readd("resume", $("readd-resume"));
$("readd-cover").onclick = () => readd("cover", $("readd-cover"));

// ---------- Profile switcher ----------
// With 2+ profiles: the profile this tab's job uses. A change is saved on the job (and on Autopilot's
// item in the run's tab); a tailored resume or letter from the other profile then shows as outdated.
async function drawProfilePick() {
  const url = current.url;
  const pick = $("profile-pick");
  const profiles = await getProfiles().catch(() => null);
  if (!current.info || !profiles || profiles.list.length < 2) return void (pick.hidden = true);
  const profile = current.profile || (await send("getProfile", jobRef()));
  if (current.url !== url) return;
  const sel = $("profile-select");
  sel.replaceChildren(...profiles.list.map((p) => Object.assign(document.createElement("option"), { value: p.id, textContent: p.name })));
  sel.value = profile.profileId;
  pick.hidden = false;
}
$("profile-select").onchange = async (e) => {
  const sel = e.target;
  sel.disabled = true;
  try {
    await send("setJobProfile", { ...jobRef(), profileId: sel.value });
    current.profile = null;
    const art = await loadArtifacts();
    await drawProfilePick();
    if (art) autoFit(art).catch(() => {});
    const name = sel.selectedOptions[0]?.textContent || "";
    const redo = [art?.tailoredStale && "Tailor", art?.coverLetterStale && !art?.coverLetterEdited && "write the cover letter"].filter(Boolean);
    setStatus(redo.length ? `Using ${name}. ${redo.join(" and ").replace(/^w/, "W")} again to match it.` : `Using ${name} for this job.`, "ok");
  } catch (err) {
    setStatus(err?.message || String(err), "err");
    drawProfilePick().catch(() => {});
  } finally {
    sel.disabled = false;
  }
};

// "Submit application": the first press checks the page (nothing required empty, on the last step)
// and brings the site's Submit button into view; a second press within 8 seconds clicks it. The
// page's confirmation then logs it (tracker, "Application sent" pop-up, Autopilot's next job).
function resetConfirm() {
  confirmUntil = 0;
  clearTimeout(confirmTimer);
}
// Each frame OpenApply runs in is asked on its own (pickSubmitFrame), and the second press goes to the
// one frame that was ready: a message to the whole tab reached every frame, and each that passed its
// checks clicked its own Submit.
async function submitFlow() {
  const tabId = current.tabId;
  const confirm = Date.now() < confirmUntil && confirmTab === tabId; // confirmed for this tab only
  const frameId = confirmFrame;
  resetConfirm();
  if (confirm) {
    const res = await chrome.tabs.sendMessage(tabId, { type: "oa:submit", confirm: true }, { frameId });
    if (current.tabId !== tabId) return;
    if (!res?.ok) throw new Error(res?.error || "Couldn't submit this application.");
    const sent = "Submitted. Waiting for the site to confirm it…";
    setStatus(sent, "ok");
    return sent;
  }
  const frames = await send("pageFrames", { tabId }).catch(() => [0]);
  const answers = await Promise.all(
    frames.map((id) => chrome.tabs.sendMessage(tabId, { type: "oa:submit", confirm: false }, { frameId: id }).then((r) => (r ? { ...r, frameId: id } : null), () => null))
  );
  if (current.tabId !== tabId) return;
  const pick = pickSubmitFrame(answers);
  if (!pick.frame) throw new Error(pick.error);
  const res = pick.frame;
  confirmUntil = Date.now() + 8000;
  confirmTab = tabId;
  confirmFrame = res.frameId;
  confirmTimer = setTimeout(() => {
    confirmUntil = 0;
    if (current.mode === "review") setMode("review");
    renderQueue(); // the Now card's "Click again" goes back to Submit
  }, 8000);
  const ask = `Everything required is filled. Click again to send it${res.company ? ` to ${res.company}` : ""}.`;
  setStatus(ask, "ok");
  return ask;
}

$("btn-fill").onclick = () => {
  const working = { goto: "Opening the form…", fill: "Filling… watch the page", continue: "Saving and filling the next step…", review: Date.now() < confirmUntil && confirmTab === current.tabId ? "Submitting…" : "Checking the form…" }[current.mode];
  const run = current.mode === "review" ? submitFlow : () => runFill(current.mode === "continue" ? "oa:continue" : "oa:fill");
  // busy() puts the old label back when it finishes; show the label for the new mode instead.
  busy($("btn-fill"), working, run).then(() => setMode(current.mode));
};
$("btn-refill").onclick = () => busy($("btn-refill"), "Filling…", () => runFill("oa:fill")).then(() => setMode(current.mode));

$("btn-tailor").onclick = () =>
  busy($("btn-tailor"), "Tailoring…", async () => {
    await send("tailor", { ...jobRef(), job: job() });
    await loadArtifacts();
    $("tailored").open = true;
    setStatus(await attachToForm("resume"), "ok");
  });

// Cover letter opens the pop-up (template, look and tone, what to say); Write sends the options.
// Once the letter is saved the pop-up closes; showing it and adding it to the form come after, so a
// problem there never invites a second (paid) write.
let coverOpening = false;
$("btn-cover").onclick = async () => {
  if (coverOpening) return; // a double click while the profile loads
  coverOpening = true;
  try {
    // The job's profile, whose letter defaults the background reads and saves.
    const [profile, settings] = await Promise.all([send("getProfile", jobRef()), getSettings()]);
    openLetterDialog({
      profile,
      saved: profile.letter ?? settings.letter,
      onWrite: async (options) => {
        await send("coverLetter", { ...jobRef(), job: job(), options });
        setTimeout(async () => {
          try {
            await loadArtifacts();
            $("cover").open = true;
            setStatus(await attachToForm("cover"), "ok");
          } catch (err) {
            setStatus(`Cover letter saved, but ${err?.message || err}`, "err");
          }
        });
      },
    });
  } finally {
    coverOpening = false;
  }
};

$("btn-track").onclick = () =>
  busy($("btn-track"), "Saving…", async () => {
    await send("track", { app: { url: current.url, title: job().title, company: job().company } });
    setStatus("Saved to tracker.", "ok");
  });

// Edit opens the dashboard's editor in its own window (the panel is too narrow). The new file isn't
// put into the form by itself afterwards: Re-add does that.
const openEditorWindow = (kind) =>
  chrome.windows.create({ url: chrome.runtime.getURL(`src/app/app.html#edit/${kind}/${encodeURIComponent(current.url)}`), type: "popup", width: 1200, height: 860 });
$("edit-tailored").onclick = $("tailored-paper").onclick = () => openEditorWindow("tailored");
$("edit-cover").onclick = $("cover-paper").onclick = () => openEditorWindow("letter");

// busy() shows any failure in the status line instead of dropping it silently.
$("dl-tailored").onclick = () =>
  busy($("dl-tailored"), "Preparing…", async () => {
    const art = await send("getArtifacts", jobRef());
    if (art.tailoredPdf) download(art.tailoredPdf, `Resume_${slug(job().company)}.pdf`);
  });
$("copy-cover").onclick = () =>
  busy($("copy-cover"), "Copying…", async () => {
    await navigator.clipboard.writeText(String(current.coverText || "").split("\n").map(stripMarks).join("\n"));
    setStatus("Copied.", "ok");
  });
$("dl-cover").onclick = () =>
  busy($("dl-cover"), "Preparing…", async () => {
    const art = await send("getArtifacts", jobRef());
    if (art.coverLetterPdf) download(art.coverLetterPdf, `Cover_Letter_${slug(job().company)}.pdf`);
  });

$("enable-here").onclick = async () => {
  const ok = await chrome.permissions.request({ origins: ["<all_urls>"] });
  if (!ok) return setStatus("Permission not granted.", "err");
  await send("injectInto", { tabId: current.tabId });
  await new Promise((r) => setTimeout(r, 300));
  refresh();
};

function download(base64, name) {
  const a = document.createElement("a");
  a.href = "data:application/pdf;base64," + base64;
  a.download = name;
  a.click();
}
const slug = (s) => (s || "job").replace(/[^A-Za-z0-9]+/g, "_");

// ---------- Queue ----------
const el = (tag, cls = "", text = "") => Object.assign(document.createElement(tag), cls ? { className: cls } : {}, text ? { textContent: text } : {});
const queueError = (m, kind = "err") => Object.assign($("queue-msg"), { textContent: m, hidden: !m, className: "status " + kind });

// queueChanged comes in bursts (a submit, then the next job opening): one draw at a time, and one
// more after it when anything asked meanwhile, so a burst costs at most two.
let queueDraw = null;
let queueRedraw = false;
function renderQueue() {
  if (queueDraw) {
    queueRedraw = true;
    return queueDraw;
  }
  queueDraw = (async () => {
    try {
      do {
        queueRedraw = false;
        await drawQueue();
      } while (queueRedraw);
    } finally {
      queueDraw = null;
    }
  })();
  return queueDraw;
}

// Every profile, kept for Start's choice (it must show inside the click) and the rows' names.
let panelProfiles = [];
const profileNameOf = (id) => (panelProfiles.length > 1 && panelProfiles.find((p) => p.id === id)?.name) || "";

async function drawQueue() {
  const [q, scores, profiles] = await Promise.all([send("getQueue"), send("queueScores").catch(() => ({})), getProfiles().catch(() => null)]);
  panelProfiles = profiles?.list || [];
  followRun(q);
  const counts = q.items.reduce((m, i) => ((m[i.status] = (m[i.status] || 0) + 1), m), {});
  const done = (counts.applied || 0) + (counts.skipped || 0);
  const startable = (counts.pending || 0) + (counts.error || 0) + (counts.running || 0);
  $("queue-badge").textContent = counts.pending || "";
  $("queue-start").hidden = q.running || q.paused || !startable;
  if ($("queue-start").hidden || panelProfiles.length < 2) hidePick();
  $("queue-clear").hidden = !q.items.length;
  $("queue-progress").textContent = q.items.length ? `${done} of ${q.items.length} done` : "";
  $("queue-bar").hidden = !q.items.length;
  $("queue-bar").firstElementChild.style.width = q.items.length ? `${(done / q.items.length) * 100}%` : "0";
  renderNow(q, scores);

  const ul = $("queue-list");
  ul.innerHTML = "";
  if (!q.items.length) ul.innerHTML = `<li class="empty">No jobs queued. Paste links below to line some up.</li>`;
  q.items.forEach((item, idx) => {
    const isCurrent = (q.running || q.paused) && idx === q.currentIndex;
    const li = el("li", isCurrent ? "current" : "");
    const body = el("div", "body");
    const top = el("div", "top");
    const a = el("span", "title", item.title || item.url);
    // Any job not done yet (a skipped one, say) can be gone back to: a click makes it the current job.
    if (!isCurrent && item.status !== "applied") {
      li.classList.add("go");
      li.tabIndex = 0;
      li.setAttribute("role", "button");
      li.title = item.parked ? "Go to its tab" : "Go to this job";
      li.onclick = () => goToJob(q, item);
      li.onkeydown = (e) => (e.key === "Enter" || e.key === " ") && (e.preventDefault(), goToJob(q, item));
    }
    const right = el("span", "row tight");
    if (scores[item.url] != null) right.append(scoreChip(scores[item.url]));
    right.append(el("span", "pill " + item.status, statusLabel(item, q)));
    if (item.parked && item.status !== "applied") {
      const open = el("button", "btn small", "Open tab");
      open.onclick = (e) => (e.stopPropagation(), send("queueFocus", { url: item.url }).catch((err) => queueError(err.message)));
      right.append(open);
    }
    const x = el("button", "x close", "×");
    x.title = "Remove from queue";
    x.setAttribute("aria-label", "Remove from queue");
    x.onclick = async (e) => {
      e.stopPropagation(); // not a click on the row
      await send("queueRemove", { url: item.url });
      renderQueue();
    };
    right.append(x);
    top.append(a, right);
    body.append(top);
    const meta = [item.company, panelProfiles.length > 1 ? profileNameOf(item.profileId) || "Best fit" : ""].filter(Boolean).join(" · ");
    if (meta) body.append(el("div", "meta", meta));
    if (item.error) body.append(el("div", "meta err", item.error));
    li.append(avatar(item.company || item.title || "?", item.company ? item.url : ""), body);
    ul.append(li);
  });
}

// A row's click: Autopilot goes to that job now. A job left open in its own tab goes to that tab.
// Leaving a page you were working on (paused, or waiting for you) asks first: what's filled there is lost.
function goToJob(q, item) {
  queueError("");
  if (item.parked) return send("queueFocus", { url: item.url }).catch((e) => queueError(e.message));
  const active = q.running || q.paused;
  const current = active && q.items[q.currentIndex];
  if (current && (q.paused || current.status === "review") && !confirm(`Leave "${current.title || "the current job"}" for this one? What's filled on that page won't be kept.`)) return;
  if (active) return send("queueGoTo", { url: item.url }).then(renderQueue).catch((e) => queueError(e.message));
  // No run going: start one at this job (the click makes the run's tab and opens its panel).
  startAutopilot(send, { startAt: item.url, onError: (m) => queueError("Couldn't start Autopilot: " + m) });
}

const scoreChip = (score) => el("span", "score-chip" + (score >= 75 ? " good" : score >= 50 ? " mid" : " low"), String(score));

// The job Autopilot is on, while running or paused: its fit score, what it needs from the user (each
// one brings its field into view), and the one next step.
function renderNow(q, scores) {
  const card = $("now");
  const item = (q.running || q.paused) && q.items[q.currentIndex];
  card.hidden = !item;
  if (!item) return;
  const here = q.tabId != null && q.tabId === ownTabId;
  const done = q.items.filter((i) => i.status === "applied" || i.status === "skipped").length;
  card.replaceChildren();
  card.append(el("div", "now-step", `Now · ${Math.min(done + 1, q.items.length)} of ${q.items.length}`));
  const head = el("div", "job-head");
  const ring = el("div", "ring small pending");
  ring.append(el("span"));
  const text = el("div", "job-text");
  text.append(el("div", "job-title", item.title || item.url), el("div", "job-company", [item.company, statusLabel(item, q)].filter(Boolean).join(" · ")));
  head.append(ring, text);
  card.append(head);
  fillRing(ring, item, scores[item.url]);

  const missing = (item.summary?.fields || []).filter((f) => f.status === "missing");
  const notes = missing.length ? [] : item.summary?.missing || [];
  if (missing.length || notes.length) {
    const need = el("div", "now-need");
    need.append(el("span", "now-need-label", "Needs you:"));
    for (const f of missing.slice(0, 4)) {
      const b = el("button", "need-item", f.label);
      b.onclick = () => here && chrome.tabs.sendMessage(q.tabId, { type: "oa:reveal", id: f.id }).catch(() => {});
      need.append(b);
    }
    if (missing.length > 4) need.append(el("span", "muted", `+${missing.length - 4} more`));
    if (notes.length) need.append(el("span", "", notes.slice(0, 3).join("; ")));
    card.append(need);
  }
  if (item.note && item.status === "running") card.append(el("div", "now-note", item.note));
  if (item.status === "error" && item.error) card.append(el("div", "now-note err", item.error));

  const actions = el("div", "now-actions");
  const main = el("button", "btn primary");
  main.id = "now-main";
  const link = (id, label, fn) => {
    const b = el("button", "link", label);
    b.id = id;
    b.onclick = () => fn().catch((e) => queueError(e.message));
    return b;
  };
  const run = (label, fn) => async () => {
    queueError("");
    main.disabled = true;
    main.textContent = label;
    try {
      const said = await fn();
      if (typeof said === "string") queueError(said, "ok"); // Submit's "Click again to send it", where it shows
    } catch (e) {
      queueError(e.message);
    } finally {
      renderQueue();
    }
  };
  if (!here && q.tabId != null) {
    main.textContent = "Open tab";
    main.onclick = () => chrome.tabs.update(q.tabId, { active: true }).catch(() => {});
  } else if (q.paused) {
    main.textContent = "Resume";
    main.onclick = run("Resuming…", () => send("queueResume"));
  } else if (item.status === "error") {
    // The site didn't take a step (a validation error, a missing form): fill this page again, in place.
    main.textContent = "Try again";
    main.onclick = run("Trying again…", async () => {
      if (!(await chrome.tabs.sendMessage(q.tabId, { type: "oa:resume" }).catch(() => null))?.ok) throw new Error("That tab isn't on the job's form. Go back to it, then try again.");
    });
  } else if (item.status === "review") {
    // At the last step with nothing left to fill (and auto-submit off): the two-press Submit.
    const atSubmit = current.info?.isApplicationPage && (!current.info.multiStep || current.info.reviewStep) && !missing.length && !notes.length;
    const confirming = atSubmit && Date.now() < confirmUntil && confirmTab === q.tabId;
    main.textContent = confirming ? "Click again to submit" : atSubmit ? "Submit application" : "Continue";
    main.onclick = atSubmit ? run("Checking the form…", submitFlow) : run("Working…", () => runFill("oa:continue"));
  } else {
    main.textContent = "Filling…";
    main.disabled = true;
  }
  actions.append(main, link("now-skip", "Skip", () => send("queueNext", { skip: true })));
  if (q.running) actions.append(link("now-pause", "Pause", () => send("queueStop")));
  card.append(actions);
}

// The fit score ring: the saved AI score, else one AI score request (cached per job) when the
// setting and a key allow it. "?" when there's none.
async function fillRing(ring, item, saved) {
  const draw = (score) => {
    if (!ring.isConnected) return;
    const known = score != null && Number.isFinite(Number(score));
    ring.className = "ring small" + (!known ? "" : score < 50 ? " low" : score < 75 ? " mid" : "");
    ring.style.setProperty("--p", known ? Math.max(0, Math.min(100, score)) : 0);
    ring.querySelector("span").textContent = known ? score : "?";
    ring.title = known ? "Your fit score" : "No fit score yet";
  };
  if (saved != null) return draw(saved);
  try {
    const [settings, profile] = await Promise.all([getSettings(), getProfile({ profileId: item.profileId })]);
    if (!(settings.autoFitScore && settings.keys[settings.provider] && profile.resumeText)) return draw(null);
    // The row's own profile (Autopilot's choice), so a first score never pins the job to its best fit.
    draw((await send("matchScore", { url: item.url, job: { title: item.title, company: item.company }, ...(item.profileId ? { profileId: item.profileId } : {}) })).score);
  } catch {
    draw(null);
  }
}

$("queue-add").onclick = async () => {
  const urls = $("queue-input")
    .value.split(/\s+/)
    .map((s) => s.trim())
    .filter((s) => /^https?:\/\//.test(s));
  if (!urls.length) return;
  await send("queueSet", { urls });
  $("queue-input").value = "";
  renderQueue();
};
// Start: with one profile it starts at once. With more, it asks which profile first, and the click on
// the pick starts the run (that click has to make the run's tab and open its side panel).
const startRun = (profileChoice) => {
  queueError("");
  hidePick();
  startAutopilot(send, { profileChoice, onError: (m) => queueError("Couldn't start Autopilot: " + m) });
};
const hidePick = () => $("queue-pick")?.remove();
$("queue-start").onclick = () => {
  if (panelProfiles.length < 2) return startRun("best");
  if ($("queue-pick")) return hidePick();
  const box = el("div", "queue-pick");
  box.id = "queue-pick";
  box.setAttribute("role", "group");
  box.setAttribute("aria-label", "Profile for this run");
  box.append(el("span", "count", "Use:"));
  const choices = [{ id: "best", name: "Best fit for each job" }, ...panelProfiles];
  for (const p of choices) {
    const b = el("button", "btn small" + (p.id === "best" ? " primary" : ""), p.name);
    b.onclick = () => startRun(p.id);
    box.append(b);
  }
  $("queue-head").after(box);
  box.querySelector("button").focus();
};
$("queue-clear").onclick = async () => {
  if (!confirm("Clear the whole queue?")) return;
  await send("queueClear");
  renderQueue();
};

// ---------- Tracker ----------
const STATUSES = STAGES;
const hostOf = (url) => {
  try {
    return new URL(url).host.replace(/^www\./, "");
  } catch {
    return url;
  }
};

async function renderTracker() {
  const list = await send("getTracker");
  $("tracker-count").textContent = `${list.length} tracked · ${list.filter((a) => APPLIED_STAGES.has(a.status)).length} applied`; // went out, whatever stage it's at now
  const ul = $("tracker-list");
  ul.innerHTML = "";
  if (!list.length) ul.innerHTML = `<li class="empty">Nothing tracked yet. Jobs you submit through OpenApply show up here.</li>`;
  for (const app of list) {
    const li = document.createElement("li");
    const body = document.createElement("div");
    body.className = "body";
    const top = document.createElement("div");
    top.className = "top";
    const a = document.createElement("a");
    a.href = app.url;
    a.target = "_blank";
    a.textContent = app.title || hostOf(app.url); // a bare link has no spaces to wrap at
    a.title = app.title || app.url;
    const sel = document.createElement("select");
    for (const s of STATUSES) sel.add(new Option(s, s));
    if (!STATUSES.includes(app.status)) sel.add(new Option(app.status, app.status));
    sel.value = app.status;
    sel.dataset.status = app.status;
    sel.setAttribute("aria-label", "Status");
    sel.onchange = () => {
      sel.dataset.status = sel.value;
      send("track", { app: { url: app.url, status: sel.value } });
    };
    top.append(a, sel);
    const lastAi = Array.isArray(app.aiChecks) && app.aiChecks.length ? app.aiChecks[app.aiChecks.length - 1] : null;
    const meta = document.createElement("div");
    meta.className = "meta";
    const co = document.createElement("span");
    co.textContent = app.company || "";
    const date = document.createElement("span");
    date.textContent = new Date(app.appliedAt || app.updatedAt || app.createdAt).toLocaleDateString();
    const del = document.createElement("button");
    del.className = "x";
    del.textContent = "Remove";
    del.onclick = async () => {
      await send("untrack", { url: app.url });
      renderTracker();
    };
    meta.append(co, date);
    if (lastAi) {
      const tag = document.createElement("span");
      tag.className = "ai-tag";
      tag.textContent = "AI";
      tag.title = `Checked by AI: ${lastAi.reason || ""}`; // email text, so text only
      meta.append(tag);
    }
    meta.append(del);
    body.append(top, meta);
    li.append(avatar(app.company || app.title || "?", app.company ? app.url : ""), body);
    ul.appendChild(li);
  }
}

$("tracker-csv").onclick = async () => {
  const list = await send("getTracker");
  const blob = new Blob(["\uFEFF", trackerCsv(list)], { type: "text/csv;charset=utf-8" });
  const link = document.createElement("a");
  link.href = URL.createObjectURL(blob);
  link.download = "openapply-tracker.csv";
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 30000);
};

// ---------- Walkthrough tips ----------
// The tour on the dashboard ends with "open a job and click Apply"; the panel picks it up here:
// what to click, then what the colors on the page mean. After that, small one-time tips.
let tipShown = null; // { id, hasFill }
async function renderTip(hasFill) {
  const tabId = current.tabId;
  const [guide, q, tracker] = await Promise.all([getGuide(), send("getQueue"), send("getTracker")]);
  if (current.tabId !== tabId || filling) return;
  const tip = panelTip({
    guide,
    onJobPage: !!current.info,
    hasFill,
    queueRun: q.running && q.tabId === tabId,
    // Used OpenApply before the walkthrough existed and never opened the dashboard since.
    experienced: !guide.tour && tracker.length > 0,
    appliedCount: tracker.filter((a) => APPLIED_STAGES.has(a.status)).length,
  });
  // A first fill happened: the "click Autofill" tip has done its job.
  if (hasFill && !guide.dismissed?.["panel-fill"]) updateGuide((g) => void (g.dismissed = { ...g.dismissed, "panel-fill": Date.now() })).catch(() => {});
  tipShown = tip ? { id: tip.id, hasFill } : null;
  $("guide-tip").hidden = !tip;
  if (!tip) return;
  $("guide-title").textContent = tip.title;
  $("guide-body").textContent = tip.body;
  $("guide-legend").hidden = tip.id !== "panel-colors";
}
const dismissTip = () => {
  if (!tipShown) return;
  const { id } = tipShown;
  $("guide-tip").hidden = true;
  tipShown = null;
  updateGuide((g) => void (g.dismissed = { ...g.dismissed, [id]: Date.now() })).catch(() => {});
};
$("guide-ok").onclick = dismissTip;
$("guide-close").onclick = dismissTip;

// ---------- Live updates ----------
chrome.runtime.onMessage.addListener((msg, sender) => {
  // What the page is doing (filling progress, problems, "submitted"), for the tab this panel shows.
  if (msg.type === "oa:progress" && sender.tab?.id === current.tabId) {
    if (!$("stay-notice").hidden) $("stay-text").textContent = msg.text;
    else setStatus(msg.text, msg.kind);
  }
  if (msg.type === "queueChanged") renderQueue();
  if (msg.type === "trackerChanged" && $("tab-tracker").classList.contains("active")) renderTracker();
  // A fill this panel didn't start finished on its page (Apply from the dashboard, the shortcut).
  if (msg.type === "fillDone" && msg.tabId === current.tabId && !filling) refresh();
  // The page moved to another step without loading (Workday's Save and Continue). A fill this panel
  // started draws its own result, so only redraw when it isn't running one.
  if (msg.type === "oa:stepChanged" && sender.tab?.id === current.tabId && !filling) refresh();
});
if (!ownTabId) chrome.tabs.onActivated.addListener(() => refresh());
chrome.tabs.onUpdated.addListener((tabId, info) => {
  if (tabId === current.tabId && info.status === "complete") setTimeout(refresh, 600);
});
// The tailored resume and cover letter redraw when they change elsewhere (the editor's window).
let artTimer = null;
chrome.storage.onChanged.addListener((changes) => {
  if (current.url && Object.keys(changes).some((k) => k.startsWith("job:") || k === "profile" || k === "profiles")) {
    clearTimeout(artTimer);
    artTimer = setTimeout(() => loadArtifacts().catch(() => {}), 400);
  }
  if (changes.settings || changes.profile || changes.profiles || changes.documents) checkSetup();
  // Profiles added, renamed, or deleted: the switcher and Autopilot's tags.
  if (changes.profiles) {
    renderQueue();
    if (current.info) {
      current.profile = null; // a deleted or renamed profile: read the job's again
      drawProfilePick().catch(() => {});
    }
  }
  // A tip dismissed or replayed elsewhere (another panel, the dashboard's Replay).
  if (changes.guide && current.info && !filling) renderTip(!!tipShown?.hasFill || !$("checklist").hidden).catch(() => {});
});

checkSetup();
refresh();
renderQueue();
