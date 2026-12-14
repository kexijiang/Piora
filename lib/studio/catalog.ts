import { holdBatches } from "./batches/gate.ts";
import { randomUUID } from "node:crypto";
import { all, read, type StudioDb } from "./database.ts";
import { agendaWriter, matchingAgenda, rebuildAgenda } from "./agenda.ts";
import { supportsInsight } from "./insight-options.ts";
import { calculatedValues,valuesAtRecord } from "./template.ts";
import { relevantRoles } from "./roles.ts";
import { id, integer, object, parseBinding, parseInputs, parseSpec, requireThat, stamp, str } from "./validation.ts";
import type { AppVersion, Entry, Rule, Run, StudioApp } from "./types.ts";

export function appVersion(app: StudioApp): AppVersion {
  const { id, spec, binding, revision, updated } = app;
  return { id, spec, binding, revision, updated };
}
function putApp(db: StudioDb, app: StudioApp) {
  db.prepare("INSERT INTO apps VALUES (?,?,?) ON CONFLICT(id) DO UPDATE SET updated=excluded.updated,data=excluded.data")
    .run(app.id, app.updated, JSON.stringify(app));
  return app;
}
function pauseRules(db: StudioDb, appId: string) {
  holdBatches(db,appId);
  for (const rule of all<Rule>(db, "SELECT data FROM rules WHERE active=1 AND " +
    "(app=? OR (json_extract(data,'$.trigger.kind')='completed' AND json_extract(data,'$.trigger.appId')=?))",appId,appId)) {
    const next = { ...rule, revision: rule.revision + 1, enabled: false, issue: rule.appId === appId ? "appChanged" : "relaySourceChanged" };
    db.prepare("UPDATE rules SET active=0, data=? WHERE id=?").run(JSON.stringify(next), rule.id);
  }
}
export function upsertApp(db: StudioDb, value: unknown): StudioApp {
  const data = object(value);
  const prior = data.id ? read<StudioApp>(db, "apps", id(data.id)) : null;
  if (prior) {
    stamp(data.revision, prior.revision);
    requireThat(!prior.archived, "Restore this application before editing", 409);
  }
  const spec = parseSpec(data.spec);
  const binding = relevantRoles(spec,parseBinding(data.binding,spec));
  for (const key of binding.sources) read(db, "sources", key);
  const app: StudioApp = {
    id: prior?.id ?? randomUUID(), revision: (prior?.revision ?? 0) + 1,
    spec, binding, pinned: prior?.pinned ?? false, archived: false, updated: Date.now(),
  };
  if (prior) {
    if (prior.restoredAt) app.restoredAt = prior.restoredAt;
    if (prior.insightRevision) app.insightRevision = prior.insightRevision;
    if (prior.insight) {
      if (supportsInsight(spec,prior.insight)) app.insight = prior.insight;
      else app.insightRevision = (prior.insightRevision ?? 0) + 1;
    }
    if (prior.agendaRevision) app.agendaRevision = prior.agendaRevision;
    if (prior.agenda) {
      if (matchingAgenda(spec,prior.agenda)) app.agenda = prior.agenda;
      else {
        app.agendaRevision = (prior.agendaRevision ?? 0) + 1;
        rebuildAgenda(db,app);
      }
    }
    pauseRules(db, prior.id);
    db.prepare("DELETE FROM entry_undo WHERE app=?").run(prior.id);
  }
  db.prepare("INSERT INTO versions VALUES (?,?,?)").run(app.id, app.revision, JSON.stringify(appVersion(app)));
  return putApp(db, app);
}
export function versions(db: StudioDb, appId: string, before?: number) {
  return all<AppVersion>(db, "SELECT data FROM versions WHERE app=? AND version<? ORDER BY version DESC LIMIT 20",
    id(appId), before ? integer(before) : Number.MAX_SAFE_INTEGER);
}
export function setFlag(db: StudioDb, value: unknown) {
  const data = object(value), app = read<StudioApp>(db, "apps", id(data.id));
  stamp(data.revision, app.revision);
  requireThat(typeof data.value === "boolean" && (data.flag === "pinned" || data.flag === "archived"), "Invalid flag");
  if (data.flag === "archived" && data.value && !app.archived) app.shareEpoch = (app.shareEpoch ?? 0) + 1;
  const archiveChanged = data.flag === "archived" && app.archived !== data.value;
  app[data.flag] = data.value;
  if (archiveChanged && app.agenda) rebuildAgenda(db,app);
  if (app.archived) pauseRules(db, app.id);
  return putApp(db, app);
}
export function appList(db: StudioDb) {
  return all<StudioApp>(db, "SELECT data FROM apps ORDER BY updated DESC, id ASC")
    .sort((a,b) => Number(b.pinned) - Number(a.pinned));
}

