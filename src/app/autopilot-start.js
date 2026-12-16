// Start Autopilot from a click (the dashboard's Autopilot page or the side panel): the run's tab is
// made here, and its side panel opened in the tabs.create callback, while the click still counts
// (Chrome only lets sidePanel.open run then; nothing may be awaited before it). The background then
// runs the first job in that tab, and its panel shows the Autopilot tab with Pause.
// send: the page's message helper, send(type, payload) -> Promise of the reply's data.
// onError(message): shows why it couldn't start.
// startAt: a queued job's url to start the run at (a job clicked in the queue list), else the first.
// profileChoice: "best" (each job's best-fit profile) or a profile's id, saved on the pending jobs.
// With 2+ profiles the page asks first, and the click on the pick is the one that calls this.
export function startAutopilot(send, { onError, startAt = "", profileChoice = "best" } = {}) {
  chrome.tabs.create({ url: "about:blank" }, (tab) => {
    chrome.sidePanel.setOptions({ tabId: tab.id, path: `src/sidepanel/sidepanel.html?tabId=${tab.id}`, enabled: true }).catch(() => {});
    chrome.sidePanel.open({ tabId: tab.id }).catch(() => {});
    const close = () => chrome.tabs.remove(tab.id).catch(() => {});
    (startAt ? send("queueGoTo", { url: startAt, tabId: tab.id }) : send("queueStart", { tabId: tab.id, profileChoice }))
      // Not running in this tab: a run was already going, or there was nothing left to start.
      .then((q) => (!q?.running || q.tabId !== tab.id) && close())
      .catch((e) => {
        close();
        onError?.(e?.message || String(e));
      });
  });
}
