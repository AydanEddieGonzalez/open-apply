// Run with: node --test tests/
import { test } from "node:test";
import assert from "node:assert/strict";

const { parseMarks, toMarks, stripMarks, escapeMarks, safeHref } = await import("../src/lib/marks.js");

const plain = (runs) => runs.map((r) => r.text).join("");

test("parseMarks reads bold, italic and underline", () => {
  const runs = parseMarks("Built **churn** model in *Python* with __SQL__");
  assert.deepEqual(runs, [
    { text: "Built " },
    { text: "churn", bold: true },
    { text: " model in " },
    { text: "Python", italic: true },
    { text: " with " },
    { text: "SQL", underline: true },
  ]);
});

test("parseMarks reads safe links and leaves unsafe ones as text", () => {
  assert.deepEqual(parseMarks("[site](https://a.dev)"), [{ text: "site", href: "https://a.dev" }]);
  assert.deepEqual(parseMarks("[me](mailto:a@b.co)"), [{ text: "me", href: "mailto:a@b.co" }]);
  assert.deepEqual(parseMarks("[x](javascript:alert(1))"), [{ text: "[x](javascript:alert(1))" }]);
});

test("escaped text stays literal", () => {
  const s = "__init__ and *args [1] C++ a\\b";
  assert.equal(stripMarks(escapeMarks(s)), s);
  assert.deepEqual(parseMarks(escapeMarks(s)), [{ text: s }]);
});

test("unclosed marks are literal", () => {
  assert.deepEqual(parseMarks("a **b"), [{ text: "a **b" }]);
  assert.deepEqual(parseMarks("x * y"), [{ text: "x * y" }]);
  assert.deepEqual(parseMarks("[open](https://a"), [{ text: "[open](https://a" }]);
});

test("bold italic nests", () => {
  assert.deepEqual(parseMarks("***both***"), [{ text: "both", bold: true, italic: true }]);
  assert.deepEqual(parseMarks("**bold *and it* more**"), [
    { text: "bold ", bold: true },
    { text: "and it", bold: true, italic: true },
    { text: " more", bold: true },
  ]);
});

test("toMarks round-trips", () => {
  const samples = [
    "plain text",
    "Built **churn** model",
    "*Python* and __SQL__",
    "[site](https://a.dev) now",
    "***both*** words",
    "**bold *and it* more**",
    escapeMarks("__init__ [1] *args"),
    "mix **b** *i* __u__ [l](https://x.io)",
    "**[bold link](https://y.io)**",
    "trailing \\* star",
  ];
  for (const s of samples) assert.deepEqual(parseMarks(toMarks(parseMarks(s))), parseMarks(s), s);
});

test("stripMarks gives the plain words", () => {
  assert.equal(stripMarks("Built **churn** model in *Python* [here](https://a.dev)"), "Built churn model in Python here");
  assert.equal(plain(parseMarks("__u__ x")), stripMarks("__u__ x"));
});

test("safeHref allows https and mailto only", () => {
  assert.equal(safeHref("https://a.dev/x"), "https://a.dev/x");
  assert.equal(safeHref("mailto:a@b.co"), "mailto:a@b.co");
  assert.equal(safeHref("http://a.dev"), null);
  assert.equal(safeHref("javascript:alert(1)"), null);
  assert.equal(safeHref(" HTTPS://A.DEV "), "HTTPS://A.DEV");
});
