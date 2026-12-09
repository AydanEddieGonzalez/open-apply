// Autopilot's words for where each queued job stands, shared by the dashboard and the side panel.

const WORDS = { pending: "Queued", running: "Filling", review: "Waiting for you", applied: "Applied", skipped: "Skipped", error: "Needs attention" };

export function statusLabel(item, queue = {}) {
  if (item.parked && item.status !== "applied") return "Left open for you";
  if (queue.paused && queue.items?.[queue.currentIndex] === item) return "Paused";
  return WORDS[item.status] || item.status;
}
