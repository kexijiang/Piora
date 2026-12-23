"use client";

import { memo, useCallback, useEffect, useRef, useState } from "react";
import { confirmSessionDeletion } from "../confirm-session-deletion";
import { requestSessionDeletion } from "@/lib/session-delete-client";
import { useI18n } from "@/hooks/useI18n";
import { useTaskStatus } from "@/hooks/useTaskStatus";
import {
  STATUS_PRESENTATION,
  getTaskStatusPresentationKey,
  type TaskStatus,
} from "@/lib/task-status";
import type { SessionInfo } from "@/lib/types";
import { IdentityAvatar } from "../identities/IdentityAvatar";
import { AliIcon } from "../AliIcon";
import { cancelSessionPrefetch, prefetchSession } from "@/lib/session-prefetch";
import { TaskContextMenu, type SessionMoveTarget } from "./TaskContextMenu";
import { TaskRenameDialog } from "./TaskRenameDialog";
import menuStyles from "./SidebarMenu.module.css";
import styles from "./TaskRow.module.css";

export function TaskStatusIndicator({ status }: { status: TaskStatus }) {
  const { t } = useI18n();
  const presentationKey = getTaskStatusPresentationKey(status);
  if (presentationKey === "none") return null;
  const presentation = STATUS_PRESENTATION[presentationKey];
  const label = t(presentation.i18nKey);
  const color = `var(${presentation.colorVar})`;
  const spinning = presentationKey === "running";

  return (
    <span
      title={label}
      aria-label={label}
      style={{
        width: 14,
        height: 14,
        display: "inline-flex",
        alignItems: "center",
        justifyContent: "center",
        flexShrink: 0,
        color,
      }}
    >
      {spinning ? (
        <span className="sidebar-running-spinner" aria-hidden="true" />
      ) : (
        <svg width="14" height="14" viewBox="0 0 14 14" fill="none" aria-hidden="true" style={{ display: "block" }}>
          <circle cx="7" cy="7" r={presentationKey === "unread" ? 2.5 : 3} fill="currentColor" />
          {presentationKey === "unread" ? (
            <circle cx="7" cy="7" r="5" stroke="currentColor" strokeWidth="1.25" opacity="0.38" />
          ) : null}
        </svg>
      )}
    </span>
  );
}

export function RunningSessionIndicator() {
  return <TaskStatusIndicator status={{ lifecycle: "active", runtime: "running", attention: "none" }} />;
}

export function UnreadSessionIndicator() {
  return <TaskStatusIndicator status={{ lifecycle: "active", runtime: "idle", attention: "unread" }} />;
}

