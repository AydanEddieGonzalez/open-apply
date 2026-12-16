// Small DOM helpers shared by every view. No framework.

import { attachLogo } from "../lib/logos.js";

export function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  let value;
  for (const [k, v] of Object.entries(props || {})) {
    if (v == null || v === false) continue;
    if (k === "class") el.className = v;
    else if (k === "style" && typeof v === "object") for (const [sk, sv] of Object.entries(v)) el.style.setProperty(sk.replace(/[A-Z]/g, (c) => "-" + c.toLowerCase()), sv);
    else if (k.startsWith("on") && typeof v === "function") el.addEventListener(k.slice(2).toLowerCase(), v);
    else if (k === "html") el.innerHTML = v; // only ever used with our own icon strings
    else if (k === "value") value = v; // set after children so <select> options exist
    else if (k in el && typeof v !== "string") el[k] = v;
    else el.setAttribute(k, v === true ? "" : v);
  }
  append(el, children);
  if (value !== undefined) el.value = value;
  return el;
}

function append(el, children) {
  for (const c of children.flat(Infinity)) {
    if (c == null || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
}

// replaceChildren() that skips null / false like h() does. (The DOM's own version prints them as
// the text "null", which is what showed up above and below the Saved matches card.)
export function setChildren(el, ...children) {
  el.replaceChildren();
  append(el, children);
  return el;
}

export const $ = (sel, root = document) => root.querySelector(sel);

export const send = (type, payload = {}) =>
  chrome.runtime.sendMessage({ type, ...payload }).then((res) => {
    if (!res?.ok) throw new Error(res?.error || "Unknown error");
    return res.data;
  });

// ---------- Icons (24px stroke icons, drawn for this app) ----------
const P = {
  home: '<path d="M4 11 12 4l8 7v8a1 1 0 0 1-1 1h-4v-6h-6v6H5a1 1 0 0 1-1-1z"/>',
  matches: '<rect x="7" y="3" width="12" height="15" rx="2"/><path d="M5 7v12a2 2 0 0 0 2 2h9"/>',
  jobs: '<circle cx="11" cy="11" r="6.5"/><path d="m20 20-4.2-4.2"/>',
  autopilot: '<circle cx="12" cy="12" r="8.5"/><circle cx="12" cy="12" r="2"/><path d="M12 14v6.5M10 11.5 4 10M14 11.5l6-1.5"/>',
  tracker: '<path d="M6 3h12v18l-6-4.5L6 21z"/>',
  documents: '<path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5M9 13h6M9 17h4"/>',
  flame: '<path d="M12 21c-3.9 0-6.5-2.6-6.5-6.2 0-3.4 2.4-5.4 3.6-7.8.6 1.6 1.5 2.6 2.6 3.1C12 7 13 4.6 14.6 3c.4 3.4 3.9 5.6 3.9 11.2 0 3.9-2.6 6.8-6.5 6.8Z"/>',
  gear: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1Z"/>',
  left: '<path d="m15 6-6 6 6 6"/>',
  right: '<path d="m9 6 6 6-6 6"/>',
  down: '<path d="m6 9 6 6 6-6"/>',
  up: '<path d="m6 15 6-6 6 6"/>',
  pin: '<path d="M12 21s-6.5-5.6-6.5-11a6.5 6.5 0 0 1 13 0c0 5.4-6.5 11-6.5 11Z"/><circle cx="12" cy="10" r="2.3"/>',
  building: '<rect x="5" y="3" width="14" height="18" rx="1.5"/><path d="M9 7h2M13 7h2M9 11h2M13 11h2M10 21v-4h4v4"/>',
  check: '<path d="m5 12.5 4.5 4.5L19 7.5"/>',
  checkCircle: '<circle cx="12" cy="12" r="9"/><path d="m8 12.3 2.8 2.8L16.2 9.5"/>',
  bookmark: '<path d="M7 3.5h10v17l-5-3.8-5 3.8z"/>',
  more: '<circle cx="5" cy="12" r="1.3"/><circle cx="12" cy="12" r="1.3"/><circle cx="19" cy="12" r="1.3"/>',
  kebab: '<circle cx="12" cy="5" r="1.3"/><circle cx="12" cy="12" r="1.3"/><circle cx="12" cy="19" r="1.3"/>',
  x: '<path d="M6 6l12 12M18 6 6 18"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  pencil: '<path d="M4 20h4L19 9a2.8 2.8 0 0 0-4-4L4 16z"/>',
  trash: '<path d="M4 7h16M9 7V4.5h6V7M6.5 7l1 13h9l1-13"/>',
  star: '<path d="m12 4 2.4 5 5.4.6-4 3.7 1.1 5.4L12 16l-4.9 2.7 1.1-5.4-4-3.7 5.4-.6z"/>',
  upload: '<path d="M12 16V4M7 9l5-5 5 5M5 20h14"/>',
  briefcase: '<rect x="3.5" y="7" width="17" height="12.5" rx="2"/><path d="M9 7V5.5A1.5 1.5 0 0 1 10.5 4h3A1.5 1.5 0 0 1 15 5.5V7M3.5 12.5h17"/>',
  chart: '<path d="M5 20V12M10 20V6M15 20v-9M20 20V9"/>',
  user: '<circle cx="12" cy="8.5" r="3.8"/><path d="M4.5 20.5c1.2-3.6 4-5.3 7.5-5.3s6.3 1.7 7.5 5.3"/>',
  sparkle: '<path d="M12 3.5 13.8 9l5.7 1.8-5.7 1.9L12 18.5l-1.8-5.8L4.5 10.8 10.2 9z"/>',
  external: '<path d="M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5"/>',
  filter: '<path d="M4 6h16M7 12h10M10 18h4"/>',
  target: '<circle cx="12" cy="12" r="8.5"/><circle cx="12" cy="12" r="4.5"/><circle cx="12" cy="12" r="1"/>',
  list: '<path d="M9 6h11M9 12h11M9 18h11M4.5 6h.01M4.5 12h.01M4.5 18h.01"/>',
  clock: '<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/>',
  dollar: '<path d="M12 3v18M16.5 7.5c-.6-1.5-2.3-2.5-4.5-2.5-2.6 0-4.3 1.3-4.3 3.2 0 4.4 9 2.5 9 7 0 2-1.9 3.4-4.7 3.4-2.4 0-4.2-1.1-4.8-2.9"/>',
  shield: '<path d="M12 3.5 5 6v5.5c0 4.4 3 8 7 9.5 4-1.5 7-5.1 7-9.5V6z"/><path d="m9 12 2.2 2.2L15.5 10"/>',
  eye: '<path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z"/><circle cx="12" cy="12" r="2.8"/>',
  eyeOff: '<path d="M4 4l16 16"/><path d="M9.9 5.8A9 9 0 0 1 12 5.5c6 0 9.5 6.5 9.5 6.5a16 16 0 0 1-3 3.8M6.4 7.6A16 16 0 0 0 2.5 12S6 18.5 12 18.5a9 9 0 0 0 4-1"/>',
  copy: '<rect x="8.5" y="8.5" width="11" height="11" rx="2"/><path d="M15.5 8.5V6a1.5 1.5 0 0 0-1.5-1.5H6A1.5 1.5 0 0 0 4.5 6v8A1.5 1.5 0 0 0 6 15.5h2.5"/>',
  key: '<circle cx="8" cy="15" r="4"/><path d="m11 12 8.5-8.5M16 7l2.5 2.5"/>',
  mail: '<rect x="3.5" y="5.5" width="17" height="13" rx="2"/><path d="m4 7 8 6 8-6"/>',
  outreach: '<path d="M20.5 3.5 3.5 10.6l6.8 2.6 2.6 6.8z"/><path d="m10.3 13.2 4.4-4.4"/>',
  logo: "",
};

export function icon(name, cls = "") {
  return h("span", { class: "ic " + cls, "aria-hidden": "true", html: `<svg viewBox="0 0 24 24">${P[name] || ""}</svg>` });
}

export function logoMark(cls = "") {
  return h("img", { class: "logo-mark " + cls, src: "../icons/logo.svg", alt: "", "aria-hidden": "true" });
}

// Company tile: the company's icon when one is available (lib/logos.js), otherwise initials on
// a color picked from the name, so it's stable per company. url = the posting link, if known.
// logo: false keeps initials (e.g. schools, where a guessed ".com" would be wrong).
const LOGO_COLORS = ["#2f6f5e", "#3b5f9e", "#8a4f9e", "#a4543c", "#2f7d8c", "#7a6a2d", "#5a5f6e", "#9a3f62", "#4f7a34", "#3d4e8a"];
export function companyLogo(name, size = "", { url = "", logo = true } = {}) {
  const n = (name || "?").trim();
  let hash = 0;
  for (const c of n) hash = (hash * 31 + c.charCodeAt(0)) >>> 0;
  const words = n.split(/\s+/).filter((w) => /[A-Za-z0-9]/.test(w));
  const initials = (words.length > 1 ? words[0][0] + words[1][0] : n.slice(0, 2)).toUpperCase();
  const tile = h("div", { class: "co-logo " + size, style: { background: LOGO_COLORS[hash % LOGO_COLORS.length] }, "aria-hidden": "true" }, h("span", { class: "co-initials" }, initials));
  if (logo && name) attachLogo(tile, n, url);
  return tile;
}

export function initials(profile) {
  return ((profile.firstName || "")[0] || "") + ((profile.lastName || "")[0] || "") || "?";
}

// ---------- Formatting ----------
export function timeAgo(t) {
  if (!t) return "";
  const s = (Date.now() - t) / 1000;
  if (s < 3600) return "just now";
  if (s < 86400) return `${Math.floor(s / 3600)} hour${s < 7200 ? "" : "s"} ago`;
  const d = Math.floor(s / 86400);
  if (d < 30) return `${d} day${d === 1 ? "" : "s"} ago`;
  const m = Math.floor(d / 30);
  return `${m} month${m === 1 ? "" : "s"} ago`;
}

export const fmtDate = (t) => (t ? new Date(t).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" }) : "");

export function locationLabel(locs = []) {
  if (!locs.length) return "";
  if (locs.length === 1) return locs[0];
  return `${locs.length} locations`;
}

// Object URL for a one-off open or download, released after the browser has had time to use it.
export const REVOKE_AFTER_MS = 30000;
export function tempObjectUrl(blob) {
  const url = URL.createObjectURL(blob);
  setTimeout(() => URL.revokeObjectURL(url), REVOKE_AFTER_MS);
  return url;
}

export function base64ToBlobUrl(base64, type = "application/pdf") {
  const bin = atob(base64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return tempObjectUrl(new Blob([bytes], { type }));
}

export async function fileToBase64(file) {
  const buf = new Uint8Array(await file.arrayBuffer());
  let bin = "";
  for (let i = 0; i < buf.length; i += 0x8000) bin += String.fromCharCode(...buf.subarray(i, i + 0x8000));
  return btoa(bin);
}

export function downloadBase64(base64, name, type = "application/pdf") {
  const a = h("a", { href: base64ToBlobUrl(base64, type), download: name });
  a.click();
}

// ---------- Feedback ----------
let toastTimer;
export function toast(text, kind = "", ms) {
  let el = document.getElementById("toast");
  if (!el) {
    el = h("div", { id: "toast", role: "status" });
    document.body.append(el);
  }
  el.textContent = text;
  el.className = "show " + kind;
  clearTimeout(toastTimer);
  // Drop only "show" so the toast keeps its color while it slides back out.
  toastTimer = setTimeout(() => el.classList.remove("show"), ms || (kind === "err" ? 6000 : 2800));
}

// The button's own nodes are put back afterwards (not a copy of its HTML), so an icon or a child
// with its own handler keeps working.
export async function busy(btn, label, fn) {
  const old = [...btn.childNodes];
  btn.disabled = true;
  btn.textContent = label;
  try {
    return await fn();
  } catch (e) {
    toast(e.message, "err");
  } finally {
    btn.disabled = false;
    btn.replaceChildren(...old);
  }
}

// "Check email" (Home, Tracker): runs the Inbox check now, the same as Settings' "Check now", and
// says what it found. With Inbox check off it goes to Settings to turn it on (that needs Gmail
// access, which Chrome only grants from a click in Settings).
export function checkEmailButton(ctx) {
  const btn = h("button", { class: "btn", title: "Look for replies from companies you applied to" }, icon("mail", "sm"), "Check email");
  btn.onclick = () => {
    if (!ctx.store.settings.inboxCheck) {
      toast("Turn on Inbox check first. It reads replies from companies you applied to and updates your tracker.", "", 6000);
      return ctx.go("#profile/settings/inbox");
    }
    return busy(btn, "Checking…", async () => {
      const r = await send("inboxCheckNow");
      if (r?.error) return toast(r.error, "err");
      const found = r?.found || 0;
      const moved = r?.moved || 0;
      if (!found) return toast("No new replies from companies you applied to.", "ok");
      toast(`${found} ${found === 1 ? "reply" : "replies"} found` + (moved ? `. ${moved} ${moved === 1 ? "job" : "jobs"} moved in your tracker.` : ". Nothing to move."), "ok", 5000);
    });
  };
  return btn;
}

// Popover menu anchored to a button. items: [{ label, onClick, danger }]. heading: a short line above them.
// An item's onClick runs inside the click, so it may open a tab or a side panel.
export function menu(anchor, items, { heading = "" } = {}) {
  // Clicking the trigger of an open menu closes it.
  const open = document.querySelector(".menu");
  if (open) {
    open._close ? open._close() : open.remove();
    if (open._anchor === anchor) return;
  }
  // One way to close, so the document listener is always removed with the menu.
  const close = () => {
    m.remove();
    document.removeEventListener("mousedown", onDown);
  };
  const onDown = (e) => {
    if (!m.contains(e.target) && !anchor.contains(e.target)) close();
  };
  const m = h(
    "div",
    { class: "menu", role: "menu", "aria-label": heading || null },
    heading ? h("div", { class: "menu-head", "aria-hidden": "true" }, heading) : null,
    items.map((it) =>
      h("button", { role: "menuitem", class: it.danger ? "danger" : "", onclick: () => (close(), it.onClick()) }, it.label)
    )
  );
  m._close = close;
  m._anchor = anchor;
  document.body.append(m);
  const r = anchor.getBoundingClientRect();
  const left = Math.max(8, Math.min(r.right - m.offsetWidth, window.innerWidth - m.offsetWidth - 8));
  m.style.top = `${r.bottom + window.scrollY + 6}px`;
  m.style.left = `${left + window.scrollX}px`;
  m.style.transformOrigin = `${r.left + r.width / 2 - left}px top`; // grow out of the trigger

  m.querySelector("button")?.focus();
  setTimeout(() => m.isConnected && document.addEventListener("mousedown", onDown));
  m.addEventListener("keydown", (e) => e.key === "Escape" && (close(), anchor.focus()));
}

// Modal dialog. Returns the <dialog>; body is any node. actions: [{label, primary, onClick -> false to keep open}]
export function modal(title, body, actions = []) {
  const d = h(
    "dialog",
    { class: "modal" },
    h("div", { class: "modal-head" }, h("h2", {}, title), h("button", { class: "icon-btn", "aria-label": "Close", onclick: () => d.close() }, icon("x"))),
    h("div", { class: "modal-body" }, body),
    actions.length > 0 &&
      h(
        "div",
        { class: "modal-actions" },
        actions.map((a) =>
          h("button", {
            class: "btn " + (a.primary ? "primary" : ""),
            onclick: async () => {
              if ((await a.onClick?.()) !== false) d.close();
            },
          }, a.label)
        )
      )
  );
  d.addEventListener("close", () => d.remove());
  document.body.append(d);
  d.showModal();
  return d;
}

// The title row every page opens with: the same size and spacing on each page, so switching pages
// doesn't shift things around. heading: text or a node (Matches puts its For you / Saved menu there).
export function pageTitle(heading, sub, ...actions) {
  return h("div", { class: "page-title" },
    h("div", { class: "page-title-text" }, h("h1", {}, heading), sub ? h("p", { class: "muted" }, sub) : null),
    actions.length ? h("div", { class: "page-title-actions" }, actions) : null
  );
}

// Labeled input helper for forms.
export function field(label, input, cls = "") {
  return h("label", { class: "field " + cls }, h("span", {}, label), input);
}

export function toggleSwitch(checked, onChange, labelText) {
  const input = h("input", { type: "checkbox", checked, onchange: (e) => onChange(e.target.checked) });
  return h("label", { class: "switch" }, input, h("span", { class: "sw", "aria-hidden": "true" }), labelText ? h("span", { class: "sr" }, labelText) : null);
}

// Chips editor for string lists (skills, roles, locations).
export function chipsInput(values, onChange, placeholder = "Type and press Enter") {
  const list = [...values];
  const wrap = h("div", { class: "chips-input" });
  const input = h("input", { placeholder });
  const render = () => {
    wrap.replaceChildren(
      ...list.map((v, i) =>
        h("span", { class: "chip" }, v, h("button", { "aria-label": `Remove ${v}`, onclick: () => (list.splice(i, 1), onChange(list), render()) }, icon("x")))
      ),
      input
    );
  };
  input.addEventListener("keydown", (e) => {
    if ((e.key === "Enter" || e.key === ",") && input.value.trim()) {
      e.preventDefault();
      for (const v of input.value.split(",").map((s) => s.trim()).filter(Boolean)) if (!list.includes(v)) list.push(v);
      input.value = "";
      onChange(list);
      render();
      input.focus();
    } else if (e.key === "Backspace" && !input.value && list.length) {
      list.pop();
      onChange(list);
      render();
      input.focus();
    }
  });
  // Leaving the box keeps what was typed (clicking Save without pressing Enter), but doesn't pull
  // focus back into it the way an Enter press does.
  input.addEventListener("blur", () => {
    if (!input.value.trim()) return;
    for (const v of input.value.split(",").map((s) => s.trim()).filter(Boolean)) if (!list.includes(v)) list.push(v);
    input.value = "";
    onChange(list);
    render();
  });
  render();
  return wrap;
}
