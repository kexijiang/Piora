import { createHash, randomUUID } from "node:crypto";
import { deleteEntry, editEntry, putEntry, upsertApp } from "./catalog.ts";
import { read, unpack, type StudioDb } from "./database.ts";
import { id, option, requireThat, stamp } from "./validation.ts";
import { civilDate } from "./calendar.ts";
import { requireNewRequest } from "./retention.ts";
import type { Entry, StudioApp, TableAction } from "./types.ts";

interface StoredChange extends TableAction {
  appRevision: number;
  before?: Entry;
  after: Pick<Entry,"id"|"revision">[];
}
type Payload = Record<string,unknown>;

/** A lost reply can be retried using the same key. Keep only the digest and
 * row reference, so abandoning a deleted item cannot recreate it silently. */
function once<T extends Entry | StudioApp>(db: StudioDb, table:"apps"|"entries", data:Payload, create:() => T): T {
  if (data.id || !data.requestKey) return create();
  const key = table + ":" + id(data.requestKey);
  const fingerprint = createHash("sha256").update(JSON.stringify(data)).digest("hex");
  const previous = db.prepare("SELECT fingerprint,item FROM submissions WHERE request=?").get(key);
  if (previous) {
    requireThat(previous.fingerprint === fingerprint, "This action was already submitted with different inputs", 409);
    return read<T>(db,table,String(previous.item));
  }
  const row = create();
  db.prepare("INSERT INTO submissions VALUES(?,?,?,?)").run(key,fingerprint,"appId" in row ? row.appId : row.id,row.id);
  return row;
}

export function saveApp(db: StudioDb, data: Payload) {
  if (!data.id && data.requestKey) requireNewRequest(db,"apps:" + id(data.requestKey));
  return once(db,"apps",data,() => upsertApp(db,data));
}

export function editableApp(db: StudioDb,data:Payload) {
  const app = read<StudioApp>(db,"apps",id(data.appId));
  requireThat(!app.archived, "Restore the application first", 409);
  stamp(data.appRevision,app.revision);
  return app;
}
export function rememberChange(db: StudioDb, app: StudioApp, type: TableAction["type"], rows: Entry[], before?: Entry) {
  const saved: StoredChange = {
    key:randomUUID(), type, at:Date.now(), count:rows.length || 1, appRevision:app.revision, before,
    after:rows.map(({id,revision}) => ({id,revision})),
  };
  db.prepare("INSERT INTO entry_undo VALUES(?,?) ON CONFLICT(app) DO UPDATE SET data=excluded.data").run(app.id,JSON.stringify(saved));
}
function lastChange(db: StudioDb,appId:string) {
  const row = db.prepare("SELECT data FROM entry_undo WHERE app=?").get(appId);
  return row && unpack<StoredChange>(row);
}
export function undoInfo(db: StudioDb, appId: string): TableAction | undefined {
  const saved = lastChange(db,appId);
  if (!saved) return;
  const {key,type,count,at} = saved;
  return {key,type,count,at};
}
export function changeEntry(db: StudioDb, action: "entry.save" | "entry.delete" | "entry.move" | "entry.reschedule", data:Payload, origin?: "phone") {
  if (action === "entry.save" && !data.id && data.requestKey) requireNewRequest(db,"entries:" + id(data.requestKey));
  const app = editableApp(db,data);
  const before = data.id ? read<Entry>(db,"entries",id(data.id)) : undefined;
  if (action === "entry.delete") {
    deleteEntry(db,data);
    rememberChange(db,app,"delete",[],before);
    return {ok:true};
  }
  if (action === "entry.move" || action === "entry.reschedule") {
    requireThat(before && before.appId === app.id,"Wrong application");
    stamp(data.revision,before.revision);
    const field = app.spec.fields.find(f => f.name === data.field);
    requireThat(field,"Unknown column");
    let value: string;
    if (action === "entry.reschedule") {
      requireThat(field.kind === "date" && typeof data.value === "string" && civilDate(data.value),"agendaDate");
      value = data.value;
    } else {
      requireThat(field.kind === "choice" && field.choices,"Choose a category");
      value = option(data.value,field.required ? field.choices : ["",...field.choices]);
    }
    if ((before.values[field.name] ?? "") === value) return before;
    // Move changes one field only, even for rows from an earlier app version.
    const row = putEntry(db,{...before,updated:Date.now(),revision:before.revision+1,
      ...(before.fromTable ? {fromTable:{...before.fromTable,edited:true as const}} : {}),
      values:{...before.values,[field.name]:value}},app);
    rememberChange(db,app,origin === "phone" ? "phone" : "move",[row],before);
    return row;
  }
  return once(db,"entries",data,() => {
    const row = editEntry(db,data);
    rememberChange(db,app,before ? "edit" : "create",[row],before);
    return row;
  });
}

/** Undo the last manual table operation only. Automation appends are
 * independent. They never get removed by a batch rollback. */
export function undoChange(db: StudioDb,data: Payload,discard=false) {
  const app = editableApp(db,data);
  const saved = lastChange(db,app.id);
  requireThat(saved && saved.key === data.key && saved.appRevision === app.revision,"Changed elsewhere. Refresh and try again.",409);
  if (!discard) {
    const remove = db.prepare("DELETE FROM entries WHERE app=? AND id=? AND json_extract(data,'$.revision')=?");
    for (const ref of saved.after) {
      requireThat(remove.run(app.id,ref.id,ref.revision).changes === 1,"Changed elsewhere. Refresh and try again.",409);
    }
    if (saved.before) {
      const row = saved.before;
      requireThat(row.appId === app.id && !db.prepare("SELECT 1 FROM entries WHERE id=?").get(row.id),
        "Changed elsewhere. Refresh and try again.",409);
      putEntry(db,{...row,revision:Math.max(saved.after[0]?.revision ?? 0,row.revision)+1,updated:Date.now()},app);
    }
  }
  db.prepare("DELETE FROM entry_undo WHERE app=?").run(app.id);
  return {ok:true};
}
