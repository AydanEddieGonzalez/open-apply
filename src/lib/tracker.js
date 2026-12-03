// Tracker stages, status history, and the numbers behind the pipeline summary and flow chart.
// Pure functions, shared by the dashboard, the side panel, and the background.

// Simplify-style stages, in order. Accepted closes out an offer.
export const STAGES = ["Saved", "Applied", "Screen", "Interviewing", "Offer", "Accepted", "Rejected", "Archived"];

// Older statuses map onto the stages.
const LEGACY = { "In progress": "Saved", "OA / Assessment": "Screen", Withdrawn: "Archived" };
export const normalizeStatus = (s) => (STAGES.includes(s) ? s : LEGACY[s] || "Saved");

// Stages that mean the application went out, and the ones that mean the company answered.
export const APPLIED_STAGES = new Set(["Applied", "Screen", "Interviewing", "Offer", "Accepted", "Rejected"]);
const HEARD_BACK = new Set(["Screen", "Interviewing", "Offer", "Accepted", "Rejected"]);

// No answer this long after applying counts as ghosted.
export const GHOST_DAYS = 30;
const DAY = 86400000;

// The stages a job went through, in order, ending in an outcome:
// Applied -> Screen -> Interviewing -> Offer -> Accepted, then Rejected / Ghosted / Waiting / Archived.
// Uses the recorded history when there is one; older entries are inferred from the current status.
const PROGRESS = ["Applied", "Screen", "Interviewing", "Offer", "Accepted"];
export function jobPath(app, now = Date.now()) {
  const status = normalizeStatus(app.status);
  if (status === "Saved") return []; // moved back to Saved: not an application (yet), whatever its history says
  // An undone AI move never happened as far as the path is concerned.
  const seen = (app.history || []).filter((h) => !h.undone).map((h) => normalizeStatus(h.status)).filter((s) => PROGRESS.includes(s));
  if (!seen.length) {
    // No history: the furthest stage the current status implies (Screen isn't assumed before an interview).
    const inferred = { Applied: ["Applied"], Screen: ["Applied", "Screen"], Interviewing: ["Applied", "Interviewing"], Offer: ["Applied", "Interviewing", "Offer"], Accepted: ["Applied", "Interviewing", "Offer", "Accepted"] };
    seen.push(...(inferred[status] || (status === "Rejected" || app.appliedAt ? ["Applied"] : [])));
  }
  if (!seen.length) return []; // saved, never applied
  if (seen[0] !== "Applied") seen.unshift("Applied");
  // Keep forward moves only (a status set back and forth doesn't loop the chart).
  const path = [];
  for (const s of seen) if (PROGRESS.indexOf(s) > PROGRESS.indexOf(path[path.length - 1] ?? "")) path.push(s);
  const last = path[path.length - 1];
  if (status === "Rejected") path.push("Rejected");
  else if (status === "Archived") path.push("Archived");
  else if (last === "Applied") {
    // When it was applied to. Never the last update: editing notes mustn't restart the clock.
    const since = app.appliedAt || (app.history || []).find((h) => normalizeStatus(h.status) === "Applied")?.at || app.createdAt || now;
    path.push(now - since >= GHOST_DAYS * DAY ? "Ghosted" : "Waiting");
  }
  return path;
}

// Sankey data: nodes (with a column) and links between consecutive stages, counted over jobs.
export const OUTCOMES = ["Waiting", "Ghosted", "Rejected", "Archived"];
export function flowData(apps, now = Date.now()) {
  const linkCount = new Map();
  const nodeIn = new Map();
  const nodeOut = new Map();
  // An outcome is its own node after each stage it happened at ("Rejected" after Applied is a
  // different node from "Rejected" after Interviewing): that shows where jobs drop off, and no
  // band has to cross the chart to reach a shared node. Ids look like "Rejected@Interviewing".
  for (const app of apps) {
    const path = jobPath(app, now);
    if (path.length) nodeIn.set(path[0], (nodeIn.get(path[0]) || 0) + 1); // the source column's total
    for (let i = 0; i + 1 < path.length; i++) {
      const target = OUTCOMES.includes(path[i + 1]) ? `${path[i + 1]}@${path[i]}` : path[i + 1];
      const key = path[i] + ">" + target;
      linkCount.set(key, (linkCount.get(key) || 0) + 1);
      nodeOut.set(path[i], (nodeOut.get(path[i]) || 0) + 1);
      nodeIn.set(target, (nodeIn.get(target) || 0) + 1);
    }
  }
  const used = [...new Set([...nodeIn.keys(), ...nodeOut.keys()])];
  const links = [...linkCount].map(([key, value]) => {
    const [source, target] = key.split(">");
    return { source, target, value };
  });
  const nameOf = (id) => id.split("@")[0];
  // Stages sit at their place in the pipeline, an outcome right after its stage; then empty
  // columns close up.
  const rawCol = (id) => (PROGRESS.includes(id) ? PROGRESS.indexOf(id) : 1 + PROGRESS.indexOf(id.split("@")[1]));
  const cols = [...new Set(used.map(rawCol))].sort((a, b) => a - b);
  // Within a column, stages go above outcomes, and outcomes keep a fixed order.
  const rank = (id) => (PROGRESS.includes(id) ? -1 : OUTCOMES.indexOf(nameOf(id)));
  const nodes = used
    .map((id) => ({
      id,
      name: nameOf(id),
      column: cols.indexOf(rawCol(id)),
      value: Math.max(nodeIn.get(id) || 0, nodeOut.get(id) || 0),
      outcome: OUTCOMES.includes(nameOf(id)),
    }))
    .sort((a, b) => a.column - b.column || rank(a.id) - rank(b.id));
  return { nodes, links, total: nodeIn.get("Applied") || 0 };
}

// The pipeline summary at the top of the tracker.
export function pipelineStats(apps, now = Date.now()) {
  let applied = 0;
  let heard = 0;
  let interviews = 0;
  let offers = 0;
  let ghosted = 0;
  for (const app of apps) {
    const path = jobPath(app, now);
    if (!path.length) continue;
    applied++;
    if (path.some((s) => HEARD_BACK.has(s))) heard++;
    if (path.includes("Interviewing") || path.includes("Offer") || path.includes("Accepted")) interviews++;
    if (path.includes("Offer") || path.includes("Accepted")) offers++;
    if (path.includes("Ghosted")) ghosted++;
  }
  return { applied, heard, interviews, offers, ghosted, responseRate: applied ? heard / applied : 0 };
}

// History entry for a status change (kept on the tracker entry as app.history).
// next.historyExtra (optional) is spread into the pushed entry, e.g. { ai: true }; it isn't saved on the app.
export function withHistory(prev, next, now = Date.now()) {
  const { historyExtra, ...rest } = next;
  const before = prev ? normalizeStatus(prev.status) : null;
  const after = rest.status ? normalizeStatus(rest.status) : before;
  const history = [...(prev?.history || [])];
  if (after && after !== before) history.push({ status: after, at: now, ...(historyExtra || {}) });
  return { ...rest, ...(rest.status ? { status: after } : {}), history };
}
