import type { StudioDb } from "../database.ts";
import type { AppIcon,Origin,RunState } from "../types.ts";
import { id,integer,option,requireThat } from "../validation.ts";
import { buckets,dayList,emptyCounts,size,type Activity,type Bucket,type Item,type Recap } from "./contracts.ts";

const states={
  completed:["completed"],review:["paused","waiting","failed","interrupted"],
  active:["running","queued"],cancelled:["cancelled"],
} as const satisfies Record<Exclude<Bucket,"entries">,readonly RunState[]>;
const groups=new Map<RunState,Bucket>();
for (const category of buckets) {
  if (category!=="entries") for (const state of states[category]) groups.set(state,category);
}
const pageSize=24;

function midnight(day:string,extra=0) {
  const [year,month,date]=day.split("-").map(Number);
  return new Date(year,month-1,date+extra).getTime();
}

const created="json_extract(data,'$.created')";
const entryRange=" FROM entries WHERE app=? AND "+created+">=? AND "+created+"<?";
const runRange=" FROM runs WHERE app=? AND updated>=? AND updated<?";

function detail(db:StudioDb,app:Activity,from:number,until:number,filter:Bucket|undefined,page:number) {
  const bucket=filter ?? buckets.find(key=>app.counts[key]) ?? "completed";
  const offset=page*pageSize;
  const args=[app.appId,from,until];
  // Never spread a task summary here: it can contain text from replies, tools
  // and previous steps. Follow the record link to open its existing viewer.
  let rows:Item[];
  if (bucket==="entries") {
    rows=db.prepare("SELECT id,"+created+" AS at"+entryRange+
      " ORDER BY at DESC,id DESC LIMIT ? OFFSET ?").all(...args,pageSize,offset)
      .map(row=>({kind:"entry",id:String(row.id),at:Number(row.at)}));
  } else {
    const values=states[bucket];
    rows=db.prepare("SELECT id,updated,state,json_extract(brief,'$.origin') AS origin,"+
      "json_extract(brief,'$.title') AS title"+runRange+" AND state IN ("+values.map(()=>"?").join(",")+
      ") ORDER BY updated DESC,id DESC LIMIT ? OFFSET ?").all(...args,...values,pageSize,offset)
      .map(row=>({kind:"run",id:String(row.id),at:Number(row.updated),title:String(row.title),
        origin:row.origin as Origin,state:row.state as RunState}));
  }
  return {appId:app.appId,bucket,page,rows,more:offset+rows.length<app.counts[bucket]};
}

/** A transactionally consistent look at retained work, not an activity log.
 * Entries belong to their creation date even after editing. Each run belongs
 * to its latest update exactly once. Local midnight is computed for each date
 * independently so 23/25-hour days need no special arithmetic. */
export function workRecap(db:StudioDb,params:URLSearchParams):Recap {
  const span=option(params.get("span"),["day","week"] as const);
  const dates=dayList(params.get("date") ?? "",span);
  requireThat(dates.length,"Invalid date");
  const archived=option(params.get("archived") ?? "0",["0","1"])==="1";
  const selected=params.has("id") ? id(params.get("id")):undefined;
  const filter=params.has("bucket") ? option(params.get("bucket"),buckets) : undefined;
  const page=integer(Number(params.get("page") ?? "0"),0,1_000_000);
  requireThat(selected || !(filter || page),"Select an app");

  const days=dates.map(day=>({day,counts:emptyCounts()}));
  const bounds=dates.map(day=>midnight(day));
  bounds.push(midnight(dates.at(-1)!,1));
  const total=emptyCounts();
  const data=db.prepare("SELECT id,json_extract(data,'$.spec.title') AS title,json_extract(data,'$.spec.icon') AS icon,"+
    "json_extract(data,'$.archived') AS archived FROM apps WHERE (? OR NOT json_extract(data,'$.archived'))"+
    (selected ? " AND id=?":"")).all(Number(archived),...selected ? [selected]:[]);
  requireThat(!selected || data.length,"Not found",404);

  // Both predicates lead with app, using run_apps and entry_created. No
  // parsing of row values or model outputs for the day and week totals.
  const runs=db.prepare("SELECT state,count(*) AS n"+runRange+" GROUP BY state");
  const entries=db.prepare("SELECT count(*) AS n"+entryRange);
  const apps:Activity[]=[];
  for (const row of data) {
    const appId=String(row.id);
    const counts=emptyCounts();
    days.forEach((day,i)=>{
      const add=(key:Bucket,n:number)=>{
        day.counts[key]+=n;
        total[key]+=n;
        counts[key]+=n;
      };
      const args=[appId,bounds[i],bounds[i+1]];
      for (const {state,n} of runs.all(...args)) {
        const key=groups.get(state as RunState);
        if (key) add(key,Number(n));
      }
      add("entries",Number(entries.get(...args)!.n));
    });
    if (selected || size(counts)) {
      apps.push({appId,title:String(row.title),icon:row.icon as AppIcon,archived:!!row.archived,counts});
    }
  }
  apps.sort((a,b)=>size(b.counts)-size(a.counts) || a.title.localeCompare(b.title) || a.appId.localeCompare(b.appId));
  return {
    span,days,total,apps,archived,asOf:Date.now(),
    ...(selected ? {detail:detail(db,apps[0],bounds[0],bounds.at(-1)!,filter,page)} : {}),
  };
}
