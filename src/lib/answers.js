// Common questions: answers the user keeps in their profile (Career hub -> Common questions) and
// answers learned from applications they submit. Autofill reuses them before asking the AI.
// profile.answers: [{ q, a, kind: "yesno" | "text", learned?, updatedAt? }]
// A deleted learned answer stays as { q, a: "", ignored: true } so it isn't learned again.

export const COMMON_QUESTIONS = [
  { q: "Are you willing to travel for work?", kind: "yesno" },
  { q: "Are you willing to work on-site in the office?", kind: "yesno" },
  { q: "Are you open to a hybrid schedule?", kind: "yesno" },
  { q: "Are you open to working remotely?", kind: "yesno" },
  { q: "Are you at least 18 years old?", kind: "yesno" },
  { q: "Can you pass a background check?", kind: "yesno" },
  { q: "Can you pass a drug screening?", kind: "yesno" },
  { q: "Do you have a valid driver's license?", kind: "yesno" },
  { q: "Do you have an active security clearance?", kind: "yesno" },
  // Worded with a list of visa codes that changes per employer ("H-1B, H-2B, H-4, L-1..."), so it's
  // matched by its pattern, not by shared words. A sponsorship question is the profile's, not this.
  { q: "Do you currently hold a nonimmigrant visa (H, L, E, J, or F)?", kind: "yesno", match: (q) => /non-?immigrant visa|\b(H-1B|F-1|J-1|L-1|E-[123])\b.{0,60}\bvisa/i.test(q) && /\b(hold|have|on|currently)\b/i.test(q) && !/sponsor/i.test(q) },
  { q: "Are you currently enrolled in a degree program?", kind: "yesno" },
  { q: "Are you able to work overtime or weekends if needed?", kind: "yesno" },
  { q: "How many years of professional experience do you have?", kind: "text" },
  { q: "What is your notice period?", kind: "text" },
];

const MAX_ANSWERS = 200;

// Secrets and personal IDs are never kept or reused: passwords (Workday's account step), PINs,
// verification codes, security questions, usernames, birth dates, and ID / card / bank / passport /
// license / tax numbers. "Do you have a valid driver's license?" is a yes/no question, not an ID,
// so a bare "license" doesn't count.
const SENSITIVE_RE = /pass(word|code|phrase)|passport|\bpin\b|verif(y|ication) code|one[- ]time|\botp\b|security (question|answer)|secret|social security|\bssn\b|\bsin\b|card number|credit card|\bcvv\b|\bcvc\b|routing|account number|\biban\b|licen[cs]e (number|no\b|#|id)|date of birth|\bdob\b|birth ?(day|date)|place of birth|\btax (id|number|identification)|\b(tin|itin)\b|national (id|identity|identification|insurance)|\bid (number|no\b|#)|identification number|user ?name|\blog ?in\b|maiden name|first (pet|car|school)|where you were born/i;
export const isSensitiveQuestion = (q) => SENSITIVE_RE.test(String(q || ""));

// Questions about the employer asking ("Have you worked for us?", "Do you have relatives who work
// here?"): worded the same at every company, but the answer belongs to one. Never learned or reused.
const EMPLOYER_RE = new RegExp(
  [
    String.raw`\b(worked|employed|interned|applied|contracted)\b.{0,40}\b(for us|with us|here|our (company|organi[sz]ation|team|firm|group)|this (company|organi[sz]ation|employer|firm|team))\b`,
    String.raw`\b(relatives?|family( members?)?|friends?|anyone|someone|people)\b.{0,40}\b(work|employed)\w*\b.{0,25}\b(for us|with us|here|(at|for) (our|this) (company|organi[sz]ation|firm|team))\b`,
    String.raw`\b(know anyone|relatives?|family members?)\b.{0,40}\b(our|this) (company|organi[sz]ation|firm|team)\b`,
    String.raw`\b(current|former|previous|past)( or (current|former|previous|past))? (employee|intern|contractor|worker)\b`,
  ].join("|"),
  "i"
);
export const isEmployerQuestion = (q) => EMPLOYER_RE.test(String(q || ""));

// The saved answers without any secret that got in before this filter existed.
export const withoutSensitive = (answers = []) => answers.filter((x) => !isSensitiveQuestion(x.q));

// Words that carry no meaning for matching questions to each other.
const STOP = new Set(
  "a an the of in on at to for and or with by from is are am be been do does did you your yours i me my we our us this that these those it its if can could would will should please any have has had currently there here what which who how when where whether".split(" ")
);
// A few word forms that mean the same thing in these questions.
const SAME = { willing: "open", able: "open", ok: "open", okay: "open", comfortable: "open", licence: "license", travelling: "travel", traveling: "travel", onsite: "site", office: "site" };

export function questionTokens(q) {
  return [
    ...new Set(
      String(q || "")
        .toLowerCase()
        .normalize("NFD")
        .replace(/[̀-ͯ]/g, "")
        .replace(/[^a-z0-9]+/g, " ")
        .split(" ")
        .filter((t) => !STOP.has(t)) // before stemming: "this" would become "thi" and slip through
        .map((t) => SAME[t] || t.replace(/(ing|s)$/, ""))
        .filter((t) => t.length > 1 || /\d/.test(t))
    ),
  ];
}

// Countries a question names. Case matters: "US" is the country, "us" is a pronoun.
const COUNTRIES = [
  ["us", /\bU\.?S\.?A?\b|United States|\bAmerica\b/],
  ["uk", /\bU\.?K\.?\b|United Kingdom|\bBritain\b|\bEngland\b/],
  ["ca", /\bCanada\b/i],
  ["eu", /\bEU\b|European Union/],
  ["au", /\bAustralia\b/i],
  ["in", /\bIndia\b/],
];
const countriesIn = (q) => COUNTRIES.filter(([, re]) => re.test(q)).map(([c]) => c).sort().join(",");
// The question without its country names (compared on their own, so "United States" and "US" match).
const withoutCountries = (q) => COUNTRIES.reduce((s, [, re]) => s.replace(new RegExp(re.source, re.flags + "g"), " "), q);

// Numbers a question names, as digits ("five days" and "5 days" are the same).
const NUMBER_WORDS = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, fifteen: 15, eighteen: 18, twenty: 20, thirty: 30, forty: 40, fifty: 50, hundred: 100 };
const numbersIn = (q) =>
  [...new Set((String(q).toLowerCase().match(/\d+(\.\d+)?|[a-z]+/g) || []).map((t) => (/\d/.test(t) ? String(Number(t)) : NUMBER_WORDS[t] != null ? String(NUMBER_WORDS[t]) : null)).filter(Boolean))].sort().join(",");

