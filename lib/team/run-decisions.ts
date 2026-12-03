import { createHash } from "node:crypto";
import { localRoomUserAuthor } from "../room-local-user";
import { appendRoomMessage, findRoomMessageByCorrelationId, getRoom } from "../room-store";
import { TeamError } from "../team-errors";
import type { TeamRunStore } from "../team-run-store";
import type { TeamBudgetDecision, TeamPlanApprovalDecision, TeamRunState } from "../team-types";
import { requireBudgetDecision } from "./budget";
import { publishVisibleMilestones } from "./milestones";
import { planApprovalCorrelation, requireCurrentPlanApproval } from "./plan-approval";

export type TeamRunDecision = TeamPlanApprovalDecision | TeamBudgetDecision;

export function parseRunDecision(value: unknown): TeamRunDecision {
  const body = value as { kind?: unknown; revision?: unknown; decision?: unknown; feedback?: unknown } | null;
  if (body?.kind === "budget") {
    if (body.decision !== "extend" && body.decision !== "stop") throw new TeamError("TEAM_INVALID_INPUT", "请选择继续运行或停止。");
    return { kind: body.kind, decision: body.decision };
  }
  if (body?.kind !== "plan_approval") throw new TeamError("TEAM_INVALID_INPUT", "未知的运行决策类型。");
  const { revision, decision } = body;
  if (typeof revision !== "number" || !Number.isSafeInteger(revision) || revision < 1) {
    throw new TeamError("TEAM_INVALID_INPUT", "需要有效的计划版本。");
  }
  if (decision === "approve") return { kind: body.kind, revision, decision };
  if (decision === "revise") {
    const feedback = typeof body.feedback === "string" ? body.feedback.trim() : "";
    if (feedback.length < 1 || feedback.length > 8_000) {
      throw new TeamError("TEAM_INVALID_INPUT", "请填写 1 到 8000 字的计划修改意见。");
    }
    return { kind: body.kind, revision, decision, feedback };
  }
  throw new TeamError("TEAM_INVALID_INPUT", "请选择批准或修改计划。");
}

export async function applyRunDecision(
  store: TeamRunStore, state: TeamRunState, input: TeamRunDecision, cancelRun: () => Promise<TeamRunState>,
): Promise<void | TeamRunState> {
  const { roomId, id: runId } = state;
  if (input.kind === "budget") {
    requireBudgetDecision(state);
    if (input.decision === "stop") return cancelRun();
    await store.appendTeamRunEvents(roomId, runId, state.revision, [{ type: "run.budget_extended" }]);
    return;
  }
  requireCurrentPlanApproval(state, input.revision);
  if (input.decision === "approve") {
    await store.appendTeamRunEvents(roomId, runId, state.revision, [{ type: "plan.approved", revision: input.revision }]);
    return;
  }
  const cardKey = planApprovalCorrelation(runId, input.revision);
  let card = findRoomMessageByCorrelationId(roomId, cardKey);
  if (!card) {
    publishVisibleMilestones(state, getRoom(roomId));
    card = findRoomMessageByCorrelationId(roomId, cardKey);
  }
  if (!card) throw new TeamError("TEAM_INTERNAL_ERROR", "待确认计划消息不可用。");
  const feedbackKey = `team:${runId}:plan-feedback:${input.revision}:${createHash("sha256").update(input.feedback).digest("hex")}`;
  const message = findRoomMessageByCorrelationId(roomId, feedbackKey) ?? appendRoomMessage(roomId, {
    ...localRoomUserAuthor(), content: input.feedback, replyTo: card.id, correlationId: feedbackKey, teamRunId: runId,
  });
  await store.appendTeamRunEvents(roomId, runId, state.revision, [
    { type: "plan.changes_requested", revision: input.revision, feedbackMessageId: message.id },
  ]);
}
