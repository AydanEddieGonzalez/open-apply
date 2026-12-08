// Run with: node --test tests/
import { test } from "node:test";
import assert from "node:assert/strict";
import { resumeToPdf, letterToPdf, parseResume } from "../src/lib/pdf.js";
import { parseJSONLoose } from "../src/lib/llm.js";

globalThis.chrome = { storage: { local: { get: async () => ({}), set: async () => {} } } };
const { jobKey } = await import("../src/lib/storage.js");

const SAMPLE = `Aydan Gonzalez
aydan@example.com | (555) 555-0100 | github.com/AydanEddieGonzalez
## Education
### B.A. Data Science | UC Berkeley | Expected May 2030
## Experience
### Machine Learning Intern | IPick.AI | Sep 2026 – Present
- Built an LLM-powered portfolio optimization tool using the Claude and OpenAI APIs.
- Designed a reinforcement learning stock-ranking system in Python.
## Skills
Python, Java, C++, PyTorch, “smart quotes”, café
=== NOTES ===
- matched: Python`;

test("parseResume splits header, sections, entries, bullets, and drops notes", () => {
  const blocks = parseResume(SAMPLE);
  assert.equal(blocks[0].type, "name");
  assert.equal(blocks[1].type, "contact");
  assert.deepEqual(blocks.filter((b) => b.type === "section").map((b) => b.text), ["Education", "Experience", "Skills"]);
  assert.equal(blocks.filter((b) => b.type === "bullet").length, 2);
  assert.ok(!blocks.some((b) => /matched/.test(b.text || "")));
});

test("resumeToPdf produces a valid one-page PDF with a correct xref", () => {
  const bytes = resumeToPdf(SAMPLE);
  const s = Buffer.from(bytes).toString("latin1");
  assert.ok(s.startsWith("%PDF-1.4"));
  assert.ok(s.trimEnd().endsWith("%%EOF"));
  assert.match(s, /\/Count 1 /);
  const startxref = Number(s.match(/startxref\n(\d+)/)[1]);
  assert.equal(s.slice(startxref, startxref + 4), "xref");
  // Every xref offset must point at "N 0 obj"
  const entries = [...s.slice(startxref).matchAll(/^(\d{10}) 00000 n $/gm)].map((m) => Number(m[1]));
  entries.forEach((off, i) => assert.equal(s.slice(off, off + `${i + 1} 0 obj`.length), `${i + 1} 0 obj`));
  assert.ok(s.includes("caf\xe9"), "latin-1 chars kept");
});

test("long resumes overflow to multiple pages instead of being cut", () => {
  const long = SAMPLE.split("=== NOTES ===")[0] + "\n## More\n" + Array.from({ length: 120 }, (_, i) => `- Bullet number ${i} with enough words to wrap across the line width of the page.`).join("\n");
  const s = Buffer.from(resumeToPdf(long)).toString("latin1");
  assert.ok(Number(s.match(/\/Count (\d+)/)[1]) > 1);
});

test("letterToPdf works", () => {
  const s = Buffer.from(letterToPdf("Hi team,\n\nParagraph one.\n\nThanks,\nAydan")).toString("latin1");
  assert.match(s, /Paragraph one/);
});

test("jobKey unifies posting and application URLs", () => {
  assert.equal(jobKey("https://jobs.lever.co/acme/abc-123"), jobKey("https://jobs.lever.co/acme/abc-123/apply"));
  assert.equal(jobKey("https://jobs.ashbyhq.com/acme/xyz"), jobKey("https://jobs.ashbyhq.com/acme/xyz/application?utm=1"));
  assert.equal(
    jobKey("https://acme.wd5.myworkdayjobs.com/en-US/Careers/job/SF/ML-Intern_R123"),
    jobKey("https://acme.wd5.myworkdayjobs.com/en-US/Careers/job/SF/ML-Intern_R123/apply/applyManually")
  );
});

test("parseJSONLoose handles fences and chatter", () => {
  assert.deepEqual(parseJSONLoose('```json\n{"a":1}\n```'), { a: 1 });
  assert.deepEqual(parseJSONLoose('Sure! Here you go: {"answers": []} hope that helps'), { answers: [] });
});

