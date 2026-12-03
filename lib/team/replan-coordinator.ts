import type { TeamCoordinatorService } from "../team-coordinator-service";
import { TEAM_DEFAULTS, type CollaborationRoomV3, type ReplanTrigger, type TeamRunState } from "../team-types";
import { activeDispatch } from "./assignment";
import { isBudgetExceeded } from "./budget";
import { dispatchPrompt, nextDispatchAttempt } from "./dispatch";
import { publishVisibleMilestones } from "./milestones";
import { taskReachedRetryLimit } from "./plan-revision";
import { canReplanInPhase, replanTaskId, replanTriggerKey } from "./reducer-replan";

export type CoordinatorDeps = Pick<TeamCoordinatorService, "store" | "createDispatch" | "queueDispatch" | "deliverPendingOutbox" | "now">;

export function detectReplanTrigger(state: TeamRunState): ReplanTrigger | undefined {
  if (!canReplanInPhase(state) || state.replan?.active) return undefined;
  const tasks = Object.values(state.tasks);
  const reviewLimit = tasks.find((task) => task.status === "changes_requested" && taskReachedRetryLimit(task));
  if (reviewLimit) return { kind: "review_limit", taskId: reviewLimit.id };
  const blocked = tasks.filter((task) => task.status === "blocked");
  const canProgress = tasks.some((task) => ["ready", "dispatching", "queued", "running", "submitted", "reviewing"].includes(task.status));
  if (blocked.length && !canProgress) return { kind: "task_blocked", taskIds: blocked.map((task) => task.id) };
  if (Object.values(state.activeDispatches).some(activeDispatch)) return undefined;
  const failed = tasks.find((task) => task.status === "failed" || (task.status === "interrupted" && task.attempt >= task.maxAttempts));
  if (failed) return { kind: failed.kind === "integration" ? "integration_failed" : "task_failed", taskId: failed.id };
  const cancelled = !canProgress && tasks.find((task) => task.status === "cancelled");
  return cancelled ? { kind: "task_failed", taskId: cancelled.id } : undefined;
}

export function shouldFallbackToLegacy(state: TeamRunState, room: CollaborationRoomV3): boolean {
  return room.coordination.adaptiveReplan === false || (state.replan?.count ?? 0) >= TEAM_DEFAULTS.maxReplans;
}

export async function recoverUnqueuedReplan(deps: CoordinatorDeps, state: TeamRunState): Promise<TeamRunState> {
  const active = state.replan?.active;
  const dispatch = active && state.activeDispatches[active.dispatchId];
  if (!dispatch || dispatch.commandId || dispatch.status !== "requested") return state;
  const queued = deps.store.listTeamOutbox(state.roomId, state.id, { pendingOnly: true }).some((record) => (
    record.kind === "dispatch" && (record.payload.teamExecutionRef as { dispatchId?: string } | undefined)?.dispatchId === dispatch.dispatchId
  ));
  if (queued) return state;
  return deps.store.appendTeamRunEvents(state.roomId, state.id, state.revision, [{
    type: "dispatch.failed", dispatchId: dispatch.dispatchId, taskId: dispatch.taskId,
    code: "TEAM_REPLAN_OUTBOX_MISSING", reason: "The process stopped before the replan dispatch was queued.",
  }]);
}

export async function requestReplan(
  deps: CoordinatorDeps, state: TeamRunState, room: CollaborationRoomV3, trigger: ReplanTrigger, options?: { retrySequence?: number },
): Promise<TeamRunState | undefined> {
  if (!canReplanInPhase(state) || room.coordination.adaptiveReplan === false) return undefined;
  if (state.replan?.active) {
    const key = replanTriggerKey(trigger);
    if (replanTriggerKey(state.replan.active.trigger) === key || state.replan.pendingTriggers.some((pending) => replanTriggerKey(pending) === key)) return state;
    return deps.store.appendTeamRunEvents(state.roomId, state.id, state.revision, [{ type: "replan.trigger_deferred", trigger }]);
  }
  if (isBudgetExceeded(state, deps.now())) return state;
  if (options?.retrySequence === undefined && trigger.kind !== "user_guidance" && shouldFallbackToLegacy(state, room)) return undefined;
  const member = [state.coordinatorMemberId, room.coordination.plannerMemberId].flatMap((id) =>
    room.members.filter((candidate) => candidate.memberId === id && candidate.binding.status === "ready"))[0];
  if (!member) return undefined;
  const sequence = options?.retrySequence ?? (state.replan?.sequence ?? 0) + 1;
  const taskId = replanTaskId(sequence);
  // A cycle shares its retry budget even if recovery changes the assignee.
  const attempt = nextDispatchAttempt(state, "replan", taskId);
  if (attempt > (room.coordination.maxTaskAttempts ?? TEAM_DEFAULTS.maxTaskAttempts)) return undefined;
  const { dispatch, context } = deps.createDispatch(state, member, taskId, "replan", attempt);
  const requested = await deps.store.appendTeamRunEvents(state.roomId, state.id, state.revision, [{ type: "replan.requested", dispatch, trigger, sequence }]);
  await deps.queueDispatch(requested, context, dispatchPrompt("replan"));
  publishVisibleMilestones(requested, room);
  await deps.deliverPendingOutbox(state.roomId, state.id);
  const current = deps.store.getTeamRun(state.roomId, state.id);
  return current.replan?.retry?.sequence === sequence
    ? requestReplan(deps, current, room, trigger, { retrySequence: sequence })
    : current;
}

