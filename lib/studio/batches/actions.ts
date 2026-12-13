import { randomUUID } from "node:crypto";
import type { StudioDb } from "../database.ts";
import { requireSources } from "../library.ts";
import { requireNewRequest } from "../retention.ts";
import { admit, control } from "../runs.ts";
import { terminal } from "../types.ts";
import { id, object, option, requireThat, stamp, str } from "../validation.ts";
import { lastStarted } from "./gate.ts";
import { digest, previewBatch, requestOf } from "./preview.ts";
import { batchPage } from "./queries.ts";

/** Called in a single IMMEDIATE transaction. A lost response must never
 * create another group, even after deleting one or all of its receipts. */
export function startBatch(db:StudioDb,raw:unknown,desktop=false,now=Date.now()) {
  const data=object(raw),request=requestOf(data);
  const key="batch:"+id(data.key);
  const token=str(data.token,64);
  const fingerprint=digest([request,token]);
  requireNewRequest(db,key);
  const prior=db.prepare("SELECT fingerprint,item FROM submissions WHERE request=?").get(key);
  if (prior) {
    requireThat(prior.fingerprint===fingerprint,"This action was already submitted with different inputs",409);
    requireThat(db.prepare("SELECT 1 FROM batches WHERE id=?").get(prior.item!),"requestRemoved",409);
    return batchPage(db,String(prior.item));
  }
  const checked=previewBatch(db,request,desktop);
  requireThat(checked.token===token,"batchPreviewChanged",409);
  requireThat(!checked.agents || data.allowTools===true,"Confirm using project tools before starting",409);
  const batch=randomUUID(),total=request.rows.length;
  db.prepare("INSERT INTO batches(id,app,source,sourceVersion,appVersion,size,created,revision,released) VALUES(?,?,?,?,?,?,?,1,1)")
    .run(batch,request.target,request.source,request.sourceRevision,request.targetRevision,total,now);
  const insert=db.prepare("INSERT INTO batch_members(run,batch,position,entry,entryRevision) VALUES(?,?,?,?,?)");
  for (const [index,row] of request.rows.entries()) {
    const position=index+1;
    const run=admit(db,{key:randomUUID(),appId:request.target,revision:request.targetRevision,inputs:checked.rows[index]},
      "manual",undefined,now,{id:batch,position,total});
    insert.run(run.id,batch,position,row.id,row.revision);
  }
  db.prepare("INSERT INTO submissions(request,fingerprint,app,item) VALUES(?,?,?,?)").run(key,fingerprint,request.target,batch);
  return batchPage(db,batch);
}

export function changeBatch(db:StudioDb,raw:unknown,desktop=false,now=Date.now()) {
  const data=object(raw),key=id(data.id);
  const op=option(data.operation,["next","all","hold","cancel"] as const);
  const page=batchPage(db,key);
  const steps=page.appVersion.spec.steps;
  const cancel:string[]=[];
  if (steps.some(s=>s.kind==="harmony")) requireThat(desktop,"Open Piora desktop to use this feature",403);
  // A group cannot grow. A stop request remains valid even if a row just
  // finished, and must not depend on constantly changing progress counters.
  if (op==="cancel") {
    for (const run of page.runs) {
      if (terminal(run.state)) continue;
      control(db,run.id,run.revision,"cancel","",now);
      if (run.state==="running") cancel.push(run.id);
    }
  } else if (op==="hold") {
    db.prepare("UPDATE batches SET released=min(released,"+lastStarted+"),revision=revision+1 WHERE id=?").run(key);
  } else {
    stamp(data.revision,page.revision);
    requireThat(page.held && page.next && data.head===page.next.id,"batchPreviewChanged",409);
    requireThat(!page.archived,"This app has been archived",409);
    if (steps.some(s=>s.kind==="search")) requireSources(db,page.appVersion.binding.sources);
    requireThat(!steps.some(s=>s.kind==="agent") || data.allowTools===true,"Confirm using project tools before starting",409);
    db.prepare("UPDATE batches SET released=?,revision=revision+1 WHERE id=?")
      .run(op==="all" ? page.size : page.next.position,key);
  }
  return {page:batchPage(db,key),cancel};
}
