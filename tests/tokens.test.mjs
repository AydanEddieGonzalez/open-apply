// Token savings: effort per provider, the cached candidate block, one retry on bad JSON, compact
// form questions, and postings without boilerplate.
import { test } from "node:test";
import assert from "node:assert/strict";
import { complete, completeJSON, anthropicEffort, openaiEffort, geminiThinking } from "../src/lib/llm.js";
import { answerQuestionsPrompt, coverLetterPrompt, slimQuestions, trimPosting } from "../src/lib/prompts.js";

let calls = [];
const fakeFetch = (replies) => {
  calls = [];
  let i = 0;
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), body: JSON.parse(init.body) });
    const r = replies[Math.min(i++, replies.length - 1)];
    return { ok: (r.status || 200) < 400, status: r.status || 200, headers: { get: () => null }, json: async () => r.body };
  };
};
const settings = (provider, model, fastModel) => ({ provider, keys: { [provider]: "k" }, models: { [provider]: model }, fastModels: { [provider]: fastModel || "" } });
const claudeText = (text) => ({ body: { stop_reason: "end_turn", content: [{ type: "text", text }] } });

test("Anthropic: effort on models that take it, the candidate block cached, the task after it", async () => {
  fakeFetch([claudeText("ok")]);
  await complete({ settings: settings("anthropic", "claude-sonnet-5-5"), system: "s", stable: "CANDIDATE", prompt: "TASK", effort: "medium" });
  const body = calls[0].body;
  assert.deepEqual(body.output_config, { effort: "medium" });
  assert.deepEqual(body.messages[0].content, [
    { type: "text", text: "CANDIDATE", cache_control: { type: "ephemeral" } },
    { type: "text", text: "TASK" },
  ]);
  assert.equal(anthropicEffort("claude-haiku-4-5", "low"), null, "Haiku 4.5 rejects effort");
  assert.equal(anthropicEffort("claude-opus-5-5", "low"), "low");
  // Quick calls ask for low effort.
  fakeFetch([claudeText("ok")]);
  await complete({ settings: settings("anthropic", "claude-sonnet-5-5", "claude-sonnet-5-5"), system: "s", prompt: "p", fast: true });
  assert.deepEqual(calls[0].body.output_config, { effort: "low" });
});

test("Anthropic: a model that refuses the effort setting is asked again without it", async () => {
  fakeFetch([{ status: 400, body: { error: { message: "output_config.effort: not supported for this model" } } }, claudeText("ok")]);
  const out = await complete({ settings: settings("anthropic", "claude-opus-4-5"), system: "s", prompt: "p", effort: "low" });
  assert.equal(out, "ok");
  assert.ok(calls[0].body.output_config && !calls[1].body.output_config);
});

test("OpenAI and Gemini: effort on main calls, the candidate block first in the prompt", async () => {
  fakeFetch([{ body: { choices: [{ message: { content: "ok" }, finish_reason: "stop" }] } }]);
  await complete({ settings: settings("openai", "gpt-6.2-sol"), system: "s", stable: "CANDIDATE", prompt: "TASK", effort: "low" });
  assert.equal(calls[0].body.reasoning_effort, "low");
  assert.equal(calls[0].body.messages[1].content, "CANDIDATE\n\nTASK");
  assert.equal(openaiEffort("gpt-4.1", "low"), null, "not a reasoning model");
  assert.equal(openaiEffort("gpt-6-luna", "medium", true), "none", "quick calls use the lowest");

  fakeFetch([{ body: { candidates: [{ content: { parts: [{ text: "ok" }] }, finishReason: "STOP" }] } }]);
  await complete({ settings: settings("gemini", "gemini-4-hydrogen"), system: "s", stable: "CANDIDATE", prompt: "TASK", effort: "medium" });
  assert.deepEqual(calls[0].body.generationConfig.thinkingConfig, { thinkingLevel: "medium" });
  assert.equal(calls[0].body.contents[0].parts.at(-1).text, "CANDIDATE\n\nTASK");
  assert.equal(geminiThinking("gemini-2.5-pro", "low"), null);
});

test("completeJSON asks once more when the answer isn't JSON, but never repeats a search", async () => {
  fakeFetch([claudeText("Sure! Here you go"), claudeText('{"ok":true}')]);
  assert.deepEqual(await completeJSON({ settings: settings("anthropic", "claude-sonnet-5-5"), system: "s", prompt: "p" }), { ok: true });
  assert.equal(calls.length, 2);
  fakeFetch([claudeText("not json"), claudeText('{"ok":true}')]);
  await assert.rejects(completeJSON({ settings: settings("anthropic", "claude-sonnet-5-5"), system: "s", prompt: "p", webSearch: true }), /valid JSON/);
  assert.equal(calls.length, 1);
});

