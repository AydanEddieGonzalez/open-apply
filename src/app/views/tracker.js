// Tracker: every job you saved or applied to. Three views of the same list (Board by stage, List,
// and Flow: where applications went), a pipeline summary on top, and a drawer per job with notes.

import { h, icon, companyLogo, fmtDate, timeAgo, send, toast, modal, field, tempObjectUrl, pageTitle, downloadBase64, checkEmailButton, menu } from "../ui.js";
import { trackerCsv, CSV_BOM } from "../../lib/csv.js";
import { store, multiProfile, profileName } from "../app.js";
import { slug } from "./home.js";
import { STAGES, pipelineStats, flowData } from "../../lib/tracker.js";
import { jobKey } from "../../lib/storage.js";
import { segmented } from "./job-detail.js";

const VIEWS = ["Board", "List", "Flow"];
// profile: "all", or a profile's id (the jobs applied to with it; only with 2+ profiles).
const state = { view: "Board", tab: "All", q: "", open: null, showArchived: false, flowTable: false, segFrom: null, profile: "all" };

// The profile a job was filled or applied with, as a tag (nothing with one profile).
function profileTag(a) {
  const name = multiProfile() ? profileName(a.profileId) : "";
  return name ? h("span", { class: "profile-tag", title: "Profile used" }, name) : null;
}

// A job without a scraped title shows its site ("jobs.lever.co"), never the whole link: a long URL
// has no spaces to wrap at and stretched cards to many lines.
function titleOf(a) {
  if (a.title) return a.title;
  try {
    return new URL(a.url).host.replace(/^www\./, "");
  } catch {
    return "Untitled job";
  }
}

// Moves a job to another stage, then redraws.
async function setStatus(url, status, ctx) {
  await send("track", { app: { url, status } });
  ctx.refresh();
}

export async function render(ctx, params = []) {
  if (!multiProfile() || !store.profiles.list.some((p) => p.id === state.profile)) state.profile = "all";
  const byProfile = () => (state.profile === "all" ? store.tracker : store.tracker.filter((a) => a.profileId === state.profile));
  let list = byProfile();
  // #tracker/<job link> (the "Application sent" pop-up's Open tracker) opens that job's details once.
  // The link is dropped from the address so later redraws don't reopen a drawer you closed.
  if (params[0]) {
    const want = jobKey(params[0]);
    const hit = store.tracker.find((a) => jobKey(a.url) === want);
    if (hit && !list.includes(hit)) list = byProfile((state.profile = "all"));
    if (hit) {
      state.open = hit.url;
      state.view = state.view === "Flow" ? "Board" : state.view;
    }
    history.replaceState(null, "", "#tracker");
  }
  const stats = pipelineStats(list);
  const viewIndex = VIEWS.indexOf(state.view);
  const seg = segmented(VIEWS, viewIndex, (i) => {
    state.view = VIEWS[i];
    ctx.refresh();
  }, { from: state.segFrom ?? viewIndex });
  state.segFrom = viewIndex;

  const profileBtn = multiProfile()
    ? h("button", { class: "btn", "aria-label": `Show jobs for: ${state.profile === "all" ? "All profiles" : profileName(state.profile)}` }, state.profile === "all" ? "All profiles" : profileName(state.profile), icon("down", "sm"))
    : null;
  if (profileBtn)
    profileBtn.onclick = () =>
      menu(profileBtn, [
        { label: "All profiles", onClick: () => ((state.profile = "all"), ctx.refresh()) },
        ...store.profiles.list.map((p) => ({ label: p.name, onClick: () => ((state.profile = p.id), ctx.refresh()) })),
      ]);

  const body = { Board: boardView, List: listView, Flow: flowView }[state.view](list, ctx);
  const page = h("div", { class: "page wide tracker-page" },
    pageTitle("Tracker", "Every job you saved or applied to, and where each one stands.",
      seg,
      profileBtn,
      checkEmailButton(ctx),
      h("button", { class: "btn", onclick: exportCsv }, "Export CSV"),
      h("button", { class: "btn primary", onclick: () => addJob() }, icon("plus", "sm"), "Add job")
    ),
    summary(stats),
    body
  );
  // A drawer that was open stays open across redraws (status changes, notes saving).
  const open = state.open && list.find((a) => a.url === state.open);
  if (open) page.append(drawer(open, ctx, { animate: false }));
  else state.open = null;
  return page;
}