test("jobKey: one job across Greenhouse hosts and Workday locale links", () => {
  assert.equal(jobKey("https://job-boards.greenhouse.io/acme/jobs/123"), jobKey("https://boards.greenhouse.io/acme/jobs/123"));
  assert.equal(jobKey("https://job-boards.eu.greenhouse.io/acme/jobs/1"), jobKey("https://boards.eu.greenhouse.io/acme/jobs/1"));
  assert.equal(
    jobKey("https://acme.wd5.myworkdayjobs.com/en-US/External/job/NYC/SWE_R1"),
    jobKey("https://acme.wd5.myworkdayjobs.com/External/job/NYC/SWE_R1/apply/applyManually")
  );
  assert.notEqual(jobKey("https://acme.com/en-US/jobs/1"), jobKey("https://acme.com/jobs/1"), "other sites keep their paths");
  // A Greenhouse embed without for= is still one job per token, never one key for every embed.
  assert.notEqual(jobKey("https://job-boards.greenhouse.io/embed/job_app?token=123"), jobKey("https://job-boards.greenhouse.io/embed/job_app?token=124"));
  assert.equal(jobKey("https://job-boards.greenhouse.io/embed/job_app?token=123&gh_src=x"), jobKey("https://boards.greenhouse.io/embed/job_app?token=123"));
});

const pdfMod = await import("../src/lib/pdf.js");
test("resumeLayoutInfo: pages and the space left on the last page", () => {
  const short = pdfMod.resumeLayoutInfo("A\n## Skills\nPython");
  assert.equal(short.pages, 1);
  assert.ok(short.remaining > 500, String(short.remaining));
  const long = SAMPLE.split("=== NOTES ===")[0] + "\n## More\n" + Array.from({ length: 120 }, (_, i) => `- Bullet number ${i} with enough words to wrap across the line width of the page.`).join("\n");
  assert.ok(pdfMod.resumeLayoutInfo(long).pages > 1);
  assert.ok(pdfMod.resumeLayoutInfo(SAMPLE, { base: 8.5 }).remaining > pdfMod.resumeLayoutInfo(SAMPLE).remaining, "a smaller size leaves more room");
});

test("letterToPdf: the resume's header on top, and bullets", () => {
  const s = Buffer.from(letterToPdf("Ann Lee\na@b.co | 555-0100\n\nDear Acme Hiring Team,\n\nPara one.\n\n- First point\n- Second point\n\nBest,\nAnn Lee")).toString("latin1");
  assert.match(s, /\(Ann Lee\)/);
  assert.match(s, /a@b\.co \| 555-0100/);
  assert.match(s, /\(First point\)/);
  assert.match(s, /\225|\x95/, "bullet marks");
  assert.ok(!/- First point/.test(s), "the dash became a bullet");
});

test("letterToPdf: laid out like a letter, not a resume banner", () => {
  const s = Buffer.from(letterToPdf("Ann Lee\na@b.co | 555-0100\n\nSeptember 29, 2026\n\nJordan Lee\nAcme\n\nDear Jordan Lee,\n\nPara one.\n\nBest,\n\nAnn Lee")).toString("latin1");
  const at = (text) => {
    const m = s.match(new RegExp(`BT (?:[\\d.]+ (?:g|Tc) )*([\\d.]+) ([\\d.]+) Td [^\\n]*\\(${text.replace(/[|.()]/g, "\\$&")}\\) Tj`));
    return m ? { x: Number(m[1]), y: Number(m[2]) } : null;
  };
  assert.equal(at("Ann Lee")?.x, 72, "the name on the left margin, not centered");
  assert.ok(at("Cover Letter"), "a Cover Letter line under the name");
  assert.match(s, /0\.\d+ g [^\n]*\(a@b\.co \| 555-0100\)/, "the contact line in gray");
  assert.match(s, / l S/, "a rule between the name and the contact line");
  assert.ok(at("Jordan Lee") && at("Acme") && at("Jordan Lee").y > at("Acme").y, "the person above the company, on their own lines");
  assert.ok(at("Best,") && !/\(Best, Ann Lee\)/.test(s), "Best, and the name on separate lines");
});
