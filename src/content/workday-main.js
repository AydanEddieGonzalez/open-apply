// Runs in the Workday page itself (manifest "world": "MAIN"), next to Workday's own scripts, so it
// can reach their React handlers. Workday's search boxes ignore typing from a content script (it
// lives in its own world): the search ran on an empty box and came back "No Items.". Calling the
// box's onKeyDown handler with the text, the way the open-source job_app_filler does, runs the search;
// calling a result's or a menu option's onClick handler picks it.
//
// It does only that, for OpenApply's content scripts, through DOM events:
//   document "oa-wd-req"  detail: JSON { id, op: "key" | "click", sel, text?, key? }
//   document "oa-wd-res"  detail: JSON { id, ok, how? }
// It never receives profile data as a whole, only the one text to search for, and touches only the
// element the selector names (OpenApply marks it with data-oa-id or data-oa-target first).
(() => {
  if (window.__oaWorkdayMain) return;
  window.__oaWorkdayMain = true;

  const propsOf = (el) => {
    for (const k in el) if (k.startsWith("__reactProps")) return el[k];
    return null;
  };
  // The element's own handler, or the nearest one above it (a result row's handler often sits on its
  // <li>, not on the text inside).
  const handlerUp = (el, name, levels = 5) => {
    for (let n = el, i = 0; n && i <= levels; n = n.parentElement, i++) {
      const fn = propsOf(n)?.[name];
      if (typeof fn === "function") return { fn, node: n };
    }
    return null;
  };
  const fakeEvent = (type, target, extra = {}) => ({
    type,
    target,
    currentTarget: target,
    bubbles: true,
    button: 0,
    buttons: 1,
    defaultPrevented: false,
    preventDefault() {
      this.defaultPrevented = true;
    },
    stopPropagation() {},
    persist() {},
    isDefaultPrevented() {
      return this.defaultPrevented;
    },
    isPropagationStopped: () => false,
    nativeEvent: { type, target },
    ...extra,
  });
  const KEYS = { Enter: 13, Tab: 9, Escape: 27 };

  const ops = {
    // Runs a search box's search the way a person does, step for step (checked on a live Workday form,
    // where this sent its skillsearch?search=... request and showed the results):
    //   click into the box: focus, and the wrapper's onFocus and onClick (multiselectInputContainer);
    //   type: the text goes in the box, then its onChange (Workday searches its own copy of the text);
    //   press Enter: onKeyDown, then onKeyUp.
    // onKeyDown alone, with the text only in the event, searched an empty box: "No Items.".
    key({ sel, text, key = "Enter" }) {
      const el = document.querySelector(sel);
      const down = el && handlerUp(el, "onKeyDown", 0);
      if (!down) return { ok: false, how: el ? "no-react" : "no-element" };
      try {
        el.focus({ preventScroll: true });
      } catch {}
      // The wrapper's handlers, never the box's own (its onMouseDown etc. aren't a click into it).
      const wrapFocus = el.parentElement && handlerUp(el.parentElement, "onFocus", 2);
      const wrapClick = el.parentElement && handlerUp(el.parentElement, "onClick", 2);
      if (wrapFocus) wrapFocus.fn(fakeEvent("focus", el));
      if (wrapClick) wrapClick.fn(fakeEvent("click", el));
      const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
      if (set) set.call(el, text);
      else el.value = text;
      const change = handlerUp(el, "onChange", 0);
      if (change) change.fn(fakeEvent("change", el));
      const keyInfo = { key, code: key, keyCode: KEYS[key] || 0, which: KEYS[key] || 0, charCode: 0 };
      down.fn(fakeEvent("keydown", el, keyInfo));
      handlerUp(el, "onKeyUp", 0)?.fn(fakeEvent("keyup", el, keyInfo));
      return { ok: true, how: change ? "react" : "react-keydown-only" };
    },
    // Picks a search result or a menu option: its onClick (or onMouseDown, for rows that pick on press).
    click({ sel }) {
      const el = document.querySelector(sel);
      if (!el) return { ok: false, how: "no-element" };
      const h = handlerUp(el, "onClick") || handlerUp(el, "onMouseDown");
      if (!h) return { ok: false, how: "no-react" };
      h.fn(fakeEvent("click", h.node));
      return { ok: true, how: "react" };
    },
  };

  document.addEventListener("oa-wd-req", (e) => {
    let req;
    try {
      req = JSON.parse(e.detail);
    } catch {
      return;
    }
    let res;
    try {
      res = ops[req.op] ? ops[req.op](req) : { ok: false, how: "unknown-op" };
    } catch (err) {
      res = { ok: false, how: "error: " + (err?.message || err) };
    }
    document.dispatchEvent(new CustomEvent("oa-wd-res", { detail: JSON.stringify({ id: req.id, ...res }) }));
  });
})();
