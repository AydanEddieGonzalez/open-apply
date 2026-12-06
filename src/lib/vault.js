// Passwords for job-site accounts OpenApply creates (Workday asks for one per employer). Each is
// also offered to Chrome's own password manager; this is the backup.
//
// Encrypted on this device: AES-GCM with a key generated in this browser, kept in the extension's
// IndexedDB and marked non-extractable, so it can't be read out or exported. That keeps passwords
// out of exports and plain storage dumps; it doesn't protect against someone using this browser
// profile. Entries live in chrome.storage.local "vault": [{ id, site, url, email, iv, data, createdAt }].
// Never synced, never exported, never sent anywhere.

import { withLock } from "./storage.js";

// The account a page belongs to. Workday accounts are per employer: on *.myworkdayjobs.com that's
// the subdomain (the host), but *.myworkdaysite.com is one host for every employer, with the
// employer in the path (/recruiting/<tenant>/...).
export function siteKey(url) {
  let u;
  try {
    u = new URL(url);
  } catch {
    return "";
  }
  const host = u.host.toLowerCase().replace(/^www\./, "");
  if (/\.myworkdaysite\.com$/.test(host)) {
    const parts = u.pathname.split("/").filter(Boolean);
    const i = parts.findIndex((p) => /^recruiting$/i.test(p));
    const tenant = (i >= 0 ? parts[i + 1] : parts[0]) || "";
    return tenant ? `${host}/${tenant.toLowerCase()}` : host;
  }
  return host;
}

// A strong password that meets the usual site rules (upper, lower, digit, symbol), from
// crypto.getRandomValues with rejection sampling (no bias from %).
const SETS = ["ABCDEFGHJKLMNPQRSTUVWXYZ", "abcdefghijkmnopqrstuvwxyz", "23456789", "!@#$%*"];
function randomIndex(n) {
  const limit = 256 - (256 % n);
  const b = new Uint8Array(1);
  for (;;) {
    crypto.getRandomValues(b);
    if (b[0] < limit) return b[0] % n;
  }
}
export function generatePassword(length = 20) {
  const all = SETS.join("");
  const chars = SETS.map((s) => s[randomIndex(s.length)]); // one of each kind
  while (chars.length < length) chars.push(all[randomIndex(all.length)]);
  for (let i = chars.length - 1; i > 0; i--) {
    const j = randomIndex(i + 1);
    [chars[i], chars[j]] = [chars[j], chars[i]];
  }
  return chars.join("");
}

const b64 = (bytes) => btoa(String.fromCharCode(...new Uint8Array(bytes)));
const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

export async function encryptText(key, text) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const data = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, new TextEncoder().encode(text));
  return { iv: b64(iv), data: b64(data) };
}

export async function decryptText(key, { iv, data }) {
  const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: unb64(iv) }, key, unb64(data));
  return new TextDecoder().decode(plain);
}

// The device key: made once, stored in IndexedDB as a non-extractable CryptoKey.
const DB = "openapply-vault";
function idb(mode, fn) {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open(DB, 1);
    open.onupgradeneeded = () => open.result.createObjectStore("keys");
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const tx = open.result.transaction("keys", mode);
      const req = fn(tx.objectStore("keys"));
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    };
  });
}
let keyPromise = null;
export function deviceKey() {
  keyPromise ||= (async () => {
    const found = await idb("readonly", (s) => s.get("main"));
    if (found) return found;
    const key = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
    await idb("readwrite", (s) => s.put(key, "main"));
    return key;
  })().catch((e) => {
    keyPromise = null;
    throw e;
  });
  return keyPromise;
}

// ---------- The stored list ----------
// getKey is injectable for tests.

async function readVault() {
  const { vault } = await chrome.storage.local.get("vault");
  return Array.isArray(vault) ? vault : [];
}

// A new password for this site and email, saved (encrypted) before it's used anywhere. Replaces an
// older entry for the same site and email.
export async function createEntry({ url, email }, getKey = deviceKey) {
  const site = siteKey(url);
  if (!site) throw new Error("Can't tell which site this is.");
  const password = generatePassword();
  const sealed = await encryptText(await getKey(), password);
  const entry = { id: crypto.randomUUID(), site, url: String(url).split(/[?#]/)[0], email: String(email || "").trim(), ...sealed, createdAt: Date.now() };
  await withLock("vault", async () => {
    const list = (await readVault()).filter((e) => !(e.site === site && e.email.toLowerCase() === entry.email.toLowerCase()));
    await chrome.storage.local.set({ vault: [...list, entry] });
  });
  return { entry, password };
}

// The newest saved account for this site, with its password, or null.
export async function findForSite(url, getKey = deviceKey) {
  const site = siteKey(url);
  const entry = (await readVault()).filter((e) => e.site === site).sort((a, b) => b.createdAt - a.createdAt)[0];
  if (!entry) return null;
  try {
    return { email: entry.email, password: await decryptText(await getKey(), entry), id: entry.id };
  } catch {
    return null; // made in another browser profile, or the key was cleared: can't be read here
  }
}

// The list for Settings, without passwords.
export async function listEntries() {
  return (await readVault()).map(({ id, site, url, email, createdAt }) => ({ id, site, url, email, createdAt })).sort((a, b) => b.createdAt - a.createdAt);
}

export async function revealEntry(id, getKey = deviceKey) {
  const entry = (await readVault()).find((e) => e.id === id);
  if (!entry) throw new Error("That password isn't saved anymore.");
  try {
    return await decryptText(await getKey(), entry);
  } catch {
    throw new Error("This password can't be read in this browser. It was saved before the browser's data was cleared.");
  }
}

export async function deleteEntry(id) {
  await withLock("vault", async () => {
    await chrome.storage.local.set({ vault: (await readVault()).filter((e) => e.id !== id) });
  });
}
