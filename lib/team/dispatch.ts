import type { TeamExecutionContext, TeamPlanApprovalMode, TeamRunState, TeamTask } from "../team-types";

export function nextDispatchAttempt(state: TeamRunState, purpose: TeamExecutionContext["purpose"], taskId: string, memberId?: string): number {
  return Math.max(0, ...Object.values(state.activeDispatches)
    .filter((dispatch) => dispatch.purpose === purpose && dispatch.taskId === taskId
      && (purpose === "replan" || (dispatch.retryGeneration ?? 0) === (state.retryGeneration ?? 0))
      && (!memberId || dispatch.memberId === memberId))
    .map((dispatch) => dispatch.attempt)) + 1;
}

export function planningDispatchPrompt(policy: TeamPlanApprovalMode): string {
  return "立即创建并提交结构化团队计划。使用 piora_room 的 submit_plan；"
    + (policy === "never"
      ? "计划提交后会自动执行，不需要用户批准，不要回复‘等待批准’。"
      : "系统会依据群设置判断是否需要确认，并展示确认卡片。");
}

export function dispatchPrompt(purpose: Exclude<TeamExecutionContext["purpose"], "planning">, task?: TeamTask): string {
  if (purpose === "review") return `Review task ${task?.id ?? ""} independently and submit the decision through piora_room submit_review.`;
  if (purpose === "synthesis") return "Synthesize the verified TeamRun delivery and call piora_room complete_run. Prose alone cannot complete the run.";
  if (purpose === "replan") return [
    "Triage the Team run problem described in the execution context and submit exactly one decision through piora_room submit_replan.",
    "Prefer fixing inside the team (retry with concrete guidance, reassign, split, or skip non-essential work) before asking the user.",
    "Ask the user only for information or decisions no team member can obtain.",
  ].join("\n");
  return `Execute the active task ${task?.id ?? ""}, record evidence and artifacts, then submit through piora_room submit_task.`;
}
