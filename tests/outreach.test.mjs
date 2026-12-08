// Outreach rules (src/lib/outreach.js): stages and follow-up timing, email guesses, found people,
// grouping for the Outreach tab, Gmail links, and replies from the Inbox check.
import { test } from "node:test";
import assert from "node:assert/strict";

const {
  STAGES_OUT,
  newContact,
  withContactStatus,
  followUpDue,
  settleNoReply,
  guessEmail,
  mergeFound,
  groupContacts,
  gmailComposeUrl,
  contactReplies,
  undoContactReply,
} = await import("../src/lib/outreach.js");
const OUT = await import("../src/lib/outreach.js");

const DAY = 86400000;
const T0 = Date.UTC(2026, 11, 1);

test("stages and follow-up timing", () => {
  assert.deepEqual(STAGES_OUT, ["Found", "Emailed", "Followed up", "Replied", "No reply"]);
  let c = newContact({ name: "Priya Shah", source: "https://acme.com/team" }, T0);
  assert.equal(c.status, "Found");
  assert.deepEqual(c.history, [{ status: "Found", at: T0 }]);
  assert.ok(c.id);
  c = withContactStatus(c, "Emailed", T0);
  assert.equal(followUpDue(c, T0 + 6 * DAY), false);
  assert.equal(followUpDue(c, T0 + 7 * DAY), true);
  c = withContactStatus(c, "Followed up", T0 + 7 * DAY);
  assert.equal(followUpDue(c, T0 + 30 * DAY), false, "only Emailed contacts are due");
  assert.equal(settleNoReply(c, T0 + 13 * DAY).status, "Followed up");
  assert.equal(settleNoReply(c, T0 + 14 * DAY).status, "No reply");
  assert.equal(withContactStatus(c, "Followed up", T0 + 8 * DAY).history.length, c.history.length, "no duplicate entry");
});

test("email guesses", () => {
  assert.equal(guessEmail("Priya Shah", "acme.com"), "priya.shah@acme.com");
  assert.equal(guessEmail("José María López-Ruiz", "acme.com"), "jose.lopez-ruiz@acme.com");
  assert.equal(guessEmail("Cher", "acme.com"), "cher@acme.com");
  assert.equal(guessEmail("Priya Shah", "acme.com", "flast"), "pshah@acme.com");
  assert.equal(guessEmail("Priya Shah", "acme.com", "first"), "priya@acme.com");
  assert.equal(guessEmail("Priya Shah", "acme.com", "firstlast"), "priyashah@acme.com");
  assert.equal(guessEmail("Priya Shah", "acme.com", "first_last"), "priya_shah@acme.com");
  assert.equal(guessEmail("Priya Shah", ""), "");
  assert.equal(guessEmail("", "acme.com"), "");
});

test("found people: source required, no duplicates", () => {
  const have = [newContact({ name: "Priya Shah", source: "https://acme.com/team" }, 1)];
  const out = mergeFound(have, [
    { name: "priya  shah", source: "https://x.com/p" },
    { name: "Maya Chen", source: "https://www.linkedin.com/in/maya" },
    { name: "Maya C.", source: "https://www.linkedin.com/in/maya" },
    { name: "No Source" },
    { name: "Bad", source: "javascript:alert(1)" },
  ], 2);
  assert.deepEqual(out.map((c) => c.name), ["Priya Shah", "Maya Chen"]);
  assert.equal(out[1].status, "Found");
});

test("grouping for the Outreach tab", () => {
  const due = withContactStatus(newContact({ name: "Dan", source: "https://g.co/a" }, T0), "Emailed", T0);
  const fresh = withContactStatus(newContact({ name: "Eve", source: "https://g.co/b" }, T0), "Emailed", T0 + 5 * DAY);
  const found = newContact({ name: "Maya", source: "https://g.co/c" }, T0 + DAY);
  const replied = withContactStatus(newContact({ name: "Sam", source: "https://g.co/d" }, T0), "Replied", T0 + 2 * DAY);
  const tracker = [{ url: "https://jobs.lever.co/acme/1", contacts: [due, fresh, found, replied] }, { url: "https://jobs.lever.co/acme/2" }];
  const g = groupContacts(tracker, T0 + 8 * DAY);
  assert.deepEqual(g.due.map((r) => r.contact.name), ["Dan"]);
  assert.deepEqual(g.emailed.map((r) => r.contact.name), ["Eve"]);
  assert.deepEqual(g.notEmailed.map((r) => r.contact.name), ["Maya"]);
  assert.deepEqual(g.replied.map((r) => r.contact.name), ["Sam"]);
  assert.deepEqual(g.noReply, []);
  assert.equal(g.due[0].app.url, "https://jobs.lever.co/acme/1");
});