// Names in a question: capitalized words past its first word ("Stripe", "New York"), as tokens.
// A Title Case label capitalizes everything, so it names nothing this way.
function namesIn(q) {
  const words = q.replace(/^\W*\w+/, "").match(/[A-Za-z][A-Za-z0-9'’&.-]*/g) || [];
  const long = words.filter((w) => w.length > 3);
  if (long.length && long.filter((w) => /^[A-Z]/.test(w)).length / long.length >= 0.6) return new Set();
  return new Set(words.filter((w) => /^[A-Z]/.test(w) && w !== "I").flatMap((w) => questionTokens(w)));
}

// 0..1: shared meaningful words over all meaningful words (Jaccard). Questions about different
// countries ("relocate to the US?" vs "to the UK?"), numbers ("five days a week" vs "two days"),
// or companies and places ("worked at Google?" vs "at Meta?") are different questions, however
// alike the rest of the wording is.
export function similarity(a, b) {
  a = String(a || "");
  b = String(b || "");
  if (countriesIn(a) !== countriesIn(b) || numbersIn(a) !== numbersIn(b)) return 0;
  const x = questionTokens(withoutCountries(a));
  const y = new Set(questionTokens(withoutCountries(b)));
  if (!x.length || !y.size) return 0;
  const xs = new Set(x);
  const names = [...namesIn(withoutCountries(a)), ...namesIn(withoutCountries(b))];
  if (names.some((t) => xs.has(t) !== y.has(t))) return 0; // a name only one of them has
  const shared = x.filter((t) => y.has(t)).length;
  return shared / (x.length + y.size - shared);
}

// The saved answer for a question worded like this one, or undefined.
export function findAnswer(question, answers = []) {
  let best;
  let bestScore = 0;
  if (isSensitiveQuestion(question) || isEmployerQuestion(question)) return undefined;
  for (const it of answers) {
    if (it.ignored || !String(it.a ?? "").trim() || isSensitiveQuestion(it.q)) continue;
    const s = COMMON_QUESTIONS.find((c) => c.q === it.q)?.match?.(question) ? 1 : similarity(question, it.q);
    if (s > bestScore) {
      bestScore = s;
      best = it;
    }
  }
  return bestScore >= 0.6 ? best.a : undefined;
}

// Answers learned from an application, merged in: a question already saved (same wording or
// close to it) gets the new answer; a new question is added and marked learned. Questions the
// user deleted (ignored) are left alone.
export function mergeAnswers(existing = [], learned = [], now = Date.now()) {
  const out = withoutSensitive(existing).map((x) => ({ ...x }));
  for (const { q, a, kind } of learned) {
    const question = String(q || "").replace(/\s*\*\s*$/, "").replace(/\s+/g, " ").trim();
    const answer = String(a ?? "").trim();
    if (!question || !answer || answer.length > 300 || isSensitiveQuestion(question) || isEmployerQuestion(question)) continue;
    const same = (x) => x.q === question || similarity(question, x.q) >= 0.8;
    if (out.some((x) => x.ignored && same(x))) continue;
    const match = out.find(same);
    if (match) Object.assign(match, { a: answer, updatedAt: now });
    else out.push({ q: question, a: answer, kind: kind || (/^(yes|no)$/i.test(answer) ? "yesno" : "text"), learned: true, updatedAt: now });
  }
  return out.slice(-MAX_ANSWERS);
}

// What the Common questions tab shows: the user's saved questions, plus any built-in common
// question they don't have yet (unanswered). Deleted ones stay hidden.
export function withCommonQuestions(answers = []) {
  const shown = withoutSensitive(answers).filter((x) => !x.ignored);
  const extra = COMMON_QUESTIONS.filter((c) => !shown.some((x) => x.q === c.q || similarity(c.q, x.q) >= 0.8)).map(({ q, kind }) => ({ q, kind, a: "" }));
  return [...shown, ...extra];
}

// The saved list after the user edits the Common questions tab: the rows they kept, plus a
// "don't learn this again" marker for each learned question they deleted (and the old markers,
// unless they added that question back themselves).
export function answersAfterEdit(rows = [], previous = [], deleted = []) {
  const kept = rows.filter((r) => String(r.q || "").trim());
  const ignored = [...previous.filter((x) => x.ignored), ...deleted.filter((d) => d.learned && String(d.q || "").trim()).map((d) => ({ q: d.q.trim(), a: "", ignored: true }))];
  const markers = ignored.filter((m, i) => !kept.some((r) => r.q.trim() === m.q || similarity(r.q, m.q) >= 0.8) && ignored.findIndex((x) => x.q === m.q) === i);
  return [...kept, ...markers];
}
