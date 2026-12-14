import { randomUUID,createHash } from "node:crypto";
import { entryWriter } from "../catalog.ts";
import type { StudioDb } from "../database.ts";
import { putSource } from "../library.ts";
import { requireNewRequest } from "../retention.ts";
import type { AppVersion, StudioApp } from "../types.ts";
import { array, id, integer, parseBinding, requireThat } from "../validation.ts";
import type { RestoreReport } from "./contracts.ts";
import { previewCopy } from "./parse.ts";

export function prepareCopies(input:Record<string,unknown>) {
  const {copy,preview}=previewCopy(input.copy);
  requireThat(preview.token===input.token,"copyChanged",409);
  const selected=array(input.selected,copy.apps.length,n=>integer(n,0,copy.apps.length-1));
  requireThat(selected.length && selected.length===new Set(selected).size,"copySelect");
  const enabled=input.notes===true;
  const fingerprint=createHash("sha256").update(JSON.stringify([preview.token,selected,enabled])).digest("hex");
  return {
    apps:selected.map(index=>copy.apps[index]),materials:enabled?copy.notes:[],
    request:"copies:"+id(input.requestKey),fingerprint,
  };
}

/** One atomic transaction, even for many apps. Restored versions keep their
 * original dates. All IDs are local and new. Archive before projecting any
 * row, so an import cannot enqueue a trigger or put items on Today's agenda. */
export function writeCopies(db:StudioDb,plan:ReturnType<typeof prepareCopies>,now=Date.now()):RestoreReport {
  const {request,fingerprint}=plan;
  requireNewRequest(db,request);
  const recorded=db.prepare("SELECT fingerprint,item FROM submissions WHERE request=?").get(request);
  if(recorded) {
    requireThat(recorded.fingerprint===fingerprint,"copyChanged",409);
    const prior=JSON.parse(String(recorded.item)) as RestoreReport;
    const exists=db.prepare("SELECT 1 FROM apps WHERE id=?");
    requireThat(prior.ids.every(key=>exists.get(key)),"requestRemoved",409);
    return {...prior,recovered:true};
  }
  const addApp=db.prepare("INSERT INTO apps(id,updated,data) VALUES(?,?,?)");
  const addVersion=db.prepare("INSERT INTO versions(app,version,data) VALUES(?,?,?)");
  const notes=new Map<number,string>();
  function importNote(index:number) {
    const existing=notes.get(index);
    if(existing) return existing;
    const {title,body}=plan.materials[index];
    const material=putSource(db,{title,body,kind:"note"});
    notes.set(index,material.id);
    return material.id;
  }
  const receipt:RestoreReport={ids:[],rows:0,notes:0};
  for(const copy of plan.apps) {
    const key=randomUUID();
    const versions=copy.versions.map((item,i):AppVersion=>({
      id:key,spec:item.spec,revision:i+1,updated:item.saved,
      binding:parseBinding({budget:item.budget,language:item.language,
        sources:plan.materials.length ? item.materials.map(importNote) : []}),
    }));
    const app:StudioApp={
      ...versions.at(-1)!,pinned:false,archived:true,restoredAt:now,
      ...(copy.agenda?{agenda:copy.agenda,agendaRevision:1}:{}),
      ...(copy.insight?{insight:copy.insight,insightRevision:1}:{}),
    };
    addApp.run(key,app.updated,JSON.stringify(app));
    for(const version of versions) addVersion.run(key,version.revision,JSON.stringify(version));
    const add=entryWriter(db,app);
    for(const row of copy.rows) add({...row,appId:key,id:randomUUID(),revision:1});
    receipt.ids.push(key);
    receipt.rows+=copy.rows.length;
  }
  receipt.notes=notes.size;
  // removeApp retires this key on deletion. Never replay after an import
  // response was lost, even if one or all of its copies were already removed.
  db.prepare("INSERT INTO submissions(request,fingerprint,app,item) VALUES(?,?,?,?)")
    .run(request,fingerprint,receipt.ids[0],JSON.stringify(receipt));
  return receipt;
}