test("Gmail link: right account, filled in, short enough to open", () => {
  const url = gmailComposeUrl({ to: "a@b.co", subject: "Hi there", body: "x".repeat(5000), accountIndex: 1 });
  assert.ok(url.startsWith("https://mail.google.com/mail/u/1/?view=cm&fs=1&to=a%40b.co"), url.slice(0, 80));
  assert.ok(url.includes("su=Hi%20there"));
  assert.ok(url.length <= 1800, String(url.length));
  assert.ok(gmailComposeUrl({ to: "", subject: "s", body: "b" }).startsWith("https://mail.google.com/mail/u/0/?view=cm&fs=1"));
});

test("replies from the Inbox check: matched by address, once; undo restores", () => {
  const c = withContactStatus(newContact({ name: "Priya Shah", source: "https://acme.com/team", email: "priya.shah@acme.com" }, T0), "Emailed", T0);
  const tracker = [{ url: "https://jobs.lever.co/acme/1", contacts: [c] }];
  assert.deepEqual(contactReplies({ fromEmail: "Priya.Shah@Acme.com" }, tracker), [{ url: "https://jobs.lever.co/acme/1", contactId: c.id }]);
  assert.deepEqual(contactReplies({ fromEmail: "someone@acme.com" }, tracker), []);
  const replied = withContactStatus(c, "Replied", T0 + DAY, { ai: true });
  assert.deepEqual(contactReplies({ fromEmail: "priya.shah@acme.com" }, [{ url: "u", contacts: [replied] }]), [], "already Replied");
  const back = undoContactReply({ ...replied, repliedBy: { from: "priya.shah@acme.com" } });
  assert.equal(back.status, "Emailed");
  assert.equal(back.repliedBy, undefined);
  assert.equal(back.history.at(-1).undone, true);
  assert.equal(undoContactReply(c), null, "nothing from the Inbox check to undo");
});

// ---------- Prompts ----------
const { findPeoplePrompt, lookupPersonPrompt, outreachEmailPrompt } = await import("../src/lib/prompts.js");
const JOB = { title: "ML Intern", company: "Acme", description: "Build models." };

test("people search prompts: never invented people, a citable source for everyone", () => {
  const f = findPeoplePrompt({ job: JOB, school: "UC Berkeley", want: 5 });
  assert.match(f.system, /Never invent employers/);
  assert.match(f.prompt, /source/);
  assert.match(f.prompt, /UC Berkeley/);
  assert.match(f.prompt, /\b5\b/);
  assert.match(f.prompt, /recruiter/);
  const l = lookupPersonPrompt({ job: JOB, name: "Priya Shah", profileUrl: "https://www.linkedin.com/in/priya" });
  assert.match(l.system, /Never invent employers/);
  assert.match(l.prompt, /Priya Shah/);
  assert.match(l.prompt, /linkedin\.com\/in\/priya/);
});

test("email prompt: only the job, the resume, and what the source says", () => {
  const contact = { name: "Maya Chen", title: "ML Engineer", kind: "alum", sourceNote: "Spoke at PyData about ranking." };
  const e = outreachEmailPrompt({ job: JOB, profile: { firstName: "Ay", school: "UC Berkeley", resumeText: "## Skills\nPython" }, contact });
  assert.match(e.system, /Never invent employers/);
  assert.match(e.prompt, /Spoke at PyData about ranking/);
  assert.match(e.prompt, /<source_page>/);
  assert.match(e.prompt, /120 words/);
  const f = outreachEmailPrompt({ job: JOB, profile: { resumeText: "x" }, contact, followUp: true });
  assert.match(f.prompt, /follow-up/i);
  assert.match(f.prompt, /70 words/);
});

