"use client";

import { forwardRef, memo, useEffect, useImperativeHandle, useMemo, useState, useCallback, useRef } from "react";
import { useI18n } from "@/hooks/useI18n";
import type { SessionInfo } from "@/lib/types";
import type { SessionFlags } from "@/lib/session-flags";
import { ROOM_MEMBER_REMOVED_EVENT } from "@/lib/room-session-visibility";
import {
  buildSessionProjectGroups,
  getProjectLabel,
} from "@/lib/session-project-groups";
import { DirectoryPicker } from "./DirectoryPicker";
import type { SessionSidebarHandle, SessionSidebarProps as Props } from "./sidebar/sidebar-types";
import { useWorktrees } from "@/hooks/useWorktrees";
import { SidebarNavigation } from "./sidebar/SidebarNavigation";
import { SidebarProjectArea } from "./sidebar/SidebarProjectArea";
import { SidebarChatArea } from "./sidebar/SidebarChatArea";
import { SidebarFooter } from "./sidebar/SidebarFooter";
import { useSessionCatalog } from "./sidebar/useSessionCatalog";
import { useProjectPicker } from "./sidebar/useProjectPicker";
import { applyProjectOrder, applySessionOrder, getRecentProjects, moveProjectRoot, moveSessionId, reconcileProjectOrder } from "./sidebar/sidebar-utils";
import { useSidebarState } from "./sidebar/useSidebarState";
import { SidebarShell } from "./sidebar/SidebarShell";
import { RoomSidebarSection } from "./RoomSidebarSection";
import { isProjectlessChatCwd } from "@/lib/projectless-chat-path";
import { ConversationSearchDialog } from "./ConversationSearchDialog";
import type { SessionMoveTarget } from "./sidebar/TaskContextMenu";
import { useProjectNotificationPreferences } from "@/hooks/useProjectNotificationPreferences";
import { SubagentSidebarContext } from "@/hooks/useSubagents";
import { SidebarActivityArea } from "./sidebar/activity-view/SidebarActivityArea";
import { ACTIVITY_MODE_KEY } from "./sidebar/activity-view/activity-rows";
import styles from "./SessionSidebar.module.css";

export type { SessionSidebarHandle } from "./sidebar/sidebar-types";

const ARCHIVED_SESSION_TOAST_DURATION_MS = 5_000;

