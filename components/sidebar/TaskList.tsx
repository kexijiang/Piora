"use client";

import { useCallback, useEffect, useId, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent } from "react";
import { useI18n } from "@/hooks/useI18n";
import type { SessionFlags } from "@/lib/session-flags";
import type { SessionInfo } from "@/lib/types";
import type { SessionTreeNode } from "@/lib/session-project-groups";
import { flattenTaskWindow, indexTaskTree, taskAncestorIds, type FlatTask } from "@/lib/sidebar-tree-window";
import { VirtualList, type VirtualListHandle } from "../VirtualList";
import styles from "../SessionSidebar.module.css";
import { AliIcon } from "../AliIcon";
import { TaskRow } from "./TaskRow";
import { SubagentTreeRows } from "./SubagentTreeRows";
import { useProjectSessionDays, type ProjectDayContext } from "./useProjectSessionDays";
import { activityDateLabel } from "./activity-view/activity-rows";
import activityStyles from "./activity-view/SidebarActivity.module.css";
import type { SessionMoveTarget } from "./TaskContextMenu";

interface CommonProps {
  selectedSessionId: string | null;
  runningSessionIds: Set<string>;
  unreadSessionIds: Set<string>;
  moveTargets: SessionMoveTarget[];
  flags: SessionFlags;
  onSelectSession: (session: SessionInfo) => void;
  onRenamed?: () => void;
  onSessionDeleted?: (session: SessionInfo, sessionIds?: string[]) => void;
  onFlagChange?: (session: SessionInfo, patch: { pinned?: boolean; archived?: boolean }) => void;
  onDuplicate?: (session: SessionInfo) => void;
  onMarkUnread: (session: SessionInfo) => void;
  onMoveSession: (session: SessionInfo, target: SessionMoveTarget) => Promise<void>;
  sessionOrder: readonly string[];
}

const SESSION_DRAG_MOVE_THRESHOLD = 7;
const estimateTask = (key: string) => key.startsWith("heading:") ? 28 : 35;

interface SessionDragState {
  sourceId: string;
  sourceScope: string;
  targetId: string | null;
  blockedId?: string;
  position: "before" | "after";
}

