// Site report ("Didn't work on this page?"): the form outline holds field shapes and what OpenApply
// did to each field, never a value. core.js is a classic script, loaded into a minimal fake window.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { outlineFileName, outlinePreview, feedbackEmail } from "../src/lib/feedback.js";

test("file name, preview, and attachment line", () => {
  assert.equal(outlineFileName("boards.greenhouse.io", new Date(2026, 11, 10)), "openapply-form-boards.greenhouse.io-2026-12-10.json");
  assert.deepEqual(outlinePreview({ fields: [{ label: "First Name", type: "text", status: "changed" }, { label: "", type: "file", status: "empty" }] }), ["First Name · text · changed", "(no label) · file · empty"]);
  assert.equal(feedbackEmail({ message: "x", details: ["d"], attachment: "f.json" }).body, "x\nForm outline attached: f.json\n\n---\nd");
  assert.equal(feedbackEmail({ message: "x", details: ["d"] }).body, "x\n\n---\nd");
});

globalThis.window = globalThis;
globalThis.document = { querySelector: () => null, querySelectorAll: () => [] };
globalThis.location = { host: "example.com", href: "https://example.com/" };
globalThis.chrome = { storage: { local: { get: async () => ({}), set: async () => {} } } };
new Function(fs.readFileSync("src/content/core.js", "utf8"))();
const OA = globalThis.OA;

const fake = (value, extra = {}) => ({ value, getAttribute: () => null, closest: () => null, ...extra });
const SALT = "s1";
const fp = (v) => OA.reportFingerprint(v, SALT);
const META = { version: "0.2.0", host: "boards.greenhouse.io", path: "/acme/jobs/1", adapter: "greenhouse", generic: false, step: "", multiStep: false, reviewStep: false };
const outline = (fields, track = new Map()) => OA.formOutline(fields, { track, salt: SALT, meta: META });

test("scrubs labels", () => {
  assert.equal(OA.scrubReportText("Is jdoe@x.com correct? Call +1 (555) 010-0199, id 4012345"), "Is [email] correct? Call [phone], id [number]");
});

test("fingerprint is stable and salted", () => {
  assert.equal(fp("x"), fp("x"));
  assert.equal(fp(" Aydan "), fp("aydan"));
  assert.notEqual(OA.reportFingerprint("x", "s2"), fp("x"));
  assert.match(fp("x"), /^[0-9a-f]{8}$/);
});

test("statuses", () => {
  const a = { kind: "text", label: "First Name *", el: fake("Aydan") };
  const b = { kind: "textarea", label: "Why us?", el: fake("I edited this") };
  const c = { kind: "text", label: "Prefilled", el: fake("site value") };
  const d = { kind: "text", label: "Required empty", required: true, el: fake("") };
  const track = new Map([[a.el, { how: "filled", fp: fp("Aydan") }], [b.el, { how: "ai", fp: fp("AI answer") }]]);
  const o = outline([a, b, c, d], track);
  assert.deepEqual(o.fields.map((f) => f.status), ["filled", "changed", "prefilled", "missing"]);
  assert.equal(o.fields[0].label, "First Name");
  assert.equal(o.v, 1);
  assert.equal(o.openapply, "0.2.0");
  assert.equal(o.adapter, "greenhouse");
});

test("cleared field is changed", () => {
  const a = { kind: "text", label: "Email", el: fake("") };
  const o = outline([a], new Map([[a.el, { how: "filled", fp: fp("a@b.co") }]]));
  assert.equal(o.fields[0].status, "changed");
});

test("combobox has no options", () => {
  const o = outline([{ kind: "combobox", label: "School", options: ["Berkeley"], el: fake("") }]);
  assert.equal(o.fields[0].search, true);
  assert.equal("options" in o.fields[0], false);
  assert.equal(o.fields[0].type, "combobox");
});

