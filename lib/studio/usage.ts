import { randomUUID } from "node:crypto";
import type { SQLOutputValue } from "node:sqlite";
import { write, type StudioDb } from "./database.ts";
import { localDate } from "./template.ts";
import type { Run, Usage, UsageKind, UsageReport, UsageTotals } from "./types.ts";

export type Purpose = {kind:"design" | "research"} | {kind:"extract";appId:string} |
  {kind:"prompt" | "agent";run:Run;ordinal?:number};

/** A compact receipt for a model response. No prompts, document names, tool
 * output, credentials or conversation content are stored in this ledger. */
export function recordUsage(db:StudioDb, purpose:Purpose, usage:Usage, at=Date.now()) {
  const run = "run" in purpose ? purpose.run : undefined;
  const id = run ? [run.id,run.attempts.length,"ordinal" in purpose ? purpose.ordinal ?? 0 : 0].join(":") : randomUUID();
  // A cancelled provider can still return usage after the receipt or the entire
  // app was removed. Count the response without recreating a stale navigation link.
  const link = purpose.kind==="extract" ? db.prepare("SELECT id AS app,NULL AS run FROM apps WHERE id=?").get(purpose.appId) :
    run && db.prepare("SELECT apps.id AS app,runs.id AS run FROM apps " +
    "LEFT JOIN runs ON runs.app=apps.id AND runs.id=? WHERE apps.id=?").get(run.id,run.app.id);
  return db.prepare("INSERT INTO usage_events VALUES (?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO NOTHING").run(
    id, at, purpose.kind, link?.app ?? null, link?.run ?? null, link?.run && run ? run.cursor : null,
    usage.model.slice(0,400), Number.isSafeInteger(usage.tokens) && usage.tokens > 0 ? usage.tokens : null,
    usage.cost && usage.cost > 0 && Number.isFinite(usage.cost) ? usage.cost : null,
  ).changes;
}
export function observeUsage(purpose:Purpose, usage:Usage) {
  try { write(db=>recordUsage(db,purpose,usage)); }
  catch {
    // Logging cannot turn an already issued external action into a retry.
    console.warn("[studio] Unable to store the model usage receipt");
  }
}

type Row = Record<string,SQLOutputValue>;
function totals(value: Row):UsageTotals {
  return {
    records:Number(value.n),tokens:Number(value.tokens ?? 0),
    unreported:Number(value.unreported), unpriced:Number(value.unpriced),
    ...(value.estimate != null ? {estimated:Number(value.estimate)} : {}),
  };
}
const measures = "count(*) AS n, total(tokens) AS tokens, count(*)-count(tokens) AS unreported, count(*)-count(cost) AS unpriced, sum(cost) AS estimate";
export function todayUsage(db:StudioDb, start:number) {
  const data = db.prepare("SELECT "+measures+" FROM usage_events WHERE at>=?").get(start)!;
  return {...totals(data),hasUsage:!!data.n || !!db.prepare("SELECT 1 FROM usage_events LIMIT 1").get()};
}
export function usageReport(db:StudioDb, days:1|7|30, appId?:string, now=Date.now()):UsageReport {
  const start=new Date(now);
  start.setHours(0,0,0,0);
  start.setDate(start.getDate()-days+1);
  const where = " FROM usage_events WHERE at>=? AND at<=?" + (appId ? " AND app=?" : "");
  const params = [start.getTime(),now,...appId ? [appId] : []];
  const summary = totals(db.prepare("SELECT "+measures+where).get(...params)!);
  const calendar = db.prepare("SELECT date(at/1000,'unixepoch','localtime') AS day,"+measures+where+" GROUP BY day").all(...params);
  const daily = Array.from({length:days},(_,i)=>{
    const d = new Date(start);
    d.setDate(d.getDate()+i);
    const date = localDate(d.getTime()), row = calendar.find(r=>r.day===date);
    return {date,...row ? totals(row) : {records:0,tokens:0,unreported:0,unpriced:0}};
  });
  const models = db.prepare("SELECT model,"+measures+where+" GROUP BY model ORDER BY tokens DESC,n DESC,model").all(...params)
    .map(row=>({model:String(row.model),...totals(row)}));
  const sources = db.prepare("SELECT kind,app,"+measures+where+" GROUP BY kind,app ORDER BY tokens DESC,n DESC,app").all(...params)
    .map(row=>({kind:row.kind as UsageKind,...row.app ? {appId:String(row.app)} : {},...totals(row)}));
  const latest = db.prepare("SELECT at,kind,model,app,run,step,tokens,cost"+where+" ORDER BY at DESC,id DESC LIMIT 30").all(...params)
    .map(row=>({
      at:Number(row.at),kind:row.kind as UsageKind,model:String(row.model),tokens:Number(row.tokens ?? 0),
      ...(row.cost!=null ? {cost:Number(row.cost)} : {}),
      ...(row.app ? {appId:String(row.app)} : {}),
      ...(row.run ? {runId:String(row.run),index:Number(row.step)} : {}),
    }));
  return {totals:summary,daily,models,sources,latest};
}
