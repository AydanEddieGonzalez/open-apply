// Common questions: answers the user keeps in their profile (Career hub -> Common questions) and
// answers learned from applications they submit. Autofill reuses them before asking the AI.
// profile.answers: [{ q, a, kind: "yesno" | "text", learned?, updatedAt? }]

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
  { q: "Are you currently enrolled in a degree program?", kind: "yesno" },
  { q: "Are you able to work overtime or weekends if needed?", kind: "yesno" },
  { q: "How many years of professional experience do you have?", kind: "text" },
  { q: "What is your notice period?", kind: "text" },
];

const MAX_ANSWERS = 200;

// Secrets are never kept or reused: passwords (Workday's account step), PINs, verification codes,
// security questions, and ID / card / bank numbers.
const SENSITIVE_RE = /pass(word|code|phrase)|\bpin\b|verif(y|ication) code|one[- ]time|\botp\b|security (question|answer)|secret|social security|\bssn\b|\bsin\b|card number|credit card|\bcvv\b|\bcvc\b|routing|account number|\biban\b/i;
export const isSensitiveQuestion = (q) => SENSITIVE_RE.test(String(q || ""));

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
        .map((t) => SAME[t] || t.replace(/(ing|s)$/, ""))
        .filter((t) => t.length > 1 && !STOP.has(t))
    ),
  ];
}

// 0..1: shared meaningful words over all meaningful words (Jaccard).
export function similarity(a, b) {
  const x = questionTokens(a);
  const y = new Set(questionTokens(b));
  if (!x.length || !y.size) return 0;
  const shared = x.filter((t) => y.has(t)).length;
  return shared / (x.length + y.size - shared);
}

// The saved answer for a question worded like this one, or undefined.
export function findAnswer(question, answers = []) {
  let best;
  let bestScore = 0;
  if (isSensitiveQuestion(question)) return undefined;
  for (const it of answers) {
    if (!String(it.a ?? "").trim() || isSensitiveQuestion(it.q)) continue;
    const s = similarity(question, it.q);
    if (s > bestScore) {
      bestScore = s;
      best = it;
    }
  }
  return bestScore >= 0.6 ? best.a : undefined;
}

// Answers learned from an application, merged in: a question already saved (same wording or
// close to it) gets the new answer; a new question is added and marked learned.
export function mergeAnswers(existing = [], learned = [], now = Date.now()) {
  const out = withoutSensitive(existing).map((x) => ({ ...x }));
  for (const { q, a, kind } of learned) {
    const question = String(q || "").replace(/\s*\*\s*$/, "").replace(/\s+/g, " ").trim();
    const answer = String(a ?? "").trim();
    if (!question || !answer || answer.length > 300 || isSensitiveQuestion(question)) continue;
    const match = out.find((x) => x.q === question || similarity(question, x.q) >= 0.8);
    if (match) Object.assign(match, { a: answer, updatedAt: now });
    else out.push({ q: question, a: answer, kind: kind || (/^(yes|no)$/i.test(answer) ? "yesno" : "text"), learned: true, updatedAt: now });
  }
  return out.slice(-MAX_ANSWERS);
}

// What the Common questions tab shows: the user's saved questions, plus any built-in common
// question they don't have yet (unanswered).
export function withCommonQuestions(answers = []) {
  const extra = COMMON_QUESTIONS.filter((c) => !answers.some((x) => x.q === c.q || similarity(c.q, x.q) >= 0.8)).map((c) => ({ ...c, a: "" }));
  return [...withoutSensitive(answers), ...extra];
}