test("options capped and scrubbed", () => {
  const options = ["a@b.co", ...Array.from({ length: 79 }, (_, i) => `Option ${i}`)];
  const el = fake("", { selectedIndex: -1, options: [] });
  const o = outline([{ kind: "select", label: "Pick", options, el }]);
  assert.equal(o.fields[0].options.length, 60);
  assert.equal(o.fields[0].options[0], "[email]");
});

test("types", () => {
  const o = outline([
    { kind: "text", inputType: "email", label: "E", el: fake("") },
    { kind: "text", inputType: "search", label: "S", el: fake("") },
    { kind: "file", label: "Resume", el: fake("", { files: [] }) },
    { kind: "weird", label: "W", el: fake("") },
  ]);
  assert.deepEqual(o.fields.map((f) => f.type), ["email", "text", "file", "other"]);
});

test("password and honeypot skipped", () => {
  const o = outline([
    { kind: "text", inputType: "password", label: "Password", el: fake("hunter2") },
    { kind: "text", label: "", name: "honey_pot", el: fake("") },
    { kind: "text", label: "City", el: fake("") },
  ]);
  assert.deepEqual(o.fields.map((f) => f.label), ["City"]);
});

test("no values anywhere", () => {
  const a = { kind: "text", label: "First Name", el: fake("Aydan") };
  const b = { kind: "text", inputType: "email", label: "Email", el: fake("aydan@example.com") };
  const c = { kind: "textarea", label: "Why Acme?", el: fake("I love Acme") };
  const track = new Map([[a.el, { how: "filled", fp: fp("Aydan") }], [c.el, { how: "ai", fp: fp("I love Acme") }]]);
  const s = JSON.stringify(outline([a, b, c], track));
  for (const v of ["Aydan", "aydan@example.com", "I love Acme"]) assert.ok(!s.includes(v), v);
});

test("host, path, and step are scrubbed", () => {
  const o = OA.formOutline([], { track: new Map(), salt: SALT, meta: { ...META, path: "/apply/jdoe@x.com/4012345", step: "Hi 555-010-0199" } });
  assert.equal(o.path, "/apply/[email]/[number]");
  assert.equal(o.step, "Hi [phone]");
});

test("a label holding the picked value doesn't leak it", () => {
  const btn = fake("", { textContent: "Bachelor of Science" });
  const o = outline([{ kind: "select", label: "Degree Bachelor of Science Required", el: btn, hasValue: () => true }]);
  assert.ok(!JSON.stringify(o).includes("Bachelor"), o.fields[0].label);
  const aria = { kind: "radio", label: "Gender Female", el: fake(""), hasValue: () => true, shownText: () => "Female" };
  assert.ok(!JSON.stringify(outline([aria])).includes("Female"));
  const no = { kind: "radio", label: "Notice period: can you start now? No", el: fake(""), hasValue: () => true, shownText: () => "No" };
  assert.equal(outline([no]).fields[0].label, "Notice period: can you start now?");
});

test("widget fields read changed from what they show", () => {
  const btn = fake("", { textContent: "Male" });
  const f = { kind: "select", label: "Gender", el: btn, hasValue: () => true };
  const shown = { kind: "radio", label: "Veteran", el: fake(""), hasValue: () => true, shownText: () => "No" };
  const track = new Map([[btn, { how: "filled", fp: fp("Female") }], [shown.el, { how: "filled", fp: fp("Yes") }]]);
  assert.deepEqual(outline([f, shown], track).fields.map((x) => x.status), ["changed", "changed"]);
  const same = new Map([[btn, { how: "filled", fp: fp("Male") }], [shown.el, { how: "ai", fp: fp("No") }]]);
  assert.deepEqual(outline([f, shown], same).fields.map((x) => x.status), ["filled", "ai"]);
});

test("an upload the site took in stays filled", () => {
  const el = fake("", { files: [{}] });
  const f = { kind: "file", label: "Resume", el, hasValue: () => true };
  const track = new Map([[el, { how: "filled", fp: fp(OA.fieldValueText(f)) }]]);
  el.files = []; // the site emptied the input and shows the file itself
  assert.equal(outline([f], track).fields[0].status, "filled");
});
