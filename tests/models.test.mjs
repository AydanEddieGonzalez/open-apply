// Model choices in Settings, retired model IDs, and the per-model request settings in llm.js.
import { test } from "node:test";
import assert from "node:assert/strict";
import { MODELS, RETIRED, withCurrentModels, modelChoices } from "../src/lib/models.js";
import { DEFAULT_SETTINGS } from "../src/lib/storage.js";
import { openaiFastEffort, isOpenaiReasoning, geminiFastThinking } from "../src/lib/llm.js";

test("every provider offers models, and the defaults are among them", () => {
  for (const p of ["anthropic", "openai", "gemini"]) {
    const ids = MODELS[p].map((m) => m.id);
    assert.ok(ids.length >= 3, p);
    assert.ok(ids.includes(DEFAULT_SETTINGS.models[p]), `${p} main default is offered`);
    assert.ok(ids.includes(DEFAULT_SETTINGS.fastModels[p]), `${p} quick default is offered`);
    assert.ok(!ids.some((id) => RETIRED[id]), `${p} offers no retired model`);
  }
  assert.ok(modelChoices("openai", { quick: true })[0].quick, "quick lists fast models first");
});

test("retired models in saved settings become their replacement", () => {
  const s = { provider: "openai", models: { openai: "gpt-5-mini", gemini: "gemini-2.5-flash", anthropic: "claude-sonnet-5-5" }, fastModels: { openai: "gpt-5-nano", anthropic: "claude-haiku-4-5-20251001", gemini: "" } };
  const out = withCurrentModels(s);
  assert.deepEqual(out.models, { openai: "gpt-6.1-terra", gemini: "gemini-3.5-flash-lite", anthropic: "claude-sonnet-5-5" });
  assert.deepEqual(out.fastModels, { openai: "gpt-6-luna", anthropic: "claude-haiku-4-5", gemini: "" });
  const current = { models: { openai: "gpt-6.2-sol" }, fastModels: { openai: "my-custom-model" } };
  assert.equal(withCurrentModels(current), current, "unchanged settings are returned as they are");
});

test("GPT-6 models get reasoning room and their lowest effort", () => {
  assert.ok(isOpenaiReasoning("gpt-6.2-sol") && isOpenaiReasoning("gpt-6-luna") && isOpenaiReasoning("gpt-5-mini") && isOpenaiReasoning("o3"));
  assert.ok(!isOpenaiReasoning("gpt-4.1"));
  assert.equal(openaiFastEffort("gpt-6-luna"), "none");
  assert.equal(openaiFastEffort("gpt-6.1-terra"), "none");
  assert.equal(openaiFastEffort("gpt-6.2-sol"), "low");
  assert.equal(openaiFastEffort("gpt-6.2-astra"), "low");
  assert.deepEqual(geminiFastThinking("gemini-4-hydrogen"), { thinkingLevel: "low" }, "Gemini 4 has no minimal level");
  assert.deepEqual(geminiFastThinking("gemini-3.5-flash-lite"), { thinkingLevel: "minimal" });
});
