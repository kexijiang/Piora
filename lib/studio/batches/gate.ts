import type { StudioDb } from "../database.ts";

/** All queue selection, including claims from competing desktop processes,
 * uses the same ordering rule. A user-held or failed item blocks newer
 * records in its own batch only. Never admit an orphaned batch row. */
export const dispatchable = `(json_type(runs.brief,'$.batch') IS NULL OR EXISTS (
  SELECT 1 FROM batch_members m JOIN batches b ON b.id=m.batch
  WHERE m.run=runs.id AND m.batch=json_extract(runs.brief,'$.batch.id')
  AND m.position=json_extract(runs.brief,'$.batch.position') AND m.position<=b.released
  AND NOT EXISTS (
    SELECT 1 FROM batch_members earlier JOIN runs prior ON earlier.run=prior.id
    WHERE earlier.batch=m.batch AND earlier.position<m.position
      AND prior.state NOT IN ('completed','cancelled')
  )))`;

export function canStart(db:StudioDb,key:string) {
  return !!db.prepare("SELECT 1 FROM runs WHERE id=? AND "+dispatchable).get(key);
}

// The current record can finish with the frozen version. Before an entirely
// new row starts, require the user to review an edited/archived destination.
export const lastStarted = `COALESCE((SELECT MAX(m.position) FROM batch_members m JOIN runs r ON r.id=m.run
  WHERE m.batch=batches.id AND json_array_length(r.data,'$.attempts')>0),0)`;

export function holdBatches(db:StudioDb,appId:string) {
  db.prepare("UPDATE batches SET released=min(released,"+lastStarted+"),revision=revision+1 " +
    "WHERE app=? AND EXISTS (SELECT 1 FROM batch_members m JOIN runs r ON m.run=r.id " +
    "WHERE m.batch=batches.id AND r.state NOT IN ('completed','cancelled'))").run(appId);
}
