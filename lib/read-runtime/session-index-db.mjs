import { randomUUID } from "node:crypto";
import { closeSync, mkdirSync, openSync, renameSync, statSync, unlinkSync } from "node:fs";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";
import { createRequire } from "node:module";
import { appendEntry, newMetadata } from "./session-index-records.mjs";
import { hash, parseJsonLine, readAnchors, readBytes, revision, scanJsonLines, sessionFileStat } from "./session-index-file.mjs";
import { DeferredSessionIndexWrites } from "./session-index-writes.mjs";

const require = createRequire(import.meta.url);
const SCHEMA_VERSION = "3";
const COLD_TAIL_BYTES = 256 * 1024;
const COLD_TAIL_LINES = 180;
const SYNC_COMMIT_ROWS = 256;
const INSERT_BATCH_ROWS = 24;
const WRITE_SLICE_ROWS = 192;
const WRITE_SLICE_MS = 4;
const MAX_OPEN_DATABASES = 4;
const databases = new Map();

const SESSION_COLUMNS = [
  "path_key", "rel_path", "session_id", "dev", "ino", "birthtime_ms", "file_size", "mtime_ms", "ctime_ms",
  "indexed_byte_offset", "head_hash_4k", "tail_hash_4k", "trailing_valid", "generation", "header_json", "cwd", "name",
  "parent_session_path", "created_ms", "last_activity_ms", "first_message_preview", "message_count", "leaf_entry_id",
  "binding_entry_id", "stats_json", "last_usage_json", "last_compaction_entry_id", "last_compaction_first_kept_id",
  "unsupported", "next_seq", "linear", "updated_at",
];
const ENTRY_COLUMNS = [
  "seq", "entry_id", "parent_id", "depth", "entry_type", "role", "is_visible", "is_turn_start", "is_compaction", "is_side_boundary",
  "is_deleted_user", "side_boundary_depth", "compaction_entry_id", "retained_depth", "first_kept_entry_id", "model_provider", "model_id",
  "changed_from_provider", "changed_from_model_id", "thinking_level", "prev_visible_entry_id", "latest_model_change_entry_id",
  "has_previous_reply", "timestamp_ms", "byte_offset", "byte_length", "user_preview", "client_prompt_id", "visible_count",
  "prefix_tokens", "context_tokens", "usage_tokens", "last_usage_entry_id",
];
const BOUND_ENTRY_COLUMNS = ["path_key", ...ENTRY_COLUMNS];
const insert = (table, columns, rows = 1) => {
  const placeholders = "(" + columns.map(() => "?").join(",") + ")";
  return "INSERT INTO " + table + " (" + columns.join(",") + ") VALUES " + Array(rows).fill(placeholders).join(",");
};

