"use client";

import { useEffect, useId, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useFocusTrap } from "@/hooks/useFocusTrap";
import { useI18n } from "@/hooks/useI18n";
import {
  dismissBackgroundTask,
  downloadBackgroundTaskLog,
  stopBackgroundTask,
  useBackgroundTaskOutput,
  useSessionBackgroundTasks,
  type BackgroundTasksScope,
} from "@/hooks/useBackgroundTasks";
import type { BackgroundTaskStatus, BackgroundTaskSummary, TaskLogTarget } from "@/lib/background-tasks/types";
import { AliIcon } from "../AliIcon";
import { CommandLogViewer } from "../CommandLogViewer";
import { formatByteSize, formatTaskDuration, getTaskDisplayLabel } from "./format";
import styles from "./BackgroundTasks.module.css";

interface Props {
  sessionId: string;
  open: boolean;
  initialTaskKey?: string | null;
  onClose: () => void;
}

const STATUS_I18N: Record<BackgroundTaskStatus, string> = {
  running: "backgroundTask.status.running",
  completed: "backgroundTask.status.completed",
  failed: "backgroundTask.status.failed",
  stopped: "backgroundTask.status.stopped",
  exited: "backgroundTask.status.exited",
  interrupted: "backgroundTask.status.interrupted",
};

function statusDotClass(status: BackgroundTaskStatus): string {
  if (status === "running") return styles.dot;
  if (status === "completed") return `${styles.dot} ${styles.dotCompleted}`;
  if (status === "failed" || status === "interrupted") return `${styles.dot} ${styles.dotFailed}`;
  return `${styles.dot} ${styles.dotNeutral}`;
}

