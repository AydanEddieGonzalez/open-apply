// The resume editor's pure parts: edits mapped onto the profile (blocks.js), pasted HTML cleaned to
// marks (rich-line.js), and stale preview renders dropped (editor.js latestOnly).
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";

let store = {};
const tick = () => new Promise((r) => setTimeout(r, 1));
globalThis.chrome = {
  storage: {
    local: {
      get: async (k) => {
        await tick();
        if (k == null) return structuredClone(store);
        return Object.fromEntries([k].flat().filter((x) => x in store).map((x) => [x, structuredClone(store[x])]));
      },
      set: async (o) => {
        await tick();
        Object.assign(store, structuredClone(o));
      },
      remove: async (k) => [k].flat().forEach((x) => delete store[x]),
    },
  },
};

const S = await import("../src/lib/storage.js");
const { applyEdit, profileFnFor, letterParts, joinLetter, blockLines, linesBlock, templateSwitch } = await import("../src/app/editor/blocks.js");
const { sanitizePaste } = await import("../src/app/editor/rich-line.js");
const { latestOnly, tailoredSession } = await import("../src/app/editor/editor.js");
const { resumeDoc } = await import("../src/lib/resume-doc.js");

const twoProfiles = () => {
  store = {
    profile: {
      firstName: "Jordan", lastName: "Rivera",
      experience: [
        { id: "x1", title: "Data Intern", company: "Contoso", start: "2024", end: "2025", bullets: ["Built dashboards"] },
        { id: "x2", title: "Tutor", company: "Northwind", start: "2023", end: "2023", bullets: ["Taught algebra"] },
      ],
      education: [], projects: [], other: [], answers: [],
    },
    profiles: {
      marksVersion: 1,
      active: "a",
      list: [
        { id: "a", name: "Data", picks: { experience: ["x1", "x2"] }, bullets: {}, skills: [] },
        { id: "b", name: "Teaching", picks: { experience: ["x2", "x1"] }, bullets: {}, skills: [] },
      ],
    },
  };
};
const view = (id) => S.getProfile({ profileId: id });
const edit = (e, profileId = "a") => S.updateProfile(profileFnFor(e), { profileId });

beforeEach(twoProfiles);

test("an entry's facts are shared: every profile sees the change", async () => {
  await edit({ type: "field", entryId: "x1", field: "end", value: "2026" });
  assert.equal((await view("b")).experience.find((e) => e.id === "x1").end, "2026");
});

test("bullet wording is this profile's; the shared wording again drops the override", async () => {
  await edit({ type: "bullet", entryId: "x1", index: 0, value: "Built **sales** dashboards" });
  assert.deepEqual((await view("a")).experience[0].bullets, ["Built **sales** dashboards"]);
  assert.deepEqual((await view("b")).experience[1].bullets, ["Built dashboards"]);
  await edit({ type: "bullet", entryId: "x1", index: 0, value: "Built dashboards" });
  assert.equal(store.profiles.list[0].bullets.x1, undefined);
});

test("bullets can be added and removed", async () => {
  await edit({ type: "addBullet", entryId: "x1", index: 1 });
  assert.deepEqual((await view("a")).experience[0].bullets, ["Built dashboards", ""]);
  await edit({ type: "removeBullet", entryId: "x1", index: 0 });
  assert.deepEqual((await view("a")).experience[0].bullets, [""]);
});

test("removing an entry unpicks it; adding picks a history entry or a new one", async () => {
  await edit({ type: "removeEntry", entryId: "x2" });
  assert.deepEqual((await view("a")).experience.map((e) => e.id), ["x1"]);
  assert.equal(store.profile.experience.length, 2, "still in the shared history");
  await edit({ type: "addEntry", sectionKey: "experience", historyId: "x2" });
  assert.deepEqual((await view("a")).experience.map((e) => e.id), ["x1", "x2"]);
  await edit({ type: "addEntry", sectionKey: "experience" });
  assert.equal((await view("a")).experience.length, 3);
  assert.equal(store.profile.experience.length, 3);
});

