// Built PDFs (a profile's resume drawn from its entries), cached by key with the hash of what they
// were drawn from. They live in IndexedDB (the extension's own, shared by the service worker and its
// pages) so a rebuild isn't copied into every page's storage.onChanged; without IndexedDB (node
// tests) they fall back to chrome.storage.local under "builtPdf:<key>".

const DB = "openapply-pdfs";
const STORE = "built";
let dbPromise = null;

function pdfDb() {
  if (typeof indexedDB === "undefined") return null;
  dbPromise ||= new Promise((resolve, reject) => {
    const open = indexedDB.open(DB, 1);
    open.onupgradeneeded = () => open.result.createObjectStore(STORE);
    open.onsuccess = () => resolve(open.result);
    open.onerror = () => reject(open.error);
  }).catch((e) => {
    dbPromise = null;
    throw e;
  });
  return dbPromise;
}

async function run(mode, fn) {
  const db = await pdfDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, mode);
    const req = fn(tx.objectStore(STORE));
    tx.oncomplete = () => resolve(req.result);
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
}

const storageKey = (key) => "builtPdf:" + key;

/** { hash, base64, pages } or null. */
export async function getBuiltPdf(key) {
  if (pdfDb()) {
    try {
      return (await run("readonly", (s) => s.get(key))) || null;
    } catch {}
  }
  const got = await chrome.storage.local.get(storageKey(key));
  return got[storageKey(key)] || null;
}

export async function putBuiltPdf(key, value) {
  if (pdfDb()) {
    try {
      await run("readwrite", (s) => s.put(value, key));
      return;
    } catch {}
  }
  await chrome.storage.local.set({ [storageKey(key)]: value });
}

export async function deleteBuiltPdf(key) {
  if (pdfDb()) {
    try {
      await run("readwrite", (s) => s.delete(key));
    } catch {}
  }
  await chrome.storage.local.remove(storageKey(key));
}