// ---------- Pipeline summary ----------
function summary(s) {
  const pct = Math.round(s.responseRate * 100);
  const tile = (label, value, sub) =>
    h("div", { class: "stat" }, h("div", { class: "stat-n" }, value), h("div", { class: "stat-label" }, label), sub ? h("div", { class: "muted small" }, sub) : null);
  return h("div", { class: "stats tracker-stats" },
    tile("Applied", s.applied),
    tile("Response rate", s.applied ? `${pct}%` : "–", s.applied ? `${s.heard} of ${s.applied} heard back` : "Apply to see it"),
    tile("Interviews", s.interviews),
    tile("Offers", s.offers),
    tile("Ghosted", s.ghosted, "No reply in 30+ days")
  );
}

// ---------- Board ----------
function boardView(list, ctx) {
  const stages = STAGES.filter((s) => s !== "Archived" || state.showArchived);
  const archived = list.filter((a) => a.status === "Archived").length;
  const board = h("div", { class: "board" }, stages.map((stage) => boardColumn(stage, list.filter((a) => a.status === stage), ctx)));
  // Fades the edge that has more columns past it (narrow windows scroll the board sideways).
  const hint = () => {
    const more = board.scrollWidth - board.clientWidth > 1;
    board.classList.toggle("more-left", more && board.scrollLeft > 1);
    board.classList.toggle("more-right", more && board.scrollLeft < board.scrollWidth - board.clientWidth - 1);
  };
  board.addEventListener("scroll", hint, { passive: true });
  new ResizeObserver(hint).observe(board);
  // The board fills the window below where it starts, and each column scrolls its own cards, so a
  // long stage doesn't stretch the page (the line below it, "Show archived", stays in view).
  const fit = () => {
    if (!board.isConnected) return removeEventListener("resize", fit);
    const top = board.getBoundingClientRect().top + scrollY;
    board.style.setProperty("--board-h", `${Math.max(380, innerHeight - top - 64)}px`);
  };
  requestAnimationFrame(fit);
  addEventListener("resize", fit);
  // A column with more cards below (or above) fades at that edge, so it reads as scrollable.
  for (const cards of board.querySelectorAll(".board-cards")) {
    const edge = () => {
      const below = cards.scrollHeight - cards.clientHeight - cards.scrollTop > 1;
      cards.classList.toggle("more-below", below);
      cards.classList.toggle("more-above", cards.scrollTop > 1);
    };
    cards.addEventListener("scroll", edge, { passive: true });
    new ResizeObserver(edge).observe(cards);
  }
  return h("div", {},
    board,
    archived || state.showArchived
      ? h("button", { class: "link board-archived", onclick: () => ((state.showArchived = !state.showArchived), ctx.refresh()) },
          state.showArchived ? "Hide archived" : `Show archived (${archived})`)
      : null
  );
}

function boardColumn(stage, apps, ctx) {
  const col = h("section", { class: "board-col", "data-stage": stage, "aria-label": `${stage}, ${apps.length} job${apps.length === 1 ? "" : "s"}` },
    h("header", { class: "board-head" }, h("span", { class: "stage-dot s-" + slug(stage), "aria-hidden": "true" }), h("strong", {}, stage), h("span", { class: "board-count" }, apps.length)),
    h("div", { class: "board-cards" }, apps.length ? apps.map((a) => boardCard(a, ctx)) : h("div", { class: "board-empty" }, "Drop jobs here"))
  );
  // A job card dragged onto this column moves to this stage.
  col.addEventListener("dragover", (e) => {
    if (!e.dataTransfer.types.includes("text/oa-job")) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "move";
    col.classList.add("drop-on");
  });
  col.addEventListener("dragleave", (e) => !col.contains(e.relatedTarget) && col.classList.remove("drop-on"));
  col.addEventListener("drop", (e) => {
    e.preventDefault();
    col.classList.remove("drop-on");
    const url = e.dataTransfer.getData("text/oa-job");
    const app = store.tracker.find((a) => a.url === url);
    if (app && app.status !== stage) setStatus(url, stage, ctx).then(() => toast(`Moved to ${stage}.`));
  });
  return col;
}

