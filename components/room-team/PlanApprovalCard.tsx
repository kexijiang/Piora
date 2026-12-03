"use client";

import { useId, useRef, useState } from "react";
import { useI18n } from "@/hooks/useI18n";
import type { RoomMessage } from "@/lib/room-types";
import type { TeamPlanApprovalDecision, TeamRunState } from "@/lib/team-types";
import { planApprovalRevision } from "@/lib/team/plan-approval";
import { LazyMarkdownBody as MarkdownBody } from "../LazyMarkdownBody";
import { requestRoomRunMutation } from "./run-request";
import styles from "./room-team.module.css";

export function PlanApprovalCard({ message, run, sessionId, cwd, disabled, onRunChange, onRefresh }: {
  message: RoomMessage;
  run?: TeamRunState;
  sessionId: string;
  cwd?: string;
  disabled?: boolean;
  onRunChange: (run: TeamRunState) => void;
  onRefresh: () => void;
}) {
  const { t } = useI18n();
  const titleId = useId();
  const editingId = useId();
  const [editing, setEditing] = useState(false);
  const [feedback, setFeedback] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string>();
  const requestInFlight = useRef(false);
  const revision = planApprovalRevision(run?.id ?? message.teamRunId ?? "", message.correlationId);
  const active = revision !== undefined && run?.phase === "waiting_user" && run.waitingKind === "plan_approval"
    && run.plan?.revision === revision && !run.stopRequested;
  const status = revision !== undefined && run?.approvedPlanRevision === revision ? "roomUx.planApprovalApproved"
    : revision !== undefined && ((run?.previousPlan?.revision ?? 0) >= revision || (run?.approvedPlanRevision ?? 0) > revision) ? "roomUx.planApprovalRevised"
      : run?.phase === "cancelled" ? "roomUx.phase.cancelled" : undefined;

  const act = async (action: "cancel" | TeamPlanApprovalDecision) => {
    if (!run || !active || requestInFlight.current || disabled) return;
    requestInFlight.current = true;
    setPending(true);
    setError(undefined);
    try {
      const updated = await requestRoomRunMutation(message.roomId, sessionId, run.id, action);
      onRunChange(updated);
    } catch (error) {
      setError(error instanceof Error ? error.message : String(error));
      onRefresh();
    } finally {
      requestInFlight.current = false;
      setPending(false);
    }
  };

  return <section className={styles.decisionCard} aria-labelledby={titleId} aria-busy={pending}>
    <div className={styles.decisionHeading}>
      <strong id={titleId}>{revision ? t("roomUx.planApprovalTitle", { revision }) : t("roomUx.waitingPlanApproval")}</strong>
      {status ? <span className={styles.decisionStatus}>{t(status)}</span> : null}
    </div>
    <MarkdownBody cwd={cwd}>{message.content}</MarkdownBody>
    {active ? <>
      <div className={styles.decisionActions}>
        <button className={styles.decisionPrimary} type="button" disabled={pending || disabled} onClick={() => void act({ kind: "plan_approval", revision, decision: "approve" })}>{t("roomUx.planApprovalApprove")}</button>
        <button type="button" disabled={pending || disabled} aria-expanded={editing} aria-controls={editingId} onClick={() => setEditing(!editing)}>{t("roomUx.planApprovalRevise")}</button>
        <button type="button" disabled={pending || disabled} onClick={() => void act("cancel")}>{t("roomUx.cancel")}</button>
      </div>
      {editing ? <form id={editingId} className={styles.decisionFeedback} onSubmit={(event) => {
        event.preventDefault();
        if (feedback.trim()) void act({ kind: "plan_approval", revision, decision: "revise", feedback: feedback.trim() });
      }}>
        <label htmlFor={`${editingId}-input`}>{t("roomUx.planApprovalFeedback")}</label>
        <textarea id={`${editingId}-input`} rows={3} maxLength={8000} value={feedback} disabled={pending || disabled}
          placeholder={t("roomUx.planApprovalRevisePlaceholder")} onChange={(event) => setFeedback(event.target.value)} />
        <div className={styles.decisionActions}><button className={styles.decisionPrimary} type="submit" disabled={!feedback.trim() || pending || disabled}>{t("roomUx.planApprovalSubmitRevision")}</button></div>
      </form> : null}
    </> : null}
    {error ? <p className={styles.decisionError} role="alert">{error}</p> : null}
  </section>;
}
