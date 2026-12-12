import { useCallback, useEffect, useMemo, useState } from "react";
import type { SessionFlags } from "@/lib/session-flags";
import type { FlatTask, indexTaskTree } from "@/lib/sidebar-tree-window";
import { activityDay } from "./activity-view/activity-rows";

type TaskGroup = { key: string; date?: number; rows: FlatTask[] };
type Item = { key: string; group: TaskGroup; row?: FlatTask };
type TaskIndex = ReturnType<typeof indexTaskTree>;
export type ProjectDayContext = { today: Date; recordSelectionChange: (id: string | null) => boolean };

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
      const key = "heading:" + (date ?? "pinned");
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

export function taskWindowItems(groups: TaskGroup[], collapsed: ReadonlySet<string>, visibleCount: number): Item[] {
  const result: Item[] = [];
  let remaining = visibleCount;
  for (const group of groups) {
    // A collapsed group immediately after a full page must remain reachable
    // even if no more visible sessions exist to trigger "show more".
    const folded = collapsed.has(group.key);
    if (!remaining && !folded) break;
    if (group.key) result.push({ key: group.key, group });
    if (folded) continue;
    for (const row of group.rows) {
      if (!remaining) return result;
      result.push({ key: row.session.id, group, row });
      remaining--;
    }
  }
  return result;
}

function readCollapsed(key: string | null): Set<string> {
  if (key) {
    try {
      const stored = JSON.parse(localStorage.getItem(key) ?? "[]");
      if (Array.isArray(stored)) return new Set(stored.filter(value => typeof value === "string"));
    } catch { /* Optional preference. */ }
  }
  return new Set();
}

export function useProjectSessionDays(rows: FlatTask[], index: TaskIndex, flags: SessionFlags, scope: string,
  groupByDay: ProjectDayContext | undefined, selectedId: string | null, visibleCount: number) {
  const recordSelectionChange = groupByDay?.recordSelectionChange;
  const projectScope = groupByDay ? scope : null;
  const storageKey = projectScope && "piora:collapsed-session-days:v1:" + projectScope;
  const [collapsed, setCollapsed] = useState(() => readCollapsed(storageKey));
  const days = useMemo(() => projectScope ? projectTreeDays(index.children) : null, [projectScope, index]);
  const groups = useMemo(() => days ? groupProjectRows(rows, flags, days) : [{ key: "", rows }],
    [days, rows, flags]);
  const toggleDay = useCallback((key: string) => {
    if (!storageKey) return;
    const next = new Set(collapsed);
    if (next.has(key)) next.delete(key); else next.add(key);
    setCollapsed(next);
    try { localStorage.setItem(storageKey, JSON.stringify([...next])); } catch { /* Optional preference. */ }
  }, [collapsed, storageKey]);

  useEffect(() => {
    if (!recordSelectionChange) return;
    if (!selectedId || !index.parents.has(selectedId)) { recordSelectionChange(null); return; }
    if (!collapsed.size) { recordSelectionChange(selectedId); return; }
    // A search result can arrive before its ancestors have opened.
    const target = groups.find(group => group.rows.some(row => row.session.id === selectedId));
    if (target && recordSelectionChange(selectedId) && collapsed.has(target.key)) toggleDay(target.key);
  }, [recordSelectionChange, index, groups, selectedId, collapsed, toggleDay]);

  const allRows = useMemo(() => projectScope
    ? groups.flatMap(group => collapsed.has(group.key) ? [] : group.rows)
    : rows, [groups, rows, collapsed, projectScope]);
  const items = useMemo(() => taskWindowItems(groups, collapsed, visibleCount), [groups, visibleCount, collapsed]);
  return { allRows, items, collapsed, toggleDay };
}
