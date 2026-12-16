import { useMemo } from "react";
import type { SessionFlags } from "@/lib/session-flags";
import type { FlatTask, indexTaskTree } from "@/lib/sidebar-tree-window";
import { activityDay } from "./activity-view/activity-rows";

type TaskGroup = { key: string; date?: number; rows: FlatTask[] };
type Item = { key: string; date: number; row?: undefined } | { key: string; day?: string; row: FlatTask };
type TaskIndex = ReturnType<typeof indexTaskTree>;

// Match buildSessionTree's latest-activity order even for collapsed forks.
export function projectTreeDays(children: TaskIndex["children"]) {
  const days = new Map<string, number>();
  for (const root of children.get(null) ?? []) {
    const pending = [root];
    let day = -Infinity;
    while (pending.length) {
      const session = pending.pop()!;
      day = Math.max(day, activityDay(session));
      for (const child of children.get(session.id) ?? []) pending.push(child);
    }
    days.set(root.id, day);
  }
  return days;
}

// Start a group only at a root. The flattened tree is depth-first, so newer
// forks and pinned children always stay directly beneath their own parent.
export function groupProjectRows(rows: FlatTask[], flags: SessionFlags, days: Map<string, number>): TaskGroup[] {
  const groups = new Map<string, TaskGroup>();
  let current: TaskGroup | undefined;
  for (const row of rows) {
    if (!current || row.depth === 0) {
      const date = flags[row.session.id]?.pinned ? undefined : days.get(row.session.id) ?? activityDay(row.session);
      const key = date === undefined ? "pinned" : "heading:" + date;
      current = groups.get(key);
      if (!current) {
        current = { key, date, rows: [] };
        groups.set(key, current);
      }
    }
    current.rows.push(row);
  }
  return [...groups.values()].sort((a, b) => (b.date ?? Infinity) - (a.date ?? Infinity));
}

export function taskWindowItems(groups: TaskGroup[], visibleCount: number): Item[] {
  const result: Item[] = [];
  let remaining = visibleCount;
  for (const group of groups) {
    if (!remaining) break;
    // Pins share a drag scope but have no heading. Only session rows count toward a page.
    if (group.date !== undefined) result.push({ key: group.key, date: group.date });
    for (const row of group.rows) {
      if (!remaining) return result;
      result.push({ key: row.session.id, day: group.key || undefined, row });
      remaining--;
    }
  }
  return result;
}

export function useProjectSessionDays(rows: FlatTask[], index: TaskIndex, flags: SessionFlags, groupByDay: boolean, visibleCount: number) {
  const days = useMemo(() => groupByDay ? projectTreeDays(index.children) : null, [groupByDay, index]);
  const groups = useMemo(() => days ? groupProjectRows(rows, flags, days) : [{ key: "", rows }],
    [days, rows, flags]);
  const allRows = useMemo(() => groupByDay ? groups.flatMap(group => group.rows) : rows, [groups, rows, groupByDay]);
  const items = useMemo(() => taskWindowItems(groups, visibleCount), [groups, visibleCount]);
  return { allRows, items };
}
