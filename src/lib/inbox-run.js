// One inbox check: Gmail feed -> local match -> full email for matches only -> AI -> tracker move.
// Read-only toward Gmail. No email bodies are stored; a move keeps the sender, subject, and the AI's one-line reason,
// which may quote the email (docs/privacy.html says so). The host permission is checked by background.js, not here.

import { parseFeed, printViewToText, matchEntry, decideMove, aiMovePatch } from "./inbox.js";
import { inboxReplyPrompt } from "./prompts.js";
import { contactReplies, withContactStatus, repliedFromEntry } from "./outreach.js";
import { complete, parseJSONLoose, LLMError } from "./llm.js";
import { getSettings, getTracker, applyTrackerChange, withLock, getInboxState, updateInboxState } from "./storage.js";

const MAX_INDEX = 4;
const PROCESSED_CAP = 500;
const TEXT_CAP = 4000;
const OPEN_FAILED = "Couldn't open a reply in Gmail.";
const AI_FAILED = "Couldn't sort a reply with AI this time.";
const feedUrl = (i) => `https://mail.google.com/mail/u/${i}/feed/atom`;
const printUrl = (i, id) => `https://mail.google.com/mail/u/${i}/?ui=2&view=pt&search=all&th=${encodeURIComponent(id)}`;
const isThreadId = (id) => /^[0-9a-f]+$/i.test(String(id || ""));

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

// The print view really is this email (not a sign-in or consent page): it names the subject or the sender.
function isThread(text, entry) {
  const t = text.toLowerCase();
  const subject = String(entry.subject || "").replace(/\s+/g, " ").trim().slice(0, 30).toLowerCase();
  const from = String(entry.fromEmail || "").trim().toLowerCase();
  return Boolean((subject && t.includes(subject)) || (from && t.includes(from)));
}

// Network trouble, HTTP errors (bad key, rate limits, outages), and timeouts are worth another try
// next hour. A refusal, a cut-off, or an empty answer would come out the same way again.
const isTransient = (e) => !(e instanceof LLMError) || /\(HTTP \d+\)|didn't answer within/.test(e.message);

export function runInboxCheck({ fetchFn = fetch, now = Date.now() } = {}) {
  return withLock("inbox", async () => {
    const settings = await getSettings();
    if (!settings.inboxCheck) return { at: now, ok: false, found: 0, moved: 0, error: "Inbox check is off." };
    const fail = async (error) => {
      const lastCheck = { at: now, ok: false, found: 0, moved: 0, error };
      await updateInboxState((s) => ({ ...s, lastCheck }));
      return lastCheck;
    };

    // The feed at the saved index, unless Gmail reordered the accounts or that one signed out:
    // then find the address again.
    const account = settings.inboxAccount || { index: 0, address: "" };
    let index = account.index ?? 0;
    let feed = await readFeed(fetchFn, index);
    if (account.address && (!feed || !sameAddress(feed.address, account.address))) {
      const accounts = await findAccounts(fetchFn);
      const match = accounts.find((a) => sameAddress(a.address, account.address));
      if (!match) return fail(accounts.length ? "The Gmail account you picked isn't signed in." : "Couldn't reach Gmail. Are you signed in?");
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
    // Gmail's thread ids are hex; anything else isn't a thread that can be opened.
    const fresh = feed.entries.filter((e) => isThreadId(e.id) && !seen.has(e.id));
    const hasKey = Boolean(settings.keys?.[settings.provider]);
    const done = []; // ids to mark processed
    let found = 0;
    let moved = 0;
    let replies = 0; // Outreach contacts who wrote back
    let error;
    let detail;
    const note = (msg, e) => {
      error = error || msg;
      if (e) detail = detail || e.message;
    };

    for (const entry of fresh) {
      // Outreach: an email from someone the user wrote to marks them Replied. A plain address match
      // (no AI, so it works without a key), recorded like the inbox's other moves (ai: true, undoable).
      // The email still goes on to the job step below: "let's set up a call" can move the job too.
      for (const r of contactReplies(entry, await getTracker())) {
        const changed = await applyTrackerChange(r.url, (app) => {
          const i = (app.contacts || []).findIndex((c) => c.id === r.contactId);
          if (i < 0 || app.contacts[i].status === "Replied" || repliedFromEntry(app.contacts[i], entry.id)) return null;
          const contacts = [...app.contacts];
          contacts[i] = { ...withContactStatus(contacts[i], "Replied", now, { ai: true, entryId: entry.id }), repliedBy: { from: entry.fromEmail, subject: entry.subject, at: now, id: entry.id } };
          return { contacts };
        }, now);
        if (changed) replies++;
      }
      const candidates = matchEntry(entry, await getTracker());
      if (!candidates.length) {
        done.push(entry.id);
        continue;
      }
      found++;
      if (!hasKey) {
        note("Add an AI key in Settings so replies can be sorted.");
        continue; // left unprocessed so it's read once a key is added
      }
      let full;
      try {
        const res = await fetchFn(printUrl(index, entry.id), { credentials: "include" });
        if (!res.ok) throw new Error("HTTP " + res.status);
        full = printViewToText(await res.text());
      } catch (e) {
        note(OPEN_FAILED, e);
        continue; // couldn't open it this time; try again next check
      }
      if (!isThread(full, entry)) {
        note(OPEN_FAILED); // a sign-in or consent page, not the email: never sent to the AI
        continue;
      }
      // The print view lists the thread oldest first, so the newest reply is at the end.
      const text = full.slice(-TEXT_CAP);

      let raw;
      try {
        raw = await complete({
          settings,
          ...inboxReplyPrompt({
            jobs: candidates.map((a) => ({ url: a.url, title: a.title, company: a.company, status: a.status, appliedAt: a.appliedAt })),
            email: { from: entry.fromName ? `${entry.fromName} <${entry.fromEmail}>` : entry.fromEmail, subject: entry.subject, date: entry.issued, snippet: entry.snippet, text },
          }),
          maxTokens: 300,
          fast: true,
          json: true,
        });
      } catch (e) {
        note(AI_FAILED, e);
        if (!isTransient(e)) done.push(entry.id);
        continue; // a network or provider error: left unprocessed for the next check
      }
      let result;
      try {
        result = parseJSONLoose(raw);
        if (!result || typeof result !== "object" || Array.isArray(result) || typeof result.stage !== "string") {
          throw new LLMError("The AI's answer wasn't in the expected shape.");
        }
      } catch (e) {
        note(AI_FAILED, e);
        done.push(entry.id); // classified once, even when the answer was unusable
        continue;
      }

      // Decided again on the job as it is now: the user may have moved it while the email was read.
      const pick = decideMove(candidates, result);
      if (pick) {
        const changed = await applyTrackerChange(pick.app.url, (app) => {
          const move = decideMove([app], { ...result, jobUrl: app.url });
          if (!move) return null;
          return {
            ...aiMovePatch(app, { status: move.status, entry, reason: String(result.reason || ""), accountIndex: index, now }),
            historyExtra: { ai: true },
          };
        }, now);
        if (changed) moved++;
      }
      done.push(entry.id);
    }

    const lastCheck = { at: now, ok: !error, found, moved, replies, ...(error ? { error } : {}), ...(detail ? { detail } : {}) };
    await updateInboxState((s) => ({
      ...s,
      processed: [...s.processed, ...done].slice(-PROCESSED_CAP),
      lastCheck,
    }));
    return lastCheck;
  });
}
