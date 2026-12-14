import { read, unpack, type StudioDb } from "../database.ts";
import type { Entry, StudioApp } from "../types.ts";
import { id, requireThat } from "../validation.ts";
import type { EntryDetail } from "./contracts.ts";

/** A direct link addresses a particular row, never the first row of a
 * matching table. History links are a projection and must not edit data. */
export function entryDetail(db:StudioDb,key:string,appId:string,from?:string):EntryDetail {
  const app=read<StudioApp>(db,"apps",id(appId));
  const item=db.prepare("SELECT data FROM entries WHERE id=? AND app=?").get(id(key),app.id);
  requireThat(item,"findEntryMissing",404);
  const row=unpack<Entry>(item);
  requireThat(row.appId===app.id && (!from || row.runId===id(from)),"findEntryMissing",404);
  const detail:EntryDetail={row,version:app.revision};
  if (row.runId && !db.prepare("SELECT 1 FROM runs WHERE id=? AND app=?").get(row.runId,app.id)) {
    delete row.runId;
    detail.missingRun=true;
  }
  if (row.fromTable && !db.prepare("SELECT 1 FROM runs WHERE id=?").get(row.fromTable.runId)) {
    delete row.fromTable;
    detail.missingRun=true;
  }
  return detail;
}
