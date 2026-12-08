// Feedback: the email a user sends the owner from their own email app (no server).
import { test } from "node:test";
import assert from "node:assert/strict";
import { FEEDBACK_TO, feedbackDetails, feedbackEmail, feedbackLinks } from "../src/lib/feedback.js";

test("details show the page's host and path only, never its query or hash", () => {
  const lines = feedbackDetails({ version: "0.1.0", userAgent: "UA", pageUrl: "https://boards.greenhouse.io/acme/jobs/1?token=x&email=a@b.co#top", lastError: "" });
  assert.deepEqual(lines, ["OpenApply 0.1.0", "Browser: UA", "Page: boards.greenhouse.io/acme/jobs/1"]);
  assert.ok(lines.every((l) => !/token|a@b\.co|#top/.test(l)));
});

test("no page line for extension pages or nothing; the error line only when there is one, cut to 300", () => {
  assert.ok(!feedbackDetails({ version: "1", pageUrl: "chrome-extension://abc/src/app/app.html" }).some((l) => l.startsWith("Page:")));
  assert.ok(!feedbackDetails({ version: "1", pageUrl: "" }).some((l) => l.startsWith("Page:")));
  assert.ok(!feedbackDetails({ version: "1", lastError: "" }).some((l) => l.startsWith("Last error:")));
  const err = feedbackDetails({ version: "1", lastError: "x".repeat(500) }).find((l) => l.startsWith("Last error:"));
  assert.equal(err, "Last error: " + "x".repeat(300));
});

test("the email: trimmed message, then the details under a divider", () => {
  const e = feedbackEmail({ message: "  Broke on Workday  ", details: ["OpenApply 0.1.0"] });
  assert.equal(e.to, FEEDBACK_TO);
  assert.equal(FEEDBACK_TO, "ayedgondrop@gmail.com");
  assert.equal(e.subject, "OpenApply feedback");
  assert.equal(e.body, "Broke on Workday\n\n---\nOpenApply 0.1.0");
  assert.equal(feedbackEmail({ message: "Hi", details: [] }).body, "Hi");
});

test("links: a Gmail draft and a mailto, and a long message still makes a link that opens", () => {
  const { gmail, mailto } = feedbackLinks(feedbackEmail({ message: "Hello there", details: [] }));
  assert.ok(gmail.startsWith("https://mail.google.com/mail/u/0/?view=cm"));
  assert.ok(gmail.includes("to=ayedgondrop%40gmail.com"));
  assert.ok(mailto.startsWith("mailto:ayedgondrop@gmail.com?subject=OpenApply%20feedback"));
  assert.ok(mailto.includes("body=Hello%20there"));
  const long = feedbackLinks(feedbackEmail({ message: "y".repeat(20000), details: [] }));
  assert.ok(long.gmail.length <= 8000, String(long.gmail.length));
});