// ---------- Outreach people ----------
// The people you're writing to about this job (Outreach tab), with where each one stands. A reply
// the Inbox check noticed can be undone here too.
function peopleSection(a) {
  const people = a.contacts || [];
  if (!people.length) return null;
  const open = (c) => `#outreach/${encodeURIComponent(jobKey(a.url))}/${c.id}`;
  return h("section", { class: "people-section" },
    h("div", { class: "drawer-sec-head" }, h("h3", {}, "People"), h("a", { class: "link", href: open(people[0]) }, "Open in Outreach")),
    h("ul", { class: "people-list" },
      people.map((c) => {
        const last = (c.history || []).at(-1);
        const byInbox = last?.ai && !last.undone;
        const undo = byInbox ? h("button", { class: "link" }, "Undo") : null;
        if (undo) undo.onclick = () => send("outreachUpdate", { url: a.url, contactId: c.id, action: "undoReply" }).then(() => toast("Moved back.")).catch((e) => toast(e.message, "err"));
        return h("li", {},
          h("a", { href: open(c) }, h("strong", {}, c.name)),
          c.title ? h("span", { class: "muted" }, ` · ${c.title}`) : null,
          h("span", { class: "people-status" }, c.status + (byInbox ? " (checked by your inbox)" : "")),
          last?.at ? h("span", { class: "muted small" }, fmtDate(last.at)) : null,
          undo
        );
      })
    )
  );
}

// ---------- Checked by AI ----------
// When the inbox check moved a job, the card shows a small flag. Everything in it comes from an
// email, so it is only ever set as text.
const lastCheck = (a) => (Array.isArray(a.aiChecks) && a.aiChecks.length ? a.aiChecks[a.aiChecks.length - 1] : null);

async function undoAiMove(a, ctx) {
  try {
    await send("inboxUndo", { url: a.url });
    toast(`Moved back to ${lastCheck(a)?.prevStatus || "the last stage"}.`);
    ctx.refresh();
  } catch (e) {
    toast(e.message || "Couldn't undo that.", "err");
  }
}

// Subject, sender, date, the reason, and the two actions. Used in the popover and the drawer.
function aiDetails(a, ctx, { onDone } = {}) {
  const c = lastCheck(a);
  if (!c) return null;
  return h("div", { class: "ai-details" },
    h("div", { class: "ai-subject" }, c.subject || "(no subject)"),
    h("div", { class: "muted small" }, [c.from, c.date ? fmtDate(c.date) : ""].filter(Boolean).join(" · ")),
    c.reason ? h("p", { class: "ai-reason" }, c.reason) : null,
    h("div", { class: "ai-actions" },
      h("button", { class: "btn small", onclick: () => (onDone?.(), undoAiMove(a, ctx)) }, "Undo"),
      /^https:\/\/mail\.google\.com\//.test(c.threadUrl || "") ? h("a", { class: "btn small", href: c.threadUrl, target: "_blank", rel: "noopener" }, icon("external", "sm"), "Open in Gmail") : null
    )
  );
}

function aiFlag(a, ctx) {
  if (!lastCheck(a)) return null;
  const btn = h("button", { class: "ai-flag", type: "button", "aria-haspopup": "dialog", "aria-expanded": "false", "aria-label": `Checked by AI, ${a.title || "job"}. Show details` }, "Checked by AI");
  const stop = (e) => e.stopPropagation();
  btn.addEventListener("keydown", stop); // Enter and Space belong to the flag, not the card
  btn.addEventListener("mousedown", stop);
  // The card is the drag source, so pressing the flag and moving would drag it. Switch dragging off
  // for the press; window listeners restore it even if the pointer is released elsewhere.
  btn.addEventListener("pointerdown", () => {
    const card = btn.closest(".board-card");
    if (!card) return;
    card.draggable = false;
    const restore = () => {
      card.draggable = true;
      window.removeEventListener("pointerup", restore);
      window.removeEventListener("pointercancel", restore);
    };
    window.addEventListener("pointerup", restore);
    window.addEventListener("pointercancel", restore);
  });
  btn.addEventListener("click", (e) => {
    e.stopPropagation();
    const open = document.querySelector(".ai-pop");
    if (open) {
      open._close();
      if (open._anchor === btn) return;
    }
    const close = () => {
      pop.remove();
      btn.setAttribute("aria-expanded", "false");
      document.removeEventListener("mousedown", onDown);
    };
    const onDown = (ev) => !pop.contains(ev.target) && !btn.contains(ev.target) && close();
    const pop = h("div", { class: "ai-pop", role: "dialog", "aria-label": "Checked by AI" }, aiDetails(a, ctx, { onDone: close }));
    pop._close = close;
    pop._anchor = btn;
    pop.addEventListener("keydown", (ev) => ev.key === "Escape" && (ev.stopPropagation(), close(), btn.focus()));
    document.body.append(pop);
    const r = btn.getBoundingClientRect();
    const left = Math.max(8, Math.min(r.left, window.innerWidth - pop.offsetWidth - 8));
    pop.style.top = `${r.bottom + window.scrollY + 6}px`;
    pop.style.left = `${left + window.scrollX}px`;
    btn.setAttribute("aria-expanded", "true");
    pop.querySelector("button")?.focus();
    setTimeout(() => pop.isConnected && document.addEventListener("mousedown", onDown));
  });
  return btn;
}