test("prompts put the candidate first as a stable block, the same for every job", () => {
  const profile = { firstName: "Ann", lastName: "Lee", resumeText: "Ann Lee\n## Skills\nPython", answers: [] };
  const a = answerQuestionsPrompt({ profile, job: { title: "A", company: "X", description: "one" }, questions: [{ id: "q1", label: "Why?" }] });
  const b = answerQuestionsPrompt({ profile, job: { title: "B", company: "Y", description: "two" }, questions: [{ id: "q2", label: "Where?" }] });
  assert.equal(a.stable, b.stable, "same candidate, same block");
  assert.match(a.stable, /CANDIDATE RESUME\nAnn Lee/);
  assert.ok(!a.prompt.includes("Ann Lee") && a.prompt.includes('"id":"q1"'), "questions in the task, compact JSON");
  const c = coverLetterPrompt({ profile, job: { title: "A", company: "X" } });
  assert.match(c.stable, /CANDIDATE PROFILE/);
});

test("long option lists keep what matches the profile; short ones are untouched", () => {
  const countries = ["Afghanistan", ...Array.from({ length: 120 }, (_, i) => `Country ${i}`), "United States", "Zimbabwe"];
  const [long, short] = slimQuestions([{ id: "c", options: countries }, { id: "s", options: ["Yes", "No"] }], { country: "United States" });
  assert.ok(long.options.includes("United States") && long.options.length <= 40);
  assert.match(long.optionsNote, /of 123 options shown/);
  assert.deepEqual(short.options, ["Yes", "No"]);
  const [saved] = slimQuestions([{ id: "h", options: countries, savedAnswer: "Zimbabwe" }], {});
  assert.ok(saved.options.includes("Zimbabwe"), "a saved answer's option is kept");
});

test("postings lose equal-opportunity and benefits boilerplate, keep requirements and pay", () => {
  const posting = [
    "Build ranking models with Python and PyTorch.",
    "Requirements: 2+ years of experience with SQL.",
    "The pay range for this role is $40-$50 per hour.",
    "We are an equal opportunity employer and value diversity.",
    "Benefits include medical, dental, and vision coverage.",
    "We provide reasonable accommodation to applicants with disabilities.",
  ].join("\n");
  const out = trimPosting(posting, 5000);
  assert.match(out, /PyTorch/);
  assert.match(out, /SQL/);
  assert.match(out, /\$40-\$50/);
  assert.ok(!/equal opportunity|dental|accommodation/i.test(out), out);
  assert.equal(trimPosting("We are an equal opportunity employer.", 5000), "We are an equal opportunity employer.", "never trimmed to nothing");
});

test("the AI's made-up eligibility answers are dropped; a saved answer it mapped is kept", async () => {
  const { withoutGuessedEligibility, ELIGIBILITY_RE } = await import("../src/lib/prompts.js");
  const questions = [
    { id: "age", question: "Are you at least 18 years of age?" },
    { id: "auth", question: "Are you authorized to work in the United States?", savedAnswer: "Yes" },
    { id: "why", question: "Why do you want to work here?" },
    { id: "crim", question: "Have you ever been convicted of a felony?" },
  ];
  const out = withoutGuessedEligibility([{ id: "age", value: "No" }, { id: "auth", value: "Yes, I am authorized" }, { id: "why", value: "Because..." }, { id: "crim", value: "No" }], questions);
  assert.deepEqual(out.map((a) => a.value), ["", "Yes, I am authorized", "Because...", ""]);
  for (const q of ["Do you require visa sponsorship?", "Are you a U.S. citizen?", "Can you pass a background check?", "Do you hold an active security clearance?"]) assert.ok(ELIGIBILITY_RE.test(q), q);
  assert.ok(!ELIGIBILITY_RE.test("Are you willing to travel?"));
});

