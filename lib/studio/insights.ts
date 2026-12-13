import { civilDate, shiftDay, shiftMonth } from "./calendar.ts";
import { read, type StudioDb } from "./database.ts";
import { addAmount, amountMean, amountText, blankAmount, compareAmount, decimalValue, type Decimal } from "./decimal.ts";
import { entryRevision } from "./entries.ts";
import { scopeClause } from "./entry-scope.ts";
import { parseInsight, periodBounds, type Bar, type Figure, type InsightResult, type InsightSettings } from "./insight-options.ts";
import { localDate } from "./template.ts";
import type { StudioApp } from "./types.ts";
import { id, integer, object, requireThat, stamp } from "./validation.ts";

type Accumulator = { rows:number; included:number; sum:Decimal };
const empty = (): Accumulator => ({ rows:0,included:0,sum:blankAmount() });
const figure = (s: Accumulator): Figure => ({rows:s.rows,included:s.included,amount:amountText(s.sum)});
const one = decimalValue("1")!;
function merge(target: Accumulator, other: Accumulator) {
  target.rows+=other.rows;
  target.included+=other.included;
  addAmount(target.sum,other.sum);
}
function include(target: Accumulator, amount?: Decimal) {
  target.rows++;
  if (amount) {
    target.included++;
    addAmount(target.sum,amount);
  }
}
function group(map: Map<string,Accumulator>, member: string) {
  const item = map.get(member);
  if (item) return item;
  const created = empty();
  map.set(member,created);
  return created;
}

function timeline(start: string, end: string, days: Map<string,Accumulator>) {
  const serial = (day: string) => Number(day.slice(0,4))*12 + Number(day.slice(5,7));
  const length = (Date.parse(end)-Date.parse(start))/86_400_000 + 1;
  const interval: InsightResult["interval"] = length<=45 ? "day" : serial(end)-serial(start)<36 ? "month" : "year";
  const width = Math.ceil((Number(end.slice(0,4))-Number(start.slice(0,4))+1)/36);
  const sorted = Array.from(days.keys()).sort();
  let pos=0;
  const series: Bar[] = [];
  for (let cursor=start;cursor && cursor<=end;) {
    const month = shiftMonth(cursor.slice(0,7),1);
    const year = Number(cursor.slice(0,4))+width;
    const next = interval==="day" ? shiftDay(cursor,1) :
      interval==="month" ? (month && month+"-01") : (year<=9999 ? String(year).padStart(4,"0")+"-01-01" : "");
    const through = !next || next>end ? end : shiftDay(next,-1);
    const sum = empty();
    while (pos<sorted.length && sorted[pos]<=through) merge(sum,days.get(sorted[pos++])!);
    series.push({start:cursor,end:through,...figure(sum)});
    cursor=next;
  }
  return { interval,series };
}

export function saveInsight(db: StudioDb, raw: unknown) {
  const data = object(raw);
  const app = read<StudioApp>(db,"apps",id(data.appId));
  stamp(data.appRevision,app.revision);
  requireThat(!app.archived,"Restore the application first",409);
  const version = app.insightRevision ?? 0;
  stamp(integer(data.revision,0),version);
  app.insight = data.insight===null ? undefined : parseInsight(app.spec,data.insight,true);
  app.insightRevision = version+1;
  db.prepare("UPDATE apps SET data=? WHERE id=?").run(JSON.stringify(app),app.id);
  return app;
}

