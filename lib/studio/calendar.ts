import type { Agenda, Blueprint, Entry } from "./types.ts";

/** User-entered dates are civil days on the computer. UTC here is only a
 * calendar calculator, so changing time zone or crossing DST can't shift a day. */
export function civilDate(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || value.startsWith("0000")) return false;
  const time = new Date(value);
  return Number.isFinite(time.getTime()) && time.toISOString().startsWith(value);
}

export function shiftDay(day: string, delta: number) {
  const value = new Date(day);
  value.setUTCDate(value.getUTCDate() + delta);
  const year = value.getUTCFullYear();
  return year >= 1 && year <= 9999 ? value.toISOString().slice(0,10) : "";
}

export function shiftMonth(month: string, delta: number) {
  const value = new Date(month + "-01");
  value.setUTCMonth(value.getUTCMonth() + delta);
  const year = value.getUTCFullYear();
  return year >= 1 && year <= 9999 ? value.toISOString().slice(0,7) : "";
}

export function monthGrid(month: string) {
  const first = month + "-01";
  if (!civilDate(first)) return [];
  const before = (new Date(first).getUTCDay() + 6) % 7;
  const next = shiftMonth(month,1);
  const last = next ? shiftDay(next + "-01",-1) : "9999-12-31";
  const count = Number(last.slice(-2));
  return Array.from({length: Math.ceil((before + count) / 7) * 7}, (_,i) =>
    i < before || i >= before + count ? "" : month + "-" + String(i-before+1).padStart(2,"0"));
}

export function calendarTitles(spec: Blueprint) {
  return spec.fields.filter(field => field.kind !== "date");
}

export function matchingAgenda(spec: Blueprint, value: Agenda) {
  if (!spec.fields.some(f => f.kind === "date" && f.name === value.date)) return false;
  if (value.title && !calendarTitles(spec).some(f => f.name === value.title)) return false;
  if (!value.status) return !value.done;
  const field = spec.fields.find(f => f.kind === "choice" && f.name === value.status);
  return !!value.done && !!field?.choices?.includes(value.done);
}

/** Use just the configured column. Never fall back to notes or arbitrary values. */
export function calendarTitle(row: Entry, field?: string) {
  return field ? (row.values[field] ?? "").replace(/\s+/g," ").trim().slice(0,140) : "";
}
