"use client";

import { useEffect, useMemo, useRef } from "react";
import { useI18n } from "@/hooks/useI18n";
import type { BackgroundTaskSummary } from "@/lib/background-tasks/types";
import { AliIcon } from "../AliIcon";
import { formatTaskDuration, getTaskDisplayLabel } from "./format";
import styles from "./BackgroundTasks.module.css";

export function BackgroundTaskNavigator({ tasks, selectedId, query, onQuery, onSelect, now }: {
  tasks: BackgroundTaskSummary[];
  selectedId: string | null;
  query: string;
  onQuery: (query: string) => void;
  onSelect: (task: BackgroundTaskSummary) => void;
  now: number;
}) {
  const { t } = useI18n();
  const tabs = useRef<HTMLDivElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const results = useRef<HTMLDivElement>(null);
  const term = query.trim().toLowerCase();
  const many = tasks.length >= 6;
  const labels = useMemo(() => tasks.map(getTaskDisplayLabel), [tasks]);
  const matches = useMemo(() => !term ? tasks : tasks.filter(task =>
    [task.description, task.command, String(task.pid), task.cwd, t(`backgroundTask.status.${task.status}`)]
      .some(value => value?.toLowerCase().includes(term))
  ), [tasks, term, t]);
  const selectedIndex = tasks.findIndex(task => `${task.sessionId}:${task.id}` === selectedId);
  useEffect(() => {
    tabs.current?.children[selectedIndex]?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [selectedIndex, selectedId, term]);

  const pick = (task: BackgroundTaskSummary) => {
    onSelect(task);
    onQuery("");
    search.current?.focus();
  };
  return <>
    {(many || query) && <div className={styles.taskSearch}>
      <AliIcon name="search" size={15} />
      <input ref={search} type="search" value={query} aria-label={t("backgroundTask.search")}
        placeholder={t("backgroundTask.search")} onChange={e => onQuery(e.currentTarget.value)}
        onKeyDown={e => {
          if (e.nativeEvent.isComposing || !term || !matches.length) return;
          if (e.key === "Enter") { e.preventDefault(); pick(matches[0]); }
          if (e.key === "ArrowDown") {
            e.preventDefault();
            results.current?.querySelector("button")?.focus();
          }
        }} />
      <span role="status">{term ? `${matches.length} / ${tasks.length}` : tasks.length}</span>
    </div>}
    {term ? <div ref={results} className={styles.results} data-testid="bg-task-results">
      {!matches.length && <p role="status">{t("backgroundTask.noMatches")}</p>}
      {matches.map(task => <button type="button" key={`${task.sessionId}:${task.id}`}
        onClick={() => pick(task)} title={task.command}>
        <span className={styles.taskTabLabel}>{getTaskDisplayLabel(task)}</span>
        <span className={styles.resultMeta}>PID {task.pid} · {t(`backgroundTask.status.${task.status}`)}</span>
        <span className={styles.resultCommand}><bdi dir="ltr">{task.command}</bdi></span>
      </button>)}
    </div> : tasks.length > 0 && <div ref={tabs} className={styles.taskStrip} role="tablist" aria-label={t("backgroundTask.drawerTitle")}>
      {tasks.map((task, index) => {
        const selected = index === selectedIndex;
        const status = t(`backgroundTask.status.${task.status}`);
        const name = labels[index];
        const showPid = many || labels.indexOf(name) !== labels.lastIndexOf(name);
        return <button key={`${task.sessionId}:${task.id}`} type="button" role="tab"
          aria-selected={selected} tabIndex={selected ? 0 : -1}
          className={styles.taskTab} title={task.command} aria-label={`${name} · PID ${task.pid} · ${status}`}
          onClick={() => onSelect(task)}
          onKeyDown={e => {
            const last = tasks.length - 1;
            const next = e.key === "Home" ? 0 : e.key === "End" ? last
              : e.key === "ArrowRight" ? (index + 1) % tasks.length
                : e.key === "ArrowLeft" ? (index || tasks.length) - 1 : null;
            if (next === null) return;
            e.preventDefault();
            onSelect(tasks[next]);
            (tabs.current?.children[next] as HTMLButtonElement)?.focus();
          }}>
          <span className={styles.dot} data-status={task.status} aria-hidden="true" />
          <span className={styles.taskTabLabel}>{name}</span>
          <span className={styles.pillTime}>{showPid ? `PID ${task.pid}` : formatTaskDuration((task.endedAt ?? now) - task.startedAt)}</span>
        </button>;
      })}
    </div>}
  </>;
}
