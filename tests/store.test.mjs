// Chrome Web Store material: icons, the upload zip, the privacy page, the listing, and the
// screenshots, checked against the code so they can't drift apart.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { zip } from "../store/zip.mjs";
import { packageExtension } from "../store/package.mjs";

// Width and height from a PNG's IHDR chunk.
export function pngSize(buf) {
  assert.equal(buf.toString("latin1", 1, 4), "PNG", "not a PNG");
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
}

test("icons: toolbar icons are 16/48/128 and the store icon is 128 with the new mark", () => {
  for (const s of [16, 48, 128]) assert.deepEqual(pngSize(fs.readFileSync(`src/icons/icon${s}.png`)), { width: s, height: s });
  assert.deepEqual(pngSize(fs.readFileSync("store/assets/icon-store-128.png")), { width: 128, height: 128 });
  const svg = fs.readFileSync("src/icons/logo.svg", "utf8");
  assert.match(svg, /M5\.8 18\.2 10\.2 22\.6 17\.4 15\.4/); // the check the plane takes off from
  assert.match(svg, /#17804F/i);
});

// ---------- The upload zip ----------

// File names in a zip, read from its central directory.
function listZip(buf) {
  const end = buf.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  assert.ok(end >= 0, "no end of central directory");
  const count = buf.readUInt16LE(end + 10);
  let at = buf.readUInt32LE(end + 16);
  const names = [];
  for (let i = 0; i < count; i++) {
    assert.equal(buf.readUInt32LE(at), 0x02014b50, "bad central directory entry");
    const nameLen = buf.readUInt16LE(at + 28);
    const extraLen = buf.readUInt16LE(at + 30);
    const commentLen = buf.readUInt16LE(at + 32);
    names.push(buf.toString("utf8", at + 46, at + 46 + nameLen));
    at += 46 + nameLen + extraLen + commentLen;
  }
  return names;
}

// A copy of what the zip is built from, in a temp folder. privacy: the privacy page's text.
function tmpRoot({ privacy = "<p>Email: openapply@example.com</p>", version } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "oa-pkg-"));
  for (const f of ["manifest.json", "package.json", "LICENSE"]) fs.copyFileSync(f, path.join(root, f));
  fs.cpSync("src", path.join(root, "src"), { recursive: true });
  fs.mkdirSync(path.join(root, "docs"));
  if (privacy != null) fs.writeFileSync(path.join(root, "docs", "privacy.html"), privacy);
  if (version) {
    const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
    fs.writeFileSync(path.join(root, "package.json"), JSON.stringify({ ...pkg, version }));
  }
  return root;
}
const tmpOut = () => fs.mkdtempSync(path.join(os.tmpdir(), "oa-out-"));

test("zip: round-trips names", () => {
  const buf = zip([{ name: "a.txt", data: Buffer.from("hello") }, { name: "dir/b.txt", data: Buffer.alloc(5000, 120) }]);
  assert.deepEqual(listZip(buf), ["a.txt", "dir/b.txt"]);
});

test("package: refuses while the privacy page still has the placeholder email", async () => {
  await assert.rejects(packageExtension({ root: tmpRoot({ privacy: "<a href='mailto:CONTACT_EMAIL'>CONTACT_EMAIL</a>" }), outDir: tmpOut() }), /CONTACT_EMAIL/);
});

test("package: refuses without a privacy page", async () => {
  await assert.rejects(packageExtension({ root: tmpRoot({ privacy: null }), outDir: tmpOut() }), /privacy/i);
});

test("package: refuses when manifest and package.json versions differ", async () => {
  await assert.rejects(packageExtension({ root: tmpRoot({ version: "9.9.9" }), outDir: tmpOut() }), /version/i);
});

test("package: the zip has every file the manifest needs and nothing outside src", async () => {
  const out = await packageExtension({ root: tmpRoot(), outDir: tmpOut() });
  const m = JSON.parse(fs.readFileSync("manifest.json", "utf8"));
  assert.equal(path.basename(out), `open-apply-${m.version}.zip`);
  const names = listZip(fs.readFileSync(out));
  const needed = [
    ...Object.values(m.icons), m.background.service_worker, m.side_panel.default_path, m.options_page,
    ...m.content_scripts.flatMap((c) => [...(c.js || []), ...(c.css || [])]),
  ];
  for (const f of needed) assert.ok(names.includes(f), `missing ${f}`);
  assert.ok(names.includes("manifest.json") && names.includes("LICENSE"));
  assert.ok(names.every((n) => n === "manifest.json" || n === "LICENSE" || n.startsWith("src/")), "only manifest, LICENSE, src/");
});

