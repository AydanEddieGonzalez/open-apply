// The dashboard's walkthrough and reminders.
// First run: a welcome, then a tour that goes page by page and points at what to do (a pop-over
// next to an element marked data-tour). Steps move on by themselves once their setup is done.
// After the tour: one small reminder card at a time, bottom corner, never on Home (Home lists them).
// The tour hands off to the side panel, which explains the first application (sidepanel.js).

import { h, icon, modal } from "./ui.js";
import { store, go } from "./app.js";
import { updateGuide } from "../lib/storage.js";
import { TOUR, tourStep, nextTourStepId, isExperienced, reminders, REPLAY_RESET } from "../lib/guide.js";

const ctx = { store, go };
const state = () => ({ ...ctx.store, jobErrors: ctx.store.jobsCache?.errors || [] });
const view = () => (location.hash.slice(1) || "home").split("/")[0];

export async function startGuide() {
  // Decide once: someone who used OpenApply before the walkthrough existed skips it.
  if (!store.guide.tour) {
    const experienced = isExperienced(store);
    store.guide = await updateGuide((g) => {
      if (g.tour) return;
      g.tour = experienced ? "done" : "new";
      if (experienced && store.tracker.some((a) => a.filledAt || a.appliedAt)) {
        for (const id of REPLAY_RESET) g.dismissed = { ...g.dismissed, [id]: Date.now() };
      }
    });
  }
  document.addEventListener("oa:routed", () => sync({ routed: true }));
  document.addEventListener("oa:store", (e) => {
    if (e.detail.some((k) => ["guide", "settings", "documents", "profile", "profiles", "activity", "tracker"].includes(k))) sync();
  });
  addEventListener("resize", place);
  addEventListener("scroll", place, { passive: true });
  sync({ routed: true });
}

// Starts the tour again (Settings, Home). replay: steps already done still show.
export async function startTour({ replay = false } = {}) {
  ctx.store.guide = await updateGuide((g) => {
    g.tour = "active";
    g.step = TOUR[0].id;
    g.replay = replay;
    if (replay) g.dismissed = Object.fromEntries(Object.entries(g.dismissed || {}).filter(([id]) => !REPLAY_RESET.includes(id)));
  });
  const step = tourStep(state());
  if (step) ctx.go(step.route);
  sync();
}

async function endTour() {
  ctx.store.guide = await updateGuide((g) => {
    g.tour = "done";
    g.step = null;
    g.replay = false;
  });
  sync();
}

let lastView = null;
function sync({ routed = false } = {}) {
  const g = ctx.store.guide;
  if (g.tour === "new") return welcome();
  if (g.tour === "active") {
    clearNudge();
    return showStep({ routed });
  }
  closePop();
  // A page re-rendering itself (a save, the tracker or queue updating) isn't a new page.
  const newPage = routed && view() !== lastView;
  if (routed) lastView = view();
  if (newPage) showNudge();
  else if (nudgeEl && !reminders(state()).some((r) => r.id === nudgeEl.dataset.id)) clearNudge(); // dismissed elsewhere
}

// ---------- Welcome ----------
let welcomeOpen = false;
function welcome() {
  if (welcomeOpen) return;
  welcomeOpen = true;
  let chose = false;
  const d = modal("Welcome to OpenApply",
    h("div", { class: "welcome" },
      h("p", {}, "OpenApply fills job applications for you, tailors your resume to each job, and keeps track of where you applied."),
      h("p", { class: "muted" }, "A quick tour gets you set up in about five minutes: your AI key, your resume, and what you're looking for.")
    ),
    [
      { label: "Skip for now", onClick: () => ((chose = true), endTour()) },
      { label: "Show me around", primary: true, onClick: () => ((chose = true), startTour()) },
    ]
  );
  d.classList.add("welcome-modal");
  // Closing it (Esc, the X) counts as skipping. The checklist on Home stays either way.
  d.addEventListener("close", () => {
    welcomeOpen = false;
    if (!chose) endTour();
  });
}

// ---------- Tour pop-over ----------
let popEl = null;
let target = null;
let popStep = null; // the step the pop-over shows
let findTimer = null;

function closePop() {
  clearTimeout(findTimer);
  drawn = "";
  target?.classList.remove("tour-target");
  target = null;
  popEl?.remove();
  popEl = null;
}

