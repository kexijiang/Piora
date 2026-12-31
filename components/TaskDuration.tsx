"use client";

import { useEffect, useState } from "react";
import { useRunningStatusLabel } from "@/hooks/useRunningStatusLabel";
import { TaskActivityIcon } from "./TaskActivityIcon";
import { TaskPhaseActivity } from "./TaskPhaseActivity";
import { formatStatusDuration } from "@/lib/status-duration";
import { taskElapsedMs, type TaskTiming } from "@/lib/task-timing";
import { defaultRunningStatusLabels, pickRunningStatusLabel } from "@/lib/running-status-labels";

const layoutCss = `
.piora-task-line {
  --task-row-h: max(28px, calc(1.5em + 4px));
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(8.5em, auto) minmax(0, 1fr);
  grid-template-rows: minmax(var(--task-row-h), auto);
  align-items: center;
  column-gap: 12px;
  row-gap: 6px;
}
.piora-task-line[data-running="false"] {
  grid-template-columns: minmax(0, 1fr);
}
.piora-task-summary {
  display: flex;
  flex-wrap: nowrap;
  align-items: center;
  gap: 8px;
  min-width: 0;
  min-height: var(--task-row-h);
  grid-column: 1;
  grid-row: 1;
}
.piora-task-speed { grid-column: 2; grid-row: 1; justify-self: center; }
.piora-task-phase { display: flex; align-items: center; gap: 4px; min-width: 0; flex: 1 1 0; }
@container piora-task (max-width: 640px) {
  .piora-task-line[data-running="true"] {
    grid-template-rows: minmax(var(--task-row-h), auto) var(--task-row-h);
  }
  .piora-task-summary { grid-column: 1 / -1; }
  .piora-task-speed { grid-row: 2; }
}
`;

const speedColors = {
  red: { background: "#b91c1c", color: "#ffffff" },
  yellow: { background: "#facc15", color: "#422006" },
  green: { background: "#15803d", color: "#ffffff" },
} as const;

export function TaskDuration({ timing, busy, startedAt, phase, tokensPerSecond, hideSettled = false, locale = "zh-CN", t }: {
  timing: TaskTiming | null;
  busy: boolean;
  startedAt: number | null;
  phase: string;
  tokensPerSecond?: number | null;
  hideSettled?: boolean;
  locale?: string;
  t: (key: string, params?: Record<string, string | number>) => string;
}) {
  const { labels, ready } = useRunningStatusLabel();
  const [now, setNow] = useState(() => Date.now());
  // A fresh send may be preparing before its durable dispatch receipt arrives.
  const current = busy && timing?.outcome && startedAt !== null && startedAt > timing.startedAt ? null : timing;
  const running = current ? !current.outcome : busy;
  const runKey = current ? `${current.sessionId}:${current.commandId}` : `preparing:${startedAt}`;
  const [choice, setChoice] = useState<{ key: string; label: string } | null>(null);
  if (ready && running && choice?.key !== runKey) {
    // Do not resample if the library changes during this same logical turn.
    setChoice({ key: runKey, label: current
      ? pickRunningStatusLabel(labels.length ? labels : defaultRunningStatusLabels(locale), runKey)
      : t("chat.taskDuration.preparing") });
  }
  useEffect(() => {
    if (!running) return;
    setNow(Date.now());
    const tick = () => setNow(Date.now());
    const timer = window.setInterval(tick, 1000);
    document.addEventListener("visibilitychange", tick);
    return () => { window.clearInterval(timer); document.removeEventListener("visibilitychange", tick); };
  }, [running, current?.commandId]);

  if (!current && !busy) return null;
  if (!running && hideSettled) return null;
  const elapsed = current ? taskElapsedMs(current, now) : startedAt === null ? null : Math.max(0, now - startedAt);
  const outcome = running ? undefined : current?.outcome;
  const speed = running && busy && typeof tokensPerSecond === "number" && Number.isFinite(tokensPerSecond) && tokensPerSecond >= 0
    ? tokensPerSecond : null;
  const label = outcome ? t(`chat.taskDuration.${outcome}`) : choice?.label || t("chat.taskDuration.running");
  const speedBand = speed !== null && speed > 60 ? "green" : speed !== null && speed >= 30 ? "yellow" : "red";
  const color = running ? "var(--accent)" : outcome === "failed" ? "var(--status-failed)"
    : outcome === "completed" ? "var(--status-ready)" : "var(--text-muted)";
  return (
    <div data-task-duration data-state={outcome ?? "running"} title={t("chat.taskDuration.hint")}
      style={{ containerType: "inline-size", containerName: "piora-task", minHeight: 30, padding: "4px 2px 8px", fontSize: "var(--text-sm)", color: "var(--text-muted)", minWidth: 0 }}>
      <style>{layoutCss}</style>
      <div className="piora-task-line" data-running={running ? "true" : "false"}>
      <span className="piora-task-summary">
      {running ? <TaskActivityIcon /> : <span aria-hidden="true" style={{ width: 6, height: 6, borderRadius: "50%", background: color, flexShrink: 0 }} />}
      <span role="status" style={{ whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis", minWidth: 0, flexShrink: 1 }}>{label}</span>
      {elapsed !== null && <span aria-hidden="true" style={{ opacity: 0.4, flexShrink: 0 }}>·</span>}
      {elapsed !== null && <span style={{ flexShrink: 0 }}>{t(running ? "chat.taskDuration.elapsed" : "chat.taskDuration.total")}</span>}
      <span data-task-duration-value role="timer" aria-live="off" style={{ fontVariantNumeric: "tabular-nums", fontWeight: 600, color: running ? "var(--accent)" : "var(--text)", flexShrink: 0 }}>
        {elapsed === null ? t(running ? "chat.taskDuration.preparing" : "chat.taskDuration.unknown") : formatStatusDuration(elapsed)}
      </span>
      {running && <span className="piora-task-phase">
        <span aria-hidden="true" style={{ opacity: 0.4, flexShrink: 0 }}>·</span>
        <span data-task-duration-phase style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", minWidth: 0 }}>{phase}</span>
        <TaskPhaseActivity />
      </span>}
      </span>
      {speed !== null && <span data-task-token-speed data-speed-band={speedBand} className="piora-task-speed" title={t("chat.taskDuration.speedHint")} aria-live="off"
        style={{ whiteSpace: "nowrap", fontVariantNumeric: "tabular-nums", ...speedColors[speedBand], borderRadius: 999, padding: "2px 12px", lineHeight: "max(24px, 1.5em)" }}>
        <span style={{ fontSize: "var(--text-md)", fontWeight: 600 }}>≈{speed.toFixed(1)}</span>{" "}
        <span style={{ fontSize: "var(--text-sm)" }}>t/s</span>
      </span>}
      </div>
    </div>
  );
}
