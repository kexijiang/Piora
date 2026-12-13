import { read, transact } from "../database.ts";
import { entryFilters, entryPage, entryRevision } from "../entries.ts";
import type { Run, StudioApp } from "../types.ts";
import { id, integer, object, option, requireThat, stamp, str } from "../validation.ts";
import { batchWorkbook, batchSnapshot } from "./batch.ts";
import { excelFile } from "./excel.ts";
import { contentTypes } from "./package.ts";
import { wordFile } from "./word.ts";

/** Snapshot locally inside a single transaction. Build the ZIP only after
 * the read lock is released. A client never supplies package parts or XML. */
export async function publish(raw: unknown, signal?: AbortSignal) {
  const input = object(raw);
  const format = option(input.format,["docx","xlsx"] as const);
  const key = id(input.id);
  const revision = integer(input.revision);
  const zh = option(input.language,["zh-CN","en"] as const) === "zh-CN";
  signal?.throwIfAborted();
  if (format === "docx") {
    const run = transact(db=>read<Run>(db,"runs",key));
    stamp(revision,run.revision);
    return { mime:contentTypes.docx, file:await wordFile(run,input.includeSources === true,zh,signal) };
  }
  if (input.batch === true) {
    requireThat(typeof input.includeInputs==="boolean","Invalid Office export request");
    const snapshot=transact(db=>batchSnapshot(db,key,revision));
    return {mime:contentTypes.xlsx,file:await batchWorkbook(snapshot,zh,input.includeInputs,signal)};
  }
  const {filter,options} = entryFilters(new URLSearchParams(str(input.params,16384,false)));
  const { app,data } = transact(db=>{
    const app = read<StudioApp>(db,"apps",key);
    stamp(revision,app.revision);
    stamp(integer(input.snapshot,0),entryRevision(db,key));
    const data = entryPage(db,key,0,filter,undefined,options,true);
    requireThat(data.count === integer(input.count),"Changed elsewhere. Refresh and try again.",409);
    return {app,data};
  });
  return { mime:contentTypes.xlsx, file:await excelFile(app,data,zh,signal) };
}
