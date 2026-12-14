import { createHash } from "node:crypto";
import { appList } from "../catalog.ts";
import { entryRevision } from "../entries.ts";
import { sources } from "../library.ts";
import type { StudioDb } from "../database.ts";
import type { CopyItem } from "./contracts.ts";

/** The only transferable materials are ones explicitly linked to the current
 * definition. Do not resurrect an older version's detached documents. */
export function inventory(db:StudioDb): CopyItem[] {
  const notes=new Map(sources(db).map(s=>[s.id,s]));
  const totals=db.prepare("SELECT count(*) AS n FROM entries WHERE app=?");
  return appList(db).map(app=>{
    const selected=app.binding.sources.flatMap(id=>notes.get(id) ?? []);
    const tag=createHash("sha256").update(JSON.stringify([
      app.id,app.revision,app.archived,app.shareEpoch,app.agendaRevision,app.insightRevision,
      entryRevision(db,app.id),selected.map(s=>[s.id,s.revision,s.digest]),
    ])).digest("hex");
    return {
      id:app.id,title:app.spec.title,revision:app.revision,archived:app.archived,tag,
      rows:Number(totals.get(app.id)?.n ?? 0),
      materials:selected.map(({id,title})=>({id,title})),
      missing:app.binding.sources.length-selected.length,
    };
  });
}
