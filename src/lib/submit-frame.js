// The side panel's "Submit application" asks every frame OpenApply runs in on a page (the page itself,
// an embedded Greenhouse form, ...) whether its form is ready, each on its own, and only the one that
// is gets the confirming press. A page-wide message used to reach every frame, so a second form on the
// page (a company page's own form around an embedded one) could be submitted too.

const NOT_FORM_RE = /^This isn't the application form/;
export const MANY_FORMS = "This page has more than one form OpenApply could submit. Click Submit on the page yourself.";

// answers: each frame's oa:submit reply with its frameId ({ frameId, ok, ready, generic, error,
// missing }), or null for a frame that didn't answer. Returns { frame } (the reply to confirm in) or
// { error, missing } to show.
export function pickSubmitFrame(answers = []) {
  const ready = answers.filter((a) => a?.ok && a.ready);
  if (ready.length === 1) return { frame: ready[0] };
  if (ready.length > 1) {
    // A site OpenApply has an adapter for beats a form read the generic way (the page around it).
    const own = ready.filter((a) => !a.generic);
    return own.length === 1 ? { frame: own[0] } : { error: MANY_FORMS };
  }
  // None ready: the reply that says the most. Required fields left empty first, then anything from a
  // frame that has the form (a sign-in, not the last step), then "not the form" from the others.
  const failed = answers.filter((a) => a && !a.ok);
  const best = failed.find((a) => a.missing?.length) || failed.find((a) => !NOT_FORM_RE.test(a.error || "")) || failed[0];
  return { error: best?.error || "Couldn't submit this application.", missing: best?.missing };
}
