// Keeps a copy of the newest recordings, so a review opens with its video. They have a database of
// their own: storing a few GB must not hold up saving the review. Everything fails soft.
const DB = "aggy-exegesis-recordings", KEEP = 3;
interface Seen { at: number; size: number }
type Store = "files" | "seen";

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => { req.result.createObjectStore("files"); req.result.createObjectStore("seen"); };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}
async function run<T>(store: Store, mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest): Promise<T> {
  const db = await open();
  try {
    return await new Promise<T>((resolve, reject) => {
      const tx = db.transaction(store, mode), req = fn(tx.objectStore(store));
      tx.oncomplete = () => resolve(req.result as T);
      tx.onerror = tx.onabort = () => reject(tx.error);
    });
  } finally { db.close(); }
}
const get = <T>(store: Store, id: string) => run<T | undefined>(store, "readonly", (s) => s.get(id));
const put = (store: Store, id: string, v: unknown) => run<void>(store, "readwrite", (s) => s.put(v, id));
const del = async (id: string) => { await run<void>("files", "readwrite", (s) => s.delete(id)); await run<void>("seen", "readwrite", (s) => s.delete(id)); };
/** Newest first. */
async function list(): Promise<({ id: string } & Seen)[]> {
  const ids = (await run<IDBValidKey[]>("files", "readonly", (s) => s.getAllKeys())).map(String);
  return (await Promise.all(ids.map(async (id) => ({ id, ...((await get<Seen>("seen", id)) ?? { at: 0, size: 0 }) })))).sort((a, b) => b.at - a.at);
}

export const recordings = {
  async get(id: string): Promise<File | null> {
    try {
      const file = await get<File>("files", id);
      if (!file) return null;
      await file.slice(0, 16).arrayBuffer(); // throws if the browser dropped the data
      return file;
    } catch { return null; }
  },
  /** Copy a recording in, and let the oldest ones go. False when it doesn't fit. */
  async keep(id: string, file: File): Promise<boolean> {
    try {
      const have = await list(), seen: Seen = { at: Date.now(), size: file.size };
      if (have.find((k) => k.id === id)?.size !== file.size) {
        for (const k of have.filter((x) => x.id !== id).slice(KEEP - 1)) await del(k.id);
        const free = async () => { const e = await navigator.storage?.estimate?.().catch(() => null); return e?.quota ? e.quota - (e.usage ?? 0) : Infinity; };
        // Leave room for the screenshots and clips.
        for (const k of [...have].reverse()) { if ((await free()) >= file.size * 1.2) break; if (k.id !== id) await del(k.id); }
        if ((await free()) < file.size * 1.2) return false;
        await put("files", id, file);
      }
      await put("seen", id, seen);
      return true;
    } catch { return false; }
  },
  drop: (id: string) => del(id).catch(() => {}),
  clear: async () => { try { for (const k of await list()) await del(k.id); } catch { /* nothing kept */ } },
  list: () => list().catch(() => []),
};
