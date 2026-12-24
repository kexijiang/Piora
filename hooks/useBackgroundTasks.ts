"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type {
  BackgroundTaskOutputSlice,
  BackgroundTaskSummary,
  TaskLogTarget,
} from "@/lib/background-tasks/types";
import { pollVisibleDocument } from "@/lib/visible-poller";
import {
  markBackgroundTaskChanged,
  refreshRunningTaskSnapshots,
  subscribeBackgroundTaskChanges,
} from "./useTaskStatus";

export type BackgroundTasksScope = "session" | "all";

interface TasksResponse {
  tasks: BackgroundTaskSummary[];
  runningCount: number;
}

export function useSessionBackgroundTasks(
  sessionId: string | undefined,
  scope: BackgroundTasksScope = "session",
  enabled = true,
) {
  const [tasks, setTasks] = useState<BackgroundTaskSummary[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const requestIdRef = useRef(0);
  const controllerRef = useRef<AbortController | null>(null);

  const fetchTasks = useCallback(async (silent = false) => {
    if (!sessionId || !enabled) return;
    controllerRef.current?.abort();
    const controller = new AbortController();
    controllerRef.current = controller;
    const requestId = ++requestIdRef.current;
    if (!silent) setLoading(true);

    try {
      const qs = scope === "all" ? "?scope=all" : "";
      const response = await fetch(
        `/api/agent/${encodeURIComponent(sessionId)}/background-tasks${qs}`,
        { cache: "no-store", signal: controller.signal },
      );
      if (!response.ok) {
        if (response.status === 404) {
          if (requestId === requestIdRef.current) {
            setTasks([]);
            setError(null);
          }
          return;
        }
        throw new Error(`HTTP ${response.status}`);
      }
      const data = await response.json() as TasksResponse;
      if (requestId === requestIdRef.current && !controller.signal.aborted) {
        setTasks(Array.isArray(data.tasks) ? data.tasks : []);
        setError(null);
      }
    } catch (err) {
      if (controller.signal.aborted) return;
      if (requestId === requestIdRef.current) {
        setError(err instanceof Error ? err.message : String(err));
      }
    } finally {
      if (requestId === requestIdRef.current) {
        controllerRef.current = null;
        setLoading(false);
      }
    }
  }, [enabled, scope, sessionId]);

  useEffect(() => {
    if (!sessionId || !enabled) {
      setTasks([]);
      setError(null);
      setLoading(false);
      return;
    }
    void fetchTasks(false);
    const channel = scope === "all" ? "*" : sessionId;
    const unsubscribe = subscribeBackgroundTaskChanges(channel, () => {
      void fetchTasks(true);
    });
    const onVisible = () => {
      if (document.visibilityState === "visible") void fetchTasks(true);
    };
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("online", onVisible);
    return () => {
      unsubscribe();
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("online", onVisible);
      controllerRef.current?.abort();
    };
  }, [enabled, fetchTasks, scope, sessionId]);

  const runningCount = tasks.filter((item) => item.status === "running").length;
  // A missed SSE notification must not strand a running badge, including
  // detached tasks for which there is no output request to observe an exit.
  useEffect(() => {
    if (!enabled || !sessionId || !runningCount) return;
    const timer = setInterval(() => {
      if (document.visibilityState === "visible" && !controllerRef.current) void fetchTasks(true);
    }, 2_500);
    return () => clearInterval(timer);
  }, [enabled, fetchTasks, runningCount, sessionId]);
  const refresh = useCallback(() => {
    void fetchTasks(false);
  }, [fetchTasks]);

  return { tasks, runningCount, loading, error, refresh };
}

export interface BackgroundTaskOutputState {
  content: string;
  size: number;
  truncated: boolean;
  tooLarge: boolean;
  loading: boolean;
  error: string | null;
}

const EMPTY_OUTPUT: BackgroundTaskOutputState = {
  content: "",
  size: 0,
  truncated: false,
  tooLarge: false,
  loading: false,
  error: null,
};

export function useBackgroundTaskOutput(
  task: BackgroundTaskSummary | null,
  open: boolean,
  fullMode: boolean,
  redirect?: TaskLogTarget["stream"],
): BackgroundTaskOutputState {
  const [state, setState] = useState<BackgroundTaskOutputState>(EMPTY_OUTPUT);
  const nextOffsetRef = useRef<number | null>(null);
  const loadedFullRef = useRef(false);

  const taskId = task?.id;
  const taskSessionId = task?.sessionId;
  const taskStatus = task?.status;
  const taskLogMode = task?.logMode;
  const taskRevision = task?.revision;

  useEffect(() => {
    nextOffsetRef.current = null;
    loadedFullRef.current = false;
    if (!open || !taskId || !taskSessionId || (!redirect && taskLogMode === "unavailable")) {
      setState(EMPTY_OUTPUT);
      return;
    }

    let cancelled = false;
    const fetchSlice = async (signal: AbortSignal, isInitial: boolean) => {
      const params = new URLSearchParams();
      if (redirect) params.set("redirect", redirect);
      if (fullMode && !loadedFullRef.current) {
        params.set("full", "1");
      } else if (nextOffsetRef.current !== null) {
        params.set("offset", String(nextOffsetRef.current));
      }
      const qs = params.toString();
      const url = `/api/agent/${encodeURIComponent(taskSessionId)}/background-tasks/${encodeURIComponent(taskId)}/output${qs ? "?" + qs : ""}`;
      if (isInitial) {
        setState({ ...EMPTY_OUTPUT, loading: true });
      }
      const response = await fetch(url, { cache: "no-store", signal });
      if (!response.ok) {
        throw new Error(`HTTP ${response.status}`);
      }
      const slice = await response.json() as BackgroundTaskOutputSlice;
      if (cancelled || signal.aborted) return;

      if (taskStatus === "running" && slice.status !== "running") markBackgroundTaskChanged(taskSessionId);
      const requestedOffset = nextOffsetRef.current;
      if (fullMode && !loadedFullRef.current) {
        loadedFullRef.current = true;
        nextOffsetRef.current = slice.nextOffset;
        setState({
          content: slice.content,
          size: slice.size,
          truncated: slice.truncated,
          tooLarge: Boolean(slice.tooLarge),
          loading: false,
          error: null,
        });
        return;
      }

      if (requestedOffset === null || slice.offset < requestedOffset) {
        nextOffsetRef.current = slice.nextOffset;
        setState({
          content: slice.content,
          size: slice.size,
          truncated: slice.truncated,
          tooLarge: Boolean(slice.tooLarge),
          loading: false,
          error: null,
        });
      } else {
        nextOffsetRef.current = slice.nextOffset;
        setState((prev) => ({
          content: slice.content ? prev.content + slice.content : prev.content,
          size: slice.size,
          truncated: prev.truncated || slice.truncated,
          tooLarge: prev.tooLarge || Boolean(slice.tooLarge),
          loading: false,
          error: null,
        }));
      }
    };

    if (taskStatus === "running") {
      let first = true;
      const poller = pollVisibleDocument(async (signal) => {
        const isInitial = first;
        first = false;
        try {
          await fetchSlice(signal, isInitial);
        } catch (err) {
          if (cancelled || signal.aborted) return;
          setState((prev) => ({
            ...prev,
            loading: false,
            error: err instanceof Error ? err.message : String(err),
          }));
        }
      }, 1_000);
      return () => {
        cancelled = true;
        poller.stop();
      };
    }

    const controller = new AbortController();
    void fetchSlice(controller.signal, true).catch((err) => {
      if (cancelled || controller.signal.aborted) return;
      setState((prev) => ({
        ...prev,
        loading: false,
        error: err instanceof Error ? err.message : String(err),
      }));
    });
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [fullMode, open, redirect, taskId, taskLogMode, taskRevision, taskSessionId, taskStatus]);

  return state;
}

export async function stopBackgroundTask(
  sessionId: string,
  taskId: string,
  force = false,
): Promise<{ task: BackgroundTaskSummary; alreadyExited?: boolean }> {
  const response = await fetch(
    `/api/agent/${encodeURIComponent(sessionId)}/background-tasks/${encodeURIComponent(taskId)}/stop`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ force }),
    },
  );
  const payload = await response.json().catch(() => ({})) as {
    task?: BackgroundTaskSummary;
    alreadyExited?: boolean;
    error?: string;
  };
  markBackgroundTaskChanged(sessionId);
  refreshRunningTaskSnapshots();
  if (!response.ok || !payload.task) {
    throw new Error(payload.error || `HTTP ${response.status}`);
  }
  return { task: payload.task, alreadyExited: payload.alreadyExited };
}