function boardCard(a, ctx) {
  const when = a.status === "Saved" ? a.createdAt : a.appliedAt || a.updatedAt;
  const card = h("article", {
    class: "board-card" + (state.open === a.url ? " selected" : ""),
    "data-url": a.url,
    draggable: "true",
    tabindex: "0",
    role: "button",
    "aria-label": `${a.title || "Job"} at ${a.company || "unknown company"}, ${a.status}. Open details`,
  },
    companyLogo(a.company || a.title, "sm", { url: a.url, logo: !!a.company }),
    h("div", { class: "board-card-text" },
      h("div", { class: "board-card-title", title: a.title || a.url }, titleOf(a)),
      h("div", { class: "muted small" }, [a.company, a.location].filter(Boolean).join(" · ")),
      when ? h("div", { class: "muted small" }, `${a.status === "Saved" ? "Saved" : "Updated"} ${timeAgo(when)}`) : null,
      profileTag(a),
      a.notes ? h("div", { class: "board-card-note" }, icon("pencil", "sm"), a.notes.split("\n")[0].slice(0, 60)) : null,
      aiFlag(a, ctx)
    )
  );
  card.addEventListener("dragstart", (e) => {
    e.dataTransfer.setData("text/oa-job", a.url);
    e.dataTransfer.effectAllowed = "move";
    card.classList.add("dragging");
  });
  card.addEventListener("dragend", () => card.classList.remove("dragging"));
  card.onclick = () => openDrawer(a, ctx);
  card.onkeydown = (e) => (e.key === "Enter" || e.key === " ") && (e.preventDefault(), openDrawer(a, ctx));
  return card;
}

// ---------- List ----------
function listView(list, ctx) {
  const counts = Object.fromEntries(STAGES.map((s) => [s, list.filter((a) => a.status === s).length]));
  const q = state.q.toLowerCase();
  const rows = list.filter((a) => (state.tab === "All" || a.status === state.tab) && (!q || `${a.title} ${a.company}`.toLowerCase().includes(q)));

  const search = h("input", { type: "search", placeholder: "Search your applications", value: state.q, "aria-label": "Search applications" });
  search.oninput = () => {
    state.q = search.value;
    const pos = search.selectionStart;
    ctx.refresh().then(() => {
      const s = document.querySelector(".tracker-search input");
      s?.focus();
      s?.setSelectionRange(pos, pos);
    });
  };

  return h("div", { class: "card flush" },
    h("div", { class: "tabs-row" },
      h("div", { class: "tabs-line", role: "tablist" },
        ["All", ...STAGES].map((s) =>
          h("button", { role: "tab", class: state.tab === s ? "on" : "", "aria-selected": String(state.tab === s), onclick: () => ((state.tab = s), ctx.refresh()) },
            s, h("span", { class: "tab-count" }, s === "All" ? list.length : counts[s])
          )
        )
      ),
      h("label", { class: "search sm tracker-search" }, icon("jobs", "sm"), search)
    ),
    rows.length
      ? h("table", { class: "table" },
          h("thead", {}, h("tr", {}, h("th", {}, "Job"), h("th", {}, "Status"), h("th", {}, "Date"), h("th", { class: "num" }, h("span", { class: "sr" }, "Actions")))),
          h("tbody", {}, rows.map((a) => {
            const sel = h("select", { class: "status-select s-" + slug(a.status), "aria-label": `Status for ${a.title || "job"}`, value: a.status, onclick: (e) => e.stopPropagation(), onchange: (e) => setStatus(a.url, e.target.value, ctx) },
              STAGES.map((s) => h("option", { value: s }, s)));
            const row = h("tr", { class: "row-link" + (state.open === a.url ? " selected" : "") },
              h("td", {}, h("div", { class: "job-cell" }, companyLogo(a.company || a.title, "sm", { url: a.url, logo: !!a.company }),
                h("div", {}, h("button", { class: "link strong row-open", "data-url": a.url, onclick: (e) => (e.stopPropagation(), openDrawer(a, ctx)) }, titleOf(a)), h("div", { class: "muted small" }, [a.company, a.location].filter(Boolean).join(" · ")), profileTag(a), aiFlag(a, ctx)))),
              h("td", {}, sel),
              h("td", { class: "muted nowrap" }, fmtDate(a.appliedAt || a.updatedAt || a.createdAt)),
              h("td", { class: "num" }, h("button", { class: "icon-btn", title: "Remove", "aria-label": `Remove ${a.title || "job"}`, onclick: (e) => (e.stopPropagation(), remove(a, ctx)) }, icon("trash")))
            );
            row.onclick = () => openDrawer(a, ctx);
            return row;
          }))
        )
      : h("div", { class: "empty-inline" }, icon("tracker", "xl"), h("p", {}, list.length ? "No applications match this view." : "No applications yet. Save jobs or autofill one and it'll show up here."))
  );
}

