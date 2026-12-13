import { all, read, unpack, type StudioDb } from "../database.ts";
import { terminal, type AppVersion, type Run, type RunSummary, type Values } from "../types.ts";
import { id, integer, requireThat } from "../validation.ts";
import type { BatchHeader, BatchPage } from "./contracts.ts";
import { watching } from "./preview.ts";

function describe(db:StudioDb,key:string) {
  const b=db.prepare(`SELECT b.*,json_extract(a.data,'$.archived') AS archived,
    json_extract(a.data,'$.revision') AS current,
    json_extract(s.data,'$.spec.title') AS sourceTitle
    FROM batches b JOIN apps a ON b.app=a.id LEFT JOIN apps s ON b.source=s.id WHERE b.id=?`).get(id(key));
  requireThat(b,"Item no longer exists",404);
  const runs=all<RunSummary>(db,"SELECT r.brief AS data FROM batch_members m JOIN runs r ON r.id=m.run " +
    "WHERE m.batch=? ORDER BY m.position",key);
  requireThat(runs.length && runs.every(r=>r.batch?.id===key && r.appId===b.app),"batchInvalid",409);
  const pending=runs.find(r=>!terminal(r.state));
  const through=Number(b.released);
  const next=pending ? {id:pending.id,position:pending.batch!.position,state:pending.state} : undefined;
  const held=!!next && next.position>through;
  const canPause=!!next && !held && runs.some(r=>r.batch!.position<=through && !terminal(r.state) &&
    r.state==="queued" && r.cursor===0 && (r.revision===1 ||
      !db.prepare("SELECT 1 FROM runs WHERE id=? AND json_array_length(data,'$.attempts')>0").get(r.id)));
  const header:BatchHeader={
    id:key,app:runs[0].appId,version:Number(b.appVersion),title:runs[0].title,icon:runs[0].icon,
    created:Number(b.created),size:Number(b.size),revision:Number(b.revision),through,
    completed:runs.filter(r=>r.state==="completed").length,
    cancelled:runs.filter(r=>r.state==="cancelled").length,removed:Number(b.size)-runs.length,
    next,held,canPause,archived:!!b.archived,changed:b.current!==b.appVersion,
  };
  return {header,runs,sourceTitle:b.sourceTitle ? String(b.sourceTitle) : undefined,sourceRevision:Number(b.sourceVersion)};
}

export function batchPage(db:StudioDb,key:string):BatchPage {
  const {header,runs,sourceTitle,sourceRevision}=describe(db,key);
  const appVersion=unpack<AppVersion>(db.prepare("SELECT data FROM versions WHERE app=? AND version=?")
    .get(header.app,header.version));
  const inputs:Values[]=[],origins:BatchPage["origins"]=[];
  for (const row of db.prepare(`SELECT m.position,m.entryRevision,e.id,
    json_extract(e.data,'$.revision') AS current,json_extract(r.data,'$.inputs') AS data
    FROM batch_members m JOIN runs r ON r.id=m.run LEFT JOIN entries e ON m.entry=e.id
    WHERE m.batch=? ORDER BY m.position`).iterate(key)) {
    inputs.push(unpack<Values>(row));
    origins.push({position:Number(row.position),unavailable:!row.id,changed:!!row.id && row.current!==row.entryRevision});
  }
  const last=runs.findLast(r=>r.state==="completed");
  const attempt=last && read<Run>(db,"runs",last.id).attempts.findLast(a=>a.state==="done");
  return {
    ...header,runs,appVersion,sourceTitle,sourceRevision,inputs,origins,
    ...(last && attempt ? {sample:{position:last.batch!.position,output:attempt.output,proofs:attempt.proofs.length}} : {}),
    automations:watching(db,header.app).map(rule=>String(rule.name)),
  };
}

// Start with the indexed set of unfinished tasks. Reviewing a sample counts
// once, never once per blocked row, and requires no inputs or result text.
const reviews=`SELECT m.batch AS id,b.created FROM runs r JOIN batch_members m ON m.run=r.id
  JOIN batches b ON b.id=m.batch
  WHERE r.state IN ('queued','paused','waiting','running','failed','interrupted')
  GROUP BY m.batch HAVING min(m.position)>b.released`;
export const reviewCount=(db:StudioDb)=>Number(db.prepare("SELECT count(*) AS n FROM ("+reviews+")").get()?.n);
export function batchList(db:StudioDb,offset=0,held=false,size=24):BatchHeader[] {
  const from=held ? reviews : "SELECT id,created FROM batches";
  const rows=db.prepare(from+" ORDER BY created DESC,id LIMIT ? OFFSET ?").all(integer(size,1,24),integer(offset,0));
  return rows.map(row=>describe(db,String(row.id)).header);
}
