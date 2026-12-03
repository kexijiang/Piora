import { TeamError } from "../team-errors";
import { TEAM_DEFAULTS, type TeamPlanRevisionOp, type TeamRunEvent, type TeamRunState, type TeamTask } from "../team-types";
import { draftReviewPolicy, normalizePlanTaskFields } from "./plan-task";
import { validatePlanGraphWithoutRoom } from "./plan-validation";
import { requireText } from "./validation";

type PlanRevised = Extract<TeamRunEvent, { type: "plan.revised" }>;
const RETRYABLE_STATUSES = ["blocked", "failed", "interrupted", "changes_requested"];
const ACTIVE_STATUSES = ["dispatching", "queued", "running", "submitted", "reviewing"];
const UPDATE_FIELDS = new Set([
  "title", "description", "acceptanceCriteria", "requiredCapabilities", "dependsOn", "priority", "preferredMemberId", "reviewRequired", "risk",
]);

function invalid(message: string): never {
  throw new TeamError("TEAM_INVALID_PLAN", message);
}

export function reviewRoundLimit(task: TeamTask): number {
  return task.maxReviewRounds ?? TEAM_DEFAULTS.maxReviewRounds;
}

export function taskReachedRetryLimit(task: TeamTask): boolean {
  return task.attempt >= task.maxAttempts || task.reviewRound >= reviewRoundLimit(task);
}

function clearAssignment(task: TeamTask): void {
  task.assignedMemberId = undefined;
  task.assignedSessionId = undefined;
  task.submission = undefined;
  task.lease = undefined;
}

function retryTask(task: TeamTask, op: Extract<TeamPlanRevisionOp, { op: "retry_task" }>, revision: number, at: number): void {
  const atAttemptLimit = task.attempt >= task.maxAttempts;
  const atReviewLimit = task.reviewRound >= reviewRoundLimit(task);
  if ((atAttemptLimit || atReviewLimit) && !op.extraAttempt) invalid(`Task ${task.id} needs extraAttempt to retry.`);
  if (atAttemptLimit) {
    if (task.maxAttempts >= TEAM_DEFAULTS.maxTaskAttemptsHardCap) invalid(`Task ${task.id} has reached the attempt hard cap.`);
    task.maxAttempts += 1;
  }
  if (atReviewLimit) {
    if (reviewRoundLimit(task) >= TEAM_DEFAULTS.maxTaskAttemptsHardCap) invalid(`Task ${task.id} has reached the review hard cap.`);
    task.maxReviewRounds = reviewRoundLimit(task) + 1;
  }
  const note = requireText(op.note, "Coordinator note", 4 * 1024);
  task.coordinatorNotes = [...(task.coordinatorNotes ?? []), { planRevision: revision, note, at }];
  if (op.preferredMemberId !== undefined) task.preferredMemberId = op.preferredMemberId;
  clearAssignment(task);
  task.status = "ready";
}

function validateAddedTask(
  task: TeamTask, draft: Extract<TeamPlanRevisionOp, { op: "add_task" }>["task"],
  runId: string, taskIds: ReadonlySet<string>, systemIntegration: boolean,
): void {
  const { id, reviewRequired, kind, ...rawFields } = draft;
  if (!(systemIntegration ? id === "__integration" : /^[a-z0-9][a-z0-9._:-]{0,119}$/.test(id))
    || (kind !== undefined && kind !== "work" && !(systemIntegration && kind === "integration"))) {
    invalid(`Invalid added task slug or kind: ${id}.`);
  }
  const fields = normalizePlanTaskFields({ priority: 0, ...rawFields }, runId, taskIds);
  if (task.id !== `${runId}:${id}` || task.status !== "pending" || task.attempt !== 0 || task.reviewRound !== 0
    || task.kind !== kind || task.assignmentMode !== "auto" || task.submission || task.lease || task.assignedMemberId
    || task.assignedSessionId || task.history || task.coordinatorNotes || task.lastProgress
    || (reviewRequired !== undefined && reviewRequired !== task.reviewPolicy.required)
    || Object.entries(fields).some(([key, value]) => JSON.stringify(task[key as keyof TeamTask]) !== JSON.stringify(value))) {
    invalid(`Added task ${id} does not match its draft.`);
  }
}