const SCHEMA = `
  CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS sessions (
    path_key TEXT PRIMARY KEY, rel_path TEXT NOT NULL, session_id TEXT NOT NULL,
    dev TEXT NOT NULL, ino TEXT NOT NULL, birthtime_ms REAL NOT NULL, file_size INTEGER NOT NULL,
    mtime_ms REAL NOT NULL, ctime_ms REAL NOT NULL, indexed_byte_offset INTEGER NOT NULL,
    head_hash_4k TEXT NOT NULL, tail_hash_4k TEXT NOT NULL, trailing_valid INTEGER NOT NULL,
    generation TEXT NOT NULL, header_json TEXT NOT NULL, cwd TEXT NOT NULL DEFAULT '',
    name TEXT, parent_session_path TEXT, created_ms INTEGER NOT NULL, last_activity_ms INTEGER NOT NULL,
    first_message_preview TEXT NOT NULL DEFAULT '' CHECK (length(first_message_preview) <= 240), message_count INTEGER NOT NULL,
    leaf_entry_id TEXT, binding_entry_id TEXT, stats_json TEXT NOT NULL, last_usage_json TEXT,
    last_compaction_entry_id TEXT, last_compaction_first_kept_id TEXT, unsupported INTEGER NOT NULL,
    next_seq INTEGER NOT NULL, linear INTEGER NOT NULL, updated_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_sessions_id ON sessions(session_id);
  CREATE INDEX IF NOT EXISTS idx_sessions_activity ON sessions(last_activity_ms DESC, mtime_ms DESC);
  CREATE INDEX IF NOT EXISTS idx_sessions_cwd ON sessions(cwd);
  CREATE TABLE IF NOT EXISTS session_entries (
    path_key TEXT NOT NULL REFERENCES sessions(path_key) ON DELETE CASCADE, seq INTEGER NOT NULL,
    entry_id TEXT NOT NULL, parent_id TEXT, depth INTEGER NOT NULL, entry_type TEXT NOT NULL, role TEXT,
    is_visible INTEGER NOT NULL, is_turn_start INTEGER NOT NULL, is_compaction INTEGER NOT NULL,
    is_side_boundary INTEGER NOT NULL, is_deleted_user INTEGER NOT NULL, side_boundary_depth INTEGER NOT NULL,
    compaction_entry_id TEXT, retained_depth INTEGER, first_kept_entry_id TEXT, model_provider TEXT, model_id TEXT,
    changed_from_provider TEXT, changed_from_model_id TEXT, thinking_level TEXT NOT NULL, prev_visible_entry_id TEXT,
    latest_model_change_entry_id TEXT, has_previous_reply INTEGER NOT NULL, timestamp_ms INTEGER,
    byte_offset INTEGER NOT NULL, byte_length INTEGER NOT NULL, user_preview TEXT CHECK (length(user_preview) <= 120),
    client_prompt_id TEXT, visible_count INTEGER NOT NULL, prefix_tokens INTEGER NOT NULL,
    context_tokens INTEGER NOT NULL, usage_tokens INTEGER, last_usage_entry_id TEXT, PRIMARY KEY (path_key, entry_id)
  );
  CREATE INDEX IF NOT EXISTS idx_entries_path_seq ON session_entries(path_key, seq);
  CREATE INDEX IF NOT EXISTS idx_entries_path_visible_depth ON session_entries(path_key, is_visible, depth DESC);
  CREATE INDEX IF NOT EXISTS idx_entries_path_prompt ON session_entries(path_key, client_prompt_id) WHERE client_prompt_id IS NOT NULL;
  CREATE INDEX IF NOT EXISTS idx_entries_path_timeline ON session_entries(path_key, seq) WHERE user_preview IS NOT NULL;
`;

function keyCase(path) {
  return process.platform === "win32" ? path.toLowerCase() : path;
}

export function pathIdentity(path, sessionsRoot) {
  const absolute = resolve(path);
  const local = sessionsRoot && relative(sessionsRoot, absolute);
  const inRoot = local && local !== ".." && !local.startsWith(".." + sep) && !isAbsolute(local);
  const relPath = (inRoot ? local : absolute).split(sep).join("/");
  return { pathKey: (inRoot ? "r:" : "a:") + keyCase(relPath), relPath };
}

export function catalogKeyPrefix(root, sessionsRoot) {
  return sessionsRoot && keyCase(resolve(root)) === keyCase(resolve(sessionsRoot))
    ? "r:" : pathIdentity(root, sessionsRoot).pathKey + "/";
}

function sameFile(row, stat) {
  return row.dev === stat.dev && row.ino === stat.ino && row.birthtime_ms === stat.birthtimeMs;
}

export function sameIndexedRevision(row, stat) {
  return row && sameFile(row, stat) && row.file_size === stat.size && row.indexed_byte_offset <= stat.size
    && row.mtime_ms === stat.mtimeMs && row.ctime_ms === stat.ctimeMs;
}

function sameCheckpoint(left, right) {
  return left?.generation === right?.generation && left?.indexed_byte_offset === right?.indexed_byte_offset
    && left?.mtime_ms === right?.mtime_ms && left?.ctime_ms === right?.ctime_ms;
}