function scan(db: StudioDb, app: StudioApp, settings: InsightSettings, now: number) {
  const {axis,dimension,measure,period} = settings;
  const bounds = periodBounds(period,localDate(now),settings.start,settings.end);
  const scope = scopeClause(app,{axis,...bounds});
  const fields: string[] = [];
  const value = (key: string) => {
    fields.push(key);
    return "(SELECT v.value FROM json_each(e.data,'$.values') v WHERE v.key=?)";
  };
  // Only the selected columns leave SQLite.
  const query = "SELECT " + (axis ? "d.day" : "json_extract(e.data,'$.created')") + " AS moment," +
    (measure ? value(measure) : "NULL") + " AS amount," +
    (dimension ? value(dimension) : "NULL") + " AS member FROM "+scope.from+" WHERE e.app=? AND "+scope.where;
  const days = new Map<string,Accumulator>(),groups = new Map<string,Accumulator>();
  const total=empty(), skipped=empty();
  let start="",end="";
  for (const row of db.prepare(query).iterate(...fields,app.id,...scope.args)) {
    requireThat(total.rows<100000,"insightSize",413);
    const amount = measure ? decimalValue(row.amount) : one;
    include(total,amount);
    const day = axis ? String(row.moment) : localDate(Number(row.moment));
    if (!days.has(day)) requireThat(civilDate(day),"insightRange");
    if (!start || day<start) start=day;
    if (!end || day>end) end=day;
    include(group(days,day),amount);
    if (dimension) {
      const member = String(row.member ?? "");
      // A historical long-text field can be retyped as short text. Never
      // truncate labels into ambiguous filters or expose that old body.
      include(member.length>500 || /[\r\n]/u.test(member) ? skipped : group(groups,member),amount);
    }
  }
  return { ...bounds,...(period==="all" && start ? {start,end} : {}),days,groups,total,skipped };
}

export function goalProgress(db: StudioDb, key: string, revision: number, now=Date.now()) {
  const app = read<StudioApp>(db,"apps",id(key));
  stamp(revision,app.insightRevision ?? 0);
  requireThat(!app.archived && app.insight?.onHome && app.insight.goal,"insightHidden",409);
  const {axis,period,measure,start,end}=parseInsight(app.spec,app.insight);
  const scope=scopeClause(app,{axis,...periodBounds(period,localDate(now),start,end)});
  // Read no breakdown, excerpts, dates or time series for a goal. Counting
  // may stay entirely in the date index. Group exact strings before adding.
  const total=empty();
  const query=measure ?
    "SELECT v.value AS amount,count(*) AS n FROM "+scope.from+
      " LEFT JOIN json_each(e.data,'$.values') v ON v.key=? WHERE e.app=? AND "+scope.where+" GROUP BY v.value" :
    "SELECT '1' AS amount,count(*) AS n FROM "+(axis ? "entry_days d WHERE " : "entries e WHERE e.app=? AND ")+scope.where;
  const args=measure ? [measure,app.id,...scope.args] : axis ? scope.args : [app.id,...scope.args];
  for (const row of db.prepare(query).iterate(...args)) {
    const n=Number(row.n);
    total.rows+=n;
    requireThat(total.rows<=100000,"insightSize",413);
    const amount=decimalValue(row.amount);
    if (amount) {
      total.included+=n;
      addAmount(total.sum,amount,n);
    }
  }
  return figure(total);
}

export function insightReport(db: StudioDb, raw: unknown, now=Date.now()): InsightResult {
  const data = object(raw);
  const app = read<StudioApp>(db,"apps",id(data.appId));
  stamp(data.appRevision,app.revision);
  const options = parseInsight(app.spec,data.insight);
  const {start,end,days,groups,total,skipped}=scan(db,app,options,now);
  const undated = options.axis ? Number(db.prepare("SELECT " +
    "(SELECT count(*) FROM entries WHERE app=?) - (SELECT count(*) FROM entry_days WHERE app=? AND field=?) AS n")
    .get(app.id,app.id,options.axis)?.n) : 0;
  const ranked = [...groups.entries()].sort(([a,x],[b,y])=>compareAmount(y.sum,x.sum) || y.rows-x.rows || a.localeCompare(b));
  for (const [,item] of ranked.slice(10)) merge(skipped,item);
  return {
    start,end,undated,...figure(total),
    snapshot:entryRevision(db,app.id),
    activeDays:days.size,average:amountMean(total.sum,total.included),
    ...(total.rows ? timeline(start,end,days) : {interval:"day" as const,series:[]}),
    groups:ranked.slice(0,10).map(([member,sum])=>({member,...figure(sum)})),
    ...(skipped.rows ? {other:figure(skipped)} : {}),
  };
}
