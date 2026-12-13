import { read, all, type StudioDb } from "./database.ts";
import { scopeClause } from "./entry-scope.ts";
import { entryTotals } from "./entry-totals.ts";
import { measuresOf, readScope, type EntryScope } from "./insight-options.ts";
import { calendarFilter, type CalendarQuery } from "./entry-calendar.ts";
import { undoInfo } from "./changes.ts";
import { type Entry, type EntryPage, type StudioApp } from "./types.ts";
import { id, integer, option, requireThat, stamp, str } from "./validation.ts";

/** Read just the displayed apps' counts, times and change counters. The
 * latest timestamp alone can miss an undo or two edits in the same tick. */
export function entryActivity(db: StudioDb, ids: string[]) {
  requireThat(ids.length > 0 && ids.length <= 6,"Invalid app count");
  const stats = db.prepare("SELECT count(*) AS count,max(updated) AS updated FROM entries WHERE app=?");
  return Object.fromEntries(ids.map(key => [key, {...stats.get(id(key)),snapshot:entryRevision(db,key)}]));
}

export function entryRevision(db:StudioDb, appId:string) {
  return Number(db.prepare("SELECT revision FROM entry_sets WHERE app=?").get(appId)?.revision ?? 0);
}
export type EntryFilters = CalendarQuery & { scope?:EntryScope; group?:string; choice?:string; from?:number; until?:number; order?:string };
export function entryFilters(params:URLSearchParams) {
  return {
    filter:str(params.get("q"),250,false),
    options:{
      scope:readScope(params),
      from:params.has("from") ? Number(params.get("from")) : undefined,
      until:params.has("until") ? Number(params.get("until")) : undefined,
      order:option(params.get("order") ?? "updated",["old","new","updated","calendar"]),
      dateField:str(params.get("dateField"),40,false), month:str(params.get("month"),7,false), day:str(params.get("day"),10,false),
      group:str(params.get("group"),40,false), choice:str(params.get("choice"),120,false),
    },
  };
}

/** Aggregates always cover the full filtered set. An export fails closed if a writer touches it between pages. */
export function entryPage(db: StudioDb, appId: string, offset: number, filter = "", expected?: number,
  options:EntryFilters={}, wholeSheet=false): EntryPage {
  const app = read<StudioApp>(db, "apps", appId);
  const snapshot = entryRevision(db,appId);
  if (expected !== undefined) stamp(expected, snapshot);
  const category = app.spec.fields.find(f => f.kind === "choice" && (!options.group || f.name === options.group));
  if (options.group) requireThat(category, "Choose a category");
  const q = filter.trim();
  let where = "e.app=?" + (q ? " AND (instr(lower(json_extract(e.data,'$.note')),lower(?))>0 OR EXISTS " +
    "(SELECT 1 FROM json_each(e.data,'$.values') AS f WHERE instr(lower(f.value),lower(?))>0))" : "");
  let args:(string|number)[] = q ? [appId, q, q] : [appId];
  const calendarView = !!(options.dateField || options.month || options.day);
  const scope = options.scope && scopeClause(app,options.scope,calendarView);
  if (scope) {
    where+=" AND "+scope.where;
    args.push(...scope.args);
  }
  if (options.choice) {
    requireThat(category, "Choose a category");
    where += " AND EXISTS (SELECT 1 FROM json_each(e.data,'$.values') f WHERE f.key=? AND f.value=?)";
    args.push(category.name,options.choice);
  }
  if (options.from !== undefined) {
    where += " AND json_extract(e.data,'$.created')>=?";
    args.push(integer(options.from,0));
  }
  if (options.until !== undefined) {
    where += " AND json_extract(e.data,'$.created')<?";
    args.push(integer(options.until,0));
  }
  const calendar = calendarView ?
    calendarFilter(db,app,options,where,args,expected === undefined && !wholeSheet) : undefined;
  if (calendar) {
    where = calendar.where;
    args = calendar.args;
  }
  requireThat(calendar || options.order !== "calendar","agendaDate");
  let from = calendar?.from ?? scope?.from ?? "entries e";
  // A match on a JSON field can require scanning every candidate. Share
  // only matching rowids between paging, aggregate and export queries.
  // This temp table belongs to the current snapshot and contains no text.
  if (!calendar && (q || options.choice || options.scope?.dimension)) {
    db.exec("CREATE TEMP TABLE IF NOT EXISTS entry_matches(id INTEGER PRIMARY KEY); DELETE FROM temp.entry_matches");
    db.prepare("INSERT INTO temp.entry_matches SELECT e.rowid FROM "+from+" WHERE "+where).run(...args);
    from="temp.entry_matches m CROSS JOIN entries e ON e.rowid=m.id";
    where="1";
    args=[];
  }
  const order = options.order === "calendar" ? "d.day ASC,d.entry ASC" :
    options.order === "old" ? "json_extract(e.data,'$.created') ASC" :
    options.order === "new" ? "json_extract(e.data,'$.created') DESC" : "e.updated DESC";
  const count = Number(db.prepare("SELECT count(*) AS n FROM "+from+" WHERE " + where).get(...args)?.n);
  if (wholeSheet) {
    requireThat(count <= 20_000,"officeTooLarge",413);
    const size = db.prepare("SELECT total(length(cast(e.data AS blob))) AS bytes FROM "+from+" WHERE " + where).get(...args);
    requireThat(Number(size?.bytes) <= 12*1024*1024,"officeTooLarge",413);
  }
  // Removing an execution receipt must not edit the row, fire an entry trigger
  // or invalidate an undo. An older edit can also restore a now-orphaned id.
  const rows = all<Entry>(db, "SELECT CASE WHEN json_type(e.data,'$.runId')='text' AND NOT EXISTS" +
    " (SELECT 1 FROM runs r WHERE r.app=e.app AND r.id=json_extract(e.data,'$.runId'))" +
    " THEN json_remove(e.data,'$.runId') " +
    "WHEN json_type(e.data,'$.fromTable')='object' AND " +
    (expected !== undefined || wholeSheet ? "1" : "NOT EXISTS (SELECT 1 FROM runs r WHERE r.id=json_extract(e.data,'$.fromTable.runId'))") +
    " THEN json_remove(e.data,'$.fromTable') ELSE e.data END AS data FROM "+from+" WHERE " + where +
    " ORDER BY " + order + ",e.rowid ASC LIMIT ? OFFSET ?", ...args,
    wholeSheet ? count : 100, integer(offset, 0));
  const numbers = measuresOf(app.spec);
  const metrics = (numbers.length || category) && count && expected === undefined
    ? entryTotals(db,from,where,args,numbers,category?.name) : { totals:[],groups:[] };
  return { rows, count, snapshot, ...metrics, ...(calendar && {days:calendar.days}), ...(expected === undefined && !app.archived && {undo:undoInfo(db,appId)}) };
}
