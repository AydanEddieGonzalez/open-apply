// Run with: node --test tests/
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const { parseFeed, printViewToText } = await import("../src/lib/inbox.js");
const fixture = (name) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8");

test("parseFeed reads address and entries", () => {
  const feed = parseFeed(fixture("gmail-feed.xml"));
  assert.equal(feed.address, "you@example.com");
  assert.equal(feed.entries.length, 2);
  const [a, b] = feed.entries;
  assert.equal(a.id, "18c2f0a1b2c3d4e5");
  assert.equal(a.fromEmail, "no-reply@greenhouse.io");
  assert.equal(a.fromName, "Acme Recruiting (Jamie O'Neil)");
  assert.equal(a.subject, "Update on your application to Acme & Co");
  assert.match(a.snippet, /^Thank you for your interest in Acme & Co\./);
  assert.equal(a.issued, "2026-12-03T16:58:02Z");
  assert.equal(b.id, "18c2f0a1b2c3d4e6");
  assert.equal(b.fromEmail, "sam@example.org");
});

test("parseFeed returns null for a login page", () => {
  assert.equal(parseFeed("<!doctype html><html>Sign in</html>"), null);
});

test("printViewToText drops styles and tags", () => {
  const text = printViewToText(fixture("gmail-print.html"));
  assert.ok(text.includes("we have decided to move forward with other candidates"));
  assert.ok(!text.includes("text-decoration"));
  assert.ok(!text.includes("ignore me"));
  assert.ok(!text.includes("<"));
  assert.ok(!/\s{2}/.test(text));
});
