// Provider-agnostic LLM client. Calls go straight from the extension to the provider
// with the user's own key. Nothing is proxied through a third-party server.

import { localAvailability, localComplete } from "./localai.js";

export class LLMError extends Error {}

// Which AI answers: "key" (the chosen provider, with its key), "chrome" (no key, and Chrome's
// built-in model is downloaded), or null (neither). A keyed call never touches the built-in model.
export async function aiBackend(settings) {
  if (settings?.keys?.[settings.provider]) return "key";
  return (await localAvailability()) === "available" ? "chrome" : null;
}

const CUT_OFF = "The AI's answer was cut off before it finished. Try again, or pick a model with a larger output limit.";
const REASONING_HEADROOM = 6000;

// files: optional [{ base64, mime: "application/pdf", name }] sent alongside the prompt.
// fast: short, latency-sensitive calls. Uses settings.fastModels and turns off extended reasoning.
// webSearch: the model may search the web first (Outreach's people search), with each provider's
// own search tool; maxSearches caps how many searches. Answers come back as text either way.
// stable: text that's the same from call to call (the candidate's profile and resume). It goes
// first, so providers can reuse it: Anthropic caches it (cache_control), OpenAI and Gemini cache a
// repeated start of a prompt by themselves.
// effort: "low" | "medium" | "high", how hard the model reasons before answering. Reasoning is
// billed as output and counts toward maxTokens, so most calls ask for low or medium. Fast calls
// always use the lowest setting.
export async function complete({ settings, system, prompt, stable = "", maxTokens = 4000, json = false, files = [], fast = false, webSearch = false, maxSearches = 5, effort = null }) {
  const provider = settings.provider;
  const key = settings.keys?.[provider];
  const model = (fast && settings.fastModels?.[provider]) || settings.models?.[provider];
  if (!key) {
    // No key: Chrome's built-in model, when it's downloaded (localai.js). It can't search or read files.
    if ((await aiBackend(settings)) !== "chrome") throw new LLMError(`No API key set for ${provider}. Add one in OpenApply settings.`);
    if (webSearch) throw new LLMError("This needs an API key (it searches the web).");
    if (files?.length) throw new LLMError("This needs an API key (it reads a file).");
    return localComplete({ system, prompt: stable ? `${stable}\n\n${prompt}` : prompt, json });
  }
  if (!model) throw new LLMError(`No model set for ${provider}.`);

  const search = webSearch ? { maxSearches } : null;
  const whole = stable ? `${stable}\n\n${prompt}` : prompt;
  try {
    if (provider === "anthropic") return await anthropic({ key, model, system, prompt, stable, maxTokens, files, search, effort: fast ? "low" : effort });
    if (provider === "openai") return search ? await openaiSearch({ key, model, system, prompt: whole, maxTokens, search, effort, fast }) : await openai({ key, model, system, prompt: whole, maxTokens, json, files, fast, effort });
    if (provider === "gemini") return await gemini({ key, model, system, prompt: whole, maxTokens, json: json && !search, files, fast, search, effort });
  } catch (e) {
    // The model or the account can't search (an org setting, or a model without the tool).
    if (search && e instanceof LLMError && /HTTP 400/.test(e.message) && SEARCH_UNSUPPORTED_RE.test(e.message)) {
      throw new LLMError(`Web search isn't available for ${model}. Try another model in Settings, or add the person yourself.`);
    }
    throw e;
  }
  throw new LLMError(`Unknown provider: ${provider}`);
}
const SEARCH_UNSUPPORTED_RE = /web.?search|google.?search|search tool|tool.{0,40}(not (supported|enabled|available)|unsupported)/i;

// A reply that isn't valid JSON is asked for once more (a rare hiccup costs one call, not a redo
// of the whole step by hand). A search isn't repeated: it's the expensive part.
export async function completeJSON(opts) {
  const text = await complete({ ...opts, json: true });
  try {
    return parseJSONLoose(text);
  } catch (e) {
    if (opts.webSearch) throw e instanceof LLMError ? e : new LLMError("Model did not return valid JSON.");
    try {
      return parseJSONLoose(await complete({ ...opts, json: true }));
    } catch (e2) {
      throw e2 instanceof LLMError ? e2 : new LLMError("Model did not return valid JSON.");
    }
  }
}

