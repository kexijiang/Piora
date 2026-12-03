import { appendRoomMessage, findRoomMessageByCorrelationId } from "../room-store";
import type { CollaborationRoomV3, RoomMemberV3, TeamRunState, TeamTaskHandoff } from "../team-types";

function handoffMilestone(handoff: TeamTaskHandoff | undefined): string {
  if (!handoff) return "";
  return "\n\n" + [
    ...handoff.deliverables.slice(0, 5).map((item) => `- ${item}`),
    ...handoff.openIssues.slice(0, 3).map((item) => `⚠ ${item}`),
  ].join("\n");
}

function publishRoomStatus(
  state: TeamRunState,
  correlationSuffix: string,
  content: string,
  member?: RoomMemberV3,
  linkage?: Pick<Parameters<typeof appendRoomMessage>[1], "taskId" | "targetMemberIds" | "replyTo">,
): void {
  const correlationId = `team:${state.id}:${correlationSuffix}`;
  if (findRoomMessageByCorrelationId(state.roomId, correlationId)) return;
  appendRoomMessage(state.roomId, {
    authorKind: member ? "session" : "system",
    authorId: member?.binding.sessionId ?? "piora",
    authorName: member?.profile.name ?? "Piora",
    content,
    correlationId,
    teamRunId: state.id,
    ...linkage,
    ...(correlationSuffix.startsWith("task:") && correlationSuffix.endsWith(":started") || correlationSuffix.startsWith("review:") && correlationSuffix.endsWith(":requested")
      ? { kind: "handoff" as const } : {}),
  });
}

export function publishVisibleMilestones(state: TeamRunState, room: CollaborationRoomV3): void {
  const coordinator = room.members.find((member) => member.memberId === state.coordinatorMemberId);
  const coordinatorName = coordinator?.profile.name ?? "协调者";
  if (state.phase === "draft") {
    publishRoomStatus(state, "accepted", "收到，由我来负责。我先拆解任务，马上同步计划。", coordinator, { replyTo: state.sourceMessageId });
  }
  if (state.plan) {
    const taskLines = state.plan.taskIds.map((taskId, index) => `${index + 1}. ${state.tasks[taskId]?.title ?? taskId}`);
    publishRoomStatus(
      state,
      `plan:${state.plan.revision}`,
      [`团队计划已开始，共 ${taskLines.length} 项任务：`, "", ...taskLines].join("\n"),
      coordinator,
    );
  }
  for (const task of Object.values(state.tasks)) {
    const member = room.members.find((candidate) => candidate.memberId === task.assignedMemberId);
    const started = ["dispatching", "queued", "running", "submitted", "reviewing", "completed", "blocked", "failed", "changes_requested"].includes(task.status);
    if (started && member) {
      publishRoomStatus(
        state,
        `task:${task.id}:attempt:${task.attempt}:started`,
        `@${member.profile.name} 请开始执行：**${task.title}**\n\n${task.description}`,
        coordinator,
        { taskId: task.id, targetMemberIds: [member.memberId] },
      );
    }
    if (task.submission && member) {
      publishRoomStatus(
        state,
        `task:${task.id}:submitted:${task.submission.submittedAt}`,
        `@${coordinatorName} 我已完成并提交：**${task.title}**\n\n${task.submission.summary}${handoffMilestone(task.submission.handoff)}`,
        member,
      );
    }
    if (task.status === "completed") {
      publishRoomStatus(
        state,
        `task:${task.id}:completed`,
        `已确认完成：**${task.title}**${task.submission?.summary ? `\n\n${task.submission.summary}` : ""}`,
        coordinator,
      );
    }
  }
  for (const dispatch of Object.values(state.activeDispatches)) {
    if (dispatch.purpose !== "review") continue;
    const task = state.tasks[dispatch.taskId];
    const reviewer = room.members.find((member) => member.memberId === dispatch.memberId);
    const worker = task ? room.members.find((member) => member.memberId === task.assignedMemberId) : undefined;
    if (!task || !reviewer) continue;
    publishRoomStatus(
      state,
      `review:${dispatch.dispatchId}:requested`,
      `@${reviewer.profile.name} 请现在审查 ${worker?.profile.name ?? "执行者"} 已提交的：**${task.title}**\n\n编码任务已提交，审查从此刻开始。`,
      coordinator,
      { taskId: task.id, targetMemberIds: [reviewer.memberId] },
    );
  }
  for (const decision of Object.values(state.reviewDecisions)) {
    const task = state.tasks[decision.taskId];
    const reviewer = room.members.find((member) => member.memberId === decision.reviewerMemberId);
    if (!task || !reviewer) continue;
    publishRoomStatus(
      state,
      `review:${decision.id}:submitted`,
      `@${coordinatorName} 审查已完成：**${task.title}**\n\n结论：${decision.verdict === "approved" ? "通过" : "需要修改"}\n\n${decision.summary}`,
      reviewer,
    );
  }
}
