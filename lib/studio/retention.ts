import { createHash } from "node:crypto";
import { all, read, type StudioDb } from "./database.ts";
import { terminal, type RemovalImpact, type Rule, type Run, type StudioApp } from "./types.ts";
import { id, requireThat, stamp } from "./validation.ts";

const hash = (key: string) => createHash("sha256").update(key).digest("hex");

/** Removing content must not make a delayed retry execute a second time. Keep
 * only the request id hash, plus the minimum needed for an active rule's quota. */
export function requireNewRequest(db: StudioDb, key: string) {
  requireThat(!db.prepare("SELECT 1 FROM removed_requests WHERE token=?").get(hash(key)), "requestRemoved", 409);
}

export function removeRun(db: StudioDb, key: string, revision: number) {
  const run = read<Run>(db,"runs",id(key));
  stamp(revision,run.revision);
  requireThat(terminal(run.state), "finishBeforeDeleting", 409);
  const row = db.prepare("SELECT request,rule FROM runs WHERE id=?").get(key)!;
  db.prepare("INSERT INTO removed_requests VALUES (?,?,?)")
    .run(hash(String(row.request)),row.rule,row.rule ? run.started : null);
  db.prepare("UPDATE usage_events SET run=NULL,step=NULL WHERE run=?").run(key);
  db.prepare("DELETE FROM runs WHERE id=?").run(key);
  return { ok:true };
}

function watching(db:StudioDb, appId:string) {
  return all<Rule>(db,"SELECT data FROM rules WHERE app<>? AND json_extract(data,'$.trigger.kind') IN ('entries','completed')" +
    " AND json_extract(data,'$.trigger.appId')=? ORDER BY id",appId,appId);
}
function archived(db: StudioDb, key: string) {
  const app = read<StudioApp>(db,"apps",id(key));
  requireThat(app.archived, "archiveBeforeDeleting", 409);
  return app;
}

export function removalImpact(db: StudioDb, key: string): RemovalImpact {
  const app = archived(db,key);
  const count = (table:string) => Number(db.prepare("SELECT count(*) AS n FROM "+table+" WHERE app=?").get(key)?.n);
  const affected = watching(db,key).map(r => [r.id,r.revision]);
  const own = db.prepare("SELECT id,json_extract(data,'$.revision') AS rev FROM rules WHERE app=? ORDER BY id").all(key);
  const snapshot = db.prepare("SELECT revision FROM entry_sets WHERE app=?").get(key)?.revision;
  const impact = {
    versions:count("versions"), entries:count("entries"), tasks:count("runs"), rules:own.length, watchers:affected.length,
    unfinished:Number(db.prepare("SELECT count(*) AS n FROM runs WHERE app=? AND state NOT IN ('completed','cancelled')").get(key)?.n),
  };
  const token = hash(JSON.stringify([key,app.revision,app.shareEpoch,snapshot,own,affected,impact]));
  return { ...impact,token };
}

/** The caller supplies the archived name and a fresh preview token. Scope is
 * confined to Studio. Chats, sources, external files and backups are separate. */
export function removeApp(db:StudioDb,key:string,title:string,token:string) {
  const app = archived(db,key);
  requireThat(app.spec.title === title,"nameMismatch",409);
  const impact = removalImpact(db,key);
  requireThat(!impact.unfinished,"finishBeforeDeleting",409);
  requireThat(impact.token === token,"removalChanged",409);
  for (const watcher of watching(db,key)) {
    const next = { ...watcher, enabled:false, next:undefined, revision:watcher.revision+1, issue:"watchedAppRemoved" };
    db.prepare("UPDATE rules SET data=?,active=0 WHERE id=?").run(JSON.stringify(next),watcher.id);
  }
  const retire = db.prepare("INSERT OR IGNORE INTO removed_requests(token) VALUES(?)");
  for (const table of ["runs","submissions"]) {
    for (const row of db.prepare("SELECT request FROM "+table+" WHERE app=?").iterate(key)) retire.run(hash(String(row.request)));
  }
  db.prepare("UPDATE usage_events SET app=NULL,run=NULL,step=NULL WHERE app=?").run(key);
  db.prepare("UPDATE removed_requests SET rule=NULL,started=NULL WHERE rule IN (SELECT id FROM rules WHERE app=?)").run(key);
  // The entries triggers touch entry_sets, which is deliberately cleared last.
  for (const table of ["submissions","entry_undo","entries","rules","runs","versions","entry_sets"]) {
    db.prepare("DELETE FROM "+table+" WHERE app=?").run(key);
  }
  db.prepare("DELETE FROM apps WHERE id=?").run(key);
  return { ok:true };
}
