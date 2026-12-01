// IndexedDB persistence: sessions (one record per recording), screenshots
// (Blobs) and small key/value items (queue, folder handle). Every call fails
// soft: a browser with storage blocked still runs, it just forgets on reload.

const DB = "aggy-exegesis";
let dbp: Promise<IDBDatabase> | null = null;

function open(): Promise<IDBDatabase> {
  if (dbp) return dbp;
  dbp = new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      for (const s of ["sessions", "shots", "kv"]) if (!db.objectStoreNames.contains(s)) db.createObjectStore(s);
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  dbp.catch(() => { dbp = null; });
  return dbp;
}

function run<T>(store: string, mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return open().then((db) => new Promise<T>((resolve, reject) => {
    const tx = db.transaction(store, mode);
    const req = fn(tx.objectStore(store));
    tx.oncomplete = () => resolve(req.result);
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  }));
}

export const idb = {
  get: <T = unknown>(store: string, key: string) => run<T>(store, "readonly", (s) => s.get(key) as IDBRequest<T>).catch(() => undefined),
  put: (store: string, key: string, value: unknown) => run(store, "readwrite", (s) => s.put(value, key)).then(() => true, () => false),
  del: (store: string, key: string) => run(store, "readwrite", (s) => s.delete(key)).then(() => true, () => false),
  all: <T = unknown>(store: string) => run<T[]>(store, "readonly", (s) => s.getAll() as IDBRequest<T[]>).catch(() => [] as T[]),
  keys: (store: string) => run<IDBValidKey[]>(store, "readonly", (s) => s.getAllKeys()).then((k) => k.map(String), () => [] as string[]),
  /** Delete every key starting with `prefix` (a session's screenshots). */
  async delPrefix(store: string, prefix: string) {
    const keys = await idb.keys(store);
    await Promise.all(keys.filter((k) => k.startsWith(prefix)).map((k) => idb.del(store, k)));
  },
};

/** Ask the browser not to evict our data (best effort, no prompt in Chromium). */
export function persistStorage(): void {
  try { navigator.storage?.persist?.().catch(() => {}); } catch { /* unsupported */ }
}
