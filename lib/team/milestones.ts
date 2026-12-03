import { appendRoomMessage, findRoomMessageByCorrelationId, getRoom } from "../room-store";
import type { TeamRunStore } from "../team-run-store";
import type { CollaborationRoomV3, RoomMemberV3, TeamOutboxRecord, TeamRunState, TeamTaskHandoff } from "../team-types";
import { replanTriggerTaskIds } from "./reducer-replan";
import { integrationTaskId } from "./integration";
import { truncateUtf8 } from "./utf8";
import { TeamError } from "../team-errors";

export async function deliverRunMilestone(store: TeamRunStore, record: TeamOutboxRecord): Promise<void> {
  const { roomId, teamRunId } = record;
  const state = store.getTeamRun(roomId, teamRunId);
  if (state.phase !== "completed") return;
  // A rejected completion attempt may have journaled this outbox key.
  // Only the validated completion event owns the final delivery content.
  const summary = state.finalSummary;
  const authorMemberId = state.coordinatorMemberId;
  if (typeof summary !== "string" || typeof authorMemberId !== "string") {
    await store.markTeamOutboxFailed(roomId, teamRunId, record.id, "TEAM_INVALID_CONTEXT");
    return;
  }
  if (!findRoomMessageByCorrelationId(roomId, record.idempotencyKey)) {
    const room = getRoom(roomId);
    const author = room.members.find((member) => member.memberId === authorMemberId)
      ?? room.members.find((member) => member.memberId === state.coordinatorMemberId);
    if (!author) throw new TeamError("TEAM_MEMBER_NOT_FOUND", "未找到协调智能体。");
    appendRoomMessage(roomId, {
      authorKind: "session",
      authorId: author.binding.sessionId,
      authorName: author.profile.name,
      content: summary,
      correlationId: record.idempotencyKey,
      teamRunId,
      kind: "delivery",
      promptRunId: typeof record.payload.promptRunId === "string" ? record.payload.promptRunId : Object.values(state.activeDispatches).find((dispatch) => dispatch.purpose === "synthesis" && dispatch.sessionId === author.binding.sessionId)?.promptRunId,
    });
  }
  await store.markTeamOutboxDelivered(roomId, teamRunId, record.id);
}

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
  linkage?: Pick<Parameters<typeof appendRoomMessage>[1], "taskId" | "targetMemberIds" | "replyTo" | "kind">,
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

function approvalPlanMarkdown(state: TeamRunState, room: CollaborationRoomV3): string {
  const ids = state.plan!.taskIds;
  const positions = new Map(ids.map((id, index) => [id, index + 1]));
  const safeLabel = (value: string, length: number) => truncateUtf8(value.replace(/[\r\n]+/gu, " ").replace(/[*_~`<>]/gu, "\\$&"), length);
  return ids.map((id, index) => {
    const task = state.tasks[id]!;
    const member = room.members.find((item) => item.memberId === task.preferredMemberId);
    return [
      `${index + 1}. ${task.risk === "high" ? "⚠ " : ""}**${safeLabel(task.title, 200)}**`,
      ...(task.dependsOn.length ? [`   - 依赖 ${task.dependsOn.map((dependency) => `#${positions.get(dependency)}`).join(", ")}`] : []),
      ...(member ? [`   - 建议负责人 ${safeLabel(member.profile.name, 60)}`] : []),
    ].join("\n");
  }).join("\n");
}

export function publishVisibleMilestones(state: TeamRunState, room: CollaborationRoomV3): void {
  const coordinator = room.members.find((member) => member.memberId === state.coordinatorMemberId);
  const coordinatorName = coordinator?.profile.name ?? "协调者";
  if (state.phase === "draft") {
    publishRoomStatus(state, "accepted", "收到，由我来负责。我先拆解任务，马上同步计划。", coordinator, { replyTo: state.sourceMessageId });
  }
  const pendingApproval = state.phase === "waiting_user" && state.waitingKind === "plan_approval" && state.plan;
  if (pendingApproval) {
    publishRoomStatus(state, `plan-approval:${pendingApproval.revision}`, approvalPlanMarkdown(state, room), coordinator, { kind: "plan_approval" });
  }
  const startedRevision = state.approvedPlanRevision ?? (state.previousPlan?.revision ?? 0) + 1;
  if (state.plan?.revision === startedRevision && state.waitingKind !== "plan_approval" && state.phase !== "planning") {
    const taskLines = state.plan.taskIds.map((taskId, index) => `${index + 1}. ${state.tasks[taskId]?.title ?? taskId}`);
    publishRoomStatus(
      state,
      `plan:${state.plan.revision}`,
      [`团队计划已开始，共 ${taskLines.length} 项任务：`, "", ...taskLines].join("\n"),
      coordinator,
    );
  }
  const activeReplan = state.replan?.active;
  if (activeReplan && activeReplan.trigger.kind !== "user_guidance") {
    const tasks = replanTriggerTaskIds(activeReplan.trigger).map((id) => state.tasks[id]?.title ?? id);
    publishRoomStatus(state, `replan:${activeReplan.dispatchId}:requested`, `任务「${tasks.join("、")}」遇到问题，协调者正在调整计划…`);
  }
  for (const entry of state.replan?.log ?? []) {
    if (entry.decision !== "revise") continue;
    publishRoomStatus(
      state, `plan:${entry.revision}`, [`计划已调整（第 ${entry.revision} 版）：${entry.reason}`, ...entry.summaryLines ?? []].join("\n"), coordinator,
    );
  }
  const integration = state.tasks[integrationTaskId(state.id)];
  if (integration?.kind === "integration") {
    publishRoomStatus(state, "integration:planned", "已安排集成任务。执行者将汇集各成员的代码变更，并在目标工作区运行验证。", coordinator, { taskId: integration.id });
  }
  if (state.phase === "waiting_user" && state.waitingKind === "budget" && state.budget && state.waitingReason) {
    publishRoomStatus(state, `budget:${state.budget.extensions}`, state.waitingReason, undefined, { kind: "budget_limit" });
  }
  if (state.phase === "waiting_user" && (state.waitingKind ?? "question") === "question" && state.waitingReason) {
    publishRoomStatus(state, `question:${state.retryGeneration ?? 0}`, `需要你的回答\n\n${state.waitingReason}`, undefined, {
      taskId: Object.values(state.tasks).find((task) => task.status === "blocked")?.id,
      kind: "question",
    });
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
        { taskId: task.id },
      );
    }
    if (task.status === "completed") {
      publishRoomStatus(
        state,
        `task:${task.id}:completed`,
        `已确认完成：**${task.title}**${task.submission?.summary ? `\n\n${task.submission.summary}` : ""}`,
        coordinator,
        { taskId: task.id },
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
      { taskId: task.id },
    );
  }
}
