"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { createTaskLogBuffer, LIVE_LOG_READ_BYTES, type LogLayout } from "@/lib/background-tasks/live-log";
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
  layout?: LogLayout;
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
  const [state, setState] = useState<BackgroundTaskOutputState & { source?: string }>(EMPTY_OUTPUT);
  const active = useRef<{ source: string; buffer: ReturnType<typeof createTaskLogBuffer> } | null>(null);

  const taskId = task?.id;
  const taskSessionId = task?.sessionId;
  const taskStatus = task?.status;
  const taskLogMode = task?.logMode;
  const taskRevision = task?.revision;
  const source = JSON.stringify([taskSessionId, taskId, taskLogMode, redirect, fullMode]);

  useEffect(() => {
    if (!open || !taskId || !taskSessionId || (!redirect && taskLogMode === "unavailable")) {
      active.current = null;
      setState(EMPTY_OUTPUT);
      return;
    }

    // Keep the same cursor through a status change so the final read doesn't
    // discard the live window or jump back to the start of a large document.
    if (active.current?.source !== source) {
      active.current = { source, buffer: createTaskLogBuffer(fullMode) };
      setState({ ...EMPTY_OUTPUT, source, loading: true });
    }
    const { buffer } = active.current;
    const fetchSlice = async (signal: AbortSignal) => {
      const params = new URLSearchParams();
      if (redirect) params.set("redirect", redirect);
      const offset = buffer.nextOffset;
      if (fullMode) params.set("full", "1");
      if (offset !== undefined) {
        params.set("offset", String(offset));
        params.set("maxBytes", String(LIVE_LOG_READ_BYTES));
      }
      const qs = params.toString();
      const url = `/api/agent/${encodeURIComponent(taskSessionId)}/background-tasks/${encodeURIComponent(taskId)}/output${qs ? "?" + qs : ""}`;
      const response = await fetch(url, { cache: "no-store", signal });
      if (!response.ok) {
        throw new Error(`HTTP ${response.status}`);
      }
      const slice = await response.json() as BackgroundTaskOutputSlice;
      if (signal.aborted) return;

      if (taskStatus === "running" && slice.status !== "running") markBackgroundTaskChanged(taskSessionId);
      const output = buffer.append(slice);
      setState(prev => prev.layout === output.layout && prev.size === output.size && !prev.error
        ? prev : { ...output, source, loading: false, error: null });
    };

    const refresh = (signal: AbortSignal) => fetchSlice(signal).catch(err => {
      if (signal.aborted) return;
      setState((prev) => ({
        ...prev,
        loading: false,
        error: err instanceof Error ? err.message : String(err),
      }));
    });
    if (taskStatus === "running") {
      const poller = pollVisibleDocument(refresh, 500);
      return () => poller.stop();
    }
    const controller = new AbortController();
    void refresh(controller.signal);
    return () => controller.abort();
  }, [fullMode, open, redirect, source, taskId, taskLogMode, taskRevision, taskSessionId, taskStatus]);

  return state.source === source ? state : EMPTY_OUTPUT;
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
