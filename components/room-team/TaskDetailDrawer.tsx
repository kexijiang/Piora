"use client";

import { useEffect, useId, useRef } from "react";
import { createPortal } from "react-dom";
import { useFocusTrap } from "@/hooks/useFocusTrap";
import { useI18n } from "@/hooks/useI18n";
import type { CollaborationRoom, RoomArtifact } from "@/lib/room-types";
import type { TeamReviewDecision, TeamRunState, TeamTask, TeamTaskHandoff } from "@/lib/team-types";
import { AliIcon } from "../AliIcon";
import { RoomArtifactRows, RoomAvatar } from "../RoomUi";
import styles from "./room-team.module.css";

const ATTEMPT_COPY = {
  submitted: "roomUx.attemptSubmitted", changes_requested: "roomUx.attemptChangesRequested",
  failed: "roomUx.attemptFailed", blocked: "roomUx.attemptBlocked", interrupted: "roomUx.attemptInterrupted",
  dispatch_failed: "roomUx.attemptDispatchFailed",
} as const;
const SEVERITY_COPY = {
  critical: "roomUx.findingCritical", high: "roomUx.findingHigh", medium: "roomUx.findingMedium", low: "roomUx.findingLow",
} as const;

function TaskHandoff({ handoff }: { handoff: TeamTaskHandoff }) {
  const { t } = useI18n();
  const sections = [
    ["roomUx.handoffDeliverables", handoff.deliverables],
    ["roomUx.handoffDecisions", handoff.decisions],
    ["roomUx.handoffOpenIssues", handoff.openIssues],
    ["roomUx.handoffChangedPaths", handoff.changedPaths],
  ] as const;
  return <section>
    <h3>{t("roomUx.handoff")}</h3>
    {sections.filter(([, values]) => values.length > 0).map(([title, values]) => <div className={styles.handoffList} key={title}>
      <h4>{t(title)}</h4>
      <ul>{values.map((value, index) => <li key={index}>{title === "roomUx.handoffChangedPaths" ? <code>{value}</code> : value}</li>)}</ul>
    </div>)}
    {handoff.notesForDownstream ? <><h4>{t("roomUx.handoffNotes")}</h4><p>{handoff.notesForDownstream}</p></> : null}
  </section>;
}

function TaskReviewRounds({ reviews, memberName }: { reviews: TeamReviewDecision[]; memberName: (id: string) => string }) {
  const { t } = useI18n();
  const byRound = new Map<number, TeamReviewDecision[]>();
  for (const review of reviews) {
    const round = byRound.get(review.round) ?? [];
    round.push(review);
    byRound.set(review.round, round);
  }
  return <section>
    <h3>{t("roomUx.taskReviews")}</h3>
    {[...byRound.entries()].sort(([a], [b]) => b - a).map(([round, decisions]) => <div className={styles.reviewRound} key={round}>
      <h4>{t("roomUx.taskReviewRound", { round: round + 1 })}</h4>
      <ul>{decisions.map((decision) => <li key={decision.id}>
        <strong>{memberName(decision.reviewerMemberId)} · {t(decision.verdict === "approved" ? "roomUx.reviewApproved" : "roomUx.attemptChangesRequested")}</strong>
        <p>{decision.summary}</p>
        {decision.findings.length ? <ul>{decision.findings.map((finding, index) => <li key={index}>
          <strong>{t(SEVERITY_COPY[finding.severity])} · {finding.title}</strong>
          {finding.file ? <code className={styles.findingPath}>{finding.file}{finding.line === undefined ? "" : `:${finding.line}`}</code> : null}
          <p>{finding.detail}</p>
        </li>)}</ul> : null}
      </li>)}</ul>
    </div>)}
  </section>;
}

