"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type Dispatch, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent, type SetStateAction } from "react";
import { useI18n } from "@/hooks/useI18n";
import { getProjectLabel, type SessionProjectGroup } from "@/lib/session-project-groups";
import type { SessionFlags } from "@/lib/session-flags";
import type { SessionInfo } from "@/lib/types";
import { AliIcon } from "../AliIcon";
import styles from "../SessionSidebar.module.css";
import { ProjectSessionGroup } from "./ProjectList";
import type { SessionMoveTarget } from "./TaskContextMenu";
import { isProjectNotificationMuted } from "@/lib/project-notification-preferences";
import { useSectionDisclosure } from "./useSectionDisclosure";
import { useSidebarClock } from "./useSidebarClock";
import { ProjectAccessError, validateProjectDirectory } from "../new-session/project-access";

interface Props {
  loading: boolean; error: string | null;
  handleDefaultCwd: () => Promise<void>; handleCustomPathClick: () => void;
  projectGroups: SessionProjectGroup[];
  selectedProject: string | null; collapsedProjectKeys: Set<string>;
  setCollapsedProjectKeys: Dispatch<SetStateAction<Set<string>>>;
  selectedSessionId: string | null; runningSessionIds: Set<string>; unreadSessionIds: Set<string>;
  moveTargets: SessionMoveTarget[];
  setSelectedCwd: Dispatch<SetStateAction<string | null>>;
  handleSelectSessionFromList: (session: SessionInfo) => void; handleNewSessionInProject: (cwd: string, projectRoot: string) => void;
  loadSessions: (showLoading?: boolean) => Promise<void>; handleSessionDeletedWithUndo: (session: SessionInfo) => void;
  sessionFlags: SessionFlags;
  patchSessionFlag: (session: SessionInfo, patch: { pinned?: boolean; archived?: boolean }) => Promise<void>;
  duplicateSession: (session: SessionInfo) => Promise<void>; pinnedProjectRoots: Set<string>; projectAliases: Record<string, string>;
  mutedProjectRoots: ReadonlySet<string>; toggleProjectMuted: (root: string) => void;
  markSessionUnread: (session: SessionInfo) => void;
  moveSession: (session: SessionInfo, target: SessionMoveTarget) => Promise<void>;
  togglePinnedProject: (root: string) => void; renameProject: (root: string, alias: string) => void; removeProject: (root: string) => void;
  onReorderProjects: (sourceRoot: string, targetRoot: string, position: "before" | "after") => void;
  sessionOrder: readonly string[];
  onReorderSessions: (sourceId: string, targetId: string, position: "before" | "after") => void;
}

const PROJECT_DRAG_MOVE_THRESHOLD = 12;

interface ProjectDragState {
  sourceRoot: string;
  targetRoot: string | null;
  position: "before" | "after";
}

