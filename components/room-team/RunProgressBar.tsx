"use client";

import { useI18n } from "@/hooks/useI18n";
import type { TeamRunState } from "@/lib/team-types";
import { roomRunPhaseKey } from "./waiting-copy";
import { groupTeamTasks } from "./task-groups";
import styles from "./room-team.module.css";

export function RunProgressBar({ run, onOpenTasks }: { run: TeamRunState; onOpenTasks: () => void }) {
  const { t } = useI18n();
  const counted = Object.values(run.tasks).filter((task) => task.status !== "skipped");
  const groups = groupTeamTasks(counted);
  const completed = t("roomUx.completedCount", { done: groups.done.length, total: counted.length });
  const status = run.phase !== "waiting_user" && run.replan?.active && !run.stopRequested
    ? t("roomUx.replanInProgress") : t(roomRunPhaseKey(run));

  return <section className={styles.runProgress} aria-label={t("roomUx.runProgress")} data-room-run-progress="">
    <div className={styles.runProgressContent}>
      <progress max={Math.max(counted.length, 1)} value={groups.done.length} aria-label={completed} />
      <div className={styles.runProgressLabels}>
        <strong>{completed}</strong>
        <span>{t("roomUx.runProgressActive", { count: groups.active.length })}</span>
        <span>{t("roomUx.runProgressReview", { count: groups.review.length })}</span>
        <span className={styles.runProgressStatus}>{status}</span>
      </div>
    </div>
    <button className={styles.teamAction} type="button" onClick={onOpenTasks}>{t("roomUx.viewTaskBoard")}</button>
  </section>;
}
