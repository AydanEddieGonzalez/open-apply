// Chrome's built-in model (Gemini Nano, the Prompt API's LanguageModel): the AI used when the chosen
// provider has no key. It runs on this computer, so nothing is sent anywhere. It's weaker than the
// cloud models, so everything it makes is labeled (madeBy: "chrome"). Design:
// docs/superpowers/specs/2026-12-11-no-key-ai-design.md. The background service worker calls it
// directly; the first download needs a click, so only Settings' Turn on starts it (local-ai-ui.js).

import { LLMError } from "./llm.js";

export const TOO_LONG = "This is too long for Chrome's built-in AI. Add an API key for this one.";
export const TIMED_OUT = "Chrome's built-in AI took too long. Try again, or add an API key.";
// How long one built-in prompt may run (tests shorten it).
export const localConfig = { timeoutMs: 180000 };
export const NOTE ="Made with Chrome's built-in AI, which is less accurate than an API key.";

// The same options for availability() and create(), as Chrome asks.
export const LOCAL_OPTIONS = {
  expectedInputs: [{ type: "text", languages: ["en"] }],
  expectedOutputs: [{ type: "text", languages: ["en"] }],
};

// "unavailable" | "downloadable" | "downloading" | "available". Missing or blocked counts as unavailable.
export async function localAvailability() {
  try {
    if (typeof globalThis.LanguageModel?.availability !== "function") return "unavailable";
    return (await globalThis.LanguageModel.availability(LOCAL_OPTIONS)) || "unavailable";
  } catch {
    return "unavailable";
  }
}

// One session per call (calls are independent, and a session's context fills up), destroyed after.
export async function localComplete({ system = "", prompt, json = false }) {
  let session;
  try {
    session = await globalThis.LanguageModel.create({
      ...LOCAL_OPTIONS,
      ...(system ? { initialPrompts: [{ role: "system", content: system }] } : {}),
    });
  } catch (e) {
    throw new LLMError(`Chrome's built-in AI couldn't start: ${e?.message || e}`);
  }
  try {
    const opts = json ? { responseConstraint: { type: "object" } } : {};
    if (typeof session.measureContextUsage === "function" && Number.isFinite(session.contextWindow)) {
      const need = await session.measureContextUsage(prompt, opts);
      if (need > session.contextWindow - (session.contextUsage || 0)) throw new LLMError(TOO_LONG);
    }
    // A prompt can run for minutes on a slow computer. The service worker stops after ~30s without
    // extension events, so a cheap extension call every 20s keeps it alive, and a time limit ends a
    // prompt that never answers (destroying the session stops it).
    const ctrl = new AbortController();
    let timer;
    const keepAlive = setInterval(() => {
      try {
        globalThis.chrome?.runtime?.getPlatformInfo?.(() => {});
      } catch {}
    }, 20000);
    try {
      const timedOut = new Promise((_, reject) => {
        timer = setTimeout(() => {
          ctrl.abort();
          reject(new LLMError(TIMED_OUT));
        }, localConfig.timeoutMs);
      });
      return String((await Promise.race([session.prompt(prompt, { ...opts, signal: ctrl.signal }), timedOut])) ?? "");
    } catch (e) {
      if (e?.name === "QuotaExceededError") throw new LLMError(TOO_LONG);
      if (ctrl.signal.aborted) throw new LLMError(TIMED_OUT);
      throw e instanceof LLMError ? e : new LLMError(`Chrome's built-in AI failed: ${e?.message || e}`);
    } finally {
      clearTimeout(timer);
      clearInterval(keepAlive);
    }
  } finally {
    try {
      session.destroy?.();
    } catch {}
  }
}