export function sameOpenRevision(fd, path, stat) {
  const expected = revision(stat);
  try {
    return revision(sessionFileStat(fd)) === expected && revision(sessionFileStat(path)) === expected;
  } catch (error) {
    if (error.code === "ENOENT" || error.code === "ENOTDIR") return false;
    throw error;
  }
}

export function parseIndexedJson(value) {
  try { return JSON.parse(value); }
  catch (cause) {
    throw Object.assign(new Error("Invalid session index metadata", { cause }), { code: "ERR_SQLITE_ERROR", errcode: 11 });
  }
}

function restoreMetadata(row) {
  return {
    header: parseIndexedJson(row.header_json), name: row.name, firstMessage: row.first_message_preview, activity: row.last_activity_ms,
    messageCount: row.message_count, totals: parseIndexedJson(row.stats_json), unsupported: Boolean(row.unsupported),
    leafId: row.leaf_entry_id, seq: row.next_seq, linear: Boolean(row.linear), bindingId: row.binding_entry_id,
  };
}

function sessionMetadataColumns(metadata, get, fallbackCreated) {
  const { header } = metadata;
  const leaf = get(metadata.leafId);
  const compaction = get(leaf?.compaction_entry_id);
  return {
    session_id: header?.id ?? "", header_json: JSON.stringify(header), cwd: header?.cwd ?? "",
    name: metadata.name, parent_session_path: header?.parentSession ?? null,
    created_ms: Number.isFinite(Date.parse(header?.timestamp)) ? Date.parse(header.timestamp) : fallbackCreated,
    last_activity_ms: metadata.activity, first_message_preview: metadata.firstMessage, message_count: metadata.messageCount,
    leaf_entry_id: metadata.leafId, binding_entry_id: metadata.bindingId, stats_json: JSON.stringify(metadata.totals),
    last_usage_json: leaf?.usage_tokens == null ? null : JSON.stringify({ entryId: leaf.last_usage_entry_id, tokens: leaf.usage_tokens }),
    last_compaction_entry_id: compaction?.entry_id ?? null, last_compaction_first_kept_id: compaction?.first_kept_entry_id ?? null,
    unsupported: Number(metadata.unsupported), next_seq: metadata.seq, linear: Number(metadata.linear),
  };
}

function withPendingEntries(row, pending, coldEntries, previous) {
  let receipts;
  const localReceipts = () => {
    if (!receipts) {
      receipts = new Set();
      for (const node of pending.values()) if (node.client_prompt_id) receipts.add(node.client_prompt_id);
    }
    return receipts;
  };
  return {
    row, coldEntries,
    get: id => pending.get(id) ?? previous?.get(id),
    hasReceipt: id => localReceipts().has(id) || Boolean(previous?.hasReceipt(id)),
    receiptIds: () => [...new Set([...(previous?.receiptIds() ?? []), ...localReceipts()])],
    ...(previous?.linearTimeline && { linearTimeline: (leaf, minDepth) => [
      ...previous.linearTimeline(leaf, minDepth),
      ...[...pending.values()].filter(node => node.user_preview !== null && node.seq <= leaf.seq && node.depth > minDepth),
    ] }),
    ...(previous?.linearNewer && { linearNewer: (leaf, anchor, limit) => {
      const rows = previous.linearNewer(leaf, anchor, limit);
      for (const node of pending.values()) {
        if (rows.length >= limit) break;
        if (node.seq > anchor.seq && node.seq <= leaf.seq && node.is_visible) rows.push(node);
      }
      return rows;
    } }),
  };
}

