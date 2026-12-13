import { calendarTitle, calendarTitles, civilDate } from "./calendar.ts";
import type { StudioDb } from "./database.ts";
import { unpack } from "./database.ts";
import type { CalendarDay, Entry, StudioApp } from "./types.ts";
import { requireThat } from "./validation.ts";

export interface CalendarQuery { dateField?: string; month?: string; day?: string }

/** Summarize the whole month BEFORE narrowing the details to a day.
 * Date comparison is over a declared field name, never a JSON path. */
export function calendarFilter(db: StudioDb, app: StudioApp, options: CalendarQuery, where: string,
  args: (string | number)[], includeDays: boolean) {
  const {dateField,month,day} = options;
  requireThat(dateField && app.spec.fields.some(f => f.name === dateField && f.kind === "date"),"agendaFields");
  requireThat(month && civilDate(month + "-01") && (!day || (civilDate(day) && day.slice(0,7) === month)),"agendaDate");
  const days: CalendarDay[] = [];
  // Drive the join from the index on (app, field, day, entry). Calendar
  // pagination and export should not reread all JSON values for every date.
  const from = "entry_days d CROSS JOIN entries e ON e.id=d.entry";
  const predicate = "d.app=? AND d.field=? AND d.day BETWEEN ? AND ?";
  const lower = month + "-01", upper = month + "-31";
  if (includeDays) {
    const title = app.agenda ? app.agenda.title : calendarTitles(app.spec)[0]?.name;
    const filters = where !== "e.app=?";
    const rows = db.prepare("SELECT d.day,count(*) AS n,min(d.entry) AS sample FROM " +
      (filters ? from : "entry_days d") + " WHERE " + predicate + (filters ? " AND " + where : "") +
      " GROUP BY d.day ORDER BY d.day")
      .all(app.id,dateField,lower,upper,...(filters ? args : []));
    const example = db.prepare("SELECT data FROM entries WHERE id=?");
    for (const row of rows) {
      const entry = title ? unpack<Entry>(example.get(row.sample)) : undefined;
      days.push({ day:String(row.day), count:Number(row.n), title:entry ? calendarTitle(entry,title).slice(0,42) : "" });
    }
  }
  return {
    days, from, where:predicate+" AND "+where, args:[app.id,dateField,day || lower,day || upper,...args],
  };
}
