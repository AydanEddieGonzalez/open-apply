// The Workday page-side helper (workday-main.js) and the adapter's use of it: searches run through
// the box's React onKeyDown, picks through the result's onClick. Loaded into a small fake page whose
// widgets only have React handlers (no DOM listeners), like Workday's own.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const registry = [];
let results = [];
const doc = new EventTarget();
doc.querySelector = (sel) => {
  const m = sel.match(/data-oa-target="([^"]+)"/);
  return m ? registry.find((e) => e.dataset.oaTarget === m[1]) || null : null;
};
doc.querySelectorAll = (sel) => (/promptOption|role='option'/.test(sel) ? results : []);
globalThis.window = globalThis;
globalThis.document = doc;
globalThis.location = { host: "acme.wd5.myworkdayjobs.com", pathname: "/External/job/X_1/apply", href: "https://acme.wd5.myworkdayjobs.com/External/job/X_1/apply" };
for (const name of ["FocusEvent", "KeyboardEvent", "InputEvent", "MouseEvent"]) globalThis[name] ||= class extends Event {};
globalThis.HTMLInputElement ||= class {};
globalThis.chrome = { storage: { local: { get: async () => ({}), set: async () => {} } } };
for (const f of ["src/content/core.js", "src/content/adapters/workday.js", "src/content/workday-main.js"]) new Function(fs.readFileSync(f, "utf8"))();
const OA = globalThis.OA;
const wd = OA.adapters.find((a) => a.name === "workday");
OA.isVisible = () => true;
OA.sleep = () => new Promise((r) => setTimeout(r, 1));

const el = (text = "", props = null, parent = null) => {
  const e = {
    innerText: text, dataset: {}, parentElement: parent, value: "", tagName: "INPUT",
    getAttribute: () => null, closest: () => null, querySelector: () => null, contains: (x) => x === e,
    // For the give-up path (it clears the box and presses Escape the ordinary way).
    addEventListener() {}, removeEventListener() {}, dispatchEvent: () => true, focus() {}, blur() {},
  };
  if (props) e.__reactProps$test = props;
  registry.push(e);
  return e;
};

test("the helper searches like a person (click into the box, type, Enter down and up), and walks up to a row's onClick", () => {
  const calls = [];
  const wrapper = el("", { onFocus: () => calls.push(["wrapper focus"]), onClick: () => calls.push(["wrapper click"]) });
  const mid = el("", null, wrapper);
  const box = el("", {
    onChange: (e) => calls.push(["change", e.target.value]),
    onKeyDown: (e) => calls.push(["keydown", e.target.value, e.key, e.keyCode]),
    onKeyUp: (e) => calls.push(["keyup", e.key]),
    onMouseDown: () => calls.push(["box mousedown (wrong)"]),
  }, mid);
  const r = OA.mainCall("key", box, { text: "Python", key: "Enter" });
  assert.deepEqual([r?.ok, r?.how], [true, "react"]);
  assert.deepEqual(calls, [["wrapper focus"], ["wrapper click"], ["change", "Python"], ["keydown", "Python", "Enter", 13], ["keyup", "Enter"]], "the same steps that searched on a live Workday form");
  let clicked = 0;
  const row = el("Python", { onClick: () => clicked++ });
  const text = el("Python", null, row);
  assert.equal(OA.mainCall("click", text)?.ok, true);
  assert.equal(clicked, 1, "the row's handler, found from the text inside it");
  assert.equal(OA.mainCall("click", el("plain"))?.how, "no-react", "a widget without React handlers says so (the old way is used)");
});

// A skills box like Workday's: Enter on its React handler searches; a result's onClick adds a pill.
function skillsBox(catalog, { autoPick = false, loadingMs = 0 } = {}) {
  const chips = [];
  const wrap = { querySelectorAll: (s) => (/selectedItem/.test(s) ? chips : []), querySelector: () => null };
  const addChip = (t) => {
    const chip = el(t);
    const del = el("", { onClick: () => chips.splice(chips.indexOf(chip), 1) });
    chip.querySelector = () => del;
    chips.push(chip);
    results = [];
  };
  const searches = [];
  // Like live Workday: onChange keeps what's typed, and Enter searches that (not the event's text).
  let typed = "";
  const inp = el("", {
    onChange: (e) => (typed = String(e.target.value)),
    onKeyDown: (e) => {
      if (e.key !== "Enter") return;
      const q = typed.toLowerCase();
      searches.push(q);
      const hits = catalog.filter((c) => c.toLowerCase().includes(q));
      const answer = () => {
        if (autoPick && hits.length === 1) return addChip(hits[0]); // Workday adds a lone result by itself
        results = hits.length ? hits.map((c) => el(c, { onClick: () => addChip(c) })) : [el("No Items.")];
      };
      // The search is a server request: "No Items." shows until it answers.
      if (loadingMs) {
        results = [el("No Items.")];
        setTimeout(answer, loadingMs);
      } else answer();
    },
  });
  return { inp, wrap, chips, searches };
}

test("skills: the search runs through Workday's handler and the matching result is picked through its own", async () => {
  const { inp, wrap, chips, searches } = skillsBox(["Python", "Python 2", "PyTorch"]);
  assert.equal(await wd.addPromptValue(inp, wrap, "Python", { strict: true }), true);
  assert.deepEqual(searches, ["python"], "searched once, with the text");
  assert.deepEqual(chips.map((c) => c.innerText), ["Python"]);
});

test("skills: \"No Items.\" is no result, and a near match is never picked", async () => {
  const box = skillsBox(["React Native"]);
  const t0 = Date.now();
  assert.equal(await wd.addPromptValue(box.inp, box.wrap, "Rust", { strict: true }), false);
  assert.ok(Date.now() - t0 < 5000, "gave up once \"No Items.\" stayed 3 seconds, not after the whole wait");
  assert.equal(await wd.addPromptValue(box.inp, box.wrap, "React", { strict: true }), false);
  assert.deepEqual(box.chips, [], "\"React Native\" isn't \"React\"");
  // A single answer (not a list) never takes "No Items." as its lone result either.
  results = [];
  const one = skillsBox([]);
  assert.equal(await wd.addPromptValue(one.inp, one.wrap, "LinkedIn"), false);
});

test("skills: a different skill Workday added on its own is taken off again", async () => {
  const box = skillsBox(["React Native"], { autoPick: true });
  assert.equal(await wd.addPromptValue(box.inp, box.wrap, "React", { strict: true }), false);
  assert.deepEqual(box.chips, [], "removed through its pill's delete button");
  const ok = skillsBox(["Python"], { autoPick: true });
  assert.equal(await wd.addPromptValue(ok.inp, ok.wrap, "Python", { strict: true }), true, "the right one stays");
  assert.deepEqual(ok.chips.map((c) => c.innerText), ["Python"]);
});

test("skills: \"No Items.\" while Workday's server is still answering isn't taken as the answer", async () => {
  results = [];
  const box = skillsBox(["SQL", "Structured Query Language (SQL)", "U-SQL"], { loadingMs: 1500 });
  assert.equal(await wd.addPromptValue(box.inp, box.wrap, "SQL", { strict: true }), true);
  assert.deepEqual(box.chips.map((c) => c.innerText), ["SQL"]);
});