// ---------- Privacy policy and landing page (GitHub Pages, docs/) ----------
const pageText = (html) => html.replace(/<style[\s\S]*?<\/style>/g, " ").replace(/<[^>]+>/g, " ").replace(/&amp;/g, "&").replace(/\s+/g, " ");

// The policy's sentence about company logos says the same default as the code. Looks at that sentence
// only: "off by default" also appears in the Inbox check section.
function logoClaimMatches(text, logosOn) {
  const m = text.match(/Company logos\s+are\s+(on|off) by default/i);
  return !!m && m[1].toLowerCase() === (logosOn ? "on" : "off");
}

test("privacy page: the logo check looks at the logo sentence, not any 'off by default'", () => {
  const page = "Inbox check is off by default. Company logos are on by default and come from DuckDuckGo.";
  assert.equal(logoClaimMatches(page, true), true);
  assert.equal(logoClaimMatches(page, false), false); // the code says off, the page says on
});

test("privacy page: Inbox check discloses everything it reads, sends, and keeps", () => {
  const text = pageText(fs.readFileSync("docs/privacy.html", "utf8"));
  const inbox = text.split("Inbox check (Gmail)")[1].split("Job lists and other requests")[0];
  assert.match(inbox, /quote/i, "the stored reason may quote the email (prompts.js asks for a quote)");
  assert.match(inbox, /signed in/i, "it checks which Gmail accounts are signed in (findAccounts)");
  assert.match(inbox, /matching jobs from your tracker/i, "the AI also gets the tracked jobs (inboxReplyPrompt)");
});

test("privacy page: job lists name every public source the code reads", () => {
  const text = pageText(fs.readFileSync("docs/privacy.html", "utf8"));
  const jobs = text.split("Job lists come from")[1].split("Company logos")[0];
  for (const s of ["Greenhouse", "Lever", "Ashby", "Workday"]) assert.ok(jobs.includes(s), `mentions ${s}`);
});

test("listing: the privacy tab declares the optional self-ID answers (disability) as health information", () => {
  const usage = listing().split("## Data usage")[1];
  assert.match(usage, /Health information/);
});

test("privacy page: states what the code does", () => {
  const page = fs.readFileSync("docs/privacy.html", "utf8");
  const text = pageText(page);
  const cap = Number(fs.readFileSync("src/lib/inbox-run.js", "utf8").match(/TEXT_CAP = (\d+)/)[1]);
  assert.ok(text.includes(cap.toLocaleString("en-US")), `mentions the ${cap} character limit`);
  for (const s of ["Anthropic", "OpenAI", "Google", "Inbox check", "Gmail", "DuckDuckGo", "Limited Use", "your own key", "no server"])
    assert.ok(text.toLowerCase().includes(s.toLowerCase()), `mentions ${s}`);
  const logosOn = /showLogos: true/.test(fs.readFileSync("src/lib/storage.js", "utf8"));
  assert.ok(logoClaimMatches(text, logosOn), "logo default matches the code");
  assert.match(page, /CONTACT_EMAIL|mailto:/); // placeholder until Aydan's address exists
  assert.doesNotMatch(text, /simplify/i);
  assert.doesNotMatch(page, /\u2014/); // no em dashes
});

test("pages: design docs are kept off the site, and the landing page links the policy", () => {
  assert.match(fs.readFileSync("docs/_config.yml", "utf8"), /exclude:\s*\n\s*-\s*superpowers/);
  const index = fs.readFileSync("docs/index.html", "utf8");
  assert.match(index, /privacy\.html/);
  assert.doesNotMatch(pageText(index), /simplify/i);
  assert.doesNotMatch(index, /\u2014/);
});

test("pages: the site's logo is the extension's logo", () => {
  assert.equal(fs.readFileSync("docs/logo.svg", "utf8"), fs.readFileSync("src/icons/logo.svg", "utf8"));
});

// ---------- Store listing (store/listing.md) ----------
const listing = () => fs.readFileSync("store/listing.md", "utf8").replace(/\r\n/g, "\n");
const manifest = () => JSON.parse(fs.readFileSync("manifest.json", "utf8"));

test("listing: short description fits and matches the manifest", () => {
  const short = listing().split("## Short description")[1].split("\n## ")[0].trim();
  assert.ok(short.length <= 132, `${short.length} chars`);
  assert.equal(manifest().description, short);
});

// The store takes the name from the manifest (75 characters at most). The toolbar and Chrome's menus use short_name.
test("listing: name matches the manifest and fits", () => {
  const name = listing().split("## Name")[1].split("\n## ")[0].trim();
  assert.equal(manifest().name, name);
  assert.ok(name.length <= 75, `${name.length} chars`);
  assert.equal(manifest().short_name, "OpenApply");
});

