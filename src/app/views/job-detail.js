// Full job view shared by Matches and Jobs (same layout as a posting page):
// header + chips, About the Job (Summary / Full posting), and a sidebar with
// Requirements at a glance, Skills (with resume match and tailoring), and AI tools.

import { h, icon, companyLogo, timeAgo, locationLabel, send, toast, busy, menu, downloadBase64, setChildren } from "../ui.js";
import { store, multiProfile, profileName, bestFitId, degreeLevel } from "../app.js";
import { localNote } from "../local-ai-ui.js";
import { jobKey, updateHiddenJobs, getProfile } from "../../lib/storage.js";
import { fetchJobDetails, experienceLevel, sponsorshipFromText, degreeRequirement, DEGREE_NAMES } from "../../lib/jobs.js";
import { keywordMatch, candidateSkills } from "../../lib/keywords.js";
import { quickFit } from "../../lib/fit.js";
import { fitInputs } from "../../lib/profiles.js";
import { APPLIED_STAGES } from "../../lib/tracker.js";
import { openLetterDialog } from "../letter-form.js";
import { templateOf } from "../../lib/letter-templates.js";
import { openEditor } from "../editor/editor.js";

const entryFor = (url) => store.tracker.find((a) => jobKey(a.url) === jobKey(url));

// ---------- HTML cleanup ----------
const ALLOWED = new Set(["P", "UL", "OL", "LI", "H1", "H2", "H3", "H4", "H5", "H6", "STRONG", "B", "EM", "I", "BR", "A", "SPAN", "DIV", "U"]);
// Dropped with everything inside (the rest of the unknown tags keep their text). Compared upper-cased:
// an <svg> or <math> in an HTML page has a lowercase tagName.
const DROPPED = new Set(["SCRIPT", "STYLE", "IFRAME", "OBJECT", "EMBED", "SVG", "MATH", "IMG", "FORM", "NOSCRIPT", "TEMPLATE", "BUTTON", "SELECT", "TEXTAREA", "INPUT", "CANVAS", "VIDEO", "AUDIO"]);

// Third-party HTML: rebuild it with an allowlist of tags and only http(s) links.
function sanitize(html) {
  const src = new DOMParser().parseFromString(html || "", "text/html").body;
  const walk = (node, out) => {
    for (const c of node.childNodes) {
      if (c.nodeType === 3) out.append(c.textContent);
      else if (c.nodeType === 1) {
        const name = c.tagName.toUpperCase();
        if (!ALLOWED.has(name)) {
          if (!DROPPED.has(name)) walk(c, out);
          continue;
        }
        const tag = /^H[1-2]$/.test(name) ? "h3" : /^H[3-6]$/.test(name) ? "h4" : name.toLowerCase();
        const el = document.createElement(tag);
        if (tag === "a") {
          const href = c.getAttribute("href") || "";
          if (/^https?:/i.test(href)) Object.assign(el, { href, target: "_blank", rel: "noopener noreferrer" });
        }
        walk(c, el);
        out.append(el);
      }
    }
  };
  const root = document.createElement("div");
  walk(src, root);
  return root;
}

