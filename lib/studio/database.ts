import { chmodSync, mkdirSync, existsSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { getRuntimeAgentDataDirectory } from "../runtime-home.ts";
import { requireThat } from "./validation.ts";
import { batchSchema } from "./batches/schema.ts";
import { summary } from "./summary.ts";
import type { Run } from "./types.ts";

export type StudioDb = DatabaseSync;
export const databasePath = () => join(getRuntimeAgentDataDirectory(), "piora", "studio", "workspace.sqlite");

const schema = [
  "CREATE TABLE IF NOT EXISTS apps (id TEXT PRIMARY KEY, updated INTEGER NOT NULL, data TEXT NOT NULL)",
  "CREATE TABLE IF NOT EXISTS versions (app TEXT, version INTEGER, data TEXT NOT NULL, PRIMARY KEY(app, version))",
  "CREATE TABLE IF NOT EXISTS entries (id TEXT PRIMARY KEY, app TEXT NOT NULL, updated INTEGER NOT NULL, data TEXT NOT NULL)",
  "CREATE INDEX IF NOT EXISTS entry_list ON entries(app, updated DESC)",
  "CREATE TABLE IF NOT EXISTS runs (id TEXT PRIMARY KEY, app TEXT NOT NULL, request TEXT UNIQUE NOT NULL, fingerprint TEXT NOT NULL, rule TEXT, state TEXT NOT NULL, updated INTEGER NOT NULL, owner TEXT, lease INTEGER, data TEXT NOT NULL)",
  "CREATE INDEX IF NOT EXISTS run_list ON runs(updated DESC)",
  "CREATE INDEX IF NOT EXISTS active_runs ON runs(state, lease)",
  "CREATE INDEX IF NOT EXISTS rule_runs ON runs(rule, state)",
  "CREATE TABLE IF NOT EXISTS sources (id TEXT PRIMARY KEY, updated INTEGER NOT NULL, data TEXT NOT NULL, body TEXT NOT NULL)",
  "CREATE VIRTUAL TABLE IF NOT EXISTS passages USING fts5(source UNINDEXED, position UNINDEXED, body UNINDEXED, tokens)",
  "CREATE TABLE IF NOT EXISTS rules (id TEXT PRIMARY KEY, app TEXT NOT NULL, active INTEGER NOT NULL, data TEXT NOT NULL)",
  "PRAGMA user_version=1",
].join(";\n");

const currentSchema = 13;

// A date can be a historical field that becomes visible again when restoring
// an older app definition. Record literal civil dates, never expressions or
// the rest of the row. Calendar queries must still authorize the named field.
function calendarSchema(db: StudioDb) {
  db.exec("CREATE TABLE entry_days (entry TEXT REFERENCES entries(id) ON DELETE CASCADE," +
    " app TEXT NOT NULL, field TEXT NOT NULL, day TEXT NOT NULL, PRIMARY KEY(entry,field)) WITHOUT ROWID");
  db.exec("CREATE INDEX calendar_days ON entry_days(app,field,day,entry)");
  const isDate = "v.type='text' AND length(v.value)=10 AND v.value GLOB " +
    "'[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]' AND v.value >= '0001-01-01' AND date(v.value,'+0 days')=v.value";
  db.exec("INSERT INTO entry_days SELECT e.id,e.app,v.key,v.value FROM entries e,json_each(e.data,'$.values') v WHERE "+isDate);
  for (const action of ["INSERT","UPDATE"]) {
    db.exec("CREATE TRIGGER calendar_"+action+" AFTER "+action+" ON entries BEGIN " +
      (action === "UPDATE" ? "DELETE FROM entry_days WHERE entry=OLD.id; " : "") +
      "INSERT INTO entry_days SELECT NEW.id,NEW.app,v.key,v.value FROM json_each(NEW.data,'$.values') v WHERE "+isDate+"; END");
  }
}
function initialize(db: StudioDb, file: string) {
  const version = () => Number(db.prepare("PRAGMA user_version").get()?.user_version);
  if (version() === currentSchema) return;
  db.exec("BEGIN IMMEDIATE");
  // Another process may have initialized the workspace while we waited for the lock.
  const found = version();
  requireThat(found <= currentSchema, "This workspace was created by a newer Piora version.", 409);
  if (!found) {
    if (process.platform !== "win32") chmodSync(file, 0o600);
    db.exec(schema);
  }
  if (found < 2) {
    db.exec("ALTER TABLE runs ADD COLUMN brief TEXT; CREATE INDEX run_apps ON runs(app,updated DESC)");
    const insert = db.prepare("UPDATE runs SET brief=? WHERE id=?");
    const read = db.prepare("SELECT data FROM runs WHERE id=?");
    for (const { id } of db.prepare("SELECT id FROM runs").all()) {
      insert.run(JSON.stringify(summary(unpack<Run>(read.get(id)))),id);
    }
    db.exec("CREATE TABLE entry_sets (app TEXT PRIMARY KEY, revision INTEGER NOT NULL)");
    for (const action of ["INSERT", "UPDATE", "DELETE"]) {
      db.exec("CREATE TRIGGER entry_set_" + action + " AFTER " + action + " ON entries BEGIN INSERT INTO entry_sets VALUES(" +
        (action === "DELETE" ? "OLD" : "NEW") + ".app,1) ON CONFLICT(app) DO UPDATE SET revision=revision+1; END;");
    }
    db.exec("PRAGMA user_version=2");
  }
  if (found < 3) {
    // Mobile pages select only a bounded set of summaries, even if a project
    // has years of large command receipts across multiple app versions.
    db.exec("CREATE INDEX run_sharing ON runs(app,json_extract(data,'$.app.revision'),state,updated DESC,id DESC)");
    db.exec("PRAGMA user_version=3");
  }
  if (found < 4) {
    db.exec("CREATE TABLE entry_undo (app TEXT PRIMARY KEY, data TEXT NOT NULL)");
    db.exec("CREATE TABLE submissions (request TEXT PRIMARY KEY, fingerprint TEXT NOT NULL, app TEXT NOT NULL, item TEXT NOT NULL)");
    db.exec("CREATE INDEX app_submissions ON submissions(app)");
    db.exec("PRAGMA user_version=4");
  }
  if (found < 5) {
    db.exec("CREATE TABLE usage_events (id TEXT PRIMARY KEY, at INTEGER NOT NULL, kind TEXT NOT NULL, app TEXT, run TEXT, step INTEGER, model TEXT NOT NULL, tokens INTEGER, cost REAL)");
    db.exec("CREATE INDEX usage_time ON usage_events(at DESC); CREATE INDEX usage_app ON usage_events(app,at DESC)");
    // Earlier profiles only have a combined receipt for each completed step.
    // Retain its own timestamp so a later answer cannot move it into today.
    db.exec(`
      INSERT INTO usage_events
        SELECT 'legacy:'||r.id||':'||a.key, coalesce(a.value->>'ended',a.value->>'started',r.updated),
          CASE WHEN json_extract(r.data,'$.app.spec.steps['||(a.value->>'index')||'].kind')='agent' THEN 'agent' ELSE 'prompt' END,
          r.app, r.id, a.value->>'index', a.value->>'$.usage.model',
          nullif(a.value->>'$.usage.tokens',0), nullif(a.value->>'$.usage.cost',0)
        FROM runs r, json_each(r.data,'$.attempts') a
        WHERE json_type(a.value,'$.usage.model')='text'
    `);
    db.exec("PRAGMA user_version=5");
  }
  if (found < 6) {
    db.exec("CREATE TABLE removed_requests (token TEXT PRIMARY KEY, rule TEXT, started INTEGER)");
    db.exec("CREATE INDEX removed_daily ON removed_requests(rule,started)");
    db.exec("PRAGMA user_version=6");
  }
  if (found < 7) {
    db.exec("CREATE TABLE run_links (parent TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE, " +
      "child TEXT PRIMARY KEY REFERENCES runs(id) ON DELETE CASCADE, field TEXT NOT NULL, verbatim INTEGER NOT NULL)");
    db.exec("CREATE INDEX run_children ON run_links(parent)");
    db.exec("PRAGMA user_version=7");
  }
  if (found < 8) {
    db.exec("CREATE TABLE agenda_due (entry TEXT PRIMARY KEY REFERENCES entries(id) ON DELETE CASCADE," +
      " app TEXT NOT NULL REFERENCES apps(id) ON DELETE CASCADE, day TEXT NOT NULL)");
    db.exec("CREATE INDEX agenda_day ON agenda_due(day,entry); CREATE INDEX agenda_app ON agenda_due(app)");
    db.exec("PRAGMA user_version=8");
  }
  if (found < 9) {
    calendarSchema(db);
    db.exec("PRAGMA user_version=9");
  }
  if (found < 10) {
    // A queue item is a pair of foreign keys. Never copy unapproved results
    // into a rule. Removing a source receipt or grant also removes its place.
    db.exec("CREATE TABLE relay_queue (seq INTEGER PRIMARY KEY, rule TEXT NOT NULL REFERENCES rules(id) ON DELETE CASCADE, " +
      "run TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE, problem TEXT, UNIQUE(rule,run))");
    db.exec("CREATE INDEX relay_source ON relay_queue(run); CREATE INDEX relay_order ON relay_queue(rule,seq)");
    db.exec("CREATE TRIGGER relay_pause AFTER UPDATE OF active ON rules WHEN NEW.active=0 BEGIN DELETE FROM relay_queue WHERE rule=NEW.id; END");
    db.exec("PRAGMA user_version=10");
  }
  if (found < 11) {
    // The time zone is chosen at read time. Index the instant, including
    // older imported records whose creation and update dates differ.
    db.exec("CREATE INDEX entry_created ON entries(app,json_extract(data,'$.created')); PRAGMA user_version=11");
  }
  if (found < 12) {
    batchSchema(db);
    db.exec("PRAGMA user_version=12");
  }
  if (found < 13) {
    // FTS5 stores unindexed columns together with the full token list.
    // Resolve grants/delete by rowid without reading every passage. Do not
    // rebuild old text, change its offsets or copy the material itself.
    db.exec("CREATE TABLE IF NOT EXISTS passage_owners (chunk INTEGER PRIMARY KEY, material TEXT NOT NULL REFERENCES sources(id) ON DELETE CASCADE)");
    db.exec("CREATE INDEX IF NOT EXISTS by_material ON passage_owners(material)");
    db.exec("DELETE FROM passage_owners; INSERT INTO passage_owners SELECT rowid,source FROM passages");
    db.exec("CREATE INDEX IF NOT EXISTS source_recent ON sources(updated DESC,id); PRAGMA user_version=13");
  }
  db.exec("COMMIT");
}

/** Hold a connection only for one synchronous unit of work. No file or model await inside a transaction. */
export function transact<T>(work: (db: StudioDb) => T, write = false): T {
  return transactAt(databasePath(),work,write);
}
/** Also used on the private staging copy of an encrypted profile restore. */
export function transactAt<T>(file: string, work: (db: StudioDb) => T, write = false): T {
  if (!existsSync(file)) mkdirSync(join(file, ".."), { recursive: true, mode: 0o700 });
  // Loading via Node keeps the native module out of the browser and Next's static file tracer.
  const { DatabaseSync } = process.getBuiltinModule("node:sqlite") as typeof import("node:sqlite");
  const db = new DatabaseSync(file, { allowExtension: false });
  try {
    db.exec("PRAGMA busy_timeout = 1800; PRAGMA trusted_schema = OFF; PRAGMA foreign_keys = ON");
    initialize(db, file);
    // Use SQLite's read-only mapping for at most the first 64 MiB on local
    // storage. This is a per-connection hint. Do not map staging or write
    // transactions. Closing the connection releases its views.
    if (!write && !/^[\\/]{2}/.test(file)) db.exec("PRAGMA mmap_size=67108864");
    db.exec(write ? "BEGIN IMMEDIATE" : "BEGIN");
    const result = work(db);
    if (result instanceof Promise) throw new Error("Studio transactions must be synchronous");
    db.exec("COMMIT");
    return result;
  } finally {
    if (db.isTransaction) db.exec("ROLLBACK");
    db.close();
  }
}
export const write = <T>(work: (db: StudioDb) => T) => transact(work, true);
export function unpack<T>(row: { data?: unknown } | undefined): T {
  requireThat(row && typeof row.data === "string", "Item no longer exists", 404);
  return JSON.parse(row.data) as T;
}
export function read<T>(db: StudioDb, table: "apps" | "entries" | "runs" | "rules" | "sources", id: string) {
  return unpack<T>(db.prepare("SELECT data FROM " + table + " WHERE id=?").get(id));
}
export function all<T>(db: StudioDb, sql: string, ...values: (string | number)[]) {
  return db.prepare(sql).all(...values).map(row => unpack<T>(row));
}