// A complete JSON object at a stable EOF is displayable even without a
// newline. Keep it out of the committed checkpoint and recheck file identity
// after projecting. An incomplete tail is not looked up again until stat changes.
export function withUnterminatedEntry(fd, index, check) {
  const { row } = index;
  if (!row.trailing_valid || row.unsupported || row.indexed_byte_offset >= row.file_size) return index;
  check();
  const offset = row.indexed_byte_offset;
  const length = row.file_size - offset;
  const entry = index.trailingEntry ?? parseJsonLine(readBytes(fd, offset, length));
  if (!entry) return index;
  const metadata = restoreMetadata(row);
  const get = id => index.get(id);
  const node = appendEntry(metadata, entry, offset, length, get, id => Boolean(get(id)));
  if (metadata.unsupported || !node && metadata.header?.id === row.session_id) return index;
  const pending = new Map(node ? [[node.entry_id, node]] : []);
  const updated = { ...row, ...sessionMetadataColumns(metadata, id => pending.get(id) ?? get(id), row.mtime_ms) };
  const coldEntries = new Map(index.coldEntries);
  if (node) coldEntries.set(node.entry_id, { entry, length });
  return withPendingEntries(updated, pending, coldEntries, index);
}

export function scanSnapshot(fd, identity, stat, prior, lookup, check, captureTail, read = readBytes) {
  let anchors;
  if (prior && !prior.unsupported && prior.indexed_byte_offset > 0
    && stat.size > prior.indexed_byte_offset && stat.mtimeMs >= prior.mtime_ms && sameFile(prior, stat)) {
    const candidate = readAnchors(fd, prior.indexed_byte_offset, read);
    if (hash(candidate.head) === prior.head_hash_4k && hash(candidate.tail) === prior.tail_hash_4k) anchors = candidate;
  }
  const metadata = anchors ? restoreMetadata(prior) : newMetadata();
  const pending = new Map();
  const get = anchors ? id => id ? pending.get(id) ?? lookup(id) : undefined : id => pending.get(id);
  const has = anchors ? id => Boolean(get(id)) : id => pending.has(id);
  const coldEntries = new Map();
  let coldBytes = 0;
  const checkpoint = scanJsonLines(fd, anchors ? prior.indexed_byte_offset : 0, stat.size, (entry, offset, length) => {
    const node = appendEntry(metadata, entry, offset, length, get, has);
    if (!node) return;
    pending.set(node.entry_id, node);
    if (!captureTail || length > COLD_TAIL_BYTES) return;
    coldEntries.set(node.entry_id, { entry, length });
    coldBytes += length;
    while (coldEntries.size > COLD_TAIL_LINES || coldBytes > COLD_TAIL_BYTES) {
      const oldest = coldEntries.keys().next().value;
      coldBytes -= coldEntries.get(oldest).length;
      coldEntries.delete(oldest);
    }
  }, check, anchors, read);
  // Prompt text stays behind its source offset.
  const row = {
    path_key: identity.pathKey, rel_path: identity.relPath,
    dev: stat.dev, ino: stat.ino, birthtime_ms: stat.birthtimeMs, file_size: stat.size,
    mtime_ms: stat.mtimeMs, ctime_ms: stat.ctimeMs, indexed_byte_offset: checkpoint.offset,
    head_hash_4k: checkpoint.headHash, tail_hash_4k: checkpoint.tailHash, trailing_valid: Number(Boolean(checkpoint.trailingEntry)),
    generation: anchors ? prior.generation : hash(revision(stat)), updated_at: Date.now(),
    ...sessionMetadataColumns(metadata, get, stat.mtimeMs),
  };
  return { row, pending, coldEntries, trailingEntry: checkpoint.trailingEntry, append: Boolean(anchors) };
}