// ---------- Flow (Sankey) ----------
// Where applications went: Applied -> Screen -> Interviewing -> Offer -> Accepted, branching to
// Rejected, Ghosted (no reply in 30+ days), Waiting, and Archived. Stages share one blue ramp
// (darker = further along); outcomes use status colors and are always labeled.
const NS = "http://www.w3.org/2000/svg";
const svg = (tag, attrs = {}, ...kids) => {
  const el = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  el.append(...kids);
  return el;
};
// Node ids for outcomes carry their stage ("Rejected@Interviewing"); people see the name.
const nameOf = (id) => id.split("@")[0];
const FLOW_CLASS = { Applied: "f-1", Screen: "f-2", Interviewing: "f-3", Offer: "f-4", Accepted: "f-good", Rejected: "f-bad", Ghosted: "f-ghost", Waiting: "f-wait", Archived: "f-arch" };

function flowView(list) {
  const data = flowData(list);
  if (!data.total) {
    return h("div", { class: "card empty-state" }, icon("chart", "xl"), h("h2", {}, "No applications yet"), h("p", {}, "Once you've applied to jobs, this shows where they went: interviews, offers, rejections, and the ones that never replied."));
  }
  const tableBtn = h("button", { class: "btn small" });
  const box = h("div", { class: "flow-body" });
  const draw = () => {
    tableBtn.textContent = state.flowTable ? "Show chart" : "Show as table";
    tableBtn.setAttribute("aria-pressed", String(state.flowTable));
    box.replaceChildren(state.flowTable ? flowTable(data) : sankey(data));
  };
  tableBtn.onclick = () => ((state.flowTable = !state.flowTable), draw());
  draw();
  return h("div", { class: "card flow-card" },
    h("div", { class: "card-head" },
      h("div", {}, h("h2", {}, "Where your applications went"), h("p", { class: "muted small" }, `${data.total} application${data.total === 1 ? "" : "s"}. Ghosted means no reply in 30+ days.`)),
      h("div", { class: "grow" }),
      tableBtn
    ),
    box,
    flowLegend(data)
  );
}

