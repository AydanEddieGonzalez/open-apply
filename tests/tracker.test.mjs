// Tracker stages, job paths through the pipeline, the flow chart's data, and the summary numbers.
import { test } from "node:test";
import assert from "node:assert/strict";
import { normalizeStatus, jobPath, flowData, pipelineStats, withHistory, GHOST_DAYS } from "../src/lib/tracker.js";

const NOW = Date.UTC(2026, 11, 1);
const DAY = 86400000;
const app = (status, extra = {}) => ({ url: "https://a.co/" + Math.random(), status, appliedAt: NOW - 5 * DAY, ...extra });

test("old statuses map onto the new stages", () => {
  assert.equal(normalizeStatus("OA / Assessment"), "Screen");
  assert.equal(normalizeStatus("In progress"), "Saved");
  assert.equal(normalizeStatus("Withdrawn"), "Archived");
  assert.equal(normalizeStatus("Interviewing"), "Interviewing");
});

test("a job's path follows its history, or is inferred from its status", () => {
  assert.deepEqual(jobPath(app("Saved", { appliedAt: undefined })), []);
  assert.deepEqual(jobPath(app("Applied"), NOW), ["Applied", "Waiting"]);
  assert.deepEqual(jobPath(app("Applied", { appliedAt: NOW - (GHOST_DAYS + 1) * DAY }), NOW), ["Applied", "Ghosted"]);
  assert.deepEqual(jobPath(app("Offer"), NOW), ["Applied", "Interviewing", "Offer"]);
  assert.deepEqual(jobPath(app("Rejected"), NOW), ["Applied", "Rejected"]);
  const h = [{ status: "Saved" }, { status: "Applied" }, { status: "Screen" }, { status: "Interviewing" }, { status: "Rejected" }];
  assert.deepEqual(jobPath(app("Rejected", { history: h }), NOW), ["Applied", "Screen", "Interviewing", "Rejected"]);
  const backAndForth = [{ status: "Applied" }, { status: "Interviewing" }, { status: "Applied" }, { status: "Interviewing" }];
  assert.deepEqual(jobPath(app("Interviewing", { history: backAndForth }), NOW), ["Applied", "Interviewing"]);
});

test("flow data counts every move between stages", () => {
  const apps = [
    app("Applied"),
    app("Applied", { appliedAt: NOW - 40 * DAY }),
    app("Rejected"),
    app("Interviewing"),
    app("Accepted"),
    app("Saved", { appliedAt: undefined }),
  ];
  const { nodes, links, total } = flowData(apps, NOW);
  assert.equal(total, 5);
  const link = (s, t) => links.find((l) => l.source === s && l.target === t)?.value;
  assert.equal(link("Applied", "Interviewing"), 2);
  assert.equal(link("Interviewing", "Offer"), 1);
  assert.equal(link("Offer", "Accepted"), 1);
  assert.equal(link("Applied", "Ghosted@Applied"), 1);
  assert.equal(link("Applied", "Waiting@Applied"), 1);
  assert.equal(link("Applied", "Rejected@Applied"), 1);
  const col = (id) => nodes.find((n) => n.id === id).column;
  assert.equal(col("Applied"), 0);
  assert.equal(col("Waiting@Applied"), 1, "an outcome sits right after the stage it came from");
  assert.equal(col("Interviewing"), 2);
  assert.equal(col("Accepted"), 4);
  assert.deepEqual(nodes.filter((n) => n.column === 1).map((n) => n.name), ["Waiting", "Ghosted", "Rejected"], "outcomes in a fixed order");
  assert.equal(nodes.find((n) => n.id === "Applied").value, 5);
  // A rejection after an interview is its own node, right after Interviewing.
  const two = flowData([app("Rejected"), app("Rejected", { history: [{ status: "Applied" }, { status: "Interviewing" }, { status: "Rejected" }] })], NOW);
  const rej = two.nodes.filter((n) => n.name === "Rejected");
  assert.deepEqual(rej.map((n) => n.id).sort(), ["Rejected@Applied", "Rejected@Interviewing"]);
  assert.ok(two.nodes.find((n) => n.id === "Rejected@Interviewing").column > two.nodes.find((n) => n.id === "Interviewing").column);
});

test("pipeline summary: response rate, interviews, offers, ghosted", () => {
  const s = pipelineStats([app("Applied"), app("Applied", { appliedAt: NOW - 60 * DAY }), app("Rejected"), app("Interviewing"), app("Offer")], NOW);
  assert.deepEqual(s, { applied: 5, heard: 3, interviews: 2, offers: 1, ghosted: 1, responseRate: 0.6 });
});

test("status changes are recorded in the history", () => {
  const a = withHistory(null, { url: "u", status: "Saved" }, 1);
  const b = withHistory(a, { url: "u", status: "OA / Assessment" }, 2);
  const c = withHistory(b, { url: "u", notes: "called" }, 3);
  assert.deepEqual(b.history, [{ status: "Saved", at: 1 }, { status: "Screen", at: 2 }]);
  assert.equal(b.status, "Screen");
  assert.equal(c.history.length, 2, "a note doesn't add a history entry");
});

test("a job moved back to Saved doesn't count as applied", () => {
  const back = { url: "u", status: "Saved", appliedAt: NOW - DAY, history: [{ status: "Saved", at: 1 }, { status: "Applied", at: 2 }, { status: "Saved", at: 3 }] };
  assert.deepEqual(jobPath(back, NOW), []);
  assert.equal(pipelineStats([back], NOW).applied, 0);
  assert.equal(flowData([back], NOW).total, 0);
});

test("ghosted counts from when it was applied to, not the last edit", () => {
  const appliedLongAgo = NOW - (GHOST_DAYS + 5) * DAY;
  const noDate = { url: "u", status: "Applied", createdAt: appliedLongAgo - DAY, updatedAt: NOW, history: [{ status: "Applied", at: appliedLongAgo }] };
  assert.deepEqual(jobPath(noDate, NOW), ["Applied", "Ghosted"], "editing notes (updatedAt) doesn't reset it");
  const noHistory = { url: "u", status: "Applied", createdAt: appliedLongAgo, updatedAt: NOW };
  assert.deepEqual(jobPath(noHistory, NOW), ["Applied", "Ghosted"]);
});

test("an undone AI move leaves no stage behind", () => {
  const history = [{ status: "Applied", at: NOW - 3 * DAY }, { status: "Interviewing", at: NOW - 2 * DAY, ai: true, undone: true }, { status: "Applied", at: NOW - DAY }];
  const a = app("Applied", { history });
  assert.ok(!jobPath(a, NOW).includes("Interviewing"));
  assert.deepEqual(jobPath(a, NOW), ["Applied", "Waiting"]);
  const s = pipelineStats([a], NOW);
  assert.equal(s.interviews, 0);
  assert.equal(s.heard, 0);
  assert.ok(!flowData([a], NOW).nodes.some((n) => n.id === "Interviewing"));
});
