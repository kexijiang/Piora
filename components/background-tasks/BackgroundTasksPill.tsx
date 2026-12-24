"use client";

import { useCallback, useEffect, useState } from "react";
import { useI18n } from "@/hooks/useI18n";
import {
  dismissBackgroundTask,
  useSessionBackgroundTasks,
} from "@/hooks/useBackgroundTasks";
import type { BackgroundTaskStatus, BackgroundTaskSummary } from "@/lib/background-tasks/types";
import { AliIcon } from "../AliIcon";
import { BackgroundTasksDrawer } from "./BackgroundTasksDrawer";
import { formatTaskDuration, getTaskDisplayLabel } from "./format";
import styles from "./BackgroundTasks.module.css";

export const OPEN_BACKGROUND_TASKS_EVENT = "piora:open-background-tasks";

export function openBackgroundTasksDrawer(sessionId?: string): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new CustomEvent(OPEN_BACKGROUND_TASKS_EVENT, { detail: { sessionId } }));
}

function settledDotClass(tasks: readonly BackgroundTaskSummary[]): string {
  const hasFailed = tasks.some((item) => item.status === "failed" || item.status === "interrupted");
  if (hasFailed) return `${styles.dot} ${styles.dotFailed}`;
  const hasCompleted = tasks.some((item) => item.status === "completed");
  if (hasCompleted) return `${styles.dot} ${styles.dotCompleted}`;
  return `${styles.dot} ${styles.dotNeutral}`;
}

function taskDotClass(status: BackgroundTaskStatus): string {
  if (status === "running") return styles.dot;
  if (status === "completed") return `${styles.dot} ${styles.dotCompleted}`;
  if (status === "failed" || status === "interrupted") return `${styles.dot} ${styles.dotFailed}`;
  return `${styles.dot} ${styles.dotNeutral}`;
}

export function BackgroundTasksPill({
  sessionId,
  foregroundBusy = false,
}: {
  sessionId?: string;
  foregroundBusy?: boolean;
}) {
  const { t } = useI18n();
  const { tasks, runningCount, refresh } = useSessionBackgroundTasks(sessionId, "session", Boolean(sessionId));
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [selectedTaskKey, setSelectedTaskKey] = useState<string | null>(null);
  const [collapsed, setCollapsed] = useState(false);
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    setDrawerOpen(false);
    setSelectedTaskKey(null);
  }, [sessionId]);

  useEffect(() => {
    if (!sessionId) return;
    const handler = (event: Event) => {
      const targetId = (event as CustomEvent<{ sessionId?: string }>).detail?.sessionId;
      if (targetId && targetId !== sessionId) return;
      setDrawerOpen(true);
    };
    window.addEventListener(OPEN_BACKGROUND_TASKS_EVENT, handler);
    return () => window.removeEventListener(OPEN_BACKGROUND_TASKS_EVENT, handler);
  }, [sessionId]);

  useEffect(() => {
    if (runningCount <= 0) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1_000);
    return () => clearInterval(timer);
  }, [runningCount]);

  const openForTask = useCallback((task?: BackgroundTaskSummary) => {
    setSelectedTaskKey(task ? `${task.sessionId}:${task.id}` : null);
    setDrawerOpen(true);
  }, []);

  const dismissSettled = useCallback(async () => {
    const finished = tasks.filter((item) => item.status !== "running");
    if (!finished.length) return;
    await Promise.allSettled(finished.map((item) => dismissBackgroundTask(item.sessionId, item.id)));
    refresh();
  }, [refresh, tasks]);

  if (!sessionId || (tasks.length === 0 && !drawerOpen)) return null;

  const running = tasks.filter((item) => item.status === "running");
  const isRunning = running.length > 0;
  const visibleChips = (isRunning ? running : tasks).slice(0, 3);
  const leadLabel = isRunning
    ? t(running.length === 1 ? "backgroundTask.pillRunning" : "backgroundTask.pillRunningPlural", {
      count: running.length,
    })
    : t(tasks.length === 1 ? "backgroundTask.pillSettled" : "backgroundTask.pillSettledPlural", {
      count: tasks.length,
    });

  return (
    <>
      {tasks.length > 0 && (
        <div
          className={`${styles.bar} ${isRunning ? "" : styles.barSettled}`}
          role="status"
          data-testid="background-tasks-pill"
          data-background-tasks-running={isRunning ? "true" : "false"}
        >
          <span className={styles.lead}>
            <span className={isRunning ? styles.dot : settledDotClass(tasks)} aria-hidden="true" />
            <AliIcon name="terminal" size={13} />
            <span>{leadLabel}</span>
            {isRunning && !foregroundBusy && (
              <span className={styles.idleHint}>· {t("backgroundTask.pillIdleHint")}</span>
            )}
          </span>

          {!collapsed && visibleChips.length > 0 && (
            <div className={styles.pills}>
              {visibleChips.map((task) => {
                const elapsed = (task.endedAt ?? now) - task.startedAt;
                return (
                  <button
                    key={`${task.sessionId}:${task.id}`}
                    type="button"
                    className={styles.pill}
                    onClick={() => openForTask(task)}
                    title={task.command}
                    data-testid={`bg-task-chip-${task.id}`}
                  >
                    {!isRunning && <span className={taskDotClass(task.status)} aria-hidden="true" />}
                    <span className={styles.pillTitle}>{getTaskDisplayLabel(task)}</span>
                    <span className={styles.pillTime}>{formatTaskDuration(elapsed)}</span>
                  </button>
                );
              })}
            </div>
          )}

          <div className={styles.barActions}>
            <button
              type="button"
              className={styles.barAction}
              data-testid="bg-tasks-open-drawer"
              onClick={() => openForTask(visibleChips[0])}
            >
              {t("backgroundTask.pillOpen")}
            </button>
            <button
              type="button"
              className={styles.barIconBtn}
              onClick={() => setCollapsed((prev) => !prev)}
              aria-expanded={!collapsed}
              aria-label={t(collapsed ? "backgroundTask.pillExpand" : "backgroundTask.pillCollapse")}
              title={t(collapsed ? "backgroundTask.pillExpand" : "backgroundTask.pillCollapse")}
            >
              <AliIcon name={collapsed ? "chevron-right" : "chevron-down"} size={13} />
            </button>
            {!isRunning && (
              <button
                type="button"
                className={styles.barIconBtn}
                data-testid="bg-tasks-dismiss-settled"
                onClick={() => void dismissSettled()}
                aria-label={t("backgroundTask.action.dismiss")}
                title={t("backgroundTask.action.dismiss")}
              >
                <AliIcon name="close" size={13} />
              </button>
            )}
          </div>
        </div>
      )}

      <BackgroundTasksDrawer
        sessionId={sessionId}
        open={drawerOpen}
        initialTaskKey={selectedTaskKey}
        onClose={() => setDrawerOpen(false)}
      />
    </>
  );
}
