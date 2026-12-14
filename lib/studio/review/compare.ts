import { read,transact,unpack,type StudioDb } from "../database.ts";
import { allowedProject,readChild } from "../files.ts";
import { getRun } from "../runs.ts";
import type { Source,StudioApp } from "../types.ts";
import { id,integer,requireThat,stamp } from "../validation.ts";
import { resources,type Comparison,type Resource,type Snapshot } from "./resources.ts";

// A receipt never grants access by itself. Re-resolve a matching grant in
// the current app. Don't surface native errors (including absolute paths).
async function compareFile(item:Resource,project?:string):Promise<Comparison> {
  if (!project) return {state:"detached"};
  try {
    const base=await allowedProject(project);
    const current=await readChild(base,item.title);
    return {
      state:current.digest===item.digest ? "same":"changed",
      bytes:current.body.byteLength,digest:current.digest,
    };
  } catch(error) {
    const code=(error as NodeJS.ErrnoException)?.code;
    return {state:code==="ENOENT" || code==="ENOTDIR" ? "missing":"unavailable"};
  }
}

function compareSource(db:StudioDb,item:Resource,app:StudioApp):Comparison {
  if (!item.sourceId || app.archived || !app.binding.sources.includes(item.sourceId)) return {state:"detached"};
  const row=db.prepare("SELECT data FROM sources WHERE id=?").get(item.sourceId);
  if (!row) return {state:"missing"};
  const current=unpack<Source>(row);
  // This is the normalized library text, not the disk file it came from.
  return {
    state:current.digest===item.digest ? "same":"changed",digest:current.digest,
    ...(current.title===item.title ? {} : {renamed:current.title}),
  };
}

/** Read-only and on demand. Requests have no influence over filenames,
 * source IDs, project directories or digests. No raw bytes leave the server. */
export async function compareReceipt(input:Record<string,unknown>,signal:AbortSignal):Promise<Snapshot> {
  signal.throwIfAborted();
  const key=id(input.id);
  const revision=integer(input.revision);
  const start=transact(db=>{
    const run=getRun(db,key);
    stamp(revision,run.revision);
    const app=read<StudioApp>(db,"apps",run.app.id);
    const targets=resources(run);
    requireThat(targets.length && targets.length<=144 && targets.filter(t=>t.kind==="file").length<=24,"noReviewTargets");
    const linked=!app.archived && app.binding.project===run.app.binding.project;
    return {targets,appId:app.id,appRevision:app.revision,epoch:app.shareEpoch,archived:app.archived,project:linked ? app.binding.project : undefined};
  });

  const verify=(db:StudioDb)=>{
    const run=getRun(db,key);
    stamp(revision,run.revision);
    const current=read<StudioApp>(db,"apps",start.appId);
    stamp(start.appRevision,current.revision);
    requireThat(start.archived===current.archived && start.epoch===current.shareEpoch &&
      run.app.id===current.id,"reviewChanged",409);
    return current;
  };
  const files=new Map<Resource,Comparison>();
  for (const target of start.targets) {
    if (target.kind!=="file") continue;
    signal.throwIfAborted();
    if (files.size) transact(verify);
    files.set(target,await compareFile(target,start.project));
  }
  signal.throwIfAborted();
  return transact(db=>{
    const current=verify(db);
    return {
      at:Date.now(),
      items:start.targets.map(target=>files.get(target) ?? compareSource(db,target,current)),
    };
  });
}
