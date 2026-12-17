// Run with: node --test tests/
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const { SAMPLE } = await import("./fixtures/resume-sample.mjs");
const { resumeDoc, docToText, docFromText } = await import("../src/lib/resume-doc.js");
const { RESUME_TEMPLATES, resumeTemplate, defaultTemplateFor } = await import("../src/lib/resume-templates.js");
const { renderResume, loadBundledFonts, bytesToBase64 } = await import("../src/lib/pdf.js");
const { profileToResumeText } = await import("../src/lib/resume.js");
const { stripMarks } = await import("../src/lib/marks.js");
const { pdfText } = await import("../src/lib/pdftext.js");

const root = new URL("../", import.meta.url);
await loadBundledFonts(async (p) => new Uint8Array(await readFile(new URL(p, root))));
const latin1 = (bytes) => Array.from(bytes, (b) => String.fromCharCode(b)).join("");
const norm = (s) => s.replace(/\s+/g, " ").toLowerCase();

// Today's output for SAMPLE, captured before resume-doc.js existed.
const SNAPSHOT = "Jordan Rivera\njordan@example.com | 555-0100 | Austin, TX | linkedin.com/in/jordan-rivera | github.com/jrivera\n## Education\n### B.S. in Statistics | Northwind University | Aug 2021 - May 2025\n- GPA: 3.8\n- Dean's list, *four* terms\n## Experience\n### Data Intern | Contoso Labs | Jun 2024 - Aug 2024\n- Built a **churn** model in *Python* that cut misses by 12%\n- Wrote __SQL__ checks for 40 tables, see [the write-up](https://example.com/churn)\n### Research Assistant | Northwind Stats Lab | Jan 2023 - May 2024\n- Cleaned survey data for 3 studies\n- Plotted results in R for a paper draft\n## Projects\n### Bus Tracker | JavaScript, Leaflet | 2023\n- Mapped live bus positions for 2,000 riders\n## Skills\nLanguages: Python, SQL, R\nGit, Excel\n## Awards\n- Northwind Data Prize, 2024";

const LONG = {
  ...SAMPLE,
  experience: Array.from({ length: 7 }, (_, i) => ({
    id: `x${i}`, title: `Analyst ${i}`, company: `Contoso ${i}`, location: "Remote", start: "Jan 2020", end: "Dec 2020",
    bullets: ["Built dashboards for the sales team that showed weekly pipeline changes", "Cleaned and joined data from three systems into one table"],
  })),
};

for (const t of RESUME_TEMPLATES) {
  test(`${t.id}: one page, text in reading order`, async () => {
    const doc = resumeDoc(SAMPLE);
    const out = renderResume(doc, { template: t.id });
    assert.equal(out.pages, 1);
    const text = norm(await pdfText(bytesToBase64(out.bytes)));
    const wanted = ["Jordan Rivera", "Northwind University", "Dean's list, four terms", "Data Intern", ...SAMPLE.experience.flatMap((e) => e.bullets.map(stripMarks)), "Bus Tracker", "Mapped live bus positions", "Northwind Data Prize"];
    let at = 0;
    for (const w of wanted) {
      const i = text.indexOf(norm(w), at);
      assert.ok(i >= 0, `${t.id}: "${w}" missing or out of order in: ${text}`);
      at = i;
    }
  });
}

test("each template draws in its font", () => {
  const doc = resumeDoc(SAMPLE);
  assert.match(latin1(renderResume(doc, { template: "jakes" }).bytes), /\/FontFile2/);
  assert.match(latin1(renderResume(doc, { template: "classic" }).bytes), /\/Times-Roman/);
  assert.match(latin1(renderResume(doc, { template: "modern" }).bytes), /\/Helvetica/);
});

test("fit steps the size down to one page; a set size can run over", () => {
  const doc = resumeDoc(LONG);
  assert.equal(renderResume(doc, { template: "modern", fit: false, size: 14 }).pages, 2);
  const fitted = renderResume(doc, { template: "modern" });
  assert.equal(fitted.pages, 1);
  assert.ok(fitted.size >= resumeTemplate("modern").look.floor);
});

test("section order, hidden sections and the summary", () => {
  const order = resumeDoc({ ...SAMPLE, sectionOrder: ["experience", "education"] }).sections.map((s) => s.key);
  assert.deepEqual(order.slice(0, 2), ["experience", "education"]);
  assert.ok(!resumeDoc({ ...SAMPLE, hiddenSections: ["projects"] }).sections.some((s) => s.key === "projects"));
  const text = docToText(resumeDoc({ ...SAMPLE, summary: "Data person" }));
  assert.equal(text.split("\n")[2], "Data person");
});

test("experience location is in the doc but not the text", () => {
  const doc = resumeDoc(SAMPLE);
  assert.equal(doc.sections.find((s) => s.key === "experience").entries[0].fields.location, "Austin, TX");
  assert.match(docToText(doc), /^### Data Intern \| Contoso Labs \| Jun 2024 - Aug 2024$/m);
});

test("profileToResumeText is unchanged for a profile without the new fields", () => {
  assert.equal(profileToResumeText(SAMPLE), SNAPSHOT);
});

test("tailored text round-trips through a doc", () => {
  const texts = [
    SNAPSHOT,
    "Sam Lee\nsam@example.com | github.com/sam\nI like data.\n## Experience\n### Analyst | Contoso\n- Did *one* thing\n### Intern | Contoso | Lab | 2024\n- Did another\n## Skills\nPython, SQL",
    "Sam Lee\n## Work\n- Volunteer tutor\n## Experience\n### Clerk | Northwind | 2019 - 2020\n- Kept \\*exact\\* books",
  ];
  for (const t of texts) assert.equal(docToText(docFromText(t)), t);
  const doc = docFromText(texts[1]);
  assert.equal(doc.summary, "I like data.");
  assert.match(doc.sections[0].entries[0].id, /^t:/);
  assert.equal(doc.header.contact[1].href, "https://github.com/sam");
});

test("an old tailored text renders in every template", () => {
  const doc = docFromText(SNAPSHOT);
  for (const t of RESUME_TEMPLATES) assert.equal(renderResume(doc, { template: t.id }).pages, 1);
});

test("default template follows the resume's font", () => {
  assert.equal(defaultTemplateFor("times"), "classic");
  assert.equal(defaultTemplateFor("helvetica"), "modern");
  assert.equal(resumeTemplate("nope").id, "modern");
  assert.equal(resumeTemplate("jakes").look.font, "cmu");
});

test("skills lines are plain text: no marks read in them", async () => {
  const doc = resumeDoc({ ...SAMPLE, skills: [{ label: "Python", items: ["__init__", "*args"] }] });
  const out = renderResume(doc, { template: "modern" });
  assert.match(norm(await pdfText(bytesToBase64(out.bytes))), /python: __init__, \*args/);
});
