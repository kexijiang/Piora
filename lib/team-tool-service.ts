import { randomUUID } from "node:crypto";
import { getTeamCoordinatorService } from "./team-coordinator-service";
import { requireTeamToolContext, validateTeamExecutionContext } from "./team-prompt-context";
import { getRoom, publishRoomArtifact } from "./room-store";
import { validateTeamPlan } from "./team-run-reducer";
import { getTeamRunStore } from "./team-run-store";
import { TeamError } from "./team-errors";
import { getActivePromptRun } from "./prompt-run-registry";
import { validateHandoff } from "./team/handoff";
import { buildPlanTask } from "./team/plan-task";
import { planNeedsApproval } from "./team/plan-approval";
import { integrationTaskId } from "./team/integration";
import { appendLatestTeamEvents } from "./team/tool-events";
import type { AppendTeamEventInput, PlanTaskDraft, TeamPlan, TeamReviewDecision, TeamRunState, TeamTaskHandoff } from "./team-types";

export { submitTeamReplan } from "./team/replan-tool";

export interface SubmitPlanInput {
  objective: string;
  requestApproval?: boolean;
  assumptions: string[];
  successCriteria: Array<{ id: string; description: string; required?: boolean }>;
  tasks: PlanTaskDraft[];
}

function reconcileAfterMutation(roomId: string, runId: string, reason: "plan_submitted" | "task_changed" | "review_changed"): Promise<TeamRunState> {
  return getTeamCoordinatorService().reconcile(roomId, runId, reason);
}

export function getTeamAssignment(sessionId: string, toolCallId: string) {
  const identity = requireTeamToolContext(sessionId, toolCallId);
  const state = getTeamRunStore().getTeamRun(identity.context.roomId, identity.context.teamRunId);
  return { context: { ...identity.context, leaseToken: undefined }, run: state, task: state.tasks[identity.context.taskId] };
}

export async function submitTeamPlan(sessionId: string, toolCallId: string, input: SubmitPlanInput) {
  const { context } = requireTeamToolContext(sessionId, toolCallId);
  if (context.purpose !== "planning") throw new TeamError("TEAM_INVALID_CONTEXT", "This prompt cannot submit a Team plan.");
  const room = getRoom(context.roomId);
  const member = room.members.find((candidate) => candidate.memberId === context.memberId)!;
  if (member.profile.role !== "coordinator" && member.profile.role !== "planner") throw new TeamError("TEAM_INVALID_CONTEXT", "Only a Coordinator or Planner can submit a plan.");
  const now = Date.now();
  const taskIds = new Set(input.tasks.map((task) => `${context.teamRunId}:${task.id}`));
  if (taskIds.has(integrationTaskId(context.teamRunId))) throw new TeamError("TEAM_INVALID_PLAN", "Use a non-reserved task id and the integration capability for an explicit integration task.");
  if (taskIds.size !== input.tasks.length) throw new TeamError("TEAM_INVALID_PLAN", "Task slugs must be unique.");
  const tasks = input.tasks.map((task) => buildPlanTask(context.teamRunId, task, taskIds, room.coordination, now));
  const state = await appendLatestTeamEvents(context.roomId, context.teamRunId, (current) => {
    validateTeamExecutionContext(context, sessionId);
    const plan: TeamPlan = {
      schemaVersion: 1,
      revision: (current.previousPlan?.revision ?? 0) + 1,
      ...(input.requestApproval === undefined ? {} : { requestApproval: input.requestApproval }),
      objective: current.objective,
      assumptions: input.assumptions,
      successCriteria: input.successCriteria.map((criterion) => ({ ...criterion, required: criterion.required ?? true, status: "pending", evidenceIds: [] })),
      taskIds: tasks.map((task) => task.id),
      submittedByMemberId: context.memberId,
      createdAt: now,
      updatedAt: now,
    };
    validateTeamPlan(plan, room, tasks, current.id);
    return [
      { event: { type: "plan.submitted", plan, tasks }, actor: { kind: "member", memberId: context.memberId, sessionId } },
      { event: planNeedsApproval(plan, tasks, room) ? { type: "plan.approval_requested", revision: plan.revision } : { type: "run.started" } },
    ];
  });
  return reconcileAfterMutation(state.roomId, state.id, "plan_submitted");
}