export function TaskDetailDrawer({ task, run, room, artifacts, sessionId, onSelectTask, onClose, onJumpToMessage }: {
  task: TeamTask; run: TeamRunState; room: CollaborationRoom; artifacts: RoomArtifact[]; sessionId: string;
  onSelectTask: (taskId: string) => void; onClose: () => void; onJumpToMessage?: () => void;
}) {
  const { t, locale } = useI18n();
  const titleId = useId();
  const drawer = useRef<HTMLElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const currentTaskId = useRef(task.id);
  useFocusTrap(drawer, true, { initialFocus: closeButton, onEscape: onClose });
  useEffect(() => {
    if (currentTaskId.current === task.id) return;
    currentTaskId.current = task.id;
    body.current?.scrollTo({ top: 0 });
    heading.current?.focus({ preventScroll: true });
  }, [task.id]);

  const owner = room.members.find((member) => member.memberId === task.assignedMemberId);
  const memberName = (id: string) => room.members.find((member) => member.memberId === id)?.profile.name ?? id;
  const reviews = Object.values(run.reviewDecisions).filter((item) => item.taskId === task.id);
  const evidence = Object.values(run.evidence).filter((item) => item.taskId === task.id);
  const files = artifacts.filter((artifact) => artifact.taskId === task.id);
  const timestamp = new Intl.DateTimeFormat(locale, { dateStyle: "short", timeStyle: "short" });
  return createPortal(<div className={styles.drawerLayer} data-desktop={window.piDesktop ? "true" : undefined}>
    <div className={styles.drawerScrim} aria-hidden="true" onClick={onClose} />
    <aside className={styles.taskDrawer} role="dialog" aria-modal="true" aria-labelledby={titleId} ref={drawer}>
      <header className={styles.drawerHeader}>
        <div><h2 id={titleId} ref={heading} tabIndex={-1}>{task.title}</h2>
          <span className={styles.taskOwner}><RoomAvatar member={owner} small name={owner?.profile.name ?? "–"} />
            {owner?.profile.name ?? t("roomUx.taskUnassigned")} · {t(`roomUx.phase.${task.status}`)}
          </span>
        </div>
        <button className={styles.teamAction} type="button" ref={closeButton} onClick={onClose} aria-label={t("roomUx.close")}><AliIcon name="close" size={18} /></button>
      </header>
      <div className={styles.drawerBody} ref={body}>
        <section><h3>{t("roomUx.taskDescription")}</h3><p>{task.description}</p></section>
        <section><h3>{t("roomUx.taskAcceptanceCriteria")}</h3><ul>{task.acceptanceCriteria.map((criterion, index) => <li key={index}>{criterion}</li>)}</ul></section>
        {task.dependsOn.length ? <section><h3>{t("roomUx.taskDependencies")}</h3><ul>
          {task.dependsOn.map((id) => <li key={id}>{run.tasks[id]
            ? <button type="button" className={styles.drawerLink} onClick={() => onSelectTask(id)}>{run.tasks[id].title}</button> : id}</li>)}
        </ul></section> : null}
        {task.submission?.handoff ? <TaskHandoff handoff={task.submission.handoff} /> : null}
        {task.history?.length ? <section><h3>{t("roomUx.taskHistory")}</h3><ol>
          {task.history.slice().reverse().map((entry, index) => <li key={`${entry.at}-${index}`}>
            <strong>{t("roomUx.taskAttemptNumber", { attempt: entry.attempt })} · {memberName(entry.memberId)} · {t(ATTEMPT_COPY[entry.outcome])}</strong>
            <small>{timestamp.format(entry.at)}</small>
            <p>{entry.reason}</p>
            {entry.lastProgress ? <p>{t("roomUx.taskLastProgress", { progress: entry.lastProgress })}</p> : null}
          </li>)}
        </ol></section> : null}
        {task.coordinatorNotes?.length ? <section><h3>{t("roomUx.taskCoordinatorNotes")}</h3><ul>
          {task.coordinatorNotes.map((note, index) => <li key={`${note.at}-${index}`}>
            <small>{t("roomUx.planRevision", { revision: note.planRevision })} · {timestamp.format(note.at)}</small><p>{note.note}</p>
          </li>)}
        </ul></section> : null}
        {reviews.length > 0 ? <TaskReviewRounds reviews={reviews} memberName={memberName} /> : null}
        {evidence.length ? <section><h3>{t("roomUx.verified")}</h3><ul>
          {evidence.map((item) => <li key={item.id}>{t(item.source === "runtime" ? "roomUx.runtimeEvidence" : "roomUx.modelEvidence")} · {item.summary}</li>)}
        </ul></section> : null}
        {files.length ? <section><h3>{t("roomUx.artifacts")}</h3><RoomArtifactRows artifacts={files} room={room} actorSessionId={sessionId} /></section> : null}
      </div>
      {onJumpToMessage ? <footer className={styles.drawerFooter}><button className={styles.teamAction} type="button" onClick={onJumpToMessage}>{t("roomUx.taskRelatedMessages")}</button></footer> : null}
    </aside>
  </div>, document.body);
}
