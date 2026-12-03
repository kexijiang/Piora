import { getRoom } from "../room-store";
import { getTeamCoordinatorService } from "../team-coordinator-service";
import { TeamError } from "../team-errors";
import { requireTeamToolContext, validateTeamExecutionContext } from "../team-prompt-context";
import type { AppendTeamEventInput, ReplanDecision, TeamPlanRevisionOp, TeamRunEvent, TeamRunState } from "../team-types";
import { applyPlanRevision } from "./plan-revision";
import { buildPlanTask } from "./plan-task";
import { validateTeamPlan } from "./plan-validation";
import { appendLatestTeamEvents } from "./tool-events";
import { truncateUtf8 } from "./utf8";
import { requireText } from "./validation";

interface SubmitReplanInput {
  decision: ReplanDecision;
  content: string;
  ops?: TeamPlanRevisionOp[];
  question?: string;
}

function revisionSummary(run: TeamRunState, room: ReturnType<typeof getRoom>, ops: TeamPlanRevisionOp[]): string[] {
  return ops.map((operation) => {
    const title = "taskId" in operation ? run.tasks[operation.taskId]?.title ?? operation.taskId : "";
    switch (operation.op) {
      case "add_task": return `+ 新增：${operation.task.title}`;
      case "update_task": return `~ 更新：${operation.patch.title ?? title}`;
      case "skip_task": return `− 跳过：${title}（${operation.reason}）`;
      case "retry_task": {
        const preferred = room.members.find((member) => member.memberId === operation.preferredMemberId)?.profile.name;
        return `~ 重试：${title}（${preferred ? `交给 ${preferred}，` : ""}说明：${operation.note}）`;
      }
      case "add_success_criterion": return `+ 新增成功标准：${operation.criterion.description}`;
      case "drop_success_criterion": return `− 移除成功标准：${operation.criterionId}（${operation.reason}）`;
    }
  }).map((line) => truncateUtf8(line, 600));
}

function createRevision(
  state: TeamRunState, room: ReturnType<typeof getRoom>, ops: TeamPlanRevisionOp[], reason: string, now: number,
): Extract<TeamRunEvent, { type: "plan.revised" }> {
  if (!state.plan) throw new TeamError("TEAM_INVALID_CONTEXT", "The active replan has no plan to revise.");
  const additions = ops.filter((operation) => operation.op === "add_task");
  if (additions.some(({ task }) => task.kind !== undefined && task.kind !== "work")) {
    throw new TeamError("TEAM_INVALID_PLAN", "Automatic integration tasks are created only by the scheduler.");
  }
  const taskIds = new Set([...state.plan.taskIds, ...additions.map(({ task }) => `${state.id}:${task.id}`)]);
  const event = {
    type: "plan.revised",
    revision: state.plan.revision + 1,
    reason, ops,
    addedTasks: additions.map(({ task }) => ({
      ...buildPlanTask(state.id, task, taskIds, room.coordination, now),
      ...(task.kind ? { kind: task.kind } : {}),
    })),
    summaryLines: revisionSummary(state, room, ops),
    defaultReviewerMemberIds: room.coordination.defaultReviewerMemberIds,
  } as const;
  const proposed = structuredClone(state);
  applyPlanRevision(proposed, event, now, false);
  validateTeamPlan(proposed.plan!, room, proposed.plan!.taskIds.map((id) => proposed.tasks[id]!), state.id);
  return event;
}

export async function submitTeamReplan(sessionId: string, toolCallId: string, input: SubmitReplanInput): Promise<TeamRunState> {
  const { context } = requireTeamToolContext(sessionId, toolCallId);
  if (context.purpose !== "replan") throw new TeamError("TEAM_INVALID_CONTEXT", "Only the active replan dispatch can submit a decision.");
  if (!["revise", "continue", "ask_user", "fail_run"].includes(input.decision)) throw new TeamError("TEAM_INVALID_INPUT", "Unknown replan decision.");
  const reason = requireText(input.content, "Replan decision reason", 4 * 1024);
  const question = input.decision === "ask_user" ? requireText(input.question ?? "", "Replan question", 4 * 1024) : undefined;
  const ops = input.ops;
  if (input.decision === "revise" && (!Array.isArray(ops) || ops.length < 1 || ops.length > 32)) {
    throw new TeamError("TEAM_INVALID_INPUT", "A replan revision requires 1-32 operations.");
  }
  const coordinator = getTeamCoordinatorService();
  await appendLatestTeamEvents(context.roomId, context.teamRunId, (state) => {
    validateTeamExecutionContext(context, sessionId);
    const active = state.replan?.active;
    if (active?.dispatchId !== context.dispatchId) throw new TeamError("TEAM_INVALID_CONTEXT", "This replan dispatch is no longer current.");
    if (input.decision === "continue" && active.trigger.kind !== "user_guidance") {
      throw new TeamError("TEAM_INVALID_INPUT", "continue is only valid for user guidance that needs no plan change.");
    }
    const actor = { kind: "member", memberId: context.memberId, sessionId } as const;
    const at = coordinator.now();
    const events: AppendTeamEventInput[] = [];
    const revision = input.decision === "revise" ? createRevision(state, getRoom(state.roomId), ops!, reason, at) : undefined;
    if (revision) events.push({ event: revision, actor, at });
    events.push({
      actor, at,
      event: {
        type: "replan.resolved", dispatchId: context.dispatchId, decision: input.decision, reason,
        ...(revision?.summaryLines ? { summaryLines: revision.summaryLines } : {}),
      },
    });
    if (question) events.push({ event: { type: "run.waiting_user", reason: question, waitingKind: "question" }, at });
    if (input.decision === "fail_run") events.push({ event: { type: "run.failed", reason }, actor, at });
    return events;
  });
  return coordinator.reconcile(context.roomId, context.teamRunId, "plan_submitted");
}
