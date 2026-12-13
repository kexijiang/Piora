import { read, type StudioDb } from "./database.ts";
import { layoutReport } from "./report.ts";
import { mapRows, MAX_ROWS } from "./tabular.ts";
import { reportTables } from "./text-tables.ts";
import type { Blueprint, Run, TableOrigin } from "./types.ts";
import { array, id, integer, object, requireThat, stamp } from "./validation.ts";

/** A client cannot attach a task to an arbitrary record. Re-open a completed
 * receipt, check table, column and row coordinates, and compare the values
 * *before* app defaults and computed fields are applied. No user-supplied
 * provenance flags are persisted. Coordinates are one-based data row numbers. */
export function tableOrigins(db:StudioDb,spec:Blueprint,input:Record<string,unknown>):TableOrigin[] | undefined {
  if (input.trace===undefined) return;
  const trace=object(input.trace);
  const task=read<Run>(db,"runs",id(trace.runId));
  stamp(trace.revision,task.revision);
  const attempt=task.attempts.findLast(a=>a.state==="done");
  requireThat(task.state==="completed" && attempt,"resultUnavailable",409);
  const number=integer(trace.table);
  const source=reportTables(layoutReport(attempt.output,attempt.citations))[number-1]?.data;
  requireThat(source,"tableSourceChanged",409);
  const selected=array(trace.selected,MAX_ROWS,n=>integer(n,1,source.rows.length));
  const mapping=array(input.mapping,25,n=>integer(n,-1,source.headers.length-1));
  requireThat(mapping.length===spec.fields.length+1 && mapping.some(n=>n!==-1),"Column mapping changed",409);
  const rows=input.rows;
  requireThat(Array.isArray(rows) && rows.length===selected.length &&
    selected.every((n,i)=>i===0 || n>selected[i-1]),"tableSourceChanged",409);
  const expected=mapRows({headers:source.headers,rows:selected.map(n=>source.rows[n-1])},spec.fields,mapping);
  return expected.map((row,i)=>{
    const submitted=object(rows[i]);
    const values=object(submitted.values);
    const edited=(submitted.note ?? "")!==row.note || submitted.created!=null ||
      spec.fields.some(f=>values[f.name]!==row.values[f.name]);
    return {runId:task.id,table:number,row:selected[i],...(edited ? {edited:true as const} : {})};
  });
}
