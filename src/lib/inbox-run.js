// One inbox check: Gmail feed -> local match -> full email for matches only -> AI -> tracker move.
// Read-only toward Gmail. No email text is stored. The host permission is checked by background.js, not here.

import { parseFeed, printViewToText, matchEntry, decideMove, aiMovePatch } from "./inbox.js";
import { inboxReplyPrompt } from "./prompts.js";
import { completeJSON } from "./llm.js";
import { getSettings, getTracker, upsertApplication, withLock, getInboxState, updateInboxState } from "./storage.js";

const MAX_INDEX = 4;
const PROCESSED_CAP = 500;
const TEXT_CAP = 4000;
const feedUrl = (i) => `https://mail.google.com/mail/u/${i}/feed/atom`;
const printUrl = (i, id) => `https://mail.google.com/mail/u/${i}/?ui=2&view=pt&search=all&th=${id}`;

async function readFeed(fetchFn, index) {
  try {
    const res = await fetchFn(feedUrl(index), { credentials: "include" });
    return res.ok ? parseFeed(await res.text()) : null;
  } catch {
    return null;
  }
}

// Signed-in Gmail accounts at indexes 0-4, one per address.
export async function findAccounts(fetchFn = fetch) {
  const found = [];
  for (let index = 0; index <= MAX_INDEX; index++) {
    const feed = await readFeed(fetchFn, index);
    if (feed?.address && !found.some((a) => a.address.toLowerCase() === feed.address.toLowerCase())) {
      found.push({ index, address: feed.address });
    }
  }
  return found;
}

const sameAddress = (a, b) => String(a || "").toLowerCase() === String(b || "").toLowerCase();

export function runInboxCheck({ fetchFn = fetch, now = Date.now() } = {}) {
  return withLock("inbox", async () => {
    const settings = await getSettings();
    if (!settings.inboxCheck) return { at: now, ok: false, found: 0, moved: 0, error: "Inbox check is off." };
    const fail = async (error) => {
      const lastCheck = { at: now, ok: false, found: 0, moved: 0, error };
      await updateInboxState((s) => ({ ...s, lastCheck }));
      return lastCheck;
    };

    // The feed at the saved index, unless Gmail reordered the accounts: then find the address again.
    const account = settings.inboxAccount || { index: 0, address: "" };
    let index = account.index ?? 0;
    let feed = await readFeed(fetchFn, index);
    if (feed && account.address && !sameAddress(feed.address, account.address)) {
      const match = (await findAccounts(fetchFn)).find((a) => sameAddress(a.address, account.address));
      if (!match) return fail("The Gmail account you picked isn't signed in.");
      index = match.index;
      feed = await readFeed(fetchFn, index);
    }
    if (!feed) return fail("Couldn't reach Gmail. Are you signed in?");
    if (settings.inboxAccount && index !== account.index) {
      // Only the index changes; the rest of the saved settings stay as they are.
      await withLock("settings", async () => {
        const { settings: raw } = await chrome.storage.local.get("settings");
        await chrome.storage.local.set({ settings: { ...(raw || {}), inboxAccount: { ...settings.inboxAccount, index } } });
      });
    }

    const state = await getInboxState();
    const seen = new Set(state.processed);
    const fresh = feed.entries.filter((e) => e.id && !seen.has(e.id));
    const hasKey = Boolean(settings.keys?.[settings.provider]);
    const done = []; // ids to mark processed
    let found = 0;
    let moved = 0;
    let error;
    let detail;

    for (const entry of fresh) {
      const candidates = matchEntry(entry, await getTracker());
      if (!candidates.length) {
        done.push(entry.id);
        continue;
      }
      found++;
      if (!hasKey) {
        error = "Add an AI key in Settings so replies can be sorted.";
        continue; // left unprocessed so it's read once a key is added
      }
      let text;
      try {
        const res = await fetchFn(printUrl(index, entry.id), { credentials: "include" });
        if (!res.ok) throw new Error("HTTP " + res.status);
        text = printViewToText(await res.text()).slice(0, TEXT_CAP);
      } catch {
        continue; // couldn't open it this time; try again next check
      }
      try {
        const result = await completeJSON({
          settings,
          ...inboxReplyPrompt({
            jobs: candidates.map((a) => ({ url: a.url, title: a.title, company: a.company, status: a.status, appliedAt: a.appliedAt })),
            email: { from: entry.fromName ? `${entry.fromName} <${entry.fromEmail}>` : entry.fromEmail, subject: entry.subject, date: entry.issued, text },
          }),
          maxTokens: 300,
          fast: true,
        });
        const move = decideMove(candidates, result);
        if (move) {
          await upsertApplication({
            ...aiMovePatch(move.app, { status: move.status, entry, reason: String(result.reason || ""), accountIndex: index, now }),
            historyExtra: { ai: true },
          });
          moved++;
        }
      } catch (e) {
        error = error || "Couldn't sort a reply with AI this time.";
        detail = detail || e.message;
      }
      done.push(entry.id); // classified once, even when the AI failed or said no
    }

    const lastCheck = { at: now, ok: !error, found, moved, ...(error ? { error } : {}), ...(detail ? { detail } : {}) };
    await updateInboxState((s) => ({
      ...s,
      processed: [...s.processed, ...done].slice(-PROCESSED_CAP),
      lastCheck,
    }));
    return lastCheck;
  });
}