export async function reportTeamProgress(sessionId: string, toolCallId: string, progress: string) {
  const { context } = requireTeamToolContext(sessionId, toolCallId);
  if (context.purpose !== "task") throw new TeamError("TEAM_INVALID_CONTEXT", "Only a task execution can report task progress.");
  const room = getRoom(context.roomId);
  return appendLatestTeamEvents(context.roomId, context.teamRunId, () => [{
    event: { type: "task.heartbeat", taskId: context.taskId, dispatchId: context.dispatchId, expiresAt: Date.now() + room.coordination.leaseDurationMs, progress },
    actor: { kind: "member", memberId: context.memberId, sessionId },
  }]);
}

export async function addTeamEvidence(sessionId: string, toolCallId: string, input: { kind?: "verification" | "observation" | "review" | "integration"; summary: string }) {
  const { context } = requireTeamToolContext(sessionId, toolCallId);
  if (input.kind === "verification") throw new TeamError("TEAM_INVALID_CONTEXT", "Runtime verification cannot be declared by the model.");
  let state = getTeamRunStore().getTeamRun(context.roomId, context.teamRunId);
  const evidence = {
    id: randomUUID(), teamRunId: state.id, taskId: context.taskId, memberId: context.memberId,
    kind: input.kind ?? "observation", summary: input.summary, source: "model", createdAt: Date.now(),
  } as const;
  state = await appendLatestTeamEvents(state.roomId, state.id, () => [{
    event: { type: "task.evidence_added", taskId: context.taskId, evidence }, actor: { kind: "member", memberId: context.memberId, sessionId },
  }]);
  return { state, evidence };
}

export async function publishTeamArtifact(sessionId: string, toolCallId: string, input: { kind: "patch" | "commit" | "report" | "file"; name: string; summary: string; sourcePath?: string }) {
  const { context } = requireTeamToolContext(sessionId, toolCallId);
  if (context.purpose !== "task") throw new TeamError("TEAM_INVALID_CONTEXT", "Only the current task assignee can publish task artifacts.");
  let state = getTeamRunStore().getTeamRun(context.roomId, context.teamRunId);
  if (input.kind === "commit" && !/^[0-9a-f]{7,64}$/iu.test(input.name)) {
    throw new TeamError("TEAM_INVALID_INPUT", "Commit artifacts must use a verified Git commit hash as their name.");
  }
  const stored = publishRoomArtifact(context.roomId, sessionId, { kind: input.kind, name: input.name, summary: input.summary, sourcePath: input.sourcePath });
  const artifact = {
    id: stored.id, roomId: state.roomId, teamRunId: state.id, taskId: context.taskId, memberId: context.memberId,
    kind: input.kind, name: stored.name, summary: stored.summary, sourcePath: stored.sourcePath, storedPath: stored.storedPath,
    ...(input.kind === "commit" && stored.worktree?.branch ? { commit: { hash: input.name, branch: stored.worktree.branch } } : {}),
    createdAt: stored.createdAt,
  };
  state = await appendLatestTeamEvents(state.roomId, state.id, () => [{
    event: { type: "task.artifact_added", taskId: context.taskId, artifact }, actor: { kind: "member", memberId: context.memberId, sessionId },
  }]);
  return { state, artifact };
}

export async function submitTeamTask(sessionId: string, toolCallId: string, input: {
  summary: string; evidenceIds: string[]; artifactIds: string[]; handoff?: TeamTaskHandoff;
}) {
  const { context } = requireTeamToolContext(sessionId, toolCallId);
  if (context.purpose !== "task") throw new TeamError("TEAM_INVALID_CONTEXT", "Only the current task execution can submit a task.");
  const state = await appendLatestTeamEvents(context.roomId, context.teamRunId, (current) => {
    const task = current.tasks[context.taskId];
    if (task?.lease?.dispatchId !== context.dispatchId) throw new TeamError("TEAM_LEASE_INVALID", "The task execution lease is no longer current.");
    const handoff = validateHandoff(current, context.taskId, input.handoff);
    return [{
      event: { type: "task.submitted", taskId: context.taskId, submission: {
        summary: input.summary, evidenceIds: input.evidenceIds, artifactIds: input.artifactIds, submittedAt: Date.now(),
        ...(handoff ? { handoff } : {}),
      } },
      actor: { kind: "member", memberId: context.memberId, sessionId },
    }];
  });
  return reconcileAfterMutation(state.roomId, state.id, "task_changed");
}

