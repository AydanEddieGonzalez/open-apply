import { quickFit } from "../lib/fit.js";
import { typeFromTitle } from "../lib/jobs.js";
import { attachLogo } from "../lib/logos.js";
import { trackerCsv } from "../lib/csv.js";

const $ = (id) => document.getElementById(id);
const send = (type, payload = {}) =>
  chrome.runtime.sendMessage({ type, ...payload }).then((res) => {
    if (!res?.ok) throw new Error(res?.error || "Unknown error");
    return res.data;
  });

let current = { tabId: null, url: null, info: null };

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

document.querySelectorAll("nav button").forEach((b) =>
  b.addEventListener("click", () => {
    if (b.classList.contains("active")) return;
    document.querySelectorAll("nav button").forEach((x) => x.classList.toggle("active", x === b));
    placeThumb();
    document.querySelectorAll(".tab").forEach((t) => t.classList.toggle("active", t.id === "tab-" + b.dataset.tab));
    if (b.dataset.tab === "tracker") renderTracker();
    if (b.dataset.tab === "queue") renderQueue();
  })
);
const openApp = (route = "home") => chrome.tabs.create({ url: chrome.runtime.getURL(`src/app/app.html#${route}`) });
$("open-settings").onclick = () => openApp("profile/settings");
$("open-app").onclick = () => openApp("home");

function setStatus(text, kind = "") {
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

// Fill result: one bar split into from-profile / AI / needs-you, matching the outlines on the page.
function renderTally(s) {
  const el = $("fill-result");
  const f = s.filled || 0;
  const a = s.ai || 0;
  const m = s.missing?.length || 0;
  el.hidden = !(f + a + m);
  if (el.hidden) return;
  el.innerHTML = `<div class="tally-bar"></div><div class="tally-legend"></div><div class="tally-next"></div>`;
  const bar = el.querySelector(".tally-bar");
  const legend = el.querySelector(".tally-legend");
  for (const [cls, n, label] of [["f", f, "from profile"], ["a", a, "by AI"], ["m", m, "need you"]]) {
    if (n) {
      const i = document.createElement("i");
      i.className = cls;
      i.style.flex = String(n);
      bar.appendChild(i);
    }
    const span = document.createElement("span");
    span.className = cls;
    const b = document.createElement("b");
    b.textContent = n;
    span.append(b, label);
    legend.appendChild(span);
  }
  el.querySelector(".tally-next").textContent = m
    ? "Fill the amber fields on the page, then submit."
    : "Everything is filled. Review it, then submit.";
}

// ---------- Setup check ----------
async function checkSetup() {
  const [settings, profile] = await Promise.all([send("getSettings"), send("getProfile")]);
  const problems = [];
  if (!settings.keys[settings.provider]) problems.push(`Add your ${settings.provider} API key`);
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
    b.onclick = () => openApp(!settings.keys[settings.provider] ? "profile/settings" : !profile.resumeText ? "documents" : "profile");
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

async function refresh() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab) return;
  current = { tabId: tab.id, url: tab.url, info: null };
  $("site").textContent = "Checking this page…";
  $("job-title").textContent = "";
  $("job-company").textContent = "";
  paintAvatar($("job-avatar"), "");
  $("fill-result").hidden = true;
  $("unsupported").hidden = true;
  $("actions").hidden = true;
  $("match").hidden = true;
  setStatus("");

  if (!/^https?:/.test(tab.url || "")) {
    $("site").textContent = "Open a job posting to get started.";
    return;
  }
  let info = null;
  try {
    info = await chrome.tabs.sendMessage(tab.id, { type: "oa:detect" });
  } catch {}
  // A supported page with no live content script: it was open before the extension was installed,
  // updated, or reloaded. Inject (we already have permission there) instead of asking for more.
  if (!info && isSupportedUrl(tab.url)) {
    try {
      await send("injectInto", { tabId: tab.id });
      await new Promise((r) => setTimeout(r, 300));
      info = await chrome.tabs.sendMessage(tab.id, { type: "oa:detect" });
    } catch {}
  }
  if (!info) {
    $("site").textContent = new URL(tab.url).host;
    $("unsupported").hidden = false;
    return;
  }
  current.info = info;
  current.url = info.url || tab.url;
  const labels = { greenhouse: "Greenhouse", lever: "Lever", ashby: "Ashby", workday: "Workday (beta)", generic: "Generic site" };
  const site = labels[info.adapter] || info.adapter;
  $("site").textContent = info.isApplicationPage ? `${site} application, ${info.fieldCount} fields` : `${site} job posting`;
  $("job-title").textContent = info.job?.title || "";
  $("job-company").textContent = info.job?.company || "";
  paintAvatar($("job-avatar"), info.job?.company || info.job?.title, current.url);
  $("actions").hidden = false;
  $("btn-fill").querySelector(".label").textContent = info.isApplicationPage ? "Autofill & stop for review" : "Go to application & autofill";
  autoFit(await loadArtifacts()).catch(() => {});
}

