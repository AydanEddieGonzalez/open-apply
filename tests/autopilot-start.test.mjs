// startAutopilot: the run's tab is made in the click; a tab no run ended up using is closed again.
import { test } from "node:test";
import assert from "node:assert/strict";

const removed = [];
const opened = [];
globalThis.chrome = {
  tabs: { create: (_o, cb) => cb({ id: 42 }), remove: async (id) => removed.push(id) },
  sidePanel: { setOptions: async () => {}, open: async (o) => opened.push(o.tabId) },
};
const { startAutopilot } = await import("../src/app/autopilot-start.js");
const flush = () => new Promise((r) => setTimeout(r, 0));

test("the run's tab stays open with its panel when the run starts there", async () => {
  removed.length = 0;
  startAutopilot(async () => ({ running: true, tabId: 42 }));
  await flush();
  assert.deepEqual(opened.slice(-1), [42]);
  assert.deepEqual(removed, []);
});

test("nothing to start (the run ended at once) or a run already going: the new tab is closed", async () => {
  removed.length = 0;
  startAutopilot(async () => ({ running: false, tabId: null, items: [] }));
  await flush();
  startAutopilot(async () => ({ running: true, tabId: 5, alreadyRunning: true }));
  await flush();
  assert.deepEqual(removed, [42, 42]);
});

test("a failed start closes the tab and says why", async () => {
  removed.length = 0;
  let said = "";
  startAutopilot(async () => { throw new Error("No API key"); }, { onError: (m) => (said = m) });
  await flush();
  await flush();
  assert.deepEqual(removed, [42]);
  assert.equal(said, "No API key");
});

test("Start passes the profile choice, best fit by default", async () => {
  const sent = [];
  const fake = async (type, payload) => (sent.push({ type, ...payload }), { running: true, tabId: 42 });
  startAutopilot(fake, { profileChoice: "p-2" });
  startAutopilot(fake);
  await flush();
  assert.deepEqual(sent.map((m) => [m.type, m.profileChoice]), [["queueStart", "p-2"], ["queueStart", "best"]]);
});
