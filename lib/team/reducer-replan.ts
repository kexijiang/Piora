import { TeamError } from "../team-errors";
import type { ReplanTrigger, TeamReplanState, TeamRunEvent, TeamRunEventEnvelope, TeamRunState } from "../team-types";
import { extendRunBudget } from "./budget";
import { applyPlanRevision } from "./plan-revision";
import { requireCurrentPlanApproval } from "./plan-approval";
import { activeDispatchStatus, updateDispatch } from "./reducer-dispatch";
import { requireText } from "./validation";

type ReplanEventType = "replan.requested" | "replan.trigger_deferred" | "plan.revised" | "replan.resolved"
  | "plan.approval_requested" | "plan.approved" | "plan.changes_requested" | "run.budget_extended";
type ReplanHandlers = {
  [Type in ReplanEventType]: (
    state: TeamRunState, event: Extract<TeamRunEvent, { type: Type }>, envelope: TeamRunEventEnvelope,
  ) => void;
};

function invalidTransition(message: string): never {
  throw new TeamError("TEAM_INVALID_TRANSITION", message);
}

export function replanTriggerKey(trigger: ReplanTrigger): string {
  if (trigger.kind === "user_guidance") return `user_guidance:${trigger.messageId ?? trigger.guidance ?? ""}`;
  if (trigger.kind === "task_blocked") return `task_blocked:${[...new Set(trigger.taskIds)].sort().join(",")}`;
  return `${trigger.kind}:${trigger.taskId}`;
}

export function replanTriggerTaskIds(trigger: ReplanTrigger): string[] {
  if (trigger.kind === "task_blocked") return trigger.taskIds;
  return trigger.kind === "user_guidance" ? [] : [trigger.taskId];
}

export function canReplanInPhase(state: TeamRunState): boolean {
  return ["running", "reviewing", "integrating"].includes(state.phase) && !state.stopRequested;
}

export function replanTaskId(sequence: number): string {
  return `__replan__:${sequence}`;
}

