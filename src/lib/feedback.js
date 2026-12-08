// Feedback: an email to the owner that the user sends from their own email (OpenApply has no
// server). Only what the form shows goes in: never the profile, resume, keys, or form answers.

import { gmailComposeUrl } from "./outreach.js";

export const FEEDBACK_TO = "ayedgondrop@gmail.com";
const SUBJECT = "OpenApply feedback";

// The lines "Include details" adds. The page is its host and path: a query or hash can hold
// tokens or an email address.
export function feedbackDetails({ version = "", userAgent = "", pageUrl = "", lastError = "" } = {}) {
  const lines = [`OpenApply ${version}`.trim()];
  if (userAgent) lines.push(`Browser: ${userAgent}`);
  let page = null;
  try {
    page = new URL(pageUrl);
  } catch {}
  if (page && /^https?:$/.test(page.protocol)) lines.push(`Page: ${page.host}${page.pathname}`);
  const err = String(lastError || "").trim();
  if (err) lines.push(`Last error: ${err.slice(0, 300)}`);
  return lines;
}

export function feedbackEmail({ message = "", details = [] } = {}) {
  const text = String(message).trim();
  return { to: FEEDBACK_TO, subject: SUBJECT, body: details.length ? `${text}\n\n---\n${details.join("\n")}` : text };
}

// gmail: a Gmail draft (trimmed to a link that opens); mailto: any other email app.
export function feedbackLinks({ to, subject, body }) {
  return {
    gmail: gmailComposeUrl({ to, subject, body }),
    mailto: `mailto:${to}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`,
  };
}