async function loadArtifacts() {
  const art = await send("getArtifacts", { url: current.url });
  if (art.tailoredText) {
    $("tailored").hidden = false;
    $("tailored-text").value = art.tailoredText;
    $("tailored-notes").textContent = art.tailoredNotes || "";
  } else $("tailored").hidden = true;
  if (art.coverLetter) {
    $("cover").hidden = false;
    $("cover-text").value = art.coverLetter;
  } else $("cover").hidden = true;
  if (art.match) renderMatch(art.match);
  return art;
}

// ---------- Fit score (automatic) ----------
// The free local estimate shows at once; the AI score (one call per job, cached) replaces it.
async function autoFit(art) {
  const url = current.url;
  const j = job();
  const [settings, profile] = await Promise.all([send("getSettings"), send("getProfile")]);
  const saved = art.job?.description || "";
  const text = (j.description || "").length >= saved.length ? j.description || "" : saved;
  const quick = quickFit({ title: j.title || "", type: typeFromTitle(j.title || "") }, text, profile);
  const aiOn = !!(settings.autoFitScore && settings.keys[settings.provider] && profile.resumeText && (text || "").length >= 200);
  if (!art.match) {
    if (quick) renderMatch(quick, { refining: aiOn });
    else if (aiOn) renderMatch(null);
  }
  if (!aiOn) return;
  try {
    const m = await send("matchScore", { url, job: j });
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
function renderMatch(m, { refining = false, note = "" } = {}) {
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
    line("verdict", "Scoring your fit…");
    return;
  }
  const score = Number(m.score);
  const known = m.score != null && Number.isFinite(score);
  ring.className = "ring" + (known && score < 50 ? " low" : known && score < 75 ? " mid" : "");
  ring.style.setProperty("--p", known ? Math.max(0, Math.min(100, score)) : 0);
  ring.querySelector("span").textContent = known ? score : "?";
  line("verdict", VERDICTS[m.verdict] || "Fit score");
  line("match-sub", m.source === "quick" ? "Quick estimate from your resume" : "AI fit score out of 100");
  if (refining) {
    const r = line("refining", "");
    r.innerHTML = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3.5 13.8 9l5.7 1.8-5.7 1.9L12 18.5l-1.8-5.8L4.5 10.8 10.2 9z"/></svg>`;
    r.append("Refining with AI…");
  }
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

$("btn-fill").onclick = () =>
  busy($("btn-fill"), "Filling… watch the page", async () => {
    setStatus("");
    $("fill-result").hidden = true;
    const res = await chrome.tabs.sendMessage(current.tabId, { type: "oa:fill" });
    if (!res?.ok) throw new Error(res?.error || "Fill failed");
    if (res.navigating) setStatus("Opening the application form. Click Autofill again once it loads.");
    else renderTally(res.summary || {});
    await loadArtifacts();
  });

$("btn-tailor").onclick = () =>
  busy($("btn-tailor"), "Tailoring…", async () => {
    await send("tailor", { url: current.url, job: job() });
    await loadArtifacts();
    $("tailored").open = true;
    setStatus("Resume tailored. Edit it below if you want. It gets uploaded when you autofill.", "ok");
  });

$("btn-cover").onclick = () =>
  busy($("btn-cover"), "Writing…", async () => {
    await send("coverLetter", { url: current.url, job: job() });
    await loadArtifacts();
    $("cover").open = true;
    setStatus("Cover letter ready.", "ok");
  });

$("btn-track").onclick = () =>
  busy($("btn-track"), "Saving…", async () => {
    await send("track", { app: { url: current.url, title: job().title, company: job().company } });
    setStatus("Saved to tracker.", "ok");
  });

// busy() shows any failure in the status line instead of dropping it silently.
$("save-tailored").onclick = () =>
  busy($("save-tailored"), "Saving…", async () => {
    await send("saveArtifacts", { url: current.url, patch: { tailoredText: $("tailored-text").value } });
    setStatus("Edits saved. The PDF was regenerated.", "ok");
  });
$("dl-tailored").onclick = () =>
  busy($("dl-tailored"), "Preparing…", async () => {
    const art = await send("getArtifacts", { url: current.url });
    if (art.tailoredPdf) download(art.tailoredPdf, `Resume_${slug(job().company)}.pdf`);
  });
$("save-cover").onclick = () =>
  busy($("save-cover"), "Saving…", async () => {
    await send("saveArtifacts", { url: current.url, patch: { coverLetter: $("cover-text").value } });
    setStatus("Edits saved.", "ok");
  });
$("copy-cover").onclick = () =>
  busy($("copy-cover"), "Copying…", async () => {
    await navigator.clipboard.writeText($("cover-text").value);
    setStatus("Copied.", "ok");
  });
$("dl-cover").onclick = () =>
  busy($("dl-cover"), "Preparing…", async () => {
    const art = await send("getArtifacts", { url: current.url });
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
async function renderQueue() {
  const q = await send("getQueue");
  const pending = q.items.filter((i) => i.status === "pending").length;
  $("queue-badge").textContent = pending || "";
  $("queue-start").hidden = q.running;
  $("queue-stop").hidden = !q.running;
  $("queue-skip").hidden = !q.running;
  const ul = $("queue-list");
  ul.innerHTML = "";
  if (!q.items.length) ul.innerHTML = `<li class="empty">No jobs queued. Paste links above to line some up.</li>`;
  q.items.forEach((item, idx) => {
    const li = document.createElement("li");
    const isCurrent = idx === q.currentIndex && q.running;
    if (isCurrent) li.className = "current";
    const body = document.createElement("div");
    body.className = "body";
    const top = document.createElement("div");
    top.className = "top";
    const a = document.createElement("a");
    a.href = item.url;
    a.target = "_blank";
    a.textContent = item.title || item.url;
    const right = document.createElement("span");
    right.className = "row";
    right.style.margin = "0";
    const pill = document.createElement("span");
    pill.className = "pill " + item.status;
    pill.textContent = isCurrent && item.status === "review" ? "waiting for you" : item.status;
    const x = document.createElement("button");
    x.className = "x close";
    x.title = "Remove from queue";
    x.setAttribute("aria-label", "Remove from queue");
    x.textContent = "×";
    x.onclick = async () => {
      await send("queueRemove", { url: item.url });
      renderQueue();
    };
    right.append(pill, x);
    top.append(a, right);
    body.appendChild(top);
    if (item.company) {
      const m = document.createElement("div");
      m.className = "meta";
      m.textContent = item.company;
      body.appendChild(m);
    }
    if (item.error) {
      const m = document.createElement("div");
      m.className = "meta err";
      m.textContent = item.error;
      body.appendChild(m);
    }
    if (item.summary?.missing?.length) {
      const m = document.createElement("div");
      m.className = "meta need";
      m.textContent = `Needs you: ${item.summary.missing.slice(0, 3).join("; ")}`;
      body.appendChild(m);
    }
    li.append(avatar(item.company || item.title || "?", item.company ? item.url : ""), body);
    ul.appendChild(li);
  });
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
$("queue-start").onclick = async () => {
  await send("queueStart");
  renderQueue();
};
$("queue-stop").onclick = async () => {
  await send("queueStop");
  renderQueue();
};
$("queue-skip").onclick = async () => {
  await send("queueNext", { skip: true });
  renderQueue();
};
$("queue-clear").onclick = async () => {
  await send("queueClear");
  renderQueue();
};

// ---------- Tracker ----------
const STATUSES = ["Saved", "In progress", "Applied", "OA / Assessment", "Interviewing", "Offer", "Rejected", "Withdrawn"];

async function renderTracker() {
  const list = await send("getTracker");
  $("tracker-count").textContent = `${list.length} tracked · ${list.filter((a) => a.status === "Applied").length} applied`;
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
    a.textContent = app.title || app.url;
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
    meta.append(co, date, del);
    body.append(top, meta);
    li.append(avatar(app.company || app.title || "?", app.company ? app.url : ""), body);
    ul.appendChild(li);
  }
}

$("tracker-csv").onclick = async () => {
  const list = await send("getTracker");
  const blob = new Blob([trackerCsv(list)], { type: "text/csv" });
  const link = document.createElement("a");
  link.href = URL.createObjectURL(blob);
  link.download = "openapply-tracker.csv";
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 30000);
};

// ---------- Live updates ----------
chrome.runtime.onMessage.addListener((msg) => {
  if (msg.type === "queueChanged") renderQueue();
  if (msg.type === "trackerChanged" && $("tab-tracker").classList.contains("active")) renderTracker();
});
chrome.tabs.onActivated.addListener(() => refresh());
chrome.tabs.onUpdated.addListener((tabId, info) => {
  if (tabId === current.tabId && info.status === "complete") setTimeout(refresh, 600);
});
chrome.storage.onChanged.addListener((changes) => {
  if (changes.settings || changes.profile) checkSetup();
});

checkSetup();
refresh();
renderQueue();