// Claude models that take output_config.effort (Haiku 4.5 and Sonnet 4.5 reject it).
const ANTHROPIC_EFFORT_RE = /^claude-(opus-4-[5-9]|opus-[5-9]|sonnet-4-6|sonnet-[5-9]|fable|mythos)/;
// Models with the web search tool that filters results before the model reads them (fewer tokens).
const ANTHROPIC_SEARCH_V2_RE = /^claude-(opus-4-[6-9]|opus-[5-9]|sonnet-4-6|sonnet-[5-9])/;
export const anthropicEffort = (model, effort) => (effort && ANTHROPIC_EFFORT_RE.test(model) ? effort : null);
export const anthropicSearchTool = (model) => (ANTHROPIC_SEARCH_V2_RE.test(model) ? "web_search_20260209" : "web_search_20250305");

async function anthropic({ key, model, system, prompt, stable = "", maxTokens, files, search = null, effort = null }) {
  // The stable part is its own block with a cache marker: a later call with the same system prompt
  // and the same candidate text reads it from the cache at a fraction of the price.
  const text = stable ? [{ type: "text", text: stable, cache_control: { type: "ephemeral" } }, { type: "text", text: prompt }] : [{ type: "text", text: prompt }];
  const content = files.length || stable
    ? [...files.map((f) => ({ type: "document", source: { type: "base64", media_type: f.mime, data: f.base64 } })), ...text]
    : prompt;
  const messages = [{ role: "user", content }];
  const body = {
    model,
    max_tokens: maxTokens,
    system,
    messages,
    ...(search ? { tools: [{ type: anthropicSearchTool(model), name: "web_search", max_uses: search.maxSearches }] } : {}),
  };
  const level = anthropicEffort(model, effort);
  if (level) body.output_config = { effort: level };
  const post = () =>
    fetchWithRetry("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-api-key": key,
        "anthropic-version": "2023-06-01",
        // Required for calls made from a browser context.
        "anthropic-dangerous-direct-browser-access": "true",
      },
      body: JSON.stringify(body),
    }).then((res) => readJSON(res, "Anthropic"));
  let data;
  try {
    data = await post();
  } catch (e) {
    // A model or account that doesn't take the setting: it's only a saving, so go without it.
    if (!body.output_config || !/effort|output_config/i.test(e.message)) throw e;
    delete body.output_config;
    data = await post();
  }
  // A long search can pause partway; sending its content back as the assistant's turn continues it.
  for (let i = 0; search && data.stop_reason === "pause_turn" && i < 3; i++) {
    messages.push({ role: "assistant", content: data.content });
    data = await post();
  }
  if (data.stop_reason === "max_tokens") throw new LLMError(CUT_OFF);
  if (data.stop_reason === "refusal") throw new LLMError("Anthropic declined to answer this request.");
  return (data.content || [])
    .filter((b) => b.type === "text")
    .map((b) => b.text)
    .join("");
}