// ---------- Final review fixes ----------
test("final #2: Gmail link fits for accented, CJK, and emoji bodies, never splitting a character", () => {
  for (const body of ["é".repeat(2000), "a😀".repeat(900), "你好，我对这个职位很感兴趣。".repeat(30), "x".repeat(1700) + "😀".repeat(40)]) {
    const url = gmailComposeUrl({ to: "a@b.co", subject: "Hi", body });
    assert.ok(url.length <= 1800, String(url.length));
    const sent = decodeURIComponent(url.split("&body=")[1]);
    assert.ok(sent.length > 100, `kept most of the body (${sent.length})`);
    assert.ok(body.startsWith(sent), "a prefix of the body, cut on a whole character");
  }
});

test("final #5: two different people on the same team page are both kept", () => {
  const out = mergeFound([], [
    { name: "Ana Ruiz", source: "https://acme.com/team" },
    { name: "Ben Ito", source: "https://acme.com/team" },
    { name: "Ana  Ruiz", source: "https://acme.com/other" },
    { name: "A. Ruiz", source: "https://www.linkedin.com/in/anaruiz" },
    { name: "Ana R.", source: "https://www.linkedin.com/in/anaruiz/" },
  ], 1);
  assert.deepEqual(out.map((c) => c.name), ["Ana Ruiz", "Ben Ito", "A. Ruiz"], "same name or same profile page is one person; a shared team page isn't");
});

test("final #7: after a save, only what was sent is cleared", () => {
  const { afterSave } = OUT;
  assert.deepEqual(afterSave({ subject: "New sub", body: "Body v2" }, { body: "Body v1" }), { subject: "New sub", body: "Body v2" }, "typed after sending: kept");
  assert.equal(afterSave({ body: "Body v1" }, { body: "Body v1" }), null, "nothing new: cleared");
  assert.deepEqual(afterSave({ body: "Body v1", email: "x@y.z" }, { body: "Body v1" }), { email: "x@y.z" });
});

test("final #10, #11: the follow-up sees the first email; a shared school only when the page says so", () => {
  const contact = { name: "Maya Chen", kind: "alum", sourceNote: "Engineer on the ranking team.", draft: { subject: "First subject", body: "First email body here." } };
  const f = outreachEmailPrompt({ job: JOB, profile: { school: "UC Berkeley", resumeText: "x" }, contact, followUp: true });
  assert.match(f.prompt, /First email body here\./);
  assert.match(f.prompt, /Re: First subject/);
  const e = outreachEmailPrompt({ job: JOB, profile: { school: "UC Berkeley", resumeText: "x" }, contact });
  assert.match(e.prompt, /only if the page above says/i);
});

test("job names in the pickers: a link saved as the title reads as a title", () => {
  const { jobLabel } = OUT;
  assert.equal(jobLabel({ title: "Software Engineer Intern", url: "https://x.co/1" }), "Software Engineer Intern");
  assert.equal(jobLabel({ title: "https://ngc.wd1.myworkdayjobs.com/en-US/Northrop_Grumman_External_Site/job/United-States-Arizona-Chandler/XMLNAME-2027-Software-Engineering-Intern---Chandler_R10212345", url: "" }), "2027 Software Engineering Intern Chandler");
  assert.equal(jobLabel({ title: "https://cambridgeassociates.wd5.myworkdayjobs.com/en-US/Handshake/job/Boston/Data-Science---AI-Engineer-Internship-Program_JR0000493/apply/applyManually", url: "" }), "Data Science AI Engineer Internship Program");
  assert.equal(jobLabel({ title: "", url: "https://jobs.lever.co/acme/1234-abcd" }), "jobs.lever.co");
});

test("email guesses leave out titles and suffixes (Dr., PhD, Jr.)", () => {
  assert.equal(guessEmail("Dr. Priya Shah", "acme.com"), "priya.shah@acme.com");
  assert.equal(guessEmail("Priya Shah, PhD", "acme.com"), "priya.shah@acme.com");
  assert.equal(guessEmail("John Smith Jr.", "acme.com"), "john.smith@acme.com");
  assert.equal(guessEmail("Ms. Ana Lee III", "acme.com"), "ana.lee@acme.com");
  assert.equal(guessEmail("Mary-Jane O'Brien", "acme.com"), "mary-jane.obrien@acme.com");
});
