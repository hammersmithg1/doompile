import type { Storage } from "../../../../packages/app/src/model";
import { readCache } from "../../../../packages/app/src/cache";

const databaseName = "doompile-notes-v2";
const storeName = "accounts";
let database: Promise<IDBDatabase> | undefined;
let channel: BroadcastChannel | undefined;
const listeners = new Map<string, Set<() => void>>();

function open(): Promise<IDBDatabase> {
  if (!database)
    database = new Promise((resolve, reject) => {
      const request = indexedDB.open(databaseName, 1);
      request.onupgradeneeded = () => {
        request.result.createObjectStore(storeName);
      };
      request.onerror = () => {
        database = undefined;
        reject(request.error);
      };
      request.onblocked = () => {
        database = undefined;
        reject(new Error("storage upgrade blocked"));
      };
      request.onsuccess = () => {
        const db = request.result;
        db.onversionchange = () => {
          db.close();
          database = undefined;
        };
        resolve(db);
      };
    });
  return database;
}
function notify(key: string) {
  for (const listener of listeners.get(key) ?? []) listener();
}
function notifications() {
  if (!channel && typeof BroadcastChannel !== "undefined") {
    channel = new BroadcastChannel("doompile-notes-v2");
    channel.onmessage = (event) => {
      if (typeof event.data?.key === "string") notify(event.data.key);
    };
  }
}

/** A single IDB transaction owns the read/merge/write, including legacy import. */
async function transaction(
  key: string,
  update?: (current: string | null) => string,
): Promise<string | null> {
  const db = await open();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, "readwrite");
    const store = tx.objectStore(storeName);
    const request = store.get(key);
    let result: string | null = null;
    let changed = false;
    let failure: unknown;
    tx.oncomplete = () => {
      resolve(result);
      if (changed) {
        notify(key);
        notifications();
        channel?.postMessage({ key });
      }
    };
    tx.onabort = tx.onerror = () =>
      reject(failure ?? tx.error ?? new Error("storage transaction failed"));
    request.onsuccess = () => {
      try {
        // The separate asset and draft keys contain private local data, never a notebook snapshot.
        const notebook = !key.startsWith("doompile:media:") && !key.startsWith("doompile:drafts:") && !key.startsWith("doompile:prefs:");
        let current = request.result as unknown;
        if (current === undefined && notebook) {
          const legacy = localStorage.getItem(key);
          if (legacy !== null) {
            readCache(legacy);
            current = legacy;
            changed = true;
          }
        }
        if (current !== undefined && typeof current !== "string")
          throw new Error("invalid stored cache");
        const before = typeof current === "string" ? current : null;
        result = update ? update(before) : before;
        if (result !== null && (changed || result !== request.result)) {
          if (notebook) readCache(result);
          store.put(result, key);
          changed = true;
        }
      } catch (error) {
        failure = error;
        tx.abort();
      }
    };
  });
}

export const browserStorage: Storage = {
  getItem: (key) => transaction(key),
  async setItem(key, value) {
    await transaction(key, () => value);
  },
  async updateItem(key, update) {
    return (await transaction(key, update))!;
  },
  subscribe(key, listener) {
    notifications();
    const set = listeners.get(key) ?? new Set<() => void>();
    listeners.set(key, set);
    set.add(listener);
    return () => {
      set.delete(listener);
      if (!set.size) listeners.delete(key);
    };
  },
  async runExclusive(key, work) {
    if (typeof navigator !== "undefined" && navigator.locks)
      await navigator.locks.request(`doompile-sync:${key}`, work);
    else await work();
  },
};
