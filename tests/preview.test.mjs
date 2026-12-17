// Page previews (src/app/paper.js) draw from the same layout as the PDF: resumePages / letterPages.
import test from "node:test";
import assert from "node:assert/strict";
import { resumePages, letterPages, renderResume, fromWinAnsi } from "../src/lib/pdf.js";
import { resumeDoc } from "../src/lib/resume-doc.js";

const view = {
  firstName: "Jordan", lastName: "Rivera", email: "jordan@example.com",
  experience: Array.from({ length: 8 }, (_, i) => ({ title: "Intern " + i, company: "Contoso", start: "Sep 2026", end: "Present", bullets: ["Built a pipeline in Python over three public APIs and fixed rate-limit bottlenecks"] })),
};

test("a resume preview lays out at the PDF's size and page count", () => {
  for (const template of ["jakes", "classic", "modern", "compact", "minimal"]) {
    const doc = resumeDoc(view);
    const pdf = renderResume(doc, { template });
    const pre = resumePages(doc, { template });
    assert.equal(pre.pages.length, pdf.pages, template);
    assert.equal(pre.size, pdf.size, template);
    assert.ok(pre.pages[0].some((o) => o.kind === "text" || o.kind === "runs"), template);
  }
});

test("a letter preview has the letter's header and paragraphs", () => {
  const { pages } = letterPages("Jordan Rivera\njordan@example.com\n\nDecember 16, 2026\n\nDear Contoso Hiring Team,\n\nI am applying.\n\nSincerely,\nJordan Rivera", { template: "modern" });
  const text = pages[0].map((o) => o.s || (o.runs || []).map((r) => r.text).join("")).join(" ");
  assert.match(text, /Jordan Rivera/);
  assert.match(text, /I am applying\./);
});

test("text from the layout reads back as Unicode", () => {
  assert.equal(fromWinAnsi("\x95 Sep \x96 Present"), "\u2022 Sep \u2013 Present");
});
