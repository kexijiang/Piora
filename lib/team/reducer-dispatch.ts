import { TeamError } from "../team-errors";
import type { TeamDispatchState, TeamRunState, TeamTask } from "../team-types";

export function updateDispatch(dispatch: TeamDispatchState, at: number, patch: Partial<TeamDispatchState>): void {
  Object.assign(dispatch, patch, { updatedAt: at });
}

export function activeDispatchStatus(status: TeamDispatchState["status"]): boolean {
  return ["requested", "accepted", "queued", "running"].includes(status);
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
