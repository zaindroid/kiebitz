// What the installer did while there was no connection, kept in IndexedDB until it can be sent:
// captured photos and typed or spoken lines, in the order they happened. Also the last known result of
// each visit, so the list of open things still works with the network off.
const DB = "kiebitz", VERSION = 1;
let opening = null;

function db() {
  opening ||= new Promise((done, fail) => {
    const req = indexedDB.open(DB, VERSION);
    req.onupgradeneeded = () => {
      req.result.createObjectStore("queue", { keyPath: "key", autoIncrement: true });
      req.result.createObjectStore("visits", { keyPath: "id" });
      req.result.createObjectStore("meta");
    };
    req.onsuccess = () => done(req.result);
    req.onerror = () => fail(req.error);
  });
  return opening;
}
const run = async (store, mode, work) => {
  const tx = (await db()).transaction(store, mode), req = work(tx.objectStore(store));
  return new Promise((done, fail) => { tx.oncomplete = () => done(req?.result); tx.onerror = tx.onabort = () => fail(tx.error); });
};

export const queue = {
  /** entry: {visit, kind: "text" | "photo", thing, text, speaker, origin, blob, slot, label} */
  add: (entry) => run("queue", "readwrite", (s) => s.add({ ...entry, at: Date.now() })),
  all: async () => ((await run("queue", "readonly", (s) => s.getAll())) || []).sort((a, b) => a.key - b.key),
  remove: (key) => run("queue", "readwrite", (s) => s.delete(key)),
};
export const saved = {
  putVisit: (data) => run("visits", "readwrite", (s) => s.put(data)).catch(() => {}),
  getVisit: (id) => run("visits", "readonly", (s) => s.get(id)).catch(() => null),
  putList: (visits) => run("meta", "readwrite", (s) => s.put(visits, "visits")).catch(() => {}),
  getList: () => run("meta", "readonly", (s) => s.get("visits")).catch(() => null),
};

/**
 * Sends queued entries one after the other, oldest first, and stops at the first one that cannot be
 * sent, so the order is kept. `send` throws an error with `offline: true` when there is no connection;
 * any other failure means the server refused the entry, and it is dropped so it cannot block the rest.
 * Returns {sent, dropped, left}.
 */
export async function drain(entries, send, remove) {
  let sent = 0, dropped = 0;
  for (const entry of entries) {
    try { await send(entry); sent++; }
    catch (error) { if (error?.offline) return { sent, dropped, left: entries.length - sent - dropped }; dropped++; }
    await remove(entry.key);
  }
  return { sent, dropped, left: 0 };
}