export function TaskList({ nodes, scope, pageSize, groupByDay, reorderable = true, onReorderSessions, onSelectSession: selectSession, ...props }: CommonProps & {
  nodes: SessionTreeNode[];
  scope: string;
  pageSize?: number;
  groupByDay?: ProjectDayContext;
  reorderable?: boolean;
  onReorderSessions: (sourceId: string, targetId: string, position: "before" | "after") => void;
}) {
  const { t, locale } = useI18n();
  const treeId = useId();
  const storageKey = "piora:expanded-branches:v1:" + scope;
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());
  const [visibleCount, setVisibleCount] = useState(pageSize ?? Infinity);
  const collapsedSelectionRef = useRef<{ scope: string; selected: string | null } | null>(null);
  useEffect(() => {
    collapsedSelectionRef.current = null;
    setVisibleCount(pageSize ?? Infinity);
  }, [pageSize, scope]);
  const index = useMemo(() => indexTaskTree(nodes, props.flags, props.sessionOrder), [nodes, props.flags, props.sessionOrder]);
  const ancestors = useMemo(() => taskAncestorIds(index.parents, props.selectedSessionId), [index, props.selectedSessionId]);
  const ancestorKey = JSON.stringify(ancestors);
  const listRef = useRef<VirtualListHandle>(null);
  useEffect(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(storageKey) ?? "[]");
      setExpanded(new Set(Array.isArray(saved) ? saved.filter((id) => typeof id === "string") : []));
    } catch { setExpanded(new Set()); }
  }, [storageKey]);
  useEffect(() => {
    const parents = JSON.parse(ancestorKey) as string[];
    setExpanded((current) => parents.some((id) => !current.has(id)) ? new Set([...current, ...parents]) : current);
  }, [ancestorKey, props.selectedSessionId, storageKey]);
  const toggleExpanded = useCallback((id: string) => {
    setExpanded((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id); else next.add(id);
      try { localStorage.setItem(storageKey, JSON.stringify([...next])); } catch { /* Optional preference. */ }
      return next;
    });
  }, [storageKey]);
  const flat = useMemo(() => flattenTaskWindow(index, expanded), [index, expanded]);
  const { allRows, items, collapsed: collapsedDays, toggleDay } = useProjectSessionDays(
    flat, index, props.flags, scope, groupByDay, props.selectedSessionId, visibleCount,
  );
  useEffect(() => {
    // Search and restored selections can point beyond the currently shown batch.
    // An explicit "show fewer" must survive catalog refreshes even when the
    // current chat is outside the five-row preview. A new selection reveals it.
    const collapsed = collapsedSelectionRef.current;
    if (collapsed && (collapsed.scope !== scope || collapsed.selected !== props.selectedSessionId)) collapsedSelectionRef.current = null;
    if (!pageSize || !props.selectedSessionId || collapsedSelectionRef.current) return;
    const selectedIndex = allRows.findIndex(row => row.session.id === props.selectedSessionId);
    if (selectedIndex < 0) return;
    const required = Math.ceil((selectedIndex + 1) / pageSize) * pageSize;
    setVisibleCount(current => Math.max(current, required));
  }, [allRows, pageSize, props.selectedSessionId, scope]);
  const virtualKeys = useMemo(() => items.map(item => item.key), [items]);
  const keys = useMemo(() => items.flatMap(item => item.row ? [item.key] : []), [items]);
  const lastRevealed = useRef<string | null>(null);
  const onSelectSession = useCallback((session: SessionInfo) => {
    // Direct selection already targets a visible row. Keep its position instead
    // of re-centering it when the selected-session effect runs.
    lastRevealed.current = session.id;
    listRef.current?.cancelNavigation();
    selectSession(session);
  }, [selectSession]);
  useEffect(() => {
    const selected = props.selectedSessionId;
    if (selected && selected !== lastRevealed.current && keys.includes(selected)) {
      listRef.current?.scrollToKey(selected);
      lastRevealed.current = selected;
    } else if (!selected) lastRevealed.current = null;
  }, [keys, props.selectedSessionId]);
  const candidateRef = useRef<{ pointerId: number; session: SessionInfo; scope: string; x: number; y: number; moved: boolean; scroll: HTMLElement | null; element: HTMLElement } | null>(null);
  const dragRef = useRef<SessionDragState | null>(null);
  const suppressClickRef = useRef<{ sessionId: string; until: number } | null>(null);
  const previousBodyStyleRef = useRef<{ cursor: string; userSelect: string } | null>(null);
  const [dragState, setDragState] = useState<SessionDragState | null>(null);

  const stopDragging = useCallback(() => {
    const candidate = candidateRef.current;
    if (candidate?.element.hasPointerCapture(candidate.pointerId)) {
      candidate.element.releasePointerCapture(candidate.pointerId);
    }
    candidateRef.current = null;
    dragRef.current = null;
    setDragState(null);
    if (previousBodyStyleRef.current) {
      document.body.style.cursor = previousBodyStyleRef.current.cursor;
      document.body.style.userSelect = previousBodyStyleRef.current.userSelect;
      previousBodyStyleRef.current = null;
    }
  }, []);

  const handlePointerMove = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
    const candidate = candidateRef.current;
    if (!candidate || event.pointerId !== candidate.pointerId) return;
    event.stopPropagation();
    const activeDrag = dragRef.current;
    if (!activeDrag) return;
    if (!candidate.moved && Math.hypot(event.clientX - candidate.x, event.clientY - candidate.y) < SESSION_DRAG_MOVE_THRESHOLD) return;
    candidate.moved = true;

    event.preventDefault();
    const scroll = candidate.scroll;
    if (scroll) {
      const bounds = scroll.getBoundingClientRect();
      if (event.clientY < bounds.top + 32) scroll.scrollTop -= 12;
      else if (event.clientY > bounds.bottom - 32) scroll.scrollTop += 12;
    }

    const element = document.elementFromPoint(event.clientX, event.clientY);
    const target = element?.closest<HTMLElement>("[data-session-drag-id]");
    const targetId = target?.dataset.sessionDragId ?? null;
    const targetScope = target?.dataset.sessionDragScope ?? null;
    if (!target || !targetId || targetId === activeDrag.sourceId || targetScope !== activeDrag.sourceScope) {
      const day = target?.closest<HTMLElement>("[data-session-day]")?.dataset.sessionDay;
      const blockedId = day && targetId && target?.closest("[role=tree]") === candidate.element.closest("[role=tree]")
        && day !== candidate.element.closest<HTMLElement>("[data-session-day]")?.dataset.sessionDay ? targetId : undefined;
      if (activeDrag.targetId !== null || activeDrag.blockedId !== blockedId) {
        const next = { ...activeDrag, targetId: null, blockedId };
        dragRef.current = next;
        setDragState(next);
      }
      return;
    }
    const row = target.querySelector<HTMLElement>(":scope > [data-session-drag-row]");
    const rect = (row ?? target).getBoundingClientRect();
    const position = event.clientY < rect.top + rect.height / 2 ? "before" : "after";
    if (activeDrag.targetId !== targetId || activeDrag.position !== position) {
      const next: SessionDragState = { ...activeDrag, targetId, position, blockedId: undefined };
      dragRef.current = next;
      setDragState(next);
    }
  }, []);

  const finishPointer = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
    const candidate = candidateRef.current;
    if (!candidate || event.pointerId !== candidate.pointerId) return;
    event.stopPropagation();
    const activeDrag = dragRef.current;
    if (activeDrag && candidate.moved) {
      suppressClickRef.current = { sessionId: activeDrag.sourceId, until: Date.now() + 500 };
      if (event.type === "pointerup" && activeDrag.targetId) {
        onReorderSessions(activeDrag.sourceId, activeDrag.targetId, activeDrag.position);
      }
    } else if (event.type === "pointerup") {
      // Pointer capture keeps dragging reliable, but it retargets the
      // browser's synthesized click to this outer wrapper. Select explicitly on
      // a short release, then consume only that one retargeted click below.
      suppressClickRef.current = { sessionId: candidate.session.id, until: Date.now() + 500 };
      onSelectSession(candidate.session);
    }
    stopDragging();
  }, [onReorderSessions, onSelectSession, stopDragging]);

  useEffect(() => stopDragging, [stopDragging]);

  const beginSessionDrag = useCallback((session: SessionInfo, sourceScope: string, event: ReactPointerEvent<HTMLDivElement>) => {
    if (!reorderable) return;
    if (!event.isPrimary || event.button !== 0) return;
    if ((event.target as Element).closest("button, input, textarea, select, a, [role='menu'], [data-session-drag-ignore]")) return;
    event.stopPropagation();
    suppressClickRef.current = null;
    event.currentTarget.setPointerCapture(event.pointerId);
    candidateRef.current = {
      pointerId: event.pointerId,
      session,
      scope: sourceScope,
      x: event.clientX,
      y: event.clientY,
      moved: false,
      scroll: event.currentTarget.closest<HTMLElement>("[data-session-drag-scroll]"),
      element: event.currentTarget,
    };
    const next: SessionDragState = { sourceId: session.id, sourceScope, targetId: null, position: "after" };
    dragRef.current = next;
    setDragState(next);
    previousBodyStyleRef.current = { cursor: document.body.style.cursor, userSelect: document.body.style.userSelect };
    document.body.style.cursor = "grabbing";
    document.body.style.userSelect = "none";
    window.getSelection()?.removeAllRanges();
  }, [reorderable]);

  const suppressSessionClick = useCallback((sessionId: string, event: ReactMouseEvent<HTMLElement>) => {
    const suppressed = suppressClickRef.current;
    if (!suppressed || suppressed.sessionId !== sessionId || Date.now() > suppressed.until) return;
    suppressClickRef.current = null;
    event.preventDefault();
    event.stopPropagation();
  }, []);

  const navigateRow = (row: FlatTask, event: KeyboardEvent<HTMLDivElement>) => {
    if (event.target !== event.currentTarget) return;
    const position = keys.indexOf(row.session.id);
    let target: string | undefined;
    if (event.key === "ArrowDown") target = keys[Math.min(keys.length - 1, position + 1)];
    else if (event.key === "ArrowUp") target = keys[Math.max(0, position - 1)];
    else if (event.key === "Home") target = keys[0];
    else if (event.key === "End") target = keys.at(-1);
    else if (event.key === "ArrowRight" && row.hasChildren && row.collapsed) toggleExpanded(row.session.id);
    else if (event.key === "ArrowLeft") {
      if (row.hasChildren && !row.collapsed) toggleExpanded(row.session.id);
      else target = row.parentId ?? undefined;
    } else if (event.key === "Enter" || event.key === " ") onSelectSession(row.session);
    else return;
    event.preventDefault();
    if (target) {
      listRef.current?.scrollToKey(target);
      requestAnimationFrame(() => document.querySelector<HTMLElement>(`[data-session-drag-id="${CSS.escape(target!)}"]`)?.focus({ preventScroll: true }));
    }
  };
  return <div>
    <div id={treeId} role="tree" aria-label={t("sidebar.chats")}>
      <VirtualList keys={virtualKeys} estimate={estimateTask} handleRef={listRef} pinnedKeys={dragState ? [dragState.sourceId] : []} renderItem={(_key, index) => {
        const { row, group } = items[index];
        if (!row) {
          const pinned = group.date === undefined;
          const folded = collapsedDays.has(group.key);
          return <h3 className={`${activityStyles.heading} ${activityStyles.projectHeading}`} data-activity-group={pinned ? "pinned" : "date"}>
            <button type="button" aria-expanded={!folded} onClick={() => {
              if (folded && pageSize && keys.length === visibleCount && !items.slice(index + 1).some(item => item.row)) {
                setVisibleCount(current => current + pageSize);
              }
              toggleDay(group.key);
            }}>
              <AliIcon name={folded ? "chevron-right" : "chevron-down"} size={12} />
              {pinned ? t("activity.pinned") : activityDateLabel(group.date!, groupByDay!.today, locale, t("activity.today"), t("activity.yesterday"))}
            </button>
          </h3>;
        }
        const dragScope = group.key ? scope + ":" + group.key : scope;
        return <div role="none" data-session-tree-block data-session-day={group.key || undefined} className={styles.sessionTreeBlock}>
          <SessionTreeItem row={row} scope={dragScope + ":" + (row.parentId ?? "root") + ":" + (props.flags[row.session.id]?.pinned ? "pinned" : "regular")}
            dragState={dragState} onToggleCollapse={toggleExpanded} onKeyDown={(event) => navigateRow(row, event)}
            onPointerDown={beginSessionDrag} onPointerMove={handlePointerMove} onPointerEnd={finishPointer}
            onClickCapture={suppressSessionClick} onSelectSession={onSelectSession} {...props} />
          <SubagentTreeRows row={row} />
          {dragState?.blockedId === row.session.id && <span className={styles.sessionDayDragNotice} role="status">{t("sidebar.sameDayDragOnly")}</span>}
        </div>;
      }} />
    </div>
    {pageSize && allRows.length > pageSize ? <button type="button" className={styles.sessionShowMore} aria-controls={treeId} aria-expanded={visibleCount >= allRows.length} onClick={() => {
      if (visibleCount < allRows.length) setVisibleCount(current => current + pageSize);
      else {
        collapsedSelectionRef.current = { scope, selected: props.selectedSessionId };
        setVisibleCount(pageSize);
      }
    }}>
      <AliIcon name="chevron-right" size={12} className={visibleCount < allRows.length ? styles.sessionShowMoreChevron : styles.sessionShowLessChevron} />
      {visibleCount < allRows.length ? t("sidebar.showMoreSessions", { count: Math.min(pageSize, allRows.length - visibleCount) }) : t("sidebar.showFewerSessions")}
    </button> : null}
  </div>;
}