async function applyLegacyReplanFallback(
  deps: CoordinatorDeps, state: TeamRunState, room: CollaborationRoomV3, trigger: Exclude<ReplanTrigger, { kind: "user_guidance" }>,
): Promise<TeamRunState> {
  if (trigger.kind === "task_blocked") {
    const titles = trigger.taskIds.map((id) => state.tasks[id]?.title ?? id);
    const detail = state.progressSummary?.trim() || "执行智能体没有提供更多说明";
    const question = `任务“${titles.join("、")}”遇到阻塞：${detail}\n请点击“回复这个问题”补充信息，我会带着你的回答继续运行。`;
    const waiting = await deps.store.appendTeamRunEvents(state.roomId, state.id, state.revision, [
      { type: "run.waiting_user", reason: question, waitingKind: "question" },
    ]);
    publishVisibleMilestones(waiting, room);
    return waiting;
  }
  if (trigger.kind === "task_failed" && state.tasks[trigger.taskId]?.status === "cancelled") {
    const titles = Object.values(state.tasks).filter((task) => task.status === "cancelled").map((task) => task.title);
    return deps.store.appendTeamRunEvents(state.roomId, state.id, state.revision, [{
      type: "run.interrupted", reason: `任务“${titles.join("、")}”已取消，当前计划无法继续。`,
    }]);
  }
  const title = state.tasks[trigger.taskId]?.title ?? trigger.taskId;
  const reason = trigger.kind === "review_limit" ? `任务“${title}”已达到审查或执行重试上限。` : `任务“${title}”失败且无法继续重试。`;
  return deps.store.appendTeamRunEvents(state.roomId, state.id, state.revision, [{ type: "run.failed", reason }]);
}

export async function replanOrFallback(
  deps: CoordinatorDeps, state: TeamRunState, room: CollaborationRoomV3, trigger: Exclude<ReplanTrigger, { kind: "user_guidance" }>,
  retrySequence?: number,
): Promise<TeamRunState> {
  const result = await requestReplan(deps, state, room, trigger, { retrySequence });
  if (result) return result;
  const next = deps.store.getTeamRun(state.roomId, state.id);
  return isBudgetExceeded(next, deps.now()) ? next : applyLegacyReplanFallback(deps, next, room, trigger);
}

export async function advancePendingReplan(
  deps: CoordinatorDeps, state: TeamRunState, room: CollaborationRoomV3,
): Promise<TeamRunState> {
  if (!canReplanInPhase(state) || state.replan?.active || !state.replan) return state;
  const { retry, pendingTriggers } = state.replan;
  if (retry) {
    if (retry.trigger.kind !== "user_guidance") return replanOrFallback(deps, state, room, retry.trigger, retry.sequence);
    const result = await requestReplan(deps, state, room, retry.trigger, { retrySequence: retry.sequence });
    if (result) return result;
    state = deps.store.getTeamRun(state.roomId, state.id);
  }
  const actionable = pendingTriggers.find((trigger) => trigger.kind !== "user_guidance" && (
    trigger.kind === "task_blocked"
      ? trigger.taskIds.some((id) => state.tasks[id]?.status === "blocked")
      : (trigger.kind === "review_limit" ? ["changes_requested"] : ["failed", "interrupted", "cancelled"]).includes(state.tasks[trigger.taskId]?.status ?? "")
  ));
  if (actionable?.kind && actionable.kind !== "user_guidance") return replanOrFallback(deps, state, room, actionable);
  const lastGuidance = pendingTriggers.findLast((trigger) => trigger.kind === "user_guidance");
  if (!lastGuidance) return state;
  return await requestReplan(deps, state, room, lastGuidance) ?? deps.store.getTeamRun(state.roomId, state.id);
}