export async function dismissBackgroundTask(
  sessionId: string,
  taskId: string,
): Promise<BackgroundTaskSummary> {
  const response = await fetch(
    `/api/agent/${encodeURIComponent(sessionId)}/background-tasks/${encodeURIComponent(taskId)}`,
    { method: "DELETE" },
  );
  const payload = await response.json().catch(() => ({})) as {
    task?: BackgroundTaskSummary;
    error?: string;
  };
  markBackgroundTaskChanged(sessionId);
  refreshRunningTaskSnapshots();
  if (!response.ok || !payload.task) {
    throw new Error(payload.error || `HTTP ${response.status}`);
  }
  return payload.task;
}

export async function downloadBackgroundTaskLog(sessionId: string, taskId: string, redirect?: TaskLogTarget["stream"]): Promise<void> {
  const params = new URLSearchParams({ download: "1" });
  if (redirect) params.set("redirect", redirect);
  const url = `/api/agent/${encodeURIComponent(sessionId)}/background-tasks/${encodeURIComponent(taskId)}/output?${params}`;
  const response = await fetch(url, { cache: "no-store" });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const blob = await response.blob();
  const objectUrl = URL.createObjectURL(blob);
  try {
    const link = document.createElement("a");
    link.href = objectUrl;
    link.download = `background-task-${taskId}.log`;
    document.body.appendChild(link);
    link.click();
    link.remove();
  } finally {
    setTimeout(() => URL.revokeObjectURL(objectUrl), 1_000);
  }
}
