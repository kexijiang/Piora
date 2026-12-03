"use client";

import { useEffect, useId, useRef, useState, type RefObject } from "react";
import { useI18n } from "@/hooks/useI18n";
import type { CollaborationRoom, RoomArtifact } from "@/lib/room-types";
import type { TeamRunState, TeamTask } from "@/lib/team-types";
import { RoomAvatar } from "../RoomUi";
import { TaskDetailDrawer } from "./TaskDetailDrawer";
import { groupTeamTasks, TASK_GROUPS } from "./task-groups";
import styles from "./room-team.module.css";

const GROUP_COPY = {
  pending: "roomUx.taskGroupPending", active: "roomUx.taskGroupActive", review: "roomUx.taskGroupReview",
  done: "roomUx.taskGroupDone", attention: "roomUx.taskGroupAttention",
} as const;

function TaskCard({ task, run, room, onSelect }: {
  task: TeamTask; run: TeamRunState; room: CollaborationRoom; onSelect: (button: HTMLButtonElement) => void;
}) {
  const { t } = useI18n();
  const owner = room.members.find((member) => member.memberId === task.assignedMemberId);
  const dependencies = task.dependsOn.map((id) => run.tasks[id]?.title ?? id);
  return <button type="button" className={styles.taskCard} data-task-id={task.id} data-task-status={task.status}
    aria-label={task.title} onClick={(event) => onSelect(event.currentTarget)}>
    <strong>{task.risk === "high" ? <span className={styles.risk} role="img" aria-label={t("roomUx.taskHighRisk")}>⚠ </span> : null}{task.title}</strong>
    <span className={styles.taskOwner}><RoomAvatar member={owner} small name={owner?.profile.name ?? "–"} />
      <span>{owner?.profile.name ?? t("roomUx.taskUnassigned")}</span>
    </span>
    <span className={styles.taskCardMeta}>
      <span>{t(`roomUx.phase.${task.status}`)}</span>
      <span className={styles.taskAttempt} data-retry={task.attempt > 1 || undefined}
        aria-label={t("roomUx.taskAttempt", { attempt: task.attempt, max: task.maxAttempts })}>{task.attempt}/{task.maxAttempts}</span>
      <span title={dependencies.length ? dependencies.join("\n") : undefined}>{t("roomUx.taskDependencyCount", { count: dependencies.length })}</span>
      {task.kind === "integration" ? <span className={styles.taskType}>{t("roomUx.taskIntegration")}</span> : null}
    </span>
  </button>;
}

export function RunTaskBoard({ run, room, artifacts, sessionId, panelRef, getRelatedMessageId, onJumpToMessage, onDrawerChange }: {
  run: TeamRunState;
  room: CollaborationRoom;
  artifacts: RoomArtifact[];
  sessionId: string;
  panelRef?: RefObject<HTMLElement | null>;
  getRelatedMessageId?: (taskId: string) => string | undefined;
  onJumpToMessage?: (id: string) => void;
  onDrawerChange?: (open: boolean) => void;
}) {
  const { t } = useI18n();
  const boardId = useId();
  const layout = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement | null>(null);
  const [narrow, setNarrow] = useState(false);
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(new Set());
  const [selectedId, setSelectedId] = useState<string>();
  const task = selectedId ? run.tasks[selectedId] : undefined;
  const drawerOpen = Boolean(task);
  const groups = groupTeamTasks(Object.values(run.tasks));
  const relatedMessageId = task && getRelatedMessageId?.(task.id);

  useEffect(() => {
    const panel = panelRef?.current ?? layout.current;
    if (!panel) return;
    const resize = () => setNarrow(panel.getBoundingClientRect().width < 560);
    const observer = new ResizeObserver(resize);
    resize();
    observer.observe(panel);
    return () => observer.disconnect();
  }, [panelRef]);
  useEffect(() => {
    onDrawerChange?.(drawerOpen);
    return () => onDrawerChange?.(false);
  }, [drawerOpen, onDrawerChange]);

  const closeDrawer = () => {
    setSelectedId(undefined);
    requestAnimationFrame(() => trigger.current?.focus({ preventScroll: true }));
  };
  const toggle = (group: string) => setCollapsed((previous) => {
    const next = new Set(previous);
    if (next.has(group)) next.delete(group);
    else next.add(group);
    return next;
  });

  return <div ref={layout} className={styles.taskBoard} data-room-task-board="" data-layout={narrow ? "stacked" : "columns"}>
    <div className={styles.boardGrid} aria-label={t("roomUx.viewTaskBoard")}>
      {TASK_GROUPS.map((group) => {
        const heading = t(GROUP_COPY[group]);
        const open = !narrow || !collapsed.has(group);
        const listId = `${boardId}-${group}`;
        return <section className={styles.boardColumn} key={group} aria-label={heading} data-task-group={group}>
          {narrow ? <button type="button" className={styles.groupToggle} aria-expanded={open} aria-controls={listId} onClick={() => toggle(group)}>
            {heading} <span>{groups[group].length}</span>
          </button> : <h4 className={styles.groupHeading}>{heading} <span>{groups[group].length}</span></h4>}
          <ul id={listId} className={styles.boardList} hidden={!open}>
            {groups[group].map((item) => <li key={item.id}><TaskCard task={item} run={run} room={room} onSelect={(button) => {
              trigger.current = button;
              setSelectedId(item.id);
            }} /></li>)}
          </ul>
        </section>;
      })}
    </div>
    {task ? <TaskDetailDrawer task={task} run={run} room={room} artifacts={artifacts} sessionId={sessionId}
      onSelectTask={setSelectedId} onClose={closeDrawer}
      onJumpToMessage={relatedMessageId && onJumpToMessage ? () => {
        closeDrawer();
        onJumpToMessage(relatedMessageId);
      } : undefined} /> : null}
  </div>;
}