test("entries and sections move; sections hide; summary, template and size are this profile's", async () => {
  await edit({ type: "moveEntry", entryId: "x2", dir: -1 });
  assert.deepEqual((await view("a")).experience.map((e) => e.id), ["x2", "x1"]);
  await edit({ type: "summary", value: "Data person" });
  await edit({ type: "template", id: "jakes" });
  await edit({ type: "size", value: 10 });
  await edit({ type: "hideSection", key: "experience", hidden: true });
  const v = await view("a");
  assert.equal(v.summary, "Data person");
  assert.equal(v.template, "jakes");
  assert.equal(v.resumeSize, 10);
  assert.deepEqual(v.hiddenSections, ["experience"]);
  assert.equal((await view("b")).summary, "");
});

test("moving a section reorders the doc", async () => {
  store.profile.education = [{ id: "e1", school: "Northwind University", degree: "B.S.", bullets: [] }];
  store.profiles.list[0].picks.education = ["e1"];
  await edit({ type: "moveSection", key: "experience", dir: -1 });
  assert.deepEqual(resumeDoc(await view("a")).sections.map((s) => s.key), ["experience", "education"]);
});

test("a bullet edit and a background write at the same moment both land", async () => {
  await Promise.all([
    edit({ type: "bullet", entryId: "x1", index: 0, value: "Built *fast* dashboards" }),
    S.updateProfile((v) => ({ ...v, answers: [{ question: "Why us?", answer: "Data" }] })),
  ]);
  const v = await view("a");
  assert.deepEqual(v.experience[0].bullets, ["Built *fast* dashboards"]);
  assert.equal(v.answers.length, 1);
});

test("applyEdit changes a doc copy: bullets and order, never the input", () => {
  const doc = resumeDoc({ firstName: "Jo", experience: [{ id: "x1", title: "A", bullets: ["one", "two"] }, { id: "x2", title: "B", bullets: [] }] });
  const next = applyEdit(doc, { type: "bullet", entryId: "x1", index: 1, value: "**two**" });
  assert.deepEqual(next.sections[0].entries[0].bullets, ["one", "**two**"]);
  assert.deepEqual(doc.sections[0].entries[0].bullets, ["one", "two"]);
  const moved = applyEdit(next, { type: "moveEntry", entryId: "x2", dir: -1 });
  assert.deepEqual(moved.sections[0].entries.map((e) => e.id), ["x2", "x1"]);
  assert.equal(applyEdit(doc, { type: "summary", value: "Hi" }).summary, "Hi");
});

test("pasted HTML keeps only bold, italic, underline and safe links", () => {
  assert.equal(sanitizePaste('<b>a</b><span style="font-size:30px">b</span><a href="javascript:x">c</a><i>d</i>'), "**a**bc*d*");
  assert.equal(sanitizePaste('<a href="https://acme.io">Acme</a> &amp; <u>co</u>'), "[Acme](https://acme.io) & __co__");
  assert.equal(sanitizePaste("<p>5 * 3</p><script>alert(1)</script>"), "5 \\* 3");
});

test("a preview render that finishes after a newer one is dropped", async () => {
  const take = latestOnly();
  const wait = (ms, v) => new Promise((r) => setTimeout(() => r(v), ms));
  const old = take(wait(30, "old"));
  const fresh = take(wait(5, "new"));
  assert.deepEqual(await fresh, { ok: true, value: "new" });
  assert.deepEqual(await old, { ok: false });
});

test("a tailored doc refuses fact edits, new entries and removals", () => {
  const doc = resumeDoc({ firstName: "Jo", experience: [{ id: "x1", title: "A", end: "2025", bullets: ["one"] }] });
  for (const e of [
    { type: "field", entryId: "x1", field: "end", value: "2026" },
    { type: "addEntry", sectionKey: "experience" },
    { type: "removeEntry", entryId: "x1" },
  ]) assert.deepEqual(applyEdit(doc, e), doc, e.type);
});

