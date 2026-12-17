// Cover letter templates: options, prompts, assembly, header detection, and each template's PDF.
import { test } from "node:test";
import assert from "node:assert/strict";
import { TEMPLATES, HEADER_ITEMS, letterOptions, focusChoices, letterHeader, sidebarSkills, templateOf } from "../src/lib/letter-templates.js";
import { assembleLetter, letterBody, hasHeader } from "../src/lib/letter.js";
import { coverLetterPrompt } from "../src/lib/prompts.js";
import { letterToPdf } from "../src/lib/pdf.js";

const JOB = { title: "ML Intern", company: "Acme", description: "Build ranking models with Python. Ship data pipelines." };
const PROFILE = {
  firstName: "Ann", lastName: "Lee", email: "ann@example.com", phone: "555-0100", city: "Berkeley", state: "CA",
  linkedin: "https://www.linkedin.com/in/annlee/", github: "https://github.com/annlee", website: "",
  experience: [{ title: "ML Intern", company: "IPick", bullets: ["Built a ranking model"] }],
  projects: [{ name: "RankLab", bullets: ["Ranking experiments"] }],
  skills: [{ label: "Languages", items: ["Python", "SQL"] }],
  resumeText: "Ann Lee\nann@example.com\n## Projects\n### RankLab\n- github.com/annlee/ranklab\n## Skills\nPython, SQL",
};
const words = (n) => Array.from({ length: n }, (_, i) => ["model", "data", "ranking", "pipeline", "team"][i % 5]).join(" ") + ".";
const pages = (bytes) => (Buffer.from(bytes).toString("latin1").match(/\/Type \/Page\b(?!s)/g) || []).length;
const NOW = new Date(2026, 11, 6).getTime();

// A full answer for any template, at a standard length.
function answerFor(t) {
  const c = t.content;
  const out = { salutationName: "", paragraphs: Array.from({ length: c.paragraphs[1] }, (_, i) => (c.leadIns && i ? "The challenge: " : "") + words(60)) };
  if (c.bullets) out.bullets = ["Cut ranking latency 40%", "Shipped a data pipeline", "Taught 30 students"].slice(0, Math.max(c.bullets[0], 2));
  if (c.rows) out.rows = [{ need: "Python", proof: "Built a ranking model in Python" }, { need: "Pipelines", proof: "Wrote data pipelines" }, { need: "Teamwork", proof: "Tutored 30 students" }];
  if (c.projects) out.projects = [{ name: "RankLab", link: "github.com/annlee/ranklab", text: words(25) }];
  return out;
}

test("at least 8 templates, each with a name, a shape, and a look", () => {
  assert.ok(TEMPLATES.length >= 8);
  assert.equal(new Set(TEMPLATES.map((t) => t.id)).size, TEMPLATES.length);
  for (const t of TEMPLATES) {
    assert.ok(t.name && t.blurb && t.content.guide, t.id);
    assert.ok(["left", "centered", "split", "minimal", "sidebar"].includes(t.look.header), t.id);
    assert.ok(!/—/.test(t.name + t.blurb), `${t.id}: no em dashes in UI copy`);
  }
});

test("letterOptions: unknown values fall back, focus and mention are trimmed", () => {
  const o = letterOptions({ template: "nope", tone: "loud", length: "huge" }, { focus: [" Python ", ""], mention: "x".repeat(400) });
  assert.equal(o.template, "modern");
  assert.equal(o.tone, "warm");
  assert.equal(o.length, "standard");
  assert.deepEqual(o.focus, ["Python"]);
  assert.equal(o.mention.length, 300);
  assert.equal(letterOptions({ template: "short", length: "" }).length, "short", "a template's own default length");
  assert.equal(letterOptions({ header: { github: true } }).header.email, true, "header toggles merge over the defaults");
});

test("focus choices come from the structured resume", () => {
  const labels = focusChoices(PROFILE).map((c) => `${c.kind}:${c.label}`);
  assert.deepEqual(labels, ["Experience:ML Intern, IPick", "Projects:RankLab", "Skills:Python", "Skills:SQL"]);
  assert.deepEqual(focusChoices({}), []);
  assert.deepEqual(sidebarSkills(PROFILE), ["Python", "SQL"]);
});

test("the header shows only the chosen items, links without https://", () => {
  assert.deepEqual(letterHeader(PROFILE, { email: true, github: true }), ["Ann Lee", "ann@example.com | github.com/annlee"]);
  assert.deepEqual(letterHeader(PROFILE, { location: true, linkedin: true }), ["Ann Lee", "Berkeley, CA | linkedin.com/in/annlee"]);
  assert.deepEqual(letterHeader(PROFILE, {}), ["Ann Lee"]);
});

