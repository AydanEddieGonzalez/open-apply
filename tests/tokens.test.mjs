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