export const TaskRow = memo(function TaskRow({
  session,
  isSelected,
  isRunning,
  isUnread,
  onClick,
  onRenamed,
  onDeleted,
  depth = 0,
  hasChildren = false,
  collapsed = false,
  onToggleCollapse,
  pinned = false,
  archived = false,
  onTogglePinned,
  onToggleArchived,
  onDuplicate,
  moveTargets,
  menuAnchor,
  onCloseMenu,
  onMarkUnread,
  onMoveSession,
}: {
  session: SessionInfo;
  isSelected: boolean;
  isRunning?: boolean;
  isUnread?: boolean;
  onClick: () => void;
  onRenamed?: () => void;
  onDeleted?: (session: SessionInfo, sessionIds?: string[]) => void;
  depth?: number;
  hasChildren?: boolean;
  collapsed?: boolean;
  onToggleCollapse?: () => void;
  pinned?: boolean;
  archived?: boolean;
  onTogglePinned?: () => void;
  onToggleArchived?: () => void;
  onDuplicate?: () => void;
  moveTargets: SessionMoveTarget[];
  menuAnchor: { x: number; y: number } | null;
  onCloseMenu: () => void;
  onMarkUnread: () => void;
  onMoveSession: (target: SessionMoveTarget) => Promise<void>;
}) {
  const { t } = useI18n();
  const [hovered, setHovered] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);
  const rowRef = useRef<HTMLDivElement>(null);
  const titleViewportRef = useRef<HTMLSpanElement>(null);
  const titleTextRef = useRef<HTMLSpanElement>(null);
  const prefetchTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const taskStatus = useTaskStatus({
    sessionId: session.id,
    isViewing: isSelected,
    hasUnreadResult: Boolean(isUnread),
    fallbackRuntime: isRunning ? "running" : "idle",
  });
  const taskStatusPresentationKey = getTaskStatusPresentationKey(taskStatus);
  const title = session.name || session.firstMessage || t("sidebar.newConversation");
  const topic = session.identity && session.messageCount > 0 && session.name === session.identity.name
    ? session.firstMessage.trim().split("\n")[0] : "";
  const displayTitle = topic ? title + " · " + topic : title;

  useEffect(() => {
    const viewport = titleViewportRef.current;
    const text = titleTextRef.current;
    if (!isSelected || !viewport || !text) return;
    const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
    let animation: Animation | undefined;
    let lastMeasurement = "";
    const update = () => {
      const distance = Math.max(0, Math.ceil(text.scrollWidth - viewport.getBoundingClientRect().width));
      const measurement = `${distance}:${reducedMotion.matches}`;
      if (measurement === lastMeasurement) return;
      lastMeasurement = measurement;
      animation?.cancel();
      delete viewport.dataset.scrolling;
      if (distance <= 1 || reducedMotion.matches) return;
      viewport.dataset.scrolling = "true";
      const travel = Math.max(1_000, distance / 24 * 1_000);
      const duration = 1_500 + travel + 2_000;
      animation = text.animate([
        { transform: "translateX(0)", offset: 0 },
        { transform: "translateX(0)", offset: 1_500 / duration },
        { transform: `translateX(-${distance}px)`, offset: (1_500 + travel) / duration },
        { transform: `translateX(-${distance}px)`, offset: 1 },
      ], { duration, iterations: Infinity, easing: "linear" });
    };
    const observer = new ResizeObserver(update);
    observer.observe(viewport);
    observer.observe(text);
    reducedMotion.addEventListener("change", update);
    update();
    return () => {
      observer.disconnect();
      reducedMotion.removeEventListener("change", update);
      animation?.cancel();
      delete viewport.dataset.scrolling;
    };
  }, [isSelected, displayTitle]);

  useEffect(() => () => {
    if (prefetchTimerRef.current) clearTimeout(prefetchTimerRef.current);
    cancelSessionPrefetch(session.id);
  }, [session.id]);

  const performDelete = useCallback(async () => {
    if (deleting) return;
    setDeleting(true);
    setDeleteError(null);
    try {
      const expectedIds = await confirmSessionDeletion(session.id, displayTitle, t);
      if (!expectedIds) return;
      const result = await requestSessionDeletion(session.id, expectedIds);
      onDeleted?.(session, result.sessionIds);
    } catch (error) {
      setDeleteError(error instanceof Error ? error.message : String(error));
    } finally {
      setDeleting(false);
    }
  }, [deleting, displayTitle, onDeleted, session, t]);

  const handleDeleteClick = useCallback((event: React.MouseEvent) => {
    event.stopPropagation();
    void performDelete();
  }, [performDelete]);

  const itemHeight = "max(31px, calc(var(--text-sm) + 16px))";
  const rowBackground = isSelected ? "var(--bg-selected)" : hovered ? "var(--bg-hover)" : "transparent";
  const actionsVisible = hovered && !menuAnchor && !renaming;
  const actionCount = 1 + Number(Boolean(onTogglePinned)) + Number(Boolean(onToggleArchived));
  const actionWidth = 14 + actionCount * 23 + (actionCount - 1) * 4;

  return (
    <>
      <div
        ref={rowRef}
        className={`sidebar-session-row${isSelected ? " is-selected" : ""}`}
        onClick={deleting || renaming ? undefined : onClick}
        onMouseEnter={() => {
          setHovered(true);
          if (!isSelected && !isRunning) {
            if (prefetchTimerRef.current) clearTimeout(prefetchTimerRef.current);
            prefetchTimerRef.current = setTimeout(() => {
              prefetchTimerRef.current = null;
              prefetchSession(session);
            }, 200);
          }
        }}
        onPointerDown={() => {
          if (prefetchTimerRef.current) {
            clearTimeout(prefetchTimerRef.current);
            prefetchTimerRef.current = null;
          }
          if (!isSelected && !isRunning) prefetchSession(session, { keepOnMouseLeave: true });
        }}
        onMouseLeave={() => {
          setHovered(false);
          if (prefetchTimerRef.current) {
            clearTimeout(prefetchTimerRef.current);
            prefetchTimerRef.current = null;
          }
          cancelSessionPrefetch(session.id);
        }}
        style={{
          position: "relative",
          height: deleteError ? "auto" : itemHeight,
          minHeight: itemHeight,
          flexWrap: deleteError ? "wrap" : "nowrap",
          width: "calc(100% - 12px)",
          margin: "2px 6px",
          boxSizing: "border-box",
          display: "flex",
          alignItems: "center",
          paddingLeft: depth > 0 ? depth * 12 + 8 : 8,
          paddingRight: 5,
          cursor: deleting || renaming ? "default" : "pointer",
          background: rowBackground,
          border: "1px solid transparent",
          borderRadius: "var(--radius-control)",
          transition: "background 0.1s, border-color 0.1s",
          opacity: deleting ? 0.5 : 1,
          gap: 6,
          overflow: "hidden",
        }}
      >
        {deleteError && <span role="alert" className={styles.mutationError}>{t("trash.failed", { error: deleteError })}</span>}
        {depth > 0 ? <AliIcon name="fork" size={10} style={{ color: "var(--text-dim)" }} /> : null}
        {session.identity && <IdentityAvatar tone={session.identity.tone} size={20}/>}
        <div style={{ flex: 1, minWidth: 0 }}>
          <div
            style={{ display: "flex", alignItems: "center", gap: 5, minWidth: 0, marginRight: actionsVisible ? actionWidth : 0, fontSize: "var(--text-sm)", fontWeight: isSelected ? 500 : 400, lineHeight: 1.4, color: "var(--text)" }}
            title={displayTitle}
          >
            <span ref={titleViewportRef} className={styles.titleViewport}>
              <span ref={titleTextRef} className={styles.titleText}>{displayTitle}</span>
            </span>
          </div>
        </div>

        {pinned && !actionsVisible ? (
          <span title={t("sidebar.pinned")} aria-label={t("sidebar.pinned")} style={{ color: "var(--accent)", display: "inline-flex", flexShrink: 0 }}>
            <AliIcon name="pushpin" size={11} className={menuStyles.tiltedPin} />
          </span>
        ) : null}

        {taskStatus.activeGoal ? (
          <span
            title={t("workflow.goal.active")}
            aria-label={t("workflow.goal.active")}
            data-testid="sidebar-active-goal-badge"
            style={{ color: "var(--accent)", display: "inline-flex", flexShrink: 0 }}
          >
            <AliIcon name="target" size={12} />
          </span>
        ) : null}

        {taskStatusPresentationKey !== "none" ? (
          <TaskStatusIndicator status={taskStatus} />
        ) : null}
        {taskStatusPresentationKey === "none" && (taskStatus.runningBackgroundTaskCount ?? 0) > 0 ? (
          <span
            title={t("backgroundTask.sidebarRunning", { count: taskStatus.runningBackgroundTaskCount ?? 1 })}
            aria-label={t("backgroundTask.sidebarRunning", { count: taskStatus.runningBackgroundTaskCount ?? 1 })}
            data-testid="sidebar-bg-task-badge"
            style={{ color: "var(--status-running)", display: "inline-flex", flexShrink: 0 }}
          >
            <AliIcon name="terminal" size={12} />
          </span>
        ) : null}
        {taskStatusPresentationKey === "none" && !(taskStatus.runningBackgroundTaskCount ?? 0) && session.worktreeBranch ? (
          <span title={`Worktree: ${session.worktreeBranch}`} style={{ color: "var(--text-dim)", display: "inline-flex" }}>
            <AliIcon name="branches" size={11} />
          </span>
        ) : null}

        {hasChildren ? (
          <button
            onClick={(event) => { event.stopPropagation(); onToggleCollapse?.(); }}
            title={collapsed ? t("sidebar.expandForks") : t("sidebar.collapseForks")}
            aria-label={collapsed ? t("sidebar.expandForks") : t("sidebar.collapseForks")}
            aria-expanded={!collapsed}
            style={{
              display: "flex", alignItems: "center", justifyContent: "center",
              width: 20, height: 20, padding: 0, flexShrink: 0, background: "none",
              border: "none", color: "var(--text-muted)", cursor: "pointer",
              transform: collapsed ? "rotate(-90deg)" : "none", transition: "transform 0.15s",
            }}
          >
            <AliIcon name="arrowdown" size={14} />
          </button>
        ) : null}

        {/* Keep hover actions clear of the branch toggle without reflowing the row. */}
        <div
          aria-hidden={!actionsVisible}
          style={{
            position: "absolute", right: hasChildren ? 30 : 4, top: 0, height: itemHeight, zIndex: 2,
            display: "flex", alignItems: "center", gap: 4, paddingLeft: 14,
            opacity: actionsVisible ? 1 : 0, visibility: actionsVisible ? "visible" : "hidden",
            pointerEvents: actionsVisible ? "auto" : "none",
            background: `linear-gradient(to right, transparent, ${isSelected ? "var(--bg-selected)" : "var(--bg-hover)"} 38%)`,
          }}
        >
          {onTogglePinned && (
            <RowActionButton
              label={t(pinned ? "sidebar.unpinTask" : "sidebar.pinTask")}
              icon="pushpin"
              active={pinned}
              onClick={(event) => { event.stopPropagation(); onTogglePinned(); }}
            />
          )}
          {onToggleArchived && (
            <RowActionButton
              label={t(archived ? "sidebar.unarchiveTask" : "sidebar.archiveTask")}
              icon="archive"
              onClick={(event) => {
                event.stopPropagation();
                onToggleArchived();
              }}
            />
          )}
          <RowActionButton
            label={t("sidebar.delete")}
            icon="delete"
            danger
            onClick={handleDeleteClick}
          />
        </div>
      </div>
      {menuAnchor && (
        <TaskContextMenu
          anchor={menuAnchor}
          session={session}
          pinned={pinned}
          archived={archived}
          unread={Boolean(isUnread)}
          running={Boolean(isRunning)}
          moveTargets={moveTargets}
          onPin={() => onTogglePinned?.()}
          onMarkUnread={onMarkUnread}
          onMove={onMoveSession}
          onRename={() => {
            rowRef.current?.closest<HTMLElement>('[role="treeitem"]')?.focus({ preventScroll: true });
            setRenaming(true);
          }}
          onArchive={() => onToggleArchived?.()}
          onDuplicate={() => onDuplicate?.()}
          onDelete={() => void performDelete()}
          onClose={onCloseMenu}
        />
      )}
      {renaming && <TaskRenameDialog sessionId={session.id} title={title} onRenamed={onRenamed} onClose={() => setRenaming(false)} />}
    </>
  );
});