let drawn = ""; // what the pop-over shows now, so a store change that alters nothing doesn't redraw it

function showStep({ routed = false } = {}) {
  const s = state();
  let step = tourStep(s);
  if (!step) return endTour();
  // The resume is uploaded but still being read: stay on that step until the profile is filled.
  // (Just uploaded: an import that failed leaves no text either, and shouldn't say "reading" forever.)
  const importing = s.documents.some((d) => d.kind === "resume" && d.isDefault && !d.text && !d.pendingImport && Date.now() - d.createdAt < 120000);
  if (s.guide.step === "resume" && step.id !== "resume" && importing) {
    step = { ...TOUR.find((t) => t.id === "resume"), index: 1, done: true, body: "Reading your resume and filling your profile. This takes a few seconds." };
  }
  // A step that just got done moves on (tourStep skipped it): save that and go to the next page.
  else if (step.id !== s.guide.step) {
    const from = TOUR.find((t) => t.id === s.guide.step);
    ctx.store.guide = { ...s.guide, step: step.id };
    updateGuide((g) => void (g.step = step.id));
    if (from && step.route !== from.route && view() === from.route.slice(1).split("/")[0]) ctx.go(step.route);
  }
  const here = location.hash === step.route || (step.route === "#profile" && /^#profile(\/profile)?$/.test(location.hash));
  const key = [step.id, here, step.done, step.body].join("|");
  if (!routed && key === drawn && popEl) return place();
  // Same step after a re-render (a save, a page refreshing itself): keep the pop-over (no fade in
  // again), just find its target on the new page.
  if (key !== drawn || !popEl) {
    drawn = key;
    drawPop(step, here);
  } else if (!target?.isConnected) {
    target = null;
  }
  // The page may still be rendering (Matches loads jobs first): look for the anchor for a while.
  clearTimeout(findTimer);
  let tries = 0;
  const find = () => {
    const el = here && document.querySelector(`[data-tour="${step.anchor}"]`);
    if (el && el !== target) {
      target?.classList.remove("tour-target");
      target = el;
      target.classList.add("tour-target");
      popEl?.classList.add("anchored");
      // Scroll to it only when it's off screen, or when a small target has no room under it for the
      // pop-over (it would cover what's above). A save re-renders the page; don't jump around.
      const r = target.getBoundingClientRect();
      const noRoomBelow = !step.side && r.height < innerHeight / 3 && r.bottom + 20 + (popEl?.offsetHeight || 200) > innerHeight;
      if (r.top < 64 || r.top > innerHeight - 120 || noRoomBelow) {
        target.scrollIntoView({ block: "center", behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
        setTimeout(place, 350);
      }
    } else if (!el && here && tries++ < 30) findTimer = setTimeout(find, 300);
    place();
  };
  find();
}

function drawPop(step, here) {
  popStep = step;
  target?.classList.remove("tour-target");
  target = null;
  popEl?.remove();
  const last = step.index === TOUR.length - 1;
  const next = () => {
    if (last) return endTour();
    const id = nextTourStepId(step.id);
    // Go first, then save: the pop-over shouldn't flash "Back to the tour" on the old page.
    ctx.store.guide = { ...ctx.store.guide, step: id };
    const to = TOUR.find((t) => t.id === id);
    if (location.hash !== to.route) ctx.go(to.route);
    sync(); // the new step shows at once and finds its target when the page has rendered
    updateGuide((g) => void (g.step = id));
  };
  popEl = h("div", { class: "tour-pop", role: "dialog", "aria-label": `Tour step ${step.index + 1} of ${TOUR.length}: ${step.title}` },
    h("div", { class: "tour-top" },
      h("span", { class: "tour-count" }, `${step.index + 1} of ${TOUR.length}`),
      h("button", { class: "icon-btn", "aria-label": "End the tour", title: "End the tour", onclick: endTour }, icon("x", "sm"))
    ),
    h("h3", {}, step.title),
    h("p", {}, step.body),
    h("div", { class: "tour-dots", "aria-hidden": "true" }, TOUR.map((_, i) => h("i", { class: i <= step.index ? "on" : "" }))),
    h("div", { class: "tour-actions" },
      here
        ? h("button", { class: "btn small " + (step.done || !step.auto ? "primary" : ""), onclick: next }, last ? "Finish tour" : step.done || !step.auto ? "Next" : "Skip this step")
        : h("button", { class: "btn small primary", onclick: () => ctx.go(step.route) }, "Back to the tour")
    )
  );
  popEl.addEventListener("keydown", (e) => e.key === "Escape" && endTour());
  document.body.append(popEl);
}

// Next to the target: below it if there's room; beside a tall one (a whole card or column); else
// above; else inside its top edge. Without a target: the bottom corner.
function place() {
  if (!popEl) return;
  if (!target?.isConnected) {
    popEl.classList.remove("anchored");
    popEl.style.top = popEl.style.left = "";
    return;
  }
  const r = target.getBoundingClientRect();
  const pw = popEl.offsetWidth;
  const ph = popEl.offsetHeight;
  const gap = 12;
  const clampTop = (t) => Math.max(8, Math.min(t, innerHeight - ph - 8));
  let top = r.bottom + gap;
  let left = r.left;
  const besideFits = r.right + gap + pw <= innerWidth - 8 || r.left - gap - pw >= 8;
  if (top + ph > innerHeight - 8 || (popStep?.side && besideFits)) {
    if (r.right + gap + pw <= innerWidth - 8) [top, left] = [clampTop(r.top), r.right + gap];
    else if (r.left - gap - pw >= 8) [top, left] = [clampTop(r.top), r.left - gap - pw];
    else if (r.top - gap - ph > 72) top = r.top - gap - ph; // above, clear of the nav
    else top = clampTop(r.top + gap);
  }
  popEl.style.top = `${top}px`;
  popEl.style.left = `${Math.max(8, Math.min(left, innerWidth - pw - 8))}px`;
}

// ---------- Reminders ----------
let nudgeEl = null;
function clearNudge() {
  nudgeEl?.remove();
  nudgeEl = null;
}

// One card per dashboard visit, a moment after landing on a page; it stays as you move around until
// you act on it or close it. Not on Home (it lists them) or the Tracker (its board is drop targets
// edge to edge), and not while typing.
const NO_NUDGE = new Set(["home", "tracker"]);
let nudgeTimer = null;
let nudgeDone = false;
function showNudge() {
  clearTimeout(nudgeTimer);
  if (nudgeEl) return void (nudgeEl.hidden = NO_NUDGE.has(view()));
  if (nudgeDone || NO_NUDGE.has(view())) return;
  nudgeTimer = setTimeout(() => {
    if (nudgeDone || ctx.store.guide.tour !== "done" || NO_NUDGE.has(view())) return;
    if (document.activeElement?.matches?.("input, textarea, select, [contenteditable]")) return;
    const r = reminders(state())[0];
    if (!r) return;
    nudgeDone = true;
    nudgeEl = reminderCard(r, { floating: true, onDone: clearNudge });
    document.body.append(nudgeEl);
  }, 1500);
}

// A reminder as a card. Acting on it or closing it dismisses it.
export function reminderCard(r, { floating = false, onDone } = {}) {
  const dismiss = () => {
    ctx.store.guide = { ...ctx.store.guide, dismissed: { ...ctx.store.guide.dismissed, [r.id]: Date.now() } };
    updateGuide((g) => void (g.dismissed = { ...g.dismissed, [r.id]: Date.now() }));
    onDone?.();
  };
  const ic = { problem: "shield", "follow-up": "tracker", streak: "flame", feature: "sparkle" }[r.kind] || "sparkle";
  return h("div", { class: "nudge k-" + r.kind + (floating ? " floating" : ""), role: floating ? "status" : null, "data-id": r.id },
    h("span", { class: "nudge-ic" }, icon(ic)),
    h("div", { class: "grow" },
      h("div", { class: "strong" }, r.title),
      h("div", { class: "muted small" }, r.body),
      h("a", { class: "link small", href: r.action.href, onclick: dismiss }, r.action.label)
    ),
    h("button", { class: "icon-btn", "aria-label": "Dismiss", title: "Dismiss", onclick: dismiss }, icon("x", "sm"))
  );
}

export const currentReminders = () => reminders(state());