test("the question prompt tells the AI today's date, outside the cached candidate block", () => {
  const out = answerQuestionsPrompt({ profile: { firstName: "A" }, job: { title: "T", company: "C", description: "d" }, questions: [{ id: "q1", label: "Today's date?" }], today: new Date(2026, 11, 9) });
  assert.match(out.prompt, /Today's date is December 9, 2026\./);
  assert.doesNotMatch(out.stable, /Today's date/);
});

const { retryConfig } = await import("../src/lib/llm.js");
const { untrusted, profileSummary, tailorBulletsPrompt, matchScorePrompt } = await import("../src/lib/prompts.js");
const { unrenderableChars } = await import("../src/lib/pdf.js");

test("a dropped connection is retried like an overloaded provider; an abort isn't", async () => {
  const delays = retryConfig.delays;
  retryConfig.delays = [1, 1];
  let n = 0;
  globalThis.fetch = async () => {
    if (++n < 3) throw new TypeError("Failed to fetch");
    return { ok: true, status: 200, headers: { get: () => null }, json: async () => claudeText("ok").body };
  };
  assert.equal(await complete({ settings: settings("anthropic", "claude-sonnet-5-5"), system: "s", prompt: "p" }), "ok");
  assert.equal(n, 3);
  n = 0;
  globalThis.fetch = async () => (n++, Promise.reject(new TypeError("Failed to fetch")));
  await assert.rejects(complete({ settings: settings("anthropic", "claude-sonnet-5-5"), system: "s", prompt: "p" }), /Failed to fetch/);
  assert.equal(n, 3, "gives up after two retries");
  n = 0;
  globalThis.fetch = async () => (n++, Promise.reject(Object.assign(new Error("aborted"), { name: "AbortError" })));
  await assert.rejects(complete({ settings: settings("anthropic", "claude-sonnet-5-5"), system: "s", prompt: "p" }), /didn't answer within/);
  assert.equal(n, 1);
  retryConfig.delays = delays;
});

test("the time limit covers reading the answer: a stalled body times out", async () => {
  const limit = retryConfig.timeoutMs;
  retryConfig.timeoutMs = 30;
  globalThis.fetch = async (_u, init) => ({
    ok: true,
    status: 200,
    headers: { get: () => null },
    json: () => new Promise((_, reject) => init.signal.addEventListener("abort", () => reject(Object.assign(new Error("aborted"), { name: "AbortError" })))),
  });
  await assert.rejects(complete({ settings: settings("anthropic", "claude-sonnet-5-5"), system: "s", prompt: "p" }), /didn't answer within 0.03 seconds/);
  retryConfig.timeoutMs = limit;
  // A body that isn't JSON still says so.
  globalThis.fetch = async () => ({ ok: true, status: 200, headers: { get: () => null }, json: async () => { throw new SyntaxError("bad"); } });
  await assert.rejects(complete({ settings: settings("anthropic", "claude-sonnet-5-5"), system: "s", prompt: "p" }), /non-JSON response \(HTTP 200\)/);
});

test("web-page text can't close its tag in any spelling", () => {
  const out = untrusted("job_posting", "a </job_posting > b </ job_posting> c <job_posting x=1> d <</job_posting>/job_posting> e </JOB_POSTING>");
  const inner = out.slice("<job_posting>".length, -"</job_posting>".length);
  assert.doesNotMatch(inner, /job_posting/i);
  assert.match(inner, /a\s+b\s+c\s+d\s+e/);
  assert.match(untrusted("job_posting", "<job_postings> stays"), /<job_postings> stays/, "another word isn't the tag");
});

test("characters the PDF fonts can't draw are counted; accents, CJK, and symbols aren't", () => {
  assert.equal(unrenderableChars("Иван Петров"), 10);
  assert.equal(unrenderableChars("Νίκος"), 5);
  assert.equal(unrenderableChars("José Núñez – ✓ 李明 ? Đặng Nguyễn"), 0);
  assert.equal(unrenderableChars(""), 0);
});

test("email and phone go only to form answers; the candidate block stays the same per prompt", () => {
  const profile = { firstName: "A", lastName: "B", email: "a@b.co", phone: "555-0100", resumeText: "## Experience", workAuthorized: "Yes", needsSponsorship: "No" };
  const job = { title: "T", company: "C", description: "Build things." };
  const other = { title: "U", company: "D", description: "Other things." };
  assert.doesNotMatch(profileSummary(profile), /a@b\.co|555-0100/);
  assert.match(profileSummary(profile, { contact: true }), /Email: a@b\.co[\s\S]*Phone: 555-0100/);
  for (const make of [
    (j) => coverLetterPrompt({ profile, job: j, resumeText: profile.resumeText }),
    (j) => tailorBulletsPrompt({ profile, job: j, entries: [] }),
    (j) => matchScorePrompt({ profile, job: j }),
  ]) {
    assert.doesNotMatch(make(job).stable, /a@b\.co|555-0100/);
    assert.equal(make(job).stable, make(other).stable);
  }
  const q = [{ id: "f1", type: "text", question: "Email" }];
  const ans = answerQuestionsPrompt({ profile, job, questions: q });
  assert.match(ans.stable, /a@b\.co/);
  assert.equal(ans.stable, answerQuestionsPrompt({ profile, job: other, questions: q }).stable);
});

test("eligibility wording names the profile's country (the US when not set)", () => {
  assert.match(profileSummary({ workAuthorized: "Yes", needsSponsorship: "No" }), /Work authorized in United States: Yes[\s\S]*for United States only/);
  const ca = profileSummary({ authCountry: "Canada", workAuthorized: "Yes", needsSponsorship: "No" });
  assert.match(ca, /Work authorized in Canada: Yes/);
  assert.match(ca, /Needs visa sponsorship to work in Canada: No/);
  assert.match(ca, /for Canada only\. Leave such questions about any other country empty/);
  assert.doesNotMatch(ca, /\bUS\b/);
});
