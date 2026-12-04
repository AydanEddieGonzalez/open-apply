import test from "node:test";
import assert from "node:assert/strict";
import { deflateSync } from "node:zlib";
import { detectResumeFont } from "../src/lib/fonts.js";
import { resumeToPdf, letterToPdf, textWidth } from "../src/lib/pdf.js";

const b64 = (s) => Buffer.from(s, "latin1").toString("base64");
const font = (name, extra = "") => `<< /Type /Font /Subtype /TrueType /BaseFont /${name} ${extra}>>`;
const plainPdf = (...dicts) => b64("%PDF-1.7\n" + dicts.map((d, i) => `${i + 1} 0 obj\n${d}\nendobj\n`).join("") + "%%EOF\n");

// Font dicts packed into a compressed object stream, as Word and Chrome write them.
function objStmPdf(...dicts) {
  const body = Buffer.from(dicts.join("\n"), "latin1");
  const data = deflateSync(body);
  const head = `%PDF-1.7\n5 0 obj\n<< /Type /ObjStm /N ${dicts.length} /First 0 /Filter /FlateDecode /Length ${data.length} >>\nstream\n`;
  return Buffer.concat([Buffer.from(head, "latin1"), data, Buffer.from("\nendstream\nendobj\n%%EOF\n", "latin1")]).toString("base64");
}

test("detects a serif resume from a plain font dict (subset prefix, PSMT suffix)", async () => {
  const r = await detectResumeFont(plainPdf(font("ABCDEF+TimesNewRomanPSMT"), font("ABCDEG+TimesNewRomanPS-BoldMT")));
  assert.deepEqual(r, { family: "times", name: "TimesNewRoman" });
});

test("reads fonts inside compressed object streams", async () => {
  assert.equal((await detectResumeFont(objStmPdf(font("QWERTY+Garamond"), font("QWERTZ+Garamond-Bold")))).family, "times");
  assert.equal((await detectResumeFont(objStmPdf(font("AAAAAA+Calibri")))).family, "helvetica");
});

test("icon fonts don't outvote the body font", async () => {
  const r = await detectResumeFont(plainPdf(font("Symbol"), font("Wingdings-Regular"), font("FontAwesome"), font("ABCDEF+Georgia")));
  assert.equal(r.family, "times");
});

test("decodes #xx escapes and LaTeX font names", async () => {
  assert.equal((await detectResumeFont(plainPdf(font("Book#20Antiqua")))).family, "times");
  assert.equal((await detectResumeFont(plainPdf(font("XYZABC+CMR10"), font("XYZABD+CMBX12")))).family, "times");
  assert.equal((await detectResumeFont(plainPdf(font("Consolas")))).family, "courier");
});

test("unknown names fall back to the FontDescriptor flags", async () => {
  const r = await detectResumeFont(plainPdf(font("ABCDEF+Zzyzx"), "<< /Type /FontDescriptor /FontName /ABCDEF+Zzyzx /Flags 34 >>"));
  assert.equal(r.family, "times");
});

test("no fonts, junk, or nothing uploaded keeps Helvetica", async () => {
  assert.equal((await detectResumeFont("")).family, "helvetica");
  assert.equal((await detectResumeFont(b64("not a pdf"))).family, "helvetica");
  assert.equal((await detectResumeFont(plainPdf(font("ABCDEF+Zzyzx")))).family, "helvetica");
});

test("a broken compressed stream is skipped, not fatal", async () => {
  const bad = b64("%PDF-1.7\n1 0 obj\n<< /Type /ObjStm /Filter /FlateDecode /Length 5 >>\nstream\nxxxxx\nendstream\nendobj\n" + `2 0 obj\n${font("Cambria")}\nendobj\n`);
  assert.equal((await detectResumeFont(bad)).family, "times");
});

test("resumeToPdf and letterToPdf draw in the chosen family", () => {
  const text = "Jane Doe\njane@x.com\n## Experience\n### Engineer | Acme | 2020 - 2024\n- Built things";
  const fonts = (bytes) => Buffer.from(bytes).toString("latin1").match(/\/BaseFont \/[\w-]+/g);
  assert.deepEqual(fonts(resumeToPdf(text, { font: "times" })), ["/BaseFont /Times-Roman", "/BaseFont /Times-Bold"]);
  assert.deepEqual(fonts(resumeToPdf(text, { font: "courier" })), ["/BaseFont /Courier", "/BaseFont /Courier-Bold"]);
  assert.deepEqual(fonts(resumeToPdf(text)), ["/BaseFont /Helvetica", "/BaseFont /Helvetica-Bold"]);
  assert.deepEqual(fonts(letterToPdf("Dear team,\n\nHello.", { font: "times" })), ["/BaseFont /Times-Roman", "/BaseFont /Times-Bold"]);
});

test("widths come from each font's own metrics, accents included", () => {
  assert.equal(textWidth("Ag", 1000, false, "helvetica"), 667 + 556);
  assert.equal(textWidth("Ag", 1000, false, "times"), 722 + 500);
  assert.equal(textWidth("Ag", 1000, true, "times"), 722 + 500);
  assert.equal(textWidth("Ag", 1000, false, "courier"), 1200);
  assert.equal(textWidth("\xe9", 1000, false, "times"), 444); // é
  assert.equal(textWidth("\x95", 1000, false, "times"), 350); // bullet
});