async function openai({ key, model, system, prompt, maxTokens, json, files, fast, effort: level = null }) {
  const content = files.length
    ? [
        ...files.map((f) => ({ type: "file", file: { filename: f.name || "file.pdf", file_data: `data:${f.mime};base64,${f.base64}` } })),
        { type: "text", text: prompt },
      ]
    : prompt;
  const body = {
    model,
    messages: [
      { role: "system", content: system },
      { role: "user", content },
    ],
    // Reasoning models spend completion tokens on reasoning first, so leave room for the answer.
    max_completion_tokens: isOpenaiReasoning(model) ? maxTokens + REASONING_HEADROOM : maxTokens,
  };
  if (json) body.response_format = { type: "json_object" };
  // Reasoning models think before answering (medium by default); quick calls use the lowest setting
  // the model takes, other calls the effort asked for.
  const effort = openaiEffort(model, level, fast);
  if (effort) body.reasoning_effort = effort;
  const post = () =>
    fetchWithRetry("https://api.openai.com/v1/chat/completions", {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${key}` },
      body: JSON.stringify(body),
    }).then((res) => readJSON(res, "OpenAI"));
  let data;
  try {
    data = await post();
  } catch (e) {
    // Supported effort values differ between model versions; the setting is only a speed-up, so drop it.
    if (!effort || !/reasoning/i.test(e.message)) throw e;
    delete body.reasoning_effort;
    data = await post();
  }
  const choice = data.choices?.[0];
  if (choice?.finish_reason === "length") throw new LLMError(CUT_OFF);
  if (choice?.message?.refusal) throw new LLMError("OpenAI declined: " + choice.message.refusal);
  return choice?.message?.content || "";
}

// OpenAI's web search runs on the Responses API (Chat Completions has no search tool for most models).
async function openaiSearch({ key, model, system, prompt, maxTokens, effort: level = null, fast = false }) {
  const body = {
    model,
    instructions: system,
    input: prompt,
    tools: [{ type: "web_search" }],
    max_output_tokens: isOpenaiReasoning(model) ? maxTokens + REASONING_HEADROOM : maxTokens,
  };
  const effort = openaiEffort(model, level, fast);
  if (effort) body.reasoning = { effort };
  const post = () =>
    fetchWithRetry("https://api.openai.com/v1/responses", {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${key}` },
      body: JSON.stringify(body),
    }).then((res) => readJSON(res, "OpenAI"));
  let data;
  try {
    data = await post();
  } catch (e) {
    if (!effort || !/reasoning/i.test(e.message)) throw e;
    delete body.reasoning;
    data = await post();
  }
  if (data.status === "incomplete" && data.incomplete_details?.reason === "max_output_tokens") throw new LLMError(CUT_OFF);
  return (data.output || [])
    .filter((o) => o.type === "message")
    .flatMap((o) => o.content || [])
    .filter((c) => c.type === "output_text")
    .map((c) => c.text)
    .join("");
}

async function gemini({ key, model, system, prompt, maxTokens, json, files, fast, search = null, effort = null }) {
  const parts = [...files.map((f) => ({ inline_data: { mime_type: f.mime, data: f.base64 } })), { text: prompt }];
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;
  const generationConfig = { maxOutputTokens: maxTokens };
  if (json) generationConfig.responseMimeType = "application/json";
  // Gemini models "think" by default; quick calls turn it down. Thinking counts against
  // maxOutputTokens, so any call that may still think gets headroom for the answer.
  const thinking = fast ? geminiFastThinking(model) : geminiThinking(model, effort);
  if (thinking) generationConfig.thinkingConfig = thinking;
  if (thinking?.thinkingBudget !== 0) generationConfig.maxOutputTokens = maxTokens + REASONING_HEADROOM;
  const post = () =>
    fetchWithRetry(url, {
      method: "POST",
      headers: { "content-type": "application/json", "x-goog-api-key": key },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: system }] },
        contents: [{ role: "user", parts }],
        generationConfig,
        // Google Search grounding. JSON mode can't be combined with it (complete() turns json off).
        ...(search ? { tools: [{ google_search: {} }] } : {}),
      }),
    }).then((res) => readJSON(res, "Gemini"));
  let data;
  try {
    data = await post();
  } catch (e) {
    if (!thinking || !/think/i.test(e.message)) throw e;
    delete generationConfig.thinkingConfig;
    generationConfig.maxOutputTokens = maxTokens + REASONING_HEADROOM;
    data = await post();
  }
  const cand = data.candidates?.[0];
  if (!cand && data.promptFeedback?.blockReason) throw new LLMError(`Gemini blocked the request (${data.promptFeedback.blockReason}).`);
  if (cand?.finishReason === "MAX_TOKENS") throw new LLMError(CUT_OFF);
  if (cand?.finishReason && !["STOP", "MAX_TOKENS"].includes(cand.finishReason) && !cand.content?.parts?.length) {
    throw new LLMError(`Gemini stopped without an answer (${cand.finishReason}).`);
  }
  return (cand?.content?.parts || []).filter((p) => !p.thought).map((p) => p.text || "").join("");
}

// Lowest reasoning setting each OpenAI model family accepts: original GPT-5 models take "minimal",
// GPT-5.1 takes "none", later ones start at "low". GPT-6 Luna and Terra go down to "none"; Sol and
// Astra start at "low". null = not a reasoning model.
export function openaiFastEffort(model) {
  if (/^gpt-5(-mini|-nano)?(-\d{4}-\d{2}-\d{2})?$/.test(model)) return "minimal";
  if (/^gpt-5\.1/.test(model)) return "none";
  if (/^gpt-6(\.\d+)?-(luna|terra)/.test(model)) return "none";
  if (isOpenaiReasoning(model)) return "low";
  return null;
}

