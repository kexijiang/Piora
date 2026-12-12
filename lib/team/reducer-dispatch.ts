import { TeamError } from "../team-errors";
import type { TeamDispatchState, TeamRunState, TeamTask } from "../team-types";

export function updateDispatch(dispatch: TeamDispatchState, at: number, patch: Partial<TeamDispatchState>): void {
  Object.assign(dispatch, patch, { updatedAt: at });
}

export function activeDispatchStatus(status: TeamDispatchState["status"]): boolean {
  return ["requested", "accepted", "queued", "running"].includes(status);
}

/** Older journals can have a still-running command after its task has moved on. */
export function isCurrentDispatch(state: TeamRunState, dispatch: TeamDispatchState): boolean {
  if (!activeDispatchStatus(dispatch.status)) return false;
  const task = state.tasks[dispatch.taskId];
  if (dispatch.purpose === "task") return task?.lease?.dispatchId === dispatch.dispatchId;
  if (dispatch.purpose === "review") return task?.status === "reviewing";
  if (dispatch.purpose === "replan") return state.replan?.active?.dispatchId === dispatch.dispatchId;
  return true;
}

export function interruptPendingReviews(state: TeamRunState, taskId: string, at: number): void {
  for (const dispatch of Object.values(state.activeDispatches)) {
    if (dispatch.purpose === "review" && dispatch.taskId === taskId && activeDispatchStatus(dispatch.status)) {
      updateDispatch(dispatch, at, { status: "interrupted", errorCode: "TEAM_REVIEW_SUPERSEDED" });
    }
  }
}

export function settleTaskDispatch(
  state: TeamRunState, task: TeamTask, dispatchId: string | undefined, at: number, status: "completed" | "failed" | "interrupted", reason?: string,
): void {
  if (dispatchId === undefined) return; // Earlier journals record dispatch settlement in a later event.
  const dispatch = state.activeDispatches[dispatchId];
  if (!dispatch || task.lease?.dispatchId !== dispatchId || dispatch.purpose !== "task" || dispatch.taskId !== task.id
    || dispatch.attempt !== task.attempt || dispatch.memberId !== task.assignedMemberId || !activeDispatchStatus(dispatch.status)) {
    throw new TeamError("TEAM_LEASE_INVALID", "Task settlement requires its current execution lease.");
  }
  updateDispatch(dispatch, at, { status, ...(status !== "completed" ? { errorMessage: reason } : {}) });
}
