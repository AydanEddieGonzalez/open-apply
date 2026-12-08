// Look-alike application pages for unknown job sites (tests/fixtures/sites) and their answer keys,
// which tests/generic_bench.py runs the generic autofill against. These checks keep the keys
// well-formed, the coverage spread complete, and the pages free of real names and personal data.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const DIR = "tests/fixtures/sites";
const KINDS = new Set(["text", "textarea", "select", "radio", "checkbox", "file", "combobox", "date", "aria-combobox", "aria-listbox", "aria-radio", "aria-checkbox", "aria-switch", "input-in"]);
const SOURCES = new Set(["rule", "ai", "user"]);
const TAGS = [
  "no-form", "shadow-root", "same-origin-iframe", "aria-combobox", "aria-haspopup-listbox", "aria-radiogroup",
  "aria-checkbox-consent", "aria-switch", "date-native", "date-three-part", "label-bare-div", "label-describedby",
  "label-section-generic", "label-section-applicant", "label-section-date", "other-person-name", "decoy-search",
  "decoy-newsletter", "decoy-login", "aria-no-match", "date-unparseable",
  "aria-slow-close", "aria-combo-with-toggle", "aria-combobox-inner-button", "aria-hidden-input",
];
const SYSTEMS = ["icims", "smartrecruiters", "workable", "bamboohr", "jobvite", "oracle", "taleo"];

const files = fs.existsSync(DIR) ? fs.readdirSync(DIR) : [];
const keys = files.filter((f) => f.endsWith(".json") && f !== "floors.json").map((f) => ({ file: f, key: JSON.parse(fs.readFileSync(path.join(DIR, f), "utf8")) }));
const pages = files.filter((f) => f.endsWith(".html"));

test("there are answer keys", () => {
  assert.ok(keys.length >= 7, `found ${keys.length} keys`);
});

for (const { file, key } of keys) {
  test(`${file}: key shape`, () => {
    for (const k of ["system", "copied", "page", "area", "submit", "thanks"]) assert.ok(key[k], `missing ${k}`);
    assert.match(key.copied, /^\d{4}-\d{2}-\d{2}$/);
    assert.ok(Array.isArray(key.fields) && key.fields.length >= 8, "needs 8+ fields");
    assert.ok(Array.isArray(key.covers), "covers must be a list");
    for (const f of key.fields) {
      const id = f.sel || JSON.stringify(f);
      assert.ok(f.sel && f.kind && f.expect !== undefined, `${id}: sel, kind, expect`);
      assert.ok(KINDS.has(f.kind), `${id}: kind ${f.kind}`);
      if (f.expect !== "leave") assert.ok(SOURCES.has(f.source), `${id}: source`);
      if (f.source === "ai" && f.expect !== "leave") assert.ok(f.label, `${id}: an ai field needs a label for the mock`);
    }
  });

  test(`${file}: page exists and its header names the system and date`, () => {
    const p = path.join(DIR, key.page);
    assert.ok(fs.existsSync(p), `${key.page} missing`);
    const head = fs.readFileSync(p, "utf8").slice(0, 400);
    assert.ok(head.includes(key.system), `header lacks "${key.system}"`);
    assert.ok(head.includes(key.copied), `header lacks ${key.copied}`);
  });

  test(`${file}: ai labels are distinct`, () => {
    const ai = key.fields.filter((f) => f.source === "ai").map((f) => f.label.toLowerCase());
    for (const a of ai) for (const b of ai) if (a !== b) assert.ok(!b.includes(a), `"${a}" is inside "${b}"`);
  });
}

test("every coverage tag appears in some key", () => {
  const seen = new Set(keys.flatMap(({ key }) => key.covers || []));
  const missing = TAGS.filter((t) => !seen.has(t));
  assert.deepEqual(missing, []);
});

test("pages carry no personal data, images, or real system names in attributes", () => {
  assert.ok(pages.length >= 7, `found ${pages.length} pages`);
  const attr = new RegExp(String.raw`\b(class|id|src|href)\s*=\s*["'][^"']*(${SYSTEMS.join("|")})`, "i");
  for (const f of pages) {
    const html = fs.readFileSync(path.join(DIR, f), "utf8");
    for (const bad of ["@gmail.com", "linkedin.com/in/", "<img"]) assert.ok(!html.toLowerCase().includes(bad), `${f} contains ${bad}`);
    assert.ok(!attr.test(html), `${f} has a system name in an attribute: ${html.match(attr)?.[0]}`);
  }
});

test("same-origin iframes point at fixture pages that exist", () => {
  for (const f of pages) {
    const html = fs.readFileSync(path.join(DIR, f), "utf8");
    for (const m of html.matchAll(/<iframe[^>]*\bsrc="\/sites\/([^"]+)"/g)) assert.ok(fs.existsSync(path.join(DIR, m[1])), `${f}: ${m[1]} missing`);
  }
});
