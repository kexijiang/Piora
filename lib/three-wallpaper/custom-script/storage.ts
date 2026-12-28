import { CustomThreeScriptError, validateCustomThreeScriptSource } from "./runtime-pack";

const DB_NAME = "piora-custom-three-scripts";
const STORE_NAME = "scripts";
const ACTIVE_KEY = "active";
const FOLDER_KEY = "folder";

export interface StoredCustomThreeScript {
  readonly id: typeof ACTIVE_KEY;
  readonly name: string;
  readonly source: string;
  readonly bytes: number;
  readonly updatedAt: number;
  readonly enabled: boolean;
  readonly title?: string;
  readonly sourceDirectory?: string;
}

export interface StoredCustomThreeScriptState {
  readonly record: StoredCustomThreeScript | null;
  readonly folderDirectory: string | null;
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
      ...(typeof record.title === "string" && record.title.trim() ? { title: record.title.trim() } : {}),
      ...(typeof record.sourceDirectory === "string" && record.sourceDirectory.trim()
        ? { sourceDirectory: record.sourceDirectory.trim() }
        : {}),
    };
  } catch {
    return null;
  }
}

function readFolderRecord(raw: unknown): string | null {
  if (typeof raw !== "object" || raw === null) return null;
  const record = raw as Record<string, unknown>;
  if (typeof record.directory !== "string") return null;
  const trimmed = record.directory.trim();
  return trimmed ? trimmed : null;
}

/** Commit the source and its enabled flag in the same IndexedDB transaction. */
export async function transactThreeScripts<T>(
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
  return transactThreeScripts("readonly", (store, finish) => {
    const request = store.get(ACTIVE_KEY);
    request.onsuccess = () => finish(readRecord(request.result));
  });
}

export function readCustomThreeScriptState(): Promise<StoredCustomThreeScriptState> {
  return transactThreeScripts("readonly", (store, finish) => {
    let record: StoredCustomThreeScript | null = null;
    let folderDirectory: string | null = null;
    let completed = 0;
    const done = () => {
      completed += 1;
      if (completed === 2) finish({ record, folderDirectory });
    };
    const activeReq = store.get(ACTIVE_KEY);
    activeReq.onsuccess = () => {
      record = readRecord(activeReq.result);
      done();
    };
    const folderReq = store.get(FOLDER_KEY);
    folderReq.onsuccess = () => {
      folderDirectory = readFolderRecord(folderReq.result);
      done();
    };
  });
}

export function saveCustomThreeFolder(directory: string | null): Promise<string | null> {
  const clean = typeof directory === "string" ? directory.trim() : "";
  return transactThreeScripts("readwrite", (store, finish) => {
    if (!clean) {
      store.delete(FOLDER_KEY);
      finish(null);
      return;
    }
    store.put({ id: FOLDER_KEY, directory: clean, updatedAt: Date.now() });
    finish(clean);
  });
}

export function saveCustomThreeScript(name: string, source: string): Promise<StoredCustomThreeScript> {
  const record: StoredCustomThreeScript = {
    ...validateCustomThreeScriptSource(name, source),
    id: ACTIVE_KEY,
    updatedAt: Date.now(),
    enabled: false,
  };
  return transactThreeScripts("readwrite", (store, finish) => {
    store.put(record);
    finish(record);
  });
}

export function saveCustomThreeFolderScript(input: {
  readonly name: string;
  readonly source: string;
  readonly directory: string;
  readonly title?: string;
  readonly enabled: boolean;
}): Promise<StoredCustomThreeScript> {
  const record: StoredCustomThreeScript = {
    ...validateCustomThreeScriptSource(input.name, input.source),
    id: ACTIVE_KEY,
    updatedAt: Date.now(),
    enabled: input.enabled,
    ...(input.title?.trim() ? { title: input.title.trim() } : {}),
    ...(input.directory.trim() ? { sourceDirectory: input.directory.trim() } : {}),
  };
  return transactThreeScripts("readwrite", (store, finish) => {
    store.put(record);
    if (input.directory.trim()) {
      store.put({ id: FOLDER_KEY, directory: input.directory.trim(), updatedAt: record.updatedAt });
    }
    finish(record);
  });
}

export function setCustomThreeScriptEnabled(
  enabled: boolean,
  expected: Pick<StoredCustomThreeScript, "source" | "updatedAt">,
): Promise<StoredCustomThreeScript | null> {
  return transactThreeScripts("readwrite", (store, finish) => {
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
  return transactThreeScripts("readwrite", (store, finish) => {
    store.delete(ACTIVE_KEY);
    finish(null);
  });
}
