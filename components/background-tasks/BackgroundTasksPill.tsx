"use client";

import { useEffect, useState, type ReactNode } from "react";
import { useI18n } from "@/hooks/useI18n";
import { useSessionBackgroundTasks } from "@/hooks/useBackgroundTasks";
import type { BackgroundTaskSummary } from "@/lib/background-tasks/types";
import { AliIcon } from "../AliIcon";
import { useNoticeLayout } from "../chat-input/useNoticeLayout";
import { BackgroundTasksDrawer } from "./BackgroundTasksDrawer";
import { getTaskDisplayLabel } from "./format";
import styles from "./BackgroundTasks.module.css";

export const OPEN_BACKGROUND_TASKS_EVENT = "piora:open-background-tasks";

export function openBackgroundTasksDrawer(sessionId?: string): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new CustomEvent(OPEN_BACKGROUND_TASKS_EVENT, { detail: { sessionId } }));
}

const SETTLED_NOTICE_MS = 5_000;

function RecentFailure({ task, onOpen }: { task: BackgroundTaskSummary; onOpen: () => void }) {
  const { t } = useI18n();
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    const remaining = Math.min(SETTLED_NOTICE_MS, (task.endedAt ?? 0) + SETTLED_NOTICE_MS - Date.now());
    if (remaining <= 0) return;
    setVisible(true);
    const timer = setTimeout(() => setVisible(false), remaining);
    return () => clearTimeout(timer);
  }, [task.endedAt]);
  if (!visible) return null;
  const label = t(`backgroundTask.status.${task.status}`) + " · " + getTaskDisplayLabel(task);
  return <button type="button" className={styles.failure} aria-label={label} title={label}
    onClick={onOpen} data-testid="bg-task-recent-failure"><AliIcon name="alert" size={15} /></button>;
}

function TaskBar({ task, runningCount, failure, foregroundBusy, onOpen }: {
  task: BackgroundTaskSummary;
  runningCount: number;
  failure?: BackgroundTaskSummary;
  foregroundBusy: boolean;
  onOpen: (item: BackgroundTaskSummary) => void;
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
  const action = runningCount > 1 ? t("backgroundTask.pillMore", { count: runningCount - 1 }) : t("backgroundTask.pillOpen");
  return (
    <div className={styles.bar} role="status" aria-label={label} data-testid="background-tasks-pill"
      style={notice ? { animationDelay: notice.animationDelay } : undefined}
      data-background-tasks-running={running ? "true" : "false"} data-task-status={task.status}>
      <span className={styles.indicator} aria-hidden="true">
        <span className={styles.dot} data-status={task.status} data-background-only={running && !foregroundBusy || undefined} />
        <AliIcon name={running ? "terminal" : task.status === "completed" ? "check-circle"
          : task.status === "failed" || task.status === "interrupted" ? "alert" : "stop"} size={14} />
      </span>
      <span className={styles.lead} title={label} data-notice-text>
        <span className={styles.fullLabel}>{label}</span>
        <span className={styles.shortLabel}>{running ? t("backgroundTask.pillCompact", { count: runningCount }) : t(`backgroundTask.status.${task.status}`)}</span>
        {running && <span className={styles.countOnly}>{runningCount}</span>}
      </span>
      <button type="button" className={styles.pill} onClick={() => onOpen(task)}
        title={task.command} data-testid={`bg-task-chip-${task.id}`}>
        {getTaskDisplayLabel(task)}
      </button>
      <div className={styles.barEnd}>
        {failure && <RecentFailure key={`${failure.id}:${failure.endedAt}`} task={failure} onOpen={() => onOpen(failure)} />}
        <button type="button" className={styles.barAction} onClick={() => onOpen(task)} data-testid="bg-tasks-open-drawer"
          aria-label={action} title={`${label}\n${action}`}>
          <span className={styles.actionLabel}>{action}</span>
          <span className={styles.actionChevron} aria-hidden="true"><AliIcon name="chevron-right" size={12} /></span>
          <span className={styles.actionIcon}><AliIcon name="ellipsis" size={15} /></span>
        </button>
        {!running && (
          <button type="button" className={styles.barIconBtn} data-testid="bg-tasks-dismiss-settled"
            onClick={() => setHidden(true)} aria-label={t("backgroundTask.drawerClose")} title={t("backgroundTask.drawerClose")}>
            <AliIcon name="close" size={13} />
          </button>
        )}
      </div>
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
  const row = useNoticeLayout(sessionId);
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
  const latest = current.reduce<BackgroundTaskSummary | undefined>((previous, item) => {
    const failed = item.status === "failed" || item.status === "interrupted";
    if (running.length && !failed) return previous;
    const delta = (item.endedAt ?? 0) - (previous?.endedAt ?? 0);
    return delta > 0 || (delta === 0 && failed) ? item : previous;
  }, undefined);
  const task = running[0] ?? latest;
  return (
    <>
      <div className={styles.notices} ref={row} data-composer-status-dock="true">
        {task && <TaskBar key={`${sessionId}:${task.id}:${task.status}:${task.endedAt}`}
          task={task} runningCount={running.length} foregroundBusy={foregroundBusy} failure={running.length ? latest : undefined}
          onOpen={(item) => {
            setSelectedTaskKey(`${sessionId}:${item.id}`);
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
