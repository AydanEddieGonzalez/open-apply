// Run with: node --test tests/
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const { readTtf, subsetTtf } = await import("../src/lib/ttf.js");
const { resumeToPdf, loadBundledFonts, textWidth, bytesToBase64 } = await import("../src/lib/pdf.js");
const { pdfText } = await import("../src/lib/pdftext.js");

const root = new URL("../", import.meta.url);
const fetchBytes = async (p) => new Uint8Array(await readFile(new URL(p, root)));
const latin1 = (bytes) => Array.from(bytes, (b) => String.fromCharCode(b)).join("");
const RESUME = "Ada Lovelace\nada@x.io | 555-0100\n## Experience\n### Engineer | Acme | 2025\n- Built *churn* model in **Python** with SQL";

test("readTtf reads CMU Serif's metrics and WinAnsi widths", async () => {
  const f = readTtf(await fetchBytes("src/fonts/cmunrm.ttf"));
  assert.ok(f.unitsPerEm > 0);
  assert.ok(f.widths[65] > 0);
  assert.equal(f.widths.length, 256);
  assert.match(f.postscriptName, /^CMU/);
  assert.ok(f.gids[65] > 0);
});

test("readTtf refuses a CFF font", () => {
  const otto = new Uint8Array(64);
  otto.set([0x4f, 0x54, 0x54, 0x4f]);
  assert.throws(() => readTtf(otto), /not TrueType/);
});

test("a subset keeps the glyphs asked for and is much smaller", async () => {
  const bytes = await fetchBytes("src/fonts/cmunrm.ttf");
  const f = readTtf(bytes);
  const sub = subsetTtf(bytes, new Set([f.gids[65], f.gids[0xe9]]));
  assert.ok(sub.length < bytes.length / 4);
  const again = readTtf(sub);
  assert.equal(again.widths[65], f.widths[65]);
});

test("cmu embeds a subset TrueType font that reads back", async () => {
  await loadBundledFonts(fetchBytes);
  assert.ok(textWidth("Hello", 10, {}, "cmu") > 0);
  const bytes = resumeToPdf(RESUME, { font: "cmu" });
  const pdf = latin1(bytes);
  assert.match(pdf, /\/FontFile2/);
  assert.match(pdf, /\/BaseFont \/[A-Z]{6}\+CMU/);
  assert.match(pdf, /\/Subtype \/TrueType/);
  assert.ok(bytes.length < 200000, `PDF is ${bytes.length} bytes`);
  const text = await pdfText(bytesToBase64(bytes));
  assert.match(text.replace(/\s+/g, " "), /Built churn model in Python with SQL/);
});

test("a PDF in a standard font embeds nothing", () => {
  assert.doesNotMatch(latin1(resumeToPdf(RESUME)), /FontFile2/);
});
