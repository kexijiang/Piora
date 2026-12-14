import { setImmediate as nextTurn } from "node:timers/promises";
import { read, transact, unpack, type StudioDb } from "../database.ts";
import type { Entry, Run, Source, StudioApp } from "../types.ts";
import { id, integer, object, option, requireThat, str } from "../validation.ts";
import { kinds, type Cursor, type FindPage, type FindRequest, type Group, type Hit, type Kind } from "./contracts.ts";
import { matcher } from "./match.ts";

// The table and column names are fixed. The user supplies literal text only.
const tables = { app:"apps", entry:"entries", run:"runs", source:"sources" } as const;
type Scope = { app:string; revision:number; sources:Set<string> };
type Label = { title:string; archived:boolean };
type Match = ReturnType<typeof searchFor>;
type DbRow = Record<string,unknown>;

function parseRequest(input:Record<string,unknown>):FindRequest {
  const text=str(input.text,120).trim();
  requireThat(!/[\ud800-\udfff]/u.test(text),"Invalid text");
  const area=option(input.area,["all",...kinds] as const);
  const app=input.app===undefined ? undefined : id(input.app);
  let before:Cursor|undefined;
  if (input.before!==undefined) {
    requireThat(area!=="all","Invalid page");
    const item=object(input.before);
    before={id:id(item.id),updated:integer(item.updated,0)};
  }
  requireThat(typeof input.archived==="boolean","Invalid choice");
  return {text,area,app,archived:input.archived,before};
}

function grant(db:StudioDb,request:FindRequest):Scope|undefined {
  if (!request.app) return;
  const app=read<StudioApp>(db,"apps",request.app);
  requireThat(request.archived || !app.archived,"findScope",409);
  return {app:app.id,revision:app.revision,sources:new Set(app.binding.sources)};
}

function labels(db:StudioDb,request:FindRequest) {
  const items=new Map<string,Label>();
  const sql="SELECT id,json_extract(data,'$.spec.title') AS name,json_extract(data,'$.archived') AS archived FROM apps";
  for (const item of db.prepare(sql+(request.app ? " WHERE id=?" : "")).iterate(...(request.app ? [request.app] : []))) {
    if (!request.archived && item.archived) continue;
    items.set(String(item.id),{title:String(item.name),archived:!!item.archived});
  }
  return items;
}

// Library text can be much larger than an individual hit. Search the
// UTF-8 bytes first and decode just enough to recover the UTF-16 offset
// and excerpt. For ASCII case-insensitive phrases use the longest exact
// portion as a necessary condition, then match the original in full.
function sourceReader(value:string) {
  const literal=value.split(/[a-z]+/i).sort((a,b)=>b.length-a.length)[0];
  const probe=Buffer.from(literal);
  return (body:Uint8Array)=>{
    const bytes=Buffer.from(body.buffer,body.byteOffset,body.byteLength);
    const hit=bytes.indexOf(probe);
    if (hit<0) return "";
    // At most three UTF-8 bytes per UTF-16 unit. Leave spare bytes so
    // that a clipped final code point cannot enter the returned excerpt.
    return literal===value ? bytes.toString("utf8",0,hit+probe.length+240) : bytes.toString("utf8");
  };
}

function searchFor(value:string) {
  const match=matcher(value);
  const text=sourceReader(value);
  return {...match, source:(source:Source,body:Uint8Array)=>match.source(source,text(body))};
}

function toHit(
  kind:Kind, row:DbRow, apps:Map<string,Label>, scope:Scope|undefined, match:Match,
):Hit|undefined {
  const key=String(row.id);
  const base={kind,id:key,updated:Number(row.updated)};
  if (kind==="source") {
    if (scope && !scope.sources.has(key)) return;
    const source=unpack<Source>(row);
    const found=match.source(source,row.body as Uint8Array);
    if (found) return {...base,title:source.title,match:found,digest:source.digest};
    return;
  }
  const appId=kind==="app" ? key : String(row.app);
  const app=apps.get(appId);
  if (!app) return;
  const run=kind==="run" ? unpack<Run>(row) : undefined;
  const found=run ? match.run(run) :
    kind==="entry" ? match.entry(unpack<Entry>(row)) : match.app(unpack<StudioApp>(row));
  if (found) return {...base,appId,match:found,title:run?.app.spec.title ?? app.title,
    ...(app.archived ? {archived:true} : {})};
}

function earlier(a:Cursor,b:Cursor) {
  return a.updated<b.updated || (a.updated===b.updated && a.id>b.id);
}

function retain(group:Group,hit:Hit,capacity:number) {
  group.count++;
  if (group.hits.length===capacity && earlier(hit,group.hits.at(-1)!)) return;
  const index=group.hits.findIndex(prior=>earlier(prior,hit));
  if (index===-1) group.hits.push(hit);
  else group.hits.splice(index,0,hit);
  if (group.hits.length>capacity) group.hits.pop();
}