const HEAD_RE = /requirement|qualification|what you('|’)ll need|you have|about you|who you are|looking for|skills|responsibilit|what you('|’)ll do|you will|the role|day to day|nice to have|preferred|bonus|pay|compensation|salary|benefit/i;
const ORDER = [/requirement|qualification|need|you have|about you|who you are|looking for|skills/i, /responsibilit|you('|’)ll do|you will|the role|day to day/i, /nice|preferred|bonus/i, /pay|compensation|salary|benefit/i];

// Plain text with line breaks between blocks, so "PyTorch</li><li>Familiarity" doesn't merge into one word.
function textOf(root) {
  const c = root.cloneNode(true);
  c.querySelectorAll("p, li, h3, h4, div, br, ul, ol").forEach((el) => el.append("\n"));
  return c.textContent.replace(/\n{3,}/g, "\n\n").trim();
}

// Pull the bullet lists under recognizable headings, requirements first.
function summarize(root) {
  const sections = [];
  let heading = "";
  const blocks = root.querySelectorAll("h3, h4, p, ul, ol, div > strong, div > b");
  for (const el of blocks) {
    const text = el.textContent.trim();
    if (/^(H3|H4|STRONG|B)$/.test(el.tagName) || (el.tagName === "P" && text.length < 90 && (el.querySelector("strong, b")?.textContent.trim() === text || /:$/.test(text)))) {
      if (text) heading = text.replace(/:$/, "");
    } else if (el.tagName === "UL" || el.tagName === "OL") {
      if (el.parentElement?.closest("ul, ol")) continue;
      const items = [...el.children].map((li) => li.textContent.trim()).filter(Boolean);
      if (items.length) sections.push({ heading, items });
    }
  }
  const picked = sections.filter((s) => HEAD_RE.test(s.heading));
  const list = (picked.length ? picked : sections).slice(0, 5);
  const rank = (s) => {
    const i = ORDER.findIndex((re) => re.test(s.heading));
    return i < 0 ? ORDER.length : i;
  };
  return list.sort((a, b) => rank(a) - rank(b));
}

function chip(ic, text) {
  return text ? h("span", { class: "chip-lg" }, ic && icon(ic, "sm"), text) : null;
}

// ---------- Main ----------
// "People to reach": the people you're writing to about this job (the Outreach tab), or a button to
// find some. Finding people saves the job to the tracker, since contacts live on its entry.
function outreachMini(job) {
  const people = entryFor(job.url)?.contacts || [];
  const link = (c) => `#outreach/${encodeURIComponent(jobKey(job.url))}/${c.id}`;
  const find = h("button", { class: "btn" }, icon("outreach", "sm"), people.length ? "Find more people" : "Find people");
  find.onclick = () =>
    busy(find, "Finding people…", async () => {
      const app = await send("outreachFind", { url: job.url, job: { title: job.title, company: job.company } });
      const fresh = (app?.contacts || [])[people.length];
      if (!fresh) return toast("No new people found for this job. You can add someone you know in Outreach.");
      location.hash = link(fresh);
    });
  const emailed = people.filter((c) => c.status !== "Found").length;
  return h("section", { class: "out-mini" },
    h("div", { class: "out-mini-head" },
      h("h2", {}, "People to reach"),
      h("span", { class: "muted small" }, people.length ? `${people.length} found · ${emailed} emailed` : "A recruiter, the likely hiring manager, someone on the team, and alumni of your school")
    ),
    people.length
      ? h("ul", { class: "people-list" }, people.slice(0, 5).map((c) => h("li", {}, h("strong", {}, c.name), c.title ? h("span", { class: "muted" }, ` · ${c.title}`) : null, h("span", { class: "people-status" }, c.status))))
      : null,
    h("div", { class: "out-mini-actions" }, find, people.length ? h("a", { class: "btn", href: link(people[0]) }, "Write in Outreach") : null)
  );
}

// A role the company posted several times (groupOpenings in jobs.js): pick which posting to see,
// save, or apply to. Each one is labeled by its requisition id when the link has one.
function openingsPicker(job, show) {
  const list = job.openings;
  if (!list?.length || list.length < 2) return null;
  const reqId = (url) => (String(url).split(/[?#]/)[0].match(/[_/]((?:R|REQ|JR)[-_]?\d[\w-]*)\/?$/i) || [])[1] || "";
  const select = h("select", { class: "openings-select", "aria-label": "Which opening" },
    list.map((j, i) => h("option", { value: String(i), selected: j.id === job.id }, [reqId(j.url) || `Opening ${i + 1}`, j.posted ? `posted ${timeAgo(j.posted)}` : ""].filter(Boolean).join(" · ")))
  );
  select.onchange = () => show({ ...list[Number(select.value)], openings: list });
  return h("div", { class: "openings-row" }, h("span", { class: "muted" }, `${list.length} openings for this role, each its own application:`), select);
}

export function renderJobDetail(job, { onHide } = {}) {
  const entry = entryFor(job.url);
  const applied = entry && APPLIED_STAGES.has(entry.status) && entry.status !== "Rejected";
  const saved = !!entry;

  const bookmarkBtn = h("button", { class: "icon-btn lg " + (saved ? "on" : ""), title: saved ? "Saved to tracker" : "Save job", "aria-pressed": String(saved) }, icon("bookmark"));
  bookmarkBtn.onclick = async () => {
    const e = entryFor(job.url);
    if (e && e.status !== "Saved") return toast(`Already in your tracker as ${e.status}.`);
    if (e) {
      await send("untrack", { url: job.url });
      bookmarkBtn.classList.remove("on");
      bookmarkBtn.setAttribute("aria-pressed", "false");
      toast("Removed from saved jobs.");
    } else {
      await send("track", { app: trackPayload(job, "Saved") });
      bookmarkBtn.classList.add("on");
      bookmarkBtn.setAttribute("aria-pressed", "true");
      toast("Saved to your tracker.");
    }
  };

  const moreBtn = h("button", { class: "icon-btn lg", title: "More", "aria-label": "More actions" }, icon("more"));
  moreBtn.onclick = () =>
    menu(moreBtn, [
      { label: "Add to Autopilot", onClick: () => addToAutopilot(job) },
      { label: "Open posting", onClick: () => window.open(job.url, "_blank", "noopener") },
      { label: "Copy link", onClick: () => navigator.clipboard.writeText(job.url).then(() => toast("Link copied.")) },
      {
        label: "Not interested",
        danger: true,
        onClick: async () => {
          // A role posted several times is hidden whole: every opening, not just the one showing.
          const ids = (job.openings || [job]).map((j) => j.id);
          store.hidden = await updateHiddenJobs((hidden) => [...new Set([...hidden, ...ids])]);
          toast(ids.length > 1 ? `Hidden, with its ${ids.length} openings. You won't see this job again.` : "Hidden. You won't see this job again.");
          onHide?.();
        },
      },
    ]);

  const applyBtn = applied
    ? h("button", { class: "btn applied" }, icon("check", "sm"), "Applied")
    : h("button", { class: "btn primary lg" }, "Apply");
  applyBtn.onclick = () => (applied ? openPosting(job) : apply(job));

  const metaBits = [job.category, job.posted && `Posted ${timeAgo(job.posted)}`, job.source === "followed" ? "Company you follow" : job.via ? `via ${job.via}` : "Community list"].filter(Boolean);
  const salaryChip = h("span", { class: "chip-slot" });
  const chips = h("div", { class: "chips-row" },
    chip(null, [job.type, ...(job.terms || [])].filter(Boolean).join(" · ")),
    chip("pin", locationLabel(job.locations)),
    salaryChip,
    job.remote || /remote/i.test(job.locations.join(" ")) ? chip("building", "Remote") : null
  );

  const about = h("div", { class: "about-body" }, h("div", { class: "skeleton" }), h("div", { class: "skeleton short" }), h("div", { class: "skeleton" }));
  const seg = segmented(["Summary", "Full posting"], 0, (i) => showAbout(i));
  let summaryNode = null;
  let fullNode = null;
  const showAbout = (i) => {
    const node = i === 0 ? summaryNode : fullNode;
    if (node) about.replaceChildren(node);
  };

  const side = h("aside", { class: "job-side" }, h("div", { class: "skeleton" }), h("div", { class: "skeleton short" }));

  const el = h("article", { class: "job-detail" },
    h("div", { class: "jd-head" },
      companyLogo(job.company, "lg", { url: job.url }),
      h("div", { class: "jd-co" }, h("div", { class: "jd-company" }, job.company), h("div", { class: "jd-sub" }, locationLabel(job.locations) || "Location not listed")),
      h("div", { class: "jd-actions" }, moreBtn, bookmarkBtn, applyBtn)
    ),
    h("h1", { class: "jd-title" }, job.title),
    h("div", { class: "jd-meta" }, metaBits.join(" · ")),
    openingsPicker(job, (other) => el.replaceWith(renderJobDetail(other, { onHide }))),
    chips,
    h("hr"),
    h("div", { class: "jd-cols" },
      h("div", { class: "jd-main" },
        h("div", { class: "promo-card" },
          h("div", { class: "promo-ic" }, icon("autopilot")),
          h("div", {}, h("strong", {}, "Let Autopilot fill this one"), h("div", { class: "muted" }, "Queue it and OpenApply opens it, tailors your resume, and fills the form for your review.")),
          h("button", { class: "btn", onclick: () => addToAutopilot(job) }, "Add to Autopilot")
        ),
        outreachMini(job),
        h("div", { class: "about-head" }, h("h2", {}, "About the job"), seg),
        about
      ),
      side
    )
  );

  // Load description, then fill About and the sidebar. el.ready resolves once that's done, so a
  // view can show the job all at once instead of piece by piece (Matches does).
  el.ready = (async () => {
    let details = null;
    let text = "";
    let html = "";
    try {
      details = await fetchJobDetails(job);
    } catch {}
    if (details?.html) html = details.html;
    else {
      const saved = await send("getJob", { url: job.url }).catch(() => null);
      if (saved?.description) html = saved.description.split(/\n{2,}/).map((p) => `<p>${escapeHtml(p)}</p>`).join("");
    }
    if (details?.salary) salaryChip.replaceWith(chip("dollar", details.salary));
    if (html) {
      fullNode = sanitize(html);
      fullNode.className = "posting";
      text = textOf(fullNode);
      const secs = summarize(fullNode);
      summaryNode = secs.length
        ? h("div", { class: "summary" }, secs.map((s) => [s.heading && h("h3", {}, s.heading), h("ul", {}, s.items.slice(0, 10).map((i) => h("li", {}, i)))]))
        : fullNode.cloneNode(true);
      showAbout(0);
      // Remember the description so tailoring and autofill can use it later.
      // Posted date and pay too, so the side panel's job card can show them on the application page.
      send("saveJob", { url: job.url, job: { ...fitInputs(job), title: job.title, company: job.company, location: job.locations[0] || "", description: text.slice(0, 20000), posted: job.posted || 0, salary: details?.salary || job.salary || "" } }).catch(() => {});
    } else {
      about.replaceChildren(
        h("div", { class: "empty-inline" },
          h("p", {}, "This site doesn't share its description publicly. Open the posting to read it."),
          h("button", { class: "btn", onclick: () => openPosting(job) }, "Open posting")
        )
      );
      seg.hidden = true;
    }
    await drawSide(side, job, text);
  })().catch(() => {});

  return el;
}

// The sidebar, read with the job's profile. With one profile that's the profile, as always. With 2+
// it's the job's own choice (saved on the job), else its best fit, and "Profile: <name>" changes it
// (setJobProfile: tailoring, letters, autofill, and the fit score then use it too).
async function drawSide(side, job, text) {
  if (!multiProfile()) return side.replaceChildren(...sidebar(job, text));
  const artifacts = send("getArtifacts", { url: job.url });
  artifacts.catch(() => {});
  const art = await artifacts.catch(() => ({}));
  const known = (id) => store.profiles.list.some((p) => p.id === id);
  const id = known(art?.profileId) ? art.profileId : bestFitId(job);
  const profile = await getProfile({ profileId: id }).catch(() => store.profile);
  side.replaceChildren(profilePicker(side, job, text, profile.profileId || id), ...sidebar(job, text, { profile, artifacts }));
}

function profilePicker(side, job, text, id) {
  const name = profileName(id) || "Best fit";
  // The label names the profile, so a screen reader hears which one is picked.
  const btn = h("button", { class: "sort-btn", "aria-label": `Profile for this job: ${name}` }, `Profile: ${name}`, icon("down", "sm"));
  btn.onclick = () =>
    menu(btn, store.profiles.list.map((p) => ({
      label: p.name,
      onClick: async () => {
        if (p.id === id) return;
        try {
          await send("setJobProfile", { url: job.url, profileId: p.id });
          await drawSide(side, job, text);
        } catch (e) {
          toast(e.message, "err");
        }
      },
    })));
  return h("div", { class: "profile-pick" }, btn);
}

function sidebar(job, text, { profile = store.profile, artifacts = null } = {}) {
  // One request for this job's saved resume, letter, and fit score, shared by the parts below.
  if (!artifacts) {
    artifacts = send("getArtifacts", { url: job.url });
    artifacts.catch(() => {});
  }
  const out = [fitSection(job, text, artifacts, profile)].filter(Boolean);

  // Requirements at a Glance
  const level = experienceLevel(job);
  const wantType = profile.preferences?.jobTypes || [];
  const levelOk = !wantType.length || wantType.includes(job.type);
  // The same reading as the fit score and the Matches filter: required, preferred, equivalent.
  const deg = degreeRequirement(job, text);
  const myDegree = degreeLevel(); // the whole history's, not this profile's schools
  const degText = deg.min != null
    ? DEGREE_NAMES[deg.min] + (deg.equivalent ? " or equivalent experience" : "") + (deg.preferred > deg.min ? ` (${DEGREE_NAMES[deg.preferred]} preferred)` : "")
    : deg.preferred != null ? `${DEGREE_NAMES[deg.preferred]} preferred` : "";
  const degOk = deg.min == null || myDegree == null ? null : deg.equivalent || deg.min <= myDegree;
  const sponsor = job.sponsorship || sponsorshipFromText(text);
  out.push(
    h("section", { class: "side-sec" },
      h("h2", {}, "Requirements at a glance"),
      glance("Experience level", level, levelOk),
      degText ? glance("Education", degText, degOk) : null,
      glance("Work authorization", sponsor || "Not stated in the posting", sponsor && profile.needsSponsorship === "Yes" ? /offers/i.test(sponsor) : null)
    )
  );

  if (!text) {
    out.push(h("section", { class: "side-sec" }, h("h2", {}, "Skills"), h("p", { class: "muted" }, "Keyword matching needs the job description. Open the posting once with the OpenApply side panel and it'll be saved here.")));
    return out;
  }

  // Skills: every keyword from the posting once, yours highlighted first, then the match count and tailoring.
  const have = new Set([...candidateSkills(profile)].map((s) => s.toLowerCase()));
  const km = keywordMatch(text, profile);
  const skills = km.skills
    .map((s) => ({ name: s.name, have: s.have || have.has(s.name.toLowerCase()) }))
    .sort((a, b) => b.have - a.have);
  const tailorBox = h("div", { class: "tailor-out" });
  const tailorBtn = h("button", { class: "btn primary block" }, "Tailor my resume");
  tailorBtn.onclick = () =>
    busy(tailorBtn, "Tailoring…", async () => {
      const art = await send("tailor", { url: job.url, job: { ...fitInputs(job), title: job.title, company: job.company, description: text.slice(0, 20000) } });
      showTailored(tailorBox, art, job);
      toast("Tailored resume saved. It'll be uploaded when you autofill this job.");
    });
  out.push(
    h("section", { class: "side-sec" },
      h("h2", {}, "Skills"),
      skills.length
        ? [h("p", { class: "muted" }, "Highlighted ones are on your resume"), h("div", { class: "chips-wrap" }, skills.map((s) => skillChip(s.name, s.have)))]
        : null,
      h("div", { class: "kw-box" },
        h("div", { class: "kw-line" },
          icon("target", "kw-ic"),
          km.total
            ? h("p", {}, h("strong", {}, `${km.found} out of ${km.total}`), " keywords found on your resume", km.found < km.total ? ". Tailor it to add the ones you really have." : ". Nice match.")
            : h("p", {}, "No common skill keywords found in this posting.")
        ),
        tailorBtn,
        tailorBox
      )
    )
  );
  artifacts.then((art) => art.tailoredText && showTailored(tailorBox, art, job)).catch(() => {});

  // AI tools
  // The letter is saved for this job (Documents, and autofill uploads it), not downloaded: the
  // "ready" line offers a preview and a download instead.
  // The button opens the cover letter pop-up (template, look and tone, what to say); Write sends them.
  const coverBox = h("div", { class: "tailor-out" });
  const coverBtn = h("button", { class: "btn block", "aria-haspopup": "dialog" }, icon("documents", "sm"), "Write a cover letter");
  // The job's profile (the one the letter is written with) gives the defaults.
  coverBtn.onclick = async () => {
    const profile = await send("getProfile", { url: job.url }).catch(() => store.profile);
    openLetterDialog({
      profile,
      saved: profile?.letter ?? store.settings?.letter,
      onWrite: async (options) => {
        const art = await send("coverLetter", { url: job.url, job: { ...fitInputs(job), title: job.title, company: job.company, description: text.slice(0, 20000) }, options });
        showCover(coverBox, art, job);
        toast("Cover letter saved. It'll be uploaded when you autofill this job.");
      },
    });
  };
  out.push(h("section", { class: "side-sec" }, h("h2", {}, "AI tools"), h("div", { class: "stack" }, coverBtn, coverBox)));
  artifacts.then((art) => art.coverLetterPdf && showCover(coverBox, art, job)).catch(() => {});
  return out;
}

function showCover(box, art, job) {
  setChildren(box,
    h("div", { class: "tailored-ready" },
      icon("checkCircle", "ok"),
      h("span", {}, "Cover letter ready", art.coverLetterTemplate ? h("span", { class: "muted" }, ` · ${templateOf(art.coverLetterTemplate).name}`) : null),
      h("button", { class: "link", onclick: () => editOnPage(box, job, "letter") }, "Edit"),
      h("a", { class: "link", href: "#documents/cover" }, "View"),
      h("button", { class: "link", onclick: () => downloadBase64(art.coverLetterPdf, `Cover_Letter_${(job.company || "job").replace(/\W+/g, "_")}.pdf`) }, "Download")
    ),
    art.coverLetterMadeBy === "chrome" ? localNote() : null
  );
}

function glance(label, value, ok) {
  return h("div", { class: "glance" },
    h("div", { class: "glance-label" }, label),
    h("div", { class: "glance-val" }, value, ok === true ? icon("checkCircle", "ok") : ok === false ? icon("x", "warn") : null)
  );
}

function skillChip(name, have) {
  return h("span", { class: "chip-sk " + (have ? "have" : "") }, have ? icon("checkCircle", "sm") : null, name);
}

// The editor on this job's tailored resume or cover letter; the line is drawn again after.
async function editOnPage(box, job, kind) {
  await openEditor({ kind, url: job.url }).catch((e) => toast(e.message, "err"));
  const art = await send("getArtifacts", { url: job.url }).catch(() => null);
  if (art) (kind === "tailored" ? showTailored : showCover)(box, art, job);
}

function showTailored(box, art, job) {
  setChildren(box,
    h("div", { class: "tailored-ready" },
      icon("checkCircle", "ok"),
      h("span", {}, "Tailored resume ready"),
      h("button", { class: "link", onclick: () => editOnPage(box, job, "tailored") }, "Edit"),
      h("button", { class: "link", onclick: () => downloadBase64(art.tailoredPdf, `Resume_${(job.company || "job").replace(/\W+/g, "_")}.pdf`) }, "Download")
    ),
    art.tailoredMadeBy === "chrome" ? localNote() : null,
    art.tailoredNotes ? h("p", { class: "muted small pre" }, art.tailoredNotes) : null
  );
}

// Fit score: the instant local estimate shows right away, then the AI score (if on) replaces it.
// The AI call waits for a short dwell so flicking through Matches doesn't spend a call per job.
const FIT_DWELL_MS = 900;

function fitSection(job, text, artifacts = send("getArtifacts", { url: job.url }), profile = store.profile) {
  const s = store.settings;
  const box = h("div", { class: "fit-box", "aria-live": "polite" });
  const sec = h("section", { class: "side-sec" }, h("h2", {}, "Your fit"), box);
  const quick = quickFit(job, text, profile, { degreeLevel: degreeLevel() });
  const aiOn = !!(s.autoFitScore && s.keys[s.provider] && text && profile.resumeText);

  // With the AI score on, show "Loading" until it arrives instead of the quick estimate first:
  // a number that changes a second later reads as unreliable. The estimate is the fallback.
  if (aiOn) box.replaceChildren(h("div", { class: "fit" }, h("div", { class: "ring pending" }, h("span", {}, "")), h("div", { class: "muted small" }, "Loading your fit score…")));
  else if (quick) showFit(box, quick);
  else if (!profile.resumeText) box.replaceChildren(h("p", { class: "muted" }, "Upload your resume to see how well you fit. ", h("a", { class: "link", href: "#documents" }, "Upload")));
  else return null;
  if (!aiOn) return sec;

  const run = () =>
    send("matchScore", { url: job.url, job: { ...fitInputs(job), title: job.title, company: job.company, description: text.slice(0, 20000) } })
      .then((m) => box.isConnected && showFit(box, m))
      .catch((e) => {
        if (!box.isConnected) return;
        if (quick) showFit(box, quick, { note: "AI score unavailable right now" });
        else box.replaceChildren(h("p", { class: "muted small" }, e.message));
      });
  // A saved AI score shows immediately; otherwise wait out the dwell, then score.
  artifacts
    .then((art) => {
      if (art.match?.score != null && box.isConnected) {
        showFit(box, art.match);
        run(); // cache hit in the background; rescored only if the resume changed
      } else setTimeout(() => box.isConnected && run(), FIT_DWELL_MS);
    })
    .catch(() => setTimeout(() => box.isConnected && run(), FIT_DWELL_MS));
  return sec;
}

// An existing ring stays in the DOM and only its --p changes, so it sweeps from the old score
// to the new one instead of refilling from zero.
function showFit(box, m, { note = "" } = {}) {
  const score = Number(m.score);
  const ok = Number.isFinite(score);
  const cls = !ok ? "" : score >= 75 ? "" : score >= 50 ? "mid" : "low";
  const label = m.source === "quick" ? "Quick estimate from your resume" : m.madeBy === "chrome" ? "Fit score from Chrome's built-in AI (less accurate)" : "AI fit score out of 100";
  const info = h("div", {},
    h("strong", {}, { apply: "Good fit, apply", stretch: "Stretch", skip: "Probably skip" }[m.verdict] || "Fit score"),
    h("div", { class: "muted small" }, label),
    note ? h("div", { class: "muted small" }, note) : null
  );
  const lists = [
    m.strengths?.length ? h("ul", { class: "fit-list" }, m.strengths.map((s) => h("li", {}, s))) : null,
    m.gaps?.length ? h("ul", { class: "fit-list gaps" }, m.gaps.map((s) => h("li", {}, s))) : null,
  ].filter(Boolean);
  const ring = box.querySelector(".ring:not(.pending)");
  if (ring) {
    ring.className = "ring " + cls;
    ring.style.setProperty("--p", ok ? score : 0);
    ring.firstChild.textContent = ok ? score : "?";
    ring.nextElementSibling.replaceWith(info);
    box.querySelectorAll(":scope > ul").forEach((n) => n.remove());
    box.append(...lists);
    return;
  }
  box.replaceChildren(
    h("div", { class: "fit" }, h("div", { class: "ring " + cls, style: { "--p": ok ? score : 0 } }, h("span", {}, ok ? score : "?")), info),
    ...lists
  );
}

// Segmented control with a thumb that slides to the chosen option. `from` lets a view that
// re-renders on change start the thumb where it was, so the slide still shows.
export function segmented(labels, active, onChange, { from = active } = {}) {
  const thumb = h("span", { class: "seg-thumb", "aria-hidden": "true" });
  const wrap = h("div", { class: "segmented", role: "tablist" }, thumb);
  const buttons = labels.map((l, i) => {
    const b = h("button", { role: "tab", class: i === active ? "on" : "", "aria-selected": String(i === active) }, l);
    b.onclick = () => {
      if (i === active) return;
      active = i;
      buttons.forEach((x, j) => (x.classList.toggle("on", j === i), x.setAttribute("aria-selected", String(j === i))));
      place(i);
      onChange(i);
    };
    return b;
  });
  wrap.append(...buttons);
  // Thumb position is read from the live layout, so an interrupted slide retargets from wherever it is.
  const place = (i) => {
    const b = buttons[i];
    wrap.style.setProperty("--x", `${b.offsetLeft}px`);
    wrap.style.setProperty("--w", `${b.offsetWidth}px`);
  };
  let laidOut = false;
  new ResizeObserver(() => {
    if (!wrap.isConnected || !buttons[active].offsetWidth) return;
    if (laidOut) {
      wrap.classList.add("seg-still"); // resize: snap, don't animate
      place(active);
      requestAnimationFrame(() => wrap.classList.remove("seg-still"));
      return;
    }
    laidOut = true;
    wrap.classList.add("seg-still");
    place(from);
    wrap.classList.add("seg-ready");
    requestAnimationFrame(() => requestAnimationFrame(() => {
      wrap.classList.remove("seg-still");
      place(active);
    }));
  }).observe(wrap);
  return wrap;
}

export function trackPayload(job, status) {
  return { url: job.url, title: job.title, company: job.company, location: job.locations?.[0] || "", status };
}

export async function addToAutopilot(job) {
  const res = await send("queueSet", { items: [{ url: job.url, title: job.title, company: job.company }] });
  toast(res.alreadyApplied ? "You already applied to this job." : "Added to Autopilot.", res.alreadyApplied ? "err" : undefined);
}

// Apply: opens the job in a new tab with its side panel, goes to the application form, and fills
// it (stopping at Submit). Chrome only opens the panel during the click, so nothing is awaited
// before it: the tab starts blank, its panel opens in the create callback, then the background marks
// the tab for autofill and sends it to the job.
export function apply(job) {
  send("saveJob", { url: job.url, job: { ...fitInputs(job), title: job.title, company: job.company, location: job.locations?.[0] || "", posted: job.posted || 0, salary: job.salary || "" } }).catch(() => {});
  chrome.tabs.create({ url: "about:blank" }, (tab) => {
    // Same per-tab panel the background sets up on new tabs; set here too in case that hasn't run yet.
    chrome.sidePanel.setOptions({ tabId: tab.id, path: `src/sidepanel/sidepanel.html?tabId=${tab.id}`, enabled: true }).catch(() => {});
    chrome.sidePanel.open({ tabId: tab.id }).catch(() => {});
    send("applyTab", { tabId: tab.id, url: job.url }).catch((e) => {
      toast(e.message, "err");
      chrome.tabs.update(tab.id, { url: job.url });
    });
  });
}

// Just the posting, no autofill (a job already applied to, "Open posting").
export function openPosting(job) {
  chrome.tabs.create({ url: job.url });
}

function escapeHtml(s) {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
}
