// Run with: node --test tests/
import { test } from "node:test";
import assert from "node:assert/strict";

const { resumeToPdf, letterToPdf, textWidth, bytesToBase64 } = await import("../src/lib/pdf.js");
const { pdfText } = await import("../src/lib/pdftext.js");

const latin1 = (bytes) => Array.from(bytes, (b) => String.fromCharCode(b)).join("");

test("a bullet's italic text and link reach the PDF", () => {
  const pdf = latin1(resumeToPdf("Ada Lovelace\n## Experience\n### Engineer | Acme | 2025\n- Built *fast* tools, see [site](https://a.dev)"));
  assert.match(pdf, /\/Helvetica-Oblique/);
  assert.match(pdf, /\/Subtype \/Link/);
  assert.match(pdf, /\/URI \(https:\/\/a\.dev\)/);
});

test("Times italic has its own widths; Helvetica oblique matches upright", () => {
  assert.notEqual(textWidth("Roman", 10, { italic: true }, "times"), textWidth("Roman", 10, {}, "times"));
  assert.equal(textWidth("Hello", 10, { italic: true }, "helvetica"), textWidth("Hello", 10, {}, "helvetica"));
  assert.equal(textWidth("Hello", 10, true, "times"), textWidth("Hello", 10, { bold: true }, "times"));
});

test("escaped marks print literally and add no italic font", () => {
  const pdf = latin1(resumeToPdf("Ada\n## Skills\n- \\*literal\\* and \\_\\_init\\_\\_"));
  assert.doesNotMatch(pdf, /Oblique|Italic/);
  assert.match(pdf, /\*literal\*/);
});

test("underline draws a line under the run", () => {
  const plain = latin1(resumeToPdf("Ada\n## Skills\n- SQL"));
  const under = latin1(resumeToPdf("Ada\n## Skills\n- __SQL__"));
  const lines = (s) => (s.match(/ l S/g) || []).length;
  assert.equal(lines(under), lines(plain) + 1);
});

test("text with marks reads back as plain words in order", async () => {
  const pdf = resumeToPdf("Ada Lovelace\n## Experience\n### Engineer | Acme | 2025\n- Built **churn** model in *Python* with __SQL__");
  const text = await pdfText(bytesToBase64(pdf));
  assert.match(text.replace(/\s+/g, " "), /Built churn model in Python with SQL/);
  assert.doesNotMatch(text, /\*\*|__/);
});

test("a letter paragraph keeps bold and links", () => {
  const pdf = latin1(letterToPdf("Ada Lovelace\nada@x.io\n\nDear Team,\n\nI built **this** at [Acme](https://acme.io).\n\nSincerely,\nAda Lovelace", { template: "modern" }));
  assert.match(pdf, /\/URI \(https:\/\/acme\.io\)/);
  assert.doesNotMatch(pdf, /\*\*this\*\*/);
});