export function SidebarProjectArea(props: Props) {
  const { t } = useI18n();
  const today = useSidebarClock(true);
  const { loading, error, handleDefaultCwd, handleCustomPathClick, projectGroups, selectedProject, collapsedProjectKeys, setCollapsedProjectKeys, selectedSessionId, runningSessionIds, unreadSessionIds, moveTargets, setSelectedCwd, handleSelectSessionFromList, handleNewSessionInProject, loadSessions, handleSessionDeletedWithUndo, sessionFlags, patchSessionFlag, duplicateSession, markSessionUnread, moveSession, pinnedProjectRoots, projectAliases, mutedProjectRoots, toggleProjectMuted, togglePinnedProject, renameProject, removeProject, onReorderProjects, sessionOrder, onReorderSessions } = props;
  const { collapsed, toggle } = useSectionDisclosure("projects");
  // Pinning affects presentation only. Unpinning restores the saved project order.
  const orderedProjects = useMemo(() => {
    if (!pinnedProjectRoots.size) return projectGroups;
    const pinned: SessionProjectGroup[] = [];
    const regular: SessionProjectGroup[] = [];
    for (const group of projectGroups) {
      (pinnedProjectRoots.has(group.projectRoot) ? pinned : regular).push(group);
    }
    return [...pinned, ...regular];
  }, [pinnedProjectRoots, projectGroups]);
  const projectScrollRef = useRef<HTMLDivElement>(null);
  const candidateRef = useRef<{ pointerId: number; root: string; x: number; y: number; moved: boolean } | null>(null);
  const dragRef = useRef<ProjectDragState | null>(null);
  const suppressClickRef = useRef<{ root: string; until: number } | null>(null);
  const [dragState, setDragState] = useState<ProjectDragState | null>(null);
  const validation = useRef<AbortController | null>(null);
  const [accessError, setAccessError] = useState<{ cwd: string; reason: ProjectAccessError["reason"] } | null>(null);
  useEffect(() => () => validation.current?.abort(), [selectedProject, selectedSessionId]);
  const selectProject = async (cwd: string, needsValidation: boolean) => {
    validation.current?.abort();
    setAccessError(null);
    if (!needsValidation) return setSelectedCwd(cwd);
    const controller = new AbortController();
    validation.current = controller;
    try {
      const verified = await validateProjectDirectory(cwd, controller.signal);
      if (!controller.signal.aborted) setSelectedCwd(verified);
    } catch (cause) {
      if (!controller.signal.aborted) setAccessError({ cwd, reason: cause instanceof ProjectAccessError ? cause.reason : "directoryCheckFailed" });
    }
  };

  const stopDragging = useCallback(() => {
    candidateRef.current = null;
    dragRef.current = null;
    setDragState(null);
  }, []);

  useEffect(() => {
    const handlePointerMove = (event: PointerEvent) => {
      const candidate = candidateRef.current;
      if (!candidate || event.pointerId !== candidate.pointerId) return;
      if (!candidate.moved && Math.hypot(event.clientX - candidate.x, event.clientY - candidate.y) < PROJECT_DRAG_MOVE_THRESHOLD) return;
      let activeDrag = dragRef.current;
      if (!candidate.moved || !activeDrag) {
        candidate.moved = true;
        activeDrag = { sourceRoot: candidate.root, targetRoot: null, position: "after" };
        dragRef.current = activeDrag;
        setDragState(activeDrag);
        window.getSelection()?.removeAllRanges();
      }

      event.preventDefault();
      const scroll = projectScrollRef.current;
      if (scroll) {
        const bounds = scroll.getBoundingClientRect();
        if (event.clientY < bounds.top + 32) scroll.scrollTop -= 12;
        else if (event.clientY > bounds.bottom - 32) scroll.scrollTop += 12;
      }

      const element = document.elementFromPoint(event.clientX, event.clientY);
      const target = element?.closest<HTMLElement>("[data-project-drag-root]");
      const targetRoot = target?.dataset.projectDragRoot ?? null;
      if (!target || !targetRoot || targetRoot === activeDrag.sourceRoot
        || pinnedProjectRoots.has(targetRoot) !== pinnedProjectRoots.has(activeDrag.sourceRoot)) {
        if (activeDrag.targetRoot !== null) {
          const next = { ...activeDrag, targetRoot: null };
          dragRef.current = next;
          setDragState(next);
        }
        return;
      }
      const row = target.querySelector<HTMLElement>("[data-project-drag-handle]");
      const rect = (row ?? target).getBoundingClientRect();
      const position = event.clientY < rect.top + rect.height / 2 ? "before" : "after";
      if (activeDrag.targetRoot !== targetRoot || activeDrag.position !== position) {
        const next: ProjectDragState = { ...activeDrag, targetRoot, position };
        dragRef.current = next;
        setDragState(next);
      }
    };
    const finishPointer = (event: PointerEvent) => {
      const candidate = candidateRef.current;
      if (!candidate || event.pointerId !== candidate.pointerId) return;
      const activeDrag = dragRef.current;
      if (activeDrag && candidate.moved) {
        suppressClickRef.current = { root: activeDrag.sourceRoot, until: Date.now() + 500 };
        if (event.type === "pointerup" && activeDrag.targetRoot) {
          onReorderProjects(activeDrag.sourceRoot, activeDrag.targetRoot, activeDrag.position);
        }
      }
      stopDragging();
    };
    window.addEventListener("pointermove", handlePointerMove, { passive: false });
    window.addEventListener("pointerup", finishPointer);
    window.addEventListener("pointercancel", finishPointer);
    return () => {
      window.removeEventListener("pointermove", handlePointerMove);
      window.removeEventListener("pointerup", finishPointer);
      window.removeEventListener("pointercancel", finishPointer);
    };
  }, [onReorderProjects, pinnedProjectRoots, stopDragging]);

  useEffect(() => stopDragging, [stopDragging]);

  const beginProjectDrag = useCallback((root: string, event: ReactPointerEvent<HTMLDivElement>) => {
    if (!event.isPrimary || event.button !== 0) return;
    if ((event.target as Element).closest("[data-project-drag-ignore]")) return;
    suppressClickRef.current = null;
    candidateRef.current = { pointerId: event.pointerId, root, x: event.clientX, y: event.clientY, moved: false };
  }, []);

  const suppressProjectClick = useCallback((root: string, event: ReactMouseEvent<HTMLElement>) => {
    const suppressed = suppressClickRef.current;
    if (!suppressed || suppressed.root !== root || Date.now() > suppressed.until) return;
    suppressClickRef.current = null;
    event.preventDefault();
    event.stopPropagation();
  }, []);

  return (
    <section className={`${styles.projectArea}${collapsed ? ` ${styles.projectAreaCollapsed}` : ""}`}>
      {/* Keep the Projects bar outside the session scroller so rows cannot cover it. */}
      {!loading && !error && (
        <div
          className={`sidebar-projects-header ${styles.sectionLabel} ${styles.projectsHeader}`}
        >
          <button
            type="button"
            className={styles.projectsHeaderToggle}
            onClick={toggle}
            title={t(collapsed ? "sidebar.expandProjects" : "sidebar.collapseProjects")}
            aria-label={t(collapsed ? "sidebar.expandProjects" : "sidebar.collapseProjects")}
            aria-expanded={!collapsed}
          >
            <span>{t("sidebar.projects")}</span>
            <AliIcon
              name="chevron-right"
              size={11}
              strokeWidth={1.8}
              className={collapsed ? undefined : styles.projectsHeaderChevronOpen}
            />
          </button>
          <div className={styles.sectionLabelActions}>
            <button
              type="button"
              className={styles.rowAction}
              onClick={() => void handleDefaultCwd()}
              title={t("sidebar.useDefaultDirectory")}
              aria-label={t("sidebar.useDefaultDirectory")}
            >
              <AliIcon name="home" size={12} />
            </button>
            <button
              type="button"
              className={styles.rowAction}
              onClick={handleCustomPathClick}
              title={t("sidebar.newProject")}
              aria-label={t("sidebar.newProject")}
            >
              <AliIcon name="plus" size={12} />
            </button>
          </div>
        </div>
      )}
      {/* Codex-style project folders with their conversations nested below. */}
      <div
        ref={projectScrollRef}
        hidden={collapsed}
        data-session-drag-scroll
        className={`sidebar-project-scroll ${styles.projectScroll}`}
      >
        {loading && (
          <div style={{ padding: "16px 14px", color: "var(--text-muted)", fontSize: "var(--text-sm)" }}>
            {t("sidebar.loading")}
          </div>
        )}
        {error && (
          <div role="alert" style={{ padding: "12px 14px", color: "var(--status-failed)", fontSize: "var(--text-sm)", display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
            <span>{error}</span>
            <button type="button" onClick={() => void loadSessions()} style={{ flex: "none", fontSize: "var(--text-xs)", padding: "2px 8px", borderRadius: "var(--radius-control)", border: "1px solid currentColor", background: "transparent", color: "inherit", cursor: "pointer" }}>
              {t("common.retry")}
            </button>
          </div>
        )}
        {accessError && projectGroups.some(group => group.preferredCwd === accessError.cwd) && (
          <div role="alert" style={{ padding: "8px 14px", fontSize: "var(--text-xs)", overflowWrap: "anywhere" }}>
            {t(`newSession.${accessError.reason}`, { cwd: accessError.cwd })}{" "}
            <button type="button" onClick={() => void selectProject(accessError.cwd, true)}>{t("newSession.reauthorize")}</button>
          </div>
        )}
        {!loading && !error && projectGroups.length === 0 && (
          <div style={{ padding: "16px 14px", color: "var(--text-muted)", fontSize: "var(--text-sm)" }}>
            {t("sidebar.noSessions")}
          </div>
        )}
        {orderedProjects.map((group) => (
          <ProjectSessionGroup
            key={group.key}
            today={today}
            group={group}
            isSelectedProject={selectedProject === group.projectRoot}
            isCollapsed={collapsedProjectKeys.has(group.key)}
            selectedSessionId={selectedSessionId}
            runningSessionIds={runningSessionIds}
            unreadSessionIds={unreadSessionIds}
            moveTargets={moveTargets}
            onSelectProject={() => {
              void selectProject(group.preferredCwd, !group.sessions.some(session => session.cwd === group.preferredCwd));
            }}
            onToggleProject={() => {
              setCollapsedProjectKeys((previous) => {
                const next = new Set(previous);
                if (next.has(group.key)) next.delete(group.key);
                else next.add(group.key);
                return next;
              });
            }}
            onSelectSession={handleSelectSessionFromList}
            onNewSession={(cwd) => handleNewSessionInProject(cwd, group.projectRoot)}
            onRenamed={() => loadSessions()}
            onSessionDeleted={handleSessionDeletedWithUndo}
            sessionFlags={sessionFlags}
            onFlagChange={patchSessionFlag}
            onDuplicateSession={duplicateSession}
            onMarkUnread={markSessionUnread}
            onMoveSession={moveSession}
            isPinned={pinnedProjectRoots.has(group.projectRoot)}
            displayLabel={projectAliases[group.projectRoot] ?? getProjectLabel(group.projectRoot)}
            onTogglePinned={() => togglePinnedProject(group.projectRoot)}
            notificationsMuted={isProjectNotificationMuted(mutedProjectRoots, group.projectRoot)}
            onToggleNotifications={() => toggleProjectMuted(group.projectRoot)}
            onRenameProject={(alias) => renameProject(group.projectRoot, alias)}
            onRemoveProject={() => removeProject(group.projectRoot)}
            isDragging={dragState?.sourceRoot === group.projectRoot}
            dropPosition={dragState?.targetRoot === group.projectRoot ? dragState.position : null}
            onProjectPointerDown={(event) => beginProjectDrag(group.projectRoot, event)}
            onProjectClickCapture={(event) => suppressProjectClick(group.projectRoot, event)}
            sessionOrder={sessionOrder}
            onReorderSessions={onReorderSessions}
          />
        ))}
      </div>
    </section>
  );
}