function sankey({ nodes, links, total }) {
  // Height grows with the number of applications, so two jobs don't fill the card with huge bands.
  const W = 960, H = Math.min(360, Math.max(170, 90 + total * 22)), NODE_W = 12, PAD = 18, LABEL_SPACE = 150, LEFT = 4;
  const maxCol = Math.max(...nodes.map((n) => n.column));
  const colX = (c) => LEFT + (maxCol ? (c * (W - LABEL_SPACE - LEFT - NODE_W)) / maxCol : 0);
  const byCol = new Map();
  for (const n of nodes) byCol.set(n.column, [...(byCol.get(n.column) || []), n]);
  const colOf = Object.fromEntries(nodes.map((n) => [n.id, n.column]));
  // A band that skips columns (Applied -> Interviewing past the Waiting column) gets a lane at the
  // top of every column it passes over; that column's nodes stack below the lane, so the band
  // never runs behind a node.
  const passing = (c) => links.filter((l) => colOf[l.source] < c && c < colOf[l.target]).reduce((s, l) => s + l.value, 0);
  // One scale for every column, so a band's thickness means the same number of jobs everywhere.
  const k = Math.min(
    ...[...byCol].map(([c, col]) => (H - PAD * (col.length - 1 + (passing(c) ? 1 : 0))) / (col.reduce((s, n) => s + n.value, 0) + passing(c)))
  );
  // Bands have a minimum thickness so a single job stays visible. A node is at least as tall as the
  // bands leaving it and the bands arriving, so a node with many thin bands never has them spill
  // past its edges; the chart grows taller if that needs the room.
  const bandW = (l) => Math.max(1.5, l.value * k);
  const sumW = (keep) => links.filter(keep).reduce((sum, l) => sum + bandW(l), 0);
  const lane = (c) => sumW((l) => colOf[l.source] < c && c < colOf[l.target]);
  const pos = new Map();
  let bottom = 0;
  for (const [c, col] of byCol) {
    let y = lane(c) ? lane(c) + PAD : 0;
    for (const n of col) {
      const hgt = Math.max(2, n.value * k, sumW((l) => l.source === n.id), sumW((l) => l.target === n.id));
      pos.set(n.id, { x: colX(c), y, h: hgt, out: y, in: y, n });
      y += hgt + PAD;
    }
    bottom = Math.max(bottom, y - PAD);
  }
  const chartH = Math.max(H, Math.ceil(bottom));
  // Out of each node, the bands going furthest leave from the top (they ride the lanes above),
  // then the rest in the order their targets sit; into each node, in the order their sources sit.
  const reach = (l) => colOf[l.target] - colOf[l.source];
  const ordered = [...links].sort((a, b) => reach(b) - reach(a) || pos.get(a.target).y - pos.get(b.target).y || pos.get(a.source).y - pos.get(b.source).y);
  const wrap = h("div", { class: "flow-wrap" });
  const tip = h("div", { class: "flow-tip", role: "status", hidden: true });
  const chart = svg("svg", { viewBox: `0 0 ${W} ${chartH}`, class: "flow-svg", role: "img", "aria-label": `Flow of ${total} applications through each stage. Use Show as table for the numbers.` });
  const bands = svg("g", { class: "flow-links" });
  const show = (e, text) => {
    tip.hidden = false;
    tip.textContent = text;
    const r = wrap.getBoundingClientRect();
    tip.style.left = `${Math.max(0, Math.min(e.clientX - r.left + 14, r.width - 240))}px`;
    tip.style.top = `${e.clientY - r.top + 14}px`;
  };
  for (const l of ordered) {
    const s = pos.get(l.source);
    const t = pos.get(l.target);
    const w = bandW(l);
    const x0 = s.x + NODE_W, x1 = t.x, mx = (x0 + x1) / 2;
    const sy = s.out, ty = t.in;
    s.out += w;
    t.in += w;
    const d = `M${x0},${sy} C${mx},${sy} ${mx},${ty} ${x1},${ty} L${x1},${ty + w} C${mx},${ty + w} ${mx},${sy + w} ${x0},${sy + w} Z`;
    const share = Math.round((l.value / total) * 100);
    const text = `${l.source} → ${nameOf(l.target)}: ${l.value} job${l.value === 1 ? "" : "s"} (${share}% of applied)`;
    const band = svg("path", { d, class: "flow-link " + FLOW_CLASS[nameOf(l.target)], tabindex: "0", "aria-label": text });
    band.addEventListener("pointermove", (e) => show(e, text));
    band.addEventListener("pointerleave", () => (tip.hidden = true));
    band.addEventListener("focus", () => {
      const r = band.getBoundingClientRect();
      show({ clientX: r.left + r.width / 2, clientY: r.top + r.height / 2 }, text);
    });
    band.addEventListener("blur", () => (tip.hidden = true));
    bands.append(band);
  }
  const nodeLayer = svg("g", {});
  for (const { x, y, h: hgt, n } of pos.values()) {
    const rect = svg("rect", { x, y, width: NODE_W, height: hgt, rx: 4, class: "flow-node " + FLOW_CLASS[n.name] });
    const after = n.outcome ? ` after ${n.id.split("@")[1]}` : "";
    rect.addEventListener("pointermove", (e) => show(e, `${n.name}${after}: ${n.value} job${n.value === 1 ? "" : "s"}`));
    rect.addEventListener("pointerleave", () => (tip.hidden = true));
    // Labels sit beside the node in text ink (never the node color), with a surface halo over bands.
    const label = svg("text", { x: x + NODE_W + 8, y: y + hgt / 2, class: "flow-label", "dominant-baseline": "middle" },
      svg("tspan", { class: "flow-label-name" }, n.name), svg("tspan", { dx: "6", class: "flow-label-n" }, String(n.value)));
    nodeLayer.append(rect, label);
  }
  chart.append(bands, nodeLayer);
  wrap.append(chart, tip);
  return wrap;
}

function flowTable({ links, total }) {
  return h("table", { class: "table flow-table" },
    h("thead", {}, h("tr", {}, h("th", {}, "From"), h("th", {}, "To"), h("th", { class: "num" }, "Jobs"), h("th", { class: "num" }, "Share of applied"))),
    h("tbody", {}, links.map((l) => h("tr", {}, h("td", {}, l.source), h("td", {}, nameOf(l.target)), h("td", { class: "num" }, l.value), h("td", { class: "num" }, `${Math.round((l.value / total) * 100)}%`))))
  );
}