export function SessionTreeItem({ row, scope, dragState, onPointerDown, onPointerMove, onPointerEnd, onClickCapture, onToggleCollapse, onKeyDown, ...props }: CommonProps & {
  row: FlatTask;
  onToggleCollapse: (id: string) => void;
  onKeyDown: (event: KeyboardEvent<HTMLDivElement>) => void;
  scope: string;
  dragState: SessionDragState | null;
  onPointerDown: (session: SessionInfo, scope: string, event: ReactPointerEvent<HTMLDivElement>) => void;
  onPointerMove: (event: ReactPointerEvent<HTMLDivElement>) => void;
  onPointerEnd: (event: ReactPointerEvent<HTMLDivElement>) => void;
  onClickCapture: (sessionId: string, event: ReactMouseEvent<HTMLElement>) => void;
}) {
  const { session, depth, collapsed, hasChildren } = row;
  const [menuAnchor, setMenuAnchor] = useState<{ x: number; y: number } | null>(null);
  const closeMenu = useCallback(() => setMenuAnchor(null), []);
  const flag = props.flags[session.id] ?? {};
  const { onSelectSession: selectSession, onFlagChange: changeFlag, onDuplicate: duplicateSession } = props;
  const handleSelectSession = useCallback(() => selectSession(session), [session, selectSession]);
  const handleToggleCollapse = useCallback(() => onToggleCollapse(session.id), [onToggleCollapse, session.id]);
  const handleTogglePinned = useCallback(
    () => changeFlag?.(session, { pinned: !flag.pinned }),
    [changeFlag, flag.pinned, session],
  );
  const handleToggleArchived = useCallback(
    () => changeFlag?.(session, { archived: true }),
    [changeFlag, session],
  );
  const handleDuplicate = useCallback(() => duplicateSession?.(session), [duplicateSession, session]);

  return (
    <div
      className={`${styles.sessionDragItem}${dragState?.sourceId === session.id ? ` ${styles.sessionDragging}` : ""}${dragState?.targetId === session.id && dragState.position === "before" ? ` ${styles.sessionDropBefore}` : ""}${dragState?.targetId === session.id && dragState.position === "after" ? ` ${styles.sessionDropAfter}` : ""}`}
      data-session-drag-id={session.id}
      role="treeitem"
      tabIndex={0}
      aria-label={session.name || session.firstMessage || session.id}
      aria-level={depth + 1}
      aria-selected={session.id === props.selectedSessionId}
      aria-expanded={hasChildren ? !collapsed : undefined}
      onKeyDown={(event) => {
        if (event.target === event.currentTarget && (event.key === "ContextMenu" || (event.shiftKey && event.key === "F10"))) {
          event.preventDefault();
          const rect = event.currentTarget.getBoundingClientRect();
          setMenuAnchor({ x: rect.left + 20, y: rect.bottom });
          return;
        }
        onKeyDown(event);
      }}
      onContextMenu={(event) => {
        if (!event.currentTarget.contains(event.target as Node)) return;
        event.preventDefault();
        event.currentTarget.focus({ preventScroll: true });
        setMenuAnchor({ x: event.clientX, y: event.clientY });
      }}
      data-session-drag-scope={scope}
      onPointerDown={(event) => onPointerDown(session, scope, event)}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerEnd}
      onPointerCancel={onPointerEnd}
      onClickCapture={(event) => onClickCapture(session.id, event)}
    >
      <div data-session-drag-row style={{ position: "relative" }}>
        {depth > 0 && <div aria-hidden="true" style={{ position: "absolute", left: Math.min(depth, 6) * 12 + 6, top: 0, bottom: 0, width: 1, background: "var(--border)", pointerEvents: "none" }} />}
        <TaskRow
          session={session}
          isSelected={session.id === props.selectedSessionId}
          isRunning={props.runningSessionIds.has(session.id)}
          isUnread={props.unreadSessionIds.has(session.id)}
          moveTargets={props.moveTargets.filter((target) => target.projectRoot !== (session.projectRoot ?? session.cwd))}
          menuAnchor={menuAnchor}
          onCloseMenu={closeMenu}
          onClick={handleSelectSession}
          onRenamed={props.onRenamed}
          onDeleted={props.onSessionDeleted}
          depth={Math.min(depth, 6)}
          hasChildren={hasChildren}
          collapsed={collapsed}
          onToggleCollapse={handleToggleCollapse}
          pinned={Boolean(flag.pinned)}
          archived={false}
          onTogglePinned={handleTogglePinned}
          onToggleArchived={handleToggleArchived}
          onDuplicate={handleDuplicate}
          onMarkUnread={() => props.onMarkUnread(session)}
          onMoveSession={(target) => props.onMoveSession(session, target)}
        />
      </div>

    </div>
  );
}
