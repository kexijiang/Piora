"use client";

import type { CollaborationRoom, RoomArtifact, RoomMember } from "@/lib/room-types";
import type { TeamRunState } from "@/lib/team-types";
import { memberAvatarTone } from "@/lib/rooms/blueprints";
import { identityTones, type IdentityTone } from "@/lib/identities/types";
import { useI18n } from "@/hooks/useI18n";
import { AliIcon } from "./AliIcon";
import { IdentityAvatar } from "./identities/IdentityAvatar";
import { roomRunPhaseKey, roomWaitingActionKey } from "./room-team/waiting-copy";
import styles from "./RoomWorkspace.module.css";

const roleIcons = { coordinator: "group-chat", planner: "file", worker: "code", reviewer: "check-circle", participant: "user" } as const;
const roleTones = { coordinator: "amber", planner: "iris", worker: "ocean", reviewer: "mint" } as const;

// Keep the same face in the header, live activity and saved replies, even for legacy members.
export function RoomPortrait({ member, name, savedTone, stacked }: {
  member?: RoomMember; name: string; savedTone?: IdentityTone; stacked?: boolean;
}) {
  const role = member?.profile.role;
  const tone = savedTone ?? member?.identity?.tone ??
    (role && role !== "participant" ? roleTones[role] : identityTones[memberAvatarTone(member?.memberId ?? name)]);
  return <span className={styles.portrait} data-identity-tone={tone} aria-hidden="true">
    <IdentityAvatar tone={tone} size={stacked ? 30 : 34} shape={stacked ? "circle" : "tile"} />
  </span>;
}

export function RoomAvatar({ member, name, role, small }: { member?: RoomMember; name?: string; role?: RoomMember["profile"]["role"]; small?: boolean }) {
  const profileTone = member?.identity?.tone;
  // In a group, keep the saved identity color in the dot and the role in the icon.
  const label = name ?? member?.profile.name ?? "π";
  const resolvedRole = role ?? member?.profile.role ?? "participant";
  const icon = roleIcons[resolvedRole];
  const tone = resolvedRole === "participant"
    ? profileTone ? identityTones.indexOf(profileTone) : memberAvatarTone(member?.memberId ?? label.trim())
    : undefined;
  return (
    <span
      className={`${styles.avatar}${small ? ` ${styles.smallAvatar}` : ""}`}
      data-role={resolvedRole}
      data-tone={tone}
      data-identity-tone={resolvedRole === "participant" ? profileTone : undefined}
      aria-hidden="true"
    >
      <AliIcon name={icon} size={small ? 14 : 19} />
    </span>
  );
}

export function RoomTaskSummary({ run, busy, onDetails, onAction, onWaitingAction }: {
  run: TeamRunState; busy?: boolean; onDetails: () => void; onAction: (action: "resume" | "cancel") => void; onWaitingAction: () => void;
}) {
  const { t } = useI18n();
  const tasks = Object.values(run.tasks).filter((task) => task.status !== "skipped");
  const done = tasks.filter((task) => task.status === "completed").length;
  const terminal = ["completed", "failed", "cancelled"].includes(run.phase);
  return <section className={styles.taskSummary} aria-label={run.objective} data-room-task-summary="">
    <span className={styles.taskIcon}><AliIcon name="file" size={22} /></span>
    <div className={styles.taskSummaryBody}>
      <div className={styles.taskTitle}><strong>{run.objective.split("\n")[0]}</strong><span className={styles.badge} data-phase={run.phase}>{t(roomRunPhaseKey(run))}</span></div>
      <small>{tasks.length ? t("roomUx.completedCount", { done, total: tasks.length }) : t("roomUx.waitingPlan")}</small>
      {tasks.length > 0 ? <progress max={tasks.length} value={done} aria-label={t("roomUx.completedCount", { done, total: tasks.length })} /> : null}
    </div>
    <div className={styles.taskSummaryActions}>
      <button type="button" className={styles.primaryButton} onClick={onDetails}>{t("roomUx.viewDetails")}</button>
      {run.phase === "waiting_user" && !run.stopRequested ? <button type="button" onClick={onWaitingAction}>{t(roomWaitingActionKey(run))}</button> : null}
      {["interrupted", "failed"].includes(run.phase) && !run.stopRequested ? <button type="button" disabled={busy} onClick={() => onAction("resume")}>{t("roomUx.resume")}</button> : null}
      {!terminal ? <button type="button" disabled={busy} onClick={() => onAction("cancel")}>{t(run.stopRequested ? "roomUx.retryStop" : "roomUx.stop")}</button> : null}
    </div>
  </section>;
}

export function RoomArtifactRows({ artifacts, room, actorSessionId, onSource }: {
  artifacts: RoomArtifact[]; room: CollaborationRoom; actorSessionId: string; onSource?: (artifact: RoomArtifact) => void;
}) {
  const { t } = useI18n();
  if (!artifacts.length) return <p className={styles.detailHint}>{t("roomUx.noArtifacts")}</p>;
  return <div className={styles.artifactList}>{artifacts.map((artifact) => <div key={artifact.id} className={styles.artifactRow}>
    <AliIcon name="file" size={19} />
    <a href={`/api/rooms/${encodeURIComponent(room.id)}/artifacts/${encodeURIComponent(artifact.id)}?sessionId=${encodeURIComponent(actorSessionId)}`}
      download title={t("roomUx.openResult")}><strong>{artifact.name}</strong><small>{artifact.summary.slice(0, 100)}</small></a>
    {onSource ? <button type="button" className={styles.iconButton} onClick={() => onSource(artifact)} aria-label={t("roomUx.viewSource")} title={t("roomUx.viewSource")}><AliIcon name="arrowright" size={16} /></button> : null}
  </div>)}</div>;
}