function createTemporarySessionId(): string {
  return typeof crypto.randomUUID === "function"
    ? crypto.randomUUID()
    : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}-${Math.random().toString(36).slice(2)}`;
}

export const SessionSidebar = memo(forwardRef<SessionSidebarHandle, Props>(function SessionSidebar({ selectedSession, selectedSessionId, selectedSubagent, onOpenSubagent, selectedRoomId, onSelectSession, onSelectActivitySession, activityShortcut, sidebarVisible = true, onSelectSearchResult, onOpenSearchFile, onSelectRoom, onNewSession, onRequestNewSession, initialSessionId, initialRoomId, skipInitialProjectSelection, onInitialRestoreDone, onInitialRoomRestoreDone, refreshKey, onSessionDeleted, selectedCwd: selectedCwdProp, onCwdChange, onOpenSettings, activeProjectRoot }, ref) {
  const { t } = useI18n();
  const [sessionFlags, setSessionFlags] = useState<SessionFlags>({});
  const [flagsReady, setFlagsReady] = useState(false);
  const [activity, setActivity] = useState({ open: false, mounted: false });
  useEffect(() => {
    try { if (window.sessionStorage.getItem(ACTIVITY_MODE_KEY) === "on") setActivity({ open: true, mounted: true }); }
    catch { /* Sidebar mode can be kept in memory. */ }
  }, []);
  const toggleActivityView = useCallback((forceOpen?: boolean) => {
    const open = forceOpen ?? !activity.open;
    setActivity({ open, mounted: open || activity.mounted });
    try { window.sessionStorage.setItem(ACTIVITY_MODE_KEY, open ? "on" : "off"); } catch { /* Storage is optional. */ }
  }, [activity]);
  const primaryActionRef = useRef<HTMLButtonElement>(null);
  const [selectedCwd, setSelectedCwd] = useState<string | null>(null);
  const [deletedSessionToast, setDeletedSessionToast] = useState<{ session: SessionInfo; key: number } | null>(null);
  const [archivedSessionToast, setArchivedSessionToast] = useState<SessionInfo | null>(null);
  const [conversationSearchOpen, setConversationSearchOpen] = useState(false);
  const { mutedProjectRoots, toggleProjectMuted } = useProjectNotificationPreferences();
  const deletedSessionTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const flagPatchVersionRef = useRef<Map<string, number>>(new Map());
  const flagConfirmedVersionRef = useRef<Map<string, number>>(new Map());
  const activeFlagPatchesRef = useRef<Map<string, number>>(new Map());
  const confirmedSessionFlagsRef = useRef<SessionFlags>({});
  const {
    collapsedProjectKeys, setCollapsedProjectKeys,
    pinnedProjectRoots, setPinnedProjectRoots,
    rememberedProjectRoots, setRememberedProjectRoots,
    hiddenProjectRoots, setHiddenProjectRoots,
    projectAliases, setProjectAliases,
    projectOrder, setProjectOrder,
    sessionOrder, setSessionOrder,
  } = useSidebarState();
  const handlePickedProject = useCallback((cwd: string) => {
    onNewSession?.(createTemporarySessionId(), cwd);
  }, [onNewSession]);
  const {
    customPathOpen, setCustomPathOpen, customPathError, setCustomPathError,
    customPathValidating, commitCustomPath, handleCustomPathClick, handleDefaultCwd,
  } = useProjectPicker({ setSelectedCwd, setRememberedProjectRoots, setHiddenProjectRoots, onProjectSelected: handlePickedProject });
  const { allSessions, loading, catalogComplete, error, runningSessionIds, unreadSessionIds, completionAnnouncement, loadSessions, markSessionUnread, markSessionsRead, subagentCounts, runtimeState } = useSessionCatalog({ selectedSessionId, refreshKey, mutedProjectRoots });
  const subagentSidebar = useMemo(() => ({ activeCounts: subagentCounts, open: onOpenSubagent, selected: selectedSubagent }),
    [subagentCounts, onOpenSubagent, selectedSubagent]);
  const { state: worktreeState, error: worktreeError } = useWorktrees(selectedCwd, true, refreshKey);

  useEffect(() => {
    let cancelled = false;
    let requestVersion = 0;
    const refreshFlags = async (refreshCatalog = false) => {
      const version = ++requestVersion;
      const snapshotVersions = new Map(flagPatchVersionRef.current);
      try {
        const response = await fetch("/api/sessions/flags");
        if (!response.ok) return;
        const data = await response.json() as { flags?: SessionFlags };
        if (cancelled || version !== requestVersion) return;
        setFlagsReady(true);
        const incoming = data.flags ?? {};
        const nextConfirmed: SessionFlags = { ...confirmedSessionFlagsRef.current };
        const isProtected = (id: string) =>
          (activeFlagPatchesRef.current.get(id) ?? 0) > 0
          || (flagPatchVersionRef.current.get(id) ?? 0) !== (snapshotVersions.get(id) ?? 0);

        for (const id of Object.keys(nextConfirmed)) {
          if (!isProtected(id) && !(id in incoming)) {
            delete nextConfirmed[id];
          }
        }
        for (const [id, flag] of Object.entries(incoming)) {
          if (!isProtected(id)) {
            nextConfirmed[id] = flag;
          }
        }
        confirmedSessionFlagsRef.current = nextConfirmed;

        setSessionFlags((current) => {
          const next: SessionFlags = { ...incoming };
          const allIds = new Set([...Object.keys(current), ...Object.keys(incoming)]);
          for (const id of allIds) {
            if (isProtected(id)) {
              if (current[id] !== undefined) next[id] = current[id];
              else delete next[id];
            }
          }
          return next;
        });
        if (refreshCatalog) void loadSessions();
      } catch { /* Flags are optional; the task list remains usable. */ }
    };
    const refreshAfterRemoval = () => { void refreshFlags(true); };
    void refreshFlags();
    window.addEventListener(ROOM_MEMBER_REMOVED_EVENT, refreshAfterRemoval);
    return () => {
      cancelled = true;
      window.removeEventListener(ROOM_MEMBER_REMOVED_EVENT, refreshAfterRemoval);
    };
  }, [loadSessions, refreshKey]);

  useEffect(() => {
    if (!archivedSessionToast) return;
    const archivedSessionId = archivedSessionToast.id;
    const timer = window.setTimeout(() => {
      setArchivedSessionToast((current) => current?.id === archivedSessionId ? null : current);
    }, ARCHIVED_SESSION_TOAST_DURATION_MS);
    return () => window.clearTimeout(timer);
  }, [archivedSessionToast]);

  const restoredRef = useRef(false);

  /** Resolve the project root for a cwd from the freshest data available */
  const projectRootFor = useCallback((cwd: string | null): string | null => {
    if (!cwd || isProjectlessChatCwd(cwd)) return null;
    if (worktreeState && worktreeState.forCwd === cwd) return worktreeState.projectRoot;
    // Any path in the loaded worktree list belongs to that project — covers
    // worktrees without sessions, so switching to them keeps the row mounted.
    if (worktreeState?.worktrees.some((w) => w.path === cwd)) return worktreeState.projectRoot;
    const match = allSessions.find((s) => s.cwd === cwd);
    return match?.projectRoot ?? cwd;
  }, [worktreeState, allSessions]);

  // Notify parent only when the effective cwd actually changes (not when
  // projectRootFor identity changes due to session/worktree refreshes).
  const lastNotifiedCwdRef = useRef<string | null>(null);
  useEffect(() => {
    if (lastNotifiedCwdRef.current === selectedCwd) return;
    // A checkout without sessions needs its real project root before navigation.
    if (selectedCwd && !worktreeState && !worktreeError && !allSessions.some(session => session.cwd === selectedCwd)) return;
    lastNotifiedCwdRef.current = selectedCwd;
    onCwdChange?.(selectedCwd, projectRootFor(selectedCwd));
  }, [selectedCwd, onCwdChange, projectRootFor, worktreeState, worktreeError, allSessions]);

  // Sync the worktree switcher to the selected session's cwd. Sessions of all
  // worktrees in a project share one list, so clicking a session from another
  // worktree should move the effective cwd there. Only fires when the prop
  // value changes, so a manual switcher change is not snapped back.
  const lastSyncedCwdPropRef = useRef<string | null>(null);
  useEffect(() => {
    if (selectedCwdProp !== undefined && selectedCwdProp !== lastSyncedCwdPropRef.current) {
      lastSyncedCwdPropRef.current = selectedCwdProp;
      setSelectedCwd(selectedCwdProp);
    }
  }, [selectedCwdProp]);

  // Auto-select cwd and restore session from URL on first load. Explicitly
  // added empty projects participate even before their first session exists.
  useEffect(() => {
    if (loading || skipInitialProjectSelection || restoredRef.current) return;
    // A null cwd also represents an intentionally selected projectless chat.
    // Automatic project fallback belongs only to initial navigation.
    if (selectedSessionId || selectedRoomId || selectedCwd !== null) {
      restoredRef.current = true;
      return;
    }

    if (selectedCwd === null) {
      // Restore the chat first; its committed selection synchronizes cwd.
      if (initialSessionId && !restoredRef.current) {
        const target = allSessions.find((s) => s.id === initialSessionId);
        if (!target && !catalogComplete) return;
        restoredRef.current = true;
        if (target) {
          onSelectSession(target, true);
          return;
        }
        // Session not found — notify parent so it can show the placeholder
        onInitialRestoreDone?.();
      }
      const projects = getRecentProjects(allSessions.filter((session) => (
        !session.projectless
        && !sessionFlags[session.id]?.archived
        && !hiddenProjectRoots.has(session.projectRoot ?? session.cwd)
      )));
      for (const projectRoot of rememberedProjectRoots) {
        if (!hiddenProjectRoots.has(projectRoot) && !projects.includes(projectRoot)) projects.push(projectRoot);
      }
      if (projects.length > 0) {
        restoredRef.current = true;
        setSelectedCwd(projects[0]);
      }
    }
  }, [allSessions, catalogComplete, hiddenProjectRoots, initialSessionId, loading, onInitialRestoreDone, onSelectSession, rememberedProjectRoots, selectedCwd, selectedRoomId, selectedSessionId, sessionFlags, skipInitialProjectSelection]);

  useImperativeHandle(ref, () => ({
    findSession: (id: string) => allSessions.find(session => session.id === id),
    openProjectPicker: handleCustomPathClick,
    openConversationSearch() { setConversationSearchOpen(true); },
    focusPrimaryNavigation() { primaryActionRef.current?.focus({ preventScroll: true }); },
    toggleActivityView,
  }), [allSessions, handleCustomPathClick, toggleActivityView]);
  const handleSelectSessionFromList = useCallback((s: SessionInfo) => {
    // The selected-session prop synchronizes cwd after the selection commits.
    onSelectSession(s);
  }, [onSelectSession]);

  // Undo window after a session delete: the server keeps the file in trash for
  // 5s; this toast offers restore within the same window (task T-01).
  const handleSessionDeletedWithUndo = useCallback((session: SessionInfo, sessionIds?: string[]) => {
    onSessionDeleted?.(session, sessionIds);
    setDeletedSessionToast((current) => ({ session, key: (current?.key ?? 0) + 1 }));
    loadSessions();
    if (deletedSessionTimerRef.current) clearTimeout(deletedSessionTimerRef.current);
    deletedSessionTimerRef.current = setTimeout(() => {
      setDeletedSessionToast(null);
      deletedSessionTimerRef.current = null;
    }, 5_000);
  }, [onSessionDeleted, loadSessions]);

  const handleUndoDelete = useCallback(async () => {
    const toast = deletedSessionToast;
    if (!toast) return;
    const { session, key } = toast;
    setDeletedSessionToast((current) => (current?.key === key ? null : current));
    if (deletedSessionTimerRef.current) clearTimeout(deletedSessionTimerRef.current);
    deletedSessionTimerRef.current = null;
    try {
      const response = await fetch(`/api/sessions/${encodeURIComponent(session.id)}/restore`, { method: "POST" });
      if (!response.ok) throw new Error("restore failed");
      loadSessions();
    } catch {
      // Restore failed (window already purged or IO error); refresh to show the
      // session is gone.
      loadSessions();
    }
  }, [deletedSessionToast, loadSessions]);

  const patchSessionFlag = useCallback(async (
    session: SessionInfo,
    patch: { pinned?: boolean; archived?: boolean },
  ) => {
    const nextVersion = (flagPatchVersionRef.current.get(session.id) ?? 0) + 1;
    flagPatchVersionRef.current.set(session.id, nextVersion);
    activeFlagPatchesRef.current.set(session.id, (activeFlagPatchesRef.current.get(session.id) ?? 0) + 1);
    const optimisticTimestamp = patch.pinned === true ? new Date().toISOString() : undefined;

    setSessionFlags((flags) => {
      const previous = flags[session.id] ?? {};
      return {
        ...flags,
        [session.id]: {
          ...previous,
          ...patch,
          ...(patch.pinned === true ? { pinnedAt: previous.pinnedAt ?? optimisticTimestamp } : {}),
        },
      };
    });
    if (patch.archived === true) {
      setArchivedSessionToast(session);
    } else if (patch.archived === false) {
      setArchivedSessionToast((current) => current?.id === session.id ? null : current);
    }

    try {
      const response = await fetch("/api/sessions/flags", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sessionId: session.id, ...patch }),
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const data = await response.json() as { flag: SessionFlags[string] };
      if ((flagConfirmedVersionRef.current.get(session.id) ?? 0) < nextVersion) {
        flagConfirmedVersionRef.current.set(session.id, nextVersion);
        if (data.flag) {
          confirmedSessionFlagsRef.current = { ...confirmedSessionFlagsRef.current, [session.id]: data.flag };
        } else {
          const nextConfirmed = { ...confirmedSessionFlagsRef.current };
          delete nextConfirmed[session.id];
          confirmedSessionFlagsRef.current = nextConfirmed;
        }
      }
      if (flagPatchVersionRef.current.get(session.id) !== nextVersion) return;
      if (data.flag) {
        setSessionFlags((flags) => ({ ...flags, [session.id]: data.flag }));
      } else {
        setSessionFlags((flags) => {
          const next = { ...flags };
          delete next[session.id];
          return next;
        });
      }
    } catch {
      if (flagPatchVersionRef.current.get(session.id) !== nextVersion) return;
      const confirmed = confirmedSessionFlagsRef.current[session.id];
      setSessionFlags((flags) => {
        if (confirmed !== undefined) return { ...flags, [session.id]: confirmed };
        const next = { ...flags };
        delete next[session.id];
        return next;
      });
      if (patch.archived === true) {
        setArchivedSessionToast((current) => current?.id === session.id ? null : current);
      }
    } finally {
      const remaining = (activeFlagPatchesRef.current.get(session.id) ?? 1) - 1;
      if (remaining <= 0) activeFlagPatchesRef.current.delete(session.id);
      else activeFlagPatchesRef.current.set(session.id, remaining);
    }
  }, []);

  const undoArchive = useCallback(() => {
    const session = archivedSessionToast;
    if (!session) return;
    setArchivedSessionToast(null);
    void patchSessionFlag(session, { archived: false });
  }, [archivedSessionToast, patchSessionFlag]);

  const duplicateSession = useCallback(async (session: SessionInfo) => {
    try {
      const response = await fetch(`/api/sessions/${encodeURIComponent(session.id)}/duplicate`, { method: "POST" });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      await loadSessions();
    } catch {
      // Keep the current task list intact if the source is still being written.
    }
  }, [loadSessions]);

  const handleNewSessionInProject = useCallback((cwd: string, projectRoot?: string) => {
    const root = projectRoot ?? projectRootFor(cwd) ?? cwd;
    setCollapsedProjectKeys(previous => {
      if (!previous.has(root)) return previous;
      const next = new Set(previous);
      next.delete(root);
      return next;
    });
    if (onRequestNewSession) onRequestNewSession({ cwd, root });
    else onNewSession?.(createTemporarySessionId(), cwd);
  }, [onNewSession, onRequestNewSession, projectRootFor, setCollapsedProjectKeys]);

  const selectedProject = projectRootFor(selectedCwd);
  const activeSessions = useMemo(() => {
    const visible = allSessions.filter(session => !sessionFlags[session.id]?.archived);
    // Keep the newly admitted chat visible until the catalog catches up.
    if (selectedSession && !sessionFlags[selectedSession.id]?.archived && !allSessions.some(session => session.id === selectedSession.id)) {
      const root = selectedSession.projectRoot ?? projectRootFor(selectedSession.cwd);
      return [...visible, { ...selectedSession, projectRoot: root ?? undefined }];
    }
    return visible;
  }, [allSessions, projectRootFor, selectedSession, sessionFlags]);
  const projectlessSessions = useMemo(
    () => activeSessions.filter((session) => session.projectless),
    [activeSessions],
  );
  const projectSessions = useMemo(
    () => activeSessions.filter((session) => !session.projectless),
    [activeSessions],
  );
  const reorderSessions = useCallback((sourceId: string, targetId: string, position: "before" | "after") => {
    setSessionOrder((previous) => moveSessionId(
      applySessionOrder(activeSessions, previous, (session) => session.id).map((session) => session.id),
      sourceId,
      targetId,
      position,
    ));
  }, [activeSessions, setSessionOrder]);
  const visibleSessions = useMemo(
    () => projectSessions.filter((session) => !hiddenProjectRoots.has(session.projectRoot ?? session.cwd)),
    [hiddenProjectRoots, projectSessions],
  );
  const visibleRememberedProjects = useMemo(
    () => [...rememberedProjectRoots]
      .filter((projectRoot) => !hiddenProjectRoots.has(projectRoot))
      .map((cwd) => ({ cwd })),
    [hiddenProjectRoots, rememberedProjectRoots],
  );
  const projectGroups = useMemo(
    () => applyProjectOrder(buildSessionProjectGroups(
      visibleSessions,
      selectedCwd && selectedProject && !hiddenProjectRoots.has(selectedProject)
        ? { cwd: selectedCwd, projectRoot: selectedProject }
        : null,
      visibleRememberedProjects,
    ), projectOrder, (group) => group.projectRoot),
    [hiddenProjectRoots, projectOrder, selectedCwd, selectedProject, visibleRememberedProjects, visibleSessions],
  );
  const sessionMoveTargets = useMemo<SessionMoveTarget[]>(() => projectGroups.map((group) => ({
    cwd: group.preferredCwd,
    projectRoot: group.projectRoot,
    label: projectAliases[group.projectRoot] ?? getProjectLabel(group.projectRoot),
  })), [projectAliases, projectGroups]);
  const moveSession = useCallback(async (session: SessionInfo, target: SessionMoveTarget) => {
    const response = await fetch(`/api/sessions/${encodeURIComponent(session.id)}/move`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ cwd: target.cwd }),
    });
    const body = await response.json().catch(() => ({})) as { error?: string };
    if (!response.ok) throw new Error(body.error || `HTTP ${response.status}`);
    if (selectedSessionId === session.id) {
      setSelectedCwd(target.cwd);
      onSelectSession({
        ...session,
        cwd: target.cwd,
        projectRoot: target.projectRoot,
        projectless: undefined,
        worktreeBranch: undefined,
        mainBranch: undefined,
      });
    }
    await loadSessions();
  }, [loadSessions, onSelectSession, selectedSessionId]);
  const pinnedProjectGroups = useMemo(
    () => projectGroups.filter((group) => pinnedProjectRoots.has(group.projectRoot)),
    [pinnedProjectRoots, projectGroups],
  );
  const togglePinnedProject = useCallback((projectRoot: string) => {
    setPinnedProjectRoots((previous) => {
      const next = new Set(previous);
      if (next.has(projectRoot)) next.delete(projectRoot);
      else next.add(projectRoot);
      return next;
    });
  }, [setPinnedProjectRoots]);
  const reorderProjects = useCallback((sourceRoot: string, targetRoot: string, position: "before" | "after") => {
    setProjectOrder(() => moveProjectRoot(
      projectGroups.map((group) => group.projectRoot),
      sourceRoot,
      targetRoot,
      position,
    ));
  }, [projectGroups, setProjectOrder]);
  const renameProject = useCallback((projectRoot: string, alias: string) => {
    setProjectAliases((previous) => {
      const next = { ...previous };
      const normalized = alias.trim().slice(0, 80);
      if (normalized && normalized !== getProjectLabel(projectRoot)) next[projectRoot] = normalized;
      else delete next[projectRoot];
      return next;
    });
  }, [setProjectAliases]);
  const removeProject = useCallback((projectRoot: string) => {
    const fallback = projectGroups.find((group) => group.projectRoot !== projectRoot);
    setRememberedProjectRoots((previous) => {
      if (!previous.has(projectRoot)) return previous;
      const next = new Set(previous);
      next.delete(projectRoot);
      return next;
    });
    setHiddenProjectRoots((previous) => {
      const next = new Set(previous);
      next.add(projectRoot);
      return next;
    });
    setPinnedProjectRoots((previous) => {
      if (!previous.has(projectRoot)) return previous;
      const next = new Set(previous);
      next.delete(projectRoot);
      return next;
    });
    setProjectAliases((previous) => {
      if (!(projectRoot in previous)) return previous;
      const next = { ...previous };
      delete next[projectRoot];
      return next;
    });
    if (selectedProject === projectRoot) setSelectedCwd(fallback?.preferredCwd ?? null);
  }, [projectGroups, selectedProject, setHiddenProjectRoots, setPinnedProjectRoots, setProjectAliases, setRememberedProjectRoots]);

  // Persist the first displayed order, including newly discovered projects.
  // Later session activity must not move projects that have never been dragged.
  // Drop stale keys only after a successful catalog load.
  useEffect(() => {
    if (loading || error) return;
    const validKeys = new Set(projectGroups.map((group) => group.key));
    const prune = (previous: Set<string>) => {
      const next = new Set([...previous].filter((key) => validKeys.has(key)));
      return next.size === previous.size ? previous : next;
    };
    setCollapsedProjectKeys(prune);
    setProjectOrder((previous) => reconcileProjectOrder(previous, projectGroups.map((group) => group.projectRoot)));
  }, [projectGroups, loading, error, setCollapsedProjectKeys, setProjectOrder]);

  useEffect(() => {
    if (loading || error) return;
    const validIds = new Set(activeSessions.map((session) => session.id));
    setSessionOrder((previous) => {
      const next = previous.filter((id) => validIds.has(id));
      return next.length === previous.length ? previous : next;
    });
  }, [activeSessions, error, loading, setSessionOrder]);

  return (
    <>
    <SidebarShell>
      <div className="sr-only" role="status" aria-live="polite" aria-atomic="true">
        {completionAnnouncement
          ? completionAnnouncement.count === 1
            ? t("sidebar.taskCompleted", { title: completionAnnouncement.title })
            : t("sidebar.tasksCompleted", { count: completionAnnouncement.count, title: completionAnnouncement.title })
          : ""}
      </div>
      {customPathOpen && (
        <DirectoryPicker
          busy={customPathValidating}
          error={customPathError}
          onCancel={() => {
            setCustomPathOpen(false);
            setCustomPathError(null);
          }}
          onSelect={(path) => void commitCustomPath(path)}
        />
      )}
      <SidebarNavigation
        onOpenConversationSearch={() => setConversationSearchOpen(true)}
        primaryActionRef={primaryActionRef}
        onOpenSettings={onOpenSettings}
        activityView={activity.open}
        activityShortcut={activityShortcut}
        onToggleActivity={toggleActivityView}
        selectedCwd={selectedCwd}
        selectedCwdProp={selectedCwdProp}
        projectGroups={projectGroups}
        pinnedProjectGroups={pinnedProjectGroups}
        projectAliases={projectAliases}
        setSelectedCwd={setSelectedCwd}
        setCollapsedProjectKeys={setCollapsedProjectKeys}
        handleNewSessionInProject={handleNewSessionInProject}
        onRequestNewSession={onRequestNewSession}
        handleDefaultCwd={handleDefaultCwd}
        togglePinnedProject={togglePinnedProject}
      />
      {activity.mounted && <SidebarActivityArea
        active={activity.open && sidebarVisible} catalog={allSessions} flags={sessionFlags} flagsReady={flagsReady}
        catalogComplete={catalogComplete} loading={loading} unavailable={Boolean(error) || runtimeState.unavailable}
        snapshots={runtimeState.snapshots} running={runningSessionIds} unread={unreadSessionIds}
        selectedId={selectedSessionId} projectAliases={projectAliases}
        select={onSelectActivitySession ?? (async session => { onSelectSession(session); return true; })}
        retryCatalog={() => { void loadSessions(); }} markRead={markSessionsRead}
        openArchived={() => onOpenSettings?.("archived")}
      />}
      <div className={styles.projectMode} hidden={activity.open}>
      {onSelectRoom ? (
        <RoomSidebarSection
          sessions={activeSessions}
          selectedSessionId={selectedSessionId}
          selectedRoomId={selectedRoomId ?? null}
          activeProjectRoot={activeProjectRoot}
          initialRoomId={initialRoomId}
          refreshKey={refreshKey}
          onSelectSession={handleSelectSessionFromList}
          onSelectRoom={onSelectRoom}
          onInitialRestoreDone={onInitialRoomRestoreDone}
        />
      ) : null}
      <SubagentSidebarContext.Provider value={subagentSidebar}>
      <SidebarProjectArea
        loading={loading} error={error}
        handleDefaultCwd={handleDefaultCwd} handleCustomPathClick={handleCustomPathClick}
        projectGroups={projectGroups} selectedProject={selectedProject}
        collapsedProjectKeys={collapsedProjectKeys}
        setCollapsedProjectKeys={setCollapsedProjectKeys}
        selectedSessionId={selectedSessionId} runningSessionIds={runningSessionIds} unreadSessionIds={unreadSessionIds}
        moveTargets={sessionMoveTargets} setSelectedCwd={setSelectedCwd}
        handleSelectSessionFromList={handleSelectSessionFromList} handleNewSessionInProject={handleNewSessionInProject}
        loadSessions={loadSessions} handleSessionDeletedWithUndo={handleSessionDeletedWithUndo}
        sessionFlags={sessionFlags} patchSessionFlag={patchSessionFlag}
        duplicateSession={duplicateSession} markSessionUnread={(session) => markSessionUnread(session.id)} moveSession={moveSession} pinnedProjectRoots={pinnedProjectRoots} projectAliases={projectAliases}
        mutedProjectRoots={mutedProjectRoots} toggleProjectMuted={toggleProjectMuted}
        togglePinnedProject={togglePinnedProject} renameProject={renameProject} removeProject={removeProject}
        onReorderProjects={reorderProjects}
        sessionOrder={sessionOrder} onReorderSessions={reorderSessions}
      />
      <SidebarChatArea
        sessions={projectlessSessions}
        selectedSessionId={selectedSessionId}
        runningSessionIds={runningSessionIds}
        unreadSessionIds={unreadSessionIds}
        moveTargets={sessionMoveTargets}
        sessionFlags={sessionFlags}
        onNewChat={() => onRequestNewSession?.()}
        onSelectSession={handleSelectSessionFromList}
        onRenamed={() => void loadSessions()}
        onSessionDeleted={handleSessionDeletedWithUndo}
        onFlagChange={patchSessionFlag}
        onDuplicate={duplicateSession}
        onMarkUnread={(session) => markSessionUnread(session.id)}
        onMoveSession={moveSession}
        sessionOrder={sessionOrder}
        onReorderSessions={reorderSessions}
      />
      </SubagentSidebarContext.Provider>
      </div>
      <SidebarFooter
        deletedToast={deletedSessionToast}
        archivedToast={archivedSessionToast}
        onUndoDelete={handleUndoDelete}
        onUndoArchive={undoArchive}
      />
    </SidebarShell>
    {conversationSearchOpen ? (
      <ConversationSearchDialog
        sessions={allSessions}
        flags={sessionFlags}
        hasProject={Boolean(activeProjectRoot)}
        onClose={() => setConversationSearchOpen(false)}
        onSelect={(session, entryId) => {
          if (onSelectSearchResult) onSelectSearchResult(session, entryId);
          else onSelectSession(session);
        }}
        onSelectSession={onSelectSession}
        onOpenSettings={(key, itemId) => onOpenSettings?.(key, itemId)}
        onNewChat={() => {
          if (onRequestNewSession) onRequestNewSession();
          else if (selectedCwd) handleNewSessionInProject(selectedCwd);
          else void handleDefaultCwd();
        }}
        onOpenProject={handleCustomPathClick}
        workspaceCwd={activeProjectRoot ? selectedCwd ?? activeProjectRoot : null}
        onOpenFile={onOpenSearchFile}
      />
    ) : null}
    </>
  );
}));
