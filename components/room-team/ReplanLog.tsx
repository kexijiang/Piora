"use client";

import { useI18n } from "@/hooks/useI18n";
import type { TeamRunState } from "@/lib/team-types";
import styles from "./room-team.module.css";

const DECISION_COPY = {
  revise: "roomUx.replanDecisionRevise", continue: "roomUx.replanDecisionContinue",
  ask_user: "roomUx.replanDecisionQuestion", fail_run: "roomUx.replanDecisionFail",
} as const;

const TRIGGER_COPY = {
  task_blocked: "roomUx.replanTriggerBlocked", task_failed: "roomUx.replanTriggerFailed",
  review_limit: "roomUx.replanTriggerReview", user_guidance: "roomUx.replanTriggerGuidance",
  integration_failed: "roomUx.replanTriggerIntegration",
} as const;

export function ReplanLog({ run }: { run: TeamRunState }) {
  const { t, locale } = useI18n();
  if (!run.replan?.log.length) return null;
  const timestamp = new Intl.DateTimeFormat(locale, { dateStyle: "short", timeStyle: "short" });
  return <details className={styles.replanLog}>
    <summary>{t("roomUx.replanLog")}</summary>
    <ol>{run.replan.log.slice().reverse().map((item, index) => <li key={`${item.at}-${index}`}>
      <strong>{t("roomUx.planRevision", { revision: item.revision })} · {t(DECISION_COPY[item.decision])}</strong>
      <small>{t(TRIGGER_COPY[item.trigger.kind])} · {timestamp.format(item.at)}</small>
      <p>{item.reason}</p>
      {item.summaryLines?.length ? <ul>{item.summaryLines.map((line, index) => <li key={index}>{line}</li>)}</ul> : null}
    </li>)}</ol>
  </details>;
}