function RowActionButton({
  label,
  icon,
  danger = false,
  active = false,
  onClick,
}: {
  label: string;
  icon: "pushpin" | "archive" | "delete";
  danger?: boolean;
  active?: boolean;
  onClick: (event: React.MouseEvent) => void;
}) {
  const normalColor = active ? "var(--accent)" : "var(--text-muted)";
  const hoverColor = danger ? "var(--status-failed)" : "var(--accent)";
  const hoverBackground = danger
    ? "color-mix(in srgb, var(--status-failed) 8%, transparent)"
    : "var(--bg-selected)";
  return (
    <button
      type="button"
      onPointerDown={(event) => event.stopPropagation()}
      onClick={onClick}
      title={label}
      aria-label={label}
      style={{
        display: "flex", alignItems: "center", justifyContent: "center",
        width: 23, height: 23, padding: 0, background: "var(--bg-hover)",
        border: "none", borderRadius: "var(--radius-control)", color: normalColor, cursor: "pointer",
        flexShrink: 0, transition: "background 0.12s, color 0.12s",
      }}
      onMouseEnter={(event) => {
        event.currentTarget.style.background = hoverBackground;
        event.currentTarget.style.color = hoverColor;
      }}
      onMouseLeave={(event) => {
        event.currentTarget.style.background = "var(--bg-hover)";
        event.currentTarget.style.color = normalColor;
      }}
    >
      <AliIcon name={icon} size={14} className={icon === "pushpin" ? menuStyles.tiltedPin : undefined} />
    </button>
  );
}