export function BackgroundTasksDrawer({ sessionId, open, initialTaskKey, onClose }: Props) {
  const { t, locale } = useI18n();
  const titleId = useId();
  const drawerRef = useRef<HTMLElement>(null);
  const closeButtonRef = useRef<HTMLButtonElement>(null);

  const [scope, setScope] = useState<BackgroundTasksScope>("session");
  const [selectedKey, setSelectedKey] = useState<string | null>(initialTaskKey ?? null);
  const [fullMode, setFullMode] = useState(false);
  const [logSelection, setLogSelection] = useState<{ key: string; stream: TaskLogTarget["stream"] } | null>(null);
  const [wrap, setWrap] = useState(true);
  const [following, setFollowing] = useState(true);
  const [endRequest, setEndRequest] = useState(0);
  const [copied, setCopied] = useState(false);
  const [stoppingId, setStoppingId] = useState<string | null>(null);
  const [failedStop, setFailedStop] = useState<string | null>(null);
  const [dismissingId, setDismissingId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());

  const { tasks, runningCount, loading, error, refresh } = useSessionBackgroundTasks(sessionId, scope, open);

  useFocusTrap(drawerRef, open, { initialFocus: closeButtonRef, onEscape: onClose });

  useEffect(() => {
    if (open && initialTaskKey) {
      setSelectedKey(initialTaskKey);
      setFullMode(false);
      setActionError(null);
    }
  }, [initialTaskKey, open]);

  useEffect(() => {
    if (!open || runningCount === 0) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1_000);
    return () => clearInterval(timer);
  }, [open, runningCount]);

  const selectedTask: BackgroundTaskSummary | null = useMemo(() => {
    if (!tasks.length) return null;
    if (selectedKey) {
      const exact = tasks.find((item) => `${item.sessionId}:${item.id}` === selectedKey);
      if (exact) return exact;
    }
    return tasks.find((item) => item.status === "running") ?? tasks[0];
  }, [selectedKey, tasks]);

  const selectedId = selectedTask ? `${selectedTask.sessionId}:${selectedTask.id}` : null;
  const redirect = logSelection?.key === selectedId ? logSelection.stream : undefined;
  const output = useBackgroundTaskOutput(selectedTask, open, fullMode, redirect);
  const canViewLog = redirect ? !output.error : selectedTask?.canViewFullLog;

  useEffect(() => {
    setCopied(false);
    setLogSelection(null);
    setActionError(null);
  }, [selectedId]);

  if (!open || typeof document === "undefined") return null;

  const timeFormatter = new Intl.DateTimeFormat(locale, {
    dateStyle: "short",
    timeStyle: "medium",
  });

  const handleSelectTask = (task: BackgroundTaskSummary) => {
    setSelectedKey(`${task.sessionId}:${task.id}`);
    setFullMode(false);
    setFollowing(true);
    setActionError(null);
  };

  const handleCopyCommand = async (command: string) => {
    try {
      await navigator.clipboard.writeText(command);
      setCopied(true);
      setTimeout(() => setCopied(false), 1_500);
    } catch {
      // Ignore clipboard failures in restricted environments.
    }
  };

  const handleStop = async (task: BackgroundTaskSummary, force = false) => {
    setStoppingId(task.id);
    setActionError(null);
    try {
      await stopBackgroundTask(task.sessionId, task.id, force);
      setFailedStop(null);
      refresh();
    } catch (err) {
      setFailedStop(`${task.sessionId}:${task.id}`);
      setActionError(t("backgroundTask.action.stopFailed", {
        error: err instanceof Error ? err.message : String(err),
      }));
    } finally {
      setStoppingId(null);
    }
  };

  const handleDismiss = async (task: BackgroundTaskSummary) => {
    setDismissingId(task.id);
    setActionError(null);
    try {
      await dismissBackgroundTask(task.sessionId, task.id);
      refresh();
    } catch (err) {
      setActionError(t("backgroundTask.action.dismissFailed", {
        error: err instanceof Error ? err.message : String(err),
      }));
    } finally {
      setDismissingId(null);
    }
  };

  const handleDownload = async (task: BackgroundTaskSummary) => {
    try {
      await downloadBackgroundTaskLog(task.sessionId, task.id, redirect);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
    }
  };

  const renderExitCode = (task: BackgroundTaskSummary) => {
    if (task.status === "running") return t("backgroundTask.meta.runningNow");
    if (task.exitCodeKnown && task.exitCode !== null && task.exitCode !== undefined) {
      if (task.status === "failed" && task.exitCode < 0 && !task.exitSignal) {
        return t("backgroundTask.meta.abnormal", { code: task.exitCode });
      }
      return task.exitSignal ? `${task.exitCode} (${task.exitSignal})` : String(task.exitCode);
    }
    return task.exitSignal || t("backgroundTask.meta.exitCodeUnknown");
  };

  const emptyOutput = selectedTask?.status === "running" ? t("backgroundTask.output.empty") : t("backgroundTask.output.emptyFinished");
  const displayOutput = redirect
    ? (output.error ? t("backgroundTask.output.redirect.unavailable") : output.content || emptyOutput)
    : output.content || selectedTask?.tailPreview || (selectedTask?.redirects?.length ? t("backgroundTask.output.redirect.empty") : emptyOutput);

  return createPortal(
    <div
      className={styles.drawerLayer}
      data-desktop={(window as { piDesktop?: unknown }).piDesktop ? "true" : undefined}
      data-testid="background-tasks-drawer-layer"
    >
      <div className={styles.drawerScrim} aria-hidden="true" onClick={onClose} />
      <aside
        className={styles.drawer}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        ref={drawerRef}
        data-testid="background-tasks-drawer"
      >
        <header className={styles.drawerHeader}>
          <div className={styles.drawerTitleGroup}>
            <AliIcon name="terminal" size={16} />
            <h2 id={titleId}>{t("backgroundTask.drawerTitle")}</h2>
            <div className={styles.scopeSwitch} role="group" aria-label={t("backgroundTask.drawerTitle")}>
              <button
                type="button"
                className={styles.scopeBtn}
                aria-pressed={scope === "session"}
                onClick={() => setScope("session")}
              >
                {t("backgroundTask.scopeSession")}
              </button>
              <button
                type="button"
                className={styles.scopeBtn}
                aria-pressed={scope === "all"}
                onClick={() => setScope("all")}
              >
                {t("backgroundTask.scopeAll")}
              </button>
            </div>
          </div>
          <button
            ref={closeButtonRef}
            type="button"
            className={styles.closeBtn}
            onClick={onClose}
            aria-label={t("backgroundTask.drawerClose")}
          >
            <AliIcon name="close" size={16} />
          </button>
        </header>

        {tasks.length > 0 && (
          <div className={styles.taskStrip} role="tablist" aria-label={t("backgroundTask.drawerTitle")}>
            {tasks.map((task) => {
              const key = `${task.sessionId}:${task.id}`;
              const isSelected = selectedId === key;
              const elapsed = (task.endedAt ?? now) - task.startedAt;
              return (
                <button
                  key={key}
                  type="button"
                  role="tab"
                  aria-selected={isSelected}
                  className={styles.taskTab}
                  onClick={() => handleSelectTask(task)}
                  title={task.command}
                >
                  <span className={statusDotClass(task.status)} aria-hidden="true" />
                  <span className={styles.taskTabLabel}>{getTaskDisplayLabel(task)}</span>
                  <span className={styles.pillTime}>{formatTaskDuration(elapsed)}</span>
                </button>
              );
            })}
          </div>
        )}

        <div className={styles.drawerBody}>
          {error && <div className={styles.alertBox} role="alert">{t("backgroundTask.loadFailed")}</div>}
          {loading && tasks.length === 0 ? (
            <div className={styles.emptyState}>{t("backgroundTask.loading")}</div>
          ) : !selectedTask ? (
            <div className={styles.emptyState}>{t("backgroundTask.empty")}</div>
          ) : (
            <>
              <div className={styles.metaCard}>
                <div className={styles.statusRow}>
                  <div className={styles.badgeGroup}>
                    <span className={styles.statusBadge} data-testid="bg-task-status">
                      <span className={statusDotClass(selectedTask.status)} aria-hidden="true" />
                      {t(STATUS_I18N[selectedTask.status])}
                    </span>
                    <span className={styles.sourceBadge} data-testid="bg-task-source">
                      {t(selectedTask.source === "managed"
                        ? "backgroundTask.source.managed"
                        : "backgroundTask.source.detected")}
                    </span>
                  </div>
                  <div className={styles.actionRow}>
                    {selectedTask.canStop && (
                      <button
                        type="button"
                        className={styles.dangerBtn}
                        data-testid="bg-task-stop"
                        disabled={stoppingId === selectedTask.id}
                        onClick={() => void handleStop(selectedTask)}
                      >
                        <AliIcon name="stop" size={12} />
                        {stoppingId === selectedTask.id
                          ? t("backgroundTask.action.stopping")
                          : t("backgroundTask.action.stop")}
                      </button>
                    )}
                    {selectedTask.canStop && failedStop === selectedId && (
                      <button type="button" className={styles.dangerBtn} data-testid="bg-task-force-stop"
                        disabled={stoppingId === selectedTask.id} onClick={() => void handleStop(selectedTask, true)}>
                        {t("backgroundTask.action.forceStop")}
                      </button>
                    )}
                    {selectedTask.status !== "running" && (
                      <button
                        type="button"
                        className={styles.actionBtn}
                        data-testid="bg-task-dismiss"
                        disabled={dismissingId === selectedTask.id}
                        onClick={() => void handleDismiss(selectedTask)}
                      >
                        <AliIcon name="close" size={12} />
                        {t("backgroundTask.action.dismiss")}
                      </button>
                    )}
                  </div>
                </div>

                {actionError && <div className={styles.alertBox} role="alert">{actionError}</div>}

                <div className={styles.commandBox}>
                  <pre className={styles.commandCode} data-testid="bg-task-command">{selectedTask.command}</pre>
                  <button
                    type="button"
                    className={styles.barIconBtn}
                    onClick={() => void handleCopyCommand(selectedTask.command)}
                    title={copied ? t("backgroundTask.action.copied") : t("backgroundTask.action.copyCommand")}
                    aria-label={copied ? t("backgroundTask.action.copied") : t("backgroundTask.action.copyCommand")}
                  >
                    <AliIcon name={copied ? "check" : "copy"} size={13} />
                  </button>
                </div>

                <div className={styles.metaGrid}>
                  <div className={styles.metaItem}>
                    <span className={styles.metaLabel}>{t("backgroundTask.meta.pid")}</span>
                    <span className={`${styles.metaValue} ${styles.metaMono}`} data-testid="bg-task-pid">
                      {selectedTask.pid}
                    </span>
                  </div>
                  <div className={styles.metaItem}>
                    <span className={styles.metaLabel}>{t("backgroundTask.meta.exitCode")}</span>
                    <span className={`${styles.metaValue} ${styles.metaMono}`} data-testid="bg-task-exit-code">
                      {renderExitCode(selectedTask)}
                    </span>
                  </div>
                  <div className={styles.metaItem}>
                    <span className={styles.metaLabel}>{t("backgroundTask.meta.startedAt")}</span>
                    <span className={styles.metaValue}>{timeFormatter.format(selectedTask.startedAt)}</span>
                  </div>
                  <div className={styles.metaItem}>
                    <span className={styles.metaLabel}>{t("backgroundTask.meta.elapsed")}</span>
                    <span className={styles.metaValue}>
                      {formatTaskDuration((selectedTask.endedAt ?? now) - selectedTask.startedAt)}
                    </span>
                  </div>
                  <div className={styles.metaItem} style={{ gridColumn: "1 / -1" }}>
                    <span className={styles.metaLabel}>{t("backgroundTask.meta.cwd")}</span>
                    <span className={`${styles.metaValue} ${styles.metaMono}`} title={selectedTask.cwd}>
                      {selectedTask.cwd}
                    </span>
                  </div>
                </div>
              </div>

              <section className={styles.outputSection} aria-label={t("backgroundTask.output.title")}>
                <header className={styles.outputHeader}>
                  <span className={styles.outputHeading}>
                    <AliIcon name="terminal-prompt" size={13} />
                    {t("backgroundTask.output.title")}
                    {output.size > 0 && (
                      <span className={styles.outputSize}>{formatByteSize(output.size)}</span>
                    )}
                  </span>
                  <div className={styles.outputControls}>
                    {(redirect || selectedTask.logMode !== "unavailable") && (
                      <>
                        <button
                          type="button"
                          className={styles.actionBtn}
                          data-testid="bg-task-full-log"
                          disabled={!canViewLog || (fullMode && !output.tooLarge)}
                          onClick={() => setFullMode(true)}
                        >
                          {output.loading && fullMode
                            ? t("backgroundTask.action.loadingFullLog")
                            : fullMode && !output.tooLarge
                              ? t("backgroundTask.action.viewingFullLog")
                              : t("backgroundTask.action.viewFullLog")}
                        </button>
                        {canViewLog && (
                          <button
                            type="button"
                            className={styles.actionBtn}
                            data-testid="bg-task-download-log"
                            onClick={() => void handleDownload(selectedTask)}
                          >
                            <AliIcon name="download" size={12} />
                            {t("backgroundTask.action.downloadLog")}
                          </button>
                        )}
                        <button
                          type="button"
                          className={styles.actionBtn}
                          aria-pressed={wrap}
                          onClick={() => setWrap((prev) => !prev)}
                        >
                          {t("backgroundTask.action.wrap")}
                        </button>
                      </>
                    )}
                  </div>
                </header>

                {selectedTask.redirects?.map(target => (
                  <div className={styles.redirectBanner} key={target.stream} data-testid="bg-task-redirect">
                    <span>{t(target.partial ? "backgroundTask.output.redirect.partial" : `backgroundTask.output.redirect.${target.stream}`, { path: target.path })}</span>
                    <button
                      type="button" className={styles.actionBtn}
                      aria-pressed={redirect === target.stream}
                      onClick={() => {
                        setFullMode(false);
                        setFollowing(true);
                        setLogSelection(redirect === target.stream || !selectedId ? null : { key: selectedId, stream: target.stream });
                      }}
                    >
                      {t(redirect === target.stream ? "backgroundTask.output.redirect.back" : "backgroundTask.output.redirect.open")}
                    </button>
                  </div>
                ))}
                {!redirect && selectedTask.logMode === "unavailable" ? (
                  <div className={styles.unavailableNote} data-testid="bg-task-log-unavailable">
                    {t("backgroundTask.output.unavailable")}
                  </div>
                ) : (
                  <>
                    {output.tooLarge ? (
                      <div className={styles.outputBanner}>
                        {t("backgroundTask.output.tooLarge", { total: formatByteSize(output.size) })}
                      </div>
                    ) : output.truncated ? (
                      <div className={styles.outputBanner}>
                        {t("backgroundTask.output.truncated", { total: formatByteSize(output.size) })}
                      </div>
                    ) : null}
                    <div className={styles.logFrame}>
                      <CommandLogViewer
                        output={displayOutput}
                        wrap={wrap}
                        streaming={selectedTask.status === "running"}
                        endRequest={endRequest}
                        ariaLabel={t("backgroundTask.output.ariaLabel")}
                        onFollowChange={setFollowing}
                      />
                      {selectedTask.status === "running" && !following && (
                        <button
                          type="button"
                          className="command-follow-output"
                          onClick={() => setEndRequest((prev) => prev + 1)}
                        >
                          {t("backgroundTask.action.followLatest")}
                        </button>
                      )}
                    </div>
                  </>
                )}
              </section>
            </>
          )}
        </div>
      </aside>
    </div>,
    document.body,
  );
}
