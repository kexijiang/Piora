import type { TeamRunState } from "@/lib/team-types";
import type { RoomMessage } from "@/lib/room-types";

export function isInteractiveRoomMessage(message: RoomMessage): boolean {
  return message.kind === "plan_approval" || message.kind === "budget_limit"
    || message.kind === "question" || Boolean(message.correlationId?.includes(":question:"));
}

export function roomWaitingActionKey(run: TeamRunState) {
  if (run.waitingKind === "plan_approval") return "roomUx.planApprovalReview";
  if (run.waitingKind === "budget") return "roomUx.budgetReview";
  return "roomUx.answer";
}

export function roomRunPhaseKey(run: TeamRunState) {
  if (run.stopRequested) return "roomUx.stopping";
  if (run.phase === "waiting_user" && run.waitingKind === "plan_approval") return "roomUx.waitingPlanApproval";
  if (run.phase === "waiting_user" && run.waitingKind === "budget") return "roomUx.waitingBudget";
  return `roomUx.phase.${run.phase}` as const;
}
