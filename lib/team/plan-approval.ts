import { TeamError } from "../team-errors";
import type { CollaborationRoomV3, TeamPlan, TeamRunState, TeamTask } from "../team-types";

export function planNeedsApproval(
  plan: Pick<TeamPlan, "requestApproval">,
  tasks: readonly Pick<TeamTask, "risk">[],
  room: { coordination: Pick<CollaborationRoomV3["coordination"], "planApproval"> },
): boolean {
  const policy = room.coordination.planApproval;
  return policy === "always" || (policy === "auto" && (
    tasks.length >= 6 || plan.requestApproval === true || tasks.some((task) => task.risk === "high")
  ));
}

export function planApprovalCorrelation(runId: string, revision: number): string {
  return `team:${runId}:plan-approval:${revision}`;
}

export function planApprovalRevision(runId: string, correlationId: string | undefined): number | undefined {
  const prefix = `team:${runId}:plan-approval:`;
  if (!correlationId?.startsWith(prefix)) return undefined;
  const suffix = correlationId.slice(prefix.length);
  const revision = Number(suffix);
  return /^\d+$/u.test(suffix) && Number.isSafeInteger(revision) && revision > 0 ? revision : undefined;
}

export function requireCurrentPlanApproval(state: TeamRunState, revision: number): TeamPlan {
  if (state.phase !== "waiting_user" || state.waitingKind !== "plan_approval" || state.stopRequested) {
    throw new TeamError("TEAM_INVALID_TRANSITION", "当前运行没有待确认的计划。");
  }
  if (!state.plan || state.plan.revision !== revision) {
    throw new TeamError("TEAM_REVISION_CONFLICT", "计划版本已经更新，请查看最新计划。", {
      expectedRevision: revision, actualRevision: state.plan?.revision,
    });
  }
  return state.plan;
}
