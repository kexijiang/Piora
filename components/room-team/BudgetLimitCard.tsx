"use client";

import { useId } from "react";
import { useI18n } from "@/hooks/useI18n";
import type { RoomMessage } from "@/lib/room-types";
import type { TeamRunState } from "@/lib/team-types";
import { useRunDecision } from "./use-run-decision";
import styles from "./room-team.module.css";

export function BudgetLimitCard({ message, run, sessionId, disabled, onRunChange, onRefresh }: {
  message: RoomMessage;
  run?: TeamRunState;
  sessionId: string;
  disabled?: boolean;
  onRunChange: (run: TeamRunState) => void;
  onRefresh: () => void;
}) {
  const { t } = useI18n();
  const titleId = useId();
  const active = run?.phase === "waiting_user" && run.waitingKind === "budget" && !run.stopRequested && run.budget
    && message.correlationId === `team:${run.id}:budget:${run.budget.extensions}`;
  const { act, pending, error } = useRunDecision({
    roomId: message.roomId, runId: run?.id, sessionId, locked: !active || Boolean(disabled), onRunChange, onRefresh,
  });
  return <section className={styles.decisionCard} aria-labelledby={titleId} aria-busy={pending}>
    <div className={styles.decisionHeading}>
      <strong id={titleId}>{t("roomUx.budgetTitle")}</strong>
      {run && !active ? <span className={styles.decisionStatus}>{t(run.stopRequested ? "roomUx.stopping" : "roomUx.budgetResolved")}</span> : null}
    </div>
    <p className={styles.budgetMessage}>{message.content}</p>
    {active ? <div className={styles.decisionActions}>
      <button className={styles.decisionPrimary} type="button" disabled={pending || disabled} onClick={() => void act({ kind: "budget", decision: "extend" })}>{t("roomUx.budgetExtend")}</button>
      <button type="button" disabled={pending || disabled} onClick={() => void act({ kind: "budget", decision: "stop" })}>{t("roomUx.budgetStop")}</button>
    </div> : null}
    {error ? <p className={styles.decisionError} role="alert">{error}</p> : null}
  </section>;
}
