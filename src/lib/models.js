// The models offered in Settings for each provider (main and quick), checked against each
// provider's model pages in December 2026, and the retired ones that saved settings move off.
// Any other model ID still works: Settings has a "Custom" choice.

export const MODELS = {
  anthropic: [
    { id: "claude-sonnet-5-5", name: "Claude Sonnet 5.5", note: "Recommended" },
    { id: "claude-opus-5-5", name: "Claude Opus 5.5", note: "Most capable Opus" },
    { id: "claude-fable-5-1", name: "Claude Fable 5.1", note: "Most capable, priciest" },
    { id: "claude-haiku-4-5", name: "Claude Haiku 4.5", note: "Fastest, cheapest", quick: true },
  ],
  openai: [
    { id: "gpt-6.2-sol", name: "GPT-6.2 Sol", note: "Recommended" },
    { id: "gpt-6.2-astra", name: "GPT-6.2 Astra", note: "Most capable" },
    { id: "gpt-6.1-terra", name: "GPT-6.1 Terra", note: "Fast, efficient", quick: true },
    { id: "gpt-6-luna", name: "GPT-6 Luna", note: "Fastest, cheapest", quick: true },
  ],
  gemini: [
    { id: "gemini-4-hydrogen", name: "Gemini 4 Hydrogen", note: "Recommended, free tier", quick: true },
    { id: "gemini-4-neon", name: "Gemini 4 Neon", note: "Paid only" },
    { id: "gemini-4-carbon", name: "Gemini 4 Carbon", note: "Most capable, paid only" },
    { id: "gemini-3.8-flash", name: "Gemini 3.8 Flash", note: "" },
    { id: "gemini-3.5-flash-lite", name: "Gemini 3.5 Flash-Lite", note: "Fastest, free tier", quick: true },
  ],
};

// Retired or retiring model IDs and what each provider lists as the replacement.
export const RETIRED = {
  "claude-haiku-4-5-20251001": "claude-haiku-4-5",
  "gpt-5-mini": "gpt-6.1-terra", // shut down Dec 11, 2026
  "gpt-5-nano": "gpt-6-luna", // shut down Dec 11, 2026
  "gemini-2.5-flash": "gemini-3.5-flash-lite",
  "gemini-2.5-pro": "gemini-3.8-flash",
  "gemini-4-argon": "gemini-4-carbon", // leaves Dec 15, 2026
};

// Saved model choices with retired IDs replaced. Returns the same object when nothing changed.
export function withCurrentModels(settings) {
  let changed = false;
  const fix = (map = {}) =>
    Object.fromEntries(Object.entries(map).map(([k, v]) => {
      const next = RETIRED[v] || v;
      if (next !== v) changed = true;
      return [k, next];
    }));
  const models = fix(settings.models);
  const fastModels = fix(settings.fastModels);
  return changed ? { ...settings, models, fastModels } : settings;
}

// The list to show for one provider's main or quick model: quick lists the fast models first.
export function modelChoices(provider, { quick = false } = {}) {
  const list = MODELS[provider] || [];
  return quick ? [...list.filter((m) => m.quick), ...list.filter((m) => !m.quick)] : list;
}
