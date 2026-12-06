// Passwords for job-site accounts: which account a page belongs to, password strength, encryption,
// and the saved list (with an in-memory chrome.storage and a test key).
import { test } from "node:test";
import assert from "node:assert/strict";

const store = {};
globalThis.chrome = {
  storage: { local: { get: async (k) => ({ [k]: store[k] }), set: async (o) => Object.assign(store, o) } },
  runtime: { getURL: (p = "") => "chrome-extension://abc/" + p },
};
const { siteKey, generatePassword, encryptText, decryptText, createEntry, findForSite, listEntries, revealEntry, deleteEntry } = await import("../src/lib/vault.js");
const key = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
const testKey = async () => key;

test("each Workday employer is its own account", () => {
  assert.equal(siteKey("https://nvidia.wd5.myworkdayjobs.com/en-US/NVIDIAExternal/job/x/apply"), "nvidia.wd5.myworkdayjobs.com");
  assert.equal(siteKey("https://wd3.myworkdaysite.com/recruiting/acme/External/job/x"), "wd3.myworkdaysite.com/acme");
  assert.notEqual(siteKey("https://wd3.myworkdaysite.com/recruiting/acme/x"), siteKey("https://wd3.myworkdaysite.com/recruiting/globex/x"), "one host, two employers");
  assert.equal(siteKey("not a url"), "");
});

test("generated passwords are long, mixed, and different every time", () => {
  const seen = new Set();
  for (let i = 0; i < 200; i++) {
    const p = generatePassword();
    assert.equal(p.length, 20);
    assert.match(p, /[A-Z]/);
    assert.match(p, /[a-z]/);
    assert.match(p, /[2-9]/);
    assert.match(p, /[!@#$%*]/);
    assert.match(p, /^[A-Za-z2-9!@#$%*]+$/, "only characters sites accept");
    seen.add(p);
  }
  assert.equal(seen.size, 200);
});

test("encryption round-trips, and the stored form isn't the password", async () => {
  const sealed = await encryptText(key, "s3cret!Pass");
  assert.ok(!sealed.data.includes("s3cret"));
  assert.equal(await decryptText(key, sealed), "s3cret!Pass");
  const other = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
  await assert.rejects(decryptText(other, sealed), "another key can't read it");
});

test("a saved account is found for its own site only, listed without its password, and deleted", async () => {
  const url = "https://acme.wd5.myworkdayjobs.com/External/job/x/apply";
  const { entry, password } = await createEntry({ url, email: "ann@example.com" }, testKey);
  assert.ok(!JSON.stringify(store.vault).includes(password), "never stored as plain text");
  assert.deepEqual(await findForSite("https://acme.wd5.myworkdayjobs.com/External/job/other/apply", testKey), { email: "ann@example.com", password, id: entry.id });
  assert.equal(await findForSite("https://globex.wd1.myworkdayjobs.com/x", testKey), null, "another employer gets nothing");
  const list = await listEntries();
  assert.equal(list.length, 1);
  assert.ok(!("data" in list[0]) && !("iv" in list[0]) && !JSON.stringify(list).includes(password));
  assert.equal(await revealEntry(entry.id, testKey), password);
  // A new password for the same site and email replaces the old one.
  const again = await createEntry({ url, email: "ANN@example.com" }, testKey);
  assert.equal((await listEntries()).length, 1);
  assert.equal(await revealEntry(again.entry.id, testKey), again.password);
  await deleteEntry(again.entry.id);
  assert.deepEqual(await listEntries(), []);
});

test("a password from another browser's key says it can't be read, instead of failing", async () => {
  const url = "https://acme.wd5.myworkdayjobs.com/x";
  const { entry } = await createEntry({ url, email: "a@b.co" }, testKey);
  const other = async () => crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
  assert.equal(await findForSite(url, other), null);
  await assert.rejects(revealEntry(entry.id, other), /can't be read in this browser/);
});
