import { read, all, type StudioDb } from "./database.ts";
import { undoInfo } from "./changes.ts";
import { type Entry, type EntryPage, type StudioApp } from "./types.ts";
import { integer, option, requireThat, stamp, str } from "./validation.ts";

export function entryRevision(db:StudioDb, appId:string) {
  return Number(db.prepare("SELECT revision FROM entry_sets WHERE app=?").get(appId)?.revision ?? 0);
}
export type EntryFilters = { group?:string; choice?:string; from?:number; until?:number; order?:string };
export function entryFilters(params:URLSearchParams) {
  return {
    filter:str(params.get("q"),250,false),
    options:{
      from:params.has("from") ? Number(params.get("from")) : undefined,
      until:params.has("until") ? Number(params.get("until")) : undefined,
      order:option(params.get("order") ?? "updated",["old","new","updated"]),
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
  const args:(string|number)[] = q ? [appId, q, q] : [appId];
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
  const order = options.order === "old" ? "json_extract(e.data,'$.created') ASC" :
    options.order === "new" ? "json_extract(e.data,'$.created') DESC" : "e.updated DESC";
  const count = Number(db.prepare("SELECT count(*) AS n FROM entries e WHERE " + where).get(...args)?.n);
  if (wholeSheet) {
    requireThat(count <= 20_000,"officeTooLarge",413);
    const size = db.prepare("SELECT total(length(cast(data AS blob))) AS bytes FROM entries e WHERE " + where).get(...args);
    requireThat(Number(size?.bytes) <= 12*1024*1024,"officeTooLarge",413);
  }
  // Removing an execution receipt must not edit the row, fire an entry trigger
  // or invalidate an undo. An older edit can also restore a now-orphaned id.
  const rows = all<Entry>(db, "SELECT CASE WHEN json_type(e.data,'$.runId')='text' AND NOT EXISTS" +
    " (SELECT 1 FROM runs r WHERE r.app=e.app AND r.id=json_extract(e.data,'$.runId'))" +
    " THEN json_remove(e.data,'$.runId') ELSE e.data END AS data FROM entries e WHERE " + where +
    " ORDER BY " + order + ",e.id ASC LIMIT ? OFFSET ?", ...args, wholeSheet ? count : 100, integer(offset, 0));
  const numbers = [...app.spec.fields.filter(f => f.kind === "number" && f.total !== false).map(f => f.name),
    ...app.spec.steps.flatMap(step => step.column ? [step.column] : [])];
  const totals = numbers.length && count && expected === undefined
    ? db.prepare("SELECT v.key AS name, total(v.value) AS amount, count(*) AS n FROM entries e, json_each(e.data,'$.values') v WHERE " +
      where + " AND v.value<>'' AND v.key IN (" + numbers.map(() => "?").join(",") + ") GROUP BY v.key")
      .all(...args,...numbers).map(t => ({ name: String(t.name), count: Number(t.n), sum: Number(Number(t.amount).toPrecision(14)) }))
      .filter(t => Number.isFinite(t.sum)).sort((a,b) => numbers.indexOf(a.name) - numbers.indexOf(b.name))
    : [];
  const groups = category && count && expected === undefined
    ? db.prepare("SELECT v.value AS label,count(*) AS n FROM entries e,json_each(e.data,'$.values') v WHERE " +
      where + " AND v.key=? AND v.value<>'' GROUP BY v.value ORDER BY n DESC,v.value LIMIT 40")
      .all(...args,category.name).map(group => ({ label: String(group.label), count: Number(group.n) }))
    : [];
  return { rows, count, snapshot, totals, groups, ...(expected === undefined && !app.archived && {undo:undoInfo(db,appId)}) };
}