// The reasoning setting for one OpenAI call: the lowest one for quick calls, else the effort asked
// for ("low" and "medium" work on every reasoning model). null = leave the model's default.
export function openaiEffort(model, effort, fast = false) {
  if (fast) return openaiFastEffort(model);
  return effort && isOpenaiReasoning(model) ? effort : null;
}

// Gemini 3 and later take a thinking level ("low" and "medium" work on all of them); 2.5 and older
// keep their default.
export function geminiThinking(model, effort) {
  return effort && /gemini-([3-9]|\d{2})/.test(model) ? { thinkingLevel: effort } : null;
}

// GPT-5 and later, and the o-series, reason before answering.
export const isOpenaiReasoning = (model) => /^(gpt-([5-9]|\d{2})|o\d)/.test(model);

// Gemini 2.5 Flash turns thinking off with a zero budget; Gemini 3+ uses levels instead
// (Flash goes down to "minimal", Pro to "low"). 2.5 Pro can't turn it down at all.
export function geminiFastThinking(model) {
  if (/gemini-2\.5-flash/.test(model)) return { thinkingBudget: 0 };
  if (/gemini-([3-9]|\d{2})/.test(model)) return { thinkingLevel: /flash|lite/.test(model) ? "minimal" : "low" };
  return null;
}

// fetch with a time limit (a hung request would leave autofill stuck on "filling…") and a couple
// of retries when the provider is rate limited or overloaded, or the network dropped the request.
// The time limit covers reading the answer too: a body that stops arriving times out the same way.
const RETRY_STATUS = new Set([429, 500, 502, 503, 529]);
export const retryConfig = { delays: [2000, 5000], timeoutMs: 120000 }; // ms; exported so tests can shorten them
const timedOut = () => new LLMError(`The AI didn't answer within ${retryConfig.timeoutMs / 1000} seconds. Try again.`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Returns the response with its JSON body already read (res.json() gives it, or the read's error).
async function fetchWithRetry(url, init) {
  for (let attempt = 0; ; attempt++) {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), retryConfig.timeoutMs);
    let wait = 0;
    try {
      let res;
      try {
        res = await fetch(url, { ...init, signal: ctl.signal });
      } catch (e) {
        if (e?.name === "AbortError") throw timedOut();
        // "Failed to fetch": the connection dropped or never opened. Worth the same retries.
        if (!(e instanceof TypeError) || attempt >= retryConfig.delays.length) throw e;
        wait = retryConfig.delays[attempt];
      }
      if (res) {
        if (!RETRY_STATUS.has(res.status) || attempt >= retryConfig.delays.length) {
          let body;
          let failed = null;
          try {
            body = await res.json();
          } catch (e) {
            if (e?.name === "AbortError") throw timedOut();
            failed = e;
          }
          return { ok: res.ok, status: res.status, headers: res.headers, json: async () => { if (failed) throw failed; return body; } };
        }
        const after = Number(res.headers?.get?.("retry-after")) * 1000;
        wait = Math.min(after || retryConfig.delays[attempt], 10000);
        try {
          res.body?.cancel?.()?.catch?.(() => {});
        } catch {}
      }
    } finally {
      clearTimeout(timer);
    }
    await sleep(wait);
  }
}

async function readJSON(res, name) {
  let data;
  try {
    data = await res.json();
  } catch {
    throw new LLMError(`${name} returned a non-JSON response (HTTP ${res.status}).`);
  }
  if (!res.ok) {
    const msg = data?.error?.message || data?.error || JSON.stringify(data).slice(0, 300);
    throw new LLMError(`${name} error (HTTP ${res.status}): ${msg}`);
  }
  return data;
}

export function parseJSONLoose(text) {
  if (!text) throw new LLMError("Empty response from model.");
  let t = text.trim();
  const fence = t.match(/```(?:json)?\s*([\s\S]*?)```/);
  if (fence) t = fence[1].trim();
  try {
    return JSON.parse(t);
  } catch {
    const start = t.search(/[\[{]/);
    const end = Math.max(t.lastIndexOf("}"), t.lastIndexOf("]"));
    if (start >= 0 && end > start) {
      return JSON.parse(t.slice(start, end + 1));
    }
    throw new LLMError("Model did not return valid JSON.");
  }
}
