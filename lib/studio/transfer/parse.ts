import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { readsRows } from "../recent/policy.ts";
import { matchingAgenda } from "../agenda.ts";
import { parseInsight } from "../insight-options.ts";
import { MAX_TEXT } from "../library.ts";
import { array, integer, object, option, parseSpec, requireThat, str, StudioError } from "../validation.ts";
import type { Agenda, Blueprint, Values } from "../types.ts";
import { copyLimits, maxTransferBytes, type AppCopy, type CopyPreview, type RowCopy, type StudioCopy } from "./contracts.ts";

function date(value:unknown) { return integer(value,0,8_640_000_000_000_000); }
function columns(spec:Blueprint) {
  return [...spec.fields.map(f=>f.name),...spec.steps.flatMap(step=>step.column?[step.column]:[])];
}
function parseAgenda(spec:Blueprint,value:unknown):Agenda {
  const raw=object(value);
  const agenda={
    date:str(raw.date,40),title:str(raw.title,40,false)||undefined,
    status:str(raw.status,40,false)||undefined,done:str(raw.done,120,false)||undefined,
  };
  requireThat(matchingAgenda(spec,agenda),"agendaFields");
  return agenda;
}

/** Preserve historical columns and computed strings exactly. Restored data
 * has no original tool, task, signed receipt, path or chat provenance. */
function parseRow(data:unknown,allowed:Set<string>):RowCopy {
  const item=object(data);
  const input=object(item.values);
  const values:Values={};
  for(const name of Object.keys(input)) {
    requireThat(allowed.has(name) && !(name in Object.prototype),"copyFile");
    values[name]=str(input[name],12_000,false);
  }
  return {values,note:str(item.note,24_000,false),created:date(item.created),updated:date(item.updated)};
}

function inspect(input:unknown):StudioCopy {
  const data=object(input);
  requireThat(data.format==="piora.studio.copy" && (data.version===1 || data.version===2),"copyFile");
  let characters=0,recordCount=0;
  const notes=array(data.notes,copyLimits.notes,raw=>{
    const item=object(raw);
    const body=str(item.body,MAX_TEXT);
    characters+=body.length;
    requireThat(characters<=copyLimits.noteCharacters,"copySize");
    return {title:str(item.title,160),body};
  });
  const referenced=new Set<number>();
  const apps=array(data.apps,copyLimits.applications,raw=>{
    const app=object(raw);
    const versions=array(app.versions,copyLimits.versions,detail=>{
      const source=object(detail);
      const materials=array(source.materials,32,i=>integer(i,0,notes.length-1));
      requireThat(new Set(materials).size===materials.length,"copyFile");
      for(const i of materials) referenced.add(i);
      return {
        spec:parseSpec(source.spec),saved:date(source.saved),
        budget:integer(source.budget,1,50),
        language:option(source.language,["zh-CN","en"] as const),materials,
      };
    });
    const latest=versions.at(-1);
    requireThat(latest,"copyFile");
    const allowed=new Set(versions.flatMap(v=>columns(v.spec)));
    const rows=array(app.rows,copyLimits.rows-recordCount,row=>parseRow(row,allowed));
    recordCount+=rows.length;
    return {
      versions,rows,
      agenda:app.agenda===undefined?undefined:parseAgenda(latest.spec,app.agenda),
      insight:app.insight===undefined?undefined:parseInsight(latest.spec,app.insight,true),
    };
  });
  requireThat(apps.length && notes.length===referenced.size,"copyFile");
  // Version 2 specifically signals a definition using the locally scoped
  // recent entries slot. A changed version number alone is not an upgrade.
  requireThat(data.version===1 || apps.some(app=>app.versions.some(v=>readsRows(v.spec))),"copyFile");
  return {format:"piora.studio.copy",version:data.version,saved:date(data.saved),apps,notes};
}

/** Reject unrecognized fields anywhere, even in a newer app format. Never
 * let an older desktop silently erase a required step or accept a binding. */
export function parseCopy(input:unknown):StudioCopy {
  try {
    const copy=inspect(input);
    const text=JSON.stringify(copy);
    requireThat(Buffer.byteLength(text)<=maxTransferBytes,"copySize");
    const incoming=JSON.stringify(input);
    if(text!==incoming) requireThat(isDeepStrictEqual(JSON.parse(text),JSON.parse(incoming)),"copyFile");
    return copy;
  } catch(error) {
    if(error instanceof StudioError && error.message==="copySize") throw error;
    throw new StudioError("copyFile");
  }
}

function describe(app:AppCopy) {
  const {spec}=app.versions.at(-1)!;
  const fields=columns(spec);
  const visible=new Set(fields);
  const hidden=new Set(app.rows.flatMap(row=>Object.keys(row.values).filter(k=>!visible.has(k))));
  return {
    title:spec.title,versions:app.versions.length,rows:app.rows.length,fields,
    hidden:hidden.size,steps:spec.steps.map(step=>step.title),
    models:spec.steps.some(step=>step.kind==="prompt" || step.kind==="agent"),
    tools:spec.steps.some(step=>step.kind==="agent" || step.kind==="check" || step.kind==="harmony"),
    goal:!!app.insight?.goal,agenda:!!app.agenda,
    materials:[...new Set(app.versions.flatMap(v=>v.materials))],
  };
}

export function previewCopy(input:unknown) {
  const copy=parseCopy(input);
  const preview: CopyPreview={
    token:createHash("sha256").update(JSON.stringify(copy)).digest("hex"),
    saved:copy.saved,apps:copy.apps.map(describe),
    notes:copy.notes.map(n=>({title:n.title,characters:n.body.length})),
  };
  return {copy,preview};
}
