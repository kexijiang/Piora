"use client";

import { useEffect, useState, type ReactNode } from "react";
import { useI18n } from "@/hooks/useI18n";
import { useSessionBackgroundTasks } from "@/hooks/useBackgroundTasks";
import type { BackgroundTaskStatus, BackgroundTaskSummary } from "@/lib/background-tasks/types";
import { AliIcon } from "../AliIcon";
import { BackgroundTasksDrawer } from "./BackgroundTasksDrawer";
import { getTaskDisplayLabel } from "./format";
import styles from "./BackgroundTasks.module.css";

export const OPEN_BACKGROUND_TASKS_EVENT = "piora:open-background-tasks";

export function openBackgroundTasksDrawer(sessionId?: string): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new CustomEvent(OPEN_BACKGROUND_TASKS_EVENT, { detail: { sessionId } }));
}

function taskDotClass(status: BackgroundTaskStatus): string {
  if (status === "running") return styles.dot;
  if (status === "completed") return `${styles.dot} ${styles.dotCompleted}`;
  if (status === "failed" || status === "interrupted") return `${styles.dot} ${styles.dotFailed}`;
  return `${styles.dot} ${styles.dotNeutral}`;
}

const SETTLED_NOTICE_MS = 5_000;

function TaskBar({ task, runningCount, foregroundBusy, onOpen }: {
  task: BackgroundTaskSummary;
  runningCount: number;
  foregroundBusy: boolean;
  onOpen: () => void;
}) {
  const { t } = useI18n();
  const running = task.status === "running";
  // Anchor the deadline to the actual exit, even on a reload or a late polling response.
  const [notice] = useState(() => {
    if (running) return null;
    const now = Date.now();
    const deadline = Math.min(task.endedAt ?? 0, now) + SETTLED_NOTICE_MS;
    return { deadline, expired: deadline <= now, animationDelay: Math.max(0, deadline - now - 180) + "ms" };
  });
  const [hidden, setHidden] = useState(notice?.expired ?? false);
  useEffect(() => {
    if (!notice || hidden) return;
    const timer = setTimeout(() => setHidden(true), Math.max(0, notice.deadline - Date.now()));
    return () => clearTimeout(timer);
  }, [notice, hidden]);

  if (hidden) return null;
  const label = running
    ? t(runningCount === 1 ? "backgroundTask.pillRunning" : "backgroundTask.pillRunningPlural", { count: runningCount })
    : t("activity.backgroundTasks") + " · " + t(`backgroundTask.status.${task.status}`);
  const idleHint = running && !foregroundBusy ? t("backgroundTask.pillIdleHint") : null;
  return (
    <div className={styles.bar} role="status" data-testid="background-tasks-pill"
      style={notice ? { animationDelay: notice.animationDelay } : undefined}
      data-background-tasks-running={running ? "true" : "false"}>
      <span className={taskDotClass(task.status)} aria-hidden="true" />
      <span className={styles.lead} title={idleHint ? label + " · " + idleHint : label}>
        <span className={styles.fullLabel}>{label}</span>
        <span className={styles.shortLabel}>{running ? t("backgroundTask.pillCompact", { count: runningCount }) : t(`backgroundTask.status.${task.status}`)}</span>
        {idleHint && <span className={styles.idleHint}> · {idleHint}</span>}
      </span>
      <button type="button" className={styles.pill} onClick={onOpen}
        title={task.command} data-testid={`bg-task-chip-${task.id}`}>
        {getTaskDisplayLabel(task)}
      </button>
      <button type="button" className={styles.barAction} onClick={onOpen} data-testid="bg-tasks-open-drawer">
        {runningCount > 1 ? <>
          <span className={styles.moreCount}>{t("backgroundTask.pillMore", { count: runningCount - 1 })}</span>
          <span className={styles.moreCompact}>{t("backgroundTask.pillMoreCompact")}</span>
        </> : t("backgroundTask.pillOpen")}
      </button>
      {!running && (
        <button type="button" className={styles.barIconBtn} data-testid="bg-tasks-dismiss-settled"
          onClick={() => setHidden(true)} aria-label={t("backgroundTask.drawerClose")} title={t("backgroundTask.drawerClose")}>
          <AliIcon name="close" size={13} />
        </button>
      )}
    </div>
  );
}

export function BackgroundTasksPill({
  sessionId,
  foregroundBusy = false,
  children,
}: {
  sessionId?: string;
  foregroundBusy?: boolean;
  children?: ReactNode;
}) {
  const { tasks } = useSessionBackgroundTasks(sessionId, "session", Boolean(sessionId));
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [selectedTaskKey, setSelectedTaskKey] = useState<string | null>(null);

  useEffect(() => {
    setDrawerOpen(false);
    setSelectedTaskKey(null);
    if (!sessionId) return;
    const handler = (event: Event) => {
      const targetId = (event as CustomEvent<{ sessionId?: string }>).detail?.sessionId;
      if (targetId && targetId !== sessionId) return;
      setSelectedTaskKey(null);
      setDrawerOpen(true);
    };
    window.addEventListener(OPEN_BACKGROUND_TASKS_EVENT, handler);
    return () => window.removeEventListener(OPEN_BACKGROUND_TASKS_EVENT, handler);
  }, [sessionId]);

  if (!sessionId) return null;
  const current = tasks.filter(item => item.sessionId === sessionId);
  const running = current.filter(item => item.status === "running");
  const task = running[0] ?? current.reduce<BackgroundTaskSummary | undefined>(
    (latest, item) => (item.endedAt ?? 0) > (latest?.endedAt ?? 0) ? item : latest, undefined,
  );
  return (
    <>
      <div className={styles.notices}>
        {task && <TaskBar key={`${sessionId}:${task.id}:${task.status}:${task.endedAt}`}
          task={task} runningCount={running.length} foregroundBusy={foregroundBusy}
          onOpen={() => {
            setSelectedTaskKey(`${sessionId}:${task.id}`);
            setDrawerOpen(true);
          }} />}
        {children}
      </div>
      {drawerOpen && <BackgroundTasksDrawer
        sessionId={sessionId}
        open={drawerOpen}
        initialTaskKey={selectedTaskKey}
        onClose={() => setDrawerOpen(false)}
      />}
    </>
  );
}
