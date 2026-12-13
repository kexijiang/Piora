import type { StudioDb } from "../database.ts";

/** A member owns no duplicate inputs or outputs. Deleting a task removes
 * its membership. Deleting its source record only severs the back link. */
export function batchSchema(db:StudioDb) {
  db.exec(`
    CREATE TABLE batches (
      id TEXT PRIMARY KEY,
      app TEXT NOT NULL REFERENCES apps(id) ON DELETE CASCADE,
      source TEXT REFERENCES apps(id) ON DELETE SET NULL,
      sourceVersion INTEGER NOT NULL, appVersion INTEGER NOT NULL,
      size INTEGER NOT NULL, created INTEGER NOT NULL, revision INTEGER NOT NULL,
      released INTEGER NOT NULL CHECK(released BETWEEN 0 AND size)
    );
    CREATE INDEX batch_recent ON batches(created DESC,id);
    CREATE INDEX batch_app ON batches(app,created DESC);
    CREATE INDEX batch_source ON batches(source);
    CREATE TABLE batch_members (
      run TEXT PRIMARY KEY REFERENCES runs(id) ON DELETE CASCADE,
      batch TEXT NOT NULL REFERENCES batches(id) ON DELETE CASCADE,
      position INTEGER NOT NULL, entry TEXT REFERENCES entries(id) ON DELETE SET NULL,
      entryRevision INTEGER NOT NULL, UNIQUE(batch,position)
    );
    CREATE INDEX batch_entry ON batch_members(entry);
    CREATE TRIGGER batch_removed AFTER DELETE ON batch_members BEGIN
      UPDATE batches SET revision=revision+1 WHERE id=OLD.batch;
      DELETE FROM batches WHERE id=OLD.batch AND NOT EXISTS(SELECT 1 FROM batch_members WHERE batch=OLD.batch);
    END;
    CREATE TRIGGER batch_changed AFTER UPDATE OF state ON runs
      WHEN OLD.state<>NEW.state AND json_type(NEW.brief,'$.batch')='object' BEGIN
        UPDATE batches SET revision=revision+1 WHERE id=(SELECT batch FROM batch_members WHERE run=NEW.id);
      END;
  `);
}