test("every mix of header items: the form's text box never gets the header", () => {
  for (let mask = 0; mask < 1 << HEADER_ITEMS.length; mask++) {
    const header = Object.fromEntries(HEADER_ITEMS.map(([k], i) => [k, !!(mask & (1 << i))]));
    const { text, body } = assembleLetter({ profile: PROFILE, job: JOB, out: { paragraphs: ["Opening.", "Closing."] }, now: NOW, options: { header } });
    assert.ok(text.startsWith("Ann Lee\n") || text.startsWith("Ann Lee\n\n"), text.slice(0, 40));
    assert.equal(letterBody(text), body, `mask ${mask}`);
    assert.ok(hasHeader(text.split(/\n\s*\n/)), `mask ${mask}`);
  }
  assert.ok(!hasHeader(["Dear Acme Hiring Team,", "Para."]), "a plain letter has no header");
});

test("prompts: every template keeps the truth rule and asks for its own shape", () => {
  for (const t of TEMPLATES) {
    const p = coverLetterPrompt({ profile: PROFILE, job: JOB, resumeText: PROFILE.resumeText, options: { template: t.id } });
    assert.match(p.system, /Never invent employers/, t.id);
    assert.ok(p.prompt.includes(`Template "${t.name}"`), t.id);
    assert.equal(/"rows"/.test(p.prompt), !!t.content.rows, `${t.id} rows`);
    assert.equal(/"projects"/.test(p.prompt), !!t.content.projects, `${t.id} projects`);
    assert.equal(/"bullets"/.test(p.prompt), !!t.content.bullets, `${t.id} bullets`);
  }
  const p = coverLetterPrompt({ profile: PROFILE, job: JOB, options: { template: "short", tone: "formal", focus: ["RankLab"], mention: 'Dana "Wu" referred me' } });
  assert.match(p.prompt, /120-180 words/);
  assert.match(p.prompt, /Formal/);
  assert.match(p.prompt, /picked from their own resume: RankLab/);
  assert.match(p.prompt, /so it is true; work it in naturally: "Dana 'Wu' referred me"/);
});

test("assembly: the tone's sign-off, and a greeting or sign-off from the AI isn't doubled", () => {
  for (const t of TEMPLATES) {
    for (const [tone, signOff] of [["formal", "Sincerely,"], ["warm", "Best,"], ["direct", "Thanks,"]]) {
      const out = answerFor(t);
      out.paragraphs = ["Dear Hiring Team,", ...out.paragraphs, "Best,\nAnn Lee"];
      const { text } = assembleLetter({ profile: PROFILE, job: JOB, out, now: NOW, options: { template: t.id, tone } });
      assert.equal((text.match(/^Dear /gm) || []).length, 1, t.id);
      assert.ok(text.endsWith(`${signOff}\n\nAnn Lee`), `${t.id} ${tone}`);
      assert.ok(!/^Best,\nAnn Lee/m.test(text), t.id);
    }
  }
});

test("T-format: a table block after the opening, pipes in cells can't break it", () => {
  const { text } = assembleLetter({ profile: PROFILE, job: JOB, now: NOW, options: { template: "tformat" }, out: { paragraphs: ["Opening.", "Closing."], rows: [{ need: "Python | ML", proof: "Built a model" }, { need: "", proof: "dropped" }] } });
  assert.match(text, /\n\nOpening\.\n\nWhat you need \| What I bring\nPython \/ ML \| Built a model\n\nClosing\./);
});

test("project spotlight: only the candidate's own projects and links", () => {
  const out = { paragraphs: ["Opening.", "Closing."], projects: [
    { name: "RankLab", link: "https://github.com/annlee/ranklab", text: "Shows ranking work." },
    { name: "Fake", link: "fake.example.com", text: "Invented project." },
  ] };
  const { text } = assembleLetter({ profile: PROFILE, job: JOB, now: NOW, options: { template: "projects" }, out });
  assert.match(text, /\n\nRankLab\ngithub\.com\/annlee\/ranklab\nShows ranking work\.\n\n/);
  assert.ok(!text.includes("Fake") && !text.includes("fake.example.com"), "an invented project is dropped");
  const shortened = assembleLetter({ profile: PROFILE, job: JOB, now: NOW, options: { template: "projects" }, out: { paragraphs: ["Opening.", "Closing."], projects: [{ name: "RankLab", link: "github.com/ann", text: "Shows ranking work." }] } }).text;
  assert.ok(!shortened.includes("github.com/ann\n"), "a shortened version of a real link isn't kept");
  assert.match(shortened, /\n\nRankLab\nShows ranking work\./);
});

test("bullets go where the template says", () => {
  const out = { paragraphs: ["Opening.", "Proof.", "Closing."], bullets: ["One", "Two", "Three"] };
  assert.match(assembleLetter({ profile: PROFILE, job: JOB, out, now: NOW, options: { template: "bullets" } }).text, /Opening\.\n\n- One\n- Two\n- Three\n\nProof\./);
  assert.match(assembleLetter({ profile: PROFILE, job: JOB, out, now: NOW, options: { template: "modern" } }).text, /Proof\.\n\n- One/);
  assert.ok(!/- One/.test(assembleLetter({ profile: PROFILE, job: JOB, out, now: NOW, options: { template: "classic" } }).text), "templates without bullets drop them");
});