export function entries(db: StudioDb, appId: string, limit = 100, offset = 0) {
  return all<Entry>(db, "SELECT data FROM entries WHERE app=? ORDER BY updated DESC, rowid ASC LIMIT ? OFFSET ?",
    id(appId), integer(limit, 1, 5000), integer(offset, 0));
}
/** Prepare the insert and any agenda projection once per batch. A writer
 * belongs to this synchronous transaction, not a global connection. */
export function entryWriter(db: StudioDb, app: StudioApp) {
  const put = db.prepare("INSERT INTO entries VALUES (?,?,?,?) " +
    "ON CONFLICT(id) DO UPDATE SET updated=excluded.updated,data=excluded.data WHERE app=excluded.app");
  const project = agendaWriter(db,app);
  return (row:Entry) => {
    requireThat(row.appId===app.id,"Wrong application");
    const result = put.run(row.id,row.appId,row.updated,JSON.stringify(row));
    requireThat(result.changes===1,"Wrong application");
    project?.(row);
    return row;
  };
}

export function putEntry(db: StudioDb, row: Entry, current?: StudioApp) {
  // Older active tasks still use the live application's home preferences.
  return entryWriter(db,current ?? read<StudioApp>(db,"apps",row.appId))(row);
}
/** Called inside the same transaction as the successful step checkpoint. */
export function recordStep(db: StudioDb, run: Run, note: string, now: number): Entry {
  return putEntry(db, {
    id: randomUUID(), appId: run.app.id, runId: run.id, revision: 1, created: now, updated: now,
    values: valuesAtRecord(run.app.spec,run.inputs,run.cursor), note: str(note, 24000, false),
  });
}
export function editEntry(db: StudioDb, value: unknown) {
  const data = object(value), app = read<StudioApp>(db, "apps", id(data.appId));
  stamp(data.appRevision, app.revision);
  requireThat(!app.archived, "Restore the application first", 409);
  const prior = data.id ? read<Entry>(db, "entries", id(data.id)) : undefined;
  if (prior) {
    requireThat(prior.appId === app.id, "Wrong application");
    stamp(data.revision, prior.revision);
  }
  const now = Date.now();
  const values = parseInputs(app.spec.fields, data.values);
  return putEntry(db, {
    id: prior?.id ?? randomUUID(), appId: app.id, revision: (prior?.revision ?? 0) + 1,
    created: prior?.created ?? now, updated: now, runId: prior?.runId,
    ...(prior?.fromTable ? {fromTable:{...prior.fromTable,edited:true as const}} : {}),
    // Preserve historical columns across schema edits.
    values: { ...prior?.values, ...values, ...calculatedValues(app.spec,values) }, note: str(data.note, 24000, false),
  },app);
}
export function deleteEntry(db: StudioDb, value: unknown) {
  const data = object(value), row = read<Entry>(db, "entries", id(data.id));
  requireThat(row.appId === data.appId, "Wrong application");
  const app = read<StudioApp>(db, "apps", row.appId);
  requireThat(!app.archived, "Restore the application first", 409);
  stamp(data.revision, row.revision);
  db.prepare("DELETE FROM entries WHERE id=?").run(row.id);
}