function setupSchema(db) {
  db.exec("PRAGMA busy_timeout=3000; PRAGMA foreign_keys=ON; PRAGMA cache_size=-16384; PRAGMA mmap_size=268435456;");
  if (db.prepare("PRAGMA journal_mode").get().journal_mode !== "wal") db.exec("PRAGMA journal_mode=WAL");
  db.exec("PRAGMA synchronous=NORMAL");
  const version = () => db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='meta'").get()
    ? db.prepare("SELECT value FROM meta WHERE key='schema_version'").get()?.value : undefined;
  if (version() === SCHEMA_VERSION) return;
  db.exec("BEGIN IMMEDIATE");
  try {
    const existing = version();
    if (existing !== SCHEMA_VERSION) {
      if (existing === "2") {
        // Old previews were clipped inside SKILL.md. Re-index only affected sessions from JSONL.
        db.exec(`DELETE FROM sessions WHERE first_message_preview GLOB '<skill name="*'
          OR path_key IN (SELECT path_key FROM session_entries WHERE user_preview GLOB '<skill name="*')`);
      } else if (existing !== undefined) {
        db.exec("DROP TABLE IF EXISTS session_entries; DROP TABLE IF EXISTS sessions; DROP TABLE IF EXISTS meta;");
      }
      db.exec(SCHEMA);
      db.prepare("INSERT OR REPLACE INTO meta VALUES ('schema_version', ?)").run(SCHEMA_VERSION);
    }
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

export class SessionIndexDatabase {
  #db;
  #statements = new Map();
  #writes;
  #writeFailure;

  constructor(path, writer = false) {
    const { DatabaseSync } = require("node:sqlite");
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    this.#db = new DatabaseSync(path);
    try {
      if (writer) this.#db.exec("PRAGMA foreign_keys=ON; PRAGMA synchronous=NORMAL; PRAGMA busy_timeout=0; PRAGMA wal_autocheckpoint=0;");
      else setupSchema(this.#db);
    } catch (error) { this.#db.close(); throw error; }
    if (!writer) this.#writes = new DeferredSessionIndexWrites(
      job => this.#persistDeferred(path, job),
      error => { if (databaseError(error)) this.#writeFailure = error; },
      databaseBusy,
    );
  }

  close() {
    try { this.#writes?.close(); }
    finally {
      this.#statements.clear();
      this.#db.close();
    }
  }

  checkpoint() {
    this.#db.exec("PRAGMA wal_checkpoint(PASSIVE)");
  }

  #query(sql) {
    let statement = this.#statements.get(sql);
    if (!statement) {
      statement = this.#db.prepare(sql);
      this.#statements.set(sql, statement);
    }
    return statement;
  }

  getSession(key) {
    return this.#query("SELECT * FROM sessions WHERE path_key=?").get(key);
  }

  catalogRows(prefix, snapshot = false) {
    const revisionColumns = snapshot ? "" : ",dev,ino,birthtime_ms,file_size,ctime_ms,indexed_byte_offset,trailing_valid,generation,updated_at";
    const upper = prefix.slice(0, -1) + String.fromCharCode(prefix.at(-1).charCodeAt(0) + 1);
    return this.#query(`SELECT path_key,rel_path,session_id,mtime_ms,cwd,name,parent_session_path,
      created_ms,last_activity_ms,first_message_preview,message_count${revisionColumns}
      FROM sessions WHERE path_key >= ? AND path_key < ?`).all(prefix, upper);
  }

  removeCatalogRows(rows) {
    if (!rows.length) return;
    this.#db.exec("BEGIN IMMEDIATE");
    try {
      const remove = this.#query("DELETE FROM sessions WHERE path_key=? AND generation=? AND file_size=? AND mtime_ms=? AND ctime_ms=?");
      for (const row of rows) remove.run(row.path_key, row.generation, row.file_size, row.mtime_ms, row.ctime_ms);
      this.#db.exec("COMMIT");
    } catch (error) {
      this.#db.exec("ROLLBACK");
      throw error;
    }
  }

  #entry(key, id) {
    return this.#query("SELECT * FROM session_entries WHERE path_key=? AND entry_id=?").get(key, id);
  }

  view(row, coldEntries = new Map(), trailingEntry = undefined) {
    const key = row.path_key;
    const nodes = new Map();
    return {
      row, coldEntries, trailingEntry,
      get: id => {
        if (!id) return undefined;
        if (!nodes.has(id)) nodes.set(id, this.#entry(key, id));
        return nodes.get(id);
      },
      hasReceipt: id => Boolean(this.#query("SELECT 1 FROM session_entries WHERE path_key=? AND client_prompt_id=? LIMIT 1").get(key, id)),
      receiptIds: () => this.#query("SELECT client_prompt_id FROM session_entries WHERE path_key=? AND client_prompt_id IS NOT NULL GROUP BY client_prompt_id ORDER BY MIN(seq)")
        .all(key).map(entry => entry.client_prompt_id),
      linearTimeline: (leaf, minDepth) => this.#query(`SELECT entry_id, user_preview, timestamp_ms
        FROM session_entries WHERE path_key=? AND user_preview IS NOT NULL AND seq<=? AND depth>? ORDER BY seq`).all(key, leaf.seq, minDepth),
      linearNewer: (leaf, anchor, limit) => this.#query(`SELECT * FROM session_entries
        WHERE path_key=? AND seq>? AND seq<=? AND is_visible=1 ORDER BY seq LIMIT ?`).all(key, anchor.seq, leaf.seq, limit),
    };
  }

  #serveBusySnapshot(snapshot, prior, stat) {
    const view = previous => ({
      ...withPendingEntries(snapshot.row, snapshot.pending, snapshot.coldEntries, previous),
      trailingEntry: snapshot.trailingEntry,
      uncommitted: true,
    });
    if (!snapshot.append) return view();
    // Pin the WAL revision that supplies the committed prefix. A writer may
    // finish while the requested page follows the old parent/receipt links.
    this.#db.exec("BEGIN");
    let keepRead = false;
    try {
      const current = this.getSession(prior.path_key);
      if (sameIndexedRevision(current, stat)) return this.view(current, snapshot.coldEntries, snapshot.trailingEntry);
      if (!sameCheckpoint(current, prior)) return null;
      keepRead = true;
      let released = false;
      return { ...view(this.view(current)), release: () => {
        if (released) return;
        released = true;
        if (this.#db.isTransaction) this.#db.exec("ROLLBACK");
      } };
    } finally {
      if (!keepRead && this.#db.isTransaction) this.#db.exec("ROLLBACK");
    }
  }

  invalidateSession(row) {
    this.#query("DELETE FROM sessions WHERE path_key=? AND generation=? AND updated_at=?").run(row.path_key, row.generation, row.updated_at);
  }

  ensureIndexed(fd, path, stat, identity, check, {
    captureTail = false, waitForWriter = true, deferColdWrite = false, onDurable, read = readBytes,
  } = {}) {
    if (this.#writeFailure) throw this.#writeFailure;
    const key = identity.pathKey;
    const stored = this.getSession(key);
    if (sameIndexedRevision(stored, stat)) {
      this.#writes?.delete(key);
      return this.view(stored);
    }
    const deferred = this.#writes?.get(key);
    const ready = deferred && sameCheckpoint(deferred.prior, stored) ? deferred : null;
    if (sameIndexedRevision(ready?.snapshot.row, stat)) return ready.view;
    // File scanning and payload parsing happen outside the WAL write lock.
    const prior = ready ? ready.snapshot.row : stored;
    const snapshot = scanSnapshot(fd, identity, stat, prior, id => ready ? ready.snapshot.pending.get(id) : this.#entry(key, id),
      check, captureTail, read);
    if (!sameOpenRevision(fd, path, stat)) return null;
    if (deferred) this.#writes.delete(key);
    const extendsDeferred = Boolean(ready && snapshot.append);
    if (extendsDeferred) {
      for (const [id, node] of snapshot.pending) ready.snapshot.pending.set(id, node);
      snapshot.pending = ready.snapshot.pending;
      snapshot.append = false;
    }
    if (extendsDeferred || deferColdWrite && !snapshot.append && !snapshot.row.unsupported && snapshot.pending.size > SYNC_COMMIT_ROWS) {
      const { row, pending, coldEntries, trailingEntry } = snapshot;
      const view = { ...withPendingEntries(row, pending), uncommitted: true };
      // Keep the metadata and offsets. The decoded tail belongs to this response.
      this.#writes.add(key, { path, stat, prior: stored, snapshot: { row, pending, append: false }, view, onDurable });
      return { ...view, coldEntries, trailingEntry };
    }
    return this.#commitSnapshot(fd, path, stat, stored, snapshot, check, waitForWriter, false).next().value;
  }

  *#persistDeferred(dbPath, { path, stat, prior, snapshot, onDurable }) {
    let fd;
    try { fd = openSync(path, "r"); }
    catch (error) {
      if (error.code === "ENOENT" || error.code === "ENOTDIR") return false;
      throw error;
    }
    try {
      if (!sameOpenRevision(fd, path, stat)) return false;
      // A page can use its read connection while this transaction yields.
      // WAL exposes the previous complete revision until the final commit.
      const writer = new SessionIndexDatabase(dbPath, true);
      try {
        const durable = yield* writer.#commitSnapshot(fd, path, stat, prior, snapshot, () => {}, false, true);
        if (durable) onDurable?.(dbPath);
        return Boolean(durable);
      } finally { writer.close(); }
    } finally { closeSync(fd); }
  }

  *#commitSnapshot(fd, path, stat, prior, snapshot, check, waitForWriter, deferred) {
    const key = snapshot.row.path_key;
    // The scan is already paid for. Serve it directly if a background
    // writer holds the WAL lock instead of reading the same file again.
    if (!waitForWriter && !deferred) this.#db.exec("PRAGMA busy_timeout=0");
    try { this.#db.exec("BEGIN IMMEDIATE"); }
    catch (error) {
      if (!waitForWriter && !deferred && databaseBusy(error)) return this.#serveBusySnapshot(snapshot, prior, stat);
      throw error;
    } finally { if (!waitForWriter && !deferred) this.#db.exec("PRAGMA busy_timeout=3000"); }
    try {
      const current = this.getSession(key);
      let row = snapshot.row;
      if (sameIndexedRevision(current, stat)) {
        row = current;
      } else if (!sameCheckpoint(current, prior) || !sameOpenRevision(fd, path, stat)) {
        return null;
      } else {
        if (!snapshot.append) this.#query("DELETE FROM sessions WHERE path_key=?").run(key);
        const update = SESSION_COLUMNS.slice(1).map(column => column + "=excluded." + column).join(",");
        const upsert = this.#query(insert("sessions", SESSION_COLUMNS) + " ON CONFLICT(path_key) DO UPDATE SET " + update);
        upsert.run(...SESSION_COLUMNS.map(column => row[column]));
        const nodes = snapshot.pending.values();
        let remaining = snapshot.pending.size;
        let sliceRows = 0;
        let sliceStarted = deferred ? performance.now() : 0;
        const parameters = [];
        const saveBatch = remaining >= INSERT_BATCH_ROWS
          ? this.#query(insert("session_entries", BOUND_ENTRY_COLUMNS, INSERT_BATCH_ROWS)) : null;
        while (remaining) {
          check();
          const rows = Math.min(remaining, INSERT_BATCH_ROWS);
          parameters.length = 0;
          for (let index = 0; index < rows; index++) {
            const node = nodes.next().value;
            parameters.push(key);
            for (const column of ENTRY_COLUMNS) parameters.push(node[column]);
          }
          const statement = rows === INSERT_BATCH_ROWS ? saveBatch : this.#query(insert("session_entries", BOUND_ENTRY_COLUMNS, rows));
          statement.run(...parameters);
          remaining -= rows;
          sliceRows += rows;
          if (deferred && remaining && (sliceRows >= WRITE_SLICE_ROWS || performance.now() - sliceStarted >= WRITE_SLICE_MS)) {
            yield;
            sliceRows = 0;
            sliceStarted = performance.now();
          }
        }
        if (!sameOpenRevision(fd, path, stat)) return null;
      }
      this.#db.exec("COMMIT");
      return this.view(row, snapshot.coldEntries, snapshot.trailingEntry);
    } finally { if (this.#db.isTransaction) this.#db.exec("ROLLBACK"); }
  }
}

function databaseError(error) {
  return typeof error?.code === "string" && (error.code.includes("SQLITE") || error.code === "ERR_UNKNOWN_BUILTIN_MODULE");
}

function databaseBusy(error) {
  return [5, 6].includes(error?.errcode & 255);
}

function corrupt(error) {
  // Node exposes the base and extended SQLite error codes on errcode.
  const code = error?.errcode & 255;
  return code === 11 || code === 26;
}

function databaseIdentity(path) {
  try {
    const stat = statSync(path, { bigint: true });
    return [stat.dev, stat.ino, stat.birthtimeNs].join(":");
  } catch { return null; }
}

function isolate(path, expected) {
  const lock = path + ".recover";
  let fd;
  try {
    try { fd = openSync(lock, "wx", 0o600); }
    catch (error) {
      if (error.code === "EEXIST" && Date.now() - statSync(lock).mtimeMs > 30_000) unlinkSync(lock);
      throw error;
    }
    if (databaseIdentity(path) !== expected) return;
    const suffix = ".corrupt." + Date.now() + "." + randomUUID();
    try { renameSync(path, path + suffix); }
    catch (error) { if (error.code === "ENOENT") return; throw error; }
    for (const sidecar of ["-wal", "-shm"]) {
      try { renameSync(path + sidecar, path + suffix + sidecar); }
      catch (error) { if (error.code !== "ENOENT") throw error; }
    }
  } finally {
    if (fd !== undefined) {
      closeSync(fd);
      try { unlinkSync(lock); } catch {}
    }
  }
}

export function closeSessionIndexes() {
  for (const connection of databases.values()) connection.db?.close();
  databases.clear();
}

export function checkpointSessionIndex(dbPath) {
  // A passive checkpoint copies committed pages on the background worker.
  // The interactive writer returns from COMMIT without doing that I/O.
  withSessionIndex({ dbPath }, db => db.checkpoint(), () => {});
}

export function withSessionIndex(config, operation, fallback) {
  if (!config?.dbPath || config.mode === "memory") return fallback();
  const path = config.dbPath;
  let connection = databases.get(path);
  if (connection?.retryAt > Date.now()) return fallback();
  if (connection?.db && databaseIdentity(path) !== connection.identity) {
    connection.db.close();
    connection.db = null;
  }
  if (!connection?.db) {
    connection = { db: null, retryAt: 0 };
    databases.set(path, connection);
    if (databases.size > MAX_OPEN_DATABASES) {
      const oldest = databases.keys().next().value;
      databases.get(oldest)?.db?.close();
      databases.delete(oldest);
    }
  }
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      if (!connection.db) {
        connection.identity = databaseIdentity(path);
        connection.db = new SessionIndexDatabase(path);
        connection.identity = databaseIdentity(path);
      }
    } catch (error) {
      if (attempt === 0 && corrupt(error)) {
        try { isolate(path, connection.identity); continue; } catch {}
      }
      break;
    }
    try {
      return operation(connection.db);
    } catch (error) {
      if (!databaseError(error)) throw error;
      if (databaseBusy(error)) return fallback();
      connection.db.close();
      connection.db = null;
      if (attempt === 0 && corrupt(error)) {
        try { isolate(path, connection.identity); continue; } catch {}
      }
      break;
    }
  }
  connection.retryAt = Date.now() + 5000;
  return fallback();
}
