"use client";

import { useEffect, useRef, useState } from "react";
import { useI18n } from "@/hooks/useI18n";
import type { ComputerActivity } from "@/lib/computer/activity";
import styles from "./ComputerActivityStrip.module.css";

const phases = {
  paused: "computer.activity.paused",
  working: "computer.activity.working",
  waiting: "computer.activity.waiting",
  consent: "computer.activity.consent",
  observe: "computer.activity.observe",
} as const;

const backends = { native: "Native", dsh: "DSH", legacy: "Windows-MCP" };

export function ComputerActivityStrip({ selectedId, onOpen }: {
  selectedId?: string;
  onOpen: (sessionId: string) => void;
}) {
  const { t } = useI18n();
  const [activity, setActivity] = useState<ComputerActivity | null>(null);
  const [disconnected, setDisconnected] = useState(false);
  const [failedId, setFailedId] = useState("");
  const [pending, setPending] = useState("");
  const sequence = useRef(0);

  useEffect(() => {
    if (window.piDesktop?.platform !== "win32") return;
    const stream = new EventSource("/api/computer/events");
    stream.onmessage = event => {
      setActivity(JSON.parse(event.data));
      setDisconnected(false);
    };
    // Keep the stop button reachable even if the live feed is reconnecting.
    stream.onerror = () => setDisconnected(true);
    return () => stream.close();
  }, []);

  if (!activity) return null;
  const { backend, app, controlId, phase, sessionId, steps } = activity;
  const paused = phase === "paused";
  const failure = failedId === controlId;
  const phaseText = t(failure ? "computer.activity.failed" : disconnected ? "computer.activity.reconnecting"
    : activity.handoff ? "computerStep.handoff" : phases[phase]);
  const label = [backends[backend], app, phaseText, t("computer.activity.steps", { count: steps })].filter(Boolean).join(" · ");
  const pauseLabel = t(paused ? "computer.activity.continue" : "computer.activity.pause");
  const open = sessionId && sessionId !== selectedId;
  const command = async (action: "stop" | "pause" | "continue") => {
    const current = ++sequence.current;
    setPending(action);
    setFailedId("");
    try {
      const response = await fetch("/api/computer", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action, controlId }), signal: AbortSignal.timeout(12_000),
      });
      if (!response.ok) throw new Error();
      if (current === sequence.current && action === "stop") {
        setActivity(value => value?.controlId === controlId ? null : value);
      }
    } catch {
      if (current === sequence.current) setFailedId(controlId);
    } finally {
      if (current === sequence.current) setPending("");
    }
  };
  return (
    <div role="group" aria-label={t("computer.title")} data-testid="computer-activity" data-phase={phase}
      className={styles.strip} data-warning={failure || disconnected || paused}>
      <span aria-hidden="true" className={styles.dot} />
      <span role="status" className={styles.summary} title={label}>{phaseText} · {app || backends[backend]} · {t("computer.activity.steps", { count: steps })}</span>
      {open && <button type="button" title={t("computer.activity.open")} aria-label={t("computer.activity.open")}
        onClick={() => onOpen(sessionId)}>
        <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
          <path d="M3 13 13 3M4 3h9v9" />
        </svg>
      </button>}
      {backend !== "legacy" && <button type="button" disabled={!!pending || disconnected}
        data-testid="computer-pause" onClick={() => void command(paused ? "continue" : "pause")}
        aria-label={pauseLabel} title={t(paused ? "computer.activity.continueHint" : "computer.activity.pauseHint")}>
        <svg viewBox="0 0 16 16" width="14" height="14" fill="currentColor" aria-hidden="true">
          <path d={paused ? "M4 2 14 8 4 14Z" : "M3 2h4v12H3zM9 2h4v12H9z"} />
        </svg>
        <span>{pauseLabel}</span>
      </button>}
      <button type="button" className={styles.stop} data-testid="computer-stop" disabled={pending === "stop"}
        aria-label={t("computer.stop")} title={t("computer.activity.stopHint")} onClick={() => void command("stop")}>
        <svg viewBox="0 0 16 16" width="14" height="14" fill="currentColor" aria-hidden="true">
          <rect x="2" y="2" width="12" height="12" rx="2" />
        </svg>
        <span>{t("computer.stop")}</span>
      </button>
    </div>
  );
}
