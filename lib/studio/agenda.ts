import type { Agenda, AgendaPage, AgendaPeriod, Blueprint, Entry, StudioApp } from "./types.ts";
import { calendarTitle, calendarTitles, civilDate, shiftDay } from "./calendar.ts";
import { read, unpack, type StudioDb } from "./database.ts";
import { localDate } from "./template.ts";
import { id, integer, object, option, requireThat, stamp, str } from "./validation.ts";

export function matchingAgenda(spec: Blueprint, value: Agenda) {
  if (!spec.fields.some(f => f.kind === "date" && f.name === value.date)) return false;
  if (value.title && !calendarTitles(spec).some(f => f.name === value.title)) return false;
  if (!value.status) return !value.done;
  const field = spec.fields.find(f => f.kind === "choice" && f.name === value.status);
  return !!value.done && !!field?.choices?.includes(value.done);
}

function settings(app: StudioApp, raw: unknown) {
  const data = object(raw);
  const result: Agenda = {
    date: str(data.date,40), title: str(data.title,40,false) || undefined,
    status: str(data.status,40,false) || undefined, done: str(data.done,120,false) || undefined,
  };
  requireThat(matchingAgenda(app.spec,result), "agendaFields");
  return result;
}

/** Project only due dates and keys. The title and status are read from the
 * live record for the visible page. Notes are never part of a home response. */
function activeDate(agenda: Agenda, row: Entry) {
  const day = row.values[agenda.date];
  if (!day || !civilDate(day) || (agenda.status && row.values[agenda.status] === agenda.done)) return;
  return day;
}

export function agendaWriter(db: StudioDb, app: StudioApp) {
  const { agenda } = app;
  if (!agenda || app.archived) return;
  const remove = db.prepare("DELETE FROM agenda_due WHERE entry=?");
  const add = db.prepare("INSERT INTO agenda_due(entry,app,day) VALUES(?,?,?) ON CONFLICT(entry) DO UPDATE SET day=excluded.day");
  return (row: Entry) => {
    const day = activeDate(agenda,row);
    if (day) add.run(row.id,app.id,day);
    else remove.run(row.id);
  };
}

export function rebuildAgenda(db: StudioDb, app: StudioApp) {
  db.prepare("DELETE FROM agenda_due WHERE app=?").run(app.id);
  if (!app.agenda || app.archived) return;
  const { date, status, done } = app.agenda;
  db.prepare("INSERT INTO agenda_due(entry,app,day) SELECT d.entry,d.app,d.day FROM entry_days d " +
    "WHERE d.app=? AND d.field=?" + (status && done ?
      " AND NOT EXISTS (SELECT 1 FROM entries e,json_each(e.data,'$.values') v WHERE e.id=d.entry AND v.key=? AND v.value=?)" : ""))
    .run(app.id,date,...(status && done ? [status,done] : []));
}

/** Preferences stay local to the application. They have a separate revision
 * so changing the home view cannot publish an app version or pause a rule. */
export function setAgenda(db: StudioDb, value: unknown) {
  const data = object(value);
  const app = read<StudioApp>(db,"apps",id(data.appId));
  stamp(data.appRevision,app.revision);
  requireThat(!app.archived,"Restore the application first",409);
  const prior = app.agendaRevision ?? 0;
  stamp(integer(data.revision,0),prior);
  app.agenda = data.agenda === null ? undefined : settings(app,data.agenda);
  app.agendaRevision = prior + 1;
  db.prepare("UPDATE apps SET data=? WHERE id=?").run(JSON.stringify(app),app.id);
  rebuildAgenda(db,app);
  return app;
}

export function agendaPage(db: StudioDb, now: number, period?: string, offset = 0, scope?: string[]): AgendaPage {
  // Apply the optional app filter to counts and pagination as well as rows.
  // An empty selection must never turn into a global view.
  requireThat(!scope || (scope.length > 0 && scope.length <= 8),"Select one to eight applications");
  const within = scope ? " AND d.app IN (" + scope.map(()=>"?").join(",") + ")" : "";
  const ids = scope ?? [];
  const today = localDate(now);
  const last = shiftDay(today,7);
  const ranges = {
    late:{clause:"day < ?", args:[today]},
    today:{clause:"day = ?", args:[today]},
    week:{clause:"day > ? AND day <= ?", args:[today,last]},
  };
  const count = (key: AgendaPeriod) => Number(db.prepare("SELECT count(*) AS n FROM agenda_due d WHERE " +
    ranges[key].clause + within).get(...ranges[key].args,...ids)?.n ?? 0);
  const counts = { late:count("late"), today:count("today"), week:count("week") };
  const active = period ? option(period,["late","today","week"] as const) : counts.today ? "today" : counts.late ? "late" : counts.week ? "week" : "today";
  const {clause,args} = ranges[active];
  const limit = 6;
  const index = Math.min(integer(offset,0), Math.max(0,Math.ceil(counts[active]/limit)-1)*limit);
  const apps = new Map<string,StudioApp>();
  const rows = db.prepare("SELECT d.day,e.data FROM agenda_due d JOIN entries e ON d.entry=e.id AND d.app=e.app WHERE " +
    clause + within + " ORDER BY d.day,d.entry LIMIT ? OFFSET ?").all(...args,...ids,limit,index).map(item => {
    const row = unpack<Entry>(item);
    if (!apps.has(row.appId)) apps.set(row.appId,read<StudioApp>(db,"apps",row.appId));
    const app = apps.get(row.appId)!;
    requireThat(!app.archived && app.agenda && activeDate(app.agenda,row) === item.day,"agendaFields",409);
    return {
      appId:app.id, id:row.id, day:String(item.day), title:calendarTitle(row,app.agenda.title),
      appRevision:app.revision, agendaRevision:app.agendaRevision!,entryRevision:row.revision,
      ...(app.agenda.title && (row.values[app.agenda.title] ?? "").replace(/\s+/g," ").trim().length>140 && {clipped:true}),
      status:app.agenda.status ? row.values[app.agenda.status] : undefined,
    };
  });
  return {today,counts,active,rows,offset:index,limit};
}

export function agendaDetail(db: StudioDb, key: string, appId: string, revision: number, version: number) {
  const app = read<StudioApp>(db,"apps",appId);
  stamp(version,app.revision);
  stamp(revision,app.agendaRevision ?? 0);
  requireThat(!app.archived && app.agenda && db.prepare("SELECT 1 FROM agenda_due WHERE entry=? AND app=?").get(key,appId),
    "agendaChanged",409);
  const row = read<Entry>(db,"entries",key);
  requireThat(row.appId === appId && activeDate(app.agenda,row),"agendaChanged",409);
  if (row.runId && !db.prepare("SELECT 1 FROM runs WHERE app=? AND id=?").get(appId,row.runId)) delete row.runId;
  return row;
}
