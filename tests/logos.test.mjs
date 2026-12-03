// Run with: node --test tests/
import { test } from "node:test";
import assert from "node:assert/strict";

const { companyDomain, logoUrl } = await import("../src/lib/logos.js");

test("companyDomain uses the posting link when it's on the company's own site", () => {
  assert.equal(companyDomain("Stripe", "https://stripe.com/jobs/listing/123"), "stripe.com");
  assert.equal(companyDomain("Monzo", "https://careers.monzo.co.uk/role/1"), "monzo.co.uk");
  assert.equal(companyDomain("Acme", "https://www.acme.io/careers"), "acme.io");
});

test("companyDomain ignores job-board hosts and guesses from the name", () => {
  assert.equal(companyDomain("Jane Street", "https://job-boards.greenhouse.io/janestreet/jobs/1"), "janestreet.com");
  assert.equal(companyDomain("Palantir Technologies", "https://jobs.lever.co/palantir/abc"), "palantir.com");
  assert.equal(companyDomain("NVIDIA", "https://nvidia.wd5.myworkdayjobs.com/x/job/y"), "nvidia.com");
  assert.equal(companyDomain("AT&T Inc."), "att.com");
  assert.equal(companyDomain("IPick.AI"), "ipick.ai", "a name that is a domain is used as-is");
  assert.equal(companyDomain(""), "");
  assert.equal(companyDomain("?"), "");
});

test("logoUrl points at the icon service", () => {
  assert.equal(logoUrl("stripe.com"), "https://icons.duckduckgo.com/ip3/stripe.com.ico");
});
