// Company logos. Job lists don't carry logos, so the icon comes from DuckDuckGo's icon service,
// keyed by the company's domain: taken from the posting link when it's on the company's own site,
// otherwise guessed from the name ("Jane Street" -> janestreet.com). This tells DuckDuckGo which
// company names you browse, so it's behind settings.showLogos (Settings -> Behavior).
// Anything that doesn't load, or is too small to look sharp, falls back to the colored initials.

// Applicant-tracking and job-board hosts: a link on one of these says nothing about the company's domain.
const JOB_HOSTS = /(^|\.)(greenhouse\.io|lever\.co|ashbyhq\.com|myworkdayjobs\.com|myworkdaysite\.com|workday\.com|icims\.com|smartrecruiters\.com|jobvite\.com|workable\.com|bamboohr\.com|taleo\.net|oraclecloud\.com|successfactors\.(com|eu)|linkedin\.com|indeed\.com|simplify\.jobs|wellfound\.com|ycombinator\.com|breezy\.hr|recruitee\.com|teamtailor\.com|pinpointhq\.com|rippling\.com|dover\.com|paylocity\.com|adp\.com|ultipro\.com|ukg\.com|eightfold\.ai|avature\.net|gem\.com|jazzhr\.com|applytojob\.com|github\.com|notion\.site|google\.com)$/i;
const TWO_PART_TLD = /^(co|com|org|net|ac|gov|edu)\.[a-z]{2}$/i;
const SUFFIXES = /\b(inc|llc|ltd|limited|corp|corporation|co|company|plc|gmbh|ag|sa|technologies|technology)\b\.?/g;

export function companyDomain(name = "", url = "") {
  try {
    const host = new URL(url).hostname.replace(/^www\./, "");
    if (host.includes(".") && !JOB_HOSTS.test(host)) {
      const parts = host.split(".");
      return parts.slice(TWO_PART_TLD.test(parts.slice(-2).join(".")) ? -3 : -2).join(".").toLowerCase();
    }
  } catch {}
  const n = name.trim();
  if (/^[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z]{2,}$/i.test(n)) return n.toLowerCase(); // the name is a domain, e.g. "IPick.AI"
  const slug = n.toLowerCase().replace(/\(.*?\)/g, "").replace(/&/g, "").replace(SUFFIXES, "").replace(/[^a-z0-9]/g, "");
  return slug.length >= 2 ? `${slug}.com` : "";
}

export const logoUrl = (domain) => `https://icons.duckduckgo.com/ip3/${domain}.ico`;

// ---- Preference and remembered misses (both in chrome.storage.local) ----
const MISS_TTL = 14 * 86400 * 1000;
let state = null;
function load() {
  if (!state) {
    // The icon host must be allowed too: with site access restricted, every fetch would fail with a
    // CORS error in the extension's error log. Without it, tiles just keep their initials.
    const allowed = chrome.permissions?.contains
      ? chrome.permissions.contains({ origins: ["https://icons.duckduckgo.com/*"] }).catch(() => false)
      : Promise.resolve(true);
    state = Promise.all([chrome.storage.local.get(["settings", "logoMisses"]), allowed]).then(([{ settings, logoMisses }, ok]) => ({
      enabled: settings?.showLogos !== false && ok,
      misses: logoMisses || {},
      allowed: ok,
    }));
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area === "local" && changes.settings) state.then((s) => (s.enabled = changes.settings.newValue?.showLogos !== false && s.allowed));
    });
  }
  return state;
}
let saveTimer = 0;
function markMiss(s, domain) {
  s.misses[domain] = Date.now();
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => chrome.storage.local.set({ logoMisses: s.misses }), 1000);
}

// The service answers unknown domains with a 404 that still carries a grey placeholder image,
// which an <img> would happily show. So icons are fetched (the manifest grants this host), and
// only a 200 becomes an image. One request per domain per page, shared by every tile.
const sources = new Map(); // domain -> Promise<blob URL | null>
function iconSource(s, domain) {
  if (!sources.has(domain)) {
    sources.set(domain, fetch(logoUrl(domain), { credentials: "omit", referrerPolicy: "no-referrer" })
      .then(async (res) => (res.ok ? URL.createObjectURL(await res.blob()) : (markMiss(s, domain), null)))
      .catch(() => null));
  }
  return sources.get(domain);
}

// Adds the company's icon to a tile that already shows initials. The tile gets .has-img once a
// sharp enough icon has loaded; until then (or if it never does) the initials stay.
export function attachLogo(tile, name, url = "") {
  const domain = companyDomain(name, url);
  if (!domain) return;
  tile.dataset.logo = domain; // a reused tile (side panel) may be repainted before this loads
  const current = () => tile.dataset.logo === domain;
  load().then(async (s) => {
    if (!current() || !s.enabled || Date.now() - (s.misses[domain] || 0) < MISS_TTL) return;
    const src = await iconSource(s, domain);
    if (!src || !current()) return;
    const img = new Image();
    img.alt = "";
    img.decoding = "async";
    img.onload = () => {
      if (!current()) img.remove();
      else if (img.naturalWidth >= 24) tile.classList.add("has-img");
      else (img.remove(), markMiss(s, domain));
    };
    img.onerror = () => img.remove();
    img.src = src;
    tile.append(img);
  });
}
