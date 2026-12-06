// complete({ webSearch: true }): each provider's search tool is sent, the answer is read past the
// search steps, and a model or account without search gets a plain message.
import { test } from "node:test";
import assert from "node:assert/strict";

const { complete } = await import("../src/lib/llm.js");

let calls = [];
const respond = (status, body) => ({ ok: status < 400, status, headers: { get: () => null }, json: async () => body });
const fakeFetch = (replies) => {
  calls = [];
  let i = 0;
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), body: JSON.parse(init.body) });
    const r = replies[Math.min(i++, replies.length - 1)];
    return respond(r.status || 200, r.body);
  };
};
const settings = (provider, model) => ({ provider, keys: { [provider]: "k" }, models: { [provider]: model } });

test("Anthropic: the web search tool is sent and the answer is the text after the searches", async () => {
  fakeFetch([{ body: { stop_reason: "end_turn", content: [{ type: "server_tool_use", name: "web_search" }, { type: "web_search_tool_result", content: [] }, { type: "text", text: "[" }, { type: "text", text: "]" }] } }]);
  const out = await complete({ settings: settings("anthropic", "claude-sonnet-5-5"), system: "s", prompt: "p", webSearch: true, maxSearches: 4 });
  assert.equal(out, "[]");
  assert.equal(calls[0].url, "https://api.anthropic.com/v1/messages");
  assert.deepEqual(calls[0].body.tools, [{ type: "web_search_20260209", name: "web_search", max_uses: 4 }], "Sonnet 5.5 gets the search tool that filters results");
  fakeFetch([{ body: { stop_reason: "end_turn", content: [{ type: "text", text: "[]" }] } }]);
  await complete({ settings: settings("anthropic", "claude-haiku-4-5"), system: "s", prompt: "p", webSearch: true, maxSearches: 4 });
  assert.equal(calls[0].body.tools[0].type, "web_search_20250305", "older models keep the basic tool");
});

test("Anthropic: a search that pauses is continued", async () => {
  const partial = [{ type: "server_tool_use", name: "web_search" }];
  fakeFetch([
    { body: { stop_reason: "pause_turn", content: partial } },
    { body: { stop_reason: "end_turn", content: [{ type: "text", text: "done" }] } },
  ]);
  const out = await complete({ settings: settings("anthropic", "claude-sonnet-5-5"), system: "s", prompt: "p", webSearch: true });
  assert.equal(out, "done");
  assert.deepEqual(calls[1].body.messages.at(-1), { role: "assistant", content: partial });
});

test("OpenAI: the Responses API with its web search tool, answer from output_text", async () => {
  fakeFetch([{ body: { output: [{ type: "web_search_call" }, { type: "message", content: [{ type: "output_text", text: "[]" }] }] } }]);
  const out = await complete({ settings: settings("openai", "gpt-5-mini"), system: "sys", prompt: "p", json: true, webSearch: true });
  assert.equal(out, "[]");
  assert.equal(calls[0].url, "https://api.openai.com/v1/responses");
  assert.deepEqual(calls[0].body.tools, [{ type: "web_search" }]);
  assert.equal(calls[0].body.instructions, "sys");
  assert.equal(calls[0].body.input, "p");
});

test("Gemini: Google Search grounding, without JSON mode", async () => {
  fakeFetch([{ body: { candidates: [{ content: { parts: [{ text: "[]" }] }, finishReason: "STOP" }] } }]);
  const out = await complete({ settings: settings("gemini", "gemini-2.5-flash"), system: "s", prompt: "p", json: true, webSearch: true });
  assert.equal(out, "[]");
  assert.deepEqual(calls[0].body.tools, [{ google_search: {} }]);
  assert.equal(calls[0].body.generationConfig.responseMimeType, undefined);
});

test("a model or account without web search says so plainly", async () => {
  fakeFetch([{ status: 400, body: { error: { message: "web_search tool is not enabled for this organization" } } }]);
  await assert.rejects(
    complete({ settings: settings("anthropic", "claude-sonnet-5-5"), system: "s", prompt: "p", webSearch: true }),
    /^LLMError: Web search isn't available for claude-sonnet-5-5\. Try another model in Settings, or add the person yourself\.$|Web search isn't available for claude-sonnet-5-5/
  );
  fakeFetch([{ status: 400, body: { error: { message: "max_tokens: must be positive" } } }]);
  await assert.rejects(complete({ settings: settings("anthropic", "claude-sonnet-5-5"), system: "s", prompt: "p", webSearch: true }), /max_tokens/, "other errors pass through");
});
