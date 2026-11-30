import { closeSync, existsSync, openSync, readdirSync, statSync } from "node:fs";
import { basename, join, normalize } from "node:path";
import { catalogKeyPrefix, pathIdentity, sameIndexedRevision, sameOpenRevision, withSessionIndex, withUnterminatedEntry } from "./session-index-db.mjs";
import { sessionFileStat } from "./session-index-file.mjs";

function discover(root, check) {
  let folders;
  try { folders = readdirSync(root, { withFileTypes: true }); }
  catch (error) {
    if (error.code === "ENOENT") return [];
    throw error;
  }
  const files = [];
  for (const folder of folders) {
    check();
    if (!folder.isDirectory() && !folder.isSymbolicLink()) continue;
    const directory = join(root, folder.name);
    try {
      for (const name of readdirSync(directory)) {
        if (name.endsWith(".jsonl")) files.push(join(directory, name));
      }
    } catch { /* A directory can disappear while a session is moved or deleted. */ }
  }
  return files;
}

function catalogEntry(path, row) {
  return {
    path, id: row.session_id, cwd: row.cwd, name: row.name ?? undefined,
    parentSessionPath: row.parent_session_path ?? undefined,
    created: new Date(row.created_ms), modified: new Date(row.last_activity_ms || row.created_ms),
    messageCount: row.message_count, firstMessage: row.first_message_preview || "(no messages)",
  };
}

function syncFile(db, path, identity, check) {
  const fd = openSync(path, "r");
  try {
    const stat = sessionFileStat(fd);
    const index = db.ensureIndexed(fd, path, stat, identity, check);
    if (!index?.row.trailing_valid) return index?.row;
    const projected = withUnterminatedEntry(fd, index, check);
    return sameOpenRevision(fd, path, stat) ? projected.row : undefined;
  }
  finally { closeSync(fd); }
}

function storedPath(row, root) {
  return row.path_key.startsWith("r:") ? join(root, row.rel_path) : normalize(row.rel_path);
}

function sortedCatalog(found) {
  return found.sort((left, right) => right.value.modified.getTime() - left.value.modified.getTime()
    || right.mtime - left.mtime || basename(right.value.path).localeCompare(basename(left.value.path))).map(item => item.value);
}

export function readCatalogSnapshot(data, check) {
  const { root, index } = data;
  if (!index?.dbPath || !existsSync(index.dbPath)) return { unavailable: true };
  return withSessionIndex(index, db => {
    const found = [];
    for (const row of db.catalogRows(catalogKeyPrefix(root, index.sessionsRoot), true)) {
      check();
      if (row.session_id) found.push({ value: catalogEntry(storedPath(row, index.sessionsRoot), row), mtime: row.mtime_ms });
    }
    return { entries: sortedCatalog(found) };
  }, () => ({ unavailable: true }));
}

export function readCatalog(data, check) {
  const { root, index } = data;
  if (!index?.dbPath || index.mode === "memory") return { unavailable: true };
  const files = discover(root, check);
  if (!files.length && !existsSync(index.dbPath)) return { entries: [] };
  return withSessionIndex(index, db => {
    const stored = new Map(db.catalogRows(catalogKeyPrefix(root, index.sessionsRoot)).map(row => [row.path_key, row]));
    const found = [];
    for (const path of files) {
      check();
      const identity = pathIdentity(path, index.sessionsRoot);
      const cached = stored.get(identity.pathKey);
      stored.delete(identity.pathKey);
      try {
        const stat = sessionFileStat(path);
        if (!stat.isFile) continue;
        const row = sameIndexedRevision(cached, stat) && !cached.trailing_valid ? cached
          : syncFile(db, path, identity, check) ?? syncFile(db, path, identity, check);
        if (row?.session_id) found.push({ value: catalogEntry(path, row), mtime: stat.mtimeMs });
      } catch (error) {
        if (error.code === "ABORT_ERR" || error.code?.includes("SQLITE")) throw error;
        // The file may be unreadable or removed while discovering the catalog.
      }
    }
    const removed = [];
    for (const row of stored.values()) {
      try { statSync(storedPath(row, index.sessionsRoot)); }
      catch (error) { if (error.code === "ENOENT" || error.code === "ENOTDIR") removed.push(row); }
    }
    db.removeCatalogRows(removed);
    return { entries: sortedCatalog(found) };
  }, () => ({ unavailable: true }));
}
