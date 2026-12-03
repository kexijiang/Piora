import { formatStatusDuration } from "../status-duration";
import { TeamError } from "../team-errors";
import { TEAM_DEFAULTS, type TeamBudgetLimits, type TeamRunEvent, type TeamRunState } from "../team-types";
import { activeDispatchStatus } from "./reducer-dispatch";

export function defaultTeamBudget(): TeamBudgetLimits {
  return { maxWallClockMs: TEAM_DEFAULTS.maxWallClockMs, maxDispatches: TEAM_DEFAULTS.maxDispatches };
}

export function isTeamBudgetLimits(value: unknown): value is TeamBudgetLimits {
  if (!value || typeof value !== "object") return false;
  const limits = value as Partial<TeamBudgetLimits>;
  return [limits.maxWallClockMs, limits.maxDispatches].every((limit) => (
    typeof limit === "number" && Number.isSafeInteger(limit) && limit >= 0
  ));
}

export function budgetDispatchSlots(state: TeamRunState, now: number): number {
  const budget = state.budget;
  if (!budget) return Number.POSITIVE_INFINITY;
  const { maxWallClockMs, maxDispatches } = budget.limits;
  if (maxWallClockMs > 0 && now - state.createdAt > maxWallClockMs) return 0;
  return maxDispatches > 0 ? Math.max(0, maxDispatches - budget.dispatchCount) : Number.POSITIVE_INFINITY;
}

export function isBudgetExceeded(state: TeamRunState, now: number): boolean {
  return budgetDispatchSlots(state, now) === 0;
}

export function initializeTeamRunBudget(limits: TeamBudgetLimits): NonNullable<TeamRunState["budget"]> {
  if (!isTeamBudgetLimits(limits)) throw new TeamError("TEAM_INVALID_INPUT", "Invalid TeamRun budget limits.");
  return { dispatchCount: 0, extensions: 0, limits: structuredClone(limits) };
}

export function recordBudgetDispatch(state: TeamRunState, event: TeamRunEvent): void {
  const budget = state.budget;
  if (!budget) return;
  switch (event.type) {
    case "planning.requested":
    case "task.dispatch_requested":
    case "replan.requested":
    case "run.synthesis_requested":
      budget.dispatchCount += 1;
      break;
    case "task.review_requested":
      budget.dispatchCount += event.dispatches.length;
      break;
  }
}

export function budgetWaitEvent(state: TeamRunState, now: number): Extract<TeamRunEvent, { type: "run.waiting_user" }> | undefined {
  if (!state.budget || !isBudgetExceeded(state, now) || state.stopRequested
    || ["waiting_user", "completed", "failed", "cancelled", "interrupted"].includes(state.phase)
    || Object.values(state.activeDispatches).some((dispatch) => activeDispatchStatus(dispatch.status))) return undefined;
  const elapsed = formatStatusDuration(now - state.createdAt);
  return {
    type: "run.waiting_user", waitingKind: "budget",
    reason: `本次任务已用时 ${elapsed}，已执行 ${state.budget.dispatchCount} 步，达到预算上限。继续（预算增加 50%）还是停止？`,
  };
}

export function requireBudgetDecision(state: TeamRunState): NonNullable<TeamRunState["budget"]> {
  if (!state.budget || state.phase !== "waiting_user" || state.waitingKind !== "budget" || state.stopRequested) {
    throw new TeamError("TEAM_INVALID_TRANSITION", "当前运行没有待处理的预算上限。");
  }
  return state.budget;
}

export function extendRunBudget(state: TeamRunState): void {
  const budget = requireBudgetDecision(state);
  const extend = (limit: number) => Math.min(Number.MAX_SAFE_INTEGER, Math.ceil(limit * 1.5));
  budget.limits = { maxWallClockMs: extend(budget.limits.maxWallClockMs), maxDispatches: extend(budget.limits.maxDispatches) };
  budget.extensions += 1;
  state.retryGeneration = (state.retryGeneration ?? 0) + 1;
  state.phase = state.plan ? "running" : "planning";
  state.waitingKind = undefined;
  state.waitingReason = undefined;
}
