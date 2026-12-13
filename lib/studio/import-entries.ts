import { createHash, randomUUID } from "node:crypto";
import { entryWriter } from "./catalog.ts";
import { editableApp, rememberChange } from "./changes.ts";
import { read, unpack, type StudioDb } from "./database.ts";
import { entryRevision } from "./entries.ts";
import { calculatedValues } from "./template.ts";
import type { Blueprint, Entry, ImportPreview, IncomingEntry, StudioApp } from "./types.ts";
import { integer, object, parseInputs, requireThat, stamp, str, StudioError } from "./validation.ts";

/** Import data, never permissions or task provenance. Resolve duplicates from
 * current form values and notes. The same transaction verifies and writes all rows. */
export function importEntries(db:StudioDb, data:Record<string,unknown>, commit:boolean): ImportPreview {
  const app = editableApp(db,data);
  const snapshot = entryRevision(db,app.id);
  if (commit) stamp(data.snapshot,snapshot);
  const preview = prepareEntries(app.spec,data,{db,id:app.id});
  if (commit) {
    const inserted = insertEntries(db,app.id,preview);
    rememberChange(db,app,"import",inserted);
  }
  return { ...preview.result,snapshot };
}

export function prepareEntries(spec:Blueprint,data:Record<string,unknown>,target?:{db:StudioDb;id:string}) {
  const rows = data.rows;
  requireThat(Array.isArray(rows) && rows.length > 0 && rows.length <= 2000, "Select between 1 and 2,000 entries");
  const seen = new Set<string>();
  const digest = (row: IncomingEntry) => createHash("sha256").update(JSON.stringify([
    ...spec.fields.map(f => row.values[f.name] ?? ""), row.note ?? "",
  ])).digest("hex");
  const skip = data.includeDuplicates !== true;
  if (skip && target) {
    for (const row of target.db.prepare("SELECT data FROM entries WHERE app=?").iterate(target.id)) {
      seen.add(digest(unpack<Entry>(row)));
    }
  }
  const errors:ImportPreview["errors"] = [];
  let invalid = 0, duplicates = 0, size = 0;
  const ready:IncomingEntry[] = [];
  for (const [i,value] of rows.entries()) {
    try {
      const raw = object(value);
      const inputs = parseInputs(spec.fields,raw.values);
      const note = str(raw.note,24000,false);
      const created = raw.created == null ? undefined : integer(raw.created,0,8_640_000_000_000_000);
      const entry = {values:{...inputs,...calculatedValues(spec,inputs)},note,created};
      if (skip) {
        const hash = digest(entry);
        if (seen.has(hash)) { duplicates++; continue; }
        seen.add(hash);
      }
      size += JSON.stringify(entry).length;
      ready.push(entry);
    } catch (error) {
      if (!(error instanceof StudioError)) throw error;
      invalid++;
      if (errors.length < 10) errors.push({row:i+1,message:error.message});
    }
    // Prevent optional field defaults from multiplying a tiny upload into a large batch.
    requireThat(size <= 4_000_000,"Import data is too large");
  }
  return {ready,result:{snapshot:0,count:ready.length,duplicates,invalid,errors,sample:ready.slice(0,4)}};
}

export function insertEntries(db:StudioDb,appId:string,{ready,result}:ReturnType<typeof prepareEntries>) {
  requireThat(!result.invalid,"Fix invalid entries before importing");
  requireThat(ready.length,"No new entries");
  const now = Date.now();
  const put = entryWriter(db,read<StudioApp>(db,"apps",appId));
  return ready.map(row => put({
    id:randomUUID(),appId,revision:1,created:row.created ?? now,updated:now,values:row.values,note:row.note ?? "",
  }));
}
