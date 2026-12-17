// Chrome's built-in AI (no-key AI) on OpenApply's pages: the "less accurate" note on what it made,
// and Settings' box that shows its state and turns it on. Plain DOM, so the dashboard and the side
// panel can both use it. The model download needs a click on a page (Chrome's rule), so Turn on
// is the only place it starts. Pages record what they saw in storage (aiLocal) for the others.

import { localAvailability, LOCAL_OPTIONS, NOTE } from "../lib/localai.js";
import { setAiLocal } from "../lib/storage.js";

const SETTINGS_URL = () => chrome.runtime.getURL("src/app/app.html#profile/settings");

function el(tag, props = {}, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === "class") e.className = v;
    else if (k.startsWith("on")) e.addEventListener(k.slice(2), v);
    else e.setAttribute(k, v);
  }
  for (const k of kids.flat()) if (k != null && k !== false) e.append(k);
  return e;
}

// "Made with Chrome's built-in AI, which is less accurate than an API key. Add a key"
export function localNote({ newTab = false } = {}) {
  const link = el("a", { href: SETTINGS_URL(), ...(newTab ? { target: "_blank", rel: "noopener" } : {}) }, "Add a key");
  return el("p", { class: "local-note" }, NOTE + " ", link);
}

// Checks the model's state on this page and records it. Returns the state.
export async function refreshAiLocal() {
  const state = await localAvailability();
  await setAiLocal(state).catch(() => {});
  return state;
}

const TEXT = {
  downloadable: "Free and private, less accurate than a key",
  downloading: "Downloading…",
};

// Settings' row: only while there's something to do (Turn on, or the download under way). Once it's
// on, or on a computer that can't run it, the row stays hidden. onState(state) on every check, and
// onChange(state) after Turn on, so the page can redraw what depends on it.
export function localAiBox({ onChange = () => {}, onState = () => {} } = {}) {
  const status = el("div", { class: "set-sub" }, "");
  const btn = el("button", { class: "btn", type: "button", hidden: "" }, "Turn on");
  const box = el("div", { class: "setting-row local-ai-row", "data-tour": "local-ai", hidden: "" },
    el("div", { class: "grow" }, el("strong", {}, "Use Chrome's built-in AI"), status), btn);
  const show = (state, pct) => {
    onState(state);
    status.textContent = state === "downloading" && pct != null ? `Downloading… ${pct}%` : TEXT[state] || "";
    if (state === "downloadable" || state === "downloading") box.removeAttribute("hidden");
    else box.setAttribute("hidden", "");
    if (state === "downloadable") btn.removeAttribute("hidden");
    else btn.setAttribute("hidden", "");
  };
  btn.addEventListener("click", async () => {
    btn.disabled = true;
    show("downloading", 0);
    try {
      // Chrome starts the download on the first create(), and only during a click.
      const session = await globalThis.LanguageModel.create({
        ...LOCAL_OPTIONS,
        monitor(m) {
          m.addEventListener("downloadprogress", (e) => show("downloading", Math.round((e.loaded || 0) * 100)));
        },
      });
      session.destroy?.();
    } catch (e) {
      status.textContent = "Couldn't turn it on: " + (e?.message || e);
      btn.disabled = false;
      return;
    }
    const state = await refreshAiLocal();
    show(state);
    btn.disabled = false;
    onChange(state);
  });
  refreshAiLocal().then((state) => show(state));
  return box;
}
