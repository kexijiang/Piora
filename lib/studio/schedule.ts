import type { Trigger } from "./types.ts";
import { StudioError } from "./validation.ts";

const minute = 60_000;
const hour = 60 * minute;
const day = 24 * hour;

/** Encode local calendar fields as UTC numbers for civil date arithmetic.
 * No host timezone or elapsed-day arithmetic participates in the schedule. */
function localMinutes(timezone: string) {
  const formatter = new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit",
  });
  return (at: number) => {
    const parts = formatter.formatToParts(at);
    const part = (key: Intl.DateTimeFormatPartTypes) => Number(parts.find(p => p.type === key)?.value);
    return Date.UTC(part("year"), part("month") - 1, part("day"), part("hour"), part("minute"));
  };
}

/** Get the offsets on either side of this date. Round-trip every candidate:
 * some local minutes do not exist, others occur twice (including half-hour
 * transitions). A repeated local slot belongs to its first instant only. */
function firstInstant(slot: number, local: (at: number) => number) {
  const offsets = new Set<number>();
  for (const sample of [slot - 36 * hour, slot, slot + 36 * hour]) offsets.add(local(sample) - sample);
  let first: number | undefined;
  for (const offset of offsets) {
    const at = slot - offset;
    if (local(at) === slot && (first === undefined || at < first)) first = at;
  }
  return first;
}

export function nextTick(t: Trigger, now: number) {
  if (t.kind !== "time") return undefined;
  const [h, m] = t.time.split(":").map(Number);
  const local = localMinutes(t.timezone);
  const start = local(now);
  const hourly = t.frequency === "hourly";
  const step = hourly ? hour : day;
  let slot = Math.floor(start / step) * step + (hourly ? 0 : h * hour) + m * minute;
  if (slot <= start) slot += step;
  // Include a second Monday even if the first one falls in a missing hour.
  for (; slot <= start + 15 * day; slot += step) {
    const weekday = new Date(slot).getUTCDay();
    if (t.frequency === "weekdays" && (weekday === 0 || weekday === 6)) continue;
    if (t.frequency === "weekly" && weekday !== 1) continue;
    const at = firstInstant(slot, local);
    if (at !== undefined && at > now) return at;
  }
  throw new StudioError("No next occurrence");
}
