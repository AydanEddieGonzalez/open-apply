// "Application sent" pop-up: shown in the middle of the page once the site confirms a submit.
// It shows the job, today's count and streak, and what's next, then closes the tab after a short
// countdown the user can pause or cancel. Drawn in a shadow root so the job site's CSS can't touch it.
// data: { url, title, company, logo (data URL), today, streak, queue, next: { url, title, company } }
(() => {
  if (window.OA?.showSubmitted) return;

  const CLOSE_AFTER_MS = 4000;
  // Same palette and hash as the dashboard's logo tiles, so a company looks the same everywhere.
  const LOGO_COLORS = ["#2f6f5e", "#3b5f9e", "#8a4f9e", "#a4543c", "#2f7d8c", "#7a6a2d", "#5a5f6e", "#9a3f62", "#4f7a34", "#3d4e8a"];

  const CSS = `
    :host { all: initial; }
    .scrim {
      position: fixed; inset: 0; z-index: 2147483647; display: grid; place-items: center; padding: 16px; box-sizing: border-box;
      background: rgba(16, 20, 26, 0.42); -webkit-backdrop-filter: blur(4px) saturate(120%); backdrop-filter: blur(4px) saturate(120%);
      opacity: 0; transition: opacity 220ms ease;
      font: 15px/1.45 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; color: #15181d; text-align: center;
    }
    .scrim.in { opacity: 1; }
    .scrim.out { opacity: 0; transition-duration: 180ms; }
    .card {
      width: min(400px, 100%); box-sizing: border-box; background: #fff; border-radius: 22px; padding: 28px 24px 16px;
      box-shadow: 0 24px 60px -12px rgba(0, 0, 0, 0.35), 0 0 0 1px rgba(0, 0, 0, 0.04);
      transform: scale(0.94) translateY(6px); opacity: 0;
      transition: transform 380ms cubic-bezier(0.2, 0.9, 0.25, 1), opacity 220ms ease;
    }
    .scrim.in .card { transform: none; opacity: 1; }
    .scrim.out .card { transform: scale(0.97); opacity: 0; transition: transform 180ms ease-in, opacity 160ms ease-in; }
    .check {
      width: 56px; height: 56px; margin: 0 auto 14px; border-radius: 50%; background: #17804f; display: grid; place-items: center;
      transform: scale(0.6); transition: transform 420ms cubic-bezier(0.2, 0.9, 0.25, 1) 60ms;
    }
    .scrim.in .check { transform: none; }
    .check path { stroke-dasharray: 26; stroke-dashoffset: 26; transition: stroke-dashoffset 360ms ease-out 240ms; }
    .scrim.in .check path { stroke-dashoffset: 0; }
    h2 { margin: 0; font-size: 22px; line-height: 1.2; font-weight: 700; letter-spacing: -0.015em; color: #15181d; }
    .note { margin: 4px 0 0; color: #6b7280; font-size: 13.5px; }
    .job { display: flex; align-items: center; gap: 12px; margin-top: 18px; padding: 12px; background: #f4f6f8; border-radius: 14px; text-align: left; }
    .logo {
      position: relative; overflow: hidden; flex: none; width: 40px; height: 40px; border-radius: 10px;
      display: grid; place-items: center; color: #fff; font-weight: 700; font-size: 14px; letter-spacing: 0.02em;
    }
    .logo img { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: contain; background: #fff; padding: 5px; box-sizing: border-box; }
    .job-text { min-width: 0; }
    .job-title { font-weight: 650; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .job-co { color: #6b7280; font-size: 13px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .stats { display: flex; justify-content: center; flex-wrap: wrap; gap: 8px; margin-top: 14px; }
    .stat { background: #e4f3eb; color: #0f6a40; border-radius: 999px; padding: 4px 12px; font-size: 13px; font-weight: 600; font-variant-numeric: tabular-nums; }
    .stat.streak { background: #fff1e6; color: #a4501c; }
    .actions { display: grid; gap: 8px; margin-top: 20px; }
    .row { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; }
    .row.one { grid-template-columns: 1fr; }
    button {
      font: inherit; border: 0; border-radius: 12px; padding: 11px 14px; cursor: pointer; font-weight: 600; color: #15181d; background: #eef0f3;
      transition: transform 100ms ease-out, background-color 150ms ease, filter 150ms ease;
    }
    button:hover { filter: brightness(0.97); }
    button:active { transform: scale(0.97); }
    button:focus-visible { outline: 2px solid #2f6fe0; outline-offset: 2px; }
    button.primary { background: #17804f; color: #fff; padding: 12px 16px; }
    button.primary .sub { display: block; font-size: 12.5px; font-weight: 500; opacity: 0.85; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .foot { display: flex; align-items: center; justify-content: center; gap: 8px; min-height: 28px; margin-top: 12px; color: #6b7280; font-size: 13px; }
    .foot svg { flex: none; transform: rotate(-90deg); }
    .foot .track { stroke: #e3e6ea; }
    .foot .left { stroke: #17804f; }
    button.link { background: none; padding: 4px 6px; color: #0f6a40; border-radius: 8px; font-weight: 600; font-size: 13px; }
    @media (prefers-reduced-motion: reduce) {
      .card, .check, .scrim.out .card { transform: none !important; transition: opacity 200ms ease; }
      .check path { transition: none; stroke-dashoffset: 0; }
      button:active { transform: none; }
    }
  `;

  const el = (tag, attrs = {}, ...kids) => {
    const n = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (v == null || v === false) continue;
      if (k.startsWith("on")) n.addEventListener(k.slice(2), v);
      else if (k === "class") n.className = v;
      else n.setAttribute(k, v);
    }
    for (const k of kids.flat()) if (k != null && k !== false) n.append(k);
    return n;
  };
  const svg = (markup) => {
    const t = document.createElement("template");
    t.innerHTML = markup.trim();
    return t.content.firstChild;
  };

  function logoTile(company, logo) {
    const n = (company || "?").trim();
    let hash = 0;
    for (const c of n) hash = (hash * 31 + c.charCodeAt(0)) >>> 0;
    const words = n.split(/\s+/).filter((w) => /[\p{L}\p{N}]/u.test(w));
    const initials = (words.length > 1 ? words[0][0] + words[1][0] : n.slice(0, 2)).toUpperCase();
    const tile = el("div", { class: "logo", "aria-hidden": "true", style: `background:${LOGO_COLORS[hash % LOGO_COLORS.length]}` }, initials);
    if (logo) {
      // Some sites' security policy blocks data: images; the initials stay underneath.
      const img = el("img", { alt: "", src: logo, onerror: () => img.remove() });
      tile.append(img);
    }
    return tile;
  }

  OA.showSubmitted = (data = {}) => {
    if (document.getElementById("oa-submitted")) return;
    const host = el("div", { id: "oa-submitted" });
    const root = host.attachShadow({ mode: "open" });
    const company = data.company || "";
    const title = data.title || "Your application";

    // ---- Countdown: runs only while the tab is visible and the pointer isn't on the card ----
    const C = 2 * Math.PI * 9;
    const ring = svg(`<svg width="22" height="22" viewBox="0 0 22 22" aria-hidden="true"><circle class="track" cx="11" cy="11" r="9" fill="none" stroke-width="2.5"/><circle class="left" cx="11" cy="11" r="9" fill="none" stroke-width="2.5" stroke-linecap="round" stroke-dasharray="${C}" stroke-dashoffset="0"/></svg>`);
    const countText = el("span", { "aria-live": "off" });
    const foot = el("div", { class: "foot" });
    let left = CLOSE_AFTER_MS;
    let hovering = false;
    let stopped = !!data.queue;
    let done = false;
    let last = performance.now();
    let timer = 0;
    // A short timer rather than animation frames: frames don't run in a tab that isn't being drawn,
    // and the countdown should hold still then anyway (document.hidden).
    const tick = () => {
      if (done) return;
      const now = performance.now();
      if (!stopped && !hovering && !document.hidden) left -= now - last;
      last = now;
      if (!stopped) {
        ring.querySelector(".left").setAttribute("stroke-dashoffset", String(C * (1 - Math.max(0, left) / CLOSE_AFTER_MS)));
        countText.textContent = `Closing this tab in ${Math.max(1, Math.ceil(left / 1000))}s`;
        if (left <= 0) return closeTab();
      }
      timer = setTimeout(tick, 50);
    };

    // ---- Actions ----
    const act = (type, payload) =>
      OA.send(type, payload).catch(() => dismiss()); // the tab couldn't be closed or changed: just get out of the way
    const closeTab = () => {
      finish();
      act("closeSubmittedTab");
    };
    const finish = () => {
      done = true;
      clearTimeout(timer);
    };
    // Stops the countdown for good: the tab stays open.
    const keepOpen = () => {
      if (stopped) return;
      stopped = true;
      foot.replaceChildren(el("span", {}, "This tab stays open."), el("button", { class: "link", onclick: dismiss }, "Dismiss"));
    };
    function dismiss() {
      finish();
      document.removeEventListener("keydown", onKey, true);
      scrim.classList.remove("in");
      scrim.classList.add("out");
      setTimeout(() => host.remove(), 220);
    }

    const next = data.next;
    const primary = next
      ? el("button", { class: "primary", onclick: () => (finish(), act("openNextJob", { url: next.url })) },
          "Next job ›", el("span", { class: "sub" }, [next.title, next.company].filter(Boolean).join(" · ")))
      : el("button", { class: "primary", onclick: closeTab }, "Close tab");
    const tracker = el("button", { onclick: () => (finish(), act("openTrackerFor", { url: data.url })) }, "Open tracker");

    const actions = data.queue
      ? null
      : el("div", { class: "actions" },
          primary,
          next ? el("div", { class: "row" }, tracker, el("button", { onclick: closeTab }, "Close tab")) : el("div", { class: "row one" }, tracker)
        );
    if (data.queue) foot.append(el("span", {}, "Autopilot is opening the next job…"), el("button", { class: "link", onclick: dismiss }, "Dismiss"));
    else foot.append(ring, countText, el("button", { class: "link", onclick: keepOpen }, "Keep open"));

    const stats = [
      data.today ? el("span", { class: "stat" }, `${data.today} applied today`) : null,
      data.streak ? el("span", { class: "stat streak" }, `${data.streak}-day streak`) : null,
    ].filter(Boolean);

    const card = el("div", { class: "card", role: "dialog", "aria-modal": "true", "aria-labelledby": "oa-sent-title", "aria-describedby": "oa-sent-note" },
      el("div", { class: "check", "aria-hidden": "true" },
        svg(`<svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="#fff" stroke-width="2.8" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>`)),
      el("h2", { id: "oa-sent-title" }, "Application sent!"),
      el("p", { class: "note", id: "oa-sent-note" }, "Logged in your tracker as Applied."),
      el("div", { class: "job" }, logoTile(company || title, data.logo),
        el("div", { class: "job-text" }, el("div", { class: "job-title" }, title), company ? el("div", { class: "job-co" }, company) : null)),
      stats.length ? el("div", { class: "stats" }, stats) : null,
      actions,
      foot
    );
    // The pointer on the card pauses the countdown; a click on the card (not a button) keeps the tab.
    card.addEventListener("pointerenter", () => (hovering = true));
    card.addEventListener("pointerleave", () => (hovering = false));
    card.addEventListener("click", (e) => !e.target.closest("button") && keepOpen());

    const scrim = el("div", { class: "scrim" }, card);
    scrim.addEventListener("click", (e) => e.target === scrim && dismiss()); // outside the card: close the pop-up, keep the tab

    // Escape dismisses; Tab stays inside the card.
    function onKey(e) {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        dismiss();
      } else if (e.key === "Tab") {
        const items = [...root.querySelectorAll("button")];
        if (!items.length) return;
        const i = items.indexOf(root.activeElement);
        e.preventDefault();
        items[(i + (e.shiftKey ? -1 : 1) + items.length) % items.length].focus();
      }
    }
    document.addEventListener("keydown", onKey, true);

    root.append(el("style", {}, CSS), scrim);
    (document.body || document.documentElement).append(host);
    void scrim.offsetWidth; // lay out the starting state so the entrance transition runs
    scrim.classList.add("in");
    (data.queue ? foot.querySelector("button") : primary).focus({ preventScroll: true });
    last = performance.now();
    tick();
  };
})();