function flowLegend({ nodes }) {
  const names = [...new Set(nodes.map((n) => n.name))];
  return h("ul", { class: "flow-legend", "aria-label": "Legend" },
    names.map((name) => h("li", {}, h("span", { class: "flow-swatch " + FLOW_CLASS[name], "aria-hidden": "true" }), name === "Ghosted" ? "Ghosted (no reply in 30+ days)" : name))
  );
}

/// ---------- Drawer ----------
// Notes typed but not saved yet, by job link. The drawer is redrawn on every refresh (a status
// change, a save landing); it starts from the draft, not the stored notes, so nothing typed is lost.
const drafts = new Map();
let notesSave = null; // { url, timer, flush } for the notes save waiting on a typing pause

// Saves the waiting notes now. Returns the notes text it saved, or undefined if nothing was waiting for url.
function flushNotes(url) {
  if (!notesSave || (url && notesSave.url !== url)) return undefined;
  const { timer, flush } = notesSave;
  clearTimeout(timer);
  notesSave = null;
  return flush();
}

// Escape closes the drawer wherever focus is (it often stays on the card that opened it). One
// listener for the page, since the drawer element is rebuilt on every redraw.
let escapeWired = false;
function wireEscape() {
  if (escapeWired) return;
  escapeWired = true;
  document.addEventListener("keydown", (e) => {
    if (e.key !== "Escape" || !state.open || document.querySelector("dialog[open]")) return;
    const el = document.querySelector(".drawer:not(.leaving)");
    if (!el) return;
    e.preventDefault();
    closeDrawer(el);
  });
}

function openDrawer(a, ctx) {
  wireEscape();
  flushNotes(); // the drawer being replaced may have notes waiting
  state.open = a.url;
  document.querySelector(".drawer")?.remove();
  document.querySelectorAll(".board-card.selected, .row-link.selected").forEach((el) => el.classList.remove("selected"));
  const el = drawer(a, ctx, { animate: true });
  document.querySelector(".tracker-page")?.append(el);
  // Focus moves into the drawer, so the keyboard (and a screen reader) is where the content is.
  el.querySelector(".drawer-close")?.focus({ preventScroll: true });
}

function closeDrawer(el) {
  const url = state.open;
  flushNotes(url);
  state.open = null;
  // Leaves the way it came in: back out to the right.
  el.classList.add("leaving");
  setTimeout(() => el.remove(), 240);
  // Back to the card or row that opened it (redraws replace those elements, so find it by link).
  const opener = url && [...document.querySelectorAll(".board-card[data-url], .row-open[data-url]")].find((n) => n.dataset.url === url);
  opener?.focus({ preventScroll: true });
}

