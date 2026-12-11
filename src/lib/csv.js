// Tracker CSV export, shared by the dashboard and the side panel.

const COLS = ["company", "title", "status", "location", "url", "createdAt", "appliedAt", "notes"];

// The downloads start with a UTF-8 byte order mark, or Excel garbles accents and other non-ASCII.
export const CSV_BOM = "\uFEFF";

// Job titles and company names come from web pages. A cell starting with = + - @ (after any spaces)
// would run as a formula when the file is opened in Excel or Sheets, so it gets a leading apostrophe.
export function csvCell(v) {
  let s = String(v ?? "");
  if (/^(\s*[=+\-@]|[\t\r])/.test(s)) s = "'" + s;
  return `"${s.replace(/"/g, '""')}"`;
}

export function trackerCsv(list) {
  const rows = list.map((a) => COLS.map((c) => csvCell(/At$/.test(c) && a[c] ? new Date(a[c]).toISOString().slice(0, 10) : a[c])).join(","));
  return [COLS.join(","), ...rows].join("\n");
}
