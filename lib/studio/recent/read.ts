import { entries } from "../catalog.ts";
import { type StudioDb, read } from "../database.ts";
import { projectRows } from "../template.ts";
import type { AppVersion,StudioApp } from "../types.ts";
import { parseRecent, requireThat, stamp } from "../validation.ts";
import { selectRecent } from "./policy.ts";

/** Only a saved binding can grant historical reads. A call cannot pass a
 * column list, a count, or the ID of a different app to borrow from. */
export function recentRows(db:StudioDb,app:AppVersion) {
  const scope=parseRecent(app.binding.recent,app.spec);
  if (!scope) return [];
  return selectRecent(entries(db,app.id,scope.limit),scope);
}

export function inspectRecent(db:StudioDb,id:string,revision:number) {
  const app=read<StudioApp>(db,"apps",id);
  stamp(revision,app.revision);
  requireThat(!app.archived && !!parseRecent(app.binding.recent,app.spec),"recentScope",409);
  return projectRows(recentRows(db,app));
}