test("every template's PDF is valid and one page at a standard length", () => {
  for (const t of TEMPLATES) {
    const { text } = assembleLetter({ profile: PROFILE, job: JOB, out: answerFor(t), now: NOW, options: { template: t.id, header: { email: true, phone: true, linkedin: true, github: true } } });
    const pdf = letterToPdf(text, { template: t.id, skills: sidebarSkills(PROFILE) });
    const s = Buffer.from(pdf).toString("latin1");
    assert.ok(s.startsWith("%PDF-") && s.trimEnd().endsWith("%%EOF"), t.id);
    assert.equal(pages(pdf), 1, `${t.id} fits one page`);
    assert.ok(s.includes("(Ann Lee)"), `${t.id} draws the name`);
  }
});

test("looks: Times for Classic and Story, the sidebar column, table rules, bold lead-ins", () => {
  const draw = (id, text) => Buffer.from(letterToPdf(text, { template: id, font: "helvetica", skills: ["Python"] })).toString("latin1");
  const letter = "Ann Lee\nann@example.com | 555-0100\n\nDecember 6, 2026\n\nDear Acme Hiring Team,\n\nOpening.\n\nThanks,\n\nAnn Lee";
  assert.match(draw("classic", letter), /\/BaseFont \/Times-Roman/);
  assert.match(draw("story", letter), /\/BaseFont \/Times-Roman/);
  assert.match(draw("modern", letter), /\/BaseFont \/Helvetica/, "other templates use the resume's font");
  const side = draw("sidebar", letter);
  assert.ok(side.includes("(SKILLS)") && side.includes("(CONTACT)") && side.includes("(555-0100)"), "contact items each on their own line in the column");
  const table = draw("tformat", letter.replace("Opening.", "Opening.\n\nWhat you need | What I bring\nPython | Built a model\nSQL | Wrote queries"));
  assert.ok(table.includes("(What you need)") && table.includes("(Built a model)"));
  assert.ok((table.match(/ l S 0 G/g) || []).length >= 4, "a rule under the header and each row");
  const lead = draw("problem", letter.replace("Opening.", "Opening.\n\nThe challenge: ranking at scale."));
  assert.match(lead, /\/F2 [\d.]+ Tf \(The challenge: \) Tj/, "the lead-in is bold");
});

test("lead-ins and centered headers keep curly quotes and dashes (no double conversion)", () => {
  const long = "we’re scaling ranking to new markets and it’s the kind of problem I’ve worked on — twice. ".repeat(3);
  const s = Buffer.from(letterToPdf(`Zoë O’Neil\nzoe@example.com\n\nDecember 6, 2026\n\nDear Acme Hiring Team,\n\nThe team’s goal: ${long}`, { template: "problem" })).toString("latin1");
  assert.ok(!s.includes("?"), "nothing became a question mark");
  assert.match(s, /\(The team\x92s goal: \) Tj/, "the lead-in is converted once and drawn in bold");
  assert.ok((s.match(/it\x92s/g) || []).length === 3, "curly apostrophes after the first line survive");
  const c = Buffer.from(letterToPdf("Zoë O’Neil\nzoe@example.com\n\nDecember 6, 2026\n\nHi.", { template: "classic" })).toString("latin1");
  assert.match(c, /\(Zo\xeb O\x92Neil\) Tj/);
});

test("an edited letter with only the name and the date keeps its header", () => {
  const s = Buffer.from(letterToPdf("Ann Lee\n\nDecember 6, 2026\n\nDear Acme Hiring Team,\n\nHi.", { template: "bullets" })).toString("latin1");
  assert.match(s, /\/F2 20\.00 Tf \(Ann Lee\) Tj/, "drawn as the header, not as a paragraph");
  assert.equal(templateOf("missing").id, "modern");
});

test("a form's letter text has no formatting marks", () => {
  assert.equal(letterBody("Dear X,\n\nI built **this** at [Acme](https://acme.io)."), "Dear X,\n\nI built this at Acme.");
});

test("a link in a letter paragraph becomes a PDF link", () => {
  const pdf = new TextDecoder("latin1").decode(letterToPdf("Dear X,\n\nSee [my site](https://jo.dev) for more.\n\nBest,\n\nJo", { template: "classic" }));
  assert.match(pdf, /\/Link/);
  assert.match(pdf, /https:\/\/jo\.dev/);
});

test("the AI's letter text is kept literal: a star or underscore isn't formatting", () => {
  const { text } = assembleLetter({ profile: { firstName: "Jo" }, job: { company: "Acme" }, out: { paragraphs: ["I rated 5 * 3 = 15 and used __init__ files.", "More."] }, options: { template: "classic" } });
  assert.match(text, /5 \\\* 3/);
  assert.match(letterBody(text), /5 \* 3 = 15 and used __init__ files/);
});
