"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRunningTaskRuntimeState } from "@/hooks/useTaskStatus";
import type { SessionInfo } from "@/lib/types";
import { filterMutedSessionIds } from "@/lib/project-notification-preferences";
import {
  OPTIMISTIC_SESSION_ACTIVITY_TTL_MS,
  SESSION_ACTIVITY_EVENT,
  loadUnreadSessionIds,
  mergeOptimisticSessionActivity,
  saveUnreadSessionIds,
  type OptimisticSessionActivity,
  type SessionActivityDetail,
} from "./sidebar-utils";

export interface SessionCompletionAnnouncement {
  count: number;
  title: string;
}

export function useSessionCatalog({ selectedSessionId, refreshKey, mutedProjectRoots }: { selectedSessionId: string | null; refreshKey?: number; mutedProjectRoots: ReadonlySet<string> }) {
  const [allSessions, setAllSessions] = useState<SessionInfo[]>([]);
  const [loading, setLoading] = useState(true);
  const [catalogComplete, setCatalogComplete] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fallbackRunningSessionIds, setFallbackRunningSessionIds] = useState<Set<string>>(() => new Set());
  const [unreadSessionIds, setUnreadSessionIds] = useState<Set<string>>(() => loadUnreadSessionIds());
  const [completionAnnouncement, setCompletionAnnouncement] = useState<SessionCompletionAnnouncement | null>(null);
  const previousRunningSessionIdsRef = useRef<Set<string>>(new Set());
  const optimisticModifiedRef = useRef(new Map<string, OptimisticSessionActivity>());
  const loadSessionsRequest = useRef<AbortController | null>(null);
  const runtimeState = useRunningTaskRuntimeState();
  const subagentCounts = useMemo(() => new Map(runtimeState.snapshots.filter(snapshot => snapshot.runningSubagentCount)
    .map(snapshot => [snapshot.id, snapshot.runningSubagentCount!])), [runtimeState.snapshots]);
  const runningSessionIds = useMemo(() => {
    if (!runtimeState.ready) return fallbackRunningSessionIds;
    return new Set(runtimeState.snapshots
      .filter((snapshot) => snapshot.runtime !== "idle")
      .map((snapshot) => snapshot.id));
  }, [fallbackRunningSessionIds, runtimeState.ready, runtimeState.snapshots]);

  const bumpSessionsModified = useCallback((activities: readonly SessionActivityDetail[]) => {
    const now = Date.now();
    for (const [id, activity] of optimisticModifiedRef.current) {
      if (activity.expiresAt <= now) optimisticModifiedRef.current.delete(id);
    }
    const bumped = new Map<string, string>();
    for (const { sessionId, at } of activities) {
      const previous = optimisticModifiedRef.current.get(sessionId);
      if (!sessionId || !Number.isFinite(Date.parse(at)) || (previous && previous.modified >= at)) continue;
      optimisticModifiedRef.current.set(sessionId, { modified: at, expiresAt: now + OPTIMISTIC_SESSION_ACTIVITY_TTL_MS });
      bumped.set(sessionId, at);
    }
    if (bumped.size === 0) return;
    setAllSessions((current) => {
      let changed = false;
      const next = current.map((session) => {
        const modified = bumped.get(session.id);
        if (!modified || session.modified >= modified) return session;
        changed = true;
        return { ...session, modified };
      });
      return changed ? next : current;
    });
  }, []);

  const loadSessions = useCallback(async (showLoading = false) => {
    loadSessionsRequest.current?.abort();
    const request = new AbortController();
    loadSessionsRequest.current = request;
    try {
      if (showLoading) {
        setLoading(true);
        setCatalogComplete(false);
      }
      const sessions = new Map<string, SessionInfo>();
      let offset: number | null = 0;
      let version: string | undefined;
      let retried = false;
      let trySnapshot = showLoading;
      while (offset !== null) {
        const query = new URLSearchParams({ view: "sidebar", offset: String(offset) });
        if (version) query.set("version", version);
        if (trySnapshot) query.set("snapshot", "1");
        trySnapshot = false;
        const response = await fetch("/api/sessions?" + query, { signal: request.signal });
        if (response.status === 409 && !retried) {
          retried = true;
          version = undefined;
          offset = 0;
          sessions.clear();
          continue;
        }
        if (!response.ok) throw new Error("HTTP " + response.status);
        const data = await response.json() as { sessions: SessionInfo[]; runningSessionIds?: string[]; version?: string; nextOffset?: number | null; catalogRefreshing?: boolean };
        if (request.signal.aborted) return;
        if (data.catalogRefreshing) {
          setAllSessions(mergeOptimisticSessionActivity(data.sessions, optimisticModifiedRef.current));
          setFallbackRunningSessionIds(new Set(data.runningSessionIds ?? []));
          setLoading(false);
          continue;
        }
        version = data.version;
        for (const session of data.sessions) sessions.set(session.id, session);
        if (offset === 0) setFallbackRunningSessionIds(new Set(data.runningSessionIds ?? []));
        if (offset === 0 && showLoading) {
          setAllSessions(mergeOptimisticSessionActivity([...sessions.values()], optimisticModifiedRef.current));
          setLoading(false);
        }
        offset = typeof data.nextOffset === "number" && data.nextOffset > offset ? data.nextOffset : null;
      }
      if (request.signal.aborted) return;
      setAllSessions(mergeOptimisticSessionActivity([...sessions.values()], optimisticModifiedRef.current, { complete: true }));
      const existingIds = new Set(sessions.keys());
      setUnreadSessionIds((previous) => {
        if (previous.size === 0) return previous;
        const next = new Set([...previous].filter((id) => existingIds.has(id)));
        return next.size === previous.size ? previous : next;
      });
      setError(null);
      setCatalogComplete(true);
    } catch (caught) {
      if (!request.signal.aborted) {
        setCatalogComplete(false);
        setError(String(caught));
      }
    } finally {
      if (loadSessionsRequest.current === request) {
        loadSessionsRequest.current = null;
        setLoading(false);
      }
    }
  }, []);

  const initialLoadDone = useRef(false);
  useEffect(() => {
    const first = !initialLoadDone.current;
    initialLoadDone.current = true;
    void loadSessions(first);
  }, [loadSessions, refreshKey]);
  useEffect(() => {
    const optimisticModified = optimisticModifiedRef.current;
    return () => {
      loadSessionsRequest.current?.abort();
      loadSessionsRequest.current = null;
      optimisticModified.clear();
    };
  }, []);

  useEffect(() => {
    const onSessionActivity = (event: Event) => {
      const detail = (event as CustomEvent<SessionActivityDetail>).detail;
      if (detail?.sessionId) bumpSessionsModified([detail]);
    };
    window.addEventListener(SESSION_ACTIVITY_EVENT, onSessionActivity);
    return () => window.removeEventListener(SESSION_ACTIVITY_EVENT, onSessionActivity);
  }, [bumpSessionsModified]);

  useEffect(() => { saveUnreadSessionIds(unreadSessionIds); }, [unreadSessionIds]);

  useEffect(() => {
    const previous = previousRunningSessionIdsRef.current;
    const started = [...runningSessionIds].filter((id) => !previous.has(id));
    const completed = [...previous].filter((id) => !runningSessionIds.has(id));
    const completedWithPrompts = filterMutedSessionIds(completed, allSessions, mutedProjectRoots);
    const unreadCompleted = completedWithPrompts.filter((id) => id !== selectedSessionId);
    if (completedWithPrompts.length > 0) {
      const latestId = completedWithPrompts[completedWithPrompts.length - 1];
      const latest = allSessions.find((session) => session.id === latestId);
      setCompletionAnnouncement({
        count: completedWithPrompts.length,
        title: latest?.name || latest?.firstMessage.slice(0, 80) || latestId.slice(0, 12),
      });
    } else if (completed.length > 0 || runningSessionIds.size > 0) {
      setCompletionAnnouncement(null);
    }
    if (unreadCompleted.length > 0 || runningSessionIds.size > 0) {
      setUnreadSessionIds((current) => {
        const next = new Set(current);
        runningSessionIds.forEach((id) => next.delete(id));
        unreadCompleted.forEach((id) => next.add(id));
        return next;
      });
    }
    previousRunningSessionIdsRef.current = runningSessionIds;
    if (started.length > 0 || completed.length > 0) {
      const observedAt = Date.now();
      const startedAt = new Map(runtimeState.snapshots.map((snapshot) => [snapshot.id, snapshot.startedAt]));
      const completedAt = new Date(observedAt).toISOString();
      // Apply completion activity from the shared poll without reloading the catalog.
      bumpSessionsModified([
        ...started.map((sessionId) => ({ sessionId, at: new Date(startedAt.get(sessionId) ?? observedAt).toISOString() })),
        ...completed.map((sessionId) => ({ sessionId, at: completedAt })),
      ]);
    }
  }, [allSessions, bumpSessionsModified, mutedProjectRoots, runningSessionIds, runtimeState.snapshots, selectedSessionId]);

  useEffect(() => {
    setUnreadSessionIds((previous) => {
      const next = new Set(filterMutedSessionIds(previous, allSessions, mutedProjectRoots));
      return next.size === previous.size ? previous : next;
    });
  }, [allSessions, mutedProjectRoots]);

  useEffect(() => {
    if (!selectedSessionId) return;
    setUnreadSessionIds((previous) => {
      if (!previous.has(selectedSessionId)) return previous;
      const next = new Set(previous); next.delete(selectedSessionId); return next;
    });
  }, [selectedSessionId]);

  const markSessionUnread = useCallback((sessionId: string) => {
    setUnreadSessionIds((previous) => {
      if (previous.has(sessionId)) return previous;
      const next = new Set(previous);
      next.add(sessionId);
      return next;
    });
  }, []);

  const markSessionsRead = useCallback((ids: ReadonlySet<string>) => {
    setUnreadSessionIds(previous => {
      const next = new Set([...previous].filter(id => !ids.has(id)));
      return next.size === previous.size ? previous : next;
    });
  }, []);

  return { allSessions, loading, catalogComplete, error, runningSessionIds, unreadSessionIds, completionAnnouncement, loadSessions, markSessionUnread, markSessionsRead, subagentCounts, runtimeState };
}
