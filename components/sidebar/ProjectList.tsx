"use client";

import { useEffect, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useI18n } from "@/hooks/useI18n";
import { getProjectLabel, projectCheckouts, type SessionProjectGroup as SessionProjectGroupData } from "@/lib/session-project-groups";
import type { SessionFlags } from "@/lib/session-flags";
import type { SessionInfo } from "@/lib/types";
import { AliIcon } from "../AliIcon";
import { ProjectModelDialog } from "../ProjectModelDialog";
import styles from "../SessionSidebar.module.css";
import { applySessionOrder } from "./sidebar-utils";
import { RunningSessionIndicator, UnreadSessionIndicator } from "./TaskRow";
import { TaskList } from "./TaskList";
import type { SessionMoveTarget } from "./TaskContextMenu";
import { focusFirstSidebarMenuItem, navigateSidebarMenu, SidebarMenuItem, useSidebarMenuPosition } from "./SidebarMenu";
import menuStyles from "./SidebarMenu.module.css";

export function ProjectSessionGroup({
  group,
  today,
  isSelectedProject,
  isCollapsed,
  selectedSessionId,
  runningSessionIds,
  unreadSessionIds,
  moveTargets,
  onSelectProject,
  onToggleProject,
  onSelectSession,
  onNewSession,
  onRenamed,
  onSessionDeleted,
  sessionFlags,
  onFlagChange,
  onDuplicateSession,
  onMarkUnread,
  onMoveSession,
  isPinned,
  displayLabel,
  onTogglePinned,
  notificationsMuted,
  onToggleNotifications,
  onRenameProject,
  onRemoveProject,
  isDragging,
  dropPosition,
  onProjectPointerDown,
  onProjectClickCapture,
  sessionOrder,
  onReorderSessions,
}: {
  group: SessionProjectGroupData;
  today: Date;
  isSelectedProject: boolean;
  isCollapsed: boolean;
  selectedSessionId: string | null;
  runningSessionIds: Set<string>;
  unreadSessionIds: Set<string>;
  moveTargets: SessionMoveTarget[];
  onSelectProject: () => void;
  onToggleProject: () => void;
  onSelectSession: (session: SessionInfo) => void;
  onNewSession?: (cwd: string) => void;
  onRenamed: () => void;
  onSessionDeleted: (session: SessionInfo, sessionIds?: string[]) => void;
  sessionFlags: SessionFlags;
  onFlagChange: (session: SessionInfo, patch: { pinned?: boolean; archived?: boolean }) => void;
  onDuplicateSession: (session: SessionInfo) => void;
  onMarkUnread: (session: SessionInfo) => void;
  onMoveSession: (session: SessionInfo, target: SessionMoveTarget) => Promise<void>;
  isPinned: boolean;
  displayLabel: string;
  onTogglePinned: () => void;
  notificationsMuted: boolean;
  onToggleNotifications: () => void;
  onRenameProject: (alias: string) => void;
  onRemoveProject: () => void;
  isDragging: boolean;
  dropPosition: "before" | "after" | null;
  onProjectPointerDown: (event: ReactPointerEvent<HTMLDivElement>) => void;
  onProjectClickCapture: (event: ReactMouseEvent<HTMLElement>) => void;
  sessionOrder: readonly string[];
  onReorderSessions: (sourceId: string, targetId: string, position: "before" | "after") => void;
}) {
  const { t } = useI18n();
  const [menuAnchor, setMenuAnchor] = useState<{ x: number; y: number } | null>(null);
  const [modelDialog, setModelDialog] = useState(false);
  // Collapsing is purely presentational. Background agents keep running and
  // report their state on the project row without forcing the folder open.
  const projectOpen = !isCollapsed;
  const checkouts = useMemo(() => projectOpen ? projectCheckouts(group) : [], [projectOpen, group]);
  const runningCount = group.sessions.filter((session) => runningSessionIds.has(session.id)).length;
  const unreadCount = group.sessions.filter((session) => unreadSessionIds.has(session.id)).length;

  return (
    <section
      className={`${styles.projectGroup}${isDragging ? ` ${styles.projectGroupDragging}` : ""}${dropPosition === "before" ? ` ${styles.projectDropBefore}` : ""}${dropPosition === "after" ? ` ${styles.projectDropAfter}` : ""}`}
      aria-label={displayLabel}
      data-project-drag-root={group.projectRoot}
    >
      <div
        className={`${styles.projectRow}${isSelectedProject ? ` ${styles.projectRowSelected}` : ""}`}
        data-project-drag-handle
        onPointerDown={onProjectPointerDown}
        onClickCapture={onProjectClickCapture}
        onContextMenu={(event) => { if (isDragging) event.preventDefault(); }}
      >
        <button
          onClick={() => { onSelectProject(); onToggleProject(); }}
          title={projectOpen ? t("sidebar.collapseProject") : t("sidebar.expandProject")}
          aria-label={projectOpen ? t("sidebar.collapseProject") : t("sidebar.expandProject")}
          aria-expanded={projectOpen}
          className={styles.rowAction}
        >
          <AliIcon name={projectOpen ? "folder-open" : "folder"} size={15} />
        </button>

        <button
          onClick={() => { onSelectProject(); onToggleProject(); }}
          title={group.projectRoot}
          className={styles.projectMain}
          aria-expanded={projectOpen}
        >
          <span className={styles.projectName}>{displayLabel}</span>
          {runningCount > 0 && <RunningSessionIndicator />}
          {runningCount === 0 && unreadCount > 0 && <UnreadSessionIndicator />}
        </button>
        <div className={styles.projectActions} data-project-drag-ignore>
          {isPinned && (
            <button type="button" className={`${styles.rowAction} ${styles.pinnedUnpin}`}
              onClick={onTogglePinned} title={t("sidebar.unpinProject")} aria-label={t("sidebar.unpinProject")}>
              <AliIcon name="pushpin" size={13} />
            </button>
          )}
          <button
            type="button"
            className={`${styles.rowAction} ${styles.projectMenuAction}`}
            onClick={(event) => {
              event.stopPropagation();
              const rect = event.currentTarget.getBoundingClientRect();
              setMenuAnchor({ x: rect.right + 6, y: rect.top - 4 });
            }}
            title={t("sidebar.projectMenu")}
            aria-label={t("sidebar.projectMenuFor", { project: displayLabel })}
            aria-expanded={menuAnchor !== null}
          >
            <AliIcon name="ellipsis" size={14} />
          </button>
          <button
            type="button"
            className={`${styles.rowAction} ${styles.projectMenuAction}`}
            onClick={() => onNewSession?.(group.preferredCwd)}
            title={t("sidebar.newSessionTitle", { path: group.preferredCwd })}
            aria-label={t("sidebar.newSessionTitle", { path: group.preferredCwd })}
          >
            <AliIcon name="square-pen" size={16} strokeWidth={1.5} />
          </button>
        </div>
      </div>

      {projectOpen ? <div className={styles.sessionList}>
        {group.tree.length === 0 && (
          <div style={{ padding: "8px 12px", color: "var(--text-dim)", fontSize: "var(--text-xs)" }}>
            {t("sidebar.noSessionsInProject")}
          </div>
        )}
        {checkouts.map(checkout => {
          const grouped = checkouts.length > 1;
          const list = <TaskList
            key={checkout.key}
            nodes={applySessionOrder(
              checkout.tree, sessionOrder, node => node.session.id, node => Boolean(sessionFlags[node.session.id]?.pinned),
            )}
            groupByDay={today}
            pageSize={5}
            reorderable={projectOpen}
            selectedSessionId={selectedSessionId}
            runningSessionIds={runningSessionIds}
            unreadSessionIds={unreadSessionIds}
            moveTargets={moveTargets}
            flags={sessionFlags}
            onSelectSession={onSelectSession}
            onRenamed={onRenamed}
            onSessionDeleted={onSessionDeleted}
            onFlagChange={onFlagChange}
            onDuplicate={onDuplicateSession}
            onMarkUnread={onMarkUnread}
            onMoveSession={onMoveSession}
            scope={grouped ? `worktree:${checkout.key}` : `project:${group.projectRoot}`}
            sessionOrder={sessionOrder}
            onReorderSessions={onReorderSessions}
          />;
          if (!grouped) return list;
          const branch = checkout.sessions.find(s => s.worktreeBranch || s.mainBranch);
          return <CheckoutSection key={checkout.key} cwd={checkout.sessions[0].cwd}
            storageKey={`piora:sidebar-checkout-collapsed:v1:${checkout.key}`}
            active={checkout.sessions.some(s => s.id === selectedSessionId)}
            branch={branch?.worktreeBranch ?? branch?.mainBranch}>
            {list}
          </CheckoutSection>;
        })}
      </div> : null}
      {menuAnchor && createPortal(
        <ProjectContextMenu
          anchor={menuAnchor}
          projectRoot={group.projectRoot}
          displayLabel={displayLabel}
          isPinned={isPinned}
          onTogglePinned={onTogglePinned}
          notificationsMuted={notificationsMuted}
          onToggleNotifications={onToggleNotifications}
          onRenameProject={onRenameProject}
          onRemoveProject={onRemoveProject}
          onNewSession={() => onNewSession?.(group.preferredCwd)}
          onChangeModels={() => { setMenuAnchor(null); setModelDialog(true); }}
          onClose={() => setMenuAnchor(null)}
        />,
        document.body,
      )}
      {modelDialog ? <ProjectModelDialog projectRoot={group.projectRoot} name={displayLabel} onClose={() => setModelDialog(false)} /> : null}
    </section>
  );
}

