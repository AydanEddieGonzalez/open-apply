// No-key AI: Chrome's built-in model (LanguageModel) when the chosen provider has no key.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { complete, completeJSON, aiBackend } from "../src/lib/llm.js";
import { localAvailability, TOO_LONG } from "../src/lib/localai.js";

let made;
const fakeModel = ({ availability = "available", reply = "hi", window = 4000, usage = 100, measure = 50 } = {}) => {
  made = [];
  globalThis.LanguageModel = {
    availability: async () => availability,
    create: async (opts) => {
      const s = {
        opts,
        prompts: [],
        contextWindow: window,
        contextUsage: usage,
        measureContextUsage: async () => measure,
        prompt: async (text, o) => (s.prompts.push({ text, o }), typeof reply === "function" ? reply(text) : reply),
        destroyed: false,
        destroy: () => (s.destroyed = true),
      };
      made.push(s);
      return s;
    },
  };
};
const noKey = { provider: "anthropic", keys: {}, models: { anthropic: "claude-sonnet-5-5" }, fastModels: {} };
const withKey = { ...noKey, keys: { anthropic: "k" } };

beforeEach(() => delete globalThis.LanguageModel);

test("backend: a key wins, and the built-in model is never touched", async () => {
  fakeModel();
  assert.equal(await aiBackend(withKey), "key");
  assert.equal(made.length, 0);
});

test("backend: no key uses the built-in model only when it's downloaded", async () => {
  fakeModel();
  assert.equal(await aiBackend(noKey), "chrome");
  fakeModel({ availability: "downloadable" });
  assert.equal(await aiBackend(noKey), null);
  delete globalThis.LanguageModel;
  assert.equal(await aiBackend(noKey), null);
  assert.equal(await localAvailability(), "unavailable");
  globalThis.LanguageModel = { availability: async () => { throw new Error("blocked"); } };
  assert.equal(await aiBackend(noKey), null);
});

test("a key for another provider is still no key", async () => {
  fakeModel();
  assert.equal(await aiBackend({ ...noKey, keys: { openai: "k" } }), "chrome");
});

test("no key: complete runs on the built-in model, with the system prompt as its instructions", async () => {
  fakeModel({ reply: "local answer" });
  const out = await complete({ settings: noKey, system: "SYS", prompt: "TASK" });
  assert.equal(out, "local answer");
  assert.deepEqual(made[0].opts.initialPrompts, [{ role: "system", content: "SYS" }]);
  assert.equal(made[0].prompts[0].text, "TASK");
  assert.equal(made[0].destroyed, true);
});

test("no key: the stable block goes ahead of the task", async () => {
  fakeModel();
  await complete({ settings: noKey, system: "S", stable: "CANDIDATE", prompt: "TASK" });
  assert.equal(made[0].prompts[0].text, "CANDIDATE\n\nTASK");
});

test("no key: JSON asks for an object and is parsed", async () => {
  fakeModel({ reply: '{"a":1}' });
  assert.deepEqual(await completeJSON({ settings: noKey, system: "S", prompt: "P" }), { a: 1 });
  assert.deepEqual(made[0].prompts[0].o.responseConstraint, { type: "object" });
});

test("no key: a prompt over the model's room fails with the too-long message", async () => {
  fakeModel({ window: 1000, usage: 400, measure: 700 });
  await assert.rejects(complete({ settings: noKey, system: "S", prompt: "P" }), (e) => e.message === TOO_LONG);
  assert.equal(made[0].destroyed, true);
});

test("no key: web search and files need a key", async () => {
  fakeModel();
  await assert.rejects(complete({ settings: noKey, system: "S", prompt: "P", webSearch: true }), /This needs an API key \(it searches the web\)\./);
  await assert.rejects(complete({ settings: noKey, system: "S", prompt: "P", files: [{ base64: "x", mime: "application/pdf" }] }), /needs an API key/);
});

test("no key and no built-in model: today's error", async () => {
  await assert.rejects(complete({ settings: noKey, system: "S", prompt: "P" }), /No API key set for anthropic/);
});

test("no key: a built-in prompt that never answers times out with a clear message", async () => {
  const { localConfig } = await import("../src/lib/localai.js");
  const was = localConfig.timeoutMs;
  localConfig.timeoutMs = 50;
  fakeModel({ reply: () => new Promise(() => {}) });
  await assert.rejects(complete({ settings: noKey, system: "S", prompt: "P" }), /took too long/);
  assert.equal(made[0].destroyed, true);
  localConfig.timeoutMs = was;
});