// The reducer supplies a private copy of the projection. The tool validates a
// dry run on its own copy against the actual room membership before appending.
export function applyPlanRevision(state: TeamRunState, event: PlanRevised, at: number, systemIntegration: boolean): void {
  const plan = state.plan;
  if (!plan || event.revision !== plan.revision + 1) invalid("Plan revisions must be contiguous.");
  if (event.ops.length === 0 || event.ops.length > 32) invalid("Plan revisions require 1-32 operations.");
  const additions = event.ops.filter((op) => op.op === "add_task");
  if (additions.length !== event.addedTasks.length) invalid("Added task definitions do not match the revision operations.");
  const taskIds = new Set([...plan.taskIds, ...additions.map(({ task }) => `${state.id}:${task.id}`)]);
  const updatedRetryable = new Set<string>();
  const updatedTasks = new Set<string>();
  let addedIndex = 0;
  for (const op of event.ops) {
    if (op.op === "add_task") {
      const task = event.addedTasks[addedIndex++]!;
      validateAddedTask(task, op.task, state.id, taskIds, systemIntegration);
      if (Object.hasOwn(state.tasks, task.id)) invalid(`Task ${task.id} already exists.`);
      state.tasks[task.id] = structuredClone(task);
      plan.taskIds.push(task.id);
      continue;
    }
    if (op.op === "add_success_criterion") {
      const { id, description, required = true } = op.criterion;
      if (state.successCriteria.some((criterion) => criterion.id === id)) invalid(`Success criterion ${id} already exists.`);
      const criterion = { id, description, required, status: "pending" as const, evidenceIds: [] };
      state.successCriteria.push(criterion);
      plan.successCriteria.push(structuredClone(criterion));
      continue;
    }
    if (op.op === "drop_success_criterion") {
      requireText(op.reason, "Drop criterion reason", 4 * 1024);
      const criterion = state.successCriteria.find((item) => item.id === op.criterionId);
      if (criterion?.status !== "pending") invalid(`Only pending success criteria can be removed: ${op.criterionId}.`);
      state.successCriteria = state.successCriteria.filter((item) => item.id !== op.criterionId);
      plan.successCriteria = plan.successCriteria.filter((item) => item.id !== op.criterionId);
      continue;
    }
    const task = Object.hasOwn(state.tasks, op.taskId) ? state.tasks[op.taskId] : undefined;
    if (!task) invalid(`Unknown revision task: ${op.taskId}.`);
    if (op.op === "update_task") {
      if (!["pending", "ready", ...RETRYABLE_STATUSES].includes(task.status)) invalid(`Cannot update a ${task.status} task.`);
      if (Object.keys(op.patch).some((key) => !UPDATE_FIELDS.has(key))) invalid("Task patch contains an unsupported field.");
      const { reviewRequired, ...patch } = op.patch;
      Object.assign(task, normalizePlanTaskFields(patch, state.id, taskIds));
      if (reviewRequired !== undefined && reviewRequired !== task.reviewPolicy.required) {
        task.reviewPolicy = task.reviewPolicy.reviewerMemberIds.length
          ? { ...task.reviewPolicy, required: reviewRequired, minimumApprovals: Math.max(1, task.reviewPolicy.minimumApprovals) }
          : draftReviewPolicy(reviewRequired, event.defaultReviewerMemberIds ?? []);
      }
      if (RETRYABLE_STATUSES.includes(task.status)) {
        updatedRetryable.add(task.id);
        task.status = "pending";
        clearAssignment(task);
      }
    } else if (op.op === "skip_task") {
      if ([...ACTIVE_STATUSES, "completed"].includes(task.status)) invalid(`Cannot skip a ${task.status} task.`);
      requireText(op.reason, "Skip task reason", 4 * 1024);
      task.status = "skipped";
      updatedRetryable.delete(task.id);
    } else if (op.op === "retry_task") {
      if (!RETRYABLE_STATUSES.includes(task.status) && !updatedRetryable.has(task.id)) invalid(`Cannot retry a ${task.status} task.`);
      retryTask(task, op, event.revision, at);
      updatedRetryable.delete(task.id);
    } else {
      invalid("Unknown plan revision operation.");
    }
    task.updatedAt = at;
    updatedTasks.add(task.id);
  }
  const tasks = Object.values(state.tasks);
  for (const task of tasks) {
    if (task.status !== "skipped" && task.dependsOn.some((id) => state.tasks[id]?.status === "skipped")) {
      invalid(`Task ${task.id} still depends on a skipped task.`);
    }
    if (updatedTasks.has(task.id) && ["pending", "ready"].includes(task.status) && taskReachedRetryLimit(task)) {
      invalid(`Task ${task.id} needs retry_task with extraAttempt before it can run again.`);
    }
    if (updatedTasks.has(task.id) && task.status === "ready" && task.dependsOn.some((id) => state.tasks[id]?.status !== "completed")) {
      task.status = "pending";
    }
  }
  validatePlanGraphWithoutRoom(plan, plan.taskIds.map((id) => state.tasks[id]!), state.id);
  plan.revision = event.revision;
  plan.updatedAt = at;
}