function drawer(a, ctx, { animate }) {
  wireEscape();
  const close = h("button", { class: "icon-btn drawer-close", "aria-label": "Close details" }, icon("x"));
  // A status change saves the notes typed so far with it, in the same save.
  const status = h("select", {
    class: "status-select s-" + slug(a.status),
    "aria-label": "Status",
    value: a.status,
    onchange: async (e) => {
      const pending = notesSave?.url === a.url ? drafts.get(a.url) ?? notes.value : undefined;
      if (pending !== undefined) {
        clearTimeout(notesSave.timer);
        notesSave = null;
      }
      await send("track", { app: { url: a.url, status: e.target.value, ...(pending !== undefined ? { notes: pending } : {}) } });
      ctx.refresh();
    },
  }, STAGES.map((s) => h("option", { value: s }, s)));

  // Notes save as you type (after a short pause), so there's no Save button to forget.
  if (drafts.get(a.url) === (a.notes || "")) drafts.delete(a.url); // the store has caught up
  const saved = h("span", { class: "muted small", "aria-live": "polite" });
  const notes = h("textarea", { rows: 6, placeholder: "Recruiter name, interview dates, what to prepare…", value: drafts.get(a.url) ?? (a.notes || ""), "aria-label": "Notes" });
  notes.oninput = () => {
    drafts.set(a.url, notes.value);
    saved.textContent = "";
    if (notesSave && notesSave.url !== a.url) flushNotes(); // another job's notes, still waiting
    else if (notesSave) clearTimeout(notesSave.timer);
    const flush = () => {
      const text = drafts.get(a.url) ?? notes.value;
      send("track", { app: { url: a.url, notes: text } })
        .then(() => (saved.isConnected ? (saved.textContent = "Saved") : null))
        .catch(() => {});
      return text;
    };
    notesSave = { url: a.url, flush, timer: setTimeout(() => flushNotes(a.url), 600) };
  };

  const timeline = [...(a.history || [])].reverse();
  const docs = h("div", { class: "drawer-docs" });
  send("getArtifacts", { url: a.url })
    .then((art) => {
      const co = (a.company || "job").replace(/\W+/g, "_");
      const btns = [
        art.tailoredPdf && h("button", { class: "btn small", onclick: () => downloadBase64(art.tailoredPdf, `Resume_${co}.pdf`) }, icon("documents", "sm"), "Tailored resume"),
        art.coverLetterPdf && h("button", { class: "btn small", onclick: () => downloadBase64(art.coverLetterPdf, `Cover_Letter_${co}.pdf`) }, icon("documents", "sm"), "Cover letter"),
      ].filter(Boolean);
      docs.replaceChildren(...(btns.length ? btns : [h("p", { class: "muted small" }, "No tailored resume or cover letter for this job yet.")]));
    })
    .catch(() => {});

  const el = h("aside", { class: "drawer" + (animate ? " entering" : ""), role: "dialog", "aria-label": `${a.title || "Job"} details` },
    h("div", { class: "drawer-head" },
      companyLogo(a.company || a.title, "lg", { url: a.url, logo: !!a.company }),
      h("div", { class: "grow" }, h("h2", {}, titleOf(a)), h("div", { class: "muted" }, [a.company, a.location].filter(Boolean).join(" · "))),
      close
    ),
    h("div", { class: "drawer-actions" },
      status,
      h("a", { class: "btn", href: a.url, target: "_blank", rel: "noopener" }, icon("external", "sm"), "Open posting")
    ),
    h("dl", { class: "drawer-dates" },
      h("dt", {}, "Saved"), h("dd", {}, fmtDate(a.createdAt) || "–"),
      h("dt", {}, "Applied"), h("dd", {}, fmtDate(a.appliedAt) || "Not yet"),
      h("dt", {}, "Last update"), h("dd", {}, fmtDate(a.updatedAt) || "–"),
      profileTag(a) ? [h("dt", {}, "Profile"), h("dd", {}, profileName(a.profileId))] : null
    ),
    lastCheck(a) ? h("section", { class: "ai-section" }, h("h3", {}, "Checked by AI"), aiDetails(a, ctx)) : null,
    peopleSection(a),
    h("section", {}, h("div", { class: "drawer-sec-head" }, h("h3", {}, "Notes"), saved), notes),
    h("section", {}, h("h3", {}, "Timeline"),
      timeline.length
        ? h("ol", { class: "timeline" }, timeline.map((t) => h("li", {}, h("span", { class: "stage-dot s-" + slug(t.status), "aria-hidden": "true" }), h("span", { class: "grow" }, `Moved to ${t.status}`), h("span", { class: "muted small" }, fmtDate(t.at)))))
        : h("p", { class: "muted small" }, "Status changes show up here.")
    ),
    h("section", {}, h("h3", {}, "Documents"), docs),
    h("button", { class: "btn ghost danger drawer-remove", onclick: () => remove(a, ctx) }, icon("trash", "sm"), "Remove from tracker")
  );
  close.onclick = () => closeDrawer(el);
  if (animate) requestAnimationFrame(() => requestAnimationFrame(() => el.classList.remove("entering")));
  return el;
}

async function remove(a, ctx) {
  // A notes save landing after the removal would add the job back.
  if (notesSave?.url === a.url) {
    clearTimeout(notesSave.timer);
    notesSave = null;
  }
  drafts.delete(a.url);
  await send("untrack", { url: a.url });
  if (state.open === a.url) state.open = null;
  toast("Removed from tracker.");
  ctx.refresh();
}

// ---------- Add / export ----------
function addJob() {
  const url = h("input", { type: "url", placeholder: "https://…", required: true });
  const title = h("input", { placeholder: "Software Engineer Intern" });
  const company = h("input", { placeholder: "Company" });
  const status = h("select", {}, STAGES.map((s) => h("option", { value: s }, s)));
  modal("Add a job", h("div", { class: "form-grid" }, field("Job link", url, "full"), field("Title", title), field("Company", company), field("Status", status)), [
    { label: "Cancel" },
    {
      label: "Add job",
      primary: true,
      onClick: async () => {
        if (!/^https?:\/\//.test(url.value.trim())) return toast("Add the job's link.", "err"), false;
        const app = { url: url.value.trim(), title: title.value.trim(), company: company.value.trim(), status: status.value };
        if (app.status === "Applied") app.appliedAt = Date.now();
        await send("track", { app });
        toast("Added to tracker.");
      },
    },
  ]);
}

function exportCsv() {
  const blob = new Blob([CSV_BOM, trackerCsv(store.tracker)], { type: "text/csv;charset=utf-8" });
  h("a", { href: tempObjectUrl(blob), download: "openapply-tracker.csv" }).click();
}