export async function settleTeamTask(sessionId: string, toolCallId: string, input: { status: "blocked" | "failed"; reason: string; retryable?: boolean }) {
  const { context } = requireTeamToolContext(sessionId, toolCallId);
  if (context.purpose !== "task") throw new TeamError("TEAM_INVALID_CONTEXT", "Only the current task execution can settle a task.");
  let state = getTeamRunStore().getTeamRun(context.roomId, context.teamRunId);
  const task = state.tasks[context.taskId];
  if (!task) throw new TeamError("TEAM_TASK_NOT_FOUND", "Team task was not found.");
  const events: AppendTeamEventInput[] = [{
    event: input.status === "blocked"
      ? { type: "task.blocked", taskId: context.taskId, dispatchId: context.dispatchId, reason: input.reason } as const
      : { type: "task.failed", taskId: context.taskId, dispatchId: context.dispatchId, reason: input.reason, retryable: input.retryable ?? false } as const,
    actor: { kind: "member", memberId: context.memberId, sessionId } as const,
  }];
  if (input.status === "failed" && input.retryable === true && task.attempt < task.maxAttempts) {
    events.push({ event: { type: "task.requeued", taskId: context.taskId, reason: "Agent requested a retry after a retryable failure." }, actor: { kind: "system", id: "piora" } });
  }
  state = await appendLatestTeamEvents(state.roomId, state.id, () => events);
  return reconcileAfterMutation(state.roomId, state.id, "task_changed");
}

export async function submitTeamReview(sessionId: string, toolCallId: string, input: Omit<TeamReviewDecision, "id" | "teamRunId" | "taskId" | "reviewerMemberId" | "round" | "createdAt">) {
  const { context } = requireTeamToolContext(sessionId, toolCallId);
  if (context.purpose !== "review") throw new TeamError("TEAM_INVALID_CONTEXT", "Only a review dispatch can submit a review.");
  let state = getTeamRunStore().getTeamRun(context.roomId, context.teamRunId);
  const task = state.tasks[context.taskId];
  if (!task) throw new TeamError("TEAM_TASK_NOT_FOUND", "Review task was not found.");
  const decision: TeamReviewDecision = {
    id: randomUUID(), teamRunId: state.id, taskId: task.id, reviewerMemberId: context.memberId,
    round: task.reviewRound, verdict: input.verdict, summary: input.summary, findings: input.findings,
    evidenceIds: input.evidenceIds, createdAt: Date.now(),
  };
  state = await appendLatestTeamEvents(state.roomId, state.id, () => [{
    event: { type: "task.review_submitted", taskId: task.id, decision }, actor: { kind: "member", memberId: context.memberId, sessionId },
  }]);
  return reconcileAfterMutation(state.roomId, state.id, "review_changed");
}

export async function completeTeamRun(sessionId: string, toolCallId: string, input: { summary: string; finalArtifactIds: string[]; successCriteriaEvidence: Record<string, string[]> }) {
  const { context } = requireTeamToolContext(sessionId, toolCallId);
  if (context.purpose !== "synthesis") throw new TeamError("TEAM_INVALID_CONTEXT", "Only the synthesis dispatch can complete a TeamRun.");
  const state = getTeamRunStore().getTeamRun(context.roomId, context.teamRunId);
  if (state.coordinatorMemberId !== context.memberId) throw new TeamError("TEAM_INVALID_CONTEXT", "Only the Coordinator can complete a TeamRun.");
  await getTeamRunStore().appendTeamOutbox(state.roomId, state.id, {
    kind: "room_message",
    idempotencyKey: `team:${state.roomId}:${state.id}:final`,
    payload: { summary: input.summary, authorMemberId: context.memberId, promptRunId: getActivePromptRun(sessionId)?.runId },
  });
  const completed = await appendLatestTeamEvents(state.roomId, state.id, () => [{
    event: { type: "run.completed", ...input }, actor: { kind: "member", memberId: context.memberId, sessionId },
  }]);
  await getTeamCoordinatorService().deliverPendingOutbox(completed.roomId, completed.id);
  return completed;
}