test("listing: every permission has a justification", () => {
  const md = listing();
  const m = manifest();
  const all = [...m.permissions, ...m.host_permissions, ...m.optional_host_permissions];
  assert.deepEqual(all.filter((p) => !md.includes(`### ${p}\n`)), []);
});

test("listing: no competitor names, no em dashes, links the privacy page", () => {
  const md = listing();
  assert.doesNotMatch(md, /simplify/i);
  assert.doesNotMatch(md, /\u2014/);
  assert.match(md, /aydaneddiegonzalez\.github\.io\/open-apply\/privacy\.html/);
});

// ---------- Screenshots and promo tile (store/make_assets.py) ----------
test("store assets: five 1280x800 screenshots and a 440x280 tile", () => {
  for (let i = 1; i <= 5; i++) assert.deepEqual(pngSize(fs.readFileSync(`store/assets/screenshot-${i}.png`)), { width: 1280, height: 800 });
  assert.deepEqual(pngSize(fs.readFileSync("store/assets/promo-small.png")), { width: 440, height: 280 });
});

// ---------- Discoverability (search engines and AI assistants) ----------
const SITE = "https://aydaneddiegonzalez.github.io/open-apply/";

test("landing page: structured data describes a free Chrome extension, and its FAQ matches the page", () => {
  const index = fs.readFileSync("docs/index.html", "utf8");
  const raw = index.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/);
  assert.ok(raw, "has JSON-LD");
  const graph = JSON.parse(raw[1])["@graph"];
  const app = graph.find((n) => n["@type"] === "SoftwareApplication");
  assert.equal(app.name, "OpenApply");
  assert.equal(app.offers.price, "0");
  assert.match(app.operatingSystem, /Chrome/);
  assert.equal(app.url, SITE);
  const faq = graph.find((n) => n["@type"] === "FAQPage");
  assert.ok(faq.mainEntity.length >= 4);
  const text = pageText(index);
  for (const q of faq.mainEntity) assert.ok(text.includes(q.name), `FAQ question shown on the page: ${q.name}`);
  assert.match(text, /bring your own (API )?key/i);
  assert.match(index, /<link rel="canonical" href="https:\/\/aydaneddiegonzalez\.github\.io\/open-apply\/"/);
});

test("crawlers: robots.txt allows search and AI crawlers and points at the sitemap", () => {
  const robots = fs.readFileSync("docs/robots.txt", "utf8");
  for (const bot of ["GPTBot", "OAI-SearchBot", "PerplexityBot", "ClaudeBot", "Google-Extended"]) assert.match(robots, new RegExp(String.raw`User-agent: ${bot}\s+Allow: /`));
  assert.doesNotMatch(robots, /Disallow: \/\s*$/m);
  assert.match(robots, new RegExp(`Sitemap: ${SITE}sitemap\.xml`));
  const sitemap = fs.readFileSync("docs/sitemap.xml", "utf8");
  for (const u of [SITE, `${SITE}privacy.html`]) assert.ok(sitemap.includes(`<loc>${u}</loc>`), `sitemap lists ${u}`);
});

test("crawlers: llms.txt says what OpenApply is and links the pages", () => {
  const llms = fs.readFileSync("docs/llms.txt", "utf8");
  assert.match(llms, /^# OpenApply/);
  assert.match(llms, /own (API )?key/i);
  for (const u of [`${SITE}privacy.html`, "https://github.com/AydanEddieGonzalez/open-apply"]) assert.ok(llms.includes(u));
  assert.doesNotMatch(llms, /simplify/i);
  assert.doesNotMatch(llms, /\u2014/);
});

test("privacy page: Outreach says what people searches send and that OpenApply sends no email", () => {
  const text = pageText(fs.readFileSync("docs/privacy.html", "utf8"));
  const part = text.split("Outreach helps you write")[1]?.split("What OpenApply doesn't do")[0] || "";
  assert.match(part, /company/i);
  assert.match(part, /school/i, "alumni searches send your school (findPeoplePrompt)");
  assert.match(part, /web search/i);
  assert.match(part, /never sends/i, "Compose in Gmail: the user sends");
});

test("privacy page: the CV is stored locally and sent to your AI provider when tailoring", () => {
  const text = pageText(fs.readFileSync("docs/privacy.html", "utf8"));
  assert.match(text, /\bCV\b[^.]*(tailor|resume)/i);
  assert.match(text, /your CV/i);
});
