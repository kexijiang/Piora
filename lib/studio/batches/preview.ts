import { createHash } from "node:crypto";
import { read, type StudioDb } from "../database.ts";
import { requireSources } from "../library.ts";
import { modelStep, type Entry, type StudioApp } from "../types.ts";
import { array, id, integer, object, parseInputs, requireThat, stamp, StudioError } from "../validation.ts";
import { batchLimit, type BatchPreview, type BatchRequest } from "./contracts.ts";

export const digest = (value:unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");

export function requestOf(raw:unknown):BatchRequest {
  const body=object(raw);
  const rows=array(body.rows,batchLimit,item=>{
    const row=object(item);
    const values=object(row.values);
    requireThat(Object.values(values).every(v=>typeof v==="string"),"batchInvalid");
    return { id:id(row.id),revision:integer(row.revision),values:values as Record<string,string> };
  });
  requireThat(rows.length && new Set(rows.map(r=>r.id)).size===rows.length,"batchInvalid");
  requireThat(JSON.stringify(rows).length<=480000,"batchTooLarge");
  return {
    source:id(body.source),sourceRevision:integer(body.sourceRevision),
    target:id(body.target),targetRevision:integer(body.targetRevision),rows,
  };
}

/** Do not expose templates, saved parameters, or an unrelated rule to the mapping screen. */
export function watching(db:StudioDb,target:string) {
  return db.prepare("SELECT id,json_extract(data,'$.revision') AS revision,json_extract(data,'$.name') AS name " +
    "FROM rules WHERE active=1 AND json_extract(data,'$.trigger.kind') IN ('entries','completed') " +
    "AND json_extract(data,'$.trigger.appId')=? ORDER BY id").all(target);
}

export function previewBatch(db:StudioDb,raw:unknown,desktop=false):BatchPreview {
  const request=requestOf(raw);
  const source=read<StudioApp>(db,"apps",request.source);
  const target=read<StudioApp>(db,"apps",request.target);
  stamp(request.sourceRevision,source.revision);
  stamp(request.targetRevision,target.revision);
  requireThat(!target.archived && !source.archived,"This app has been archived",409);
  const {fields,steps}=target.spec;
  requireThat(fields.length,"batchNeedsFields");
  if (steps.some(s=>s.kind==="harmony")) requireThat(desktop,"Open Piora desktop to use this feature",403);
  if (steps.some(s=>s.kind==="search")) requireSources(db,target.binding.sources);

  const rows=request.rows.map((row,i)=>{
    const entry=read<Entry>(db,"entries",row.id);
    requireThat(entry.appId===source.id && entry.revision===row.revision,"batchEntryChanged",409);
    try {
      // The mapped form, including explicit blanks, is the only data copied
      // to the task. Never fill in more columns from the source on the server.
      requireThat(Object.keys(row.values).length===fields.length,"batchInvalid");
      return parseInputs(fields,row.values);
    } catch (error) {
      if (error instanceof StudioError) throw new StudioError("#"+(i+1)+" · "+error.message,error.status);
      throw error;
    }
  });
  const rules=watching(db,target.id);
  return {
    token:digest([request,rows,source.shareEpoch,target.shareEpoch,rules]),
    automations:rules.map(r=>String(r.name)),rows,
    modelSteps:steps.filter(s=>modelStep(s.kind)).length*rows.length,
    maximumSteps:target.binding.budget*rows.length,
    agents:steps.some(s=>s.kind==="agent"),
  };
}