// The cursor is a rowid. An index on (app,updated) instead would re-sort
// the entire remaining table on every short slice, even after yielding.
// A rowid range also keeps unrelated row payloads inside SQLite.
export function searchSlice(kind:Kind,grants:number) {
  const column=kind==="source" ? ",CAST(body AS BLOB) AS body" : kind==="app" ? "" : ",app";
  const key=kind==="source" || kind==="app" ? "id" : "app";
  const restrict=grants ? " AND "+key+" IN ("+Array(grants).fill("?").join(",")+")" : "";
  return "SELECT rowid AS n,id,updated,data"+column+" FROM "+tables[kind]+
    " NOT INDEXED WHERE rowid>? AND rowid<=?"+restrict+" ORDER BY rowid";
}

// Stop at the original high rowid even when other tasks keep appending.
// A slice owns one short synchronous transaction. Release the connection
// before yielding so a large search cannot continuously hold a read lock.
function scan(
  db:StudioDb, group:Group, apps:Map<string,Label>, scope:Scope|undefined,
  request:FindRequest, match:Match, after:number, last:number, signal:AbortSignal,
) {
  const {kind}=group;
  const granted=scope ? kind==="source" ? Array.from(scope.sources) : [scope.app] : [];
  // A sparse grant may match no rows. Bound *visited* rows as well as
  // results per transaction, using the next physical keys to skip gaps.
  let high=last;
  if (scope && last-after>1024) {
    const cutoff=db.prepare("SELECT rowid AS n FROM "+tables[kind]+
      " WHERE rowid>? AND rowid<=? ORDER BY rowid LIMIT 1 OFFSET 1023").get(after,last);
    if (cutoff) high=Number(cutoff.n);
  }
  const until=performance.now()+12;
  const rows=db.prepare(searchSlice(kind,granted.length)).iterate(after,high,...granted);
  let visited=0;
  for (const row of rows) {
    signal.throwIfAborted();
    const position=Number(row.n);
    if (!request.before || earlier({id:String(row.id),updated:Number(row.updated)},request.before)) {
      const hit=toHit(kind,row,apps,scope,match);
      if (hit) retain(group,hit,request.area==="all" ? 4 : 20);
    }
    if (++visited>=1024 || performance.now()>=until) return position;
  }
  return high;
}

// Do not deliver an old snippet if the row or its parent has changed or
// disappeared during a scan. Count changes are advisory, never write grants.
function current(db:StudioDb,page:FindPage,request:FindRequest,scope:Scope|undefined) {
  const actual=grant(db,request);
  requireThat(actual?.revision===scope?.revision,"findScope",409);
  const apps=labels(db,request);
  for (const group of page.groups) {
    const kind=group.kind;
    const column=kind==="run" ? "brief" : "data";
    const check=db.prepare("SELECT updated,json_extract("+column+",'$.revision') AS revision FROM "+
      tables[kind]+" WHERE id=?");
    const kept=group.hits.filter(hit=>{
      const parent=hit.appId && apps.get(hit.appId);
      if (hit.appId && (!parent || parent.archived!==!!hit.archived ||
          (kind!=="run" && parent.title!==hit.title))) return false;
      if (kind==="source" && actual && !actual.sources.has(hit.id)) return false;
      const row=check.get(hit.id);
      return row?.updated===hit.updated && row.revision===hit.match.revision;
    });
    if (kept.length!==group.hits.length) {
      page.changed=true;
      group.count-=group.hits.length-kept.length;
      group.hits=kept;
    }
  }
  return page;
}

export async function findPreview(input:Record<string,unknown>,signal:AbortSignal):Promise<FindPage> {
  signal.throwIfAborted();
  const request=parseRequest(input);
  const match=searchFor(request.text);
  const search:readonly Kind[]=request.area==="all" ? kinds : [request.area];
  const {apps,scope,tasks}=transact(db=>({
    apps:labels(db,request),scope:grant(db,request),
    tasks:search.map(kind=>({kind,last:Number(db.prepare("SELECT max(rowid) AS n FROM "+tables[kind]).get()?.n)})),
  }));
  const page:FindPage={groups:[],changed:false};
  for (const {kind,last} of tasks) {
    const group:Group={kind,count:0,hits:[]};
    page.groups.push(group);
    if (kind==="source" && scope && scope.sources.size===0) continue;
    let after=0;
    while (after<last) {
      signal.throwIfAborted();
      after=transact(db=>scan(db,group,apps,scope,request,match,after,last,signal));
      if (after<last) await nextTurn();
    }
  }
  signal.throwIfAborted();
  return transact(db=>current(db,page,request,scope));
}
