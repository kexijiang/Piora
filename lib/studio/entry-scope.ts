import type { StudioApp } from "./types.ts";
import type { EntryScope } from "./insight-options.ts";
import { dimensionsOf, periodBounds } from "./insight-options.ts";
import { shiftDay } from "./calendar.ts";
import { requireThat } from "./validation.ts";

/** Shared by the chart, entry list and export. Aliases e and d are fixed
 * identifiers. All field names and values are bound parameters, never paths. */
export function scopeClause(app: StudioApp, scope: EntryScope, calendar = false) {
  const {axis,start,end,dimension,member} = scope;
  periodBounds("custom","",start,end);
  const args: (number|string)[] = [];
  let where: string, from="entries e";
  if (axis) {
    requireThat(app.spec.fields.some(f=>f.name===axis && f.kind==="date"),"insightFields");
    // A second calendar may filter by an entirely different day column.
    // Otherwise start from the covering date index, not every row in the app.
    if (calendar) {
      where="e.id IN (SELECT entry FROM entry_days WHERE app=? AND field=? AND day BETWEEN ? AND ?)";
    } else {
      from="entry_days d CROSS JOIN entries e ON e.id=d.entry";
      where="d.app=? AND d.field=? AND d.day BETWEEN ? AND ?";
    }
    args.push(app.id,axis,start,end);
  } else {
    // Local midnight boundaries, including short and long DST days. User-entered
    // dates above are civil dates, never timestamps shifted through a timezone.
    const next = shiftDay(end,1);
    const after = next ? new Date(next+"T00:00:00").getTime() : new Date(end+"T23:59:59.999").getTime()+1;
    where="json_extract(e.data,'$.created')>=? AND json_extract(e.data,'$.created')<?";
    args.push(new Date(start+"T00:00:00").getTime(),after);
  }
  if (dimension !== undefined || member !== undefined) {
    requireThat(dimension && typeof member==="string" && member.length<=500 &&
      dimensionsOf(app.spec).some(f=>f.name===dimension),"insightFields");
    where+=" AND coalesce((SELECT v.value FROM json_each(e.data,'$.values') v WHERE v.key=?),'')=?";
    args.push(dimension,member);
  }
  return {from,where,args};
}