test("a tailored edit saves the job's copy and never the profile", async () => {
  twoProfiles();
  const before = JSON.stringify({ profile: store.profile, profiles: store.profiles });
  const sent = [];
  const send = async (type, payload) => {
    sent.push({ type, payload });
    return { ...payload.patch, tailoredPdf: "UERG" };
  };
  const doc = resumeDoc({ firstName: "Jo", experience: [{ id: "x1", title: "A", bullets: ["one"] }] });
  const s = tailoredSession({ url: "https://boards.greenhouse.io/acme/jobs/1", art: { tailoredDoc: doc, tailoredTemplate: "jakes" }, send });
  s.edit({ type: "bullet", entryId: "x1", index: 0, value: "**one**" });
  s.edit({ type: "field", entryId: "x1", field: "title", value: "B" });
  await s.save();
  assert.equal(JSON.stringify({ profile: store.profile, profiles: store.profiles }), before);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].type, "saveArtifacts");
  const patch = sent[0].payload.patch;
  assert.deepEqual(patch.tailoredDoc.sections[0].entries[0].bullets, ["**one**"]);
  assert.equal(patch.tailoredDoc.sections[0].entries[0].fields.title, "A");
  assert.equal(patch.tailoredTemplate, "jakes");
});

test("a letter splits into a read-only head and tail around editable blocks, and joins back", () => {
  const text = "Jo Lee\njo@x.io | 555\n\nMay 1, 2026\n\nAcme\n\nDear Acme Hiring Team,\n\nI built **this**.\n\n- one\n- two\n\nWhat you need | What I bring\nSQL | Wrote it daily\n\nSincerely,\n\nJo Lee";
  const parts = letterParts(text);
  assert.match(parts.head, /^Jo Lee[\s\S]*Dear Acme Hiring Team,$/);
  assert.equal(parts.tail, "Sincerely,\n\nJo Lee");
  assert.equal(parts.blocks.length, 3);
  assert.equal(joinLetter(parts), text);
  const rows = blockLines(parts.blocks[2]);
  assert.deepEqual(rows[1], { kind: "row", cells: ["SQL", "Wrote it daily"] });
  assert.deepEqual(blockLines(parts.blocks[1]).map((l) => l.kind), ["bullet", "bullet"]);
  for (const b of parts.blocks) assert.equal(linesBlock(blockLines(b)), b);
});

test("switching letter templates redraws the same shape and rewrites a new one", () => {
  assert.equal(templateSwitch("classic", "modern"), "redraw");
  assert.equal(templateSwitch("classic", "tformat"), "rewrite");
  assert.equal(templateSwitch("projects", "problem"), "rewrite");
  assert.equal(templateSwitch("tformat", "tformat"), "redraw");
});

// ---------- Final review fixes ----------
const { newestFrame } = await import("../src/app/editor/editor.js");
const { editableBullets, bulletsFromEditable } = await import("../src/lib/marks.js");
const { answerQuestionsPrompt } = await import("../src/lib/prompts.js");

test("Word's list markers and conditional comments don't end up in a pasted bullet", () => {
  const word = "<p class=MsoListParagraph><![if !supportLists]><span style='mso-list:Ignore'>·<span>&nbsp;&nbsp;</span></span><![endif]><b>Led</b> the team</p><!--[if gte mso 9]><xml>x</xml><![endif]-->";
  assert.equal(sanitizePaste(word), "**Led** the team");
});

test("a preview that finishes loading after a newer one never replaces it", () => {
  const frames = newestFrame();
  const a = frames.start();
  const b = frames.start();
  assert.equal(frames.loaded(b), true);
  assert.equal(frames.loaded(a), false);
  const c = frames.start();
  assert.equal(frames.loaded(c), true);
});

test("the Career hub shows bullets as written and saves typed stars literally", () => {
  const stored = ["Wrote \\_\\_init\\_\\_", "**Led** the team"];
  const shown = editableBullets(stored);
  assert.deepEqual(shown, ["Wrote __init__", "**Led** the team"]);
  assert.deepEqual(bulletsFromEditable(["Wrote __init__ files", "**Led** the team", "Rated 5* by users"], stored), ["Wrote \\_\\_init\\_\\_ files", "**Led** the team", "Rated 5\\* by users"]);
});

test("AI prompts get the resume without formatting escapes", () => {
  const { stable, system, prompt } = answerQuestionsPrompt({ profile: { firstName: "Jo", resumeText: "Jo\n## Experience\n- Wrote \\_\\_init\\_\\_ and **led** it" }, job: { title: "X", company: "Y" }, questions: [] });
  const all = [stable, system, prompt].join("\n");
  assert.match(all, /Wrote __init__ and led it/);
});