export const REPLAN_EVENT_HANDLERS: ReplanHandlers = {
  "run.budget_extended": (state) => extendRunBudget(state),
  "plan.approval_requested": (state, event) => {
    if (state.phase !== "planning" || state.plan?.revision !== event.revision) invalidTransition("Approval requires the current submitted plan.");
    state.phase = "waiting_user";
    state.waitingKind = "plan_approval";
  },
  "plan.approved": (state, event) => {
    requireCurrentPlanApproval(state, event.revision);
    state.phase = "running";
    state.waitingKind = undefined;
    state.waitingReason = undefined;
    state.previousPlan = undefined;
    state.approvedPlanRevision = event.revision;
  },
  "plan.changes_requested": (state, event) => {
    const plan = requireCurrentPlanApproval(state, event.revision);
    if (Object.values(state.tasks).some((task) => task.attempt > 0 || task.status !== "pending")) {
      invalidTransition("A plan with started tasks requires a dynamic revision.");
    }
    state.previousPlan = {
      revision: plan.revision, objective: plan.objective,
      tasks: Object.values(state.tasks).map(({ id, title, description, dependsOn, risk }) => ({ id, title, description, dependsOn, risk })),
    };
    state.plan = undefined;
    state.tasks = {};
    state.successCriteria = [];
    state.phase = "planning";
    state.waitingKind = undefined;
    state.waitingReason = undefined;
    state.retryGeneration = (state.retryGeneration ?? 0) + 1;
    const messageId = requireText(event.feedbackMessageId, "Plan feedback message id", 160);
    state.guidance ??= [];
    if (!state.guidance.some((item) => item.messageId === messageId)) state.guidance.push({ messageId });
  },
  "replan.requested": (state, event, envelope) => {
    if (!canReplanInPhase(state) || state.replan?.active) invalidTransition("Cannot start another Team replan in the current state.");
    const replan: TeamReplanState = state.replan ??= { count: 0, sequence: 0, pendingTriggers: [], log: [] };
    const retry = event.sequence === replan.sequence
      && replan.retry?.sequence === event.sequence && replanTriggerKey(replan.retry.trigger) === replanTriggerKey(event.trigger);
    if (!retry && event.sequence !== replan.sequence + 1) invalidTransition("Replan sequences must be contiguous.");
    const dispatch = event.dispatch;
    const taskId = replanTaskId(event.sequence);
    const priorAttempt = Math.max(0, ...Object.values(state.activeDispatches)
      .filter((item) => item.purpose === "replan" && item.taskId === taskId)
      .map((item) => item.attempt));
    if (dispatch.purpose !== "replan" || dispatch.taskId !== taskId || dispatch.status !== "requested"
      || dispatch.attempt !== priorAttempt + 1 || state.activeDispatches[dispatch.dispatchId]) {
      throw new TeamError("TEAM_INVALID_CONTEXT", "Replan dispatch identity or attempt does not match the current cycle.");
    }
    replan.active = { dispatchId: dispatch.dispatchId, sequence: event.sequence, trigger: structuredClone(event.trigger), requestedAt: envelope.at };
    replan.retry = undefined;
    if (!retry) {
      replan.pendingTriggers = [];
      if (event.trigger.kind !== "user_guidance") replan.count += 1;
    }
    replan.sequence = event.sequence;
    state.activeDispatches[dispatch.dispatchId] = structuredClone(dispatch);
  },
  "replan.trigger_deferred": (state, event) => {
    const replan = state.replan;
    if (!replan?.active) invalidTransition("A Team replan must be active before deferring a trigger.");
    const key = replanTriggerKey(event.trigger);
    if (replanTriggerKey(replan.active.trigger) === key || replan.pendingTriggers.some((trigger) => replanTriggerKey(trigger) === key)) return;
    replan.pendingTriggers = [...replan.pendingTriggers, structuredClone(event.trigger)].slice(-10);
  },
  "plan.revised": (state, event, envelope) => {
    const first = event.ops[0];
    const systemIntegration = envelope.actor.kind === "system" && event.ops.length === 1
      && first?.op === "add_task" && first.task.kind === "integration";
    if (!canReplanInPhase(state) || (!state.replan?.active && !systemIntegration)) {
      invalidTransition("Plan revisions require active triage or a system integration task.");
    }
    requireText(event.reason, "Plan revision reason", 4 * 1024);
    try {
      applyPlanRevision(state, event, envelope.at, systemIntegration);
    } catch (error) {
      if (error instanceof TeamError && (error.code === "TEAM_INVALID_INPUT" || error.code === "TEAM_INPUT_TOO_LARGE")) {
        throw new TeamError("TEAM_INVALID_PLAN", error.message);
      }
      throw error;
    }
  },
  "replan.resolved": (state, event, envelope) => {
    const replan = state.replan;
    if (!replan?.active || replan.active.dispatchId !== event.dispatchId) invalidTransition("Replan resolution must target the active dispatch.");
    const dispatch = state.activeDispatches[event.dispatchId];
    if (!dispatch || !activeDispatchStatus(dispatch.status)) invalidTransition("The replan dispatch has already settled.");
    if (event.decision === "continue" && replan.active.trigger.kind !== "user_guidance") {
      throw new TeamError("TEAM_INVALID_INPUT", "A failure or blockage requires a decision other than continue.");
    }
    updateDispatch(dispatch, envelope.at, { status: "completed" });
    replan.log = [...replan.log, {
      revision: state.plan!.revision,
      trigger: replan.active.trigger,
      decision: event.decision,
      reason: requireText(event.reason, "Replan decision reason", 4 * 1024),
      ...(event.summaryLines ? { summaryLines: [...event.summaryLines] } : {}),
      at: envelope.at,
    }].slice(-10);
    if (event.decision === "ask_user") replan.resumeWithReplan = true;
    replan.active = undefined;
  },
};

export function rememberFailedReplan(state: TeamRunState, dispatchId: string): void {
  const replan = state.replan;
  if (!replan?.active || replan.active.dispatchId !== dispatchId) return;
  const { sequence, trigger } = replan.active;
  replan.retry = { sequence, trigger };
  replan.active = undefined;
}

export function clearActiveReplan(state: TeamRunState, at: number, terminal = false): void {
  const replan = state.replan;
  if (!replan) return;
  const dispatch = replan.active && state.activeDispatches[replan.active.dispatchId];
  if (dispatch && activeDispatchStatus(dispatch.status)) updateDispatch(dispatch, at, { status: "interrupted" });
  replan.active = undefined;
  if (state.waitingKind !== "budget" || terminal) replan.retry = undefined;
  if (terminal) replan.resumeWithReplan = undefined;
}

/** Returns true when the user answered a replan question and work must stay gated. */
export function resumeReplan(state: TeamRunState, event: Extract<TeamRunEvent, { type: "run.resumed" }>): boolean {
  const waitingForUser = state.phase === "waiting_user";
  if (waitingForUser && (state.waitingKind ?? "question") !== "question") {
    invalidTransition("A plan or budget decision must use its corresponding confirmation action.");
  }
  state.waitingKind = undefined;
  const replan = state.replan;
  if (!replan) return false;
  replan.pendingTriggers = [];
  replan.retry = undefined;
  const shouldReplan = waitingForUser && replan.resumeWithReplan === true;
  replan.resumeWithReplan = undefined;
  if (shouldReplan) {
    replan.pendingTriggers.push({
      kind: "user_guidance",
      ...(event.answerMessageId ? { messageId: event.answerMessageId } : {}),
      ...(event.guidance ? { guidance: event.guidance } : {}),
    });
  }
  return shouldReplan;
}