function CheckoutSection({ cwd, storageKey, active, branch, children }: {
  cwd: string; storageKey: string; active: boolean; branch?: string; children: ReactNode;
}) {
  const [collapsed, setCollapsed] = useState(() => {
    try { return localStorage.getItem(storageKey) === "1"; } catch { return false; }
  });
  return <div>
    <button type="button" className={styles.checkoutHeading} title={cwd}
      aria-current={active ? "true" : undefined} aria-expanded={!collapsed}
      onClick={() => {
        setCollapsed(!collapsed);
        try {
          if (collapsed) localStorage.removeItem(storageKey);
          else localStorage.setItem(storageKey, "1");
        } catch { /* Optional preference. */ }
      }}>
      <AliIcon name={collapsed ? "chevron-right" : "chevron-down"} size={13} />
      <span>{getProjectLabel(cwd)}</span>
      {branch && <><AliIcon name="branches" size={13} /><span title={branch}>{branch}</span></>}
    </button>
    {!collapsed && children}
  </div>;
}

function ProjectContextMenu({
  anchor,
  projectRoot,
  displayLabel,
  isPinned,
  onTogglePinned,
  notificationsMuted,
  onToggleNotifications,
  onRenameProject,
  onRemoveProject,
  onNewSession,
  onChangeModels,
  onClose,
}: {
  anchor: { x: number; y: number };
  projectRoot: string;
  displayLabel: string;
  isPinned: boolean;
  onTogglePinned: () => void;
  notificationsMuted: boolean;
  onToggleNotifications: () => void;
  onRenameProject: (alias: string) => void;
  onRemoveProject: () => void;
  onNewSession: () => void;
  onChangeModels: () => void;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const menuRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const [editing, setEditing] = useState(false);
  const [alias, setAlias] = useState(displayLabel);
  const menuPosition = useSidebarMenuPosition(menuRef, anchor);

  useEffect(() => {
    focusFirstSidebarMenuItem(menuRef.current);
  }, []);

  useEffect(() => {
    if (editing) inputRef.current?.select();
  }, [editing]);

  useEffect(() => {
    const closeOnPointer = (event: PointerEvent) => {
      if (!menuRef.current?.contains(event.target as Node)) onClose();
    };
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.isComposing) return;
      event.stopPropagation();
      event.preventDefault();
      onClose();
    };
    document.addEventListener("pointerdown", closeOnPointer);
    document.addEventListener("keydown", closeOnEscape, true);
    return () => {
      document.removeEventListener("pointerdown", closeOnPointer);
      document.removeEventListener("keydown", closeOnEscape, true);
    };
  }, [onClose]);

  const commitAlias = () => {
    onRenameProject(alias);
    setEditing(false);
  };

  const run = (action: () => void) => {
    onClose();
    action();
  };

  return (
    <div ref={menuRef} className={menuStyles.menu} style={menuPosition} role="menu" aria-label={t("sidebar.projectMenuFor", { project: displayLabel })} onKeyDown={navigateSidebarMenu}>
      <SidebarMenuItem icon="pushpin" label={t(isPinned ? "sidebar.unpinProject" : "sidebar.pinProject")} onClick={() => run(onTogglePinned)} />
      {editing ? (
        <input
          ref={inputRef}
          className={menuStyles.renameInput}
          value={alias}
          onChange={(event) => setAlias(event.target.value)}
          onBlur={commitAlias}
          onKeyDown={(event) => {
            if (event.key === "Enter" && !event.nativeEvent.isComposing) {
              event.preventDefault();
              commitAlias();
              focusFirstSidebarMenuItem(menuRef.current);
            }
          }}
          aria-label={t("sidebar.projectName")}
          autoFocus
        />
      ) : (
        <SidebarMenuItem icon="pencil" label={t("sidebar.editProject")} onClick={() => setEditing(true)} />
      )}
      <div role="separator" className={menuStyles.separator} />
      <SidebarMenuItem icon="setting" label={t("sidebar.changeProjectModels")} onClick={onChangeModels} />
      <SidebarMenuItem
        icon="notification"
        label={t(notificationsMuted ? "sidebar.enableProjectNotifications" : "sidebar.disableProjectNotifications")}
        role="menuitemcheckbox"
        aria-checked={notificationsMuted}
        title={t("sidebar.projectNotificationsDescription")}
        onClick={() => run(onToggleNotifications)}
      />
      <div role="separator" className={menuStyles.separator} />
      <SidebarMenuItem
        icon="folder-open"
        label={t("sidebar.openProjectInExplorer")}
        disabled={!window.piDesktop?.openPath}
        title={projectRoot}
        onClick={() => run(() => { void window.piDesktop?.openPath?.(projectRoot); })}
      />
      <SidebarMenuItem icon="compose" label={t("sidebar.newChat")} onClick={() => run(onNewSession)} />
      <div role="separator" className={menuStyles.separator} />
      <SidebarMenuItem icon="close" label={t("sidebar.removeProject")} title={t("sidebar.removeProjectDescription")} onClick={() => run(onRemoveProject)} />
    </div>
  );
}
