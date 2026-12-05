import { CustomThreeScriptError, validateCustomThreeScriptSource } from "./runtime-pack";

const DB_NAME = "piora-custom-three-scripts";
const STORE_NAME = "scripts";
const ACTIVE_KEY = "active";

export interface StoredCustomThreeScript {
  readonly id: typeof ACTIVE_KEY;
  readonly name: string;
  readonly source: string;
  readonly bytes: number;
  readonly updatedAt: number;
  readonly enabled: boolean;
}

function openScriptDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1);
    let blocked = false;
    request.onupgradeneeded = () => {
      request.result.createObjectStore(STORE_NAME, { keyPath: "id" });
    };
    request.onsuccess = () => {
      if (blocked) request.result.close();
      else resolve(request.result);
    };
    request.onerror = () => reject(request.error);
    request.onblocked = () => {
      blocked = true;
      reject(new CustomThreeScriptError("storage-unavailable"));
    };
  });
}

function readRecord(raw: unknown): StoredCustomThreeScript | null {
  if (typeof raw !== "object" || raw === null) return null;
  const record = raw as Record<string, unknown>;
  if (typeof record.name !== "string" || typeof record.source !== "string") return null;
  try {
    return {
      ...validateCustomThreeScriptSource(record.name, record.source),
      id: ACTIVE_KEY,
      updatedAt: typeof record.updatedAt === "number" ? record.updatedAt : 0,
      enabled: record.enabled === true,
    };
  } catch {
    return null;
  }
}

/** Commit the source and its enabled flag in the same IndexedDB transaction. */
async function transact<T>(
  mode: IDBTransactionMode,
  run: (store: IDBObjectStore, finish: (result: T) => void) => void,
): Promise<T> {
  const db = await openScriptDatabase();
  try {
    return await new Promise<T>((resolve, reject) => {
      const transaction = db.transaction(STORE_NAME, mode);
      let result: T;
      transaction.oncomplete = () => resolve(result);
      transaction.onerror = transaction.onabort = () => reject(transaction.error);
      run(transaction.objectStore(STORE_NAME), (value) => { result = value; });
    });
  } finally {
    db.close();
  }
}

export function readCustomThreeScript(): Promise<StoredCustomThreeScript | null> {
  return transact("readonly", (store, finish) => {
    const request = store.get(ACTIVE_KEY);
    request.onsuccess = () => finish(readRecord(request.result));
  });
}

export function saveCustomThreeScript(name: string, source: string): Promise<StoredCustomThreeScript> {
  const record: StoredCustomThreeScript = {
    ...validateCustomThreeScriptSource(name, source),
    id: ACTIVE_KEY,
    updatedAt: Date.now(),
    enabled: false,
  };
  return transact("readwrite", (store, finish) => {
    store.put(record);
    finish(record);
  });
}

export function setCustomThreeScriptEnabled(
  enabled: boolean,
  expected: Pick<StoredCustomThreeScript, "source" | "updatedAt">,
): Promise<StoredCustomThreeScript | null> {
  return transact("readwrite", (store, finish) => {
    const request = store.get(ACTIVE_KEY);
    request.onsuccess = () => {
      const current = readRecord(request.result);
      if (!current || current.updatedAt !== expected.updatedAt || current.source !== expected.source) {
        finish(current);
        return;
      }
      const next = { ...current, enabled };
      store.put(next);
      finish(next);
    };
  });
}

export function deleteCustomThreeScript(): Promise<null> {
  return transact("readwrite", (store, finish) => {
    store.delete(ACTIVE_KEY);
    finish(null);
  });
}
