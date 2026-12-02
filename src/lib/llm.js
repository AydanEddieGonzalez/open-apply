// Provider-agnostic LLM client. Calls go straight from the extension to the provider
// with the user's own key. Nothing is proxied through a third-party server.

export class LLMError extends Error {}

// files: optional [{ base64, mime: "application/pdf", name }] sent alongside the prompt.
// fast: short, latency-sensitive calls. Uses settings.fastModels and turns off extended reasoning.
export async function complete({ settings, system, prompt, maxTokens = 4000, json = false, files = [], fast = false }) {
  const provider = settings.provider;
  const key = settings.keys?.[provider];
  const model = (fast && settings.fastModels?.[provider]) || settings.models?.[provider];
  if (!key) throw new LLMError(`No API key set for ${provider}. Add one in OpenApply settings.`);
  if (!model) throw new LLMError(`No model set for ${provider}.`);

  if (provider === "anthropic") return anthropic({ key, model, system, prompt, maxTokens, files });
  if (provider === "openai") return openai({ key, model, system, prompt, maxTokens, json, files, fast });
  if (provider === "gemini") return gemini({ key, model, system, prompt, maxTokens, json, files, fast });
  throw new LLMError(`Unknown provider: ${provider}`);
}

export async function completeJSON(opts) {
  const text = await complete({ ...opts, json: true });
  return parseJSONLoose(text);
}

async function anthropic({ key, model, system, prompt, maxTokens, files }) {
  const content = files.length
    ? [
        ...files.map((f) => ({ type: "document", source: { type: "base64", media_type: f.mime, data: f.base64 } })),
        { type: "text", text: prompt },
      ]
    : prompt;
  const res = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-api-key": key,
      "anthropic-version": "2023-06-01",
      // Required for calls made from a browser context.
      "anthropic-dangerous-direct-browser-access": "true",
    },
    body: JSON.stringify({
      model,
      max_tokens: maxTokens,
      system,
      messages: [{ role: "user", content }],
    }),
  });
  const data = await readJSON(res, "Anthropic");
  return (data.content || [])
    .filter((b) => b.type === "text")
    .map((b) => b.text)
    .join("");
}

async function openai({ key, model, system, prompt, maxTokens, json, files, fast }) {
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
    max_completion_tokens: maxTokens,
  };
  if (json) body.response_format = { type: "json_object" };
  // GPT-5 models reason before answering by default; for quick calls that's most of the wait.
  if (fast && /^gpt-5/.test(model)) body.reasoning_effort = "minimal";
  const res = await fetch("https://api.openai.com/v1/chat/completions", {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${key}` },
    body: JSON.stringify(body),
  });
  const data = await readJSON(res, "OpenAI");
  return data.choices?.[0]?.message?.content || "";
}

async function gemini({ key, model, system, prompt, maxTokens, json, files, fast }) {
  const parts = [...files.map((f) => ({ inline_data: { mime_type: f.mime, data: f.base64 } })), { text: prompt }];
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;
  const generationConfig = { maxOutputTokens: maxTokens };
  if (json) generationConfig.responseMimeType = "application/json";
  // Flash models "think" by default; a zero budget skips it for quick calls (Pro can't turn it off).
  if (fast && /flash/.test(model)) generationConfig.thinkingConfig = { thinkingBudget: 0 };
  const res = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json", "x-goog-api-key": key },
    body: JSON.stringify({
      systemInstruction: { parts: [{ text: system }] },
      contents: [{ role: "user", parts }],
      generationConfig,
    }),
  });
  const data = await readJSON(res, "Gemini");
  return (data.candidates?.[0]?.content?.parts || []).map((p) => p.text || "").join("");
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
